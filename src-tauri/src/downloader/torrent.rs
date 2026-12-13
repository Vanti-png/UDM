//! Torrents: a magnet link, a `.torrent` file on disk or the address of one.
//!
//! What a torrent holds is read first ([`inspect`]), so the New download
//! dialog can list its files and let the user leave some out. The download
//! itself then goes through the same queue as everything else.
//!
//! Like every other download, the user's folder only ever receives what is
//! finished. The pieces are written to a folder of the task's own beside where
//! the result will go -- not in the app's temp folder, which may be on a
//! smaller drive than the one the user chose for a large download -- and moved
//! out of it in one step at the end.
//!
//! Parts already downloaded are offered to other peers while the download
//! runs, as the protocol expects. Nothing is seeded after it: the torrent is
//! taken out of the session the moment it is complete. Nor does the app listen
//! for connections.

use std::net::SocketAddr;
use std::num::NonZeroU32;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use librqbit::api::TorrentIdOrHash;
use librqbit::dht::DhtPersistenceConfig;
use librqbit::limits::LimitsConfig;
use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, DhtSessionConfig, Magnet, Session,
    SessionOptions, TorrentStatsState,
};
use once_cell::sync::Lazy;
use serde::Serialize;
use tokio::sync::Mutex;

use crate::downloader::control::TaskControl;
use crate::downloader::{file, limiter, DownloadOutcome, UpdateSink};
use crate::error::{AppError, AppResult};
use crate::model::{DownloadProgress, DownloadRequest, DownloadStage, DownloadTask, PlatformId};
use crate::settings::Settings;
use crate::{filename, log_info, log_warn, net, paths};

/// How long a magnet link may take to find someone who has its file list. A
/// torrent nobody shares any more would otherwise be looked for for ever.
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(90);

/// No real `.torrent` comes near it: one for a terabyte is a few megabytes.
const MAX_TORRENT_BYTES: usize = 32 * 1024 * 1024;

const TICK: Duration = Duration::from_millis(500);

/// How long the session stays up with nothing in it. Looking inside a torrent
/// and then downloading it are two visits, and finding the network again for
/// the second would cost seconds.
const LINGER: Duration = Duration::from_secs(120);

/// The smallest cap the session can work under. It asks for a block of 16 KB
/// at a time, and a limiter that never holds that much refuses instead of
/// waiting.
const MIN_LIMIT_BPS: u64 = 32 * 1024;

/// A kept `.torrent` is looked for again for this long.
const KEEP_TORRENTS: Duration = Duration::from_secs(60 * 60 * 24 * 180);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFile {
    /// Its place in the torrent, which is what picks it.
    pub index: usize,
    /// Its path inside the torrent, with forward slashes.
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentInfo {
    pub info_hash: String,
    pub name: String,
    pub total_size: u64,
    pub files: Vec<TorrentFile>,
}

#[derive(Debug)]
struct Torrent {
    info: TorrentInfo,
    bytes: Bytes,
}

pub fn is_magnet(source: &str) -> bool {
    source
        .get(..8)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("magnet:?"))
}

/// Whether `source` is something this module downloads: a magnet link, or a
/// path or an http(s) address that ends in `.torrent`.
pub fn is_torrent_source(source: &str) -> bool {
    let source = source.trim();
    if is_magnet(source) {
        return true;
    }
    if let Ok(url) = reqwest::Url::parse(source) {
        if matches!(url.scheme(), "http" | "https") {
            return url.path().to_ascii_lowercase().ends_with(".torrent");
        }
    }
    is_torrent_path(source)
}

fn is_torrent_path(source: &str) -> bool {
    let path = Path::new(source);
    path.is_absolute()
        && path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("torrent"))
}

/// What a torrent holds, without downloading any of it.
pub async fn inspect(
    source: &str,
    headers: &[(String, String)],
    settings: &Settings,
) -> AppResult<TorrentInfo> {
    refuse_proxy(settings)?;
    Ok(load(source.trim(), None, headers, settings).await?.info)
}

/// Peers are reached directly, and much of how they are found is UDP, which a
/// proxy does not carry. Someone who set one up set it up for a reason, so
/// this says no rather than quietly going around it.
fn refuse_proxy(settings: &Settings) -> AppResult<()> {
    match settings.proxy_url {
        Some(_) => Err(AppError::TorrentProxy),
        None => Ok(()),
    }
}

async fn load(
    source: &str,
    known: Option<&str>,
    headers: &[(String, String)],
    settings: &Settings,
) -> AppResult<Torrent> {
    // Kept from when its files were listed: a magnet link need not find its
    // peers twice, and a `.torrent` may have been deleted since.
    if let Some(kept) = known.and_then(read_kept) {
        if let Ok(torrent) = parse(kept) {
            return Ok(torrent);
        }
    }

    let bytes = if is_magnet(source) {
        resolve_magnet(source).await?
    } else if source.starts_with("http://") || source.starts_with("https://") {
        fetch_torrent(source, headers, settings).await?
    } else if is_torrent_path(source) {
        read_torrent(Path::new(source)).await?
    } else {
        return Err(AppError::TorrentInvalid(format!("{source} is not a torrent")));
    };
    let torrent = parse(bytes)?;
    if let Err(err) = keep(&torrent) {
        log_warn!("torrent", "the torrent file could not be kept: {err}");
    }
    Ok(torrent)
}

async fn read_torrent(path: &Path) -> AppResult<Bytes> {
    let size = tokio::fs::metadata(path).await?.len();
    if size > MAX_TORRENT_BYTES as u64 {
        return Err(too_large());
    }
    Ok(tokio::fs::read(path).await?.into())
}

async fn fetch_torrent(url: &str, headers: &[(String, String)], settings: &Settings) -> AppResult<Bytes> {
    let mut response = net::client(settings)?
        .get(url)
        .headers(net::header_map(headers))
        .send()
        .await?;
    let status = response.status();
    if !status.is_success() {
        return Err(AppError::from_status(
            status.as_u16(),
            status.canonical_reason().unwrap_or("the torrent could not be read"),
        ));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if body.len() + chunk.len() > MAX_TORRENT_BYTES {
            return Err(too_large());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body.into())
}

fn too_large() -> AppError {
    AppError::TorrentInvalid("the torrent file is too large to be one".into())
}

/// Ask the network for the file list behind a magnet link.
async fn resolve_magnet(source: &str) -> AppResult<Bytes> {
    let magnet = Magnet::parse(source).map_err(|err| AppError::TorrentInvalid(format!("{err:#}")))?;
    if magnet.as_id20().is_none() {
        return Err(AppError::TorrentInvalid(
            "the link only names a version 2 torrent".into(),
        ));
    }
    // The session knows the scheme in lowercase only.
    let source = format!("magnet:{}", &source["magnet:".len()..]);

    let lease = acquire().await?;
    let listing = lease.session.add_torrent(
        AddTorrent::from_url(source),
        Some(AddTorrentOptions {
            list_only: true,
            ..Default::default()
        }),
    );
    let found = tokio::time::timeout(RESOLVE_TIMEOUT, listing).await;
    match found {
        Ok(Ok(AddTorrentResponse::ListOnly(listed))) => Ok(listed.torrent_bytes),
        Ok(Ok(_)) => Err(AppError::Other("the torrent was started instead of listed".into())),
        Ok(Err(err)) => Err(AppError::TorrentNoPeers(format!("{err:#}"))),
        Err(_) => Err(AppError::TorrentNoPeers(format!(
            "nobody answered within {} seconds",
            RESOLVE_TIMEOUT.as_secs()
        ))),
    }
}

fn parse(bytes: Bytes) -> AppResult<Torrent> {
    let info = read_info(&bytes)?;
    Ok(Torrent { info, bytes })
}

fn read_info(bytes: &[u8]) -> AppResult<TorrentInfo> {
    let meta =
        librqbit::torrent_from_bytes(bytes).map_err(|err| AppError::TorrentInvalid(err.to_string()))?;
    let info_hash = meta.info_hash.as_string();
    let info = meta
        .info
        .data
        .validate()
        .map_err(|err| AppError::TorrentInvalid(err.to_string()))?;

    let mut files = Vec::new();
    for (index, details) in info.iter_file_details().enumerate() {
        // Filler that only lines the pieces up; it is never written.
        if details.attrs().padding {
            continue;
        }
        let parts = details.filename.to_vec();
        if !parts.iter().all(|part| is_plain_name(part)) {
            return Err(AppError::TorrentInvalid(format!(
                "{} is not a name a file can have",
                parts.join("/")
            )));
        }
        files.push(TorrentFile {
            index,
            path: parts.join("/"),
            size: details.len,
        });
    }
    let Some(first) = files.first() else {
        return Err(AppError::TorrentInvalid("the torrent lists no files".into()));
    };

    let name = info
        .name()
        .map(|name| name.into_owned())
        .unwrap_or_else(|| first.path.clone());
    Ok(TorrentInfo {
        info_hash,
        name,
        total_size: files.iter().map(|file| file.size).sum(),
        files,
    })
}

/// One ordinary name, which stays in the folder it is joined to. The colon is
/// refused on every system: on Windows `C:x` starts over from another drive
/// and `a:b` is a hidden stream of `a`.
fn is_plain_name(part: &str) -> bool {
    let mut components = Path::new(part).components();
    !part.contains([':', '/', '\\', '\0'])
        && matches!(components.next(), Some(Component::Normal(_)))
        && components.next().is_none()
}

// -- kept between runs -----------------------------------------------------

fn kept_path(info_hash: &str) -> Option<PathBuf> {
    let is_hash = info_hash.len() == 40 && info_hash.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !is_hash {
        return None;
    }
    let dir = paths::torrents_dir().ok()?;
    Some(dir.join(format!("{}.torrent", info_hash.to_ascii_lowercase())))
}

fn read_kept(info_hash: &str) -> Option<Bytes> {
    std::fs::read(kept_path(info_hash)?).ok().map(Bytes::from)
}

fn keep(torrent: &Torrent) -> AppResult<()> {
    if let Some(path) = kept_path(&torrent.info.info_hash) {
        std::fs::write(path, &torrent.bytes)?;
    }
    Ok(())
}

/// Run at launch: forget the kept torrents nobody has come back to, and delete
/// the unfinished folders of tasks no longer in the queue. One of those is
/// left when a file in it was still open as its task was cancelled.
pub fn sweep(queued: &[DownloadTask]) {
    let Ok(dir) = paths::torrents_dir() else { return };
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|extension| extension == "staging") {
            let task_id = path.file_stem().map(|stem| stem.to_string_lossy()).unwrap_or_default();
            if !queued.iter().any(|task| task.id == task_id) {
                cleanup(&task_id);
            }
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age > KEEP_TORRENTS);
        if old && path.extension().is_some_and(|extension| extension == "torrent") {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Where a task's pieces are written until it is complete.
fn staging_name(task_id: &str) -> String {
    format!(".udm-{task_id}")
}

/// Holds the staging folder's path, which nothing else remembers once the
/// task is gone from the queue.
fn marker_path(task_id: &str) -> AppResult<PathBuf> {
    Ok(paths::torrents_dir()?.join(format!("{task_id}.staging")))
}

/// Delete what a stopped task has downloaded so far.
pub fn cleanup(task_id: &str) {
    let Ok(marker) = marker_path(task_id) else { return };
    let Ok(text) = std::fs::read_to_string(&marker) else { return };
    let staging = PathBuf::from(text);
    // Only ever a folder this module named: the marker is a file on disk, and
    // what it says is about to be deleted with everything in it.
    let ours = staging.is_absolute()
        && staging
            .file_name()
            .is_some_and(|name| name.to_string_lossy() == staging_name(task_id));
    if ours && staging.exists() && std::fs::remove_dir_all(&staging).is_err() {
        // Still being written to. The queue asks again once the transfer has
        // let go, and the marker is what that call needs.
        return;
    }
    let _ = std::fs::remove_file(marker);
}

// -- the session -----------------------------------------------------------

struct Shared {
    session: Option<Arc<Session>>,
    users: usize,
    /// Counts the visits, so a shutdown planned after one of them can tell
    /// that another has come and gone since.
    visits: u64,
}

static SHARED: Lazy<Mutex<Shared>> = Lazy::new(|| {
    Mutex::new(Shared {
        session: None,
        users: 0,
        visits: 0,
    })
});

struct Lease {
    session: Arc<Session>,
}

impl Drop for Lease {
    fn drop(&mut self) {
        tauri::async_runtime::spawn(release());
    }
}

/// The one session every torrent shares, started when it is first needed.
async fn acquire() -> AppResult<Lease> {
    let mut shared = SHARED.lock().await;
    let session = match &shared.session {
        Some(session) => Arc::clone(session),
        None => {
            let session = start_session().await?;
            shared.session = Some(Arc::clone(&session));
            session
        }
    };
    shared.users += 1;
    shared.visits += 1;
    Ok(Lease { session })
}

async fn release() {
    let visit = {
        let mut shared = SHARED.lock().await;
        shared.users = shared.users.saturating_sub(1);
        if shared.users > 0 {
            return;
        }
        shared.visits
    };
    tokio::time::sleep(LINGER).await;
    let idle = {
        let mut shared = SHARED.lock().await;
        if shared.users > 0 || shared.visits != visit {
            return;
        }
        shared.session.take()
    };
    if let Some(session) = idle {
        session.stop().await;
    }
}

fn session_options(persistence: Option<DhtPersistenceConfig>) -> SessionOptions {
    SessionOptions {
        dht: Some(DhtSessionConfig {
            persistence,
            ..Default::default()
        }),
        // It announces itself to the local network to find peers that are
        // hardly ever there.
        disable_local_service_discovery: true,
        ..Default::default()
    }
}

async fn start_session() -> AppResult<Arc<Session>> {
    let dir = paths::torrents_dir()?;
    let remembered = DhtPersistenceConfig {
        config_filename: Some(dir.join("dht.json")),
        ..Default::default()
    };
    match Session::new_with_opts(dir.clone(), session_options(Some(remembered))).await {
        Ok(session) => Ok(session),
        // The port it had last time is taken, or the file cannot be read.
        Err(err) => {
            log_warn!("torrent", "starting without the remembered peers: {err:#}");
            Session::new_with_opts(dir, session_options(None))
                .await
                .map_err(|err| AppError::Network(format!("{err:#}")))
        }
    }
}

// -- downloading -----------------------------------------------------------

/// What a torrent's row says where a media row says its quality.
pub const TORRENT_LABEL: &str = "Torrent";

pub async fn execute(
    task_id: &str,
    request: &DownloadRequest,
    settings: &Settings,
    control: Arc<TaskControl>,
    on_update: UpdateSink<'_>,
) -> AppResult<DownloadOutcome> {
    refuse_proxy(settings)?;
    on_update(DownloadProgress {
        stage: DownloadStage::Resolving,
        ..Default::default()
    });

    let chosen = request.torrent.clone().unwrap_or_default();
    let headers = request
        .source
        .as_ref()
        .map(|source| source.headers())
        .unwrap_or_default();
    let torrent = tokio::select! {
        torrent = load(&request.url, chosen.info_hash.as_deref(), &headers, settings) => torrent?,
        () = interrupted(&control) => return Err(AppError::Canceled),
    };

    let output_dir = PathBuf::from(
        request
            .output_dir
            .clone()
            .unwrap_or_else(|| settings.download_dir.clone()),
    );
    let staging = output_dir.join(staging_name(task_id));
    std::fs::write(marker_path(task_id)?, staging.to_string_lossy().as_bytes())?;
    std::fs::create_dir_all(&staging)?;
    set_hidden(&staging, true);

    limiter::global().set_kbps(settings.speed_limit_kbps);
    {
        let lease = acquire().await?;
        fetch(
            &lease.session,
            &torrent,
            chosen.only_files.as_deref(),
            &staging,
            Vec::new(),
            &control,
            &mut *on_update,
        )
        .await?;
    }

    on_update(DownloadProgress {
        stage: DownloadStage::Finalizing,
        percent: Some(99.0),
        ..Default::default()
    });
    let wanted = wanted_files(&torrent.info, chosen.only_files.as_deref());
    let saved = move_out(&torrent.info, &wanted, &staging, &output_dir).await?;
    let file_size: u64 = wanted.iter().map(|file| file.size).sum();
    on_update(DownloadProgress {
        received_bytes: file_size,
        total_bytes: Some(file_size),
        percent: Some(100.0),
        stage: DownloadStage::Done,
        ..Default::default()
    });
    log_info!(
        "downloader",
        "task {task_id} completed: {} ({file_size} bytes)",
        saved.display()
    );

    // A folder has no type, however its name ends.
    let container = if saved.is_dir() {
        String::new()
    } else {
        saved
            .extension()
            .map(|extension| extension.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default()
    };
    let saved_name = saved
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| torrent.info.name.clone());
    let mut metadata = file::metadata_for(request, &saved_name);
    metadata.platform = PlatformId::Torrent;
    metadata.platform_label = PlatformId::Torrent.label().to_string();
    metadata.provider_id = "torrent".to_string();
    Ok(DownloadOutcome {
        output_path: saved,
        file_size,
        label: TORRENT_LABEL.to_string(),
        quality_label: TORRENT_LABEL.to_string(),
        container,
        metadata,
    })
}

async fn interrupted(control: &TaskControl) {
    while !control.interrupted() {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// Download the wanted files of `torrent` into `staging`, which may already
/// hold part of them: what is there is checked first and kept.
async fn fetch(
    session: &Arc<Session>,
    torrent: &Torrent,
    only_files: Option<&[usize]>,
    staging: &Path,
    peers: Vec<SocketAddr>,
    control: &TaskControl,
    on_update: UpdateSink<'_>,
) -> AppResult<()> {
    loop {
        if control.interrupted() {
            return Err(AppError::Canceled);
        }
        let own_cap = control.limiter().limit_bps();
        let options = AddTorrentOptions {
            only_files: only_files.map(<[usize]>::to_vec),
            // The folder is this task's alone, so there is nothing in it but
            // this torrent's own pieces.
            overwrite: true,
            output_folder: Some(staging.to_string_lossy().into_owned()),
            initial_peers: (!peers.is_empty()).then(|| peers.clone()),
            ratelimits: LimitsConfig {
                upload_bps: None,
                download_bps: limit_of(own_cap),
            },
            ..Default::default()
        };
        let added = session
            .add_torrent(AddTorrent::from_bytes(torrent.bytes.clone()), Some(options))
            .await
            .map_err(|err| describe(&format!("{err:#}")))?;
        let (id, handle) = match added {
            AddTorrentResponse::Added(id, handle) => (id, handle),
            AddTorrentResponse::AlreadyManaged(..) => return Err(AppError::TorrentBusy),
            AddTorrentResponse::ListOnly(_) => {
                return Err(AppError::Other(
                    "the torrent was listed instead of started".into(),
                ))
            }
        };

        // Ok(false): not done, but to be added again.
        let ended = loop {
            let cap = limit_of(limiter::global().limit_bps());
            if session.ratelimits.get_download_bps() != cap {
                session.ratelimits.set_download_bps(cap);
            }

            let stats = handle.stats();
            match stats.state {
                TorrentStatsState::Error => {
                    break Err(describe(
                        stats.error.as_deref().unwrap_or("the torrent stopped"),
                    ));
                }
                TorrentStatsState::Initializing { .. } => on_update(DownloadProgress {
                    stage: DownloadStage::Resolving,
                    ..Default::default()
                }),
                TorrentStatsState::Live | TorrentStatsState::Paused => {
                    if stats.finished {
                        break Ok(true);
                    }
                    let speed = stats
                        .live
                        .as_ref()
                        .map(|live| live.download_speed.as_bytes() as f64)
                        .unwrap_or(0.0);
                    on_update(progress_of(stats.progress_bytes, stats.total_bytes, speed));
                }
            }

            if control.interrupted() {
                break Err(AppError::Canceled);
            }
            if control.limiter().limit_bps() != own_cap {
                // A torrent keeps the cap it was added with.
                break Ok(false);
            }
            tokio::time::sleep(TICK).await;
        };

        drop(handle);
        if let Err(err) = session.delete(TorrentIdOrHash::Id(id), false).await {
            log_warn!("torrent", "the torrent could not be closed: {err:#}");
        }
        if ended? {
            return Ok(());
        }
    }
}

fn limit_of(bps: u64) -> Option<NonZeroU32> {
    if bps == 0 {
        return None;
    }
    NonZeroU32::new(u32::try_from(bps.max(MIN_LIMIT_BPS)).unwrap_or(u32::MAX))
}

fn progress_of(received: u64, total: u64, speed_bps: f64) -> DownloadProgress {
    let left = total.saturating_sub(received) as f64;
    DownloadProgress {
        received_bytes: received,
        total_bytes: (total > 0).then_some(total),
        percent: (total > 0).then(|| (received as f64 / total as f64 * 100.0).clamp(0.0, 100.0)),
        speed_bps,
        eta_sec: (speed_bps >= 1.0).then(|| left / speed_bps),
        stage: DownloadStage::File,
        stage_index: 1,
        stage_count: 1,
        resumable: true,
        segments: Vec::new(),
    }
}

/// The library reports every failure as text.
fn describe(text: &str) -> AppError {
    let disk_full = ["(os error 112)", "(os error 39)", "(os error 28)"]
        .iter()
        .any(|code| text.contains(code));
    if disk_full {
        AppError::DiskFull
    } else if text.contains("(os error 5)") {
        AppError::Permission(text.to_string())
    } else {
        AppError::Io(text.to_string())
    }
}

fn wanted_files<'a>(info: &'a TorrentInfo, only_files: Option<&[usize]>) -> Vec<&'a TorrentFile> {
    info.files
        .iter()
        .filter(|file| only_files.is_none_or(|only| only.contains(&file.index)))
        .collect()
}

/// Hand the finished files over: one file goes into the folder as itself,
/// several in a folder named after the torrent.
async fn move_out(
    info: &TorrentInfo,
    wanted: &[&TorrentFile],
    staging: &Path,
    output_dir: &Path,
) -> AppResult<PathBuf> {
    let in_staging =
        |file: &TorrentFile| staging.join(file.path.replace('/', std::path::MAIN_SEPARATOR_STR));

    if let [only] = wanted {
        let produced = in_staging(only);
        let name = only.path.rsplit('/').next().unwrap_or(&only.path);
        let target = free_file(output_dir, &safe_name(name));
        rename(&produced, &target).await?;
        let _ = std::fs::remove_dir_all(staging);
        return Ok(target);
    }

    let target = free_folder(output_dir, &safe_name(&info.name));
    rename(staging, &target).await?;
    set_hidden(&target, false);
    // A piece can reach into the file next to it, so one that was left out
    // may still have been started, and every one has been created.
    for file in &info.files {
        if !wanted.iter().any(|kept| kept.index == file.index) {
            let left_out = target.join(file.path.replace('/', std::path::MAIN_SEPARATOR_STR));
            let _ = std::fs::remove_file(left_out);
        }
    }
    remove_empty_folders(&target);
    Ok(target)
}

fn safe_name(name: &str) -> String {
    // The braces as well: Explorer opens a folder called `x.{...}` as whatever
    // the id between them stands for.
    let name = filename::sanitize_component(&name.replace(['{', '}'], "_"));
    if name.trim().is_empty() {
        "torrent".to_string()
    } else {
        name
    }
}

fn free_file(dir: &Path, name: &str) -> PathBuf {
    let target = dir.join(name);
    if !target.exists() {
        return target;
    }
    let text = |part: Option<&std::ffi::OsStr>| {
        part.map(|part| part.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    filename::unique_path(dir, &text(target.file_stem()), &text(target.extension()))
}

fn free_folder(dir: &Path, name: &str) -> PathBuf {
    let mut target = dir.join(name);
    let mut number = 1;
    while target.exists() {
        number += 1;
        target = dir.join(format!("{name} ({number})"));
    }
    target
}

fn remove_empty_folders(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            remove_empty_folders(&entry.path());
            // Fails on one that is not empty, which is the point.
            let _ = std::fs::remove_dir(entry.path());
        }
    }
}

/// Both ends are in the same folder, so this only ever renames. The session
/// lets go of its files a moment after it is told to, and Windows does not
/// move a folder with an open file in it.
async fn rename(from: &Path, to: &Path) -> AppResult<()> {
    let mut tries = 0;
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err) if tries >= 40 => return Err(err.into()),
            Err(_) => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }
}

/// The half-finished folder stands next to the user's own files; hidden, it is
/// not taken for one of them. Cosmetic, so a failure is let go.
#[cfg(windows)]
fn set_hidden(path: &Path, hidden: bool) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL,
    };

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let attributes = if hidden { FILE_ATTRIBUTE_HIDDEN } else { FILE_ATTRIBUTE_NORMAL };
    // SAFETY: `wide` is a nul-terminated path that outlives the call.
    unsafe {
        SetFileAttributesW(wide.as_ptr(), attributes);
    }
}

#[cfg(not(windows))]
fn set_hidden(_: &Path, _: bool) {}

#[cfg(test)]
mod tests {
    use super::*;
    use librqbit::{create_torrent, CreateTorrentOptions, ListenerOptions};

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ud-torrent-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_torrent_is_told_from_any_other_link() {
        let local = if cfg!(windows) { r"C:\a\b.TORRENT" } else { "/a/b.TORRENT" };
        for yes in [
            "magnet:?xt=urn:btih:cab507494d02ebb1178b38f2e9d7be299c86b862",
            "MAGNET:?xt=urn:btih:cab507494d02ebb1178b38f2e9d7be299c86b862",
            "https://example.com/files/a.torrent?key=1",
            local,
        ] {
            assert!(is_torrent_source(yes), "{yes}");
        }
        for no in [
            "https://example.com/a.zip",
            "https://example.com/torrent",
            "https://example.com/?f=a.torrent",
            "b.torrent",
            "magnet",
            "",
        ] {
            assert!(!is_torrent_source(no), "{no}");
        }
    }

    #[test]
    fn a_name_that_leaves_its_folder_is_refused() {
        for good in ["a.mkv", "a b", "ünlü.txt", ".hidden"] {
            assert!(is_plain_name(good), "{good}");
        }
        for bad in ["..", ".", "", "C:evil.exe", "a:b", "a/b", r"a\b"] {
            assert!(!is_plain_name(bad), "{bad}");
        }
    }

    #[test]
    fn a_folder_is_never_named_after_a_shell_object() {
        let name = safe_name("x.{ED7BA470-8E54-465E-825C-99712043E01C}");
        assert!(!name.contains('{') && !name.contains('}'), "{name}");
        assert!(!safe_name("  ").trim().is_empty());
    }

    #[test]
    fn a_cap_is_never_smaller_than_a_block() {
        assert_eq!(limit_of(0), None);
        assert_eq!(u64::from(limit_of(1).unwrap().get()), MIN_LIMIT_BPS);
        assert_eq!(limit_of(1_000_000).unwrap().get(), 1_000_000);
        assert_eq!(limit_of(u64::MAX).unwrap().get(), u32::MAX);
    }

    #[test]
    fn what_is_not_a_torrent_is_refused() {
        for bytes in [&b""[..], b"not a torrent", b"d4:infod6:lengthi1eee"] {
            assert!(matches!(read_info(bytes), Err(AppError::TorrentInvalid(_))));
        }
    }

    #[test]
    fn only_a_folder_this_task_made_is_ever_deleted() {
        let id = format!("test-{}", std::process::id());
        let dir = scratch("marker");
        let theirs = dir.join("holiday photos");
        let ours = dir.join(staging_name(&id));
        std::fs::create_dir_all(&theirs).unwrap();
        std::fs::create_dir_all(&ours).unwrap();

        let point_at = |path: &Path| std::fs::write(marker_path(&id).unwrap(), path.to_string_lossy().as_bytes()).unwrap();
        point_at(&theirs);
        cleanup(&id);
        assert!(theirs.exists());

        point_at(&ours);
        cleanup(&id);
        assert!(!ours.exists());
        assert!(!marker_path(&id).unwrap().exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn quiet() -> SessionOptions {
        SessionOptions {
            dht: None,
            disable_local_service_discovery: true,
            ..Default::default()
        }
    }

    /// The whole way over a real connection, to a peer on this machine: the
    /// listing, leaving a file out, carrying on from what is already there,
    /// and where the result ends up.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrent_downloads_only_the_files_asked_for() {
        let dir = scratch("e2e");
        let shared = dir.join("shared").join("My Album");
        std::fs::create_dir_all(shared.join("cd1")).unwrap();
        let first: Vec<u8> = (0..400_000u32).map(|n| (n % 251) as u8).collect();
        let second: Vec<u8> = (0..300_000u32).map(|n| (n % 241) as u8).collect();
        std::fs::write(shared.join("cd1").join("one.bin"), &first).unwrap();
        std::fs::write(shared.join("two.bin"), &second).unwrap();
        std::fs::write(shared.join("extra.txt"), vec![b'x'; 200_000]).unwrap();

        let spawner = librqbit::spawn_utils::BlockingSpawner::new(2);
        let created = create_torrent(
            &shared,
            CreateTorrentOptions {
                piece_length: Some(32 * 1024),
                ..Default::default()
            },
            &spawner,
        )
        .await
        .unwrap();
        let bytes = created.as_bytes().unwrap();

        let seeder = Session::new_with_opts(
            dir.join("seeder"),
            SessionOptions {
                listen: Some(ListenerOptions {
                    listen_addr: "127.0.0.1:0".parse().unwrap(),
                    ipv4_only: true,
                    ..Default::default()
                }),
                ..quiet()
            },
        )
        .await
        .unwrap();
        let seeding = seeder
            .add_torrent(
                AddTorrent::from_bytes(bytes.clone()),
                Some(AddTorrentOptions {
                    overwrite: true,
                    output_folder: Some(shared.to_string_lossy().into_owned()),
                    ..Default::default()
                }),
            )
            .await
            .unwrap()
            .into_handle()
            .unwrap();
        seeding.wait_until_completed().await.unwrap();
        let peer = SocketAddr::from(([127, 0, 0, 1], seeder.listen_addr().unwrap().port()));

        let torrent = parse(bytes).unwrap();
        assert_eq!(torrent.info.name, "My Album");
        assert_eq!(torrent.info.files.len(), 3);
        assert_eq!(torrent.info.total_size, 900_000);
        let only: Vec<usize> = torrent
            .info
            .files
            .iter()
            .filter(|file| file.path != "extra.txt")
            .map(|file| file.index)
            .collect();

        let output = dir.join("output");
        let staging = output.join(".udm-test");
        // Part of an earlier run: the first file is already all there.
        std::fs::create_dir_all(staging.join("cd1")).unwrap();
        std::fs::write(staging.join("cd1").join("one.bin"), &first).unwrap();

        let leecher = Session::new_with_opts(dir.join("leecher"), quiet()).await.unwrap();
        let control = TaskControl::new();
        let mut ignore = |_: DownloadProgress| {};
        tokio::time::timeout(
            Duration::from_secs(60),
            fetch(&leecher, &torrent, Some(&only), &staging, vec![peer], &control, &mut ignore),
        )
        .await
        .expect("the download did not finish in time")
        .unwrap();

        let wanted = wanted_files(&torrent.info, Some(&only));
        let saved = move_out(&torrent.info, &wanted, &staging, &output).await.unwrap();
        assert_eq!(saved, output.join("My Album"));
        assert_eq!(std::fs::read(saved.join("cd1").join("one.bin")).unwrap(), first);
        assert_eq!(std::fs::read(saved.join("two.bin")).unwrap(), second);
        assert!(!saved.join("extra.txt").exists());
        assert!(!staging.exists());

        // Stopped before it starts, it unwinds as any other transfer does.
        control.cancel();
        let stopped = fetch(&leecher, &torrent, None, &staging, vec![peer], &control, &mut ignore).await;
        assert!(matches!(stopped, Err(AppError::Canceled)));

        leecher.stop().await;
        seeder.stop().await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}

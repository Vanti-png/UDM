//! Finished files: opening one, showing where it is, handing it to another app.
//!
//! These used to be the opener plugin's own JS commands. Its `open_path` refuses
//! every path outside a scope this app never configured -- which is what made
//! every finished row claim its file was gone -- and the scope that would let it
//! through would let the page start any program on the disk, since the shell
//! "opens" a program by running it. So a file is checked here first: that it is
//! named by a full path, that it is still there (which has a code of its own,
//! `fileMissing`), and, before it is opened, that it is a kind of file that runs
//! nothing. Only then is it handed to the system. Sharing only copies the file,
//! so any kind may be shared, except the app's own data.
//!
//! Why a list of kinds rather than "only the paths the app recorded": those
//! live in four places (the queue, the history, the conversions held in memory
//! and the editor's export), two of which are never written down, and the page
//! can already read any file it likes through `allow_media_preview`. Opening a
//! picture or a song in its own app grants nothing that was not there before.
//! Starting a program is the one thing the page must never be able to do, and a
//! list of what may be opened fails closed: a trailing dot, no extension at all
//! or a type nobody thought of all come out as something not on it.
//!
//! A download can be any kind of file, a program included, and its row opens it
//! too. What is not on the list is opened only if it is a download the app
//! recorded, and only once the user says yes in a window of the system's, which
//! the page can neither draw nor answer.
//!
//! The opener's Rust functions are not held to the webview's scope. That is
//! what lets this module use them, and why nothing but this module should.

use std::io;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::commands::AppState;
use crate::error::{AppError, AppResult};

/// The kinds of file that open without a question: the containers a download, a
/// conversion or an export ends in, the pictures a gallery saves, and the
/// archives and documents a plain download often is. A download keeps the
/// extension yt-dlp reported for its stream, so the list is generous. Nothing
/// on it runs anything, which is why documents that can carry macros are not on
/// it. A name that is not (a program, a script, a shortcut, no extension at
/// all, yt-dlp's `unknown_video` or `bin`) is asked about first.
///
/// A name like `x.exe:clip.mp4` has the extension `mp4` too. That is an
/// alternate stream of a file, not a program, and the shell picks what opens
/// it by that same `.mp4`, so nothing is run.
const OPENABLE: &[&str] = &[
    // video
    "mp4", "m4v", "mov", "mkv", "webm", "avi", "flv", "f4v", "ts", "mts", "m2ts", "mpg", "mpeg",
    "3gp", "3g2", "ogv", "wmv", "asf",
    // sound
    "mp3", "m4a", "m4b", "aac", "wav", "flac", "opus", "ogg", "oga", "mka", "weba", "wma", "aiff",
    "aif", "amr", "ac3", "eac3", "mp2",
    // pictures
    "jpg", "jpeg", "jfif", "png", "webp", "gif", "avif", "bmp", "tif", "tiff", "heic", "heif",
    "jxl", "ico", "tga", "jp2",
    // archives
    "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst",
    // documents
    "pdf", "epub", "txt", "md", "csv", "json", "srt", "vtt", "docx", "xlsx", "pptx", "odt", "ods",
    "odp",
];

/// What ShellExecuteEx reports when the user closed "How do you want to open
/// this file?" without choosing. Nothing failed, so nothing is said.
const ERROR_CANCELLED: i32 = 1223;

/// The file `raw` names, if it is still there and is a file.
fn checked_file(raw: &str) -> AppResult<PathBuf> {
    let path = checked_item(raw)?;
    if path.is_dir() {
        return Err(AppError::Other(format!("{} is not a file", path.display())));
    }
    Ok(path)
}

/// The same for a file or a folder: a torrent of several files is saved as
/// one.
fn checked_item(raw: &str) -> AppResult<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(AppError::Other("no file was named".into()));
    }
    // A relative name would be resolved against wherever the process happens
    // to be running from, which is never where a download was saved. On
    // Windows this also turns away `\clip.mp4` and `C:clip.mp4`, which lean
    // on the current drive and the current folder on it.
    if !Path::new(raw).is_absolute() {
        return Err(AppError::Other(format!("{raw} is not a full path")));
    }
    // On Windows this also drops trailing dots and spaces the way the shell
    // will, so `evil.exe.` is judged as the `evil.exe` it would open.
    let path = std::path::absolute(raw)?;
    match std::fs::metadata(&path) {
        Err(err) if gone(&err) => Err(AppError::FileMissing(path.display().to_string())),
        Err(err) => Err(err.into()),
        Ok(meta) if !meta.is_file() && !meta.is_dir() => {
            Err(AppError::Other(format!("{} is not a file", path.display())))
        }
        Ok(_) => Ok(path),
    }
}

/// A missing file, folder or drive. On Windows also: an invalid drive (15),
/// a drive with nothing in it (21, a card reader or an unplugged stick), and a
/// network path or share that is not there (53, 67).
fn gone(err: &io::Error) -> bool {
    err.kind() == io::ErrorKind::NotFound
        || (cfg!(windows) && matches!(err.raw_os_error(), Some(15 | 21 | 53 | 67)))
}

/// Whether this is a kind of file that runs nothing (see `OPENABLE`).
fn openable(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| OPENABLE.contains(&ext.to_ascii_lowercase().as_str()))
}

/// What may be handed to the system, and on what terms.
#[derive(Debug, PartialEq)]
enum Opening {
    Now(PathBuf),
    /// It may be a program: only if the user says so.
    AfterAsking(PathBuf),
}

/// Both checks, for what is about to be handed to another program. `recorded`
/// says whether a path, spelled exactly so, is a download of the app's. A
/// folder opens in a folder window and runs nothing -- unless its name ends in
/// an id in braces, which the shell opens as the object the id stands for.
fn handable(raw: &str, recorded: impl FnOnce(&str) -> AppResult<bool>) -> AppResult<Opening> {
    let file = checked_item(raw)?;
    if file.is_dir() {
        return match file.to_string_lossy().contains('{') {
            false => Ok(Opening::Now(file)),
            true => Err(AppError::Other(format!(
                "{} is not a folder this app opens",
                file.display()
            ))),
        };
    }
    if openable(&file) {
        Ok(Opening::Now(file))
    } else if recorded(raw)? {
        Ok(Opening::AfterAsking(file))
    } else {
        Err(AppError::Other(format!(
            "{} is neither a kind of file this app opens nor one of its downloads",
            file.display()
        )))
    }
}

/// Whether a download ended up at `path`. The history can be cleared while the
/// finished row is still in the list, so both are looked in.
fn downloaded(state: &AppState, path: &str) -> AppResult<bool> {
    let listed = state
        .queue
        .list()
        .iter()
        .any(|task| task.output_path.as_deref() == Some(path));
    Ok(listed || state.db.history_has_file(path)?)
}

/// Ask, in a window of the system's, whether to open what may be a program.
/// Waits for the answer, so never on the main thread.
fn allowed_to_run(app: &AppHandle, file: &Path, language: &str) -> bool {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let (title, text, yes, no) = match language {
        "tr" => (
            "Bu dosya açılsın mı?",
            "Bu tür dosyalar bilgisayarında program çalıştırabilir. Yalnızca kaynağına güveniyorsan aç.",
            "Aç",
            "Vazgeç",
        ),
        _ => (
            "Open this file?",
            "Files of this kind can run programs on your computer. Open it only if you trust where it came from.",
            "Open",
            "Cancel",
        ),
    };
    let mut question = app
        .dialog()
        .message(format!("{name}\n\n{text}"))
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(yes.into(), no.into()));
    if let Some(window) = app.get_webview_window("main") {
        question = question.parent(&window);
    }
    question.blocking_show()
}

/// For sharing: any kind of file, since a copy runs nothing, but never one of
/// the app's own (the database, the browser link's session).
fn shareable(raw: &str) -> AppResult<PathBuf> {
    let file = checked_file(raw)?;
    if inside(&file, crate::paths::root()?) {
        return Err(AppError::Other(format!(
            "{} belongs to the app and is not shared",
            file.display()
        )));
    }
    Ok(file)
}

/// Compared after resolving links and short names, which would otherwise let
/// another spelling of the folder through. Unresolvable counts as inside.
fn inside(file: &Path, dir: &Path) -> bool {
    match (std::fs::canonicalize(file), std::fs::canonicalize(dir)) {
        (Ok(file), Ok(dir)) => file.starts_with(dir),
        _ => true,
    }
}

/// Runs on a thread that may wait. A network drive that has gone away can
/// keep `metadata` waiting for the network's timeout, and ShellExecute can
/// stall on one, and neither may hold an async worker while it does.
async fn on_worker<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| AppError::Other(format!("the file could not be looked at: {err}")))?
}

/// Open a finished file in the app the system has for its type, or, once the
/// user agrees, run it if it is a program. Saying no is not a failure.
pub async fn open(app: AppHandle, raw: String) -> AppResult<()> {
    on_worker(move || {
        let state = app.state::<AppState>();
        let file = match handable(&raw, |path| downloaded(&state, path))? {
            Opening::Now(file) => file,
            Opening::AfterAsking(file) => {
                if !allowed_to_run(&app, &file, &state.settings().language) {
                    return Ok(());
                }
                file
            }
        };
        // ShellExecute's documentation asks for COM on the calling thread:
        // what opens the file may be a shell extension or a Store app.
        #[cfg(windows)]
        let _com = Com::sta();
        settle(
            tauri_plugin_opener::open_path(&file, None::<&str>),
            "the file could not be opened",
        )
    })
    .await
}

/// Show where a finished file is, selected in its folder window.
pub async fn reveal(app: AppHandle, raw: String) -> AppResult<()> {
    let _ = app;
    on_worker(move || {
        let file = checked_item(&raw)?;
        // No type check: selecting a file in a folder window runs nothing.
        // The plugin sets COM up on this thread itself, and never takes it
        // down again; a blocking-pool thread stays in that apartment after a
        // reveal, as an async worker did when the page called it.
        settle(
            tauri_plugin_opener::reveal_item_in_dir(&file),
            "the folder could not be shown",
        )
    })
    .await
}

/// Whether a finished file may be shared.
pub async fn check_shareable(raw: String) -> AppResult<()> {
    on_worker(move || shareable(&raw).map(drop)).await
}

/// Put a finished file on the clipboard, as copying it in Explorer would.
pub async fn copy(raw: String) -> AppResult<()> {
    on_worker(move || put_on_clipboard(&shareable(&raw)?)).await
}

/// Keep in sync with `ShareTarget` in `src/services/ipc.ts`.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShareTarget {
    Whatsapp,
    Telegram,
    Discord,
}

impl ShareTarget {
    fn addresses(self) -> (&'static str, &'static str) {
        match self {
            Self::Whatsapp => ("whatsapp", "https://web.whatsapp.com/"),
            Self::Telegram => ("tg", "https://web.telegram.org/"),
            Self::Discord => ("discord", "https://discord.com/app"),
        }
    }
}

/// Copy a finished file and bring up the app it is meant for. None of these
/// takes a file from outside, so the user pastes it into a chat.
pub async fn share_to(raw: String, target: ShareTarget) -> AppResult<()> {
    on_worker(move || {
        put_on_clipboard(&shareable(&raw)?)?;
        let (scheme, web) = target.addresses();
        let address = if registered(scheme) {
            format!("{scheme}://")
        } else {
            web.to_string()
        };
        #[cfg(windows)]
        let _com = Com::sta();
        settle(
            tauri_plugin_opener::open_url(address, None::<&str>),
            "the app could not be opened",
        )
    })
    .await
}

#[cfg(windows)]
fn put_on_clipboard(file: &Path) -> AppResult<()> {
    arboard::Clipboard::new()
        .and_then(|mut clipboard| clipboard.set().file_list(&[file]))
        .map_err(|err| AppError::Other(format!("the file could not be copied: {err}")))
}

#[cfg(not(windows))]
fn put_on_clipboard(_: &Path) -> AppResult<()> {
    Err(AppError::Other("copying files is not available on this system".into()))
}

#[cfg(windows)]
fn registered(scheme: &str) -> bool {
    winreg::RegKey::predef(winreg::enums::HKEY_CLASSES_ROOT)
        .open_subkey(scheme)
        .and_then(|key| key.get_raw_value("URL Protocol"))
        .is_ok()
}

#[cfg(not(windows))]
fn registered(_: &str) -> bool {
    false
}

/// The logs folder, for a support request. It takes no path, so it cannot be
/// pointed anywhere else. The current log is selected in it when there is one,
/// which goes the same way as a row's folder button; opening the bare folder
/// is only for the first minutes of an install that has not logged anything.
pub async fn open_log_dir() -> AppResult<()> {
    on_worker(|| {
        let dir = crate::paths::logs_dir()?;
        let log = dir.join("app.log");
        if log.is_file() {
            settle(
                tauri_plugin_opener::reveal_item_in_dir(&log),
                "the logs folder could not be shown",
            )
        } else {
            #[cfg(windows)]
            let _com = Com::sta();
            settle(
                tauri_plugin_opener::open_path(&dir, None::<&str>),
                "the logs folder could not be shown",
            )
        }
    })
    .await
}

/// What a launch through the opener came to.
fn settle(result: Result<(), tauri_plugin_opener::Error>, doing: &str) -> AppResult<()> {
    match result {
        Ok(()) => Ok(()),
        Err(tauri_plugin_opener::Error::Io(err))
            if cfg!(windows) && err.raw_os_error() == Some(ERROR_CANCELLED) =>
        {
            Ok(())
        }
        // Gone in the moment between the check and the launch.
        Err(tauri_plugin_opener::Error::Io(err)) if gone(&err) => {
            Err(AppError::FileMissing(err.to_string()))
        }
        // `Error` is non_exhaustive.
        Err(err) => Err(AppError::Other(format!("{doing}: {err}"))),
    }
}

/// COM for this thread while the guard lives. Undone only if this call is the
/// one that did it (S_OK, or S_FALSE for a thread already in the same
/// apartment); a thread already in the other one (RPC_E_CHANGED_MODE) is left
/// as it was.
#[cfg(windows)]
struct Com(bool);

#[cfg(windows)]
impl Com {
    fn sta() -> Self {
        use windows::Win32::System::Com::{
            CoInitializeEx, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        };
        // SAFETY: balanced by `Drop` on this same thread.
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
        Com(hr.is_ok())
    }
}

#[cfg(windows)]
impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: pairs the successful CoInitializeEx above.
            unsafe { windows::Win32::System::Com::CoUninitialize() };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ud-files-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn nothing_recorded(_: &str) -> AppResult<bool> {
        Ok(false)
    }

    #[test]
    fn a_file_that_is_gone_is_missing_not_failed() {
        let dir = scratch("gone");
        let err = checked_file(&text(&dir.join("gone.mp4"))).unwrap_err();
        assert!(matches!(err, AppError::FileMissing(_)), "{err:?}");
        assert_eq!(err.code(), "fileMissing");
        assert!(!err.retryable());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_in_a_folder_that_is_gone_is_missing() {
        let dir = scratch("no-folder");
        let err = checked_file(&text(&dir.join("no-such-dir").join("clip.mp4"))).unwrap_err();
        assert_eq!(err.code(), "fileMissing");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_folder_is_refused_but_not_called_missing() {
        let dir = scratch("folder");
        let err = checked_file(&text(&dir)).unwrap_err();
        assert_ne!(err.code(), "fileMissing");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A torrent's folder is opened and shown; sharing one is refused.
    #[test]
    fn a_folder_is_opened_unless_its_name_is_a_shell_object() {
        let dir = scratch("open-folder");
        assert!(handable(&text(&dir), nothing_recorded).is_ok());
        assert!(shareable(&text(&dir)).is_err());
        let object = dir.join("x.{ED7BA470-8E54-465E-825C-99712043E01C}");
        std::fs::create_dir_all(&object).unwrap();
        assert!(handable(&text(&object), |_| Ok(true)).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Refused before anything is looked up: had the name been resolved
    /// against the working directory, the answer would have been "missing".
    #[test]
    fn a_relative_name_is_refused() {
        let mut names = vec!["clip.mp4", "./clip.mp4", "../clip.mp4"];
        if cfg!(windows) {
            names.extend([r"\clip.mp4", "C:clip.mp4"]);
        }
        for name in names {
            let err = checked_file(name).unwrap_err();
            assert_ne!(err.code(), "fileMissing", "{name}");
        }
        assert!(checked_file("   ").is_err());
    }

    #[test]
    fn an_existing_media_file_passes_both_checks() {
        let dir = scratch("present");
        let clip = dir.join("clip.mp4");
        std::fs::write(&clip, b"x").unwrap();
        let file = checked_file(&text(&clip)).unwrap();
        assert!(openable(&file));
        let opening = handable(&format!("  {}  ", text(&clip)), nothing_recorded).unwrap();
        assert_eq!(opening, Opening::Now(file));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn archives_and_documents_open_without_a_question() {
        for name in ["scrcpy-win64-v5.0.1.zip", "x.rar", "x.7z", "x.tar.gz", "x.pdf", "x.docx"] {
            assert!(openable(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn a_program_is_opened_only_if_it_was_downloaded_and_only_after_asking() {
        let dir = scratch("program");
        for name in ["setup.exe", "setup.msi", "run.bat", "noext"] {
            let file = dir.join(name);
            std::fs::write(&file, b"x").unwrap();
            let raw = text(&file);
            assert!(handable(&raw, nothing_recorded).is_err(), "{name}");
            let opening = handable(&raw, |path| Ok(path == raw)).unwrap();
            assert_eq!(opening, Opening::AfterAsking(file), "{name}");
        }
        let gone = handable(&text(&dir.join("gone.exe")), |_| Ok(true)).unwrap_err();
        assert_eq!(gone.code(), "fileMissing");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A container the app learns to write must be one its rows can open.
    #[test]
    fn every_format_the_app_writes_is_openable() {
        use crate::providers::detect::{AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS};
        let written = VIDEO_EXTENSIONS
            .iter()
            .chain(AUDIO_EXTENSIONS)
            .chain(IMAGE_EXTENSIONS)
            .chain(crate::export::CONTAINERS.iter())
            .copied()
            .map(str::to_string)
            .chain(
                crate::converter::catalogue()
                    .into_iter()
                    .map(|format| crate::converter::extension_for(&format.id).to_string()),
            );
        for ext in written {
            assert!(openable(Path::new(&format!("x.{ext}"))), "{ext}");
        }
    }

    #[test]
    fn programs_scripts_and_shortcuts_are_never_opened_unasked() {
        let names = [
            "setup.exe", "run.bat", "run.cmd", "x.com", "x.scr", "x.lnk", "x.url", "x.hta", "x.js",
            "x.vbs", "x.ps1", "x.msi", "x.reg", "x.cpl", "x.jar", "x.py", "x.apk", "x.html",
            "x.svg", "x.docm", "x.iso", "noext", "x.bin", "x.unknown_video", "x.mp4.exe", "x.",
        ];
        for name in names {
            assert!(!openable(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn any_kind_of_file_may_be_shared() {
        let dir = scratch("share-any");
        for name in ["setup.exe", "archive.zip", "notes.pdf", "noext"] {
            std::fs::write(dir.join(name), b"x").unwrap();
            assert!(shareable(&text(&dir.join(name))).is_ok(), "{name}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_in_the_apps_folder_is_inside_it_however_it_is_spelled() {
        let dir = scratch("share-inside");
        let data = dir.join("data");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("library.db"), b"x").unwrap();
        assert!(inside(&data.join("library.db"), &data));
        assert!(inside(&dir.join("data").join("..").join("data").join("library.db"), &data));
        assert!(!inside(&dir.join("data"), &data.join("library.db")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_apps_own_folder_is_not_shared() {
        let own = crate::paths::root()
            .unwrap()
            .join(format!("ud-share-test-{}.mp4", std::process::id()));
        std::fs::write(&own, b"x").unwrap();
        let refused = shareable(&own.to_string_lossy());
        let _ = std::fs::remove_file(&own);
        assert_ne!(refused.unwrap_err().code(), "fileMissing");
    }

    #[test]
    fn extension_case_does_not_matter() {
        assert!(openable(Path::new("CLIP.MP4")));
        assert!(openable(Path::new("Photo.JPG")));
    }

    #[cfg(windows)]
    #[test]
    fn a_trailing_dot_cannot_hide_a_program() {
        let dir = scratch("trailing-dot");
        std::fs::write(dir.join("evil.exe"), b"").unwrap();
        let file = checked_file(&format!(r"{}\evil.exe.", dir.display())).unwrap();
        assert_eq!(file.extension().and_then(|ext| ext.to_str()), Some("exe"));
        assert!(!openable(&file));
        assert!(handable(&format!(r"{}\evil.exe. ", dir.display()), nothing_recorded).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_launch_that_found_nothing_is_missing() {
        let found_nothing = tauri_plugin_opener::Error::Io(io::Error::from_raw_os_error(2));
        assert_eq!(settle(Err(found_nothing), "x").unwrap_err().code(), "fileMissing");
    }

    #[cfg(windows)]
    #[test]
    fn closing_open_with_is_not_a_failure() {
        let cancelled = tauri_plugin_opener::Error::Io(io::Error::from_raw_os_error(ERROR_CANCELLED));
        assert!(settle(Err(cancelled), "x").is_ok());
    }

    #[test]
    fn any_other_refusal_is_not_called_missing() {
        let refused = settle(Err(tauri_plugin_opener::Error::UnsupportedPlatform), "x").unwrap_err();
        assert_eq!(refused.code(), "unknown");
        let denied = tauri_plugin_opener::Error::Io(io::Error::from_raw_os_error(5));
        assert_ne!(settle(Err(denied), "x").unwrap_err().code(), "fileMissing");
    }

    #[test]
    fn file_missing_reads_as_its_own_error() {
        let info = AppError::FileMissing("x".into()).to_info();
        assert_eq!(info.code, "fileMissing");
        assert!(!info.retryable);
        assert_eq!(info.title, "File moved or deleted");
    }
}

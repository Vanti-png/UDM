//! User settings: shape, defaults and validation.
//!
//! Persisted as a single JSON blob in the `settings` table rather than one row
//! per key. The whole object is small, always read and written together, and
//! this keeps adding a field to a one-line change.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::model::{DownloadMode, QualityPreference};
use crate::paths;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThemePreference {
    Dark,
    Light,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HotkeyAction {
    PasteUrl,
    Download,
    OpenDownloads,
    OpenSettings,
}

impl HotkeyAction {
    pub const ALL: [HotkeyAction; 4] = [
        Self::PasteUrl,
        Self::Download,
        Self::OpenDownloads,
        Self::OpenSettings,
    ];

    fn default_accelerator(self) -> &'static str {
        match self {
            Self::PasteUrl => "Ctrl+V",
            Self::Download => "Ctrl+Enter",
            Self::OpenDownloads => "Ctrl+Shift+D",
            Self::OpenSettings => "Ctrl+,",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    // General
    pub start_with_windows: bool,
    pub minimize_to_tray: bool,
    pub close_to_tray: bool,
    pub clipboard_monitoring: bool,
    pub notifications_enabled: bool,
    pub notify_on_complete: bool,
    pub notify_on_error: bool,

    // Downloads
    pub download_dir: String,
    pub default_mode: DownloadMode,
    pub default_quality: QualityPreference,
    pub default_container: Option<String>,
    pub max_concurrent_downloads: u32,
    pub auto_retry_count: u32,
    pub filename_template: String,
    /// Connections one download may open on a host that allows it. See
    /// `downloader::segmented`. `serde(default)` for the reason given on
    /// `browser_link_enabled`.
    #[serde(default = "default_connections")]
    pub connections_per_download: u32,
    /// The whole app's download speed cap in KB/s; zero is no cap.
    #[serde(default)]
    pub speed_limit_kbps: u64,
    /// Windows opens `magnet:` links and `.torrent` files with this app. Off
    /// until the user asks: another program may be doing that job. See
    /// `open_with`.
    #[serde(default)]
    pub handle_torrent_links: bool,

    // Appearance
    pub theme: ThemePreference,
    /// The accent colour as `#rrggbb`. The window derives the rest of it.
    #[serde(default = "default_accent")]
    pub accent: String,
    pub language: String,
    pub reduce_motion: bool,
    pub show_animated_background: bool,

    // Performance
    pub low_resource_mode: bool,
    pub hardware_acceleration: bool,
    pub cache_limit_mb: u64,

    // Advanced
    pub ffmpeg_path: Option<String>,
    pub engine_path: Option<String>,
    pub network_timeout_sec: u64,
    pub proxy_url: Option<String>,
    pub custom_user_agent: Option<String>,
    pub debug_logging: bool,

    /// Whether a signed-in browser may lend the app its YouTube and TikTok
    /// sessions, for content the user pays for or is old enough for. One
    /// switch for both; the extension has one for each. Desktop only; see
    /// `bridge`.
    ///
    /// On by default, because nothing happens until the user deliberately
    /// installs the extension and presses Connect -- making them find a toggle
    /// first would only add a step to the flow they are most likely to abandon.
    ///
    /// `serde(default)` is not decoration here. This blob has no migration:
    /// `load_settings` parses it with `unwrap_or_default()`, so a field missing
    /// from an older install makes the whole object fail to parse and silently
    /// resets every preference the user ever changed.
    #[serde(default = "default_browser_link")]
    pub browser_link_enabled: bool,

    #[serde(deserialize_with = "known_hotkeys")]
    pub hotkeys: BTreeMap<HotkeyAction, String>,

    pub onboarding_complete: bool,
}

pub const DEFAULT_FILENAME_TEMPLATE: &str = "{creator} - {title} [{quality}]";

impl Default for Settings {
    fn default() -> Self {
        Self {
            start_with_windows: false,
            minimize_to_tray: true,
            close_to_tray: false,
            // Android announces every clipboard read with a banner, and its share
            // sheet is the natural way to hand a link over anyway.
            clipboard_monitoring: !cfg!(target_os = "android"),
            notifications_enabled: true,
            notify_on_complete: true,
            notify_on_error: true,

            download_dir: paths::default_download_dir().to_string_lossy().into_owned(),
            default_mode: DownloadMode::Video,
            default_quality: QualityPreference::Best,
            default_container: None,
            max_concurrent_downloads: 3,
            auto_retry_count: 2,
            filename_template: DEFAULT_FILENAME_TEMPLATE.to_string(),
            connections_per_download: default_connections(),
            speed_limit_kbps: 0,
            handle_torrent_links: false,

            theme: ThemePreference::Dark,
            accent: default_accent(),
            language: "en".to_string(),
            reduce_motion: false,
            show_animated_background: true,

            low_resource_mode: false,
            // The GPU pass is an NVIDIA encoder; a phone would only ever fail it.
            hardware_acceleration: !cfg!(target_os = "android"),
            cache_limit_mb: 256,

            ffmpeg_path: None,
            engine_path: None,
            network_timeout_sec: 30,
            proxy_url: None,
            custom_user_agent: None,
            debug_logging: false,

            browser_link_enabled: default_browser_link(),

            hotkeys: HotkeyAction::ALL
                .iter()
                .map(|action| (*action, action.default_accelerator().to_string()))
                .collect(),

            onboarding_complete: false,
        }
    }
}

impl Settings {
    /// Clamp anything that could destabilise the app if a stale or hand-edited
    /// config carried an out-of-range value.
    pub fn sanitize(&mut self) {
        self.max_concurrent_downloads = self.max_concurrent_downloads.clamp(1, 10);
        self.auto_retry_count = self.auto_retry_count.min(10);
        self.connections_per_download = self
            .connections_per_download
            .clamp(1, crate::downloader::segmented::MAX_CONNECTIONS);
        // A hundred gigabytes a second is no cap at all; past it the figure
        // could only overflow the conversion to bytes.
        self.speed_limit_kbps = self.speed_limit_kbps.min(100 * 1024 * 1024);
        self.network_timeout_sec = self.network_timeout_sec.clamp(5, 600);
        self.cache_limit_mb = self.cache_limit_mb.clamp(32, 8192);

        if self.filename_template.trim().is_empty() {
            self.filename_template = DEFAULT_FILENAME_TEMPLATE.to_string();
        }
        if self.download_dir.trim().is_empty() {
            self.download_dir = paths::default_download_dir().to_string_lossy().into_owned();
        }
        if !matches!(self.language.as_str(), "en" | "tr") {
            self.language = "en".to_string();
        }

        if !is_hex_color(&self.accent) {
            self.accent = default_accent();
        }

        // Empty strings from cleared text fields mean "unset", not "use ''".
        normalize_optional(&mut self.proxy_url);
        normalize_optional(&mut self.custom_user_agent);
        normalize_optional(&mut self.ffmpeg_path);
        normalize_optional(&mut self.engine_path);

        for action in HotkeyAction::ALL {
            self.hotkeys
                .entry(action)
                .or_insert_with(|| action.default_accelerator().to_string());
        }
    }
}

/// Armed wherever the browser link can exist at all, which is the desktop
/// build. A phone has no desktop browser to link to, so it stores `false`
/// rather than a preference that could never take effect.
fn default_browser_link() -> bool {
    cfg!(windows)
}

/// Eight is what download managers have long settled on: enough to fill most
/// lines, few enough that hosts rarely object. A phone's radio gains little
/// past four.
fn default_connections() -> u32 {
    if cfg!(target_os = "android") {
        4
    } else {
        8
    }
}

/// The logo's colour. Mirrored by `DEFAULT_ACCENT` in `src/lib/accent.ts`.
fn default_accent() -> String {
    "#ff4000".to_string()
}

fn is_hex_color(value: &str) -> bool {
    value
        .strip_prefix('#')
        .is_some_and(|digits| digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// The shortcuts this version knows, leaving out any it does not. An action
/// that has been retired -- opening the History screen was one -- is still
/// there in what an older version saved, and refusing it would refuse the
/// whole object with it.
fn known_hotkeys<'de, D>(deserializer: D) -> Result<BTreeMap<HotkeyAction, String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let stored = BTreeMap::<String, String>::deserialize(deserializer)?;
    Ok(stored
        .into_iter()
        .filter_map(|(name, accelerator)| {
            let action = serde_json::from_value(serde_json::Value::String(name)).ok()?;
            Some((action, accelerator))
        })
        .collect())
}

fn normalize_optional(value: &mut Option<String>) {
    if let Some(inner) = value {
        if inner.trim().is_empty() {
            *value = None;
        } else {
            *inner = inner.trim().to_string();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What an install from before the accent, the torrents and the merged
    /// Downloads screen has stored. If it stopped parsing, every preference on
    /// that machine would go back to its default without a word.
    #[test]
    fn settings_saved_by_an_older_version_still_load() {
        let mut stored = serde_json::to_value(Settings {
            max_concurrent_downloads: 7,
            ..Settings::default()
        })
        .unwrap();
        let fields = stored.as_object_mut().unwrap();
        fields.remove("accent");
        fields.remove("handleTorrentLinks");
        fields["hotkeys"]["openHistory"] = "Ctrl+Shift+H".into();
        fields["hotkeys"]["openDownloads"] = "Ctrl+J".into();

        let settings: Settings = serde_json::from_value(stored).unwrap();
        assert_eq!(settings.max_concurrent_downloads, 7);
        assert_eq!(settings.accent, "#ff4000");
        assert!(!settings.handle_torrent_links);
        assert_eq!(settings.hotkeys[&HotkeyAction::OpenDownloads], "Ctrl+J");
        assert_eq!(settings.hotkeys.len(), HotkeyAction::ALL.len());
    }

    #[test]
    fn an_accent_that_is_not_a_colour_is_put_back() {
        for bad in ["", "red", "#fff", "#12345g", "#1234567"] {
            let mut settings = Settings { accent: bad.into(), ..Settings::default() };
            settings.sanitize();
            assert_eq!(settings.accent, "#ff4000", "{bad}");
        }
        let mut settings = Settings { accent: "#2468E0".into(), ..Settings::default() };
        settings.sanitize();
        assert_eq!(settings.accent, "#2468E0");
    }
}

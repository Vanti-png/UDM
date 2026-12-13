//! Torrents opened from outside: a magnet link pressed in a browser, or a
//! `.torrent` file opened in Explorer.
//!
//! Windows starts the program registered for them with the link or the path as
//! its argument. A running copy is handed the arguments of the new one (see
//! `lib.rs`), so both ways end in [`accept`], and the window takes what is
//! waiting with [`take`].
//!
//! The registration is the user's to make: another program may be doing this
//! job, so it is off until it is asked for, what was there before is
//! remembered, and turning it off puts that back. Like the browser link's, it
//! stays in the user's own hive.

use std::sync::Mutex;

use crate::downloader::torrent;

/// Something was opened with the app; the window should [`take`] it.
pub const EVENT_OPENED: &str = "torrent://opened";

static WAITING: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Keep whatever torrents are among a launch's arguments. Says whether there
/// were any.
pub fn accept(args: impl IntoIterator<Item = String>) -> bool {
    let opened: Vec<String> = args
        .into_iter()
        .filter(|arg| torrent::is_torrent_source(arg))
        .collect();
    if opened.is_empty() {
        return false;
    }
    WAITING
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .extend(opened);
    true
}

/// Everything opened since the last call, oldest first.
pub fn take() -> Vec<String> {
    std::mem::take(&mut *WAITING.lock().unwrap_or_else(|err| err.into_inner()))
}

#[cfg(windows)]
pub use registry::apply;

#[cfg(not(windows))]
pub fn apply(_: bool) -> crate::error::AppResult<()> {
    Ok(())
}

#[cfg(windows)]
mod registry {
    use std::io;

    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    use crate::error::AppResult;

    const APP_NAME: &str = "Universal Download Manager";
    const PROG_ID: &str = "UniversalDownloadManager.Torrent";
    const OWN_KEY: &str = r"Software\UniversalDownloadManager";
    const CLASSES: &str = r"Software\Classes";

    /// Register the app for magnet links and `.torrent` files, or take that
    /// back. Registering again is how a moved or updated copy corrects the
    /// path, so it is done on every launch while the setting is on.
    pub fn apply(enabled: bool) -> AppResult<()> {
        let exe = std::env::current_exe()?.to_string_lossy().into_owned();
        let hive = RegKey::predef(HKEY_CURRENT_USER);
        if enabled {
            register(&hive, &exe)?;
        } else {
            unregister(&hive, &exe)?;
        }
        announce();
        Ok(())
    }

    fn command_for(exe: &str) -> String {
        format!("\"{exe}\" \"%1\"")
    }

    fn read(hive: &RegKey, key: &str, name: &str) -> Option<String> {
        hive.open_subkey(key)
            .ok()?
            .get_value::<String, _>(name)
            .ok()
            .filter(|value| !value.is_empty())
    }

    fn write(hive: &RegKey, key: &str, name: &str, value: &str) -> io::Result<()> {
        let (key, _) = hive.create_subkey(key)?;
        key.set_value(name, &value.to_string())
    }

    fn remove(hive: &RegKey, key: &str) {
        // Already gone is what was wanted.
        let _ = hive.delete_subkey_all(key);
    }

    fn previous_key() -> String {
        format!(r"{OWN_KEY}\Previous")
    }

    pub(super) fn register(hive: &RegKey, exe: &str) -> io::Result<()> {
        let command = command_for(exe);
        let magnet = format!(r"{CLASSES}\magnet");
        let magnet_command = format!(r"{magnet}\shell\open\command");
        let extension = format!(r"{CLASSES}\.torrent");
        let prog = format!(r"{CLASSES}\{PROG_ID}");

        // What another program had, to be put back later. Only what is not
        // already this app's, under whatever path it was then.
        if let Some(theirs) = read(hive, &magnet_command, "") {
            if read(hive, &magnet, "Owner").as_deref() != Some(PROG_ID) {
                write(hive, &previous_key(), "magnet", &theirs)?;
            }
        }
        if let Some(theirs) = read(hive, &extension, "") {
            if theirs != PROG_ID {
                write(hive, &previous_key(), "torrent", &theirs)?;
            }
        }

        write(hive, &magnet, "", "URL:Magnet Link")?;
        write(hive, &magnet, "URL Protocol", "")?;
        write(hive, &magnet, "Owner", PROG_ID)?;
        write(hive, &magnet_command, "", &command)?;

        write(hive, &prog, "", "Torrent")?;
        write(hive, &format!(r"{prog}\DefaultIcon"), "", &format!("\"{exe}\",0"))?;
        write(hive, &format!(r"{prog}\shell\open\command"), "", &command)?;
        write(hive, &extension, "", PROG_ID)?;
        write(hive, &format!(r"{extension}\OpenWithProgids"), PROG_ID, "")?;

        // Windows keeps a choice the user made before over all of the above,
        // and this is what puts the app on the list they change it from:
        // Settings, Default apps.
        let capabilities = format!(r"{OWN_KEY}\Capabilities");
        write(hive, &capabilities, "ApplicationName", APP_NAME)?;
        write(hive, &capabilities, "ApplicationDescription", APP_NAME)?;
        write(hive, &format!(r"{capabilities}\FileAssociations"), ".torrent", PROG_ID)?;
        write(hive, &format!(r"{capabilities}\URLAssociations"), "magnet", PROG_ID)?;
        write(hive, r"Software\RegisteredApplications", APP_NAME, &capabilities)
    }

    pub(super) fn unregister(hive: &RegKey, exe: &str) -> io::Result<()> {
        let magnet = format!(r"{CLASSES}\magnet");
        let magnet_command = format!(r"{magnet}\shell\open\command");
        let extension = format!(r"{CLASSES}\.torrent");

        // Left alone when another program has taken it over since.
        if read(hive, &magnet_command, "").is_some_and(|command| command == command_for(exe)) {
            match read(hive, &previous_key(), "magnet") {
                Some(theirs) => {
                    write(hive, &magnet_command, "", &theirs)?;
                    if let Ok((key, _)) = hive.create_subkey(&magnet) {
                        let _ = key.delete_value("Owner");
                    }
                }
                None => remove(hive, &magnet),
            }
        }
        if read(hive, &extension, "").is_some_and(|owner| owner == PROG_ID) {
            let theirs = read(hive, &previous_key(), "torrent").unwrap_or_default();
            write(hive, &extension, "", &theirs)?;
        }
        if let Ok((key, _)) = hive.create_subkey(format!(r"{extension}\OpenWithProgids")) {
            let _ = key.delete_value(PROG_ID);
        }
        if let Ok((key, _)) = hive.create_subkey(r"Software\RegisteredApplications") {
            let _ = key.delete_value(APP_NAME);
        }
        remove(hive, &format!(r"{CLASSES}\{PROG_ID}"));
        remove(hive, OWN_KEY);
        Ok(())
    }

    /// Explorer reads these once and keeps them until it is told.
    fn announce() {
        use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
        // SAFETY: this event takes no items.
        unsafe {
            SHChangeNotify(
                SHCNE_ASSOCCHANGED as i32,
                SHCNF_IDLIST,
                std::ptr::null(),
                std::ptr::null(),
            );
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const EXE: &str = r"C:\Apps\udm.exe";

        /// A corner of the registry of the test's own, in place of the hive.
        fn scratch(name: &str) -> (RegKey, String) {
            let path = format!(r"Software\UDM-test-{name}-{}", std::process::id());
            let hive = RegKey::predef(HKEY_CURRENT_USER);
            let _ = hive.delete_subkey_all(&path);
            let (key, _) = hive.create_subkey(&path).unwrap();
            (key, path)
        }

        fn clear(path: &str) {
            let _ = RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(path);
        }

        #[test]
        fn what_another_program_had_is_put_back() {
            let (hive, path) = scratch("previous");
            let command = format!(r"{CLASSES}\magnet\shell\open\command");
            let extension = format!(r"{CLASSES}\.torrent");
            write(&hive, &command, "", "\"C:\\other.exe\" \"%1\"").unwrap();
            write(&hive, &extension, "", "Other.Torrent").unwrap();

            // Twice: the second launch must not take the app's own entry for
            // the one to go back to.
            register(&hive, EXE).unwrap();
            register(&hive, EXE).unwrap();
            assert_eq!(read(&hive, &command, "").as_deref(), Some(r#""C:\Apps\udm.exe" "%1""#));
            assert_eq!(read(&hive, &extension, "").as_deref(), Some(PROG_ID));

            unregister(&hive, EXE).unwrap();
            assert_eq!(read(&hive, &command, "").as_deref(), Some(r#""C:\other.exe" "%1""#));
            assert_eq!(read(&hive, &extension, "").as_deref(), Some("Other.Torrent"));
            clear(&path);
        }

        #[test]
        fn nothing_is_left_behind_where_there_was_nothing() {
            let (hive, path) = scratch("empty");
            register(&hive, EXE).unwrap();
            unregister(&hive, EXE).unwrap();
            assert!(hive.open_subkey(format!(r"{CLASSES}\magnet")).is_err());
            assert!(hive.open_subkey(format!(r"{CLASSES}\{PROG_ID}")).is_err());
            assert!(hive.open_subkey(OWN_KEY).is_err());
            assert_eq!(read(&hive, &format!(r"{CLASSES}\.torrent"), ""), None);
            clear(&path);
        }

        #[test]
        fn a_program_that_took_over_since_keeps_it() {
            let (hive, path) = scratch("taken");
            let command = format!(r"{CLASSES}\magnet\shell\open\command");
            register(&hive, EXE).unwrap();
            write(&hive, &command, "", "\"C:\\newer.exe\" \"%1\"").unwrap();
            unregister(&hive, EXE).unwrap();
            assert_eq!(read(&hive, &command, "").as_deref(), Some(r#""C:\newer.exe" "%1""#));
            clear(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_torrents_are_taken_from_the_arguments() {
        let magnet = "magnet:?xt=urn:btih:cab507494d02ebb1178b38f2e9d7be299c86b862";
        assert!(!accept(["app.exe".to_string(), "--minimized".to_string()]));
        assert!(accept(["app.exe".to_string(), magnet.to_string()]));
        assert_eq!(take(), [magnet]);
        assert!(take().is_empty());
    }
}

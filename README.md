# Universal Download Manager

A download manager for Windows and Android, in the spirit of Internet Download Manager and
Free Download Manager. It splits large files over several connections, caps
the speed for the whole app or for one download, takes over the downloads your
browser starts, watches the clipboard for links, and also reads media pages --
paste a video link and it shows the real qualities on offer and downloads the
one you pick. No ads, no account, no telemetry.

Built with Tauri 2, React 19, TypeScript and Rust. A fork of
[unsalable/downloader](https://github.com/unsalable/downloader).

## Download

The installers are on the [`latest` release](https://github.com/Vanti-png/UDM/releases/tag/latest).
Windows 10/11, 64-bit.

- `UniversalDownloader_x64-setup.exe` installs for the current user, without
  administrator rights. Use this one unless you have a reason not to.
- `UniversalDownloader_x64.msi` installs for every user of the machine.

The installers are not code-signed, so SmartScreen may warn the first time:
**More info -> Run anyway**.

The app updates itself from this fork's own releases (`REPOSITORY` in
`src-tauri/src/updater.rs` is `Vanti-png/UDM`), never from the upstream
project, whose builds lack the features below. Each kind of install fetches
the same kind of installer. See [Publishing a release](#publishing-a-release).

### Android

Android 7.0 or newer. Open the APK on the phone and allow installs from that
source when Android asks.

- [`UniversalDownloader_android_arm64.apk`](https://github.com/Vanti-png/UDM/releases/download/latest/UniversalDownloader_android_arm64.apk)
  is for practically every phone from the last several years.
- [`UniversalDownloader_android_armv7.apk`](https://github.com/Vanti-png/UDM/releases/download/latest/UniversalDownloader_android_armv7.apk)
  is for older 32-bit phones.
- [`UniversalDownloader_android_x86_64.apk`](https://github.com/Vanti-png/UDM/releases/download/latest/UniversalDownloader_android_x86_64.apk)
  is for emulators and x86 Chromebooks.

The app looks for a newer release when it is opened and offers to install it.

To download from another app, press **Share** there and pick **UDM**. A panel
opens over that app, not in its place: choose the quality, press Download, and
it goes away again while the download carries on in the background. Files land
in `Download/Universal Download Manager`.

### The browser extension

The extension hands the browser's downloads and videos to the app.

- **Firefox:** download
  [`UniversalDownloadManager-firefox.xpi`](https://github.com/Vanti-png/UDM/releases/download/latest/UniversalDownloadManager-firefox.xpi)
  and drag it into a Firefox window, or open `about:addons` -> the gear ->
  **Install Add-on From File**. It is signed by Mozilla, so it stays installed,
  and from 1.1.2 it updates itself from this repository.
- **Brave, Chrome, Edge** and other Chromium browsers: not in a store yet.
  Download
  [`UniversalDownloadManager-chromium.zip`](https://github.com/Vanti-png/UDM/releases/download/latest/UniversalDownloadManager-chromium.zip)
  and extract it to a folder you keep -- the browser loads the extension from
  that folder every time it starts. Then open `brave://extensions`
  (`chrome://extensions`, `edge://extensions`), turn on **Developer mode**,
  press **Load unpacked** and pick the folder. It does not update itself: for a
  new version, extract the new zip over the same folder and press the
  extension's reload button there.

Open the app once after installing it: that is what registers the helper the
extension talks to.

---

## What it does

### As a download manager

- **Splits large files over several connections.** A file on a host that
  answers ranged requests is fetched over up to 32 connections at once (8 by
  default), each filling its own piece of one preallocated file. A connection
  that finishes takes over the back half of the largest piece still running,
  so the last seconds are not one slow connection working alone. Hosts that
  pace each connection are where this pays: the download goes as fast as the
  line instead of as fast as one connection is allowed.
- **Resumes exactly.** Each piece's progress is kept beside the partial file,
  so a pause, a crash or a restart carries on every piece where it stopped. A
  file that changed on the server is fetched again rather than stitched.
- **Caps the speed** for the whole app (Settings -> Downloads) and, separately,
  for any one download from its detail window. A cap changed while a download
  runs is felt within a moment.
- **Shows a download's detail window**, as a download manager does: the file
  as a bar cut into the pieces its connections fetch, each filled as far as it
  has got, the list of pieces and which are downloading now, the speed, the
  time left and whether it can be resumed. Press a download that is still
  running, waiting or paused to open it.
- **Takes over the browser's downloads.** With the browser extension
  installed, a download the browser starts is paused while the app checks it
  can fetch the same file itself; if it can, the download moves to the app and
  the New download dialog asks where to save it. If it cannot -- the site wants
  a sign-in, the link only works once -- the browser's download carries on as
  if nothing happened. Private windows are never touched.
- **Watches the clipboard.** Copy a link to a file anywhere in Windows and the
  window comes forward with the New download dialog: the server's own file
  name (editable), the size, whether it can be resumed, and the folder. A link
  to a video page is offered on Home instead.
- **Downloads any file**, not just media: archives, installers, disk images,
  documents. Named the way the server names it, with no analysis.
- **Downloads torrents.** Paste or copy a magnet link, or open a `.torrent`
  file: the New download dialog lists what is in it and lets you leave files
  out. A stopped one carries on from what it has. The parts you have are shared
  with others while it downloads, as the protocol expects, and sharing stops
  when the download does. Windows can open both with the app (Settings ->
  General). With a proxy set, torrents are refused rather than sent around it.
- **Queues** as many downloads as you like, with a configurable number running
  at once, and survives a restart.

The first launch walks through the look of the app -- language, theme and accent
colour --, installing the two tools, and the preferences worth asking about.

### As a media downloader

- **Reads a link and shows what is actually there** -- title, creator, duration,
  thumbnail, and the genuine list of renditions the source offers. Nothing in
  the quality menu is aspirational: a 720p video does not show a 4K option.
- **Picks the best combination for you**, merging separate video and audio
  streams when that is what "best quality" requires, and telling you *before*
  you start if that merge needs a tool you have not installed yet.
- **Downloads photos, not just videos** -- Instagram photos and carousels, X
  photos, TikTok photo posts, Reddit images and galleries, and Pinterest pins,
  each at the largest size the platform publishes.
- **Keeps a history** under the queue, in Downloads, with the file, its size,
  and a one-click re-download.
- **Converts files you already have** into twelve video containers, twelve
  audio formats, animated GIF or nine picture formats. With the "Original"
  quality, when the target container can already hold the streams, it
  repackages rather than re-encodes.
- **Cuts and joins.** The editor keeps several ranges of a video and joins
  them into one file, cut against a waveform and a strip of frames.
- **Takes a video from the browser.** The extension lists what a tab is
  playing and hands one to the app, which opens it on Home. Its picker lets you
  click the video, sound or picture you mean on the page itself. See
  [`extension/README.md`](extension/README.md).

Recognised sources include YouTube, TikTok, Instagram, X, Reddit, Facebook,
Twitch, Pinterest, Vimeo, Dailymotion and SoundCloud, plus direct files and any
page that publishes its media in Open Graph tags. A song shared from Spotify is
downloaded as the same recording published on YouTube; Spotify's own encrypted
audio is never touched.

Whether a particular link yields anything is decided by the platform, not by
this app: several gate parts of their catalogue behind a signed-in session. The
app does not work around that -- it reports it in plain language.

## What it deliberately does not do

The app only downloads what a source makes available to you. It contains no DRM
circumvention, no paywall or authentication bypass, and no watermark removal.
Where a platform publishes both a watermarked and a clean rendition, the clean
one can be selected; where it publishes only a watermarked one, the app says so.

---

## Architecture

```
src/                     React front end
  components/ui/         Design-system primitives
  components/home/       Analyse, preview and download options
  components/downloads/  Queue cards, the New download dialog, the detail
                         window and its segment map
  components/history/    Finished downloads: their rows, clearing them, recent ones
  components/editor/     The editor's preview, timeline and inspector
  components/settings/   Tool cards, hotkey recorder, browser link
  components/convert/    Conversion job rows
  pages/                 Home, Downloads, Editor, Convert, Settings, About
  stores/                Zustand stores (settings, queue, convert, editor,
                         tools, analysis, new downloads, update)
  services/ipc.ts        The only place that calls `invoke`
  lib/                   Pure helpers (formatting, URLs, option derivation)
  i18n/                  English source dictionary + Turkish translation

src-tauri/src/           Rust core
  providers/             Source adapters and URL classification
  downloader/            Planning and transfers:
    plan.rs              which streams a request becomes
    http.rs              the single-connection fetcher
    segmented.rs         the multi-connection fetcher and its segment map
    limiter.rs           the speed caps (token buckets)
    file.rs              plain files: probing, naming, saving
    torrent.rs           magnet links and .torrent files
    engine_dl.rs         HLS/DASH and sites handed to yt-dlp
    control.rs           pause, cancel and the download's own cap
  queue.rs               Scheduling, retries, persistence, progress events
  clipboard.rs           Watching the clipboard for copied links
  open_with.rs           Magnet links and .torrent files opened from Windows
  ffmpeg.rs              Merging and conversion during a download
  converter.rs           Probing and converting files already on disk
  export.rs              The editor's cuts, joined into one file
  range.rs               Fetching only a piece of a link for the editor
  editor_media.rs        The editor timeline's waveform and frame strip
  bridge/                The browser link: native messaging host, handoffs,
                         lent sessions (bin/ud-bridge.rs is the host)
  updater.rs             Finding and installing a newer build
  tools.rs               Discovery and installation of the external tools
  db.rs                  SQLite: settings, history, durable queue
  commands.rs            The IPC surface

extension/               The browser extension (see its own README)
```

### The download path

`downloader/plan.rs` turns a media request into concrete streams -- this is
where "Best quality" stops being a word. It is pure, so the selection rules are
tested directly, and the UI asks this same code what a selection resolves to
(`summarize_plan`), which is why the quality, container and size it shows
always match what the download does. A plain file skips it: `downloader/file.rs`
asks the server for the file's first byte, which says its name, its size and
whether it resumes, and saves it as it is.

Every native transfer goes through `downloader/http.rs`. A file of 4 MB or more
on a host that answers ranged requests is handed to `downloader/segmented.rs`,
which splits it over the configured number of connections, writes each piece at
its own offset of one preallocated `.part` file, and keeps the pieces' progress
in a `.part.segs` sidecar written only after the data it describes has been
synced. Its progress reports carry the segment map the detail window draws.
Anything that cannot be split -- no range support, no stated size -- is fetched
over one connection in bounded ranged requests, which several large hosts
throttle far less than one long request.

Every chunk is charged to two token buckets before it is written: the app-wide
one and the download's own, so N connections share a cap evenly however many
downloads run. HLS and DASH are handed to the engine, which is given the same
connection count (`--concurrent-fragments`) and the lower of the two caps.

### Taking downloads from the browser and the clipboard

The extension pauses a download the browser starts and asks the bridge host
(`bin/ud-bridge.rs`) to probe it: one cookie-less ranged request, made as the
app's download would be. Only when the host is served the file the browser was
getting -- not a sign-in page, not a body of another size -- is the download
handed over and the browser's copy cancelled; otherwise the browser resumes it.
The host leaves the link in the app's inbox and starts the app, which opens the
New download dialog on it.

`clipboard.rs` polls Windows' clipboard change count, which opens nothing, and
reads the text only when the count moves -- opening the clipboard to poll it
would make other programs' copies fail. A copied file link brings the window
forward with the New download dialog; a page link is offered on Home.

### The phone app

The phone runs the same Rust core and the same interface. What differs is in
`src-tauri/src/android.rs`, the Kotlin classes in `src-tauri/gen/android` and
the `IS_MOBILE` branches of the front end.

- **The share panel.** The app has one activity, because the Rust core lives
  with its WebView, and `SheetWindow.kt` gives its window two shapes. Its theme
  is translucent; while the whole app is up that is turned off. A shared link
  turns it back on, and the page, asking `window.UdShell` (`src/lib/sheet.ts`),
  draws only `ShareSheet.tsx` over whatever is underneath. Closing the panel
  sends the app to the back, which returns to the app the link came from.
- **Tools.** Android refuses to run a file an app has downloaded, so Python,
  FFmpeg, ffprobe and QuickJS ship inside the APK as native libraries, packaged
  by [youtubedl-android](https://github.com/JunkFood02/youtubedl-android).
  yt-dlp is a Python program, so it is still fetched on request.
- **Background.** A foreground service runs while anything is downloading or
  converting; without it Android freezes the app once it leaves the screen.

### Two external tools

On Windows neither is bundled. Both are fetched once, on request, into the app's own data
directory -- and a copy already on your `PATH` is preferred over downloading
anything.

- **yt-dlp** reads public metadata and stream URLs for the media sites. It
  changes weekly, so a bundled copy would be stale the month after release.
- **FFmpeg** merges separate audio and video streams and handles conversion.
  It is GPL, which is cleanest to keep as a separate process the user opts into.

Plain files and direct links need neither. Both tools run as separate
processes with an argument vector; no user-supplied URL ever reaches a command
line as text that could be re-parsed.

### Provider architecture

Every source adapter implements the same `MediaProvider` trait (`id`,
`can_handle`, `analyze`) in `src-tauri/src/providers/mod.rs`. Resolution order
is: a service that encrypts its streams (refused at once) or a song shared from
Spotify -> a direct media file -> a photo post -> the engine -> the generic
page reader -> unsupported.

### The conversion path

`converter.rs` starts from a local file rather than a URL and reuses the same
machinery: FFmpeg is driven through `ffmpeg::run_with_progress`, and a job is
interrupted through the same `TaskControl` a download uses. Each job tries to
repackage, then a GPU encode where one is available, then a CPU encode, and
stops at the first that produces a file. Conversions run one at a time and
never write over their source.

### Single source of truth

- Platform detection lives only in `providers/detect.rs`. The front end asks
  over IPC rather than keeping a second copy of the host patterns.
- Format selection lives only in `downloader/plan.rs`.
- The set of conversion targets lives only in `converter.rs`.

---

## Development

Requirements: Windows 10/11, Node 22.12+, Rust 1.88+ and the MSVC build tools.

```bash
npm install
npm run app:dev      # Vite + Tauri, hot reload
```

`app:dev` also registers the browser link to the native messaging host it was
built with; build that once with `cargo build --manifest-path
src-tauri/Cargo.toml --bin ud-bridge`.

Other scripts:

```bash
npm run build          # type-check and build the front end
npm run app:build      # production build + NSIS installer
npm run test:web       # front-end unit tests (Vitest)
npm run test:rust      # Rust unit and hermetic integration tests
npm run test:online    # network tests (installs the engine, downloads real files)
npm run lint:rust      # clippy, warnings denied
node --test scripts/extension/   # the browser extension's tests
```

### Building for Android

`.github/workflows/android.yml` builds the APKs on GitHub for every pull
request and every push to an `android-*` branch, and then shares a link to the
app on an emulator (`scripts/android/share_panel.py`); the screenshots are kept
with the run. The **Release** workflow, run by hand from `main`, builds them the
same way and uploads them beside the Windows installers. They are signed with the key in the repository's
`ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD` secrets: a PKCS #12
file with the alias `udm`. Keep a copy of it, since an APK signed with another
key cannot update an installed one. Without the secrets each build is signed
with a key of its own, and a release is refused.

To build on your own machine, `npm run android:build` needs JDK 17, the Android
SDK with NDK r29 and the Rust targets `aarch64-linux-android`,
`armv7-linux-androideabi` and `x86_64-linux-android`, with `JAVA_HOME`,
`ANDROID_HOME` and `NDK_HOME` set. `npm run test:python` tests the DNS fallback
the phone app loads into yt-dlp.

### Publishing a release

Releases have no version numbers: there is one rolling release on the `latest`
tag of this repository. A build knows the commit it was made from, and an
installed copy updates when the tag points at a later commit.

1. Commit and push everything, then build from that clean tree:
   `npm run app:build`.
2. Rename the installers Tauri wrote -- `bundle/nsis/Universal Download
   Manager_<version>_x64-setup.exe` and `bundle/msi/Universal Download
   Manager_<version>_x64_en-US.msi` under `src-tauri/target/release/` -- to
   `UniversalDownloader_x64-setup.exe` and `UniversalDownloader_x64.msi`, the
   names the updater looks for, and upload them to the release tagged `latest`,
   replacing the files already there (create the release the first time). The
   file names keep the product's old name on purpose: builds installed before
   the rename look for exactly these.
3. Only then move the `latest` tag to the commit they were built from:
   `git tag -f latest <commit> && git push -f origin latest`. Exactly that
   commit, not a later one: an installed copy compares its own build commit
   with the tag's, and a tag past it would keep reinstalling the same build.

An installed copy downloads the installer it was installed with, checks it
against the SHA-256 digest GitHub publishes for the file, and installs it once
nothing is downloading or converting.

### Publishing the Firefox extension

Mozilla signs it; this repository hands it out and tells Firefox about new
versions (`scripts/firefox-addon.mjs` says where).

1. Raise `version` in `extension/manifest.json`, then
   `node scripts/pack-extension.mjs --firefox`.
2. Upload `extension-firefox-<version>.zip` to addons.mozilla.org as a new
   version, distributed **On your own**, and download the signed `.xpi` it
   gives back from **Manage Status & Versions**.
3. `node scripts/publish-firefox.mjs <signed .xpi>`. It refuses a file that is
   not signed, not this extension, or unable to update itself; copies it into
   `scripts/` under the release's two names; and writes
   `updates/firefox.json`, the update manifest Firefox reads.
4. Upload the two files to the `latest` release, then commit and push
   `updates/firefox.json` -- in that order, so Firefox is never pointed at a
   file that is not there yet. The script prints both commands.

Firefox checks for updates about once a day and installs one it can verify
against the SHA-256 in the manifest.

The Chromium copy is the full build, `node scripts/pack-extension.mjs --full`,
uploaded to the same release as `UniversalDownloadManager-chromium.zip`. It is
loaded unpacked, and the manifest's `key` gives it the id the app's helper lets
in (`EXTENSION_ID_DEV` in `src-tauri/src/bridge/protocol.rs`); the app
registers that helper for Brave, Chrome, Edge, Vivaldi, Opera and Chromium
alike.

### The browser extension during development

- **Chrome / Edge:** `chrome://extensions`, Developer mode, **Load unpacked**,
  and pick the `extension` folder. The manifest's `key` pins the id the native
  host accepts.
- **Firefox:** `node scripts/pack-extension.mjs --firefox`, then
  `about:debugging#/runtime/this-firefox` -> **Load Temporary Add-on** and pick
  `extension-firefox-<version>.zip`. A temporary add-on lasts until Firefox
  closes, and Firefox reads it from that file while it runs: load the next
  version from its own file rather than packing over this one.

### Tests

- `src/**/*.test.ts` -- front-end unit tests (Vitest) for the pure helpers and
  stores.
- `scripts/extension/` -- the browser extension's tests, kept outside
  `extension/` so the store package never carries them. They run the service
  worker against a stand-in `chrome`, captures included.
- `src-tauri/src/**` -- unit tests next to the code they cover: URL
  classification, format selection, file naming, segment splitting, the speed
  caps, pause/cancel signalling, engine output parsing, FFmpeg arguments.
- `src-tauri/tests/resume.rs`, `segmented.rs`, `file.rs`, `limiter.rs` --
  hermetic tests against purpose-built local HTTP servers: chunking and resume,
  splitting over real concurrent connections, a host that refuses extra
  connections, a file that changed between runs, the segment map, the speed
  caps, and plain files named by `Content-Disposition`. No network.
- `src-tauri/tests/pipeline.rs`, `photos.rs` and the ignored test in
  `file.rs` -- online tests that download real files end to end, checked
  against published checksums where there are any.

### Driving the UI during development

`scripts/drive-ui.mjs` talks to the running app's WebView over the Chrome
DevTools Protocol, so real flows can be exercised against the real backend:

```bash
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 \
  ./src-tauri/target/debug/universal-downloader.exe &

node scripts/drive-ui.mjs type "https://..."
node scripts/drive-ui.mjs press Enter
node scripts/drive-ui.mjs text
```

`scripts/ui-preview/` runs the interface in a browser against a stand-in
backend (`npx vite --config scripts/ui-preview/vite.config.mjs`); its
`__UD_MOCK__` console object can hand over a download or copy a link. Add
`?platform=android` for the phone, and `&share=<link>` for its share panel.

### Generated assets

```bash
python scripts/generate_icon.py       # the mark, flat on transparency, at 1024
npx tauri icon src-tauri/icons/app-icon.json -o src-tauri/icons
python scripts/generate_licenses.py   # third-party licence list for About
```

The mark is an aperture with its top blade taken out: five blades in #FF4000,
whose seams are R/10 wide and tangent to a circle of R/3, and a channel down
the middle as wide as the vertical seams' outer lines. It is the same shape in
three hands -- `scripts/generate_icon.py`, `src/components/layout/Logo.tsx` and
`extension/make-icons.mjs` -- which have to be changed together.

---

## Where things are stored

Everything the app writes lives under `%APPDATA%\UniversalDownloader`:

```
library.db     settings, history and the durable queue (SQLite, WAL)
tools/         managed copies of yt-dlp and ffmpeg
cache/         thumbnails, bounded by the configured cache limit
temp/          in-flight downloads and their segment maps; a finished file
               is moved out
logs/          app.log and error.log, rotated by size
torrents/      the .torrent files of recent torrents, and the peers last known
bridge/        the browser link's state, its inbox, and the sessions it lends,
               sealed with DPAPI
```

Downloads themselves go to your own Downloads folder by default. A torrent is
put together there too, in a hidden `.udm-...` folder beside where it will go.

## Privacy

No account, no ads, no analytics, no telemetry. Links are resolved by tools
running on this machine, and the only network requests made are to the source
itself, to GitHub when you ask for the two tools, and to GitHub to ask whether
a newer build exists.

A torrent is the exception by its nature: while one is being read or
downloaded, the people sharing it, its trackers and the public directory that
finds them all see your IP address. The connection is closed two minutes after
the last one ends.

The clipboard is read only when its contents change and only while clipboard
monitoring is on; nothing read from it leaves the machine. A download taken
from the browser carries its address, the page it came from and the file's
name, size and type -- never cookies.

Thumbnails are fetched once, cached on disk and handed to the interface as data
URLs, so the content-security policy can forbid remote image origins outright.

## Licences

Universal Download Manager is released under the [MIT License](LICENSE).

Third-party licences are listed in the app's About screen, generated into
`src-tauri/resources/licenses.json`. Inter is used under the SIL Open Font
License; its licence text ships in `src/assets/fonts/`.

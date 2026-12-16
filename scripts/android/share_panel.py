"""
Share a link to the app on an emulator and watch what Android makes of it.

Checks that the panel opens over the app the link came from, that closing it
goes back there, that a download started from it is carried on and finished
with no window, and that the launcher still opens the whole app. A screenshot
of every step, and the log, are left in the output folder.

Run:  python3 scripts/android/share_panel.py <apk> <output folder>
"""
import pathlib
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

PACKAGE = "io.github.vantipng.udm"
ACTIVITY = f"{PACKAGE}/io.universaldownloader.app.MainActivity"
# The app underneath, which is on every image.
BENEATH = "com.android.settings"
# A small file on a host that does not turn data centres away.
LINK = "https://raw.githubusercontent.com/mdn/learning-area/main/html/multimedia-and-embedding/video-and-audio-content/rabbit320.mp4"

apk, out = sys.argv[1], pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
failures: list[str] = []
# An emulator that has stopped answering must not hold the job until its limit.
ADB_TIMEOUT = 60
step = 0


def adb(*args: str, check: bool = True) -> str:
    try:
        result = subprocess.run(
            ["adb", *args], capture_output=True, text=True, errors="replace", timeout=ADB_TIMEOUT
        )
    except subprocess.TimeoutExpired:
        print(f"      (no answer to: adb {' '.join(args)})", flush=True)
        return ""
    if check and result.returncode != 0:
        raise SystemExit(f"adb {' '.join(args)}\n{result.stdout}{result.stderr}")
    return result.stdout


def shell(command: str) -> str:
    return adb("shell", command, check=False)


def shot(name: str) -> None:
    global step
    step += 1
    try:
        data = subprocess.run(
            ["adb", "exec-out", "screencap", "-p"], capture_output=True, timeout=ADB_TIMEOUT
        ).stdout
    except subprocess.TimeoutExpired:
        data = b""
    if not data:
        print(f"      (no screenshot of {name})", flush=True)
        return
    (out / f"{step:02}-{name}.png").write_bytes(data)


def expect(holds: bool, what: str) -> None:
    print(("ok    " if holds else "FAIL  ") + what, flush=True)
    if not holds:
        failures.append(what)


def resumed() -> str:
    """The package of the activity in front."""
    found = re.search(r"(?:topResumedActivity|mResumedActivity)\S*[=:]\s*ActivityRecord\{\S+ \S+ ([^/ ]+)/", shell("dumpsys activity activities"))
    return found.group(1) if found else ""


def visible(package: str) -> bool:
    """Whether a window of `package` is on screen, in front or behind."""
    for block in shell("dumpsys window windows").split("  Window #")[1:]:
        if package in block.splitlines()[0] and "isOnScreen=true" in block and "isVisible=true" in block:
            return True
    return False


def nodes() -> list[ET.Element]:
    shell("uiautomator dump /sdcard/ui.xml")
    text = adb("exec-out", "cat", "/sdcard/ui.xml", check=False)
    try:
        return list(ET.fromstring(text[text.index("<?xml"):]).iter("node"))
    except (ValueError, ET.ParseError):
        return []


def find(*labels: str) -> ET.Element | None:
    for node in nodes():
        if node.get("text", "").strip() in labels or node.get("content-desc", "").strip() in labels:
            return node
    return None


def wait_for(*labels: str, seconds: float = 30) -> ET.Element | None:
    end = time.time() + seconds
    while time.time() < end:
        node = find(*labels)
        if node is not None:
            return node
        time.sleep(0.5)
    return None


def tap(node: ET.Element) -> None:
    left, top, right, bottom = map(int, re.findall(r"\d+", node.get("bounds", "")))
    shell(f"input tap {(left + right) // 2} {(top + bottom) // 2}")


def share(text: str) -> None:
    shell(f"am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT '{text}' -n {ACTIVITY}")


def underneath() -> None:
    shell("am start -a android.settings.SETTINGS")
    time.sleep(3)


def panel_up(when: str) -> None:
    front = resumed()
    expect(front == PACKAGE, f"{when}: the panel is in front (found {front or 'nothing'})")
    expect(visible(BENEATH), f"{when}: the app underneath still shows")


try:
    # A machine this slow has Android ask whether to close an app that is only
    # starting, in a dialog over everything looked at here.
    shell("settings put global hide_error_dialogs 1")
    adb("install", "-r", apk)
    time.sleep(30)  # what the system does after its first start
    adb("logcat", "-c")
    # Written as it happens, so that it is there however the run ends.
    log_file = open(out / "logcat.txt", "wb")
    logcat = subprocess.Popen(["adb", "logcat", "-v", "time"], stdout=log_file)

    # 1. The app is not running, and has never been opened.
    underneath()
    shot("underneath")
    share(f"Look at this {LINK}")
    time.sleep(0.7)
    shot("cold-start")
    setup = wait_for("Install now", seconds=90)
    shot("first-share")
    expect(setup is not None, "a first share offers the one-time setup")
    panel_up("first share")
    if setup is not None:
        tap(setup)
    button = wait_for("Download", seconds=120)
    # The title says the same; the button is the last of the two.
    matches = [node for node in nodes() if node.get("text", "").strip() == "Download"]
    time.sleep(1)
    shot("ready")
    expect(len(matches) > 1, "the link is read once the engine is there")

    # 2. Downloading from the panel.
    if matches:
        matches = [node for node in nodes() if node.get("text", "").strip() == "Download"]
        tap(matches[-1])
    allow = wait_for("Allow", "ALLOW", seconds=15)
    shot("queued")
    expect(allow is not None, "notifications are asked for while the panel is up")
    if allow is not None:
        tap(allow)
    time.sleep(4)
    shot("back")
    expect(resumed() == BENEATH, "the panel leaves to the app underneath")

    listing = ""
    for _ in range(30):
        listing = shell("find /sdcard/Download -type f")
        if ".mp4" in listing and ".part" not in listing:
            break
        time.sleep(2)
    expect(".mp4" in listing, f"the download finishes in the background: {listing.strip() or 'nothing there'}")

    # 3. The launcher opens the whole app.
    shell(f"monkey -p {PACKAGE} -c android.intent.category.LAUNCHER 1")
    time.sleep(4)
    shot("launcher")
    expect(resumed() == PACKAGE, "the launcher opens the app")
    expect(not visible(BENEATH), "the whole app covers what is behind it")

    # 4. A share with the app alive and its whole window last on screen: the
    # moments after it must not show that window.
    underneath()
    share(LINK)
    for index in range(4):
        shot(f"warm-{index}")
    time.sleep(4)
    shot("warm-ready")
    panel_up("second share")

    # 5. Back closes the panel and nothing else.
    shell("input keyevent KEYCODE_BACK")
    time.sleep(2)
    shot("after-back")
    expect(resumed() == BENEATH, "Back goes to the app underneath")
    expect(shell(f"pidof {PACKAGE}").strip() != "", "the app is still running")

    # 6. Home with the panel up, then the launcher: the panel is not waiting.
    share(LINK)
    time.sleep(4)
    shell("input keyevent KEYCODE_HOME")
    time.sleep(2)
    shell(f"monkey -p {PACKAGE} -c android.intent.category.LAUNCHER 1")
    time.sleep(3)
    shot("launcher-after-home")
    expect(resumed() == PACKAGE and not visible(BENEATH), "the app opens whole after Home")
finally:
    logcat.terminate()
    log_file.close()
    log = (out / "logcat.txt").read_text(encoding="utf-8", errors="replace")
    (out / "windows.txt").write_text(shell("dumpsys window windows"), encoding="utf-8")
    (out / "activities.txt").write_text(shell("dumpsys activity activities"), encoding="utf-8")

expect("FATAL EXCEPTION" not in log and f">>> {PACKAGE} <<<" not in log, "nothing crashed")
if failures:
    raise SystemExit(f"{len(failures)} failed")

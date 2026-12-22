"""Chrome as a child process Osmo can always get rid of.

Chrome starts in its own process group (`process_group=0`), so killing the group takes its zygote,
renderers and GPU process with it. Each profile directory carries an owner file naming the server
and the group, so a server that was SIGKILLed (and could not close its browsers) leaves something
the next server can find: `reap_stale` kills the groups of dead servers and removes their profiles.

Osmo's own persistent profile (opt-in, `OSMO_BROWSER_PROFILE`) keeps its logins between sessions: it gets
the same owner file, and reaping kills a dead server's Chrome on it but never removes it.
`find_chrome` is where Osmo looks for a browser when `OSMO_BROWSER_PATH` is not set.

Instead of launching a browser, Osmo can drive one that is already running (`OSMO_BROWSER_CONNECT`, see
`devtools_endpoint`): the user's own Chrome, as Claude in Chrome and browser-use do (their sign-ins, a normal window,
the browser sites already know), or any DevTools endpoint, such as a cloud browser.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from collections.abc import Callable, Iterable
from pathlib import Path

import httpx

from symphony_server.browser.cdp import BrowserError

log = logging.getLogger("symphony.chrome")

# What chrome prints on stderr once its DevTools server is up (with --remote-debugging-port=0 it picks the port).
DEVTOOLS_LISTENING = re.compile(r"DevTools listening on (ws://\S+)")
PROFILE_PREFIX = "osmo-browser-"
# Inside a profile: "<server pid> <chrome process group>".
OWNER_FILE = "osmo-owner"


# Chromium browsers Osmo can drive over CDP, in the order it prefers them: installed app bundles on macOS,
# then executables on PATH (Linux, and macOS with a Homebrew chromium).
MAC_BROWSERS = (
    "Google Chrome.app/Contents/MacOS/Google Chrome",
    "Chromium.app/Contents/MacOS/Chromium",
    "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "Brave Browser.app/Contents/MacOS/Brave Browser",
)
PATH_BROWSERS = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser")


class BrowserUnavailable(BrowserError):
    pass


def browser_candidates(platform: str, home: Path) -> list[Path]:
    """Where an installed Chromium browser's executable would be on `platform` (a `sys.platform`), before PATH."""
    if platform != "darwin":
        return []
    return [folder / bundle for folder in (Path("/Applications"), home / "Applications") for bundle in MAC_BROWSERS]


def find_chrome(
    platform: str = sys.platform,
    home: Path | None = None,
    which: Callable[[str], str | None] = shutil.which,
    names: Iterable[str] = PATH_BROWSERS,
) -> str | None:
    """The first Chromium browser installed here (an executable file), or None."""
    for candidate in browser_candidates(platform, home or Path.home()):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return next((found for name in names if (found := which(name)) is not None), None)


async def start_chrome(executable: str, profile: Path | None = None, visible: bool = False) -> tuple[asyncio.subprocess.Process, Path]:
    """Chrome in its own process group on `profile` (a throwaway one when None), and the profile it uses.

    Headless unless `visible`: then it opens a normal window on the user's screen as well as streaming to the widget.
    """
    throwaway = profile is None
    profile = Path(tempfile.mkdtemp(prefix=PROFILE_PREFIX)) if profile is None else profile
    profile.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        process = await asyncio.create_subprocess_exec(
            executable,
            *([] if visible else ["--headless=new"]),
            "--remote-debugging-port=0",
            "--no-first-run",
            "--no-default-browser-check",
            f"--user-data-dir={profile}",
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
            process_group=0,
        )
    except OSError as exc:
        if throwaway:
            shutil.rmtree(profile, ignore_errors=True)
        raise BrowserUnavailable(f"could not start the browser {executable!r}: {exc}") from exc
    (profile / OWNER_FILE).write_text(f"{os.getpid()} {process.pid}")
    return process, profile


def kill_group(process: asyncio.subprocess.Process) -> None:
    """Kill chrome and everything it started; the group may be gone already (a crash on startup)."""
    with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)


async def listening_url(process: asyncio.subprocess.Process) -> str:
    """The DevTools WebSocket url chrome prints on stderr once it is up."""
    assert process.stderr is not None
    seen: list[str] = []
    while line := (await process.stderr.readline()).decode(errors="replace"):
        listening = DEVTOOLS_LISTENING.search(line)
        if listening:
            return listening.group(1)
        seen.append(line.strip())
    raise BrowserUnavailable(f"the browser exited before it was ready: {' | '.join(seen[-5:])}")


async def drain(process: asyncio.subprocess.Process) -> None:
    """Keep reading chrome's stderr so it never blocks on a full pipe."""
    assert process.stderr is not None
    while await process.stderr.readline():
        pass


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def command_line(pid: int) -> str | None:
    """The command line of process `pid`; None when there is no such process."""
    if Path("/proc").is_dir():
        try:
            text = Path(f"/proc/{pid}/cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace")
        except OSError:
            return None
        return text or None
    listed = subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True, check=False)
    return listed.stdout.strip() or None


def reap_profile(profile: Path) -> bool:
    """Kill the Chrome a server that no longer runs left on `profile`; whether it was a dead server's.

    A profile whose server is still alive is left alone (two servers can share a machine), and so is a
    group whose leader now runs something else (its pid was reused after the browser died).
    """
    try:
        owner, group = (int(part) for part in (profile / OWNER_FILE).read_text().split())
    except (OSError, ValueError):
        return False
    if alive(owner):
        return False
    leader = command_line(group)
    if leader is None or f"--user-data-dir={profile}" in leader:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(group, signal.SIGKILL)
    (profile / OWNER_FILE).unlink(missing_ok=True)
    return True


def reap_stale(persistent: Path | None = None) -> int:
    """Kill the browsers servers that no longer run left behind and remove their throwaway profiles; how many were found.

    The `persistent` profile (Osmo's own, when enabled) only loses its stale Chrome: its logins stay.
    """
    reaped = 0
    for profile in Path(tempfile.gettempdir()).glob(f"{PROFILE_PREFIX}*"):
        if reap_profile(profile):
            shutil.rmtree(profile, ignore_errors=True)
            reaped += 1
            log.info("removed the browser a stopped server left behind (%s)", profile)
    if persistent is not None and reap_profile(persistent):
        reaped += 1
        log.info("stopped the browser a stopped server left on the Osmo profile")
    return reaped


# Where each Chromium browser keeps its default profile, in the order Osmo looks for one to connect to. Chrome writes
# DevToolsActivePort there while remote debugging is on (chrome://inspect/#remote-debugging, Chrome 144 and later).
MAC_USER_DATA = (
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/Google/Chrome Beta",
    "Library/Application Support/Google/Chrome Canary",
    "Library/Application Support/Chromium",
    "Library/Application Support/Microsoft Edge",
    "Library/Application Support/BraveSoftware/Brave-Browser",
)
LINUX_USER_DATA = (".config/google-chrome", ".config/google-chrome-beta", ".config/chromium", ".config/microsoft-edge", ".config/BraveSoftware/Brave-Browser")
ACTIVE_PORT = "DevToolsActivePort"
TURN_ON_DEBUGGING = (
    "Osmo is set to use your own Chrome (OSMO_BROWSER_CONNECT=chrome), but Chrome is not running or its remote "
    "debugging is off: open chrome://inspect/#remote-debugging in Chrome, turn it on, and allow Osmo when Chrome asks"
)


def user_data_dirs(platform: str, home: Path) -> list[Path]:
    """Where a running Chromium browser's DevToolsActivePort would be on `platform` (a `sys.platform`)."""
    folders = MAC_USER_DATA if platform == "darwin" else LINUX_USER_DATA if platform.startswith("linux") else ()
    return [home / folder for folder in folders]


def own_chrome_endpoint(platform: str = sys.platform, home: Path | None = None) -> str:
    """The DevTools WebSocket of the user's own running Chrome, from the DevToolsActivePort it writes.

    Only ever a loopback address: the file says which port, and the path that port's browser expects."""
    for folder in user_data_dirs(platform, home or Path.home()):
        try:
            port_line, path_line, *_ = (folder / ACTIVE_PORT).read_text().splitlines() + ["", ""]
        except OSError:
            continue
        if port_line.strip().isdigit() and path_line.startswith("/devtools/browser/"):
            return f"ws://127.0.0.1:{int(port_line)}{path_line.strip()}"
    raise BrowserUnavailable(TURN_ON_DEBUGGING)


async def devtools_endpoint(connect: str, client: httpx.AsyncClient | None = None) -> str:
    """The DevTools WebSocket to drive, from OSMO_BROWSER_CONNECT: `chrome` (the user's own Chrome), a ws(s):// address
    (a browser's DevTools WebSocket, such as a cloud browser's connect URL) or an http(s):// DevTools server
    (http://127.0.0.1:9222, whose /json/version names its WebSocket)."""
    if connect == "chrome":
        return own_chrome_endpoint()
    scheme = urlsplit(connect).scheme
    if scheme in ("ws", "wss"):
        return connect
    if scheme not in ("http", "https"):
        raise BrowserUnavailable(f"OSMO_BROWSER_CONNECT must be chrome, a ws(s):// or an http(s):// address, not {connect!r}")
    owned = client is None
    client = client if client is not None else httpx.AsyncClient(timeout=10.0)
    try:
        response = await client.get(connect.rstrip("/") + "/json/version")
        response.raise_for_status()
        socket = response.json().get("webSocketDebuggerUrl")
    except (httpx.HTTPError, ValueError) as exc:
        raise BrowserUnavailable(f"could not reach the browser at {connect}: {exc}") from exc
    finally:
        if owned:
            await client.aclose()
    if not isinstance(socket, str) or urlsplit(socket).scheme not in ("ws", "wss"):
        raise BrowserUnavailable(f"the browser at {connect} did not say where its DevTools WebSocket is")
    return socket

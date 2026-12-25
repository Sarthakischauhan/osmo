"""The agent browser: tools over a fake CDP endpoint, the live widget, the user driving it, and the browser's life with its thread."""

from __future__ import annotations

import asyncio
import json
import os
import signal
import subprocess
import sys
import threading
import time
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

import pytest
from conftest import FakeGrok, make_client, xai_key_store
from core_ai import ModelRegistry
from core_ai.providers.base import BaseProvider
from core_ai.types import Message, StreamEvent
from fake_chrome import (
    FRAMES,
    PAGE,
    Clock,
    FakeChrome,
    sessions_for,
    settle,
    until,
    use,
)
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from test_agents import ScriptedAgent, Step, start_agent, told
from test_session import answer, call, next_event, say, tool_output

from symphony_server.browser.cdp import BrowserError
from symphony_server.browser.chrome import OWNER_FILE, BrowserUnavailable, kill_group, reap_stale, start_chrome
from symphony_server.browser.guard import DomainRules
from symphony_server.browser.sessions import RUN_BROWSER, BrowserSessions
from symphony_server.protocol import BrowserClick, WidgetRender, WidgetUpdate
from symphony_server.settings import DEFAULT_APPROVAL_TOOLS, Settings
from symphony_server.widgets import WidgetBoard


async def test_tools_drive_the_page_and_the_widget_streams_every_frame(chrome: FakeChrome) -> None:
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-1")

    assert await use(sessions, "browser_open", url=PAGE) == {"url": PAGE}
    page = await use(sessions, "browser_read")
    assert page == {
        "url": PAGE,
        "title": "Shop",
        "text": "Boots\n$80",
        "elements": [{"ref": 2, "role": "textbox", "name": "Search products"}, {"ref": 3, "role": "button", "name": "Buy now"}],
    }
    # An action reports the page it left (Chrome's own page here, which stays put).
    after = {"url": PAGE, "title": "Shop"}
    assert await use(sessions, "browser_type", ref=2, target="the search box", text="boots", submit=True) == {"typed_into": "the search box", **after}
    assert await use(sessions, "browser_click", ref=3, target="Buy now") == {"clicked": "Buy now", **after}
    assert await use(sessions, "browser_scroll", direction="down") == {"scrolled": "down"}

    # The widget is rendered once, live and empty, then each frame and the page address update it.
    [(thread_id, render)] = [(s, e) for s, e in shown.events if isinstance(e, WidgetRender)]
    assert thread_id == "thread-1" and render.widget.type == "browser" and render.widget.props == {"status": "live"}
    await settle(shown, "frame", 3)
    updates = [(event.id, event.patch) for _, event in shown.events if isinstance(event, WidgetUpdate)]
    assert {widget_id for widget_id, _ in updates} == {render.widget.id}
    assert [patch["frame"] for _, patch in updates if "frame" in patch] == [f"data:image/jpeg;base64,{frame}" for frame in FRAMES]
    assert {"url": PAGE, "rule": "ask"} in [patch for _, patch in updates]
    # Chrome sent frames at its own pace: the next one only after the previous was shown and acked.
    assert [params["sessionId"] for params in chrome.params("Page.screencastFrameAck")] == [1, 2, 3]
    assert chrome.params("Page.startScreencast") == [{}]

    # Clicks land on the middle of the element's box; typing goes to the focused element, then Enter.
    assert chrome.params("DOM.scrollIntoViewIfNeeded") == [{"backendNodeId": 3}]
    clicks = [(p["type"], p["x"], p["y"]) for p in chrome.params("Input.dispatchMouseEvent")]
    assert clicks == [("mousePressed", 60, 40), ("mouseReleased", 60, 40)]
    assert chrome.params("DOM.focus") == [{"backendNodeId": 2}]
    assert chrome.params("Input.insertText") == [{"text": "boots"}]
    assert [p["type"] for p in chrome.params("Input.dispatchKeyEvent")] == ["keyDown", "keyUp"]

    await sessions.close_all()


async def test_tools_report_what_went_wrong_to_the_agent(chrome: FakeChrome) -> None:
    sessions, _ = sessions_for(chrome)
    RUN_BROWSER.set("thread-2")
    assert "only http and https" in (await use(sessions, "browser_open", url="file:///etc/passwd"))["error"]
    assert "ERR_NAME_NOT_RESOLVED" in (await use(sessions, "browser_open", url="http://nowhere.invalid/"))["error"]
    assert "ref" in (await use(sessions, "browser_click", target="the button"))["error"]
    RUN_BROWSER.set(None)
    assert (await use(sessions, "browser_read"))["error"] == "browser tools run inside an agent run of a thread"
    await sessions.close_all()

    unconfigured, _ = sessions_for(None)
    RUN_BROWSER.set("thread-3")
    assert "OSMO_BROWSER_PATH" in (await use(unconfigured, "browser_open", url=PAGE))["error"]


async def test_one_browser_per_thread_and_closing_it_ends_everything(chrome: FakeChrome) -> None:
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-4")
    await use(sessions, "browser_open", url=PAGE)
    await use(sessions, "browser_read")
    assert chrome.methods().count("Target.createTarget") == 1 and len(shown.events) >= 1
    assert chrome.running()
    pid, profile = chrome.pid, chrome.profile
    assert profile.is_dir()
    await settle(shown, "frame", 3)

    await sessions.close("thread-4")
    assert not chrome.running(), f"chrome {pid} still runs"
    assert not chrome.child_running(), "a process chrome started outlived it"
    assert not profile.exists()
    # The widget is left on its last frame and marked ended, once; closing again changes nothing.
    assert shown.updates()[-1] == {"status": "ended"}
    ended = len(shown.events)
    await sessions.close("thread-4")
    assert len(shown.events) == ended


async def test_a_threads_browser_outlives_the_runs_that_use_it(chrome: FakeChrome) -> None:
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-9")
    await use(sessions, "browser_open", url=PAGE)
    first = sessions.sessions["thread-9"]
    await settle(shown, "frame", 3)

    # Another run of the thread (the tools see only the thread) gets the same browser and its page, and no second widget.
    RUN_BROWSER.set(None)
    RUN_BROWSER.set("thread-9")
    assert (await use(sessions, "browser_read"))["url"] == PAGE
    assert sessions.sessions["thread-9"] is first
    assert chrome.methods().count("Target.createTarget") == 1
    assert [type(event) for _, event in shown.events].count(WidgetRender) == 1

    # The widget keeps streaming while no run is using the browser.
    chrome.push_frame("/9j/DDDD")
    await settle(shown, "frame", 4)
    assert shown.updates()[-1] == {"frame": "data:image/jpeg;base64,/9j/DDDD"}

    # Another thread has a browser of its own.
    RUN_BROWSER.set("thread-10")
    await use(sessions, "browser_read")
    assert sessions.sessions["thread-10"] is not first
    await sessions.close_all()
    assert sessions.sessions == {}


async def test_a_browser_that_died_is_replaced_and_its_widget_ended(chrome: FakeChrome) -> None:
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-11")
    await use(sessions, "browser_open", url=PAGE)
    dead = sessions.sessions["thread-11"]
    old_widget = dead.widget_id
    kill_group(dead.process)
    await dead.process.wait()

    await use(sessions, "browser_read")
    assert sessions.sessions["thread-11"] is not dead
    assert chrome.methods().count("Target.createTarget") == 2
    assert [(e.id, e.patch) for _, e in shown.events if isinstance(e, WidgetUpdate) and e.patch == {"status": "ended"}] == [(old_widget, {"status": "ended"})]
    assert chrome.running()
    await sessions.close_all()


# ---------------------------------------------------------------- chrome the server could not close


def dead_pid() -> int:
    """The pid of a process that ran and has been waited for."""
    process = subprocess.Popen(["true"])
    process.wait()
    return process.pid


def profiles(chrome: FakeChrome) -> list[Path]:
    return sorted(chrome.pid_file.parent.glob("osmo-browser-*"))


async def test_chrome_runs_in_its_own_process_group_and_the_group_dies_together(chrome: FakeChrome) -> None:
    process, profile = await start_chrome(str(chrome.executable))
    until(lambda: chrome.child_file.exists() and chrome.child_file.read_text().strip() != "")
    assert os.getpgid(process.pid) == process.pid != os.getpgrp()
    assert (profile / OWNER_FILE).read_text() == f"{os.getpid()} {process.pid}"
    kill_group(process)
    await process.wait()
    assert not chrome.child_running()


def test_a_killed_server_leaves_a_browser_that_the_next_server_reaps(chrome: FakeChrome) -> None:
    server = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import asyncio, sys, time\n"
            "from symphony_server.browser.chrome import start_chrome\n"
            "asyncio.run(start_chrome(sys.argv[1]))\n"
            "print('started', flush=True)\n"
            "time.sleep(60)\n",
            str(chrome.executable),
        ],
        stdout=subprocess.PIPE,
        text=True,
    )
    assert server.stdout is not None and server.stdout.readline().strip() == "started"
    until(lambda: chrome.child_file.exists() and chrome.child_file.read_text().strip() != "")
    server.send_signal(signal.SIGKILL)
    server.wait()
    # Chrome is in its own group, so it survived the server: this is the orphan.
    assert chrome.running() and chrome.child_running()
    [profile] = profiles(chrome)

    assert reap_stale() == 1
    until(lambda: not chrome.running() and not chrome.child_running())
    assert not profile.exists()


async def test_a_browser_of_a_running_server_is_not_reaped(chrome: FakeChrome) -> None:
    process, profile = await start_chrome(str(chrome.executable))
    until(lambda: chrome.profile_file.exists() and chrome.profile_file.read_text().strip() != "")
    unowned = chrome.pid_file.parent / "osmo-browser-unowned"
    unowned.mkdir()
    assert reap_stale() == 0
    assert chrome.running() and profile.is_dir() and unowned.is_dir()
    kill_group(process)
    await process.wait()


def test_a_dead_servers_profile_is_removed_without_killing_a_process_that_reuses_its_pid(chrome: FakeChrome) -> None:
    bystander = subprocess.Popen(["sleep", "60"], process_group=0)
    profile = chrome.pid_file.parent / "osmo-browser-stale"
    profile.mkdir()
    (profile / OWNER_FILE).write_text(f"{dead_pid()} {bystander.pid}")
    try:
        assert reap_stale() == 1
        assert not profile.exists()
        assert bystander.poll() is None
    finally:
        bystander.kill()
        bystander.wait()


def test_starting_the_server_reaps_what_a_killed_one_left(grok: FakeGrok, chrome: FakeChrome) -> None:
    profile = chrome.pid_file.parent / "osmo-browser-left-behind"
    profile.mkdir()
    (profile / OWNER_FILE).write_text(f"{dead_pid()} {dead_pid()}")
    settings = Settings(browser_path=str(chrome.executable), tool_categories=("search", "osmo", "browser"))
    with make_client(settings, secret_store=xai_key_store()):
        assert not profile.exists()


async def test_a_browser_that_will_not_start_is_reported_and_leaves_nothing(chrome: FakeChrome, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FAKE_CHROME_MODE", "crash")
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-5")
    result = await use(sessions, "browser_open", url=PAGE)
    assert "no display" in result["error"]
    assert not chrome.profile.exists()
    assert not chrome.child_running()
    assert shown.events == []
    await sessions.close_all()


async def test_cancelling_a_run_while_its_browser_starts_kills_chrome(chrome: FakeChrome, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FAKE_CHROME_MODE", "hang")  # chrome never says it is listening
    sessions, _ = sessions_for(chrome)
    RUN_BROWSER.set("thread-6")
    opening = asyncio.create_task(use(sessions, "browser_open", url=PAGE))
    for _ in range(500):
        if chrome.pid_file.exists() and chrome.profile_file.exists():
            break
        await asyncio.sleep(0.01)
    assert chrome.running()
    pid, profile = chrome.pid, chrome.profile
    opening.cancel()
    with pytest.raises(asyncio.CancelledError):
        await opening
    assert not chrome.running(), f"chrome {pid} still runs"
    assert not chrome.child_running()
    assert not profile.exists()
    assert sessions.sessions == {}


async def test_cancelling_a_run_after_its_widget_is_shown_freezes_the_widget(chrome: FakeChrome) -> None:
    chrome.stall.add("Page.startScreencast")
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-8")
    opening = asyncio.create_task(use(sessions, "browser_open", url=PAGE))
    for _ in range(500):
        if "Page.startScreencast" in chrome.methods():
            break
        await asyncio.sleep(0.01)
    assert [type(event) for _, event in shown.events] == [WidgetRender]
    opening.cancel()
    with pytest.raises(asyncio.CancelledError):
        await opening
    assert shown.updates() == [{"status": "ended"}]
    assert not chrome.running()
    assert not chrome.profile.exists()


async def test_a_missing_executable_is_an_error_for_the_agent(tmp_path: Path) -> None:
    sessions = BrowserSessions(str(tmp_path / "no-such-chrome"), WidgetBoard())
    with pytest.raises(BrowserUnavailable, match="could not start the browser"):
        await sessions.open("thread-7")


# ---------------------------------------------------------------- through a real agent run


class HoldingAgent(ScriptedAgent):
    """A scripted agent that waits at its second model call (after its first tool ran) until `release` is set."""

    def __init__(self, steps: list[Step]) -> None:
        super().__init__(steps)
        self.release = threading.Event()
        self.calls = 0

    async def stream(
        self,
        model_name: str,
        messages: list[Message],
        tools: list[dict[str, Any]] = [],  # noqa: B006 - BaseProvider's signature
        max_output_tokens: int | None = None,
        reasoning_effort: str | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> AsyncGenerator[StreamEvent, None]:
        self.calls += 1
        if self.calls == 2:
            await asyncio.to_thread(self.release.wait, 10)
        async for event in super().stream(model_name, messages, tools, max_output_tokens, reasoning_effort, extra_headers):
            yield event


def open_step(url: str = PAGE) -> Step:
    return Step(tool="browser_open", arguments=json.dumps({"url": url}))


def browser_client(
    grok: FakeGrok,
    agent: BaseProvider,
    chrome: FakeChrome,
    approval_tools: tuple[str, ...] = DEFAULT_APPROVAL_TOOLS,
    rules: DomainRules = DomainRules(),
) -> TestClient:
    registry = ModelRegistry()
    settings = Settings(
        approval_tools=approval_tools,
        browser_path=str(chrome.executable),
        browser_rules=rules,
        tool_categories=("search", "osmo", "browser"),
    )
    client = make_client(settings, secret_store=xai_key_store(), registry=registry)
    registry.register("grok", agent)
    return client


def until_run(ws: WebSocketTestSession, status: str) -> list[dict[str, Any]]:
    """Every event up to the point where an agent run reaches `status`."""
    seen: list[dict[str, Any]] = []
    while True:
        message = ws.receive()
        if message.get("text") is None:
            continue
        event: dict[str, Any] = json.loads(message["text"])
        seen.append(event)
        if event["type"] == "agent.update" and event["status"] == status:
            return seen


def until_ended(ws: WebSocketTestSession, widget_id: str) -> list[dict[str, Any]]:
    """Every event up to the point where the widget is marked ended."""
    seen: list[dict[str, Any]] = []
    while not (seen and seen[-1]["type"] == "widget.update" and seen[-1]["id"] == widget_id and seen[-1]["patch"] == {"status": "ended"}):
        message = ws.receive()
        if message.get("text") is not None:
            seen.append(json.loads(message["text"]))
    return seen


def widget_events(events: list[dict[str, Any]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """The browser widget's render, and the patches shown for it after."""
    [render] = [e for e in events if e["type"] == "widget.render"]
    assert render["widget"]["type"] == "browser" and render["widget"]["props"] == {"status": "live"}
    return render["widget"], [e["patch"] for e in events if e["type"] == "widget.update" and e["id"] == render["widget"]["id"]]


def browser_up(chrome: FakeChrome) -> bool:
    return chrome.running() and chrome.child_running() and chrome.profile.is_dir()


def assert_browser_gone(chrome: FakeChrome) -> None:
    assert not chrome.running() and not chrome.child_running()
    assert not chrome.profile.exists()


def thread_of(client: TestClient) -> str:
    thread_id: str = client.get("/api/threads").json()["threads"][0]["id"]
    return thread_id


def user_sends(ws: WebSocketTestSession, **event: Any) -> None:
    ws.send_text(json.dumps(event))


def test_a_run_ending_leaves_its_browser_up_and_streaming_and_the_next_run_reuses_it(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = ScriptedAgent([open_step(), Step(text="The boots cost $80."), Step(tool="browser_read"), Step(text="Same page.")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        first_run = start_agent(ws, grok, "find boots")
        first = until_run(ws, "completed")
        widget, patches = widget_events(first)
        assert {"status": "ended"} not in patches
        assert browser_up(chrome)

        # Between runs the widget keeps streaming.
        chrome.push_frame("/9j/DDDD")
        while (patch := next_event(ws, "widget.update")["patch"]).get("frame") != "data:image/jpeg;base64,/9j/DDDD":
            assert patch != {"status": "ended"}

        # Finish the voice acknowledgement before announcing completion.
        answer(grok, "Browsing.", "ack1")
        # The next run of the thread gets the same browser: no new chrome, no second widget.
        told(grok, f"[agent {first_run}] done")
        say(grok, "Look at it again.")
        call(grok, "run_agent", {"task": "read the page"}, "a2", "r2")
        assert tool_output(grok)["status"] == "running"
        second = until_run(ws, "completed")
        assert [e for e in second if e["type"] == "widget.render"] == []
        assert {"status": "ended"} not in [e.get("patch") for e in second]
        assert chrome.methods().count("Target.createTarget") == 1 and "Accessibility.getFullAXTree" in chrome.methods()
        assert widget["id"]
        assert browser_up(chrome)
    # The server shutting down ends it.
    assert_browser_gone(chrome)


def test_a_failed_or_cancelled_run_leaves_its_browser_up(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = HoldingAgent([open_step(), Step(text="never reached")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "find boots")
        next_event(ws, "widget.render")
        assert chrome.running()
        say(grok, "Never mind, stop it.")
        call(grok, "cancel_agent", {"run_id": run_id}, "c1", "r2")
        tool_output(grok)
        events = until_run(ws, "cancelled")
        assert {"status": "ended"} not in [e.get("patch") for e in events]
        assert browser_up(chrome)
        agent.release.set()  # let the abandoned model call return before the server shuts down
    assert_browser_gone(chrome)


def test_a_failed_run_leaves_its_browser_up(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = HoldingAgent([open_step()])  # no second step: the next model call raises
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        start_agent(ws, grok, "find boots")
        next_event(ws, "widget.render")
        agent.release.set()
        events = until_run(ws, "failed")
        assert {"status": "ended"} not in [e.get("patch") for e in events]
        assert browser_up(chrome)
    assert_browser_gone(chrome)


def test_a_server_shutdown_closes_the_browsers_of_running_runs(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = HoldingAgent([open_step(), Step(text="never reached")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        start_agent(ws, grok, "find boots")
        next_event(ws, "widget.render")
        assert chrome.running()
        # The run's model call is let go only after the server has started shutting down.
        threading.Timer(0.3, agent.release.set).start()
    assert_browser_gone(chrome)


def test_the_end_of_the_session_closes_the_threads_browser(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = ScriptedAgent([open_step(), Step(text="done")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        start_agent(ws, grok, "find boots")
        widget, _ = widget_events(until_run(ws, "completed"))
        assert browser_up(chrome)
        user_sends(ws, type="session.end")
        frames = until_ended(ws, widget["id"])
        assert frames[-1]["patch"] == {"status": "ended"}
        assert_browser_gone(chrome)


def test_ending_the_session_mid_run_lets_the_run_finish_and_closes_the_browser_after_it(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = HoldingAgent([open_step(), Step(text="The boots cost $80.")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "find boots")
        widget = next_event(ws, "widget.render")["widget"]
        thread_id = thread_of(client)

        user_sends(ws, type="session.end")
        until(lambda: next_event(ws, "state")["state"] == "idle")
        # The run is not stopped and its browser stays up while it works.
        time.sleep(0.2)
        assert browser_up(chrome)
        assert [run["status"] for run in client.get("/api/runs").json()["runs"]] == ["running"]

        agent.release.set()
        events = until_ended(ws, widget["id"])
        # The run finished first, and then the browser closed.
        assert [e["status"] for e in events if e["type"] == "agent.update"][-1] == "completed"
        assert_browser_gone(chrome)

        # The result was stored with the thread, as every run's is, and is there for a client that connects again.
        for _ in range(2):
            detail = client.get(f"/api/threads/{thread_id}").json()
            assert [(run["runId"], run["status"], run["result"]) for run in detail["runs"]] == [(run_id, "completed", "The boots cost $80.")]
            assert f"[agent {run_id}] done: The boots cost $80." in [m["text"] for m in detail["messages"]]
            with client.websocket_connect("/ws") as again:
                user_sends(again, type="session.start", voice="eve", threadId=thread_id)
                assert next_event(again, "thread")["thread"]["id"] == thread_id


def test_a_new_session_on_the_thread_before_the_run_is_over_keeps_its_browser(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = HoldingAgent([open_step(), Step(text="The boots cost $80.")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        start_agent(ws, grok, "find boots")
        next_event(ws, "widget.render")
        thread_id = thread_of(client)
        user_sends(ws, type="session.end")
        until(lambda: next_event(ws, "state")["state"] == "idle")
        user_sends(ws, type="session.start", voice="eve", threadId=thread_id)
        restored = next_event(ws, "widget.render")
        assert restored["widget"]["type"] == "browser"

        agent.release.set()
        until_run(ws, "completed")
        time.sleep(0.3)
        assert browser_up(chrome)
    assert_browser_gone(chrome)


def test_the_user_can_close_the_browser_from_the_widget(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = ScriptedAgent([open_step(), Step(text="done")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        start_agent(ws, grok, "find boots")
        widget, _ = widget_events(until_run(ws, "completed"))
        # Some other widget's id changes nothing.
        user_sends(ws, type="browser.close", id="w-other")
        time.sleep(0.2)
        assert browser_up(chrome)
        user_sends(ws, type="browser.close", id=widget["id"])
        until_ended(ws, widget["id"])
        assert_browser_gone(chrome)


def test_a_client_that_connects_again_gets_the_browser_widget_back_as_it_is(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = ScriptedAgent([open_step(), Step(text="done")])
    with browser_client(grok, agent, chrome) as client:
        with client.websocket_connect("/ws") as first:
            start_agent(first, grok, "find boots")
            widget, patches = widget_events(until_run(first, "completed"))
            thread_id = thread_of(client)
        # The page went away (a reload, a lost connection): without session.end the browser stays.
        assert browser_up(chrome)

        with client.websocket_connect("/ws") as second:
            user_sends(second, type="session.start", voice="eve", threadId=thread_id)
            restored = next_event(second, "widget.render")
            assert restored["widget"]["id"] == widget["id"] and restored["widget"]["type"] == "browser"
            props = restored["widget"]["props"]
            assert props["status"] == "live" and props["url"] == PAGE
            assert props["frame"].startswith("data:image/jpeg;base64,/9j/")
            # Another thread (a new one) is not shown this browser.
        with client.websocket_connect("/ws") as other:
            user_sends(other, type="session.start", voice="eve")
            assert next_event(other, "thread")["thread"]["id"] != thread_id
            other.send_text(json.dumps({"type": "session.end"}))
            time.sleep(0.2)
            assert browser_up(chrome)


def test_the_user_clicks_scrolls_and_types_into_the_page_without_approval(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = HoldingAgent([open_step(), Step(text="done")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        start_agent(ws, grok, "find boots")
        render = next_event(ws, "widget.render")["widget"]
        widget_id = render["id"]
        while "frame" not in next_event(ws, "widget.update")["patch"]:  # the user sees a page before they can touch it
            pass
        # The page the user sees is 800 x 600 CSS pixels (what chrome reported with the frames): fractions map onto it.
        user_sends(ws, type="browser.click", id="w-other", x=0.1, y=0.1)  # not this thread's browser: ignored
        user_sends(ws, type="browser.click", id=widget_id, x=0.5, y=0.25)
        user_sends(ws, type="browser.scroll", id=widget_id, x=0.25, y=0.5, deltaX=0, deltaY=120)
        user_sends(ws, type="browser.key", id=widget_id, key="a", code="KeyA", keyCode=65)
        user_sends(ws, type="browser.key", id=widget_id, key="Backspace", code="Backspace", keyCode=8)
        user_sends(ws, type="browser.key", id=widget_id, key="Enter", code="Enter", keyCode=13)
        until(lambda: len(chrome.params("Input.dispatchKeyEvent")) == 6)

        mouse = [(p["type"], p["x"], p["y"]) for p in chrome.params("Input.dispatchMouseEvent")]
        assert mouse == [("mousePressed", 400, 150), ("mouseReleased", 400, 150), ("mouseWheel", 200, 300)]
        assert chrome.params("Input.dispatchMouseEvent")[2]["deltaY"] == 120
        keys = [(p["type"], p["key"], p.get("text"), p["windowsVirtualKeyCode"]) for p in chrome.params("Input.dispatchKeyEvent")]
        assert keys == [
            ("keyDown", "a", "a", 65),
            ("keyUp", "a", None, 65),
            ("rawKeyDown", "Backspace", None, 8),
            ("keyUp", "Backspace", None, 8),
            ("keyDown", "Enter", "\r", 13),
            ("keyUp", "Enter", None, 13),
        ]
        # browser_click and browser_type are approval tools, yet nobody approved anything: the user's own input goes straight to the page.
        agent.release.set()
        assert {event["type"] for event in until_run(ws, "completed")} & {"approval.request"} == set()


def test_input_the_protocol_does_not_allow_never_reaches_the_page(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = HoldingAgent([open_step(), Step(text="done")])
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        start_agent(ws, grok, "find boots")
        widget_id = next_event(ws, "widget.render")["widget"]["id"]
        user_sends(ws, type="browser.click", id=widget_id, x=2, y=0.5)  # outside the displayed page
        user_sends(ws, type="browser.key", id=widget_id, key="", code="", keyCode=0)
        user_sends(ws, type="browser.click", id=widget_id, x=0.5, y=0.5, extra=True)
        user_sends(ws, type="browser.close", id=widget_id, extra=True)
        time.sleep(0.3)
        assert chrome.params("Input.dispatchMouseEvent") == [] and chrome.params("Input.dispatchKeyEvent") == []
        assert browser_up(chrome)
        agent.release.set()


async def test_the_user_cannot_point_at_a_page_that_has_shown_no_frame(chrome: FakeChrome) -> None:
    sessions, _ = sessions_for(chrome)
    RUN_BROWSER.set("thread-12")
    await use(sessions, "browser_open", url=PAGE)
    session = sessions.sessions["thread-12"]
    session.viewport = None
    with pytest.raises(BrowserError, match="no frame"):
        await session.drive(BrowserClick(type="browser.click", id=session.widget_id, x=0.5, y=0.5))
    await sessions.close_all()


def test_clicking_and_typing_wait_for_approval_but_reading_does_not(grok: FakeGrok, chrome: FakeChrome) -> None:
    click = json.dumps({"ref": 3, "target": "the Buy now button"})
    agent = ScriptedAgent(
        [
            open_step(),
            Step(tool="browser_read"),
            Step(tool="browser_click", arguments=click),
            Step(tool="browser_click", arguments=click),
            Step(text="Done."),
        ]
    )
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        start_agent(ws, grok, "buy boots")
        asked = next_event(ws, "approval.request")
        assert asked["tool"] == "browser_click" and asked["summary"] == "Clicking · the Buy now button"
        assert json.loads(asked["arguments"]) == {"ref": 3, "target": "the Buy now button"}
        # Opening and reading ran without asking; the click has not happened.
        assert {"Page.navigate", "Accessibility.getFullAXTree"} <= set(chrome.methods())
        assert chrome.params("Input.dispatchMouseEvent") == []

        assert client.post(f"/api/approvals/{asked['approvalId']}", json={"approved": False}).status_code == 204
        second = next_event(ws, "approval.request")
        assert chrome.params("Input.dispatchMouseEvent") == []
        assert client.post(f"/api/approvals/{second['approvalId']}", json={"approved": True}).status_code == 204
        until_run(ws, "completed")
        assert [p["type"] for p in chrome.params("Input.dispatchMouseEvent")] == ["mousePressed", "mouseReleased"]


def test_without_a_browser_path_the_tools_say_so(grok: FakeGrok, chrome: FakeChrome) -> None:
    agent = ScriptedAgent([open_step(), Step(text="I could not browse.")])
    registry = ModelRegistry()
    settings = Settings(tool_categories=("search", "browser"))
    with make_client(settings, secret_store=xai_key_store(), registry=registry) as client:
        registry.register("grok", agent)
        with client.websocket_connect("/ws") as ws:
            start_agent(ws, grok, "find boots")
            update = next_event(ws, "agent.update")
            while update["status"] != "completed":
                update = next_event(ws, "agent.update")
            assert chrome.methods() == []


# ------------------------------------------------------------ idle browsers

MINUTE = 60.0
THIRTY_MINUTES = 30 * MINUTE


async def test_an_abandoned_browser_is_closed_after_the_idle_time_and_a_used_one_is_not(chrome: FakeChrome) -> None:
    clock = Clock()
    sessions, shown = sessions_for(chrome, clock)
    RUN_BROWSER.set("thread-idle")
    await use(sessions, "browser_open", url=PAGE)
    await settle(shown, "frame", 1)

    clock.now += THIRTY_MINUTES - 1
    await sessions.reap_idle()
    assert browser_up(chrome)

    # Any use starts the time again: a tool call, then the user's input or the thread being opened (`touch`).
    await use(sessions, "browser_read")
    clock.now += THIRTY_MINUTES - 1
    await sessions.reap_idle()
    assert browser_up(chrome)
    sessions.touch("thread-idle")
    clock.now += THIRTY_MINUTES - 1
    await sessions.reap_idle()
    assert browser_up(chrome)

    clock.now += 1
    await sessions.reap_idle()
    assert_browser_gone(chrome)
    assert sessions.sessions == {}
    assert shown.updates()[-1] == {"status": "ended"}

    # The next use launches a new one.
    await use(sessions, "browser_open", url=PAGE)
    assert sessions.sessions["thread-idle"].usable
    await sessions.close_all()


async def test_an_idle_browser_is_kept_while_a_run_holds_it_and_counted_from_the_end_of_the_run(chrome: FakeChrome) -> None:
    clock = Clock()
    sessions, _ = sessions_for(chrome, clock)
    RUN_BROWSER.set("thread-held")
    await use(sessions, "browser_open", url=PAGE)
    sessions.hold("thread-held")
    sessions.hold("thread-held")

    clock.now += 3 * THIRTY_MINUTES
    await sessions.reap_idle()
    assert browser_up(chrome)
    await sessions.release("thread-held")
    await sessions.reap_idle()
    assert browser_up(chrome), "one of two runs is still going"

    await sessions.release("thread-held")
    await sessions.reap_idle()
    assert browser_up(chrome), "the idle time starts when the last run ends"
    clock.now += THIRTY_MINUTES
    await sessions.reap_idle()
    assert_browser_gone(chrome)


async def test_idle_browsers_of_other_threads_are_closed_on_their_own_time(chrome: FakeChrome) -> None:
    clock = Clock()
    sessions, _ = sessions_for(chrome, clock)
    RUN_BROWSER.set("thread-old")
    await use(sessions, "browser_open", url=PAGE)
    clock.now += THIRTY_MINUTES - MINUTE
    RUN_BROWSER.set("thread-new")
    await use(sessions, "browser_open", url=PAGE)
    old, new = sessions.sessions["thread-old"], sessions.sessions["thread-new"]
    clock.now += MINUTE
    await sessions.reap_idle()
    assert set(sessions.sessions) == {"thread-new"} and old.closed and not new.closed
    await sessions.close_all()


async def test_the_idle_watch_closes_an_abandoned_browser_by_itself(chrome: FakeChrome, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("symphony_server.browser.sessions.IDLE_CHECK_SECONDS", 0.01)
    clock = Clock()
    sessions, _ = sessions_for(chrome, clock)
    RUN_BROWSER.set("thread-watch")
    await use(sessions, "browser_open", url=PAGE)
    watch = asyncio.create_task(sessions.watch_idle())
    try:
        await asyncio.sleep(0.05)
        assert browser_up(chrome)
        clock.now += THIRTY_MINUTES
        for _ in range(500):
            if not sessions.sessions:
                break
            await asyncio.sleep(0.01)
        assert_browser_gone(chrome)
    finally:
        watch.cancel()
        await asyncio.gather(watch, return_exceptions=True)
        await sessions.close_all()


async def test_ending_a_voice_session_closes_the_browser_at_once_when_no_run_holds_it_and_after_the_run_when_one_does(chrome: FakeChrome) -> None:
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-end")
    await use(sessions, "browser_open", url=PAGE)
    await sessions.end("thread-end")
    assert_browser_gone(chrome)

    await use(sessions, "browser_open", url=PAGE)
    sessions.hold("thread-end")
    await sessions.end("thread-end")
    assert browser_up(chrome)
    assert {"status": "ended"} != shown.updates()[-1]
    await sessions.release("thread-end")
    assert_browser_gone(chrome)
    assert shown.updates()[-1] == {"status": "ended"}

    # A new voice session on the thread before the run is over keeps the browser.
    await use(sessions, "browser_open", url=PAGE)
    sessions.hold("thread-end")
    await sessions.end("thread-end")
    sessions.resume("thread-end")
    await sessions.release("thread-end")
    assert browser_up(chrome)
    await sessions.close_all()

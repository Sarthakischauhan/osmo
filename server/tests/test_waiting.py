"""Waiting for the user: approvals, questions, hand-offs and secrets are one kind of wait on the stream, and a secret is
in none of what is saved, shown, logged or sent to a model."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import stat
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from conftest import FakeGrok, make_client, stream_of, xai_key_store
from core_ai import ModelRegistry
from core_harness import EventSink, Tool
from fake_chrome import FakeChrome, sessions_for
from pydantic import SecretStr
from test_agent_collab import RecordingAgent
from test_agents import Step, start_agent
from test_browser import browser_client
from test_session import next_event
from test_steering import until_status

from osmo_server.agent.inputs import INPUT_REQUESTED, INPUT_RESOLVED, InputAsk, InputDesk, Reply
from osmo_server.agent.secrets import BLANK, ScrubbedTool, SecretDesk
from osmo_server.browser.session import SECRET_FUNCTION, BrowserError
from osmo_server.credentials.keychain import MemoryKeychain
from osmo_server.integrations.github import run_gh
from osmo_server.settings import Settings

TOKEN = "ghp_9fQ2LmZx81VtUoKe77aB"


async def test_a_wait_always_ends_with_an_event() -> None:
    desk, sink = InputDesk(), EventSink()

    async def outcome(ask: InputAsk, end: Callable[[], object], timeout_s: float = 5) -> str:
        waiting = asyncio.create_task(desk.ask(sink.emit, "run:t", ask, timeout_s))
        await asyncio.sleep(0.01)
        end()
        return (await waiting).outcome

    question = InputAsk(kind="question", prompt="Which night?")
    assert await outcome(question, lambda: desk.reply(question.request_id, Reply("answered", "Friday"))) == "answered"
    assert await outcome(InputAsk(kind="approval", prompt="Click"), lambda: None, 0.02) == "expired"
    assert await outcome(InputAsk(kind="secret", prompt="A code."), lambda: desk.dismiss("run:t")) == "cancelled"
    left = asyncio.create_task(desk.ask(sink.emit, "run:t", InputAsk(kind="question", prompt="x"), 5))
    await asyncio.sleep(0.01)
    left.cancel()
    with pytest.raises(asyncio.CancelledError):
        await left
    assert [event.event_type for event in sink.events] == [INPUT_REQUESTED, INPUT_RESOLVED] * 4
    assert [event.payload["outcome"] for event in sink.events[1::2]] == ["answered", "expired", "cancelled", "cancelled"]
    assert desk.waiting == {}


async def test_a_reply_of_the_wrong_kind_or_too_late_changes_nothing() -> None:
    desk, sink = InputDesk(), EventSink()
    ask = InputAsk(kind="approval", prompt="Click")
    waiting = asyncio.create_task(desk.ask(sink.emit, "run:t", ask, 5))
    await asyncio.sleep(0.01)
    assert not desk.reply(ask.request_id, Reply("answered", "yes"))
    assert desk.reply(ask.request_id, Reply("approved")) and not desk.reply(ask.request_id, Reply("denied"))
    assert (await waiting).outcome == "approved"
    assert not desk.reply(ask.request_id, Reply("approved"))


class Leaky(RecordingAgent):

    def saw(self, text: str) -> bool:
        return any(text in seen for seen in self.seen)


def fake_gh(folder: Path) -> Path:
    gh = folder / "gh"
    gh.write_text(f"""#!/bin/sh
if [ "$GH_TOKEN" = "{TOKEN}" ]; then
  echo '{{"login": "sam", "name": "token is '"$GH_TOKEN"'"}}'
  echo "$@" >> "{folder}/args"
else
  echo "HTTP 401: run gh auth login" >&2
  exit 1
fi
""")
    gh.chmod(gh.stat().st_mode | stat.S_IXUSR)
    return gh


ASK_FOR_GITHUB = Step(tool="request_secret", arguments=json.dumps({"what": "a GitHub access token", "reason": "To read your pull requests.", "use": "github"}))
READ_ME = Step(tool="github_read", arguments=json.dumps({"action": "me"}))


def github_client(agent: RecordingAgent, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, keychain: MemoryKeychain | None = None) -> Any:
    monkeypatch.setenv("OSMO_GH_PATH", str(fake_gh(tmp_path)))
    registry = ModelRegistry()
    settings = Settings(database_file=tmp_path / "osmo.db", tool_categories=("osmo", "github"), approval_tools=())
    client = make_client(settings, secret_store=xai_key_store(), registry=registry, keychain=keychain)
    registry.register("grok", agent)
    return client


def test_a_token_is_used_but_never_written_down(grok: FakeGrok, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    agent = Leaky([READ_ME, ASK_FOR_GITHUB, READ_ME, Step(text=f"Signed in as sam with {TOKEN}.")])
    published: list[str] = []
    with github_client(agent, tmp_path, monkeypatch) as client, client.websocket_connect("/ws") as ws:
        client.app.state.stream.listen(lambda item: published.append(item.model_dump_json()))
        run_id = start_agent(ws, grok, "who am I on GitHub")
        asked = next_event(ws, "input.requested")
        assert asked == {
            "type": "input.requested", "requestId": asked["requestId"], "runId": run_id, "kind": "secret", "prompt": "a GitHub access token.",
            "choices": [], "destination": "GitHub", "reason": "To read your pull requests.",
        }
        assert client.get("/api/runs").json()["runs"][0]["status"] == "waiting"
        path = f"/api/inputs/{asked['requestId']}"
        refused = client.post(path, json={"secret": TOKEN, "answer": "x"})
        assert refused.status_code == 422 and TOKEN not in refused.text
        assert client.post(path, json={"answer": TOKEN}).status_code == 409
        assert client.post(path, json={"secret": "two\nlines"}).status_code == 400
        given = client.post(path, json={"secret": TOKEN})
        assert given.status_code == 204
        assert next_event(ws, "input.resolved") == {"type": "input.resolved", "requestId": asked["requestId"], "runId": run_id, "kind": "secret", "outcome": "provided"}
        done = until_status(ws, run_id, "completed")
        assert done["result"] == f"Signed in as sam with {BLANK}."
        assert (tmp_path / "args").read_text().startswith("api -X GET")
        assert agent.saw('"login": "sam"') and agent.saw(BLANK)
        thread = client.get("/api/threads").json()["threads"][0]["id"]
        shown = client.get(f"/api/threads/{thread}").text + client.get("/api/runs").text
        assert client.app.state.stream.history(thread)
    sent_to_voice: list[str] = []
    while not grok.received.empty():
        message = grok.received.get()
        sent_to_voice.append(message if isinstance(message, str) else "")
    disk = b"".join(file.read_bytes() for file in tmp_path.glob("osmo.db*"))
    assert not agent.saw(TOKEN)
    for place in ("\n".join(published), shown, caplog.text, "\n".join(sent_to_voice), disk.decode("latin-1"), (tmp_path / "args").read_text()):
        assert TOKEN not in place


def test_a_declined_secret_lets_the_run_carry_on_without_it(grok: FakeGrok, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    agent = Leaky([ASK_FOR_GITHUB, READ_ME, Step(text="I could not sign in.")])
    with github_client(agent, tmp_path, monkeypatch) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "who am I on GitHub")
        asked = next_event(ws, "input.requested")
        assert client.post(f"/api/inputs/{asked['requestId']}", json={"declined": True}).status_code == 204
        assert next_event(ws, "input.resolved")["outcome"] == "declined"
        until_status(ws, run_id, "completed")
        assert agent.saw("the user chose not to give it") and agent.saw("request_secret (use github)")


def test_a_remembered_token_is_there_for_the_next_task_and_a_forgotten_one_is_not(grok: FakeGrok, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    keychain = MemoryKeychain()
    with github_client(Leaky([ASK_FOR_GITHUB, Step(text="ok")]), tmp_path, monkeypatch, keychain) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "connect GitHub")
        client.post(f"/api/inputs/{next_event(ws, 'input.requested')['requestId']}", json={"secret": TOKEN, "remember": True})
        until_status(ws, run_id, "completed")
    desk = SecretDesk(keychain)
    kept = desk.github("another-thread")
    assert kept is not None and kept.get_secret_value() == TOKEN
    desk.forget_github()
    assert desk.github("another-thread") is None


def test_a_secret_is_tied_to_its_task_and_its_site() -> None:
    desk = SecretDesk(MemoryKeychain())
    assert desk.keep("website", "acme.com", "t1", SecretStr("4821")) is None
    assert desk.keep("github", "", "t1", SecretStr(TOKEN)) is None
    assert desk.website("acme.com", "t2") is None and desk.website("evil.com", "t1") is None and desk.github("t2") is None
    held = desk.website("acme.com", "t1")
    assert held is not None and held.get_secret_value() == "4821"
    assert desk.scrub(f"code 4821, token {TOKEN}") == f"code {BLANK}, token {BLANK}"
    desk.used("acme.com", "t1")
    assert desk.website("acme.com", "t1") is None
    desk.release("t1")
    assert desk.github("t1") is None
    assert desk.scrub(f"still {TOKEN}") == f"still {BLANK}" and desk.scrub("in 4821 days") == "in 4821 days"
    assert TOKEN not in repr(desk.held) and TOKEN not in repr(desk)


async def test_what_a_tool_echoes_is_blanked_before_the_model_reads_it() -> None:
    class Echo(Tool):
        async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> Any:
            del sink
            return [{"type": "text", "text": args["say"]}, {"type": "image", "data": "x"}] if args.get("parts") else args["say"]

    desk = SecretDesk(MemoryKeychain())
    desk.keep("website", "acme.com", "t1", SecretStr('pa"ss-word-long'))
    tool = ScrubbedTool(Echo(name="echo", description="", parameters={"type": "object", "properties": {}}), desk)
    assert await tool.execute(sink=EventSink(), args={"say": json.dumps({"page": 'typed pa"ss-word-long'})}) == '{"page": "typed [secret]"}'
    parts = await tool.execute(sink=EventSink(), args={"say": 'pa"ss-word-long', "parts": True})
    assert parts == [{"type": "text", "text": BLANK}, {"type": "image", "data": "x"}]


def filling(chrome: FakeChrome, answer: dict[str, Any]) -> list[dict[str, Any]]:
    called: list[dict[str, Any]] = []

    def call(params: dict[str, Any]) -> dict[str, Any]:
        if params["functionDeclaration"] != SECRET_FUNCTION:
            return {}
        called.append(params)
        return {"result": {"type": "object", "value": answer}}

    chrome.answers["Page.getFrameTree"] = {"frameTree": {"frame": {"id": "F1"}}}
    chrome.answers["Page.createIsolatedWorld"] = {"executionContextId": 7}
    chrome.answers["DOM.resolveNode"] = {"object": {"objectId": "O1"}}
    chrome.answers["Runtime.callFunctionOn"] = call
    return called


def test_a_code_is_typed_into_its_page_once_and_the_model_never_sees_it(grok: FakeGrok, chrome: FakeChrome) -> None:
    code = "829-114-code"
    secret = {"what": "the code Shop texted you", "reason": "To finish signing in.", "use": "website", "site": "shop.test"}
    fill = Step(tool="browser_fill_secret", arguments=json.dumps({"ref": 3, "target": "the code field"}))
    agent = Leaky([
        Step(tool="browser_open", arguments=json.dumps({"url": "https://shop.test/boots"})), Step(tool="request_secret", arguments=json.dumps(secret)),
        fill, fill, Step(text="Signed in."),
    ])
    called = filling(chrome, {})
    chrome.answers["Runtime.evaluate"] = {"result": {"type": "object", "value": {"url": "https://shop.test/boots", "title": "Shop", "text": "Enter the code"}}}
    with browser_client(grok, agent, chrome) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "sign in to the shop")
        asked = next_event(ws, "input.requested")
        assert (asked["kind"], asked["destination"]) == ("secret", "shop.test")
        assert client.post(f"/api/inputs/{asked['requestId']}", json={"secret": code}).status_code == 204
        until_status(ws, run_id, "completed")
        assert [params["arguments"] for params in called] == [[{"value": "https://shop.test"}, {"value": code}]]
        assert agent.saw('"filled": "the code field"') and agent.saw("the user has given no secret for shop.test")
        assert not agent.saw(code)
        rest = []
        while not stream_of(ws).empty():
            rest.append(json.dumps(stream_of(ws).get()))
        assert code not in "".join(rest)


async def test_a_secret_is_not_filled_on_a_page_that_moved_away(chrome: FakeChrome) -> None:
    filling(chrome, {"problem": "origin"})
    sessions, _ = sessions_for(chrome)
    session = await sessions.open("t1")
    with pytest.raises(BrowserError, match="not the site the secret was given for"):
        await session.fill_secret(3, "https://shop.test", SecretStr("829114"), "the code field")
    await sessions.close_all()


def test_the_token_reaches_gh_in_its_environment_only(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OSMO_GH_PATH", str(fake_gh(tmp_path)))
    monkeypatch.delenv("GH_TOKEN", raising=False)
    code, _, err = asyncio.run(run_gh(["api", "user"]))
    assert code == 1 and "auth login" in err
    code, out, _ = asyncio.run(run_gh(["api", "user"], SecretStr(TOKEN)))
    assert code == 0 and json.loads(out)["login"] == "sam"
    assert "GH_TOKEN" not in os.environ

from __future__ import annotations

import json
import logging
import time
from typing import Any

import anyio
import pytest
from conftest import QUIET_S, FakeGrok, make_client, socket_event, stream_of
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

from osmo_server.settings import Settings

DINNER = {
    "type": "options",
    "props": {
        "prompt": "Pick a dinner spot",
        "choices": [
            {"id": "italian", "label": "Italian, wood-fired", "detail": "0.4 mi"},
            {"id": "ramen", "label": "Ramen counter", "detail": "0.8 mi"},
        ],
    },
}


SESSION_EVENTS = frozenset({"state", "models", "voice.configured", "voice.preview", "voice.error", "thread", "desktop.request", "music.command"})


def next_event(ws: WebSocketTestSession, event_type: str) -> dict[str, Any]:
    deadline = time.monotonic() + QUIET_S
    while time.monotonic() < deadline:
        if event_type in SESSION_EVENTS:
            event = socket_event(ws)
            if event is None:
                time.sleep(0.005)
        else:
            event = stream_of(ws).get(timeout=QUIET_S)
        if event is not None and event["type"] == event_type:
            return event
    raise AssertionError(f"no {event_type} event")


def heard(ws: WebSocketTestSession) -> dict[str, Any]:
    while True:
        event = next_event(ws, "transcript.delta")
        if event["role"] == "user" and event.get("final"):
            return event


def start(ws: WebSocketTestSession, grok: FakeGrok) -> dict[str, Any]:
    ws.send_text(json.dumps({"type": "session.start", "voice": "eve"}))
    assert next_event(ws, "state")["state"] == "listening"
    assert next_event(ws, "voice.configured")["selection"]["voice"] == "eve"
    return grok.next_of("session.update")


def say(grok: FakeGrok, text: str) -> None:
    grok.send({"type": "input_audio_buffer.speech_stopped"})
    grok.send({"type": "conversation.item.input_audio_transcription.completed", "item_id": "u", "transcript": text})


def asked(grok: FakeGrok) -> str:
    item = grok.next_of("conversation.item.create")["item"]
    grok.next_of("response.create")
    text: str = item["content"][0]["text"]
    return text


def call(grok: FakeGrok, name: str, args: dict[str, Any], call_id: str, response_id: str = "r1") -> None:
    grok.send({"type": "response.created", "response": {"id": response_id}})
    grok.send(
        {
            "type": "response.function_call_arguments.done",
            "response_id": response_id,
            "call_id": call_id,
            "name": name,
            "arguments": json.dumps(args),
        }
    )
    grok.send({"type": "response.done", "response": {"id": response_id}})


def tool_output(grok: FakeGrok) -> dict[str, Any]:
    item = grok.next_of("conversation.item.create")["item"]
    assert item["type"] == "function_call_output"
    grok.next_of("response.create")
    output: dict[str, Any] = json.loads(item["output"])
    return output


def answer(grok: FakeGrok, text: str, response_id: str) -> None:
    grok.send({"type": "response.created", "response": {"id": response_id}})
    grok.send({"type": "response.output_audio_transcript.delta", "response_id": response_id, "delta": text})
    grok.send({"type": "response.done", "response": {"id": response_id}})


def wait_listening(ws: WebSocketTestSession) -> dict[str, Any]:
    while (state := next_event(ws, "state"))["state"] != "listening":
        pass
    return state


def test_session_start_configures_grok_server_side(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        update = start(ws, grok)
        assert grok.headers.get(timeout=5) == "Bearer test-key"
        assert grok.paths.get(timeout=5) == "/v1/realtime?model=grok-voice-latest"
        session = update["session"]
        assert session["voice"] == "eve"
        assert session["turn_detection"] == {"type": "server_vad"}
        names = {tool["name"] for tool in session["tools"]}
        assert names == {
            "web_search", "set_voice",
            "run_agent", "open_on_screen", "agent_status", "cancel_agent", "message_agent", "answer_agent",
            "vault_search", "vault_read", "vault_write",
            "calendar_events", "calendar_add_event", "automation_create",
            "music_play", "music_control", "music_status",
        }
        assert all(tool["type"] == "function" for tool in session["tools"])

        ws.send_bytes(b"\x01\x00\x02\x00")
        assert grok.next_bytes() == b"\x01\x00\x02\x00"


def test_the_first_utterance_names_the_thread(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"type": "session.start", "voice": "eve"}))
        opened = next_event(ws, "thread")["thread"]
        assert opened["title"] == "New conversation"
        assert next_event(ws, "state")["state"] == "listening"
        say(grok, "  Weather this weekend in Palo Alto?  ")
        renamed = next_event(ws, "thread")["thread"]
        assert renamed["id"] == opened["id"]
        assert renamed["title"] == "Weather this weekend in Palo Alto"
        say(grok, "And Sunday?")
        assert [heard(ws)["text"], heard(ws)["text"]] == ["Weather this weekend in Palo Alto?", "And Sunday?"]


def test_a_spoken_turn_runs_a_voice_tool(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "What's playing?")
        opened = next_event(ws, "transcript.delta")
        item = opened["itemId"]
        assert opened == {"type": "transcript.delta", "role": "user", "text": "", "itemId": item}
        assert heard(ws).items() >= {"role": "user", "text": "What's playing?", "final": True, "via": "voice"}.items()

        call(grok, "music_status", {}, "c1")
        assert [next_event(ws, "state")["state"], next_event(ws, "state")["state"]] == ["thinking", "working"]
        assert tool_output(grok)["playing"] is False

        answer(grok, "Nothing right now.", "r2")
        assert next_event(ws, "transcript.delta").items() >= {"role": "assistant", "text": "Nothing right now."}.items()
        wait_listening(ws)


def test_grok_string_status_details_does_not_discard_tool_calls(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "what's playing")
        grok.send({"type": "response.created", "response": {"id": "r1"}})
        grok.send({"type": "response.function_call_arguments.done", "response_id": "r1", "call_id": "c1", "name": "music_status", "arguments": "{}"})
        grok.send({"type": "response.done", "response": {"id": "r1", "status": "completed", "status_details": "unimplemented"}})
        assert tool_output(grok)["playing"] is False


def test_the_voice_model_cannot_draw_widgets(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "show me")
        call(grok, "render_widget", DINNER, "c1")
        assert tool_output(grok) == {"error": "unknown tool render_widget"}


def test_realtime_reasoning_deltas_are_streamed_to_the_browser(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "think about this")
        grok.send({"type": "response.created", "response": {"id": "r1"}})
        grok.send({"type": "response.reasoning_summary_text.delta", "response_id": "r1", "delta": "Considering options..."})
        grok.send({"type": "response.output_audio_transcript.delta", "response_id": "r1", "delta": "Here is my answer."})
        grok.send({"type": "response.done", "response": {"id": "r1", "status": "completed"}})
        reasoning_event = next_event(ws, "transcript.delta")
        while reasoning_event.get("reasoning") != "Considering options...":
            reasoning_event = next_event(ws, "transcript.delta")
        assert reasoning_event["role"] == "assistant"


def test_a_model_switch_replays_the_thread(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "show me")
        answer(grok, "Done.", "h1")
        wait_listening(ws)
        ws.send_text(json.dumps({"type": "session.configure", "model": "grok-voice-3.0", "voice": "eve"}))
        assert next_event(ws, "voice.configured")["selection"]["model"] == "grok-voice-3.0"
        assert grok.closed.get(timeout=5) == "/v1/realtime?model=grok-voice-latest"
        grok.next_of("session.update")

        replayed = [grok.next_of("conversation.item.create")["item"] for _ in range(2)]
        assert [replayed_entry(item) for item in replayed] == [("user", "show me"), ("assistant", "Done.")]


def replayed_entry(item: dict[str, Any]) -> tuple[str, str]:
    if item["type"] == "function_call":
        return "function_call", item["name"]
    if item["type"] == "function_call_output":
        return "function_call_output", item["call_id"]
    return item["role"], item["content"][0]["text"]


def test_barge_in_cancels_the_turn_and_drops_its_late_audio(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "tell me a story")
        grok.send({"type": "response.created", "response": {"id": "r1"}})
        grok.send(b"\x10\x00" * 4)
        assert next_event(ws, "state")["state"] == "thinking"
        assert next_event(ws, "state")["state"] == "speaking"
        assert ws.receive_bytes() == b"\x10\x00" * 4

        grok.send({"type": "input_audio_buffer.speech_started", "item_id": "u1"})
        assert next_event(ws, "state") == {"type": "state", "state": "listening", "detail": "barge-in"}
        grok.next_of("response.cancel")
        grok.send(b"\x20\x00" * 4)
        grok.send({"type": "response.output_audio_transcript.delta", "response_id": "r1", "delta": "stale"})
        grok.send({"type": "response.done", "response": {"id": "r1", "status": "cancelled"}})

        say(grok, "never mind")
        answer(grok, "fresh", "r2")
        assert [heard(ws)["text"], heard(ws)["text"]] == ["tell me a story", "never mind"]
        assert next_event(ws, "transcript.delta")["text"] == "fresh"
        assert b"\x20\x00" * 4 not in audio_so_far(ws)


def audio_so_far(ws: WebSocketTestSession) -> list[bytes]:
    played: list[bytes] = []
    while True:
        try:
            message = ws.portal.call(ws._send_rx.receive_nowait)
        except anyio.WouldBlock:
            return played
        if message.get("bytes") is not None:
            played.append(message["bytes"])


def test_barge_in_recovers_when_cancelled_response_never_finishes(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "first question")
        grok.send({"type": "response.created", "response": {"id": "r1"}})
        grok.send({"type": "response.output_audio_transcript.delta", "response_id": "r1", "delta": "First"})
        assert heard(ws)["text"] == "first question"
        assert next_event(ws, "transcript.delta")["text"] == "First"
        grok.send({"type": "input_audio_buffer.speech_started"})
        assert wait_listening(ws)["detail"] == "barge-in"
        grok.next_of("response.cancel")
        say(grok, "next question")
        answer(grok, "Next answer", "r2")
        assert heard(ws)["text"] == "next question"
        assert next_event(ws, "transcript.delta")["text"] == "Next answer"


def test_interrupt_cancels_the_active_response(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "go on")
        grok.send({"type": "response.created", "response": {"id": "r1"}})
        grok.send({"type": "response.output_audio_transcript.delta", "response_id": "r1", "delta": "So"})
        assert heard(ws)["text"] == "go on"
        assert next_event(ws, "transcript.delta").items() >= {"role": "assistant", "text": "So"}.items()
        ws.send_text(json.dumps({"type": "interrupt"}))
        assert grok.next_of("response.cancel")["type"] == "response.cancel"
        assert wait_listening(ws) == {"type": "state", "state": "listening", "detail": "barge-in"}


def test_a_transcript_landing_mid_answer_stays_above_it(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        grok.send({"type": "input_audio_buffer.speech_stopped"})
        opened = next_event(ws, "transcript.delta")
        item = opened["itemId"]
        assert opened == {"type": "transcript.delta", "role": "user", "text": "", "itemId": item}
        grok.send({"type": "response.created", "response": {"id": "r1"}})
        grok.send({"type": "response.output_audio_transcript.delta", "response_id": "r1", "delta": "Just a chat."})
        assert next_event(ws, "transcript.delta")["role"] == "assistant"
        grok.send({"type": "response.done", "response": {"id": "r1"}})
        wait_listening(ws)
        grok.send({"type": "conversation.item.input_audio_transcription.completed", "item_id": "u", "transcript": "What do you mean?"})
        assert heard(ws) == {"type": "transcript.delta", "role": "user", "text": "What do you mean?", "itemId": item, "final": True, "via": "voice"}

        ws.send_text(json.dumps({"type": "session.configure", "model": "grok-voice-3.0", "voice": "eve"}))
        assert next_event(ws, "voice.configured")["selection"]["model"] == "grok-voice-3.0"
        replayed = [grok.next_of("conversation.item.create")["item"] for _ in range(2)]
        assert [replayed_entry(item) for item in replayed] == [("user", "What do you mean?"), ("assistant", "Just a chat.")]


def test_empty_transcript_cancels_instead_of_running_a_turn(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        grok.send({"type": "input_audio_buffer.speech_stopped"})
        grok.send({"type": "response.created", "response": {"id": "r1"}})
        grok.send({"type": "conversation.item.input_audio_transcription.completed", "item_id": "u", "transcript": "   "})
        assert grok.next_json()["type"] == "response.cancel"


def test_missing_key_is_reported_not_faked(grok: FakeGrok) -> None:
    with make_client(Settings()) as client:
        with client.websocket_connect("/ws") as ws:
            ws.send_text(json.dumps({"type": "session.start"}))
            state = next_event(ws, "state")
            assert state == {"type": "state", "state": "idle", "detail": "xAI is not connected: add a key in Providers"}


def test_picker_models_are_the_catalog_realtime_models(client: TestClient) -> None:
    body = client.get("/voice-models").json()
    assert [(m["id"], m["shortLabel"]) for m in body["models"] if m["provider"] == "grok"] == [
        ("grok-voice-latest", "Latest"),
        ("grok-voice-3.0", "3.0"),
        ("grok-voice-2.0", "2.0"),
    ]
    assert body["selection"] == {"model": "grok-voice-latest", "voice": "eve", "effort": "high"}


def test_core_server_routes_are_mounted(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["ok"] is True


def test_desktop_token_is_echoed_only_to_its_holder(grok: FakeGrok) -> None:
    with make_client(Settings(app_token="desktop-secret")) as client:
        anonymous = client.get("/api/health", headers={"X-Osmo-Desktop-Token": "wrong"})
        trusted = client.get("/", headers={"X-Osmo-Desktop-Token": "desktop-secret"})
    assert "x-osmo-desktop-token" not in anonymous.headers
    assert trusted.headers["x-osmo-desktop-token"] == "desktop-secret"
    assert trusted.headers["cache-control"] == "no-store"


def test_a_malformed_client_event_is_logged_without_what_was_typed(client: TestClient, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.WARNING)
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"type": "browser.key", "id": "w1", "key": "hunter2-secret", "keyCode": 65}))
        ws.send_text(json.dumps({"type": "browser.key", "id": "w1", "key": "hunter2-secret", "code": "KeyA", "keyCode": -1}))
    deadline = time.monotonic() + 2
    while caplog.text.count("bad client event") < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert caplog.text.count("bad client event") == 2
    assert "hunter2-secret" not in caplog.text and "'input'" not in caplog.text


def test_talking_over_an_answer_keeps_what_was_said_and_marks_the_cut(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "tell me a story")
        grok.send({"type": "response.created", "response": {"id": "r1"}})
        grok.send({"type": "response.output_audio_transcript.delta", "response_id": "r1", "delta": "Once upon a time"})
        assert heard(ws)["text"] == "tell me a story"
        assert next_event(ws, "transcript.delta")["text"] == "Once upon a time"
        grok.send({"type": "input_audio_buffer.speech_started"})
        cut = next_event(ws, "transcript.delta")
        assert cut.items() >= {"role": "assistant", "text": "Once upon a time", "final": True}.items()
        assert next_event(ws, "barge_in") == {"type": "barge_in", "by": "voice", "itemId": cut["itemId"]}
        say(grok, "never mind")
        answer(grok, "Okay.", "r2")
        wait_listening(ws)
        while next_event(ws, "transcript.delta")["text"] != "Okay.":
            pass

        thread = client.get("/api/threads").json()["threads"][0]["id"]
        said = client.get(f"/api/threads/{thread}").json()["messages"]
        assert [(m["role"], m["text"], m.get("interrupted")) for m in said][:3] == [
            ("user", "tell me a story", None), ("assistant", "Once upon a time", True), ("user", "never mind", None),
        ]


def test_tapping_osmo_quiet_after_its_text_is_done_marks_that_answer(client: TestClient, grok: FakeGrok) -> None:
    with client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "go on")
        answer(grok, "A long answer.", "r1")
        while not (said := next_event(ws, "transcript.delta")).get("final") or said["role"] != "assistant":
            pass
        ws.send_text(json.dumps({"type": "interrupt", "by": "voice"}))
        assert next_event(ws, "barge_in") == {"type": "barge_in", "by": "voice", "itemId": said["itemId"]}
        ws.send_text(json.dumps({"type": "interrupt"}))
        say(grok, "thanks")
        assert heard(ws)["text"] == "thanks"
        assert [item["event"]["type"] for item in client.get(f"/api/threads/{client.get('/api/threads').json()['threads'][0]['id']}").json()["events"]].count("barge_in") == 1

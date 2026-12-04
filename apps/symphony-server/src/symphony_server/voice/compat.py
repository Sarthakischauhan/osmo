"""Fixes for core_ai voice sessions, applied when a session opens, until symphony-core carries them.

- Realtime (Grok, OpenAI, AI Gateway): Grok sends `response.done`'s `status_details` as a string ("unimplemented")
  instead of an object; reasoning deltas (`response.reasoning_summary_text.delta`, `response.reasoning.delta`,
  `response.thinking.delta`) are routed to the response stream as `ReasoningDelta`.
- Gemini Live closes the socket as soon as `setup` is rejected. core_ai sends reasoning effort as the lowercase
  catalog word (`minimal`, `low`, ...), but Live's `thinkingConfig.thinkingLevel` is the uppercase enum, and
  `gemini-3.8-live` takes no `thinkingLevel` at all; the setup frame is rewritten on the way out.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from types import MethodType
from typing import Any, Literal

from core_ai.voice import VoiceSession
from core_ai.voice.gemini.realtime import GeminiVoiceSession
from core_ai.voice.realtime_api import RealtimeApiSession

REASONING_EVENT_TYPES = frozenset(
    {
        "response.reasoning_summary_text.delta",
        "response.reasoning.delta",
        "response.thinking.delta",
    }
)


@dataclass(frozen=True, slots=True)
class ReasoningDelta:
    text: str
    type: Literal["reasoning_delta"] = "reasoning_delta"


def normalize_response_done(frame: str) -> str:
    try:
        event = json.loads(frame)
    except (ValueError, TypeError):
        return frame
    if not isinstance(event, dict) or event.get("type") != "response.done":
        return frame
    response = event.get("response")
    if isinstance(response, dict) and isinstance(response.get("status_details"), str):
        response["status_details"] = {"reason": response["status_details"]}
        return json.dumps(event)
    return frame


def extract_reasoning_delta(frame: str) -> tuple[str | None, str] | None:
    try:
        event = json.loads(frame)
    except (ValueError, TypeError):
        return None
    if not isinstance(event, dict) or event.get("type") not in REASONING_EVENT_TYPES:
        return None
    delta = event.get("delta")
    if not isinstance(delta, str) or not delta:
        return None
    response_id = event.get("response_id")
    return (response_id if isinstance(response_id, str) else None, delta)


def install_realtime_compat(session: RealtimeApiSession) -> None:
    original = session._handle

    def handle(_session: Any, frame: str) -> None:
        reasoning = extract_reasoning_delta(frame)
        if reasoning is not None:
            response_id, delta = reasoning
            session._responses.route(response_id, ReasoningDelta(delta))  # type: ignore[arg-type]
            return
        original(normalize_response_done(frame))

    session._handle = MethodType(handle, session)  # type: ignore[method-assign]


# Gemini Live documents this endpoint as not supporting thinkingLevel:
# https://aistudio.google.com/docs/models/gemini-3.8-live
OMIT_THINKING_LEVEL = frozenset({"gemini-3.8-live"})

_LEVELS = {
    "none": "MINIMAL",
    "minimal": "MINIMAL",
    "low": "LOW",
    "medium": "MEDIUM",
    "high": "HIGH",
    "xhigh": "HIGH",
}


def thinking_level(effort: str) -> str:
    """The Live ``ThinkingLevel`` for a catalog effort, or the uppercased word."""
    return _LEVELS.get(effort.strip().lower(), effort.strip().upper())


def _normalize_payload(payload: dict[str, Any], model_id: str) -> dict[str, Any]:
    """Return a copy with any unsupported or lowercase setup level corrected."""
    setup = payload.get("setup")
    if not isinstance(setup, dict):
        return payload
    generation = setup.get("generationConfig")
    if not isinstance(generation, dict):
        return payload
    thinking = generation.get("thinkingConfig")
    if not isinstance(thinking, dict) or "thinkingLevel" not in thinking:
        return payload
    thinking = thinking.copy()
    generation = generation.copy()
    if model_id.removeprefix("models/") in OMIT_THINKING_LEVEL:
        thinking.pop("thinkingLevel")
        if not thinking:
            generation.pop("thinkingConfig")
        else:
            generation["thinkingConfig"] = thinking
    else:
        level = thinking.get("thinkingLevel")
        if not isinstance(level, str):
            return payload
        thinking["thinkingLevel"] = thinking_level(level)
        generation["thinkingConfig"] = thinking
    return {**payload, "setup": {**setup, "generationConfig": generation}}


def normalize_setup(frame: str, model_id: str) -> str:
    """Uppercase ``thinkingLevel`` in a setup frame, or drop it when the model rejects it."""
    try:
        payload = json.loads(frame)
    except (ValueError, TypeError):
        return frame
    if not isinstance(payload, dict):
        return frame
    fixed = _normalize_payload(payload, model_id)
    return frame if fixed is payload else json.dumps(fixed)


def install_gemini_live(session: GeminiVoiceSession) -> None:
    """Rewrite setup frames so Live accepts the session instead of closing it."""
    original = session._send

    async def send(_session: Any, payload: dict[str, Any]) -> None:
        await original(_normalize_payload(payload, session.model_id))

    session._send = MethodType(send, session)  # type: ignore[method-assign]


def install_compat(session: VoiceSession) -> VoiceSession:
    """`session`, with its provider's fixes installed."""
    if isinstance(session, RealtimeApiSession):
        install_realtime_compat(session)
    elif isinstance(session, GeminiVoiceSession):
        install_gemini_live(session)
    return session

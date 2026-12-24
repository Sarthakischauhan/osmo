"""What Osmo records about its model calls: usage and cost, and Langfuse traces.

Model usage and cost: what each voice response and agent turn used, priced from core_ai's
catalog, stored per thread (storage.py `usage`), served at `GET /api/usage` and sent live as `usage`.

Agent turns carry the harness `usage` event (tokens plus `session_cost`, the turn's USD at catalog
rates, cache reads included). The model calls computer use makes on its own (the vision model reading a
screenshot, the model driver deciding a step) go through `model_call`, attributed to the run whose tools made
them. Voice responses report input and output tokens only, with no audio/text or cached split, so they are
priced only where the catalog has the voice model.

Every priced call is also logged on `symphony.usage` (model, tokens, cost, run), and AgentRuns logs each task's
total when it ends, so the cost of a run can be read off the server log.

Langfuse traces for a voice turn. Disabled unless both project keys are set.

One trace is one spoken turn. The conversation is the session, so later turns
group in Langfuse without one trace growing for the whole call. Audio stays
out: only transcripts, tool arguments and tool results are recorded.
"""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable
from contextlib import contextmanager
from typing import Any, Iterator

from core_ai.models.pricing import format_cost, model_price, turn_cost
from core_ai.types import StreamEvent
from core_ai.voice import ResponseDone
from fastapi import APIRouter, Query
from langfuse import Langfuse, propagate_attributes
from pydantic import BaseModel

from symphony_server.agent.link import RUN_ID, RUN_THREAD
from symphony_server.storage import Storage, UsageRecord

usage_log = logging.getLogger("symphony.usage")

DAY_S = 86_400
RANGE_DAYS_MAX = 90


class AgentUsagePayload(BaseModel):
    """The harness `usage` event's payload (core_harness/loop/stream.py)."""

    prompt_tokens: int = 0
    completion_tokens: int = 0
    reasoning_tokens: int = 0
    model_id: str = ""
    session_cost: float = 0.0
    estimated: bool = False
    cache_read_tokens: int | None = None


def agent_usage(thread_id: str, run_id: str, payload: AgentUsagePayload) -> UsageRecord:
    """An agent turn's usage. The harness prices an unknown model at $0, so cost is None without a catalog price."""
    return UsageRecord(
        threadId=thread_id,
        runId=run_id,
        source="agent",
        model=payload.model_id,
        inputTokens=payload.prompt_tokens,
        outputTokens=payload.completion_tokens,
        reasoningTokens=payload.reasoning_tokens,
        cachedTokens=payload.cache_read_tokens,
        costUsd=payload.session_cost if model_price(payload.model_id) is not None else None,
        estimated=payload.estimated,
        createdAt=time.time(),
    )


def voice_usage(thread_id: str, model: str, done: ResponseDone) -> UsageRecord | None:
    """A voice response's tokens, priced when the catalog has the model; None when the provider reported none."""
    if done.input_tokens is None and done.output_tokens is None:
        return None
    inputs, outputs = done.input_tokens or 0, done.output_tokens or 0
    return UsageRecord(
        threadId=thread_id,
        source="voice",
        model=model,
        inputTokens=inputs,
        outputTokens=outputs,
        costUsd=turn_cost(model, input_tokens=inputs, output_tokens=outputs) if model_price(model) is not None else None,
        createdAt=time.time(),
    )


def log_usage(usage: UsageRecord, what: str) -> None:
    """One model call's line in the server log: what made it, the model, its tokens and its price."""
    cost = format_cost(usage.costUsd) if usage.costUsd is not None else "unpriced"
    cached = f" cached={usage.cachedTokens}" if usage.cachedTokens else ""
    usage_log.info(
        "%s model=%s in=%d%s out=%d reasoning=%d cost=%s%s%s",
        what, usage.model, usage.inputTokens, cached, usage.outputTokens, usage.reasoningTokens, cost,
        f" run={usage.runId}" if usage.runId else "", " (estimated)" if usage.estimated else "",
    )


# Who stores a model call that computer use made on its own (AgentRuns.record_call); None in tests.
UsageHook = Callable[[UsageRecord], None]
_usage_hook: UsageHook | None = None


def set_usage_hook(hook: UsageHook | None) -> None:
    global _usage_hook
    _usage_hook = hook


class CallUsage:
    """The usage events of one model call made outside the harness, added up (a retry that resets the stream starts
    over), then priced, logged and stored for the run whose tool made it."""

    def __init__(self, model: str, what: str) -> None:
        self.model, self.what = model, what
        self.prompt = self.completion = self.reasoning = self.cached = 0
        self.seen = False

    def add(self, event: StreamEvent) -> None:
        if event.type == "usage":
            self.seen = True
            self.prompt += event.prompt_tokens or 0
            self.completion += event.completion_tokens or 0
            self.reasoning += event.reasoning_tokens or 0
            self.cached += event.cache_read_tokens or 0
        elif event.type == "retry" and event.retry_resets_stream:
            self.prompt = self.completion = self.reasoning = self.cached = 0

    def finish(self) -> UsageRecord | None:
        """Record the call; None when the provider reported no usage (nothing is guessed)."""
        if not self.seen:
            return None
        priced = model_price(self.model) is not None
        cost = turn_cost(self.model, input_tokens=self.prompt, output_tokens=self.completion, cache_read_tokens=self.cached) if priced else None
        usage = UsageRecord(
            threadId=RUN_THREAD.get() or "",
            runId=RUN_ID.get(),
            source="agent",
            model=self.model,
            inputTokens=self.prompt,
            cachedTokens=self.cached or None,
            outputTokens=self.completion,
            reasoningTokens=self.reasoning,
            costUsd=cost,
            createdAt=time.time(),
        )
        log_usage(usage, self.what)
        if _usage_hook is not None and usage.threadId:
            try:
                _usage_hook(usage)
            except Exception:  # storing a usage row must never fail the call it describes
                usage_log.exception("could not store a model call's usage")
        return usage


class UsageList(BaseModel):
    """Usage records since `since` (epoch seconds), for the usage dialog."""

    since: float
    usage: list[UsageRecord]


def create_usage_router(storage: Storage) -> APIRouter:
    """`GET /api/usage`: what voice answers and agent turns used."""
    router = APIRouter(prefix="/api/usage")

    @router.get("")
    async def list_usage(days: int = Query(default=30, ge=1, le=RANGE_DAYS_MAX), thread: str | None = None) -> UsageList:
        """Usage of the last `days` days, for one thread or all of them."""
        since = time.time() - days * DAY_S
        return UsageList(since=since, usage=storage.usage_since(since, thread))

    return router


def enabled() -> bool:
    return bool(os.getenv("LANGFUSE_PUBLIC_KEY") and os.getenv("LANGFUSE_SECRET_KEY"))


_client: Langfuse | None = None


def client() -> Langfuse | None:
    """The process client, created after env is loaded. Missing keys trace nothing."""
    global _client
    if not enabled():
        return None
    if _client is None:
        _client = Langfuse()
    return _client


def flush() -> None:
    if _client is not None:
        _client.flush()


def model_name(model: Any) -> str:
    """The provider model id, without Osmo's namespace prefix."""
    full = getattr(model, "full_id", None) or getattr(model, "id", "")
    return str(full).split(":", 1)[-1]


def messages(instructions: str, history: list[tuple[Any, str]], user: str) -> list[dict[str, str]]:
    """Role-labelled messages, so the session view can connect turns."""
    prior = [{"role": "system", "content": instructions}]
    prior.extend({"role": role, "content": text} for role, text in history if text)
    prior.append({"role": "user", "content": user})
    return prior


@contextmanager
def turn(
    *,
    session_id: str | None,
    user_text: str,
    instructions: str,
    history: list[tuple[Any, str]],
    model: str,
    voice: str,
) -> Iterator[Any]:
    """A `voice-turn` span. Yields None when Langfuse is not configured."""
    langfuse = client()
    if langfuse is None:
        yield None
        return
    with langfuse.start_as_current_observation(
        as_type="agent",
        name="voice-turn",
        input=user_text,
        metadata={"voice": voice},
    ) as span:
        with propagate_attributes(
            session_id=session_id,
            tags=["voice"],
            metadata={"model": model},
        ):
            with span.start_as_current_observation(
                as_type="generation",
                name="respond",
                model=model,
                input=messages(instructions, history, user_text),
            ) as generation:
                yield span, generation


@contextmanager
def tool_call(name: str, arguments: dict[str, Any]) -> Iterator[Any]:
    """A tool observation nested under the active turn. No-op without a turn."""
    langfuse = client()
    if langfuse is None:
        yield None
        return
    with langfuse.start_as_current_observation(
        as_type="tool",
        name=name,
        input=arguments,
    ) as observation:
        yield observation

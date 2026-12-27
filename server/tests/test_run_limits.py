"""Background agent runs are not capped: no turn, tool-call, runtime or token limit, and tool results are not cut."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast

from core_ai import ModelRegistry

from osmo_server.agent.collab import RunInboxes
from osmo_server.agent.inputs import InputDesk
from osmo_server.agent.secrets import SecretDesk
from osmo_server.app import osmo_core_config
from osmo_server.credentials.keychain import MemoryKeychain
from osmo_server.settings import Settings


def test_agent_runs_have_no_harness_limits() -> None:
    access = cast(Any, SimpleNamespace(registry=ModelRegistry()))
    config = osmo_core_config(Settings(), access, [], InputDesk(), SecretDesk(MemoryKeychain()), {}, cast(Any, None), RunInboxes())
    harness = config.to_harness_config()
    assert harness.max_turns is None
    assert harness.max_tool_calls is None
    assert harness.max_runtime_seconds is None
    assert harness.max_tokens is None
    assert harness.tool_result_max_chars is None

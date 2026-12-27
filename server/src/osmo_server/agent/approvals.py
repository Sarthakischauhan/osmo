"""Approval for risky agent steps: the run waits on the user, who answers in the web app.

`ApprovalAddon` (one per agent run, from core_server's addon_factories) holds a configured risky tool in `before_tool`:
it asks through the shared `InputDesk` (agent/inputs.py) and denies the tool unless the user approved.
An `ApprovalPolicy` (the agent browser's per-domain rules) can let a step through without asking, or make one ask.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from typing import Any, Literal, Protocol

from core_harness import Addon

from osmo_server.agent.inputs import Emit, InputAsk, InputDesk
from osmo_server.turn_events import activity_label

APPROVAL_TIMEOUT_S = 600.0


def shown_arguments(arguments: Mapping[str, Any]) -> str:
    return json.dumps(dict(arguments), ensure_ascii=False)


def arguments_digest(shown: str) -> str:
    return hashlib.sha256(shown.encode()).hexdigest()


class ApprovalPolicy(Protocol):
    def decide(self, tool_name: str, arguments: Mapping[str, Any]) -> Literal["allow", "ask"] | None:
        ...


class ApprovalAddon(Addon):

    name = "osmo_approvals"

    def __init__(
        self,
        desk: InputDesk,
        session_id: str,
        risky: frozenset[str],
        timeout_s: float = APPROVAL_TIMEOUT_S,
        policy: ApprovalPolicy | None = None,
    ) -> None:
        self.desk, self.session_id, self.risky, self.timeout_s, self.policy = desk, session_id, risky, timeout_s, policy

    async def before_tool(self, **payload: Any) -> str | None:
        tool_name = str(payload["tool_name"])
        arguments: Mapping[str, Any] = payload["arguments"]
        decision = self.policy.decide(tool_name, arguments) if self.policy is not None else None
        if decision == "allow" or (decision is None and tool_name not in self.risky):
            return None
        emit: Emit = payload["emit"]
        shown = shown_arguments(arguments)
        ask = InputAsk(kind="approval", prompt=activity_label(tool_name, arguments), tool=tool_name, arguments=shown, digest=arguments_digest(shown))
        reply = await self.desk.ask(emit, self.session_id, ask, self.timeout_s)
        return None if reply.outcome == "approved" else f"the user did not approve {tool_name}; do not retry it, report that it was skipped"

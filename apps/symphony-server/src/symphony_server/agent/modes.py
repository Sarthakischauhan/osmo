"""Run modes: one background agent, a preset per kind of task.

The voice model starts every background run with `run_agent`; its `mode` picks the preset the run gets:

- `default`: the full agent (research, browsing, widgets, notes, calendar, and the computer for the on-screen part
  of a mixed task).
- `computer`: a run that only operates the user's screen. It gets the computer tool alone and a short prompt, so a
  pure on-screen task ("open Notes and paste this") skips planning with tools it will never use.

Both are ordinary durable core_server runs: the same status, cancellation, approvals, Tasks card and recovery after
a restart. Only the harness preset differs. The mode is stored in the run's metadata (`MODE`), so a resumed run
comes back with its own preset; runs stored before modes existed have none and resume as `default`.

`ModeExecutor` is the run backend's executor: it builds each run's harness from its mode's config, and marks the
run's tools with the run id (`RUN_ID`), which the computer tool uses to keep the screen to one run at a time.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Literal, get_args

from core_harness import EventSink
from core_server import RunExecutor, RunSubmission, ServerConfig

from symphony_server.agent.link import MODE, RUN_ID

RunMode = Literal["default", "computer"]
RUN_MODES: tuple[RunMode, ...] = get_args(RunMode)


def run_mode(metadata: Mapping[str, object]) -> RunMode:
    """The mode a run's metadata names; `default` when it names none (or one this server does not know)."""
    mode = metadata.get(MODE)
    return mode if mode in RUN_MODES else "default"


class ModeExecutor(RunExecutor):
    """Runs each submission with its mode's config (agent/modes.py)."""

    def __init__(self, configs: Mapping[RunMode, ServerConfig]) -> None:
        super().__init__(configs["default"])
        self.executors = {mode: RunExecutor(config) for mode, config in configs.items()}

    async def execute(self, run_id: str, submission: RunSubmission, sink: EventSink) -> None:
        mode = run_mode(submission.context.metadata)
        executor = self.executors.get(mode, self.executors["default"])
        # Set before the harness starts, so every tool call of the run (tasks copy the context) sees it.
        RUN_ID.set(run_id)
        await executor.execute(run_id, submission, sink)

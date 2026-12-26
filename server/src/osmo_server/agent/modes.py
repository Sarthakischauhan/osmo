"""Run modes: one background agent, a preset per kind of task.

The voice model starts every background run with `run_agent`; its `mode` picks the preset the run gets:

- `default`: the full agent (research, browsing, widgets, notes, calendar). It does not operate the screen itself:
  the on-screen part of a mixed task goes to a computer subagent (`spawn_agent`), the same preset as a computer run,
  running inside the default run. So screen work is always done by one prompt and one tool, whichever way it came.
- `computer`: a run that only operates the user's screen. It gets the computer tool, screen_draw (to point at and
  explain what is there) and a short prompt, so a pure on-screen task ("open Notes and paste this", "where is the
  Wi-Fi setting?") skips planning with tools it will never use.
- `draw`: a picture beside an answer the voice model is already giving out loud. The run gets screen_draw alone and a
  short prompt. It does not take the screen, is refused while another run has it, and ends without a word: the voice
  model decides when a picture helps, so it must never hold up, talk over or repeat the answer.

All are ordinary core_server runs: the same status, cancellation, approvals and Tasks card. Only the harness preset
differs. The mode is in the run's metadata (`MODE`); a run without one is a `default` run.

`computer_subagent` is that subagent: core_harness's `SubagentAddon`, whose every child is the computer preset.
The child runs inside its parent's tool call, so it holds the screen as its parent run (`RUN_ID`), and it gets the
parent run's approval and run-link add-ons, which a child would otherwise not have.

`ModeExecutor` is the run backend's executor: it builds each run's harness from its mode's config, and marks the
run's tools with the run id (`RUN_ID`), which the computer tool uses to keep the screen to one run at a time.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any, Literal, get_args

from core_harness import Addon, ChildConfig, CoreHarness, EventSink, SubagentAddon, Tool
from core_server import RunExecutor, RunSubmission, ServerConfig

from osmo_server.agent.link import MODE, RUN_ID

RunMode = Literal["default", "computer", "draw"]
RUN_MODES: tuple[RunMode, ...] = get_args(RunMode)


def run_mode(metadata: Mapping[str, object]) -> RunMode:
    mode = metadata.get(MODE)
    return mode if mode in RUN_MODES else "default"


class ModeExecutor(RunExecutor):

    def __init__(self, configs: Mapping[RunMode, ServerConfig]) -> None:
        super().__init__(configs["default"])
        self.executors = {mode: RunExecutor(config) for mode, config in configs.items()}

    def build(self, run_id: str, submission: RunSubmission, sink: EventSink) -> CoreHarness:
        mode = run_mode(submission.context.metadata)
        return self.executors.get(mode, self.executors["default"]).build(run_id, submission, sink)

    async def run(self, harness: CoreHarness, run_id: str, submission: RunSubmission) -> None:
        RUN_ID.set(run_id)
        await super().run(harness, run_id, submission)


class ToolAddon(Addon):

    name = "osmo_tool"

    def __init__(self, *tools: Tool) -> None:
        self.tools = tools

    def attach(self, harness: Any) -> None:
        for tool in self.tools:
            harness.register_tool(tool)


def computer_subagent(tools: Sequence[Tool], system_prompt: str, addons: Callable[[], Sequence[Addon]]) -> SubagentAddon:

    def configure(**_: Any) -> ChildConfig:
        return ChildConfig(system_prompt=system_prompt, tool_names=(), addons=[ToolAddon(*tools), *addons()])

    return SubagentAddon(configure=configure)

"""What an agent run's tools need to know about the run they serve, set once per run by `RunLink`.

core_server builds one `RunLink` per run (an addon factory in app.py) from the run's context metadata. Tools read
the context variables while they execute: the browser tools and the computer tool find the thread's browser and
desktop by `RUN_THREAD`, and the computer tool reads screenshots with `RUN_MODEL` unless a vision model is set.
"""

from __future__ import annotations

from contextvars import ContextVar
from typing import Any

from core_harness import Addon

# Keys of a run's RunContext.metadata (AgentRuns.start writes them; they are stored with the run, so a resumed run has them).
THREAD_ID = "thread_id"
MODEL_ID = "model_id"
# The run's mode (agent/modes.py): which preset of prompt and tools it runs with. Runs stored before modes have none.
MODE = "mode"

# The thread whose agent run's tools are running, and the model the run runs on.
RUN_THREAD: ContextVar[str | None] = ContextVar("osmo_run_thread", default=None)
RUN_MODEL: ContextVar[str | None] = ContextVar("osmo_run_model", default=None)
# The run whose tools are running (set by `ModeExecutor`): the computer tool claims the screen for it.
RUN_ID: ContextVar[str | None] = ContextVar("osmo_run_id", default=None)


class RunLink(Addon):
    """Points a run's tools at its thread and model."""

    name = "osmo_run_link"

    def __init__(self, thread_id: str | None, model_id: str | None) -> None:
        self.thread_id, self.model_id = thread_id, model_id

    async def before_run(self, **payload: Any) -> None:
        del payload
        RUN_THREAD.set(self.thread_id)
        RUN_MODEL.set(self.model_id)

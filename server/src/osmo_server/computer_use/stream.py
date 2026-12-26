"""The screen as a stream: what the desktop app sends while computer support is on, kept for a few seconds.

Skydive's idea, in Osmo's layers. Instead of a screenshot per question and a poll per step, the desktop app captures
the primary display continuously and sends a frame whenever it changed (`desktop.frame`), with how much of it changed
(`motion`, 0..1 of the screen) and a keyframe now and then so a still screen is still seen. It also says when the user
moved the pointer (`desktop.user`): their input comes first.

The pilot uses the stream to
- wait for the screen to go still after a step (pixels, so it also sees canvases, spinners and pages that load without
  changing their Accessibility tree), instead of polling the controls;
- know whether the last step changed anything, and whether the screen is still moving, and tell its drivers;
- hand a vision driver the newest frame at once, and a short clip (before, during, now), without a screenshot round
  trip;
- stop when the user takes over.

Frames are kept in memory only, for `KEEP_S` at most, and never written anywhere.
"""

from __future__ import annotations

import time
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

KEEP_S = 6.0
KEEP_MAX = 48
STILL_MOTION = 0.002
QUIET_S = 0.3
EPSILON = 1e-6
POLL_S = 0.05
FRESH_S = 1.0
FRAME_MAX = 3_000_000


@dataclass(frozen=True)
class Frame:

    seq: int
    at: float
    image: str
    width: int
    height: int
    motion: float
    keyframe: bool = False

    @property
    def moving(self) -> bool:
        return self.motion >= STILL_MOTION


class ScreenStream:

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self.clock = clock
        self.frames: deque[Frame] = deque(maxlen=KEEP_MAX)
        self.last_motion_at: float | None = None
        self.user_at: float | None = None
        self.seq = 0

    @property
    def live(self) -> bool:
        newest = self.newest()
        return newest is not None and self.clock() - newest.at <= FRESH_S * 3

    def add(self, image: str, width: int, height: int, motion: float, keyframe: bool = False) -> Frame | None:
        if not image or len(image) > FRAME_MAX or width <= 0 or height <= 0:
            return None
        now = self.clock()
        self.seq += 1
        frame = Frame(self.seq, now, image, width, height, min(1.0, max(0.0, motion)), keyframe)
        self.frames.append(frame)
        if frame.moving:
            self.last_motion_at = now
        while self.frames and now - self.frames[0].at > KEEP_S:
            self.frames.popleft()
        return frame

    def user_input(self) -> None:
        self.user_at = self.clock()

    def clear(self) -> None:
        self.frames.clear()
        self.last_motion_at = None
        self.user_at = None

    def newest(self) -> Frame | None:
        return self.frames[-1] if self.frames else None

    def now(self) -> Frame | None:
        newest = self.newest()
        return newest if newest is not None and self.clock() - newest.at <= FRESH_S else None

    def at_or_before(self, moment: float) -> Frame | None:
        found = None
        for frame in self.frames:
            if frame.at > moment:
                break
            found = frame
        return found

    def moved_since(self, moment: float) -> bool:
        return self.last_motion_at is not None and self.last_motion_at > moment

    def moving(self) -> bool:
        return self.last_motion_at is not None and self.clock() - self.last_motion_at < QUIET_S

    def user_since(self, moment: float) -> bool:
        return self.user_at is not None and self.user_at > moment

    def clip(self, since: float, most: int = 3) -> list[Frame]:
        before = self.at_or_before(since)
        after = [frame for frame in self.frames if frame.at > since]
        newest = after[-1] if after else None
        middle = [frame for frame in after[:-1] if frame.moving]
        room = max(0, most - (before is not None) - (newest is not None))
        if room and middle:
            step = len(middle) / room
            middle = [middle[int(i * step)] for i in range(min(room, len(middle)))]
        else:
            middle = []
        picked = ([before] if before is not None else []) + middle + ([newest] if newest is not None else [])
        return picked[-most:] if most > 0 else []

    async def still(self, cap: float, since: float, sleep: Callable[[float], Awaitable[object]], quiet: float = QUIET_S) -> bool:
        deadline = self.clock() + cap
        while True:
            now = self.clock()
            if self.user_since(since):
                return False
            last = self.last_motion_at if self.last_motion_at is not None and self.last_motion_at > since else since
            if now - last >= quiet - EPSILON:
                return True
            if now >= deadline - EPSILON:
                return False
            await sleep(min(POLL_S, deadline - now, quiet - (now - last)))

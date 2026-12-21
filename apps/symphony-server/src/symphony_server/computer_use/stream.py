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

# How long frames are kept, and how many at most (whichever is less).
KEEP_S = 6.0
KEEP_MAX = 48
# Motion under this (0..1 of the screen) is noise: a blinking caret, a clock ticking.
STILL_MOTION = 0.002
# The screen is still once no moving frame came for this long.
QUIET_S = 0.3
# Waits shorter than this are done.
EPSILON = 1e-6
# How often `still` checks the stream.
POLL_S = 0.05
# A frame older than this is not "the screen now".
FRESH_S = 1.0
# The largest frame accepted (base64 JPEG).
FRAME_MAX = 3_000_000


@dataclass(frozen=True)
class Frame:
    """One frame of the screen: base64 JPEG, its size, when it was captured (the stream's clock), and how much of the
    screen changed since the frame before (0..1). A keyframe repeats an unchanged screen."""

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
    """The last few seconds of one desktop's screen, and the last time its user touched the pointer.

    Times are this process's `clock` (monotonic): a frame is stamped when it arrives, so the desktop app's own clock
    never has to agree with the server's."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self.clock = clock
        self.frames: deque[Frame] = deque(maxlen=KEEP_MAX)
        self.last_motion_at: float | None = None
        self.user_at: float | None = None
        self.seq = 0

    @property
    def live(self) -> bool:
        """Frames are arriving: the newest one is fresh enough to stand for the screen now."""
        newest = self.newest()
        return newest is not None and self.clock() - newest.at <= FRESH_S * 3

    def add(self, image: str, width: int, height: int, motion: float, keyframe: bool = False) -> Frame | None:
        """Keep a frame the desktop app sent; None when it is not a usable frame."""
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
        """The user moved the pointer or typed: the pilot gives the screen back."""
        self.user_at = self.clock()

    def clear(self) -> None:
        """Computer support stopped: nothing of the screen is kept."""
        self.frames.clear()
        self.last_motion_at = None
        self.user_at = None

    def newest(self) -> Frame | None:
        return self.frames[-1] if self.frames else None

    def now(self) -> Frame | None:
        """The newest frame if it is fresh, else None (ask for a screenshot instead)."""
        newest = self.newest()
        return newest if newest is not None and self.clock() - newest.at <= FRESH_S else None

    def at_or_before(self, moment: float) -> Frame | None:
        """The last frame captured at or before `moment`."""
        found = None
        for frame in self.frames:
            if frame.at > moment:
                break
            found = frame
        return found

    def moved_since(self, moment: float) -> bool:
        """Whether anything on screen changed after `moment`."""
        return self.last_motion_at is not None and self.last_motion_at > moment

    def moving(self) -> bool:
        """Whether the screen is changing right now (a moving frame came within QUIET_S)."""
        return self.last_motion_at is not None and self.clock() - self.last_motion_at < QUIET_S

    def user_since(self, moment: float) -> bool:
        """Whether the user touched the pointer after `moment`."""
        return self.user_at is not None and self.user_at > moment

    def clip(self, since: float, most: int = 3) -> list[Frame]:
        """Up to `most` frames that show what happened since `since`, oldest first: the frame just before it, then the
        moving frames after it (evenly picked), then the newest. A vision driver reads them as a short video."""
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
        """Wait until the screen has been still for `quiet` seconds after `since`, at most `cap` seconds from now.
        True when it went still; False when the cap ran out first or the user took over (check `user_since`)."""
        deadline = self.clock() + cap
        while True:
            now = self.clock()
            if self.user_since(since):
                return False
            last = self.last_motion_at if self.last_motion_at is not None and self.last_motion_at > since else since
            # (EPSILON: a clock that cannot add a smaller step would otherwise spin.)
            if now - last >= quiet - EPSILON:
                return True
            if now >= deadline - EPSILON:
                return False
            await sleep(min(POLL_S, deadline - now, quiet - (now - last)))

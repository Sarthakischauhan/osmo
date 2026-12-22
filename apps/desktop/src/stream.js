/**
 * The screen stream's main-process half (the capture itself runs in the hidden capture window, `/#capture`).
 *
 * While computer support is on, the capture window streams the primary display and sends a frame whenever it changed
 * (and a keyframe now and then), and main forwards each one to Symphony as `desktop.frame`: the server's pilot watches
 * it to know when a step has settled and what changed, as Skydive does, instead of asking for a screenshot each time.
 *
 * Main also watches the real mouse pointer. When it moves while no agent input is running (and not just after one,
 * when the agent's own click left it somewhere new), the user has taken the mouse: main sends `desktop.user`, and the
 * pilot stops and gives the screen back. The agent's input moves the pointer too, which is why `busy` and `settleMs`
 * exist: those moves are never the user's.
 */

/** setInterval that does not keep the process alive on its own. */
function repeat(callback, ms) {
  const handle = setInterval(callback, ms);
  handle.unref?.();
  return handle;
}

/** How the capture window streams, from the environment: OSMO_SCREEN_STREAM=0 turns it off. */
export function streamOptions(env = process.env) {
  const number = (value, fallback, low, high) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && value !== undefined && value !== '' ? Math.min(high, Math.max(low, parsed)) : fallback;
  };
  return {
    enabled: env.OSMO_SCREEN_STREAM !== '0',
    // How often the capture window samples the screen, and how often a still screen is sent anyway.
    fps: number(env.OSMO_SCREEN_STREAM_FPS, 8, 1, 30),
    keyframeMs: number(env.OSMO_SCREEN_STREAM_KEYFRAME_MS, 2000, 500, 10000),
    // The widest frame sent; the stream is for deciding, not for reading fine print (that is what observe is for).
    maxWidth: number(env.OSMO_SCREEN_STREAM_MAX_WIDTH, 1280, 320, 2560),
    quality: number(env.OSMO_SCREEN_STREAM_QUALITY, 0.6, 0.3, 0.95),
  };
}

/**
 * Watches the pointer and calls `onUser` when the user moves it.
 * @param {{ read: () => { x: number, y: number }, busy: () => boolean, onUser: () => void, now?: () => number,
 *   every?: (fn: () => void, ms: number) => unknown, cancel?: (handle: unknown) => void, intervalMs?: number,
 *   moveThreshold?: number, settleMs?: number, quietMs?: number }} options
 */
export function createPointerWatch({
  read, busy, onUser, now = Date.now, every = repeat, cancel = clearInterval,
  intervalMs = 100, moveThreshold = 4, settleMs = 400, quietMs = 500,
}) {
  let handle;
  let last;
  let agentUntil = 0;
  let toldAt = -Infinity;

  function tick() {
    const point = read();
    const time = now();
    // The agent is moving the pointer now, or just did: wherever it is, that is the agent's.
    if (busy() || time < agentUntil || last === undefined) { last = point; return; }
    const moved = Math.hypot(point.x - last.x, point.y - last.y);
    last = point;
    if (moved >= moveThreshold && time - toldAt >= quietMs) {
      toldAt = time;
      onUser();
    }
  }

  return {
    start() {
      if (handle !== undefined) return;
      last = undefined;
      handle = every(tick, intervalMs);
    },
    stop() {
      if (handle !== undefined) cancel(handle);
      handle = undefined;
      last = undefined;
    },
    /** An agent input just finished: the pointer may have moved for it; that move is not the user's. */
    agentMoved() { agentUntil = now() + settleMs; last = undefined; },
    get running() { return handle !== undefined; },
    tick,
  };
}

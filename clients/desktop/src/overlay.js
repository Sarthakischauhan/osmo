// What the agent does on the screen, shown on it: main tells the overlay window (clients/web/src/desktop/OverlayApp.tsx, drawn with
// @osmo/action-overlay) each action just before it runs, and waits a moment, so the user sees the agent's cursor arrive
// before the real click. No Electron here: the window is reached through the functions passed in, so the timing and
// the failure cases are testable. The overlay is decoration: nothing it does may block, delay for long or break input.

import { CHANNELS } from './session-contract.js';

export const CLICK_LEAD_MS = 420;
export const INPUT_LEAD_MS = 120;
export const HIDE_MS = 50;

const clamp = value => Math.min(Math.max(value, 0), 1);

export function pointerOn(point, bounds) {
  if (!point || !bounds || !(bounds.width > 0) || !(bounds.height > 0)) return undefined;
  const x = (point.x - bounds.x) / bounds.width;
  const y = (point.y - bounds.y) / bounds.height;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x: clamp(x), y: clamp(y) };
}

/**
 * The overlay is on (`on`, the user's switch: OSMO_ACTION_OVERLAY and the Osmo menu) and showing (`show`, while
 * computer support is on). Every call into the window is guarded: a closed, crashed or failing overlay window makes
 * this a no-op, and a wait is only ever one of the fixed leads above.
 * @param {object} deps
 * @param {boolean} deps.enabled whether the overlay starts on
 * @param {() => boolean} deps.ready the overlay window is there and its page has not crashed
 * @param {(channel: string, payload?: unknown) => void} deps.send to the overlay window's page
 * @param {(visible: boolean) => void} deps.setVisible show the window without focusing it, or hide it
 * @param {(opacity: number) => void} deps.setOpacity
 * @param {(ms: number) => Promise<void>} deps.sleep
 * @param {() => ({ x: number, y: number } | undefined)} deps.pointer where the real mouse pointer is, 0..1 of the display
 */
export function createActionOverlay({ enabled, ready, send, setVisible, setOpacity, sleep, pointer }) {
  let on = enabled;
  let shown = false;
  let dimmed = false;

  const quietly = run => { try { return run(); } catch { return undefined; } };
  const alive = () => quietly(ready) === true;
  const active = () => on && shown && alive();
  const wait = async ms => { try { await sleep(ms); } catch { /* the lead is only for show */ } };
  const play = action => {
    const at = quietly(pointer);
    quietly(() => send(CHANNELS.overlayAction, at ? { action, pointer: at } : { action }));
  };
  const clear = () => { if (alive()) quietly(() => send(CHANNELS.overlayClear)); };

  return {
    get on() { return on; },
    setOn(next) {
      on = next === true;
      if (on) { if (shown && alive()) quietly(() => setVisible(true)); return; }
      clear();
      if (alive()) quietly(() => setVisible(false));
    },
    show() {
      shown = true;
      if (on && alive()) quietly(() => setVisible(true));
    },
    hide() {
      shown = false;
      if (alive()) quietly(() => setVisible(false));
    },
    clear,
    annotate(annotation) {
      if (!on) return { shown: false, reason: 'overlay_off' };
      if (!shown) return { shown: false, reason: 'computer_support_off' };
      if (!alive()) return { shown: false, reason: 'overlay_unavailable' };
      try {
        send(CHANNELS.overlayAction, { action: { action: 'annotate', annotation } });
      } catch {
        return { shown: false, reason: 'overlay_unavailable' };
      }
      return { shown: true };
    },
    async before(action) {
      if (!active() || action.action === 'observe' || action.action === 'open' || action.action === 'open_url') return;
      if (action.action === 'screenshot') {
        dimmed = true;
        quietly(() => setOpacity(0));
        await wait(HIDE_MS);
        return;
      }
      play(action);
      await wait(action.action === 'click' ? CLICK_LEAD_MS : INPUT_LEAD_MS);
    },
    after(action) {
      if (dimmed) {
        dimmed = false;
        quietly(() => setOpacity(1));
      }
      if (action?.action === 'screenshot' && active()) play(action);
    },
  };
}

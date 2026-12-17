# @osmo/action-overlay

Draws what Osmo's background agent does on the user's screen — its cursor travelling, clicks, the text it types, key
presses, scrolls and screenshots — in 3D with three.js, on a transparent, click-through, full-screen canvas. In the
spirit of Clicks and Skydive: the user should never wonder what the agent just did.

## Use

```ts
import { createActionOverlay, fromDesktopAction } from "@osmo/action-overlay";

const overlay = createActionOverlay(canvas, { theme: "dark" });
overlay.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);

// Each computer-support action, just before the desktop app performs it:
const action = fromDesktopAction({ action: "click", x: 0.62, y: 0.4, label: "the Send button" }, pointer);
if (action) overlay.play(action);

overlay.clear();   // the agent stopped: fade everything out
overlay.dispose(); // stop drawing and free the GPU resources
```

| | |
|---|---|
| `createActionOverlay(canvas, options?)` | Never throws. Without WebGL 2 it returns an overlay with `supported: false` whose methods do nothing. |
| `play(action)` | Starts drawing an `OverlayAction` (`click`, `type`, `key`, `scroll`, `look`). A new action takes over from wherever the last one is. |
| `clear()` | Fades everything out over 300 ms. |
| `resize(width, height, pixelRatio?)` | CSS px; the pixel ratio is capped at 2. |
| `renderAt(time)` | Draws the frame at `time` on the overlay's clock. With `autoRender: false` it is the only way anything draws. |
| `fromDesktopAction(action, pointer?)` | Maps the desktop app's `{action: 'click' \| 'type' \| 'key' \| 'scroll' \| 'screenshot', ...}` to an `OverlayAction`, clamping coordinates to 0..1, or returns `null` for anything malformed. |

Options: `theme` (`"dark"` default, or `"light"`), `reducedMotion`, `autoRender` (default `true`) and `now` (the clock,
default `performance.now`).

## The lead-time contract

The desktop app shows an action, waits, then really performs it. Both waits live in `src/timeline.ts`, and the
desktop app hard-codes the same numbers (its tests read this file to check):

- `CLICK_LEAD_MS = 420` — the cursor's travel to a click is capped at 380 ms, and the press, ripple and real click all
  land at its arrival, so the drawing is never behind the click.
- `INPUT_LEAD_MS = 120` — for type, key and scroll the card, keycaps or chevrons appear at once and start moving
  120 ms later, when the real input begins.

## How it is built

- **Pure logic, no three.js** — `timeline.ts` (durations, easing, travel curve, every effect's state at time t),
  `track.ts` (the cursor: position, visibility, press and a lean spring), `text.ts`, `keys.ts`, `layout.ts`,
  `cursorShape.ts`, `desktop.ts`. All unit-tested in node.
- **Scene** — `overlay.ts` owns the renderer and dispatches actions; `scene/` has one module per effect (`cursor`,
  `ripple`, `pill`, `typing`, `keycaps`, `scroll`, `edges`); `textures.ts` draws the flat parts with a 2D canvas.
- **Deterministic frames** — every animation is a function of time since its action started, never of frame deltas,
  so `renderAt(t)` gives the same picture for the same `play()` calls however frames were drawn before. That is what
  makes screenshots and tests reliable.
- **Cheap when idle** — the animation loop runs only while something is visible and stops once everything has faded;
  `play()` and `clear()` restart it.

## Design notes

- The camera sits so one world unit is one CSS pixel on the screen plane, and things raised off it are corrected for
  perspective, so the cursor's tip lands on the exact target pixel.
- Cursor: an extruded, bevelled arrow (about 31 px tall) with a clear-coated white body, an indigo rim, a soft glow
  and a contact shadow; it travels on a gentle upward curve, leans into the move through a damped spring, and sinks
  into the screen on a click. The first move starts at the reported pointer, else just in from the nearest edge.
  After 2.5 s with nothing new it fades out.
- Clicks ripple in Osmo indigo; right clicks in amber so they never read as left clicks.
- Pills, the typing card and the scroll capsule use Osmo's panel style: 8 px radius, a 1 px border in the theme's
  border color, a 92% opaque theme background and 13 px system type, drawn at the device pixel ratio. They flip to
  the other side of the pointer near screen edges.
- Typing reveals about 30 ms a character (at most 1.2 s in all) with an indigo caret, shows the last 48 characters
  behind "…", and draws newlines as ↵ and tabs as ⇥. Keys are real keycaps with Mac legends (⌘ ⇧ ⌥ ⌃ ↵ ⇥ ⌫ …),
  pressed in order and released together.
- A screenshot shows a thin indigo glow on the screen edges with one highlight sweeping round, about half a second.
- `reducedMotion` replaces the curve with a short straight move, the ripple with a single ring, and shortens the rest.

## Develop

```sh
bunx tsc -p tsconfig.json
bunx vitest run
```

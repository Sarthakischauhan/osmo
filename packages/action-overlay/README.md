# @osmo/action-overlay

Draws what Osmo's background agent does on the user's screen — its cursor travelling, clicks, the text it types, key
presses, scrolls and screenshots — in 3D with three.js, on a transparent, click-through, full-screen canvas. In the
spirit of Clicks and Skydive: the user should never wonder what the agent just did.

It also lets the agent explain without touching anything, like Clicky's buddy cursor: it flies to a thing and says what
it is, rings a region, frames a window, draws an arrow or a sketch, or lays a diagram or a chart over the page. And it draws
anything the model can write as SVG code: a rocket on the Send button, a cat on a window, how Wi-Fi gets into a house.

## Use

```ts
import { createActionOverlay, fromDesktopAction } from "@osmo/action-overlay";

const overlay = createActionOverlay(canvas, { theme: "dark" });
overlay.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);

// Each computer-support action, just before the desktop app performs it:
const action = fromDesktopAction({ action: "click", x: 0.62, y: 0.4, label: "the Send button" }, pointer);
if (action) overlay.play(action);

// Explaining, not acting: the agent's annotate tool.
overlay.play(fromDesktopAction({ action: "annotate", annotation: { kind: "point", x: 0.62, y: 0.4, label: "Send is here" } })!);

overlay.clear();   // the agent stopped: fade everything out
overlay.dispose(); // stop drawing and free the GPU resources
```

| | |
|---|---|
| `createActionOverlay(canvas, options?)` | Never throws. Without WebGL 2 it returns an overlay with `supported: false` whose methods do nothing. |
| `play(action)` | Starts drawing an `OverlayAction`: an action (`click`, `type`, `key`, `scroll`, `look`) or an annotation (`point`, `highlight`, `arrow`, `sketch`, `svg`, `diagram`, `chart`). A new action takes over from wherever the last one is. |
| `clear()` | Fades everything out over 300 ms. |
| `resize(width, height, pixelRatio?)` | CSS px; the pixel ratio is capped at 2. |
| `renderAt(time)` | Draws the frame at `time` on the overlay's clock. With `autoRender: false` it is the only way anything draws. |
| `fromDesktopAction(action, pointer?)` | Maps the desktop app's `{action: 'click' \| 'type' \| 'key' \| 'scroll' \| 'screenshot' \| 'annotate', ...}` to an `OverlayAction`, clamping coordinates to 0..1, or returns `null` for anything malformed. |
| `parseAnnotation(value)` | Validates an annotation the agent asked for: coordinates clamped, text trimmed and capped, long chart series thinned, `holdMs` clamped to 1..30 s; `null` for anything malformed or over the limits. Never throws. |

Options: `theme` (`"dark"` default, or `"light"`), `reducedMotion`, `autoRender` (default `true`), `now` (the clock,
default `performance.now`) and `cursorStyle` (`"arrow"` default, or `"buddy"`).

## Annotations

All coordinates are 0..1 of the screen, like clicks. Each one draws itself on, stays `holdMs` once fully drawn (a
default per kind: 2.6 s for a point, 4 s for a highlight or arrow, 5 s for a sketch, 8 s for an SVG drawing, 9 s for a
diagram or chart), then fades over 420 ms. `clear()` fades them all.

| Kind | What it draws | Timing |
|---|---|---|
| `point` `{x, y, label?}` | The cursor flies there without clicking and a speech bubble beside it says `label`. | Flight 450–900 ms by distance; bubble 40 ms after landing; the cursor stays as long as the bubble. |
| `highlight` `{rect, shape?, label?, accent?}` | `box` (hand-drawn rounded rect, the default), `circle` (a ring that goes round a little more than once), `underline` (a slight smile under it), or `window`: an exact frame round a window or widget with a soft glow and a title chip on its top edge carrying `label`, for "this browser window" or "this widget". A faint fill comes in after the trace; the label (not for windows) floats in below. | Trace 0.3–0.95 s (a window frame 0.38–0.76 s). |
| `arrow` `{from, to, label?, accent?}` | A curve that always bows upward, like the cursor's moves, then the two strokes of its head; the label sits behind the tail. | Shaft 0.26–0.76 s, then the head in 190 ms. |
| `sketch` `{strokes, label?, accent?}` | Freehand strokes, traced in order. | Each in time with its length; all in at most 1.6 s. |
| `svg` `{code, at?, anchor?, height?, rect?, label?}` | One `<svg>` element the model wrote: any object, character or scene, in its own colors, moving if it has animations (see below). | Drawn on in at most 2.2 s, then its animations start. |
| `diagram` `{nodes, edges, direction?, title?, rect?}` | A layered flow diagram on a translucent board, drawn node by node with edges traced after their nodes. | See `scene/diagram.ts`. |
| `chart` `{chart: bar \| line \| pie, series, title?, unit?, rect?}` | 3D bars rising, lines tracing on, or a donut sweeping round, with axis labels. | See `scene/chart.ts`. |

Accents: `indigo` (Osmo's, the default), `amber`, `green`, `red`, `white` (chalk on dark, ink on light).

Rings, arrows, sketches and SVG drawings stack, up to 8: a ninth fades out the oldest. A diagram or a chart takes the
board, so a new one replaces the last. A point's bubble is replaced by the next point, and goes when the cursor moves
away for a click or for input somewhere else.

## Drawings written as SVG code

The model writes the drawing; the overlay reads the code itself (`src/svg/`) and paints it. The markup never reaches the
page's HTML or image parser, so nothing in it can run, load or be clicked, whatever a page on screen talked the model into.

- **Drawn:** `g`, `use`, `symbol`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `text` with `tspan`, `linearGradient`,
  `radialGradient`, `clipPath`, and `filter` with `feGaussianBlur`, `feMerge` and `feDropShadow`. Style comes from attributes or an inline
  `style`; `currentColor` is Osmo's indigo.
- **Moving:** `animate`, `animateTransform`, `animateMotion` (`path` or `mpath`) and `set`, with `values`, `keyTimes`, `keySplines`, `begin`,
  `repeatCount` and `fill="freeze"`. Their clock starts once the drawing is complete.
- **Left out:** everything else (`script`, `style`, `image`, `foreignObject`, `mask`, `pattern`, `marker`, event handlers, links that leave the
  drawing). The overlay skips it; the server (`apps/server/src/osmo_server/agent/svg_code.py`) refuses it first and tells the model what to use.
- **Limits** (`SVG_LIMITS` in `svg/document.ts`, the same on the server): 32,000 characters, 600 elements counting each `use`, 32 levels,
  60,000 outline points, 80 animations, 12 filtered elements. Code that is malformed or over a limit draws nothing.
- **Where:** `at` is a point on the screen and `anchor` the place in the drawing (viewBox units) that lands exactly on it, at `height` of the
  screen's height; or the whole drawing is fitted into `rect` (`preserveAspectRatio="none"` stretches it).

## The lead-time contract

The desktop app shows an action, waits, then really performs it. Both waits live in `src/timeline.ts`, and the
desktop app hard-codes the same numbers (its tests read this file to check):

- `CLICK_LEAD_MS = 420` — the cursor's travel to a click is capped at 380 ms, and the press, ripple and real click all
  land at its arrival, so the drawing is never behind the click.
- `INPUT_LEAD_MS = 120` — for type, key and scroll the card, keycaps or chevrons appear at once and start moving
  120 ms later, when the real input begins.

## How it is built

- **Pure logic, no three.js** — `timeline.ts` (durations, easing, travel and flight curves, every effect's state at
  time t), `track.ts` (the cursor: position, visibility, press, a lean spring, a flight's turn and swoop), `annotate.ts`
  (annotation shapes, trace schedules, label and drawing placement), `svgPath.ts` (SVG path data to polylines), `svg/` (markup, styles,
  shapes and animations of a drawing, and the painter that puts them on a 2D canvas), `vector.ts`,
  `text.ts`, `keys.ts`, `layout.ts`, `cursorShape.ts`, `desktop.ts`, plus the diagram layout and chart geometry. All
  unit-tested in node.
- **Scene** — `overlay.ts` owns the renderer and dispatches actions; `scene/` has one module per effect (`cursor`,
  `ripple`, `pill`, `typing`, `keycaps`, `scroll`, `edges`, `bubble`, `highlight`, `arrow`, `sketch`, `svg`, `diagram`,
  `chart`); `trace.ts` is what the traced annotations share and `stroke.ts` their fat, drawn-on line; `textures.ts`
  draws the flat parts with a 2D canvas.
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
- A point flies like Clicky's buddy: a long arc (450–900 ms, its middle lifted well up the screen and kept on it),
  turning about the tip to face the direction of travel, growing to about 1.26x at mid-flight and rising off the
  screen so its shadow spreads (the swoop), then easing back to its resting angle and size so the tip lands upright on
  the target. Its speech bubble wraps to 3 lines about 280 px wide, sits right of the cursor (left near the right edge)
  with its tail pointing back at it, and pops out of the tail.
- `cursorStyle: "buddy"` swaps the arrow for a glossy, rounded indigo triangle with a pale rim, the same clearcoat
  material; its rounded tip is moved onto the exact target pixel, like the arrow's.
- Annotation strokes are three's fat lines, revealed a segment at a time like stroke-dashoffset, eased like a hand
  (slow off and on), each over a wide, faint copy of itself so it reads on any wallpaper. Hand-drawn shapes waver a
  little, the same way every time (seeded by the region), and a box runs a short way past its start.
- `reducedMotion` replaces the curve with a short straight move, the ripple with a single ring, and shortens the rest;
  a point's flight is a 200 ms straight move with no turn or swoop, arrows are straight, and annotations fade in whole
  instead of being traced. A drawing's loops stand still.
- An SVG drawing is painted on a canvas the size it shows at (3 megapixels at most) and laid on the screen plane over a soft shadow of
  itself, so it reads on any wallpaper. Each shape is outlined first, in its own stroke or a thin line of its fill, and the
  ink comes in behind the pen. The canvas is repainted only while something in it changes.

## Develop

```sh
bunx tsc -p tsconfig.json
bunx vitest run
./node_modules/.bin/vite build --config vite.demo.config.ts && ./node_modules/.bin/vite preview --config vite.demo.config.ts
```

The demo (`demo/`) is a fake desktop with the overlay on top: `?scene=` one of `click`, `right-click`, `type`, `key`,
`scroll`, `look`, `sequence`, `point`, `buddy`, `highlight`, `window`, `arrow`, `sketch`, `diagram`,
`chart-bar`, `chart-line`, `chart-pie`, `teach` (point, ring, arrow, then a diagram, as Clicky would explain
something), or a drawing of `demo/drawings.ts`: `rocket`, `cat`, `plane`, `wifi`, `ramen`, `weather`, `octopus`, `celebration`, `magnifier`, with `?at=ms` to freeze a frame, `?theme=light`, `?reduced=1` and `?cursor=buddy`. CI screenshots every
scene's named frames with `apps/web/e2e/action-overlay-shots.ts`.

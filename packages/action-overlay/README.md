# @osmo/action-overlay

three.js renderer for drawing agent actions (cursor travel, clicks, typing, keys, scrolls, screenshots) and read-only annotations on a transparent, click-through full-screen canvas.

## API

```ts
import { createActionOverlay, fromDesktopAction } from "@osmo/action-overlay";

const overlay = createActionOverlay(canvas, { theme: "dark" });
overlay.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);

const action = fromDesktopAction({ action: "click", x: 0.62, y: 0.4, label: "Send" }, pointer);
if (action) overlay.play(action);

overlay.play(fromDesktopAction({ action: "annotate", annotation: { kind: "point", x: 0.62, y: 0.4, label: "Send" } })!);

overlay.clear();
overlay.dispose();
```

| Export | Behavior |
| --- | --- |
| `createActionOverlay(canvas, options?)` | Never throws; without WebGL 2 returns a no-op overlay with `supported: false`. Options: `theme` (`"dark"` | `"light"`), `reducedMotion`, `autoRender` (default `true`), `now`, `cursorStyle` (`"arrow"` | `"buddy"`). |
| `play(action)` | Plays an `OverlayAction` (`click`, `type`, `key`, `scroll`, `look`) or annotation (`point`, `highlight`, `arrow`, `sketch`, `svg`, `diagram`, `chart`). |
| `clear()` | Fades all active elements out over 300 ms. |
| `resize(width, height, pixelRatio?)` | CSS px; pixel ratio capped at 2. |
| `renderAt(time)` | Renders frame at `time` on the overlay clock (used when `autoRender: false`). |
| `fromDesktopAction(action, pointer?)` | Maps desktop action payloads to `OverlayAction` (clamping coords to `0..1`) or `null`. |
| `parseAnnotation(value)` | Validates and clamps annotation payloads (`holdMs` `1..30 s`, text capped, long series thinned); returns `null` on invalid/over-limit input. Never throws. |

## Annotations & SVG security

All coordinates are normalized `0..1`. Annotations draw on, hold for `holdMs` (defaults: `point` 2.6 s, `highlight`/`arrow` 4 s, `sketch` 5 s, `svg` 8 s, `diagram`/`chart` 9 s), then fade over 420 ms. Accents: `indigo` (default), `amber`, `green`, `red`, `white`. Up to 8 rings/arrows/sketches/SVGs stack; diagrams and charts replace the previous board.

Untrusted model-written `svg` annotations are parsed and painted solely by `src/svg/` onto a 2D canvas texture — never via `innerHTML`, `DOMParser`, `<img>`, or URLs:

- **Allowed elements:** `g`, `use`, `symbol`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `text`/`tspan`, `linearGradient`, `radialGradient`, `clipPath`, `filter` (`feGaussianBlur`, `feMerge`, `feDropShadow`), and animations (`animate`, `animateTransform`, `animateMotion`, `set`).
- **Rejected:** `script`, `style`, `image`, `foreignObject`, `mask`, `pattern`, `marker`, event handlers, external links (also rejected server-side in `server/src/osmo_server/agent/svg_code.py`).
- **Limits (`SVG_LIMITS` in `src/svg/document.ts`):** 32,000 chars, 600 elements (counting `use`), depth 32, 60,000 outline points, 80 animations, 12 filtered elements.

## Lead-time contract

`src/timeline.ts` defines the waits mirrored by `clients/desktop` (verified by desktop tests):

- `CLICK_LEAD_MS = 420` — cursor travel capped at 380 ms so click ripple lands with real input.
- `INPUT_LEAD_MS = 120` — typing, key, and scroll visuals appear before real input starts.

## Structure & demo

- **Pure logic (`src/*.ts`, `src/svg/`):** No three.js dependency; unit-tested in Node.
- **Scene (`src/overlay.ts`, `src/scene/`):** WebGL renderer and per-effect scene modules.
- **Demo:** `./node_modules/.bin/vite --config vite.demo.config.ts` (screenshotted in CI by `clients/web/e2e/action-overlay-shots.ts`).

## Feature map

| Path | Responsibility |
| --- | --- |
| `src/` | Public API (`createActionOverlay`, `fromDesktopAction`), pure geometry, and action `timeline.ts` |
| `src/scene/` | three.js cursor, click, scroll, typing, and annotation scene objects |
| `src/svg/` | Untrusted model SVG parser/sanitizer (never touches `innerHTML` or `DOMParser`) |
| `demo/` | Standalone Vite demo screenshotted in CI by `clients/web/e2e/action-overlay-shots.ts` |

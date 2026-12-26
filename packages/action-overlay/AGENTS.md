# @osmo/action-overlay

## What & why

Draws the agent's cursor, clicks, typing, keys, scrolls and annotations (points, rings, arrows, sketches, SVG drawings the model writes, diagrams, charts) with three.js on a transparent, click-through canvas. Pure geometry lives in `src/*.ts`; scene objects in `src/scene/`. The desktop app shows an action, waits, then performs it (`src/timeline.ts`).

## How

- Fast check: `bun run --filter @osmo/action-overlay test` and `bun run --filter @osmo/action-overlay typecheck`
- Demo: `./node_modules/.bin/vite --config vite.demo.config.ts` in this directory; CI screenshots every scene from it.

## Invariants

- Depends on no other Osmo package; the desktop app and `clients/web/src/desktop/OverlayApp.tsx` feed it actions.
- SVG code from the model is untrusted: only `src/svg/` reads it, and it never reaches `innerHTML`, `DOMParser`, an `<img>` or a URL.
- Labels are drawn, never interpreted: control characters are stripped before anything reaches the scene.
- Reduced motion is honoured everywhere an animation is added (`reducedMotion`).

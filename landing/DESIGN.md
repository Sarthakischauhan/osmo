# Osmo landing page: design brief

## Shared Uniform Theme (matched with Symphony)
- **Light:** `--bg: #f8f8f7`, `--surface: #f1f0ec`, `--card: #ffffff`, `--fg: #171717`, `--muted: #5c5b57`, `--line: rgba(23, 23, 23, 0.10)`, `--btn: #171717`, `--btn-fg: #f8f8f7`.
- **Dark:** `--bg: #08090a`, `--surface: #111214`, `--card: #151619`, `--fg: #f7f8f8`, `--muted: #8a8f98`, `--line: rgba(255, 255, 255, 0.09)`, `--btn: #f7f8f8`, `--btn-fg: #08090a`.
- **Navigation:** Sticky translucent 56px top bar only (zero sidebar nav).
- **Fonts (unchanged from origin/main):** `Schibsted` (display/brand), `Geist` (body), `Geist Mono` (code/labels).

## Flow & Guardrails
- **Process timeline (`#flow`):** Linear-style horizontal hairline rail on desktop (vertical on mobile) with crisp SVG milestone nodes (`Speak` -> `Dispatch` -> `Approve or take over` -> `Save locally`), zero `01`/`02` numbering.
- **Backdrops + parallax carousel (`#workspace`):** `stage-day.webp` / `stage-night.webp` behind hero, horizontal scroll-snap carousel (`0.25x` `translate3d` parallax), and desktop preview stages.
- **Left-aligned layout, Light/Dark syntax-highlighted code snippets, SVG/logo-first concise copy, Vercel Web Interface Guidelines.**

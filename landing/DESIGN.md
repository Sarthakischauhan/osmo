# Osmo landing page: design brief

## Rules
- **Fonts (unchanged from origin/main):** `Schibsted` (display/brand), `Geist` (body), `Geist Mono` (code/labels).
- **Backdrops + floating frames:** `stage-day.webp` / `stage-night.webp` sit behind the hero embed, the workspace parallax carousel, and every desktop preview stage; product frames float with depth shadow over varied `background-position` crops.
- **Parallax carousel (`#workspace`):** Horizontal scroll-snap carousel across the 5 real Playwright captures (`thread`, `research`, `tasks`, `notes`, `calendar`) with a `0.25x` GPU-composited `translate3d` backdrop shift, prev/next buttons, pill tabs, keyboard arrows, and `prefers-reduced-motion` fallback.
- **Left-aligned layout:** Hero, section headings, capability grids, and quickstart are flush left.
- **Syntax-highlighted snippets:** Semantic shell token colors in both Day and Night modes.
- **SVG/logo-first, conservative copy:** Bundled monochrome provider SVGs + minimal inline SVGs; <=8-word headlines and <=15-word 1-line descriptions.

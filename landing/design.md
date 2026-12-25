# Osmo Landing Page — Design System

This document defines the shared visual system used by the Osmo landing page (`landing/`) and aligned 1:1 with the Symphony landing page.

## 1. Shared Uniform Tokens

Theme follows OS `prefers-color-scheme` by default and can be toggled in the topbar (`localStorage` key `osmo.appearance.v1`, synced to the embedded live workspace iframe).

| Token | Light (`:root`) | Dark (`[data-theme="dark"]`) |
| --- | --- | --- |
| `--bg` | `#f7f7f4` | `#09090b` |
| `--bg-elevated` | `#ffffff` | `#111114` |
| `--bg-subtle` | `#efeee9` | `#18181c` |
| `--fg` | `#141413` | `#f4f4f2` |
| `--fg-secondary` | `#575652` | `#9c9b96` |
| `--fg-tertiary` | `#6b6a65` | `#85847f` |
| `--border` | `rgba(20, 20, 19, 0.09)` | `rgba(244, 244, 242, 0.09)` |
| `--border-strong` | `rgba(20, 20, 19, 0.16)` | `rgba(244, 244, 242, 0.16)` |
| `--control-border` | `rgba(20, 20, 19, 0.46)` | `rgba(244, 244, 242, 0.36)` |
| `--accent` | `#141413` | `#f4f4f2` |
| `--accent-fg` | `#f7f7f4` | `#09090b` |
| `--accent-hover` | `#2c2c2a` | `#e2e2de` |

### Syntax Tokens

| Token | Light | Dark |
| --- | --- | --- |
| `--syn-kw` | `#9b2c2c` | `#f08a8a` |
| `--syn-str` | `#1f5c3a` | `#7fd1a0` |
| `--syn-fn` | `#2b4c7e` | `#8ab4f8` |
| `--syn-num` | `#8a4b08` | `#e8b068` |
| `--syn-com` | `#6b6a65` | `#85847f` |
| `--syn-op` | `#575652` | `#9c9b96` |

### Radii & Elevation

- `--radius-sm: 4px` (icon buttons, code tabs, URL bar, compact CTA)
- `--radius-md: 8px` (buttons, code frame)
- `--radius-lg: 12px` (scenic stages, floating product window)
- **Shadows**: none on flat sections or grids. Subtle elevation shadow applies only to floating product screenshots inside scenic stages (`0 20px 50px rgba(20, 20, 19, 0.14)` light, `0 24px 64px rgba(0, 0, 0, 0.28)` dark).

## 2. Typography

Preserves `origin/main` self-hosted variable fonts from `landing/public/fonts/`:

- Display / headings / brand: `"Schibsted", ui-sans-serif, sans-serif`
- Body / UI: `"Geist", ui-sans-serif, sans-serif`
- Code / routes / paths: `"Geist Mono", ui-monospace, monospace`
- Weights: `400`, `500`, `600` only.
- Tracking: `-0.035em` on H1, `-0.025em` on H2, `-0.015em` on H3.

## 3. Layout Grammar

- **Identity**: native desktop voice workspace (Conductor/Raycast-inspired): centered editorial hero on the scenic stage, large native window, stacked app vignettes. Distinct from Symphony's left-aligned terminal-harness layout.
- **Top navigation**: 56px sticky translucent bar (`backdrop-filter: blur(12px)`, 1px bottom hairline). Brand left; GitHub icon, theme toggle, and **Get started** right. No section-jump links, no sidebar navigation.
- **One alignment rail**: a single `.wrap` container, `min(1120px, 100% - 48px)` (`calc(100% - 32px)` on mobile), holds nav, every scenic stage, the provider strip, the Get started code frame, and the footer. There is no separate stage width.
- **Product windows**: hero window width is `100% - 2 * inset` of its stage with equal insets; the 1280px live iframe is scaled with `tan(atan2(100cqw, 1280px))` from the screen's container width, so it never overflows or clips.
- **Scenic stages**: `stage-day.webp` (light) and `stage-night.webp` (dark) behind the hero and the stacked Thread / Research / Tasks / Notes vignettes, with subtle `0.25x` vertical scroll parallax (disabled under `prefers-reduced-motion`).
- **Page structure**: centered hero + live workspace stage, stacked vignettes, provider logo strip, **Get started** setup block (`#get-started`). No process/timeline section, no step numbers, no kickers, never "Run locally".
- **Editorial grids**: 1px hairline-divided rows for the capability row and provider logo strip.

## 4. Anti-Slop Rules

- No decorative gradients, neon glows, or floating dark banners over scenic stages.
- No repetitive rounded card boxes around features.
- No internal implementation jargon on the landing page.
- No `01`/`02` step numbering.
- Prefer monochrome SVGs and real provider logos.
- Keep copy factual, concise, and conservative.

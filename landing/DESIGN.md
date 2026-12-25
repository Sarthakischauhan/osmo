# Osmo landing page: design brief

## Claim
"Talk it through with Osmo while a background agent does the research. The transcript, notes and calendar stay on your machine."
Only Osmo can say this: live duplex voice with local Silero VAD + durable Symphony background runs + always-on-top desktop orb + accessibility-first computer and browser use (Jev) + 3D action overlay + local Markdown vault + calendar, open source, self-hosted.
Cover-the-logo test: a generic "AI assistant" page can't claim self-hosted voice, local VAD, accessibility-first computer use, and a local Markdown vault together.

## Audience and action
Developers and tinkerers comfortable running a project from source (Bun + uv).
Primary action: **Run locally**, scrolling to the copyable quickstart commands (backed by `docs/getting-started.md`). Secondary link: GitHub.

## Page structure
1. **Hero + live embed (`HeroDemo`)**: The real Osmo web client (`apps/web` static build + `demo-shim.js`) with a Day/Night switch synced via `localStorage` (`osmo.appearance.v1`).
2. **Workspace captures (`#features`)**: Five real Playwright Day/Night captures (thread, research, tasks, notes, calendar) covering local Silero VAD barge-in, durable Symphony runs, approvals/takeover, Markdown `[[chat]]`/`[[event]]`/`[[automation]]` references, and calendar automations.
3. **Desktop & Screen Intelligence (`#desktop`)**: Floating orb & moods, Jev accessibility-first computer/browser use with changed-frame screen streaming and mouse-grab yield, and `@osmo/action-overlay` + `@osmo/widgets`.
4. **Architecture & Trust (`#architecture`)**: Monorepo package map, local storage and security boundaries (SQLite, OS keychain Fernet store, model-blind login fill, per-launch desktop token), and monochrome provider strip.
5. **Run It Locally (`#quickstart`)**: Copyable web and desktop source commands plus documentation links.

## References
- cursor.com: live product embed in the hero, scaled desktop app inside a quiet window frame.
- linear.app: dense, monochrome, the product carries the color.
- The Osmo app itself: neutrals #0b0b0c / #ededed (night), #f7f7f5 / #1c1c1b (day), hairline borders.

## Tokens
- **Type**: Schibsted Grotesk (display only: headlines and section titles). Geist Sans for text and Geist Mono for labels and code.
- **Scale** (ratio 1.25 from 16): 13 / 16 / 20 / 25 / 31 / 39 / 49 / 61.
- **Color**: monochrome day/night tokens matching the app. The one accent is the orb itself (#6366f1 -> #4338ca radial, from `docs/osmo-orb.svg`), appearing only on the orb, never on text, buttons, or backgrounds.
- **Radius**: 6px (small buttons), 10px (inner chips/window frames), 16px (section cards).
- **Motion**: only the theme cross-fade (250ms) and the orb's breathing in the nav. No scroll reveals, no marquees, no scroll-jacking. `prefers-reduced-motion` turns motion off.

## Slop audit (justified exceptions)
- Indigo: the orb only (brand mark).
- Geist: text face, chosen to match the product UI in the captures.
- Monochrome provider SVGs: reused directly from `packages/composer/src/radial-picker/logos/`.
- No social proof or fabricated metrics.

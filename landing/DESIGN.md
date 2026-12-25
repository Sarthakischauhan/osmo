# Osmo landing page: design brief

## Claim
"Talk it through with Osmo while a background agent does the research. The transcript, notes and calendar stay on your machine."
Only Osmo can say this: live Grok voice + Symphony background runs + local Markdown vault + calendar, open source, self-hosted.
Cover-the-logo test: a generic "AI assistant" page can't claim self-hosted voice and background runs plus a local vault together.

## Audience and action
Developers and tinkerers comfortable running a project from source (Bun + uv).
One action: **Run it locally**, which links to docs/getting-started.md. The secondary link is GitHub.

## Magic moment
The real Osmo client, clickable, inside the hero (Cursor-style live embed). The page's Day/Night switch
changes the page *and* the embedded app together, through the same `localStorage` storage event that
Osmo uses to keep its orb window and workspace in sync (apps/web/src/lib/appearance.ts). Nothing is faked:
- The embed is `vite build` of apps/web at commit 014c157, unmodified.
- A shim (`public/app/demo-shim.js`) answers API calls from responses recorded off a real Symphony server
  with a sample workspace (scripts/seed.py), shifted to the visitor's today. Voice is off.
- Every screenshot below the hero is a Playwright capture of the same running app (scripts/capture.py).

## References
- cursor.com: live product embed in the hero, scaled desktop app inside a quiet window frame.
- linear.app: dense, monochrome, the product carries the color.
- The Osmo app itself: neutrals #0a0a0a / #ededed (night), #ffffff / #171717 (day), hairline borders.

## Tokens
- **Type**: Schibsted Grotesk (display only: headlines and section titles). It's a newsroom grotesk with
  tight, sturdy caps that carry a plain-spoken claim. (Bricolage Grotesque was the first pick but is now itself
  a common AI default.) Geist Sans for text and Geist Mono for labels and code. Geist is the app's own UI face,
  so the page copy and the captures read as one system.
- **Scale** (ratio 1.25 from 16): 13 / 16 / 20 / 25 / 31 / 39 / 49 / 61.
- **Color**: neutrals copied from the app's theme tokens (night: bg #0a0a0a, fg #ededed, muted #a1a1a1,
  border rgba(255,255,255,.08); day: bg #fafafa, fg #171717, muted #666, border rgba(0,0,0,.08)).
  The one accent is the orb itself (#6366f1 → #4338ca radial, from docs/osmo-orb.svg). The indigo is
  the product's mark, not a default: it appears only on the orb, never as a gradient on text, buttons
  or backgrounds.
- **Radius**: 6px (buttons, chips), 10px (window frames). Nothing else.
- **Spacing**: 4 / 8 / 12 / 16 / 24 / 32 / 48 / 72 / 120.
- **Motion**: only the theme cross-fade (200ms) and the orb's own breathing in the nav. No scroll reveals,
  no marquees, no scroll-jacking. `prefers-reduced-motion` turns the breathing off.

## Slop audit (justified exceptions)
- Indigo: the orb only (brand mark).
- Geist: text face, chosen to match the product UI in the captures.
- No social proof section: there isn't any yet, so none is invented.
- Sample content in the embed is labelled "Sample workspace".

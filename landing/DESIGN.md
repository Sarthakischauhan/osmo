# Osmo landing page: design brief

## Claim
"Talk it through. Osmo does the legwork while you keep talking."
Only Osmo combines live duplex voice with local Silero VAD, durable Symphony background runs, an always-on-top desktop orb, Jev accessibility-first computer and browser use, a 3D action overlay, local Markdown notes, and a calendar—open source and self-hosted.

## Design grammar (Cursor-inspired)
- **Warm editorial paper palette:** Day mode `#f7f7f4` ground, `#f2f1ed` band surface, `#26251e` charcoal ink, `#6b6a63` muted ink. Night mode `#0b0b0c` ground, `#141416` band surface, `#ededed` ink.
- **Hero:** Left-aligned tight display claim + primary dark pill CTA + real clickable `HeroDemo` app over the painterly stage with synced Day/Night toggle.
- **Alternating split feature bands (`#workspace`):** 38/62 editorial copy + real Playwright capture stages—no bullet-list SaaS cards.
- **3-column visual capability strip (`#desktop`):** Cursor "Stay on the frontier" pattern with miniature UI previews (floating orb + `Needs you` bar, Jev AX/CDP overlay, monochrome provider picker).
- **4-column quiet architecture strip (`#architecture`):** Compact technical summary of `apps/server` (`osmo_server`), `apps/desktop`, `packages/composer`, and OS keychain credentials.
- **Centered bottom CTA (`#quickstart`):** Quiet headline + tabbed copyable Web/Desktop quickstart commands + multi-column footer.

## Vercel Web Interface Guidelines compliance
- Skip link, semantic landmarks, `scroll-margin-top` on section anchors, hierarchical headings, `text-wrap: balance/pretty`.
- Explicit `width`/`height` on every `<img>`, `loading="lazy"` below the fold, `aria-live="polite"` copy confirmation, `translate="no"` on code/brand tokens, `touch-action: manipulation`, explicit CSS transitions (no `transition: all`), and `prefers-reduced-motion`.

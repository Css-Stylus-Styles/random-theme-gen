# Chroma Studio — Universal Live CSS-Token Theme Studio (MV3)

A zero-build, open-source Chrome Extension (Manifest V3) that visually re-themes any website in real time by scanning its CSS color custom properties, running a 17-role OKLCH color studio engine on them, and injecting `!important` overrides with zero FOUC and Shadow DOM support.

## Features

- **Unlimited CSS Token Scanner:** Scans `:root`, same-origin stylesheets, cross-origin CDN stylesheets (via the MV3 service worker), inline styles, and open Shadow DOM roots. Preserves alpha, raw `rgb`/`hsl` channel formats (`24, 24, 27`), and `var()` alias chains.
- **17-Role OKLCH Engine:** Full OKLCH color wheel, L/C/H/A sliders, 1-click OKLCH/HEX/RGB/HSL conversion, Cohesive & Creative generators, Pastel Light/Dark/Mix, Rich, Mutate, Role-band Rearrange, Free Shuffle, Autoplay, Global Tuner + 8 colour after-effects, per-token & layer locks, Token Link Map, WCAG contrast guardrail, 50-step deduped Undo/Redo, and Color Scopes (Vectorscope, L/C Scatter, WCAG Matrix, Elevation Staircase).
- **Universal Website Bridge:** Auto-categorizes unlimited `N` website tokens into 6 core categories (`Surface`, `Text`, `Action`, `Border`, `Accent`, `Status`) and interpolates lightness ramps while respecting manual nicknames, category overrides, role pins, and locks.
- **Zero-FOUC & Shadow DOM Injection:** `document_start` injector applies saved scoped themes immediately and adopts a shared `CSSStyleSheet` into open Shadow DOM roots.
- **4-Level Scope Precedence & Strict Light/Dark Separation:** `path` > `subdomain` > `domain` > `global`, strictly filtered by the active site's `light` or `dark` mode.
- **Hover Inspector:** Inspect any element on the page, see which CSS custom properties color it, highlight all elements sharing a token, and click to jump straight into the studio editor.
- **100% Local:** Stored in `chrome.storage.local` with `unlimitedStorage`, JSON export/import, CSS `!important` export, and full backup/restore.

## Load Unpacked in Chrome

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` directory.
4. Open any HTTP/HTTPS website and click the **Chroma Studio** toolbar icon to use the Popup, open the **Side Panel**, or launch the **Full Editor Tab**.

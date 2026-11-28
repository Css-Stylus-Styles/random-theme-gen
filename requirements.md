# Theme Extension - Requirements

## Why this file exists

This is the hand-off brief for a model that will live-code the extension. It turns the recorded decisions into buildable requirements. `decisions.md` in this folder is the source of truth for what was agreed. If this file and that one ever disagree, that one wins and this file gets updated.

## Product

A Chrome extension that re-themes any website by overriding its color CSS variables, using the existing Custom Theme Builder engine merged in from the standalone demo. It is a simpler alternative to writing Stylus CSS by hand for every site, and should be usable by someone who does not write CSS.

## Constraints

- Minimal code, maximal output. Every line must be justifiable and audited.
- No backend, no accounts, no cloud sync.
- Check `decisions.md` before building. Do not sway from it.
- Zero engine deletions. Every existing builder feature and tuned slider stays intact.

## Core flow

1. User visits a site.
2. Extension scans every CSS color variable on the page, global and component-level, with no hardcoded limit.
3. User maps tokens manually or visually where auto-mapping is not enough, and sets nicknames and categories.
4. User generates a Light or Dark theme with the merged engine. Light and Dark are never bundled together.
5. Colors apply live by injecting a `<style>` override with `!important` into `:root` and open Shadow DOM roots.
6. User remixes, shuffles and tunes from the popup, side panel or editor tab, all applying live to the active site.
7. User saves with one of four scopes: global, whole domain, subdomain, or a specific `/path`.
8. Themes export and import as clean JSON. No syncing.

## Functional requirements

### FR-1 Token collection
- Scan every CSS color variable, both `:root` and component-level, with no hardcoded limit on how many tokens can be scanned or changed at once.
- Keep only color values. Ignore variables that hold sizes, fonts or other non-colors.
- Group duplicate token names.
- Detect the original alpha on site variables and preserve it unless manually overridden.
- Detect variables that point to other variables and surface them as auto-detected links in the Link Map.
- Read raw CSS declarations and computed OKLCH so raw RGB channel variables (e.g. `--bg-rgb: 24, 24, 27`) and modern functions (`light-dark()`, `color-mix()`) are handled safely.
- Re-scan automatically when a single-page app loads new stylesheets or switches views without a full reload.
- On a site with genuinely zero CSS color variables, show a plain notice for now. Leave a hardcoded-color fallback for later.
- Fetch external CDN stylesheets through the MV3 background service worker so CORS restrictions do not hide tokens.
- Users can manually or visually select any scanned token, give it a custom nickname, and assign it to a category: Surfaces, Text, Actions, Borders, Accent, Status, or Uncategorized.

### FR-2 Generation engine (merged Custom Theme Builder)
- Merge `custom-theme-builder.js`, `generate-ux.js`, `builder-layout.js`, `custom-theme-builder.css` and `builder-docs.css` into the extension so the engine works on every site, not only the demo preview.
- Zero engine deletions. Do not delete, simplify away or compromise any existing feature or tuned slider.
- Preserve full OKLCH math, gamut safety (`gamutSafeCss`), and one-click conversion between OKLCH, HEX, RGB and HSL.
- Preserve `generateCohesiveTheme`, `generateCreativeTheme` with all Creative rule toggles (split hues, vivid surfaces, flip polarity, wild status, readability contrast floors), Mutate, Any-color-anywhere, and Shuffle within theme.
- Preserve all Shuffle modes: Full theme, Pastel (Light, Dark, Mix), Rich, Creative, and Autoplay.
- Preserve Global Tuner, all 8 colour after-effects (contrast, separation, dehaze, vibrance, warmth, black point, white point, gamma), and token type scopes.
- Preserve per-token locks and layer or group locks.
- Preserve the Token Link Map (`auto`, `link:<token>`, `none`, `transparent`) and border cohesion.
- Preserve the Smart Contrast WCAG guardrail.
- Preserve 50-step undo and redo history.
- Preserve presets, theme vault, and backup and restore.
- Preserve scopes diagnostics: vectorscope, L/C scatter, contrast matrix, surface staircase.
- Remove only the demo wrappers: `preview-templates.js` and `preview-templates.css`, plus the docs shell and rail (`docs.css`, `docs.js`, `rail-collapse.*`). The real live website replaces the fake previews.
- Copy and bundle `UI Library/glass/` CSS and JS locally inside the extension so the visual design works under Manifest V3.

### FR-3 Regeneration
- Shuffle, regenerate and randomize from the popup, side panel and editor tab.
- Full theme, Pastel (Light, Dark, Mix), Rich and Creative shuffle modes, plus Autoplay.
- Shuffle within theme, Mutate, and Any-color-anywhere.
- Presets, theme vault, backup and restore.
- 50-step undo and redo history.
- Each generation produces a new result. The previous result stays available until replaced.

### FR-4 Applying a theme
- Inject a `<style>` override element that appends `!important` to every overridden CSS color token so inner site rules cannot leave parts of the page unthemed.
- Apply to `:root` and open Shadow DOM roots, watching for newly attached roots with a MutationObserver.
- Do not use inline-style rewriting or element-by-element styling as the main path.
- Live applying everywhere: remixing or tuning from any surface writes through the engine's single seam to the active website.

### FR-5 Saving and scopes
- Four scope levels: Global (all websites), Whole domain (`google.com`), Subdomain (`docs.google.com`), and Specific `/path` (`google.com/aimode`).
- At save time, ask which scope to target and allow the user to type or edit the `/path` manually.
- Light and Dark themes are saved and viewed separately. Never bundle them as a pair.
- A shared theme is stored separately for each scope that uses it. Do not build syncing between those copies.

### FR-6 Extrapolation
- User adds a domain, subdomain or path to reuse an existing theme there.
- If the new site has tokens the theme does not cover, show a short notice: theme applied but not perfectly.
- Offer manual entry for the missing colors.
- Never apply a light OKLCH profile onto a dark site, or a dark profile onto a light site.

### FR-7 Editing
- Granular Editor Tab opens in a separate browser tab for deep token-by-token editing, including shuffle and regenerate, synced live to the active target website tab.
- Per-token locks and layer or group locks.
- Token Link Map: `auto`, `link:<token>`, `none`, `transparent`, plus border cohesion.
- Global Tuner with all 8 colour after-effects and token type scopes.
- Smart Contrast WCAG guardrail.
- Nicknames and categories can be edited at any time, before or after saving.

### FR-8 Controls and layout
- Toolbar popup: current stats, applied themes, saved themes clearly separated into Light and Dark, plus basic shuffle and quick remix. The popup can expand and scroll for quick tweaks.
- Side Panel: a sensible strip beside the live website for shuffle, tune, remix and hover-inspect. It applies live in real time and stays open when the page is clicked.
- Granular Editor Tab: a separate tab for deep editing, synced live to the target website tab.
- Call `chrome.sidePanel.open()` directly inside a synchronous user click gesture, with no `await` before it.
- Use good judgment about what a person would want from these controls.

### FR-9 Storage and portability
- Replace `localStorage` from the standalone builder with `chrome.storage.local` so themes, links, locks, nicknames and categories persist across all sites.
- Export to a file and import that file in another browser using clean JSON.
- No syncing machinery, no backend, no cloud.

### FR-10 Hover Inspector and token linking (committed)
- Hovering over a page component such as a button highlights and displays its associated color tokens in a hover dialog box so the user can target them directly.
- Users can link tokens together, for example a button border following the button text or background, using the existing Link Map system.
- Showing where a color token is used across the page and across custom theme creation remains part of this feature.

## Real-world and Manifest V3 technical requirements

- Cross-origin CSS: fetch external CDN stylesheets (YouTube, GitHub, Reddit) through the MV3 background service worker so CORS restrictions do not hide color tokens.
- Preserve opacity: detect original alpha on hover washes, overlays and translucent backdrops, and preserve it during generation and shuffling unless manually overridden.
- Variable chains: detect variables that point to other variables and surface them as auto-detected links in the Link Map.
- Shadow DOM: inject the `!important` override style into `:root` and open Shadow DOM roots, watching for newly attached roots with a MutationObserver.
- Raw channel and modern formats: read raw CSS declarations and computed OKLCH so raw RGB channel variables and modern CSS functions are handled safely.
- Storage migration: use `chrome.storage.local` for themes, links, locks, nicknames and categories, with clean JSON file export and import and zero backend sync.
- Manifest V3 CSP: zero inline `<script>` tags or inline event handlers.
- Call `chrome.sidePanel.open()` directly inside a synchronous user gesture, with no `await` before it.
- Keep background state out of ephemeral service worker memory.

## Data shape (a guide, not a fixed contract)

```json
{
  "version": 2,
  "themes": {
    "global": {
      "light": { "tokens": {}, "nicknames": {}, "categories": {}, "links": {}, "locked": [] },
      "dark": { "tokens": {}, "nicknames": {}, "categories": {}, "links": {}, "locked": [] }
    },
    "byScope": {
      "domain:google.com": {
        "light": {
          "tokens": { "--background": "oklch(...)", "--text": "oklch(...)" },
          "nicknames": { "--background": "Page background" },
          "categories": { "--background": "Surfaces" },
          "links": { "--button-border": "link:--button-text" },
          "locked": ["--text"]
        },
        "dark": {}
      },
      "subdomain:docs.google.com": {},
      "path:google.com/aimode": {}
    }
  }
}
```

Shared themes are duplicated under each scope that uses them. Light and Dark entries are always separate.

## Technical defaults

- Chrome extension, Manifest V3.
- Content script scans page tokens and injects the override style.
- Popup, side panel and editor tab are extension pages.
- `chrome.storage.local` for persistence, JSON file export and import for transfer.
- No external services.

## Open items, do not block starting

- Overlapping scope precedence: proposed default is most specific wins (`/path` > `subdomain` > `domain` > `global`). Awaiting bilal's explicit confirmation.
- Multi-token category scaling: when a category has many site variables, proposed default is spreading them smoothly across the generated lightness ramp based on original lightness, with manual slot pinning or override anytime. Awaiting confirmation.
- Custom user-created category names: whether the 6 core engine categories plus Uncategorized are enough for V1, or whether users should also be able to create custom names such as "Sidebar" or "Video Player".
- Build phasing: whether Hover Inspector ships inside Phase 1 or immediately after core V1 is working.

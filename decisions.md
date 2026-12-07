# Decisions

Source of truth for the Theme Extension project. Each entry records what bilal said on that date. Before we build anything, check this file. We do not sway from a recorded decision without coming back here and updating it.

## 2026-11-24

### Project goal
Build a Chrome extension that themes websites. (from bilal)

### Code standard
Write the minimal code that gets the maximal output. Every single line of code is properly audited. The code must be minimal but still do its job. (from bilal, explicitly asked to be recorded in this file)

### Working process
- bilal shares what we want to do over time.
- All decisions are written to this file, `decisions.md`.
- We check this file before making anything so we do not sway away from the decisions.
- Questions are asked and the answers inform the decisions recorded here. bilal asked for clear, well-explained questions rather than shallow ones.
- bilal knows some CSS architecture but not the deep CSS or web technology, so explanations must be in plain words and thorough.
- bilal finds long essay-style answers hard to read. Keep replies short, plain and easy to scan.
- bilal invited initial HTML mockups to make the ideas concrete ("if you want to make some initial HTML ideas, it will be very easy for you to extrapolate").
- bilal asked us to use good judgment about what a person would want from the controls ("think about the good US choices or what someone would want").

### Product concept (as described by bilal, still open in places)
- Go to a website and collect/inspect its color tokens.
- A custom generation engine, whose design bilal will explain later, generates the colors. (Superseded on 2026-11-28 — see below)
- Hit generate to produce colors, and regenerate / shuffle / randomize whenever wanted.
- Save a liked theme for one website (whole domain) or for all websites. (Superseded on 2026-11-28 — see below)
- Reuse (extrapolate) a theme on other domains by adding the domain name.
- bilal keeps creative liberty to edit colors directly at any time.

### Answers to the first round of questions (bilal, 2026-11-24)

Save for a website
- Means the whole domain: every page opened on that domain gets the theme. His example: a reading-friendly, high-contrast theme made on Wikipedia applies to all Wikipedia pages.

How the theme is applied
- Inject CSS variable overrides, the way Stylus does. Stylus is the inspiration. The goal is a much simpler alternative so bilal does not have to hand-write Stylus CSS for every website, and that "everyone can basically use."

Extrapolating to other websites
- If a theme is made on one site (his example: a pink theme on youtube.com), adding another domain name makes the same theme apply to all pages of that new domain too.
- If the new site has color tokens the theme does not cover, show a simple notice that the theme will be applied but not perfectly, and allow manually filling in the missing colors.

Controls and layout
- Toolbar popup (clicking the extension icon): show stats, which themes are applied, which themes are available for this site, and a New Theme button. (Superseded on 2026-11-28 — see below)
- New Theme opens a sidebar / side panel: the engine shuffles, regenerates and randomizes themes; values can be played with here. (Superseded on 2026-11-28 — see below)
- Granular editing opens a larger options page taking about half the screen, with the original website shown live beside it and the settings on the side (not in the middle), so the site stays visible while editing. (Superseded on 2026-11-28 — see below)

Color space and formats
- Work in OKLCH. One click converts the colors to RGB, HSL, or another format.
- Engine design and code are deferred; bilal gave one high-level direction: generate colors randomly with rules on the fly. The full engine design is still to come from bilal. (Superseded on 2026-11-28 — see below)

Export, import and shared themes
- No complex syncing. Export a file from one browser and import it in another.
- The file should use a clean, widely acceptable format, likely JSON, structured as: domain, its color schemes, the global ones, the shared ones.
- A shared theme is saved separately for each domain (duplicated), because tokens may differ between sites. No syncing machinery.

### Token source and generation, confirmed 2026-11-24
- bilal confirmed he understands what color tokens are.
- Token source: get the colors from the website itself.
- Generation: produce colors randomly with rules, on the fly.
- bilal wants to keep this simple and make it work ("make it work okay?").

### Working defaults I proposed, not yet confirmed by bilal
- Read both global tokens and tokens on single parts of a page, grouped by name. (Superseded on 2026-11-28 — see below)
- Theme only the mode currently showing; leave light and dark both for later. (Superseded on 2026-11-28 — see below)
- On a site with no tokens, show a message; leave a manual mode for later. (Superseded on 2026-11-28 — see below)
- Re-read tokens when a page changes without a full reload, as on YouTube. (Superseded on 2026-11-28 — see below)
- "Whole domain" means the exact site by default, with every subdomain as an option. (Superseded on 2026-11-28 — see below)

### Still open
- Details of token extraction: scan scope, light/dark mode, sites with no CSS variables. (Superseded on 2026-11-28 — see below)
- The full engine design and code: still to come from bilal. (Superseded on 2026-11-28 — see below)

## 2026-11-25

### Element inspection and token usage map (idea, not a decision)
bilal raised an advanced feature idea: inspecting an element selects the color token associated with it, and shows where in the entire website that token is used, across all custom theme creation. He described it as a non-functional requirement and said it is something we might or might not add. It is recorded here as an idea, not a committed decision. (Superseded on 2026-11-28 — see below)

## 2026-11-28

### A. Decisions that changed or supersede earlier notes

#### Engine: merge the existing Custom Theme Builder
- The generation engine is no longer deferred. Merge the already-built Custom Theme Builder (`custom-theme-builder.js`, `generate-ux.js`, `builder-layout.js`, `custom-theme-builder.css`, `builder-docs.css`) into the Chrome extension so it works on every website, not only the demo preview page.
- Zero engine deletions. Do not delete, simplify away, or compromise any existing engine feature or tuned slider. Every slider and control was tuned over months and stays intact.
- Preserve full OKLCH math, gamut safety (`gamutSafeCss`), and one-click format conversion between OKLCH, HEX, RGB and HSL.
- Preserve `generateCohesiveTheme`, `generateCreativeTheme` with all Creative rule toggles (split hues, vivid surfaces, flip polarity, wild status, readability contrast floors), Mutate, Any-color-anywhere, and Shuffle within theme.
- Preserve all Shuffle modes: Full theme, Pastel (Light, Dark, Mix), Rich, Creative, and Autoplay.
- Preserve Global Tuner, all 8 colour after-effects (contrast, separation, dehaze, vibrance, warmth, black point, white point, gamma), and token type scopes.
- Preserve per-token locks and layer or group locks.
- Preserve the Token Link Map (`auto`, `link:<token>`, `none`, `transparent`) and border cohesion.
- Preserve the Smart Contrast WCAG guardrail.
- Preserve 50-step undo and redo history.
- Preserve presets, theme vault, and backup and restore.
- Preserve scopes diagnostics: vectorscope, L/C scatter, contrast matrix, surface staircase.
- Remove only the demo wrappers: `preview-templates.js` and `preview-templates.css` (10 fake demo websites), plus the documentation page shell and rail (`docs.css`, `docs.js`, `rail-collapse.*`). The real live website replaces the fake previews.
- Copy and bundle the `UI Library/glass/` CSS and JS locally inside the extension so the visual design works cleanly under Manifest V3.

#### Controls and live layout
- Toolbar popup: shows current stats, applied themes, and saved themes clearly separated into Light and Dark, plus basic shuffle and quick remix controls. It can expand and scroll for quick tweaks.
- Side Panel: opens from the popup as a sensible strip beside the live website for shuffle, tune, remix and hover-inspect. It applies live in real time and stays open when the page is clicked.
- Granular Editor Tab: opens in a separate browser tab for deep token-by-token editing, including shuffle and regenerate, synced live to the active target website tab.
- Live applying everywhere is mandatory. Remixing or tweaking from any surface applies live to the active website through the engine's single write seam.

#### Light mode and Dark mode
- Light themes and Dark themes are completely separate.
- Never bundle or auto-generate a Light plus Dark pair together.
- Never apply a light OKLCH profile onto a dark site, or a dark profile onto a light site.
- Users generate, save and view Light and Dark themes separately.

#### Save scopes
- Four scope levels: Global (all websites), Whole domain (e.g. `google.com`), Subdomain (e.g. `docs.google.com`), and Specific `/path` (e.g. `google.com/aimode`).
- At save time, ask which scope to target and allow the user to type or edit the `/path` manually.

#### Hover Inspector and token linking
- FR-10 is promoted from an optional idea to a committed feature.
- Hovering over a page component such as a button highlights and displays its associated color tokens in a hover dialog box so the user can target them directly.
- Users can link tokens together, for example a button border following the button text or background, using the existing Link Map system.
- Showing where a color token is used across the page and across custom theme creation stays part of this feature.

### B. New confirmed decisions

#### Unlimited dynamic token scanning
- Scan every CSS color variable on the page, both global (`:root`) and component-level, with no hardcoded limit on how many tokens can be scanned or changed at once.
- Group duplicate token names.
- Re-scan automatically when a single-page app such as YouTube loads new stylesheets or switches views without a full reload.
- On websites with genuinely zero CSS color variables, show a plain notice for now. Leave a hardcoded-color fallback for later.

#### Cascade override strategy
- Inject a `<style>` override element that appends `!important` to every overridden CSS color token, Stylus-style, so inner site rules cannot leave parts of the page unthemed.

#### Manual and visual token mapping, nicknames and categories
- Auto-mapping alone is not enough because real websites use messy, inconsistent variable names.
- Users can manually or visually select any scanned website token.
- Users can give a token a custom nickname based on where and how it is used on that site.
- Users can assign a token to a category: Surfaces, Text, Actions, Borders, Accent, Status, or Uncategorized.

#### Real-world website and Manifest V3 requirements
- Cross-origin CSS: fetch external CDN stylesheets through the MV3 background service worker so CORS restrictions do not hide color tokens.
- Preserve opacity: detect the original alpha on site variables such as hover washes, overlays and translucent backdrops, and preserve it during generation and shuffling unless manually overridden.
- Variable chains: detect variables that point to other variables and surface them as auto-detected links in the Link Map.
- Shadow DOM: inject the `!important` override style into `:root` and open Shadow DOM roots, watching for newly attached roots with a MutationObserver.
- Raw channel and modern formats: read both raw CSS declarations and computed OKLCH so raw RGB channel variables (e.g. `--bg-rgb: 24, 24, 27`) and modern functions (`light-dark()`, `color-mix()`) are handled safely.
- Storage migration: replace `localStorage` from the standalone builder with `chrome.storage.local` so themes, links, locks, nicknames and categories persist locally across all sites. Keep clean JSON file export and import, and zero backend or cloud sync.
- Manifest V3 rules: strict CSP with zero inline `<script>` tags or inline event handlers.
- Call `chrome.sidePanel.open()` directly inside a synchronous user click or gesture, with no `await` before it.
- Keep background state out of ephemeral service worker memory.

### C. Still open (unconfirmed)
- Overlapping scope precedence: proposed default is most specific wins (`/path` > `subdomain` > `domain` > `global`). Awaiting bilal's explicit confirmation.
- Multi-token category scaling: when a category has many site variables, for example 12 gray surface tokens, proposed default is spreading them smoothly across the generated lightness ramp based on original lightness, with manual slot pinning or override anytime. Awaiting confirmation.
- Custom user-created category names: whether the 6 core engine categories plus Uncategorized are enough for V1, or whether users should also be able to create custom category names such as "Sidebar" or "Video Player".
- Build phasing: whether Hover Inspector ships inside Phase 1 or immediately after core V1 is working.

## Primacy and coverage (GitHub / HN / LessWrong audit)

- Scanning stays unlimited: every CSS colour variable is still scanned and listed. Primacy changes only what the site-token list shows by default.
- Primacy signal: a bounded painted-colour census (`rankByPaint` in `scanner.js`, at most 2,500 visible elements) ranks each token by paint area and ink hits. It records measurements only; no colour is dropped or recoloured.
- Default list view: tokens that paint nothing on the visible page are hidden, and each shared colour is shown once (`sameColorAs` followers hidden). Search lifts the filter. "Show all" reveals everything. This is a UI default, not a scan cap.
- Coverage definition (`audit-scan-coverage.mjs`): a painted element is covered when it matches a binding for that property, or when its text colour is inherited from a bound ancestor with no redeclaration in between. Inherited colour is themed through that ancestor, so it is not counted as uncovered.
- Measured on GitHub `microsoft/vscode`: 1,548 real variables, 499 used on painted surfaces, 411 distinct RGB values, 99.7% of painted area covered by a real variable, 0.3% uncovered. Scan cost about 840-910 ms, of which the census is about 55-63 ms.
- Engine surface-ladder spacing (`PALETTE_SPEC` surface steps) is unchanged. Near-identical surface pairs come from that ladder; changing it needs visual review first.

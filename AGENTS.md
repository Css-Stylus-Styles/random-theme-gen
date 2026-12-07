# AGENTS.md - Chroma Studio (random-theme-gen)

Chrome MV3 extension that re-themes any site by resolving its CSS design tokens and
re-projecting them onto the active Chroma theme. It runs as an injected content
script and re-projects on DOM mutations; there is no build step and no bundler.

## Layout

- `extension/` - the unpacked MV3 extension (loaded as-is, edit and reload).
- `extension/src/content/` - injected runtime: `scanner.js` (token capture),
  `injector.js` (stylesheet emission), `observer.js` / `boot` (lifecycle).
- `extension/src/bridge/` - `auto-mapper.js` (categorize/role) and
  `theme-projector.js` (project scanned tokens onto theme tokens).
- `extension/src/engine/` - palettes, contrast harmony, projection math.
- `browserdelegation.md` - browser access rules (read before driving a browser).

## Colour pipeline (know this before touching scanner output)

`scanPageTokens()` walks stylesheets and collects every hardcoded colour via
`recordHardcoded(hardcoded, selector, property, rawValue, atRules)`. The
`hardcoded` map is keyed by raw value and stores `{ selector, property, at }`
bindings.

Pass B then converts each unique raw value into a synthesized token named
`--ntb-<bucket>-<hex>` (`sourceType: 'hardcoded'`, `virtualCategory` set from the
property/selector bucket). Each token keeps its `bindings` array. The token is
categorized by `classifySiteToken()` (which trusts `virtualCategory`), projected
onto a theme token by `projectThemeToSite()`, and turned into CSS rules by
`buildBindingPayload()` -> `injector.js` `buildBindingsCss()`, which emits
`:is(<selector>):not(#_#_) { <prop>: var(--ntb-...) !important }` into
`style[data-chroma-studio="bindings"]`.

Bindings may carry `weak: true`. Hint-derived bindings (`bgcolor`) set it so the
injector emits them without the `:not(#_#_)` boost and without `!important`:
that beats a presentational hint (specificity 0) while still losing to the
site's own author CSS and to our strong bindings, preserving the browser's
normal cascade between a hint and a declaration.

Consequence: a colour only themes if it produced (a) a token and (b) a binding
selector that matches the element.

## HTML presentational attributes (the classic trap)

Legacy table layouts (Hacker News is the reference case) paint surfaces with the
HTML `bgcolor` attribute instead of CSS. Presentational hints live below CSS in the
cascade and are invisible to stylesheet walking, so before Pass B0 they produced no
token and no binding - the element kept its original colour while the rest of the
page themed.

`scanner.js` now has **Pass B0** (search for `Pass B0`): it walks
`document.querySelectorAll('[bgcolor]')` and records `background-color` with an
attribute selector such as `table[bgcolor="#f6f6ef"]`. That flows through exactly
the same token/binding path as a CSS declaration. Bare legacy values
(`bgcolor="f6f6ef"`) are normalised to `#f6f6ef` for the colour probe while the
selector keeps the literal attribute value. The binding is emitted *weak* (no
`!important`), so it beats the hint but still yields to real author CSS. The fix is generic by construction: one rule
per distinct declared value, no site selectors.

- The legacy `background` attribute is an image URL, not a colour: do not scan it.
- `bgcolor` values can be named colours or 3-digit hex; the probe in Pass B
  normalizes them the same way as CSS values.
- Never special-case a site (`#hnmain`, `.itemlist`, ...). If a surface does not
  theme, find which pipeline stage dropped it, then fix that stage.

## Browser delegation (single browser, single profile)

Read `browserdelegation.md` for the full contract. Essentials:

- CLI: `/home/bi/.local/bin/browse`; relay `http://127.0.0.1:19988`; check with
  `browse status` (needs `Extension: connected`).
- Browser id `chromium-fedora`, temp profile only. Extension id
  `mfnicocicmmlkpjnaffgihfjhdgjkdjg`, loaded unpacked from `extension/`.
- Use ONLY this browser. No Chrome, no deepai `preview_*`, no standalone
  Playwright/agent-browser, no other profiles.
- Never navigate to `chrome://` or `chrome-extension://` (denied; do not work
  around it). This also means extension reload is a human step: after editing
  `extension/` code, ask the user to reload the extension before testing.
- Open your own tabs (`browse navigate <url>` prints a tab id), close only those.

## Reading a live page (verified recipe)

`browse execute --tab <id> --code "await page.evaluate(() => ...)"` runs in the
page. Bare `document` is undefined outside `page.evaluate`; keep scripts to one
line and use single quotes to avoid shell mangling.

Check whether the theme is active at all (zero styles = extension not injected or
theme not applied, which is NOT a colour bug):

```
browse execute --tab <id> --code "await page.evaluate(() => JSON.stringify({styles: document.querySelectorAll('style[data-chroma-studio]').length, body: getComputedStyle(document.body).backgroundColor, vars: getComputedStyle(document.documentElement).getPropertyValue('--ntb-bg-f6f6ef')}))"
```

Read the real painted colour of any surface (computed style, not the attribute):

```
browse execute --tab <id> --code "await page.evaluate(() => { const el = document.querySelector('table[bgcolor]'); return JSON.stringify({attr: el.getAttribute('bgcolor'), bg: getComputedStyle(el).backgroundColor, matched: [...document.querySelectorAll('style[data-chroma-studio=bindings]')].length}); })"
```

List every presentational surface and whether its binding exists:

```
browse execute --tab <id> --code "await page.evaluate(() => JSON.stringify([...document.querySelectorAll('[bgcolor]')].map(e => [e.tagName, e.getAttribute('bgcolor'), getComputedStyle(e).backgroundColor])))"
```

Then grep the injected sheet: `document.getElementById('chroma-studio-bindings').textContent`
must contain a rule whose selector includes `bgcolor` and whose value is oklch.

Diagnosis order: (1) is any `style[data-chroma-studio]` present? (2) is the body
background oklch or original rgb? (3) is the surface rgb while body is oklch?
Only (3) means the colour was dropped by the pipeline - check whether it appears
in `hardcoded` (Pass A/B0), whether a `--ntb-*` token exists, and whether the
bindings sheet has a matching rule.

## Hard rules

- No site-specific selectors or URL checks in product code. Fixes must be
  generic mechanisms (attributes, custom properties, cascade) that work on any
  page. Debug tooling may target a site; shipped code may not.
- Do not commit or push, and do not create GitHub repos/PRs, unless the user asks.
- Never remove DOM ids, `data-*` hooks, or `data-chroma-studio` attributes.
- Report verified vs unverified honestly, quoting the literal error or denial.
- Keep `!important` bindings narrow in selector scope; do not add `* { }` rules.

## Troubleshooting

- `bwrap: execvp ... deepai-code: No such file or directory` on every shell call:
  the app's AppImage mount disappeared; restart DeepAI Code. Do not retry in a loop.
- `Extension: disconnected` from `browse status`: the relay/extension died; restart
  the browse browser rather than switching browsers.
- `Extension context invalidated`: the extension was reloaded mid-session; reload
  the page tab, not the browser.
- A theme that "does nothing" on one domain while working on another is usually
  not injected on that domain (zero `style[data-chroma-studio]` nodes), not a
  colour bug.
- Binding budget: Pass B caps selectors/bindings per token
  (`MAX_SELECTORS_PER_TOKEN`, `MAX_BINDINGS_PER_TOKEN`, `MAX_TOTAL_BINDINGS`).
  Pages with hundreds of `bgcolor` cells are capped by Pass B0's 800-element scan.

# CONCAT.md

Concatenation of all text files in the extension folder. Originals are unchanged.

================================================================================
# FILE: ARCHITECTURE.md
================================================================================

# Chroma Studio Architecture

## System Overview

```text
Popup (popup.html) ──┐
Side Panel (sidepanel.html) ──┼──► shared-studio.js ──► engine/ (17-role OKLCH)
Full Editor (editor.html) ──┘          │                    │
                                       ▼                    ▼
                                 bridge/ (auto-mapper + theme-projector)
                                       │
                        chrome.tabs.sendMessage (RAF 60fps)
                                       ▼
Webpage Tab:
  - injector.js (document_start: :root + selector !important + Shadow DOM CSSStyleSheet)
  - scanner.js  (document_idle: stylesheets + worker CDN fetch + Shadow DOM + SPA observer)
  - inspector.js (Shadow DOM hover HUD + token usage map)
  - content-main.js (coordinator)
                                       ▲
                                       │ chrome.runtime.sendMessage
                                       ▼
                        service-worker.js (CORS-free CDN CSS fetch, badge, theme projection)
```

## Key Invariants

1. **Engine Isolation (`src/engine/`):** The 17-role OKLCH engine (`presets.js`, `color-math.js`, `generator.js`, `tuner.js`, `resolver.js`) has zero DOM/Chrome dependencies and remains pure.
2. **Two-Layer Bridge (`src/bridge/`):** `auto-mapper.js` classifies `N` site variables into 6 core categories; `theme-projector.js` maps the 17 engine roles onto `N` site variables via piecewise lightness ramp interpolation, preserving original alpha and channel formats (`color`, `rgb-channels`, `hsl-channels`).
3. **Strict Light/Dark Separation:** `resolveThemeForUrl()` in `src/shared/scopes.js` and `injector.js` strictly matches `mode === siteMode` (`light` vs `dark`).
4. **Scope Precedence:** `path` > `subdomain` > `domain` > `global`.
5. **Single Write Seam:** All studio theme writes flow through `applyToken` / `applyMany` in `shared-studio.js`, guaranteeing link resolution, border cohesion, lock protection, WCAG contrast enforcement, and 50-step deduped undo/redo.
6. **Zero-Build MV3:** Extension UI pages and the service worker use native ES modules; content scripts are classic ordered IIFEs sharing the `MSG` string protocol defined in `src/shared/protocol.js`.

================================================================================
# FILE: manifest.json
================================================================================

{
  "manifest_version": 3,
  "name": "Chroma Studio — Live CSS Theme Engine",
  "version": "1.0.1",
  "description": "Visually re-theme any website in real time by scanning its CSS color custom properties and applying OKLCH !important overrides.",
  "icons": {
    "16": "icons/icon-16.png",
    "32": "icons/icon-32.png",
    "48": "icons/icon-48.png",
    "128": "icons/icon-128.png"
  },
  "action": {
    "default_title": "Chroma Studio",
    "default_popup": "src/ui/popup.html",
    "default_icon": {
      "16": "icons/icon-16.png",
      "32": "icons/icon-32.png",
      "48": "icons/icon-48.png",
      "128": "icons/icon-128.png"
    }
  },
  "side_panel": {
    "default_path": "src/ui/sidepanel.html"
  },
  "background": {
    "service_worker": "src/background/service-worker.js",
    "type": "module"
  },
  "content_scripts": [
    {
      "matches": ["<all_urls>"],
      "js": ["src/content/injector.js"],
      "run_at": "document_start",
      "all_frames": false
    },
    {
      "matches": ["<all_urls>"],
      "js": [
        "src/content/scanner.js",
        "src/content/inspector.js",
        "src/content/content-main.js"
      ],
      "run_at": "document_idle",
      "all_frames": false
    }
  ],
  "permissions": [
    "sidePanel",
    "storage",
    "unlimitedStorage",
    "activeTab",
    "tabs",
    "scripting"
  ],
  "host_permissions": [
    "<all_urls>"
  ],
  "content_security_policy": {
    "extension_pages": "script-src 'self'; object-src 'self';"
  }
}

================================================================================
# FILE: README.md
================================================================================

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

================================================================================
# FILE: src/background/service-worker.js
================================================================================

/**
 * @file service-worker.js
 * Responsibility: Stateless Manifest V3 background service worker handling
 * CORS-free cross-origin stylesheet fetching (cached in `chrome.storage.session`),
 * toolbar badge updates, and active-tab metadata queries.
 *
 * Public contract:
 * - Listens to `chrome.runtime.onMessage` for `MSG.FETCH_CSS`,
 *   `MSG.UPDATE_BADGE`, and `MSG.GET_ACTIVE_TAB_INFO`.
 * - Invariant: Keeps zero durable state in ephemeral worker memory; all caching
 *   uses `chrome.storage.session` and all user themes use `chrome.storage.local`.
 *
 * Design notes:
 * - Content scripts cannot read `sheet.cssRules` on cross-origin CDN
 *   stylesheets (YouTube, GitHub, Reddit). Fetching via the extension worker
 *   with `host_permissions: ["<all_urls>"]` bypasses page CORS cleanly.
 * - Stylesheets larger than 250KB are returned to the caller without storing in
 *   `chrome.storage.session` to stay comfortably within Chrome's session quota.
 */

import { MSG, createOkResponse, createErrorResponse } from '../shared/protocol.js';
import { loadStore, getSiteMeta, siteMetaKeyForUrl } from '../shared/storage.js';
import { resolveThemeForUrl } from '../shared/scopes.js';
import { projectThemeToSite, evaluateThemeCoverage } from '../bridge/theme-projector.js';

const SESSION_CACHE_PREFIX = 'css_cache_v1:';
const MAX_CACHED_CSS_BYTES = 250 * 1024;
const FETCH_TIMEOUT_MS = 8000;

async function fetchCssWithCache(urls) {
  const unique = [...new Set((urls || []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)))];
  const texts = {};
  if (!unique.length) return texts;

  const cacheKeys = unique.map((u) => SESSION_CACHE_PREFIX + u);
  let cached = {};
  try {
    cached = await chrome.storage.session.get(cacheKeys);
  } catch {
    cached = {};
  }

  const misses = [];
  for (const url of unique) {
    const val = cached[SESSION_CACHE_PREFIX + url];
    if (typeof val === 'string') {
      texts[url] = val;
    } else {
      misses.push(url);
    }
  }

  if (!misses.length) return texts;

  const toCache = {};
  await Promise.all(
    misses.map(async (url) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(url, { credentials: 'omit', signal: ctrl.signal });
        if (!res.ok) return;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct && !ct.includes('css') && !ct.includes('text/plain') && !ct.includes('octet-stream')) {
          return;
        }
        const cssText = await res.text();
        texts[url] = cssText;
        if (cssText.length <= MAX_CACHED_CSS_BYTES) {
          toCache[SESSION_CACHE_PREFIX + url] = cssText;
        }
      } catch {
        // Ignore unreachable CDN resources gracefully
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  if (Object.keys(toCache).length > 0) {
    try {
      await chrome.storage.session.set(toCache);
    } catch {
      // Session quota full — still return fetched CSS text to caller
    }
  }

  return texts;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === MSG.FETCH_CSS) {
    fetchCssWithCache(message.urls)
      .then((texts) => sendResponse(createOkResponse({ texts })))
      .catch((err) => sendResponse(createErrorResponse(err)));
    return true;
  }

  if (message.type === MSG.UPDATE_BADGE) {
    const tabId = message.tabId ?? sender?.tab?.id;
    if (tabId == null) {
      sendResponse(createOkResponse());
      return false;
    }
    const count = Number(message.tokenCount || 0);
    const active = Boolean(message.active);
    const paused = Boolean(message.paused);
    const text = paused ? 'OFF' : count > 0 ? (count > 999 ? '999+' : String(count)) : '';
    const color = paused ? '#52525b' : active ? '#0071e3' : '#3f3f46';
    Promise.all([
      chrome.action.setBadgeText({ tabId, text }).catch(() => {}),
      chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {}),
    ]).then(() => sendResponse(createOkResponse()));
    return true;
  }

  if (message.type === MSG.PROJECT_SAVED_THEME) {
    Promise.all([loadStore()])
      .then(([store]) => {
        const resolved = resolveThemeForUrl(store, message.url, message.mode);
        if (!resolved || !resolved.theme) {
          sendResponse(createOkResponse({ resolved: null }));
          return;
        }
        const metaKey = siteMetaKeyForUrl(message.url);
        const siteMeta = getSiteMeta(store, metaKey);
        const projected = projectThemeToSite(
          resolved.theme.engineTokens || {},
          message.tokens || [],
          message.mode,
          siteMeta,
          { existingSiteTokens: resolved.theme.siteTokens || {} },
        );
        const coverage = evaluateThemeCoverage(resolved.theme, projected.classifiedTokens);
        sendResponse(
          createOkResponse({
            resolved: {
              ...resolved,
              siteTokens: projected.siteTokens,
              selectors: projected.selectors,
              bindings: projected.bindings || [],
              coverage,
            },
          }),
        );
      })
      .catch((err) => sendResponse(createErrorResponse(err)));
    return true;
  }

  if (message.type === MSG.GET_ACTIVE_TAB_INFO) {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => sendResponse(createOkResponse({ tab: tabs[0] || null })))
      .catch((err) => sendResponse(createErrorResponse(err)));
    return true;
  }

  return false;
});

================================================================================
# FILE: src/bridge/auto-mapper.js
================================================================================

/**
 * @file auto-mapper.js
 * Responsibility: Classifies unlimited website CSS color custom properties
 * (`N` tokens) into the 6 core engine categories (`Surfaces`, `Text`, `Actions`,
 * `Borders`, `Accent`, `Status`) or `Uncategorized`, and suggests a canonical
 * 17-role slot for each token.
 *
 * Public contract:
 * - Exports `CORE_CATEGORIES`, `ALL_DEFAULT_CATEGORIES`, `classifySiteToken`,
 *   and `classifyAllSiteTokens`.
 * - Honors user overrides in `siteMeta.categories` and `siteMeta.pins` first.
 * - Honors `token.virtualCategory`, set by `scanner.js` for synthesized page
 *   tokens (`--ntb-*`) whose generated names are not semantic enough for the
 *   name heuristics (`--ntb-bg-ffffff` must still land in `Surfaces`).
 *
 * Design notes:
 * - Real-world sites (YouTube, GitHub, Reddit, Tailwind/Shadcn) use widely
 *   varying naming conventions. Combining `usedOn` CSS properties, variable
 *   name tokens, and live computed OKLCH lightness/chroma gives reliable
 *   classification without hardcoding site-specific rules.
 */

import { TOKENS } from '../engine/presets.js';

export const CORE_CATEGORIES = Object.freeze([
  'Surfaces',
  'Text',
  'Actions',
  'Borders',
  'Accent',
  'Status',
]);

export const ALL_DEFAULT_CATEGORIES = Object.freeze([...CORE_CATEGORIES, 'Uncategorized']);

const RE_STATUS_SUCCESS = /(success|valid|positive|ok\b|passed|online|green)/i;
const RE_STATUS_WARNING = /(warn|warning|caution|pending|amber|yellow|orange)/i;
const RE_STATUS_DANGER = /(danger|error|err\b|fail|critical|invalid|alert|destructive|red)/i;
const RE_BORDER = /(border|divider|separator|hairline|stroke|outline|ring|rule|line)/i;
const RE_ACTION = /(btn|button|cta|action|primary|secondary|control|interactive|chip|pill|tab|switch|toggle)/i;
const RE_ACCENT = /(accent|brand|highlight|marker|badge|link|anchor|focus|tint|promo|selection)/i;
const RE_TEXT = /(text|ink|fg|foreground|font|title|heading|label|muted|subtle|placeholder|caption|icon|glyph|copy)/i;
const RE_SURFACE = /(bg|background|surface|canvas|base|card|panel|modal|dialog|popover|menu|sheet|header|nav|sidebar|footer|well|elevat|layer|overlay|backdrop|scrim|wash|hover)/i;

function classifyUsage(usedOn = []) {
  const counts = { Surfaces: 0, Text: 0, Borders: 0, Actions: 0, Accent: 0 };
  for (const prop of usedOn) {
    const p = String(prop || '').toLowerCase();
    if (p.startsWith('border') || p.startsWith('outline') || p === 'column-rule-color' || p === 'stroke') {
      counts.Borders += 2;
    } else if (p === 'color' || p === 'caret-color' || p === 'text-decoration-color') {
      counts.Text += 2;
    } else if (p.startsWith('background') || p === 'fill') {
      counts.Surfaces += 1;
    }
  }
  return counts;
}

function defaultRoleForCategory(category, ok, siteMode, name) {
  const l = ok ? ok.l : 0.5;
  const c = ok ? ok.c : 0;
  const isLight = siteMode === 'light';
  const low = name.toLowerCase();

  switch (category) {
    case 'Surfaces': {
      if (/(modal|dialog|popover|menu|overlay|sheet)/.test(low)) return '--surface-3';
      if (/(card|panel|elevated)/.test(low)) return '--surface-1';
      if (isLight) {
        if (l >= 0.94) return '--app-bg';
        if (l >= 0.88) return '--surface-1';
        if (l >= 0.80) return '--surface-2';
        return '--surface-3';
      }
      if (l <= 0.16) return '--app-bg';
      if (l <= 0.22) return '--surface-1';
      if (l <= 0.28) return '--surface-2';
      return '--surface-3';
    }
    case 'Text': {
      if (/(muted|secondary|sub|caption)/.test(low)) return '--text-secondary';
      if (/(subtle|tertiary|disabled|placeholder)/.test(low)) return '--text-tertiary';
      if (isLight) {
        if (l <= 0.25) return '--text-primary';
        if (l <= 0.45) return '--text-secondary';
        return '--text-tertiary';
      }
      if (l >= 0.82) return '--text-primary';
      if (l >= 0.60) return '--text-secondary';
      return '--text-tertiary';
    }
    case 'Actions': {
      if (/(text|fg|foreground|content|ink|on-)/.test(low)) {
        return /secondary/.test(low) ? '--secondary-content' : '--primary-content';
      }
      if (/secondary|subtle|ghost|neutral/.test(low) || c < 0.05) return '--secondary-fill';
      return '--primary-fill';
    }
    case 'Borders': {
      if (/strong|focus|active|heavy/.test(low)) return '--border-strong';
      return '--border-dim';
    }
    case 'Accent':
      return '--accent-marker';
    case 'Status': {
      if (RE_STATUS_SUCCESS.test(low)) return '--status-success';
      if (RE_STATUS_WARNING.test(low)) return '--status-warning';
      if (RE_STATUS_DANGER.test(low)) return '--status-danger';
      // Hue fallback: ~145 green, ~85 yellow/amber, ~25 red
      const h = ok ? ok.h : 0;
      if (h >= 105 && h < 185) return '--status-success';
      if (h >= 50 && h < 105) return '--status-warning';
      return '--status-danger';
    }
    default:
      return TOKENS[0].key;
  }
}

export function classifySiteToken(token, siteMode = 'dark', siteMeta = null) {
  const key = token.key;
  const userCategory = siteMeta && siteMeta.categories ? siteMeta.categories[key] : null;
  const userPin = siteMeta && siteMeta.pins ? siteMeta.pins[key] : null;
  const ok = token.originalOklch || { l: 0.5, c: 0, h: 0, a: 1 };
  const low = key.toLowerCase();

  let autoCategory = 'Uncategorized';
  // Synthesized tokens (hardcoded CSS colors, browser/HTML defaults) declare their
  // category at capture time so classification never depends on a hex suffix.
  const virtualCategory =
    token.virtualCategory && ALL_DEFAULT_CATEGORIES.includes(token.virtualCategory)
      ? token.virtualCategory
      : null;
  if (virtualCategory) {
    autoCategory = virtualCategory;
  } else if (RE_STATUS_SUCCESS.test(low) || RE_STATUS_WARNING.test(low) || RE_STATUS_DANGER.test(low)) {
    autoCategory = 'Status';
  } else if (RE_BORDER.test(low)) {
    autoCategory = 'Borders';
  } else if (RE_TEXT.test(low)) {
    autoCategory = 'Text';
  } else if (RE_ACTION.test(low)) {
    autoCategory = 'Actions';
  } else if (RE_ACCENT.test(low)) {
    autoCategory = 'Accent';
  } else if (RE_SURFACE.test(low)) {
    autoCategory = 'Surfaces';
  } else {
    const usage = classifyUsage(token.usedOn);
    if (usage.Borders >= 2 && usage.Borders > usage.Text) {
      autoCategory = 'Borders';
    } else if (usage.Text >= 2 && usage.Text > usage.Surfaces) {
      autoCategory = 'Text';
    } else if (ok.c >= 0.08) {
      autoCategory = usage.Text > 0 ? 'Accent' : 'Actions';
    } else if (usage.Surfaces > 0) {
      autoCategory = 'Surfaces';
    } else if (ok.a < 0.85) {
      autoCategory = 'Surfaces';
    } else if (siteMode === 'light') {
      autoCategory = ok.l >= 0.72 ? 'Surfaces' : ok.l <= 0.48 ? 'Text' : 'Borders';
    } else {
      autoCategory = ok.l <= 0.36 ? 'Surfaces' : ok.l >= 0.62 ? 'Text' : 'Borders';
    }
  }

  const category = userCategory || autoCategory;
  const role = userPin || defaultRoleForCategory(category, ok, siteMode, key);

  return {
    autoCategory,
    category,
    role,
    pinnedRole: userPin || null,
    nickname: (siteMeta && siteMeta.nicknames && siteMeta.nicknames[key]) || '',
  };
}

export function classifyAllSiteTokens(scannedTokens, siteMode = 'dark', siteMeta = null) {
  return (scannedTokens || []).map((token) => ({
    ...token,
    ...classifySiteToken(token, siteMode, siteMeta),
  }));
}

================================================================================
# FILE: src/bridge/theme-projector.js
================================================================================

/**
 * @file theme-projector.js
 * Responsibility: Projects the 17-role OKLCH engine palette onto ALL `N` scanned
 * website tokens, preserving multi-token lightness elevation ramps, original
 * alpha channels, native raw channel formats (`rgb-channels`, `hsl-channels`),
 * and honoring user nicknames, categories, pins, locks, links, and manual edits.
 *
 * Public contract:
 * - Exports `projectThemeToSite`, `buildSelectorPayload`, `buildBindingPayload`,
 *   and `evaluateThemeCoverage`.
 * - `projectThemeToSite` returns `{ siteTokens, classifiedTokens, selectors,
 *   bindings, uncoveredKeys }`. `bindings` is the structural half of the hybrid
 *   engine: it maps each hardcoded/HTML-default `(selector, property)` pair onto
 *   the synthesized `--ntb-*` token so injection can re-point it at a variable.
 *
 * Design notes:
 * - When a site has e.g. 15 Surface tokens, sorting them by original OKLCH
 *   lightness and piecewise-interpolating along the engine's sorted Surface
 *   stops (`--app-bg`, `--surface-1`, `--surface-2`, `--surface-3`) keeps
 *   subtle card/well/overlay steps intact instead of collapsing them to 1 color.
 * - Circular hue interpolation prevents awkward rainbows when interpolating
 *   across 360->0 degrees.
 */

import { parseAnyColor, serializeTokenColor, clamp } from '../shared/color-formats.js';
import { maxSrgbChroma } from '../engine/color-math.js';
import { classifyAllSiteTokens } from './auto-mapper.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpHue(h1, h2, t) {
  let d = (((h2 - h1) + 540) % 360) - 180;
  return (((h1 + d * t) % 360) + 360) % 360;
}

function interpolateStops(stops, u) {
  if (!stops.length) return { l: 0.5, c: 0, h: 0, a: 1 };
  if (stops.length === 1) return { ...stops[0] };
  const t = clamp(u, 0, 1) * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(t));
  const local = t - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return {
    l: lerp(a.l, b.l, local),
    c: lerp(a.c, b.c, local),
    h: lerpHue(a.h, b.h, local),
    a: 1,
  };
}

function parsedStops(engineTokens, keys) {
  return keys
    .map((k) => parseAnyColor(engineTokens[k]))
    .filter(Boolean)
    .sort((a, b) => a.l - b.l);
}

function buildCategoryRamps(engineTokens) {
  return {
    Surfaces: parsedStops(engineTokens, ['--app-bg', '--surface-1', '--surface-2', '--surface-3']),
    Text: parsedStops(engineTokens, ['--text-tertiary', '--text-secondary', '--text-primary']),
    ActionFills: parsedStops(engineTokens, ['--secondary-fill', '--primary-fill']),
    ActionText: parsedStops(engineTokens, ['--secondary-content', '--primary-content']),
    Borders: parsedStops(engineTokens, ['--border-dim', '--border-strong']),
    Accent: parseAnyColor(engineTokens['--accent-marker']) || parseAnyColor(engineTokens['--primary-fill']),
    Status: {
      '--status-success': parseAnyColor(engineTokens['--status-success']),
      '--status-warning': parseAnyColor(engineTokens['--status-warning']),
      '--status-danger': parseAnyColor(engineTokens['--status-danger']),
    },
  };
}

function resolveActionSubgroup(tok) {
  const low = tok.key.toLowerCase();
  if (/(text|fg|foreground|content|ink|on-)/.test(low)) return 'ActionText';
  if ((tok.usedOn || []).includes('color') && !(tok.usedOn || []).some((p) => p.startsWith('background'))) {
    return 'ActionText';
  }
  return 'ActionFills';
}

/**
 * Project a 17-role `engineTokens` object onto all scanned `N` tokens of a site.
 * Returns `{ siteTokens, classifiedTokens, selectors, uncoveredKeys }`.
 */
export function projectThemeToSite(engineTokens, scannedTokens, siteMode = 'dark', siteMeta = null, options = {}) {
  const classified = classifyAllSiteTokens(scannedTokens, siteMode, siteMeta);
  const ramps = buildCategoryRamps(engineTokens || {});
  const lockedSet = new Set((siteMeta && siteMeta.locked) || []);
  const manual = (siteMeta && siteMeta.manualOverrides) || {};
  const userLinks = (siteMeta && siteMeta.links) || {};
  const baseSiteTokens = options.existingSiteTokens || {};

  // Pre-compute lightness min/max per scalable category so multi-token scaling
  // spreads cleanly across the engine ramp.
  const boundsByGroup = {};
  const assignToScaleGroup = (tok) => {
    if (tok.category === 'Actions') return resolveActionSubgroup(tok);
    if (['Surfaces', 'Text', 'Borders', 'Accent'].includes(tok.category)) return tok.category;
    if (tok.category === 'Status') return null;
    // Fallback for Uncategorized or custom categories: never silently drop!
    const used = tok.usedOn || [];
    const ok = tok.originalOklch || { l: 0.5, c: 0, h: 0, a: 1 };
    if (used.some((p) => p.startsWith('border') || p.startsWith('outline'))) return 'Borders';
    if (used.includes('color') && !used.some((p) => p.startsWith('background'))) return 'Text';
    if (ok.c >= 0.08) return 'Accent';
    if (siteMode === 'light') return ok.l >= 0.65 ? 'Surfaces' : 'Text';
    return ok.l <= 0.42 ? 'Surfaces' : 'Text';
  };

  const isInvertedSurface = (tok) => {
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    return siteMode === 'light' ? l < 0.45 : l > 0.72;
  };
  const isInvertedText = (tok) => {
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    const low = tok.key.toLowerCase();
    if (/(invert|on-dark|on-primary|on-accent|white)/i.test(low)) return siteMode === 'light' && l > 0.72;
    return siteMode === 'light' ? l > 0.78 : l < 0.25;
  };

  const classifiedKeys = new Set(classified.map((t) => t.key));

  for (const tok of classified) {
    const grp = assignToScaleGroup(tok);
    if (!grp) continue;
    if (grp === 'Surfaces' && isInvertedSurface(tok)) continue;
    if (grp === 'Text' && isInvertedText(tok)) continue;
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    if (!boundsByGroup[grp]) boundsByGroup[grp] = { min: l, max: l, count: 0 };
    boundsByGroup[grp].min = Math.min(boundsByGroup[grp].min, l);
    boundsByGroup[grp].max = Math.max(boundsByGroup[grp].max, l);
    boundsByGroup[grp].count += 1;
  }

  const rawProjectedOklch = {};
  const siteTokens = {};
  const uncoveredKeys = [];

  for (const tok of classified) {
    const k = tok.key;

    // 1. Locked tokens keep existing value (or original)
    if (lockedSet.has(k)) {
      if (baseSiteTokens[k]) {
        siteTokens[k] = baseSiteTokens[k];
        rawProjectedOklch[k] = parseAnyColor(baseSiteTokens[k]) || tok.originalOklch;
      } else if (manual[k]) {
        siteTokens[k] = manual[k];
        rawProjectedOklch[k] = parseAnyColor(manual[k]) || tok.originalOklch;
      } else {
        rawProjectedOklch[k] = tok.originalOklch;
      }
      continue;
    }

    // 2. Direct manual edit on this specific site variable
    if (manual[k]) {
      siteTokens[k] = manual[k];
      rawProjectedOklch[k] = parseAnyColor(manual[k]) || tok.originalOklch;
      continue;
    }

    // 3. Explicit pin to one of the 17 canonical engine roles
    if (tok.pinnedRole && engineTokens[tok.pinnedRole]) {
      const baseOk = parseAnyColor(engineTokens[tok.pinnedRole]);
      if (baseOk) {
        const origA = tok.originalOklch && tok.originalOklch.a < 0.999 ? tok.originalOklch.a : 1;
        const okWithAlpha = { ...baseOk, a: origA };
        rawProjectedOklch[k] = okWithAlpha;
        siteTokens[k] = serializeTokenColor(okWithAlpha, tok.formatKind, tok.rawValue);
        continue;
      }
    }

    // 4. Auto-detected var-ref chain that isn't manually re-linked: leave
    // native `var(--other)` cascade intact ONLY if aliasTarget is also scanned.
    if (tok.formatKind === 'var-ref' && !userLinks[k] && tok.aliasTarget && classifiedKeys.has(tok.aliasTarget)) {
      continue;
    }

    // 5. Category projection
    let projected = null;
    if (tok.category === 'Status') {
      projected = ramps.Status[tok.role] || ramps.Status['--status-success'];
    } else if (tok.category === 'Accent') {
      if (ramps.Accent) {
        const b = boundsByGroup.Accent;
        const delta = b && b.max > b.min ? ((tok.originalOklch?.l ?? 0.5) - (b.min + b.max) / 2) * 0.25 : 0;
        const newL = clamp(ramps.Accent.l + delta, 0.12, 0.92);
        const safeC = Math.min(ramps.Accent.c, maxSrgbChroma(newL, ramps.Accent.h) * 0.92);
        projected = { ...ramps.Accent, l: newL, c: clamp(safeC, 0, 0.4) };
      }
    } else {
      const grp = assignToScaleGroup(tok);
      if (grp === 'Surfaces' && isInvertedSurface(tok)) {
        const invStop = ramps.ActionFills[0] || ramps.Text[ramps.Text.length - 1];
        if (invStop) projected = { ...invStop };
      } else if (grp === 'Text' && isInvertedText(tok)) {
        const invText = ramps.ActionText[ramps.ActionText.length - 1] || ramps.Surfaces[ramps.Surfaces.length - 1];
        if (invText) projected = { ...invText };
      }
      if (!projected) {
        const stops = grp ? ramps[grp] : null;
        if (stops && stops.length) {
          const b = boundsByGroup[grp];
          const origL = tok.originalOklch ? tok.originalOklch.l : 0.5;
          const u = b && b.max > b.min ? (origL - b.min) / (b.max - b.min) : 0.5;
          projected = interpolateStops(stops, u);
        }
      }
    }

    if (!projected) {
      // Uncategorized or custom category without pins/overrides
      if (options.precomputedSiteTokens && options.precomputedSiteTokens[k]) {
        siteTokens[k] = options.precomputedSiteTokens[k];
        rawProjectedOklch[k] = parseAnyColor(siteTokens[k]) || tok.originalOklch;
      } else {
        uncoveredKeys.push(k);
      }
      continue;
    }

    // Preserve original alpha (hover washes, translucent overlays, dim borders)
    const origA = tok.originalOklch && tok.originalOklch.a < 0.999 ? tok.originalOklch.a : 1;
    const okWithAlpha = { ...projected, a: origA };
    rawProjectedOklch[k] = okWithAlpha;
    siteTokens[k] = serializeTokenColor(okWithAlpha, tok.formatKind, tok.rawValue);
  }

  // 6. Resolve user-defined site token links (and canonical role links)
  const tokByKey = Object.fromEntries(classified.map((t) => [t.key, t]));
  const linkKeys = Object.keys(userLinks);
  for (let pass = 0; pass <= linkKeys.length; pass++) {
    let changed = false;
    for (const k of linkKeys) {
      if (lockedSet.has(k)) continue;
      const link = userLinks[k];
      const tok = tokByKey[k];
      if (!tok || !link || link.mode === 'auto') continue;
      if (link.mode === 'none' || link.mode === 'transparent') {
        const val = serializeTokenColor('transparent', tok.formatKind, tok.rawValue);
        if (siteTokens[k] !== val) {
          siteTokens[k] = val;
          changed = true;
        }
      } else if (link.mode === 'link' && link.source) {
        let srcOk = rawProjectedOklch[link.source] || parseAnyColor(siteTokens[link.source]);
        if (!srcOk && engineTokens[link.source]) srcOk = parseAnyColor(engineTokens[link.source]);
        if (!srcOk && tokByKey[link.source]) srcOk = tokByKey[link.source].originalOklch;
        if (srcOk) {
          const val = serializeTokenColor(srcOk, tok.formatKind, tok.rawValue);
          if (siteTokens[k] !== val) {
            siteTokens[k] = val;
            rawProjectedOklch[k] = srcOk;
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  const selectors = buildSelectorPayload(classified, siteTokens);
  const bindings = buildBindingPayload(classified, siteTokens);
  return { siteTokens, classifiedTokens: classified, selectors, bindings, uncoveredKeys };
}

/**
 * Flatten every synthesized token's captured declarations into the injection
 * bindings list. A binding is `{ selector, property, tokenKey, at }`, where `at`
 * holds the enclosing at-rule preludes (`@media ...`, `@supports ...`) that must
 * wrap the emitted rule so conditional styles stay conditional.
 *
 * Invariants enforced here (the injector re-checks them defensively):
 * - Only color longhands are bound. Never `background`, `background-image`,
 *   `border` width/style, so images and invisible borders stay intact.
 * - Only colors that were actually declared on the page get a binding, so
 *   containers that computed to `transparent` are never turned into solid boxes.
 * - Pseudo-elements and media elements are dropped.
 */
export function buildBindingPayload(classifiedTokens, siteTokens) {
  const out = [];
  for (const tok of classifiedTokens || []) {
    if (!tok || !Array.isArray(tok.bindings) || !tok.bindings.length) continue;
    if (!(tok.key in siteTokens)) continue;
    for (const b of tok.bindings) {
      if (!b || typeof b.selector !== 'string' || !b.selector.trim()) continue;
      if (!b.property) continue;
      const selector = b.selector.trim();
      if (selector.includes('::')) continue;
      if (selector.length > 400) continue;
      out.push({
        selector,
        property: String(b.property).toLowerCase(),
        tokenKey: tok.key,
        at: Array.isArray(b.at) ? b.at.filter((a) => typeof a === 'string' && a) : [],
      });
    }
  }
  return out;
}

/**
 * Group non-`:root` selectors that re-declare overridden tokens so `injector.js`
 * can emit high-specificity `!important` rules for them.
 */
export function buildSelectorPayload(classifiedTokens, siteTokens) {
  const selectors = {};
  for (const tok of classifiedTokens || []) {
    if (!(tok.key in siteTokens)) continue;
    // Synthesized tokens are declared once on `:root` and consumed through the
    // bindings sheet; re-declaring them per selector would only bloat the CSS.
    if (tok.sourceType) continue;
    const sels = tok.selectors || [];
    for (const sel of sels) {
      const s = String(sel || '').trim();
      if (!s || s === ':root' || s === '*') continue;
      if (!selectors[s]) selectors[s] = [];
      if (!selectors[s].includes(tok.key)) selectors[s].push(tok.key);
    }
  }
  return selectors;
}

/**
 * Evaluate how cleanly an extrapolated theme covers a target site's tokens.
 * Used when reusing a saved theme on a new site (FR-6).
 */
export function evaluateThemeCoverage(theme, scannedTokens) {
  if (!theme || !scannedTokens || !scannedTokens.length) {
    return { perfect: true, missingTokens: [] };
  }
  const hasEngine = theme.engineTokens && Object.keys(theme.engineTokens).length >= 10;
  if (hasEngine) {
    // Check if there are Uncategorized tokens not present in saved siteTokens
    const savedSite = theme.siteTokens || {};
    const missing = scannedTokens
      .filter((t) => !(t.key in savedSite) && t.category === 'Uncategorized')
      .map((t) => t.key);
    return { perfect: missing.length === 0, missingTokens: missing };
  }
  const savedSite = theme.siteTokens || {};
  const missing = scannedTokens.filter((t) => !(t.key in savedSite)).map((t) => t.key);
  return { perfect: missing.length === 0, missingTokens: missing };
}

================================================================================
# FILE: src/content/content-main.js
================================================================================

/**
 * @file content-main.js
 * Responsibility: Content script coordinator bridging `injector.js`,
 * `scanner.js`, `inspector.js`, SPA/stylesheet/mode observers, badge updates,
 * and all UI <-> Tab runtime messages.
 *
 * Public contract:
 * - Responds to `UI_GET_TAB_STATE`, `UI_RESCAN_TOKENS`, `UI_APPLY_LIVE_THEME`,
 *   `UI_CLEAR_LIVE_THEME`, `UI_SET_SITE_PAUSED`, `UI_TOGGLE_INSPECTOR`,
 *   `UI_HIGHLIGHT_TOKEN_USAGE`, `UI_CLEAR_HIGHLIGHTS`, `UI_RELOAD_SAVED_THEME`.
 * - Broadcasts `CS_TAB_TOKENS_UPDATED`, `CS_TAB_MODE_CHANGED`.
 *
 * Design notes:
 * - Merges newly discovered SPA tokens on route/stylesheet changes without
 *   clobbering unsaved live draft edits in the active tab session.
 * - Avoids monkey-patching `history.pushState` in the isolated world (which
 *   cannot intercept page-world `pushState` calls); instead pairs `popstate`/
 *   `hashchange` with lightweight URL checks inside the existing DOM/head
 *   observer.
 */

(function () {
  'use strict';

  if (window.__ChromaContentMain) return;
  window.__ChromaContentMain = true;

  const injector = window.__ChromaInjector;
  const scanner = window.__ChromaScanner;
  const inspector = window.__ChromaInspector;

  const MSG = {
    UPDATE_BADGE: 'CS_UPDATE_BADGE',
    PROJECT_SAVED_THEME: 'CS_PROJECT_SAVED_THEME',
    GET_TAB_STATE: 'UI_GET_TAB_STATE',
    RESCAN_TOKENS: 'UI_RESCAN_TOKENS',
    APPLY_LIVE_THEME: 'UI_APPLY_LIVE_THEME',
    CLEAR_LIVE_THEME: 'UI_CLEAR_LIVE_THEME',
    SET_SITE_PAUSED: 'UI_SET_SITE_PAUSED',
    TOGGLE_INSPECTOR: 'UI_TOGGLE_INSPECTOR',
    HIGHLIGHT_TOKEN_USAGE: 'UI_HIGHLIGHT_TOKEN_USAGE',
    CLEAR_HIGHLIGHTS: 'UI_CLEAR_HIGHLIGHTS',
    RELOAD_SAVED_THEME: 'UI_RELOAD_SAVED_THEME',
    TAB_TOKENS_UPDATED: 'CS_TAB_TOKENS_UPDATED',
    TAB_MODE_CHANGED: 'CS_TAB_MODE_CHANGED',
  };

  let state = {
    url: location.href,
    hostname: location.hostname.toLowerCase(),
    siteMode: 'dark',
    tokens: [],
    tokenMap: new Map(),
    scannedSheets: 0,
    externalSheets: 0,
    shadowRootCount: 0,
    paused: false,
    liveDraft: null, // { engineTokens, siteTokens, selectors, links, locked, appliedThemeName, scopeType, scopeKey, isLiveDraft, coverage }
  };

  function sendRuntimeSafe(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  function updateBadge() {
    const active = Boolean(
      !state.paused &&
        ((state.liveDraft && Object.keys(state.liveDraft.siteTokens || {}).length > 0) ||
          Object.keys(injector.getActiveState().siteTokens || {}).length > 0),
    );
    sendRuntimeSafe({
      type: MSG.UPDATE_BADGE,
      tokenCount: state.tokens.length,
      active,
      paused: state.paused,
    });
  }

  async function syncSavedThemeWithMode(forceReproject = false) {
    const res = await injector.recheckSavedTheme(state.siteMode);
    if (!res) {
      updateBadge();
      return;
    }
    state.paused = Boolean(res.paused);
    if (state.paused) {
      updateBadge();
      return;
    }
    const injState = injector.getActiveState();
    const meta = injState.meta;
    if (meta && (meta.needsProjection || forceReproject) && state.tokens.length > 0) {
      const projResp = await sendRuntimeSafe({
        type: MSG.PROJECT_SAVED_THEME,
        url: location.href,
        mode: state.siteMode,
        tokens: state.tokens,
      });
      if (projResp && projResp.ok && projResp.resolved) {
        const r = projResp.resolved;
        injector.applyOverrides(
          r.siteTokens,
          r.selectors,
          {
            ...meta,
            needsProjection: false,
            coverage: r.coverage,
          },
          r.bindings || [],
        );
        state.liveDraft = {
          engineTokens: r.theme.engineTokens || {},
          siteTokens: r.siteTokens,
          selectors: r.selectors,
          bindings: r.bindings || [],
          links: r.theme.links || {},
          locked: r.theme.locked || [],
          appliedThemeId: r.theme.id,
          appliedThemeName: r.theme.name,
          scopeType: r.scopeType,
          scopeKey: r.scopeKey,
          mode: state.siteMode,
          isLiveDraft: false,
          coverage: r.coverage,
        };
      }
    } else if (res.resolved && res.resolved.theme) {
      const r = res.resolved;
      state.liveDraft = {
        engineTokens: r.theme.engineTokens || {},
        siteTokens: r.theme.siteTokens || {},
        selectors: r.theme.selectors || {},
        bindings: r.theme.bindings || [],
        links: r.theme.links || {},
        locked: r.theme.locked || [],
        appliedThemeId: r.theme.id,
        appliedThemeName: r.theme.name,
        scopeType: r.scopeType,
        scopeKey: r.scopeKey,
        mode: state.siteMode,
        isLiveDraft: false,
      };
    } else if (!state.liveDraft || !state.liveDraft.isLiveDraft) {
      state.liveDraft = null;
    }
    updateBadge();
  }

  function mergeScannedTokens(nextTokens) {
    const merged = new Map();
    for (const prev of state.tokens) merged.set(prev.key, prev);
    for (const tok of nextTokens) merged.set(tok.key, tok);
    state.tokens = [...merged.values()];
    state.tokenMap = merged;
  }

  let scanning = false;
  async function runScan(replaceAll = true) {
    if (scanning) return getSerializableState();
    scanning = true;
    try {
      const res = await scanner.scanPageTokens();
      const prevMode = state.siteMode;
      state.url = location.href;
      state.hostname = location.hostname.toLowerCase();
      state.siteMode = res.siteMode;
      state.scannedSheets = res.scannedSheets;
      state.externalSheets = res.externalSheets;
      state.shadowRootCount = res.shadowRootCount;

      if (replaceAll) {
        state.tokens = res.tokens;
        state.tokenMap = new Map(res.tokens.map((t) => [t.key, t]));
      } else {
        mergeScannedTokens(res.tokens);
      }

      if (!state.liveDraft || !state.liveDraft.isLiveDraft || prevMode !== state.siteMode) {
        await syncSavedThemeWithMode(true);
      } else {
        updateBadge();
      }

      if (inspector) {
        inspector.updateContext({
          tokens: state.tokens,
          currentValues: (state.liveDraft && state.liveDraft.siteTokens) || {},
        });
      }

      sendRuntimeSafe({
        type: MSG.TAB_TOKENS_UPDATED,
        tabState: getSerializableState(),
      });
    } finally {
      scanning = false;
    }
    return getSerializableState();
  }

  function getDiagnostics() {
    const injDiag = injector.getDiagnostics ? injector.getDiagnostics() : {};
    return {
      scannedCount: state.tokens.length,
      injectedCount: injDiag.totalInjected || 0,
      stubbornCount: injDiag.stubbornCount || 0,
      verifiedChangedCount: injDiag.verifiedChangedCount || 0,
    };
  }

  window.__ChromaContentDiagnostics = getDiagnostics;

  function getSerializableState() {
    const inj = injector.getActiveState();
    return {
      url: location.href,
      hostname: location.hostname.toLowerCase(),
      siteMode: state.siteMode,
      tokens: state.tokens,
      scannedSheets: state.scannedSheets,
      externalSheets: state.externalSheets,
      shadowRootCount: state.shadowRootCount,
      paused: state.paused,
      activeMeta: inj.meta,
      liveDraft: state.liveDraft,
      diagnostics: getDiagnostics(),
    };
  }

  // ---- SPA, Stylesheet, and Mode-switch Observers ----
  let rescanTimer = null;
  let modeTimer = null;

  function scheduleRescan(replaceAll = false) {
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => {
      runScan(replaceAll);
    }, 350);
  }

  function scheduleModeCheck() {
    clearTimeout(modeTimer);
    modeTimer = setTimeout(async () => {
      const nextMode = scanner.detectSiteMode();
      if (nextMode !== state.siteMode) {
        state.siteMode = nextMode;
        state.liveDraft = null;
        await syncSavedThemeWithMode(true);
        sendRuntimeSafe({
          type: MSG.TAB_MODE_CHANGED,
          siteMode: state.siteMode,
          tabState: getSerializableState(),
        });
      }
    }, 160);
  }

  function startObservers() {
    window.addEventListener('popstate', () => scheduleRescan(false));
    window.addEventListener('hashchange', () => scheduleRescan(false));

    if (document.head) {
      const headObserver = new MutationObserver((records) => {
        let sawStylesheet = false;
        for (const r of records) {
          for (const node of r.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.id === 'chroma-studio-override') continue;
            if (node.tagName === 'STYLE' || (node.tagName === 'LINK' && node.rel === 'stylesheet')) {
              sawStylesheet = true;
            }
          }
        }
        if (location.href !== state.url) {
          state.url = location.href;
          scheduleRescan(false);
        } else if (sawStylesheet) {
          scheduleRescan(false);
        }
      });
      headObserver.observe(document.head, { childList: true, subtree: false });
    }

    const attrTarget = document.documentElement;
    if (attrTarget) {
      const modeObserver = new MutationObserver(() => {
        if (location.href !== state.url) {
          state.url = location.href;
          scheduleRescan(false);
        }
        scheduleModeCheck();
      });
      modeObserver.observe(attrTarget, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'dark', 'style'],
      });
    }
    if (document.body) {
      const bodyModeObserver = new MutationObserver(() => scheduleModeCheck());
      bodyModeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-color-mode', 'style'],
      });
    }
  }

  // ---- Runtime Message Listener ----
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === MSG.GET_TAB_STATE) {
      if (state.tokens.length === 0 && !scanning) {
        runScan(true).then((s) => sendResponse({ ok: true, tabState: s }));
        return true;
      }
      sendResponse({ ok: true, tabState: getSerializableState() });
      return false;
    }

    if (message.type === MSG.RESCAN_TOKENS) {
      runScan(true).then((s) => sendResponse({ ok: true, tabState: s }));
      return true;
    }

    if (message.type === MSG.APPLY_LIVE_THEME) {
      const {
        engineTokens,
        siteTokens,
        selectors,
        bindings,
        links,
        locked,
        mode,
        appliedThemeId,
        appliedThemeName,
        scopeType,
        scopeKey,
        isLiveDraft = true,
        coverage,
        siteMeta,
      } = message;

      state.paused = false;
      injector.setPausedFlag(false);
      const meta = {
        appliedThemeId: appliedThemeId || null,
        appliedThemeName: appliedThemeName || (isLiveDraft ? 'Unsaved draft' : 'Custom theme'),
        scopeType: scopeType || null,
        scopeKey: scopeKey || null,
        mode: mode || state.siteMode,
        isLiveDraft: Boolean(isLiveDraft),
        engineTokens: engineTokens || {},
        coverage: coverage || null,
      };
      injector.applyOverrides(siteTokens || {}, selectors || {}, meta, Array.isArray(bindings) ? bindings : []);
      const diagnostics = injector.verifyAndForceStubbornTokens ? injector.verifyAndForceStubbornTokens() : null;
      state.liveDraft = {
        engineTokens: engineTokens || {},
        siteTokens: siteTokens || {},
        selectors: selectors || {},
        bindings: Array.isArray(bindings) ? bindings : [],
        links: links || {},
        locked: locked || [],
        ...meta,
      };
      if (inspector) {
        inspector.updateContext({
          tokens: state.tokens,
          siteMeta: siteMeta || undefined,
          currentValues: siteTokens || {},
        });
      }
      updateBadge();
      sendResponse({ ok: true, diagnostics: getDiagnostics(), rawDiagnostics: diagnostics });
      return false;
    }

    if (message.type === MSG.CLEAR_LIVE_THEME) {
      state.liveDraft = null;
      injector.clearOverrides();
      updateBadge();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.SET_SITE_PAUSED) {
      state.paused = Boolean(message.paused);
      injector.setPausedFlag(state.paused);
      if (state.paused) {
        injector.clearOverrides(true);
        updateBadge();
        sendResponse({ ok: true, paused: true });
        return false;
      }
      if (state.liveDraft && state.liveDraft.siteTokens) {
        injector.applyOverrides(
          state.liveDraft.siteTokens,
          state.liveDraft.selectors,
          state.liveDraft,
          state.liveDraft.bindings || [],
        );
        updateBadge();
        sendResponse({ ok: true, paused: false });
        return false;
      }
      syncSavedThemeWithMode(true).then(() => sendResponse({ ok: true, paused: false }));
      return true;
    }

    if (message.type === MSG.RELOAD_SAVED_THEME) {
      state.liveDraft = null;
      syncSavedThemeWithMode(true).then(() => sendResponse({ ok: true, tabState: getSerializableState() }));
      return true;
    }

    if (message.type === MSG.TOGGLE_INSPECTOR) {
      const next = message.enabled != null ? Boolean(message.enabled) : !inspector.isEnabled();
      if (next) {
        inspector.enable({
          tokens: state.tokens,
          siteMeta: message.siteMeta || { nicknames: {}, categories: {}, links: {} },
          currentValues: (state.liveDraft && state.liveDraft.siteTokens) || {},
        });
      } else {
        inspector.disable();
      }
      sendResponse({ ok: true, enabled: inspector.isEnabled() });
      return false;
    }

    if (message.type === MSG.HIGHLIGHT_TOKEN_USAGE) {
      inspector.updateContext({
        tokens: state.tokens,
        currentValues: (state.liveDraft && state.liveDraft.siteTokens) || {},
      });
      const count = inspector.highlightTokenUsage(message.tokenKey);
      sendResponse({ ok: true, count });
      return false;
    }

    if (message.type === MSG.CLEAR_HIGHLIGHTS) {
      inspector.clearUsageHighlights();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  // Initial scan on document_idle
  startObservers();
  runScan(true);
})();

================================================================================
# FILE: src/content/injector.js
================================================================================

/**
 * @file injector.js
 * Responsibility: Zero-FOUC `document_start` CSS variable override injector.
 * Immediately reads saved themes from `chrome.storage.local`, resolves the
 * highest-specificity matching scope (`path` > `subdomain` > `domain` > `global`)
 * for the active `light`/`dark` mode, and injects `!important` overrides into
 * `:root`, specific re-declaring selectors, and one shared `CSSStyleSheet`
 * adopted into every open Shadow DOM root.
 *
 * Public contract:
 * - Exposes `window.__ChromaInjector`:
 *   - `applyOverrides(siteTokens, selectors, meta, bindings)`
 *   - `clearOverrides()`
 *   - `recheckSavedTheme(computedMode)`
 *   - `adoptShadowRoots(rootNode)`
 *   - `getActiveState()`
 * - Invariant: Scope matching (`path` > `subdomain` > `domain` > `global`) and
 *   strict light/dark filtering MUST stay identical to `src/shared/scopes.js`.
 * - Invariant: Never rewrites element inline `style` attributes.
 *
 * Design notes:
 * - Runs as a classic script at `run_at: document_start` before first paint.
 * - Two style elements, deliberately split by update frequency:
 *   `#chroma-studio-bindings` is structural (hardcoded selector -> `var(--ntb-*)`
 *   rewiring) and only rewritten when a scan produces new bindings, while
 *   `#chroma-studio-override` holds the live values and is rewritten on every
 *   slider frame. A drag therefore updates hundreds of hardcoded selectors by
 *   touching a handful of custom-property declarations.
 * - Uses one shared constructed `CSSStyleSheet` so updating a slider repaints
 *   every open Shadow DOM root in a single `replaceSync()` call.
 * - Skips `#chroma-inspector-host` so the Hover Inspector HUD keeps its own
 *   isolated styling.
 * - Only color longhands are ever bound, so background images, gradients and
 *   border widths/styles are never touched.
 */

(function () {
  'use strict';

  if (window.__ChromaInjector) return;

  const STORAGE_KEY = 'chroma_studio_v1';
  const STYLE_ID = 'chroma-studio-override';
  const BINDINGS_ID = 'chroma-studio-bindings';
  const INSPECTOR_HOST_ID = 'chroma-inspector-host';

  // Only longhand color properties may be re-pointed at a token. Shorthands such
  // as `background` or `border` could wipe images or materialize 0px borders.
  const SAFE_BINDING_PROPS = new Set([
    'color',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'border-block-color',
    'border-inline-color',
    'outline-color',
    'fill',
    'stroke',
    'caret-color',
    'text-decoration-color',
    '-webkit-text-fill-color',
    'accent-color',
  ]);

  const TWO_LABEL_SLDS = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
    'co.nz', 'org.nz', 'govt.nz', 'com.br', 'org.br', 'net.br',
    'com.cn', 'net.cn', 'org.cn', 'co.in', 'org.in', 'net.in',
    'co.za', 'com.mx', 'com.sg', 'com.hk', 'com.tw',
  ]);

  function registrableDomain(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    if (!host) return '';
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || !host.includes('.')) return host;
    const parts = host.split('.');
    if (parts.length <= 2) return host;
    const lastTwo = parts.slice(-2).join('.');
    if (TWO_LABEL_SLDS.has(lastTwo) && parts.length >= 3) return parts.slice(-3).join('.');
    return lastTwo;
  }

  function normalizePathPrefix(pathInput) {
    let p = String(pathInput || '/').trim();
    const q = p.indexOf('?');
    if (q !== -1) p = p.slice(0, q);
    const h = p.indexOf('#');
    if (h !== -1) p = p.slice(0, h);
    if (!p.startsWith('/')) p = '/' + p;
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    return p || '/';
  }

  function parseUrlParts(urlStr) {
    try {
      const u = new URL(String(urlStr || ''));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { valid: false };
      const hostname = u.hostname.toLowerCase();
      return {
        valid: true,
        hostname,
        domain: registrableDomain(hostname),
        pathname: normalizePathPrefix(u.pathname || '/'),
      };
    } catch {
      return { valid: false };
    }
  }

  function matchesScope(scopeType, scopeKey, parts) {
    if (!parts || !parts.valid) return false;
    if (scopeType === 'global') return true;
    if (!scopeKey) return false;
    if (scopeType === 'domain') {
      return parts.domain === scopeKey || parts.hostname === scopeKey || parts.hostname.endsWith('.' + scopeKey);
    }
    if (scopeType === 'subdomain') return parts.hostname === scopeKey;
    if (scopeType === 'path') {
      const slash = scopeKey.indexOf('/');
      const targetHost = slash === -1 ? scopeKey : scopeKey.slice(0, slash);
      const targetPath = slash === -1 ? '/' : normalizePathPrefix(scopeKey.slice(slash));
      const hostOk = parts.hostname === targetHost || parts.domain === targetHost;
      if (!hostOk) return false;
      if (targetPath === '/') return true;
      return parts.pathname === targetPath || parts.pathname.startsWith(targetPath + '/');
    }
    return false;
  }

  function resolveThemeForUrl(data, url, activeMode) {
    const mode = activeMode === 'light' ? 'light' : 'dark';
    const parts = parseUrlParts(url);
    if (!parts.valid || !data || !data.themes) return null;
    const byScope = data.themes.byScope || {};

    const pathMap = byScope.path || {};
    let bestPathEntry = null;
    let bestLen = -1;
    for (const [scopeKey, modesObj] of Object.entries(pathMap)) {
      const entry = modesObj && modesObj[mode];
      if (!entry) continue;
      if (matchesScope('path', scopeKey, parts) && scopeKey.length > bestLen) {
        bestLen = scopeKey.length;
        bestPathEntry = { scopeType: 'path', scopeKey, theme: entry };
      }
    }
    if (bestPathEntry) return bestPathEntry;

    for (const [scopeKey, modesObj] of Object.entries(byScope.subdomain || {})) {
      const entry = modesObj && modesObj[mode];
      if (entry && matchesScope('subdomain', scopeKey, parts)) {
        return { scopeType: 'subdomain', scopeKey, theme: entry };
      }
    }

    for (const [scopeKey, modesObj] of Object.entries(byScope.domain || {})) {
      const entry = modesObj && modesObj[mode];
      if (entry && matchesScope('domain', scopeKey, parts)) {
        return { scopeType: 'domain', scopeKey, theme: entry };
      }
    }

    const gEntry = data.themes.global && data.themes.global[mode];
    if (gEntry) return { scopeType: 'global', scopeKey: 'global', theme: gEntry };
    return null;
  }

  function detectEarlyMode() {
    const html = document.documentElement;
    if (html) {
      if (html.hasAttribute('dark')) return 'dark';
      const attr = (
        html.getAttribute('data-color-mode') ||
        html.getAttribute('data-theme') ||
        html.getAttribute('data-bs-theme') ||
        ''
      ).toLowerCase();
      if (attr === 'dark' || attr === 'night') return 'dark';
      if (attr === 'light' || attr === 'day') return 'light';
      const cls = html.className || '';
      if (/\bdark\b/i.test(cls)) return 'dark';
      if (/\blight\b/i.test(cls)) return 'light';
    }
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch (_) {}
    return 'light';
  }

  function sanitizeCssKey(key) {
    return /^--[\w-]+$/.test(key) ? key : null;
  }

  function sanitizeCssVal(val) {
    if (typeof val !== 'string') return '';
    // Prevent breaking out of declaration block
    return val.replace(/[;{}]/g, '').trim();
  }

  function sanitizeBindingProp(prop) {
    const p = String(prop || '').toLowerCase().trim();
    return SAFE_BINDING_PROPS.has(p) ? p : null;
  }

  /** Keep only at-rule preludes that are safe to nest verbatim. */
  function sanitizeAtRules(at) {
    if (!Array.isArray(at)) return [];
    return at
      .filter((a) => typeof a === 'string' && /^@(media|supports|container)\b[^{};]*$/.test(a.trim()))
      .map((a) => a.trim());
  }

  function wrapAtRules(ruleCss, at) {
    const list = sanitizeAtRules(at);
    let out = ruleCss;
    for (let i = list.length - 1; i >= 0; i--) out = `${list[i]} { ${out} }`;
    return out;
  }

  function boostSelector(sel) {
    const s = String(sel || '').trim();
    if (!s || s.includes('::')) return null;
    // Strip pseudo-classes like :hover only? No, keep them, just wrap safely in :is(...):not(#_#_)
    if (s === ':root' || s === 'html' || s === 'body') return `${s}:not(#_#_)`;
    return `:is(${s}):not(#_#_)`;
  }

  function buildCssText(siteTokens, selectors, stubbornKeys = null) {
    const entries = Object.entries(siteTokens || {})
      .map(([k, v]) => [sanitizeCssKey(k), sanitizeCssVal(v)])
      .filter(([k, v]) => k && v);

    if (!entries.length) return { docCss: '', shadowCss: '' };

    const decls = entries.map(([k, v]) => `  ${k}: ${v} !important;`).join('\n');
    let docCss = `:root, html, body, :root:not(#_#_), html:not(#_#_), body:not(#_#_) {\n${decls}\n}`;

    if (selectors && typeof selectors === 'object') {
      const byDeclBlock = new Map();
      for (const [sel, keys] of Object.entries(selectors)) {
        if (!sel || !Array.isArray(keys) || !keys.length) continue;
        const boosted = boostSelector(sel);
        if (!boosted) continue;
        const subEntries = keys
          .map((k) => [sanitizeCssKey(k), sanitizeCssVal(siteTokens[k])])
          .filter(([k, v]) => k && v);
        if (!subEntries.length) continue;
        const block = subEntries.map(([k, v]) => `  ${k}: ${v} !important;`).join('\n');
        if (!byDeclBlock.has(block)) byDeclBlock.set(block, []);
        byDeclBlock.get(block).push(boosted);
      }
      for (const [block, sels] of byDeclBlock.entries()) {
        docCss += `\n${sels.join(', ')} {\n${block}\n}`;
      }
    }

    if (stubbornKeys && stubbornKeys.size > 0) {
      const stubbornDecls = [];
      for (const k of stubbornKeys) {
        const sk = sanitizeCssKey(k);
        const sv = sanitizeCssVal(siteTokens[k]);
        if (sk && sv) stubbornDecls.push(`  ${sk}: ${sv} !important;`);
      }
      if (stubbornDecls.length > 0) {
        docCss += `\n:is(html, body, ytd-app, ytd-masthead, #app, #root, main, [dark], [light], [data-theme], *):not(#_#_) {\n${stubbornDecls.join('\n')}\n}`;
      }
    }

    const shadowCss = `:host, :root, :host(:not(#_#_)), :root:not(#_#_) {\n${decls}\n}`;
    return { docCss, shadowCss };
  }

  /**
   * Build the structural bindings sheet once per scan. Every rule points a real
   * page selector at a synthesized `--ntb-*` token, so the live value sheet can
   * re-theme hundreds of hardcoded declarations with a single string update.
   */
  function buildBindingsCss(bindings) {
    const list = Array.isArray(bindings) ? bindings : [];
    if (!list.length) return '';
    const seen = new Set();
    const rules = [];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b || typeof b !== 'object') continue;
      const tokenKey = sanitizeCssKey(b.tokenKey);
      const prop = sanitizeBindingProp(b.property);
      if (!tokenKey || !prop) continue;
      const rawSel = String(b.selector || '').trim();
      if (!rawSel || rawSel.length > 400 || rawSel.includes('::')) continue;
      // The at-rule context is part of the identity: `p { color }` for the base
      // rule and `@media (max-width: 600px) { p { color } }` are different rules
      // and both must survive, or responsive styling silently collapses.
      const atKey = sanitizeAtRules(b.at).join(' ');
      const dedupe = rawSel + '|' + prop + '|' + atKey;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const sel = boostSelector(rawSel);
      if (!sel) continue;
      rules.push(wrapAtRules(`${sel} { ${prop}: var(${tokenKey}) !important; }`, b.at));
    }
    return rules.join('\n');
  }

  let sharedShadowSheet = null;
  const adoptedRoots = new WeakSet();
  let currentSiteTokens = {};
  let currentSelectors = {};
  let currentBindings = [];
  let bindingSig = '';
  let currentMeta = null; // { appliedThemeId, scopeType, scopeKey, mode, isLiveDraft }
  let isPaused = false;
  let stubbornKeys = new Set();
  let lastDiagnostics = { totalInjected: 0, stubbornCount: 0, stubbornKeys: [], verifiedChangedCount: 0 };
  let verifyRaf = 0;

  function getShadowSheet() {
    if (!sharedShadowSheet && typeof CSSStyleSheet !== 'undefined') {
      try {
        sharedShadowSheet = new CSSStyleSheet();
      } catch (_) {
        sharedShadowSheet = null;
      }
    }
    return sharedShadowSheet;
  }

  function adoptIntoShadowRoot(sr) {
    if (!sr || adoptedRoots.has(sr)) return;
    if (sr.host && sr.host.id === INSPECTOR_HOST_ID) return;
    const sheet = getShadowSheet();
    if (!sheet || !Array.isArray(sr.adoptedStyleSheets)) return;
    try {
      if (!sr.adoptedStyleSheets.includes(sheet)) {
        sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, sheet];
      }
      adoptedRoots.add(sr);
    } catch (_) {}
  }

  function adoptShadowRoots(rootNode) {
    const start = rootNode || document.documentElement;
    if (!start || !start.querySelectorAll) return;
    if (start.shadowRoot) adoptIntoShadowRoot(start.shadowRoot);
    const all = start.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      const sr = all[i].shadowRoot;
      if (sr) {
        adoptIntoShadowRoot(sr);
        adoptShadowRoots(sr);
      }
    }
  }

  function ensureBindingsElement() {
    const parent = document.documentElement || document.head;
    if (!parent) return null;
    let el = document.getElementById(BINDINGS_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = BINDINGS_ID;
      el.setAttribute('data-chroma-studio', 'bindings');
      const override = document.getElementById(STYLE_ID);
      if (override && override.parentNode === parent) parent.insertBefore(el, override);
      else parent.appendChild(el);
    }
    return el;
  }

  function bindingsSignature(list) {
    let sum = list.length;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b) continue;
      sum += String(b.selector || '').length + String(b.property || '').length + String(b.tokenKey || '').length;
    }
    const first = list[0] ? list[0].tokenKey : '';
    const last = list[list.length - 1] ? list[list.length - 1].tokenKey : '';
    return `${sum}|${first}|${last}`;
  }

  function applyBindingSheet(bindings) {
    const list = Array.isArray(bindings) ? bindings : [];
    const sig = bindingsSignature(list);
    if (sig === bindingSig) {
      currentBindings = list;
      return;
    }
    bindingSig = sig;
    currentBindings = list;
    const css = buildBindingsCss(list);
    const el = css ? ensureBindingsElement() : document.getElementById(BINDINGS_ID);
    if (el && el.textContent !== css) el.textContent = css;
  }

  function ensureStyleElement() {
    const parent = document.documentElement || document.head;
    if (!parent) return null;
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.setAttribute('data-chroma-studio', 'true');
      parent.appendChild(styleEl);
    } else if (styleEl.parentNode !== parent || parent.lastElementChild !== styleEl) {
      // Keep override style at the very end of documentElement so late page styles never win on source order
      parent.appendChild(styleEl);
    }
    return styleEl;
  }

  function normVal(v) {
    return String(v || '').replace(/\s+/g, ' ').trim();
  }

  function getShellSampleElements() {
    const els = [
      document.documentElement,
      document.body,
      document.querySelector('ytd-app'),
      document.querySelector('ytd-masthead'),
      document.querySelector('#app'),
      document.querySelector('#root'),
      document.querySelector('main'),
      document.querySelector('[dark]'),
      document.querySelector('[light]'),
      document.querySelector('[data-theme]'),
    ].filter(Boolean);
    return [...new Set(els)];
  }

  function verifyAndForceStubbornTokens() {
    const keys = Object.keys(currentSiteTokens);
    if (!keys.length || !document.documentElement) {
      lastDiagnostics = { totalInjected: 0, stubbornCount: 0, stubbornKeys: [], verifiedChangedCount: 0 };
      return lastDiagnostics;
    }

    const shells = getShellSampleElements();
    const styles = shells.map((el) => getComputedStyle(el));
    const nextStubborn = new Set(stubbornKeys);
    let verifiedCount = 0;

    for (const k of keys) {
      const expected = normVal(currentSiteTokens[k]);
      if (!expected) continue;
      let matchedAll = true;
      for (let i = 0; i < styles.length; i++) {
        const got = normVal(styles[i].getPropertyValue(k));
        if (got !== expected) {
          matchedAll = false;
          break;
        }
      }
      if (!matchedAll) {
        nextStubborn.add(k);
      } else {
        verifiedCount++;
      }
    }

    // If new stubborn tokens were discovered, re-emit with forced wildcard cascade
    if (nextStubborn.size > stubbornKeys.size) {
      stubbornKeys = nextStubborn;
      const { docCss } = buildCssText(currentSiteTokens, currentSelectors, stubbornKeys);
      const styleEl = ensureStyleElement();
      if (styleEl && styleEl.textContent !== docCss) {
        styleEl.textContent = docCss;
      }
      // Re-measure after forced cascade
      const postStyles = shells.map((el) => getComputedStyle(el));
      verifiedCount = 0;
      for (const k of keys) {
        const expected = normVal(currentSiteTokens[k]);
        if (postStyles.every((st) => normVal(st.getPropertyValue(k)) === expected)) {
          verifiedCount++;
        }
      }
    }

    lastDiagnostics = {
      totalInjected: keys.length,
      stubbornCount: stubbornKeys.size,
      stubbornKeys: [...stubbornKeys],
      verifiedChangedCount: verifiedCount,
    };
    return lastDiagnostics;
  }

  function applyOverrides(siteTokens, selectors = {}, meta = null, bindings = null) {
    currentSiteTokens = siteTokens && typeof siteTokens === 'object' ? { ...siteTokens } : {};
    currentSelectors = selectors && typeof selectors === 'object' ? { ...selectors } : {};
    if (meta !== undefined) currentMeta = meta;
    // `null` means "bindings unchanged" so a slider drag never rebuilds the
    // structural sheet; an explicit array (even empty) replaces it.
    if (Array.isArray(bindings)) applyBindingSheet(bindings);

    const { docCss, shadowCss } = buildCssText(currentSiteTokens, currentSelectors, stubbornKeys);
    const styleEl = ensureStyleElement();
    if (styleEl) {
      if (styleEl.textContent !== docCss) styleEl.textContent = docCss;
    }

    const sheet = getShadowSheet();
    if (sheet) {
      try {
        sheet.replaceSync(shadowCss);
      } catch (_) {}
    }
    adoptShadowRoots(document.documentElement);

    if (document.body && !verifyRaf) {
      verifyRaf = requestAnimationFrame(() => {
        verifyRaf = 0;
        verifyAndForceStubbornTokens();
      });
    }
  }

  function clearOverrides(keepMeta = false) {
    currentSiteTokens = {};
    currentSelectors = {};
    currentBindings = [];
    bindingSig = '';
    stubbornKeys = new Set();
    lastDiagnostics = { totalInjected: 0, stubbornCount: 0, stubbornKeys: [], verifiedChangedCount: 0 };
    if (!keepMeta) currentMeta = null;
    const styleEl = document.getElementById(STYLE_ID);
    if (styleEl) styleEl.textContent = '';
    // Removing the bindings sheet restores every hardcoded rule to its original
    // value, leaving zero residue on the page.
    const bindingsEl = document.getElementById(BINDINGS_ID);
    if (bindingsEl) bindingsEl.textContent = '';
    const sheet = getShadowSheet();
    if (sheet) {
      try {
        sheet.replaceSync('');
      } catch (_) {}
    }
  }

  function loadAndApplySaved(modeOverride = null) {
    if (!chrome?.storage?.local) return Promise.resolve(null);
    return chrome.storage.local
      .get([STORAGE_KEY])
      .then((res) => {
        const data = res && res[STORAGE_KEY];
        if (!data) {
          clearOverrides();
          return null;
        }
        const host = location.hostname.toLowerCase();
        isPaused = Array.isArray(data.pausedHosts) && data.pausedHosts.includes(host);
        if (isPaused) {
          clearOverrides(true);
          return { paused: true, resolved: null };
        }
        const mode = modeOverride || detectEarlyMode();
        const resolved = resolveThemeForUrl(data, location.href, mode);
        if (!resolved || !resolved.theme) {
          clearOverrides();
          return { paused: false, resolved: null };
        }
        const t = resolved.theme;
        if (t.siteTokens && Object.keys(t.siteTokens).length > 0) {
          applyOverrides(
            t.siteTokens,
            t.selectors || {},
            {
              appliedThemeId: t.id,
              appliedThemeName: t.name,
              scopeType: resolved.scopeType,
              scopeKey: resolved.scopeKey,
              mode: t.mode,
              isLiveDraft: false,
              engineTokens: t.engineTokens || {},
            },
            Array.isArray(t.bindings) ? t.bindings : [],
          );
        } else {
          // Extrapolated theme without pre-baked siteTokens yet: wait for
          // content-main.js at document_idle to project engineTokens onto scanned tokens.
          currentMeta = {
            appliedThemeId: t.id,
            appliedThemeName: t.name,
            scopeType: resolved.scopeType,
            scopeKey: resolved.scopeKey,
            mode: t.mode,
            needsProjection: true,
            engineTokens: t.engineTokens || {},
            links: t.links || {},
            locked: t.locked || [],
          };
        }
        return { paused: false, resolved };
      })
      .catch(() => null);
  }

  // Watch DOM for newly attached shadow roots and protect #chroma-studio-override
  // against frameworks that wipe <head> during hydration.
  let shadowScanPending = false;
  const pendingRoots = new Set();

  function flushShadowAdoption() {
    shadowScanPending = false;
    for (const node of pendingRoots) {
      if (node.isConnected) adoptShadowRoots(node);
    }
    pendingRoots.clear();
    if (Object.keys(currentSiteTokens).length > 0) {
      const styleEl = document.getElementById(STYLE_ID);
      if (!styleEl || (document.documentElement && document.documentElement.lastElementChild !== styleEl)) {
        applyOverrides(currentSiteTokens, currentSelectors, currentMeta);
      }
    }
  }

  const domObserver = new MutationObserver((records) => {
    for (let i = 0; i < records.length; i++) {
      const added = records[i].addedNodes;
      for (let j = 0; j < added.length; j++) {
        const n = added[j];
        if (n.nodeType === 1 && n.id !== INSPECTOR_HOST_ID && n.id !== STYLE_ID) {
          pendingRoots.add(n);
        }
      }
    }
    if (pendingRoots.size > 0 && !shadowScanPending) {
      shadowScanPending = true;
      queueMicrotask(flushShadowAdoption);
    }
  });

  if (document.documentElement) {
    domObserver.observe(document.documentElement, { childList: true, subtree: true });
  } else {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        if (document.documentElement) {
          domObserver.observe(document.documentElement, { childList: true, subtree: true });
        }
      },
      { once: true },
    );
  }

  // Kick off instant FOUC-free injection immediately at document_start
  loadAndApplySaved();

  window.__ChromaInjector = {
    applyOverrides,
    clearOverrides,
    recheckSavedTheme: loadAndApplySaved,
    adoptShadowRoots,
    verifyAndForceStubbornTokens,
    getDiagnostics: () => ({ ...lastDiagnostics }),
    getActiveState: () => ({
      siteTokens: { ...currentSiteTokens },
      selectors: { ...currentSelectors },
      bindings: currentBindings.slice(),
      meta: currentMeta ? { ...currentMeta } : null,
      paused: isPaused,
    }),
    setPausedFlag: (v) => {
      isPaused = Boolean(v);
    },
  };
})();

================================================================================
# FILE: src/content/inspector.js
================================================================================

/**
 * @file inspector.js
 * Responsibility: Isolated Shadow DOM Hover Inspector overlay and Token Usage
 * Map highlighter. Allows hovering over any page element to see its styling
 * CSS color custom properties, clicking to lock & highlight every element on
 * the page sharing a token, and focusing that token in the Studio UI.
 *
 * Public contract:
 * - Exposes `window.__ChromaInspector`:
 *   - `enable(context)` / `disable()` / `isEnabled()`
 *   - `updateContext({ tokens, siteMeta, currentValues })`
 *   - `highlightTokenUsage(tokenKey)` -> number (count of highlighted elements)
 *   - `clearUsageHighlights()`
 *
 * Design notes:
 * - Resolves authored CSS variables *and* synthesized page tokens (hardcoded
 *   stylesheet colours, browser/plain-HTML defaults) through their captured
 *   `bindings`, so hovering works identically on a plain HTML blog.
 * - All overlay UI lives inside a closed/open Shadow Root on `#chroma-inspector-host`
 *   with `pointer-events: none` on the hover box and `pointer-events: auto` only
 *   on the interactive locked HUD card, preventing interference with `elementFromPoint`.
 * - Usage map highlighting renders lightweight fixed overlay boxes via one SVG/div
 *   layer inside `#chroma-inspector-host` rather than mutating page element classes
 *   or inline styles.
 */

(function () {
  'use strict';

  if (window.__ChromaInspector) return;

  const HOST_ID = 'chroma-inspector-host';
  const MSG_PICKED = 'INSPECTOR_TOKEN_PICKED';
  const MSG_CLOSED = 'INSPECTOR_CLOSED';

  const COLOR_PROPS = [
    'color',
    'background',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'outline-color',
    'fill',
    'stroke',
    'caret-color',
    'accent-color',
    'text-decoration-color',
    'box-shadow',
  ];

  let active = false;
  let locked = false;
  let lockedElement = null;
  let selectedTokenKey = null;
  let hostEl = null;
  let shadowRoot = null;
  let hoverBoxEl = null;
  let usageLayerEl = null;
  let hudEl = null;

  let ctx = {
    tokens: [],
    tokenMap: new Map(),
    siteMeta: { nicknames: {}, categories: {}, links: {} },
    currentValues: {},
  };

  function ensureHost() {
    if (hostEl && hostEl.isConnected && shadowRoot) return;
    hostEl = document.getElementById(HOST_ID);
    if (!hostEl) {
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      hostEl.setAttribute('data-chroma-inspector', 'true');
      hostEl.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;pointer-events:none;margin:0;padding:0;';
      (document.documentElement || document.body).appendChild(hostEl);
    }
    shadowRoot = hostEl.shadowRoot || hostEl.attachShadow({ mode: 'open' });
    shadowRoot.innerHTML = `
      <style>
        :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
        .hover-box {
          position: fixed; pointer-events: none; box-sizing: border-box;
          border: 2px solid #0a84ff; border-radius: 4px;
          background: rgba(10, 132, 255, 0.10);
          box-shadow: 0 0 0 1px rgba(255,255,255,0.4);
          transition: top 50ms ease, left 50ms ease, width 50ms ease, height 50ms ease;
          display: none;
        }
        .usage-layer { position: fixed; inset: 0; pointer-events: none; }
        .usage-box {
          position: fixed; box-sizing: border-box; pointer-events: none;
          border: 1.5px dashed #ff375f; border-radius: 3px;
          background: rgba(255, 55, 95, 0.12);
        }
        .hud {
          position: fixed; pointer-events: none; width: 300px; max-width: calc(100vw - 24px);
          background: rgba(28, 28, 31, 0.92);
          backdrop-filter: blur(18px) saturate(1.6);
          -webkit-backdrop-filter: blur(18px) saturate(1.6);
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 14px; padding: 10px 12px;
          color: #f5f5f7; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
          font-size: 12px; line-height: 1.4; display: none;
        }
        .hud.is-locked { pointer-events: auto; border-color: rgba(10, 132, 255, 0.65); }
        .hud-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
        .hud-el { font-family: ui-monospace, Menlo, monospace; font-size: 11px; color: #2997ff; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .hud-badge { font-size: 10px; padding: 2px 7px; border-radius: 999px; background: rgba(255, 55, 95, 0.22); color: #ff8099; border: 1px solid rgba(255, 55, 95, 0.45); white-space: nowrap; }
        .hud-hint { font-size: 10px; color: #97979d; margin-bottom: 6px; }
        .hud-list { display: flex; flex-direction: column; gap: 5px; max-height: 220px; overflow-y: auto; }
        .hud-row {
          display: flex; align-items: center; gap: 8px; width: 100%;
          padding: 6px 7px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);
          background: rgba(255,255,255,0.05); color: #f5f5f7; text-align: left; cursor: pointer;
          font: inherit;
        }
        .hud-row:hover { background: rgba(255,255,255,0.11); }
        .hud-row.is-selected { border-color: #0a84ff; background: rgba(10, 132, 255, 0.18); }
        .swatch { width: 18px; height: 18px; border-radius: 5px; border: 1px solid rgba(255,255,255,0.22); flex: 0 0 auto; }
        .meta { flex: 1; min-width: 0; }
        .name { font-size: 11px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .sub { font-family: ui-monospace, Menlo, monospace; font-size: 10px; color: #b0b0b5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .cat { font-size: 9px; padding: 1px 6px; border-radius: 999px; background: rgba(255,255,255,0.09); color: #d4d4d8; flex: 0 0 auto; }
        .hud-actions { display: flex; gap: 6px; margin-top: 8px; }
        .hud-btn {
          flex: 1; padding: 5px 8px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.14);
          background: rgba(255,255,255,0.08); color: #f5f5f7; font-size: 11px; font-weight: 600; cursor: pointer;
        }
        .hud-btn:hover { background: rgba(255,255,255,0.16); }
        .hud-btn.primary { background: #0071e3; border-color: #0071e3; }
        .empty { font-size: 11px; color: #97979d; padding: 4px 0; }
      </style>
      <div class="usage-layer"></div>
      <div class="hover-box"></div>
      <div class="hud" role="dialog" aria-label="Token inspector"></div>
    `;
    usageLayerEl = shadowRoot.querySelector('.usage-layer');
    hoverBoxEl = shadowRoot.querySelector('.hover-box');
    hudEl = shadowRoot.querySelector('.hud');
  }

  function extractVarRefs(val) {
    const out = [];
    const re = /var\(\s*(--[\w-]+)/g;
    let m;
    while ((m = re.exec(val)) !== null) out.push(m[1]);
    return out;
  }

  function elementTokens(el) {
    if (!el || el.nodeType !== 1) return [];
    const found = new Map(); // varKey -> Set(props)

    const addRef = (key, prop) => {
      if (!ctx.tokenMap.has(key)) return;
      if (!found.has(key)) found.set(key, new Set());
      found.get(key).add(prop);
    };

    // 1. Inline styles on element
    if (el.style) {
      for (const prop of COLOR_PROPS) {
        const val = el.style.getPropertyValue(prop);
        if (val && val.includes('var(--')) {
          extractVarRefs(val).forEach((k) => addRef(k, prop));
        }
      }
    }

    // 2. Same-origin matched CSS rules
    const sheets = Array.from(document.styleSheets || []);
    for (const sheet of sheets) {
      if (sheet.ownerNode && (sheet.ownerNode.id === 'chroma-studio-override' || sheet.ownerNode.id === 'chroma-studio-bindings')) continue;
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        continue;
      }
      if (!rules) continue;
      scanRulesForElement(rules, el, addRef);
    }

    // 2b. Synthesized page tokens whose captured declaration matches this element.
    // This is what makes the inspector work on pages with zero CSS variables.
    if (ctx.tokens.length > 0) {
      for (const tok of ctx.tokens) {
        if (!tok.bindings || !tok.bindings.length) continue;
        for (const b of tok.bindings) {
          if (!b || !b.selector) continue;
          let matched = false;
          try {
            matched = el.matches(b.selector);
          } catch (_) {
            matched = false;
          }
          if (matched) {
            addRef(tok.key, b.property || 'color');
            break;
          }
        }
      }
    }

    // 3. Fallback: match element's computed colors against scanned tokens' `usedOn`
    if (found.size === 0 && ctx.tokens.length > 0) {
      const cs = getComputedStyle(el);
      const elSamples = [
        ['background-color', cs.backgroundColor],
        ['color', cs.color],
        ['border-top-color', cs.borderTopColor],
        ['fill', cs.fill],
        ['stroke', cs.stroke],
      ];
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;visibility:hidden;';
      (document.body || document.documentElement).appendChild(probe);
      try {
        const rootCs = getComputedStyle(document.documentElement);
        for (const [prop, painted] of elSamples) {
          if (!painted || painted === 'none' || painted === 'rgba(0, 0, 0, 0)') continue;
          for (const tok of ctx.tokens) {
            if (found.size >= 8) break;
            const liveVal = ctx.currentValues[tok.key] || rootCs.getPropertyValue(tok.key).trim();
            if (!liveVal) continue;
            probe.style.color = '';
            probe.style.color =
              tok.formatKind === 'rgb-channels'
                ? `rgb(${liveVal})`
                : tok.formatKind === 'hsl-channels'
                  ? `hsl(${liveVal})`
                  : liveVal;
            if (probe.style.color && getComputedStyle(probe).color === painted) {
              addRef(tok.key, prop);
            }
          }
        }
      } finally {
        probe.remove();
      }
    }

    return [...found.entries()].map(([key, props]) => ({
      token: ctx.tokenMap.get(key),
      props: [...props],
    }));
  }

  function scanRulesForElement(rules, el, addRef) {
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (r.type === 1 && r.style && r.selectorText) {
        const cleanSel = r.selectorText.replace(/::[\w-]+/g, '').trim();
        if (!cleanSel) continue;
        let matched = false;
        try {
          matched = el.matches(cleanSel);
        } catch (_) {
          matched = false;
        }
        if (!matched) continue;
        for (const prop of COLOR_PROPS) {
          const val = r.style.getPropertyValue(prop);
          if (val && val.includes('var(--')) {
            extractVarRefs(val).forEach((k) => addRef(k, prop));
          }
        }
      } else if (r.cssRules) {
        scanRulesForElement(r.cssRules, el, addRef);
      }
    }
  }

  function findElementsUsingToken(tokenKey) {
    const matchedEls = new Set();
    const tok = ctx.tokenMap.get(tokenKey);
    const matchingSelectors = new Set();

    // Collect selectors whose rules reference `var(--tokenKey)`
    const walk = (rules) => {
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (r.type === 1 && r.style && r.selectorText) {
          for (let j = 0; j < r.style.length; j++) {
            const p = r.style[j];
            const v = r.style.getPropertyValue(p);
            if (v && v.includes(tokenKey)) {
              r.selectorText.split(',').forEach((s) => {
                const c = s.replace(/::[\w-]+/g, '').trim();
                if (c && !c.includes(':hover')) matchingSelectors.add(c);
              });
              break;
            }
          }
        } else if (r.cssRules) {
          walk(r.cssRules);
        }
      }
    };

    for (const sheet of Array.from(document.styleSheets || [])) {
      if (sheet.ownerNode && (sheet.ownerNode.id === 'chroma-studio-override' || sheet.ownerNode.id === 'chroma-studio-bindings')) continue;
      try {
        if (sheet.cssRules) walk(sheet.cssRules);
      } catch (_) {}
    }

    if (tok && Array.isArray(tok.selectors)) {
      tok.selectors.forEach((s) => {
        if (s && s !== ':root' && s !== 'html' && !s.includes('::')) matchingSelectors.add(s);
      });
    }
    // Synthesized tokens know the exact declarations they came from.
    if (tok && Array.isArray(tok.bindings)) {
      tok.bindings.forEach((b) => {
        if (b && b.selector && !b.selector.includes('::')) matchingSelectors.add(b.selector);
      });
    }

    for (const sel of matchingSelectors) {
      if (matchedEls.size >= 400) break;
      try {
        const nodes = document.querySelectorAll(sel);
        for (let i = 0; i < nodes.length && matchedEls.size < 400; i++) {
          if (nodes[i].id !== HOST_ID) matchedEls.add(nodes[i]);
        }
      } catch (_) {}
    }

    // Also include elements with inline var() usage
    try {
      const inlineMatches = document.querySelectorAll(`[style*="${tokenKey}"]`);
      for (let i = 0; i < inlineMatches.length && matchedEls.size < 400; i++) {
        matchedEls.add(inlineMatches[i]);
      }
    } catch (_) {}

    return [...matchedEls];
  }

  function highlightTokenUsage(tokenKey) {
    ensureHost();
    clearUsageHighlights();
    selectedTokenKey = tokenKey;
    const nodes = findElementsUsingToken(tokenKey);
    const frag = document.createDocumentFragment();
    let visibleCount = 0;
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      visibleCount++;
      if (visibleCount <= 250) {
        const box = document.createElement('div');
        box.className = 'usage-box';
        box.style.left = r.left + 'px';
        box.style.top = r.top + 'px';
        box.style.width = r.width + 'px';
        box.style.height = r.height + 'px';
        frag.appendChild(box);
      }
    }
    usageLayerEl.appendChild(frag);
    return nodes.length;
  }

  function clearUsageHighlights() {
    if (usageLayerEl) usageLayerEl.innerHTML = '';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function formatElementLabel(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (el.classList && el.classList.length) s += '.' + [...el.classList].slice(0, 2).join('.');
    return s;
  }

  function renderHud(el, items, clientX, clientY, usageCount = null) {
    ensureHost();
    const r = el.getBoundingClientRect();
    hoverBoxEl.style.display = 'block';
    hoverBoxEl.style.left = r.left + 'px';
    hoverBoxEl.style.top = r.top + 'px';
    hoverBoxEl.style.width = r.width + 'px';
    hoverBoxEl.style.height = r.height + 'px';

    hudEl.classList.toggle('is-locked', locked);
    const badgeHtml =
      usageCount != null ? `<span class="hud-badge">Used on ${usageCount} element${usageCount === 1 ? '' : 's'}</span>` : '';

    const rowsHtml = items.length
      ? items
          .map(({ token, props }) => {
            const nick = (ctx.siteMeta.nicknames && ctx.siteMeta.nicknames[token.key]) || '';
            const cat = (ctx.siteMeta.categories && ctx.siteMeta.categories[token.key]) || token.category || 'Token';
            const liveVal = ctx.currentValues[token.key] || token.computedValue || token.rawValue;
            const swatchBg =
              token.formatKind === 'rgb-channels'
                ? `rgb(${liveVal})`
                : token.formatKind === 'hsl-channels'
                  ? `hsl(${liveVal})`
                  : liveVal;
            const isSel = selectedTokenKey === token.key;
            return `<button type="button" class="hud-row ${isSel ? 'is-selected' : ''}" data-pick-token="${escapeHtml(token.key)}">
              <span class="swatch" style="background:${escapeHtml(swatchBg)}"></span>
              <span class="meta">
                <div class="name">${escapeHtml(nick || token.key)}</div>
                <div class="sub">${escapeHtml(token.key)} · ${escapeHtml(props.join(', '))}</div>
              </span>
              <span class="cat">${escapeHtml(cat)}</span>
            </button>`;
          })
          .join('')
      : `<div class="empty">No themed colour could be matched to this element.</div>`;

    const actionsHtml = locked
      ? `<div class="hud-actions">
          <button type="button" class="hud-btn" data-hud-act="unlock">Resume hover</button>
          <button type="button" class="hud-btn primary" data-hud-act="exit">Done (Esc)</button>
        </div>`
      : '';

    hudEl.innerHTML = `
      <div class="hud-head">
        <span class="hud-el">${escapeHtml(formatElementLabel(el))}</span>
        ${badgeHtml}
      </div>
      <div class="hud-hint">${locked ? 'Click a token row to map all elements & focus in studio' : 'Click element to lock & map usage · Esc to exit'}</div>
      <div class="hud-list">${rowsHtml}</div>
      ${actionsHtml}
    `;
    hudEl.style.display = 'block';

    // Position HUD smartly within viewport
    const hw = hudEl.offsetWidth || 300;
    const hh = hudEl.offsetHeight || 160;
    let left = (clientX != null ? clientX : r.right) + 14;
    let top = (clientY != null ? clientY : r.top) + 14;
    if (left + hw > window.innerWidth - 12) left = Math.max(12, (clientX != null ? clientX : r.left) - hw - 14);
    if (top + hh > window.innerHeight - 12) top = Math.max(12, window.innerHeight - hh - 12);
    hudEl.style.left = left + 'px';
    hudEl.style.top = top + 'px';
  }

  function pickToken(tokenKey, el, items, clientX, clientY) {
    selectedTokenKey = tokenKey;
    const count = highlightTokenUsage(tokenKey);
    renderHud(el, items, clientX, clientY, count);
    try {
      chrome.runtime.sendMessage({
        type: MSG_PICKED,
        tokenKey,
        usageCount: count,
      });
    } catch (_) {}
  }

  function onMouseMove(e) {
    if (!active || locked) return;
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target.id === HOST_ID || target.closest?.('#' + HOST_ID)) return;
    const items = elementTokens(target);
    renderHud(target, items, e.clientX, e.clientY, null);
  }

  function onClick(e) {
    if (!active) return;
    // Allow clicks inside locked HUD buttons/rows
    if (hostEl && e.composedPath().includes(hudEl)) {
      const btn = e.composedPath().find((n) => n && n.dataset && (n.dataset.pickToken || n.dataset.hudAct));
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        if (btn.dataset.hudAct === 'unlock') {
          locked = false;
          lockedElement = null;
          selectedTokenKey = null;
          clearUsageHighlights();
          hudEl.classList.remove('is-locked');
          return;
        }
        if (btn.dataset.hudAct === 'exit') {
          disable();
          return;
        }
        if (btn.dataset.pickToken && lockedElement) {
          const items = elementTokens(lockedElement);
          pickToken(btn.dataset.pickToken, lockedElement, items, e.clientX, e.clientY);
        }
      }
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target.id === HOST_ID) return;
    locked = true;
    lockedElement = target;
    const items = elementTokens(target);
    if (items.length > 0) {
      pickToken(items[0].token.key, target, items, e.clientX, e.clientY);
    } else {
      clearUsageHighlights();
      renderHud(target, items, e.clientX, e.clientY, 0);
    }
  }

  function onKeyDown(e) {
    if (active && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      disable();
    }
  }

  function updateContext(nextCtx) {
    if (nextCtx.tokens) {
      ctx.tokens = nextCtx.tokens;
      ctx.tokenMap = new Map(nextCtx.tokens.map((t) => [t.key, t]));
    }
    if (nextCtx.siteMeta) ctx.siteMeta = nextCtx.siteMeta;
    if (nextCtx.currentValues) ctx.currentValues = nextCtx.currentValues;
  }

  function enable(nextCtx = {}) {
    updateContext(nextCtx);
    ensureHost();
    if (!active) {
      active = true;
      locked = false;
      lockedElement = null;
      document.addEventListener('mousemove', onMouseMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKeyDown, true);
    }
    return true;
  }

  function disable() {
    if (!active) return false;
    active = false;
    locked = false;
    lockedElement = null;
    selectedTokenKey = null;
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    clearUsageHighlights();
    if (hoverBoxEl) hoverBoxEl.style.display = 'none';
    if (hudEl) hudEl.style.display = 'none';
    try {
      chrome.runtime.sendMessage({ type: MSG_CLOSED });
    } catch (_) {}
    return false;
  }

  window.__ChromaInspector = {
    enable,
    disable,
    isEnabled: () => active,
    updateContext,
    highlightTokenUsage,
    clearUsageHighlights,
  };
})();

================================================================================
# FILE: src/content/scanner.js
================================================================================

/**
 * @file scanner.js
 * Responsibility: Universal color capture for any website. Three passes feed one
 * token list:
 *
 *   A. CSS custom properties (`--*`) across same-origin stylesheets,
 *      CORS-protected external CDN stylesheets (fetched via the background
 *      worker), open Shadow DOM roots, and inline style declarations.
 *   B. Hardcoded stylesheet colors (`body { background: #fff }`, `a { color:
 *      #0366d6 }`, `border-color: rgba(0,0,0,.1)`, `fill: #f00`) grouped into
 *      synthesized tokens such as `--ntb-bg-ffffff` with the exact declaring
 *      selectors kept as injection `bindings`.
 *   C. Browser/plain-HTML defaults and inherited colors, captured as stable
 *      `--ntb-base-*` tokens so a zero-variable page (personal blog, `github.io`,
 *      Hacker News) is still fully themed.
 *
 * Public contract:
 * - Exposes `window.__ChromaScanner`:
 *   - `scanPageTokens()` -> Promise<{ tokens, siteMode, scannedSheets, externalSheets }>
 *   - `detectSiteMode()` -> 'light' | 'dark'
 * - Token shape is unchanged for real variables (`key`, `rawValue`,
 *   `computedValue`, `formatKind`, `aliasTarget`, `originalOklch`, `selectors`,
 *   `usedOn`) plus optional `sourceType` (`hardcoded` | `base-html`),
 *   `virtualCategory`, and `bindings: [{ selector, property, at }]`.
 * - Invariant: Zero hardcoded cap on real CSS-variable token count.
 * - Invariant: Temporarily disables active overrides only synchronously inside
 *   the measurement `try/finally` block so `originalOklch` always reflects the
 *   site's true un-themed colors with zero visual flicker.
 *
 * Design notes:
 * - Uses one reusable hidden offscreen probe element with `colorScheme` synced
 *   to the declaring element so `light-dark()`, `color-mix()`, and `var()`
 *   chains resolve accurately to live RGBA + OKLCH including alpha.
 * - Uses a fault-tolerant CSS brace/string/comment tokenizer rather than naive
 *   regexes so nested `@media` / `@layer` / `@supports` blocks parse reliably.
 */

(function () {
  'use strict';

  if (window.__ChromaScanner) return;

  const MSG_FETCH_CSS = 'CS_FETCH_CSS';
  const OVERRIDE_STYLE_ID = 'chroma-studio-override';
  const BINDINGS_STYLE_ID = 'chroma-studio-bindings';
  const INSPECTOR_HOST_ID = 'chroma-inspector-host';

  // Safety valves so a giant design system can never freeze the page or blow up
  // the message/storage payload. Real-world pages need far fewer than these.
  const MAX_VIRTUAL_TOKENS = 200;
  const MAX_HARDCODED_VALUES = 400;
  const MAX_BINDINGS_PER_TOKEN = 64;
  const MAX_SELECTORS_PER_TOKEN = 40;
  // Keeps the message/storage payload bounded on very large design systems.
  const MAX_TOTAL_BINDINGS = 900;

  // ---- Color math (local copy for classic content-script isolation) ----
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const srgbInv = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

  function rgbToOklch(r, g, b, a = 1) {
    const lr = srgbInv(r / 255);
    const lg = srgbInv(g / 255);
    const lb = srgbInv(b / 255);
    const l_ = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
    const m_ = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
    const s_ = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
    const l3 = Math.cbrt(l_);
    const m3 = Math.cbrt(m_);
    const s3 = Math.cbrt(s_);
    const l = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3;
    const okA = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3;
    const okB = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3;
    let h = (Math.atan2(okB, okA) * 180) / Math.PI;
    if (h < 0) h += 360;
    return {
      l: Math.round(clamp(l, 0, 1) * 10000) / 10000,
      c: Math.round(Math.max(0, Math.sqrt(okA * okA + okB * okB)) * 10000) / 10000,
      h: Math.round(h * 10) / 10,
      a: Math.round(clamp(a, 0, 1) * 1000) / 1000,
    };
  }

  function parseComputedCssColor(str) {
    if (!str || typeof str !== 'string') return null;
    const s = str.trim();
    const rgbMatch = /^rgba?\((.+)\)$/i.exec(s);
    if (rgbMatch) {
      const [main, slash] = rgbMatch[1].split('/');
      const nums = main.trim().split(/[\s,]+/).filter(Boolean);
      if (nums.length >= 3) {
        const r = parseFloat(nums[0]);
        const g = parseFloat(nums[1]);
        const b = parseFloat(nums[2]);
        const aRaw = slash != null ? slash.trim() : nums[3];
        const a = aRaw != null ? (aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw)) : 1;
        if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
      }
    }
    const srgbMatch = /^color\(\s*srgb\s+([^)]+)\)$/i.exec(s);
    if (srgbMatch) {
      const [main, slash] = srgbMatch[1].split('/');
      const nums = main.trim().split(/\s+/);
      if (nums.length >= 3) {
        const r = clamp(parseFloat(nums[0]) * 255, 0, 255);
        const g = clamp(parseFloat(nums[1]) * 255, 0, 255);
        const b = clamp(parseFloat(nums[2]) * 255, 0, 255);
        const a = slash != null ? parseFloat(slash) : 1;
        if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
      }
    }
    return null;
  }

  function srgbLuminance({ r, g, b }) {
    const f = (v) => {
      const n = v / 255;
      return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }

  function detectSiteMode() {
    const styleEls = [OVERRIDE_STYLE_ID, BINDINGS_STYLE_ID]
      .map((id) => document.getElementById(id))
      .filter(Boolean);
    const prevDisabled = styleEls.map((el) => el.disabled);
    styleEls.forEach((el) => {
      el.disabled = true;
    });

    try {
      const targets = [document.body, document.documentElement].filter(Boolean);
      for (const el of targets) {
        const cs = getComputedStyle(el);
        const bg = parseComputedCssColor(cs.backgroundColor);
        if (bg && bg.a > 0.15) {
          return srgbLuminance(bg) >= 0.35 ? 'light' : 'dark';
        }
      }
      // Fallback: inspect text color luminance (dark text -> light page, light text -> dark page)
      if (document.body) {
        const fg = parseComputedCssColor(getComputedStyle(document.body).color);
        if (fg && fg.a > 0.2) {
          return srgbLuminance(fg) >= 0.45 ? 'dark' : 'light';
        }
      }
      // Fallback: explicit HTML theme attributes & color-scheme
      const html = document.documentElement;
      if (html) {
        if (html.hasAttribute('dark')) return 'dark';
        const attr = (
          html.getAttribute('data-color-mode') ||
          html.getAttribute('data-theme') ||
          html.getAttribute('data-bs-theme') ||
          ''
        ).toLowerCase();
        if (attr === 'dark' || attr === 'night') return 'dark';
        if (attr === 'light' || attr === 'day') return 'light';
        const csScheme = (getComputedStyle(html).colorScheme || '').toLowerCase();
        if (csScheme === 'dark') return 'dark';
        if (csScheme === 'light') return 'light';
      }
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } finally {
      styleEls.forEach((el, i) => {
        el.disabled = prevDisabled[i];
      });
    }
  }

  // ---- Fault-tolerant CSS parser for cross-origin text & inline styles ----
  function stripCssComments(css) {
    let out = '';
    let i = 0;
    const n = css.length;
    while (i < n) {
      const ch = css[i];
      if (ch === '"' || ch === "'") {
        const q = ch;
        out += ch;
        i++;
        while (i < n) {
          out += css[i];
          if (css[i] === '\\' && i + 1 < n) {
            out += css[i + 1];
            i += 2;
            continue;
          }
          if (css[i] === q) {
            i++;
            break;
          }
          i++;
        }
      } else if (ch === '/' && css[i + 1] === '*') {
        i += 2;
        while (i < n && !(css[i] === '*' && css[i + 1] === '/')) i++;
        i += 2;
      } else {
        out += ch;
        i++;
      }
    }
    return out;
  }

  function splitDeclarations(blockBody) {
    const decls = [];
    let cur = '';
    let depth = 0;
    let quote = null;
    for (let i = 0; i < blockBody.length; i++) {
      const ch = blockBody[i];
      if (quote) {
        cur += ch;
        if (ch === '\\' && i + 1 < blockBody.length) {
          cur += blockBody[i + 1];
          i++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')' && depth > 0) depth--;
      if (ch === ';' && depth === 0) {
        if (cur.trim()) decls.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) decls.push(cur.trim());
    return decls;
  }

  function extractVarRefs(val) {
    const refs = [];
    const re = /var\(\s*(--[\w-]+)/g;
    let m;
    while ((m = re.exec(val)) !== null) refs.push(m[1]);
    return refs;
  }

  function parseCssTextIntoMap(cssText, candidates, usageMap, hardcoded = null) {
    const clean = stripCssComments(cssText);
    const n = clean.length;
    let i = 0;
    const stack = []; // { header: string, isAt: boolean, skip: boolean, declBuf: string }

    const flushDecls = (selector, body, atStack) => {
      if (!body || !selector) return;
      const decls = splitDeclarations(body);
      for (const d of decls) {
        const colon = d.indexOf(':');
        if (colon === -1) continue;
        const prop = d.slice(0, colon).trim();
        const val = d.slice(colon + 1).trim();
        if (!prop || !val) continue;
        if (prop.startsWith('--')) {
          recordCandidate(candidates, prop, val, selector);
        } else if (val.includes('var(--')) {
          const refs = extractVarRefs(val);
          for (const ref of refs) {
            if (!usageMap.has(ref)) usageMap.set(ref, new Set());
            usageMap.get(ref).add(prop.toLowerCase());
          }
        } else {
          recordHardcoded(hardcoded, selector, prop, val, atStack);
        }
      }
    };

    let buf = '';
    let quote = null;
    while (i < n) {
      const ch = clean[i];
      if (quote) {
        buf += ch;
        if (ch === '\\' && i + 1 < n) {
          buf += clean[i + 1];
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        buf += ch;
        i++;
        continue;
      }
      if (ch === '{') {
        const header = buf.trim();
        buf = '';
        const isAt = header.startsWith('@');
        const skip = /^@(keyframes|-webkit-keyframes|font-face|page|property)\b/i.test(header);
        stack.push({ header, isAt, skip, declBuf: '' });
      } else if (ch === '}') {
        const frame = stack.pop();
        const body = (frame ? frame.declBuf : '') + buf;
        buf = '';
        if (frame && !frame.skip && !frame.isAt) {
          // Find effective selector (if CSS nesting is used, combine parent non-@ selectors)
          const outerSel = stack
            .filter((s) => !s.isAt && s.header)
            .map((s) => s.header)
            .join(' ');
          const effectiveSel = outerSel ? `${outerSel} ${frame.header}` : frame.header;
          const atStack = stack
            .filter((s) => s.isAt && !s.skip && s.header)
            .map((s) => atRuleFromHeader(s.header))
            .filter(Boolean);
          flushDecls(effectiveSel, body, atStack);
        }
      } else if (ch === ';' && stack.length > 0) {
        const top = stack[stack.length - 1];
        if (!top.skip && !top.isAt) {
          top.declBuf += buf + ';';
        }
        buf = '';
      } else {
        buf += ch;
      }
      i++;
    }
  }

  function recordCandidate(candidates, key, rawValue, selector) {
    if (!key || !key.startsWith('--')) return;
    if (!candidates.has(key)) {
      candidates.set(key, {
        key,
        rawValues: [],
        selectors: new Set(),
      });
    }
    const entry = candidates.get(key);
    if (rawValue && !entry.rawValues.includes(rawValue)) entry.rawValues.push(rawValue);
    if (selector) {
      // Split comma-separated selectors cleanly, keeping reasonable length
      selector.split(',').forEach((s) => {
        const trimmed = s.trim();
        if (trimmed && trimmed.length <= 240) entry.selectors.add(trimmed);
      });
    }
  }

  /**
   * Walk a live CSSRuleList. `hardcoded` is `null` inside Shadow DOM roots,
   * because a shadow-tree selector re-emitted into the document sheet would match
   * the wrong elements (or nothing at all).
   */
  function walkCssRuleList(rules, candidates, usageMap, hardcoded = null, atStack = []) {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (r.type === 1 && r.style) {
        // CSSStyleRule
        const sel = r.selectorText || ':root';
        const st = r.style;
        for (let j = 0; j < st.length; j++) {
          const prop = st[j];
          const val = st.getPropertyValue(prop).trim();
          if (!val) continue;
          if (prop.startsWith('--')) {
            recordCandidate(candidates, prop, val, sel);
          } else if (val.includes('var(--')) {
            for (const ref of extractVarRefs(val)) {
              if (!usageMap.has(ref)) usageMap.set(ref, new Set());
              usageMap.get(ref).add(prop.toLowerCase());
            }
          } else {
            recordHardcoded(hardcoded, sel, prop, val, atStack);
          }
        }
      } else if (r.cssRules) {
        // @media, @supports, @layer, @container, etc.
        const at = atRuleForRule(r);
        walkCssRuleList(r.cssRules, candidates, usageMap, hardcoded, at ? [...atStack, at] : atStack);
      }
    }
  }

  // ---- Color filtering & format detection ----
  const RE_VAR_REF = /^var\(\s*(--[\w-]+)(?:\s*,[\s\S]+)?\)$/;
  const RE_RGB_CHANNELS = /^\s*(\d{1,3}(?:\.\d+)?)\s*(?:,|\s)\s*(\d{1,3}(?:\.\d+)?)\s*(?:,|\s)\s*(\d{1,3}(?:\.\d+)?)(?:\s*\/\s*[\d.%]+)?\s*$/;
  const RE_HSL_CHANNELS = /^\s*(-?\d+(?:\.\d+)?(?:deg|rad|turn)?)\s*(?:,|\s)\s*(\d+(?:\.\d+)?)%\s*(?:,|\s)\s*(\d+(?:\.\d+)?)%(?:\s*\/\s*[\d.%]+)?\s*$/;
  const RE_DISQUALIFY = /(gradient\(|url\(|px\b|rem\b|em\b|vh\b|vw\b|vmin\b|vmax\b|ch\b|ex\b|ms\b|\d+s\b|calc\(|clamp\(|min\(|max\(|cubic-bezier|steps\(|^\s*["']|^\s*\d+(\.\d+)?\s*$)/i;

  function detectFormatKind(rawValue, usedOn) {
    const v = String(rawValue || '').trim();
    if (!v) return null;
    if (/^(none|inherit|initial|unset|revert|revert-layer|auto|normal|currentcolor)$/i.test(v)) return null;

    const varMatch = RE_VAR_REF.exec(v);
    if (varMatch) return { formatKind: 'var-ref', aliasTarget: varMatch[1] };

    // Reject multi-part values like box-shadows ("0 2px 4px rgba(...)") or borders ("1px solid #000")
    if (RE_DISQUALIFY.test(v)) return null;

    const hslMatch = RE_HSL_CHANNELS.exec(v);
    if (hslMatch) {
      const sat = parseFloat(hslMatch[2]);
      const lit = parseFloat(hslMatch[3]);
      if (sat >= 0 && sat <= 100 && lit >= 0 && lit <= 100) {
        return { formatKind: 'hsl-channels', aliasTarget: null };
      }
    }

    const rgbMatch = RE_RGB_CHANNELS.exec(v);
    if (rgbMatch) {
      const r = parseFloat(rgbMatch[1]);
      const g = parseFloat(rgbMatch[2]);
      const b = parseFloat(rgbMatch[3]);
      const nonColorProps = ['padding', 'margin', 'gap', 'grid', 'flex', 'z-index', 'font-weight', 'line-height', 'scale', 'aspect'];
      const usedNonColor = (usedOn || []).length > 0 && (usedOn || []).every((p) => nonColorProps.some((nc) => p.includes(nc)));
      if (!usedNonColor && r <= 255 && g <= 255 && b <= 255) {
        return { formatKind: 'rgb-channels', aliasTarget: null };
      }
      return null;
    }

    // Standard color expression (must not have whitespace outside parentheses unless simple color-mix / light-dark)
    if (
      v.startsWith('#') ||
      /^(rgb|rgba|hsl|hsla|oklch|oklab|lch|lab|hwb|color|color-mix|light-dark)\(/i.test(v) ||
      /^[a-z]{3,24}$/i.test(v)
    ) {
      return { formatKind: 'color', aliasTarget: null };
    }

    // Also allow CSS var() wrapped expressions like `rgb(var(--x))` or `rgba(var(--x), 0.5)`?
    // Those reference another variable; if a token is itself `rgba(var(--base), 0.2)`,
    // probe it as `'color'`!
    if (/^(rgb|rgba|hsl|hsla|oklch|color-mix|light-dark)\(/i.test(v)) {
      return { formatKind: 'color', aliasTarget: null };
    }

    return null;
  }

  // ---- Virtual page tokens (hardcoded CSS colors + browser/HTML defaults) ----

  /** Map an at-rule block header (`@media (min-width: 40em)`) to a nestable prelude. */
  function atRuleFromHeader(header) {
    const h = String(header || '').trim();
    if (/^@(media|supports|container)\b/i.test(h)) return h.replace(/;\s*$/, '');
    return null;
  }

  /** Same, for a live CSSRule (`CSSMediaRule` etc.) instance. */
  function atRuleForRule(r) {
    if (!r) return null;
    const name = r.constructor ? r.constructor.name : '';
    const condition = typeof r.conditionText === 'string' ? r.conditionText.trim() : '';
    if (!condition) return null;
    if (name === 'CSSMediaRule') return `@media ${condition}`;
    if (name === 'CSSSupportsRule') return `@supports ${condition}`;
    if (name === 'CSSContainerRule') return `@container ${condition}`;
    return null;
  }

  const LONGHAND_COLOR_PROPS = new Set([
    'color',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'border-block-color',
    'border-inline-color',
    'outline-color',
    'fill',
    'stroke',
    'caret-color',
    'text-decoration-color',
    '-webkit-text-fill-color',
    'accent-color',
  ]);

  // Shorthands are mapped to their color longhand so injection can never widen a
  // border or add a background image: only the colour component is re-pointed.
  const SHORTHAND_COLOR_PROPS = {
    background: 'background-color',
    border: 'border-color',
    'border-top': 'border-top-color',
    'border-right': 'border-right-color',
    'border-bottom': 'border-bottom-color',
    'border-left': 'border-left-color',
    'border-block': 'border-block-color',
    'border-inline': 'border-inline-color',
    outline: 'outline-color',
  };

  const RE_COLOR_START = /^(#[0-9a-f]{3,8}$|#[0-9a-f]{3,8}\b)/i;
  const RE_COLOR_FUNCTION = /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
  const RE_NAMED_COLOR = /^[a-z]{3,24}$/i;
  const RE_SKIP_COLOR_VALUE = /^(none|inherit|initial|unset|revert|revert-layer|auto|currentcolor|transparent)$/i;
  const RE_FETCHY_VALUE = /(gradient\(|url\(|image-set\(|var\()/i;

  // Selector cues: a hardcoded `#fff` used on `pre` is a well, on `a` is a link.
  const RE_SEL_CONTROL = /(^|[\s,>+~(])(button|input|textarea|select|option|fieldset)\b/i;
  const RE_SEL_WELL = /(^|[\s,>+~(])(pre|code|kbd|samp|tt|blockquote|thead|th)\b|(^|[.#:[=~|"'\s-])(code|pre|well|terminal|monospace|quote|kbd)/i;
  const RE_SEL_LINK = /(^|[\s,>+~(])a(?=[\s,.:#[>+~]|$)|:(link|visited|any-link)\b|(^|[.#:[=~|"'\s-])(link|anchor|href)/i;
  const RE_SEL_MUTED = /(^|[\s,>+~(])(small|figcaption|time|caption|sub|sup)\b|(^|[.#:[=~|"'\s-])(muted|secondary|subtle|tertiary|dim|disabled|placeholder|hint)/i;
  const RE_SEL_MEDIA = /(^|[\s,>+~(])(img|picture|video|canvas|iframe|svg|object|embed)\b/i;

  const BUCKET_CATEGORY = {
    bg: 'Surfaces',
    well: 'Surfaces',
    text: 'Text',
    muted: 'Text',
    link: 'Accent',
    border: 'Borders',
    accent: 'Accent',
    'control-bg': 'Actions',
    'control-text': 'Actions',
  };

  function normalizeColorProperty(prop) {
    const p = String(prop || '').toLowerCase();
    if (LONGHAND_COLOR_PROPS.has(p)) return p;
    return SHORTHAND_COLOR_PROPS[p] || null;
  }

  function bucketForBinding(property, selector) {
    const p = String(property || '').toLowerCase();
    const sel = String(selector || '');
    if (p.startsWith('border') || p === 'outline-color' || p === 'stroke' || p === 'accent-color') return 'border';
    if (p === 'fill') return 'accent';
    if (p === 'color' || p === 'caret-color' || p === 'text-decoration-color' || p === '-webkit-text-fill-color') {
      if (RE_SEL_LINK.test(sel)) return 'link';
      if (RE_SEL_CONTROL.test(sel)) return 'control-text';
      if (RE_SEL_MUTED.test(sel)) return 'muted';
      return 'text';
    }
    if (p.startsWith('background')) {
      if (RE_SEL_WELL.test(sel)) return 'well';
      if (RE_SEL_CONTROL.test(sel)) return 'control-bg';
      return 'bg';
    }
    return 'bg';
  }

  function familyOfProperty(property) {
    const p = String(property || '').toLowerCase();
    if (p.startsWith('border') || p === 'outline-color' || p === 'stroke') return 'border';
    if (p === 'color' || p === 'caret-color' || p === 'text-decoration-color' || p === '-webkit-text-fill-color') {
      return 'text';
    }
    return 'bg';
  }

  const BORDER_SIDE_PROPS = ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'];

  /**
   * A `border: 1px solid #e1e4e8` declaration expands into four longhands in the
   * CSSOM. When one token owns all four sides on the same selector, collapse them
   * back into a single `border-color` rule so border-heavy sites stay inside the
   * binding budget instead of spending 4 rules per declaration.
   */
  function collapseBorderSides(bindings) {
    if (!Array.isArray(bindings) || bindings.length < 4) return bindings || [];
    const sideSet = new Set(BORDER_SIDE_PROPS);
    const keyOf = (b) => b.selector + '||' + (b.at || []).join(' ');
    const sidesByGroup = new Map();
    for (const b of bindings) {
      if (!sideSet.has(b.property)) continue;
      const g = keyOf(b);
      if (!sidesByGroup.has(g)) sidesByGroup.set(g, new Set());
      sidesByGroup.get(g).add(b.property);
    }
    const emitted = new Set();
    const out = [];
    for (const b of bindings) {
      if (!sideSet.has(b.property)) {
        out.push(b);
        continue;
      }
      const g = keyOf(b);
      if (emitted.has(g)) continue;
      emitted.add(g);
      const sides = sidesByGroup.get(g);
      if (sides && sides.size === BORDER_SIDE_PROPS.length) {
        out.push({ selector: b.selector, property: 'border-color', at: b.at });
      } else {
        for (const bb of bindings) {
          if (sideSet.has(bb.property) && keyOf(bb) === g) out.push(bb);
        }
      }
    }
    return out;
  }

  const hex2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');

  function serializeRgba(rgba) {
    const r = clamp(rgba.r, 0, 255);
    const g = clamp(rgba.g, 0, 255);
    const b = clamp(rgba.b, 0, 255);
    const a = rgba.a == null ? 1 : clamp(rgba.a, 0, 1);
    if (a >= 0.999) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`;
  }

  function virtualTokenKey(bucket, rgba) {
    const a = rgba.a == null ? 1 : clamp(rgba.a, 0, 1);
    const suffix = a < 0.999 ? `-a${Math.max(1, Math.round(a * 100))}` : '';
    return `--ntb-${bucket}-${hex2(rgba.r)}${hex2(rgba.g)}${hex2(rgba.b)}${suffix}`;
  }

  function colorKeyOf(ok) {
    if (!ok) return '';
    const a = ok.a == null ? 1 : ok.a;
    return `${ok.l.toFixed(3)}_${ok.c.toFixed(3)}_${ok.h.toFixed(0)}_${a.toFixed(2)}`;
  }

  /**
   * Record one hardcoded color declaration for Pass B. Values that reference other
   * variables, images, gradients or multi-part shorthands are rejected here so the
   * CSS never has to be second-guessed at injection time.
   */
  function recordHardcoded(hardcoded, selector, prop, rawValue, atStack) {
    if (!hardcoded) return;
    const longhand = normalizeColorProperty(prop);
    if (!longhand) return;
    const value = String(rawValue || '').trim();
    if (!value || RE_SKIP_COLOR_VALUE.test(value) || RE_FETCHY_VALUE.test(value)) return;
    if (String(selector || '').length > 400) return;
    const isShorthand = String(prop).toLowerCase() !== longhand;
    if (isShorthand && !RE_COLOR_START.test(value) && !RE_COLOR_FUNCTION.test(value) && !RE_NAMED_COLOR.test(value)) {
      return;
    }
    const key = value.toLowerCase().replace(/\s+/g, ' ');
    let entry = hardcoded.get(key);
    if (!entry) {
      if (hardcoded.size >= MAX_HARDCODED_VALUES) return;
      entry = { rawValue: value, binds: [] };
      hardcoded.set(key, entry);
    }
    if (entry.binds.length >= 96) return;
    const at = Array.isArray(atStack) ? atStack.filter(Boolean) : [];
    const atKey = at.join(' ');
    for (const b of entry.binds) {
      if (b.selector === selector && b.property === longhand && b.at.join(' ') === atKey) return;
    }
    entry.binds.push({ selector, property: longhand, at });
  }

  // Active baseline roles. Each is only registered when the page genuinely paints
  // it from a browser default or an uncovered inherited value.
  const BASE_HTML_ROLES = [
    { role: 'bg', category: 'Surfaces', property: 'background-color', samples: ['html', 'body'], bind: ['html', 'body'] },
    {
      role: 'surface',
      category: 'Surfaces',
      property: 'background-color',
      samples: ['article', 'main', 'aside', 'header', 'footer', 'nav', 'section'],
      bind: ['article', 'main', 'aside', 'header', 'footer', 'nav', 'section'],
    },
    {
      role: 'surface-well',
      category: 'Surfaces',
      property: 'background-color',
      samples: ['pre', 'code', 'kbd', 'blockquote', 'thead'],
      bind: ['pre', 'code', 'kbd', 'samp', 'blockquote', 'thead'],
    },
    {
      role: 'text',
      category: 'Text',
      property: 'color',
      samples: ['body', 'p', 'li', 'td', 'dd'],
      bind: ['html', 'body', 'p', 'li', 'dd', 'dt', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
    },
    { role: 'text-muted', category: 'Text', property: 'color', samples: ['small', 'figcaption', 'time', 'caption'], bind: ['small', 'figcaption', 'time', 'caption'] },
    { role: 'link', category: 'Accent', property: 'color', samples: ['a'], bind: ['a', 'a:link', 'a:visited'] },
    {
      role: 'border',
      category: 'Borders',
      property: 'border-color',
      samples: ['hr', 'table', 'th', 'td', 'blockquote', 'pre', 'input', 'textarea', 'select'],
      bind: ['hr', 'table', 'th', 'td', 'blockquote', 'pre', 'input', 'textarea', 'select'],
    },
    { role: 'control-bg', category: 'Actions', property: 'background-color', samples: ['button', 'input', 'textarea', 'select'], bind: ['button', 'input', 'textarea', 'select'] },
    { role: 'control-text', category: 'Actions', property: 'color', samples: ['button', 'input', 'textarea', 'select'], bind: ['button', 'input', 'textarea', 'select'] },
  ];

  /**
   * A page can leave both `html` and `body` transparent, letting the browser's
   * canvas show through. That canvas is a surface the user actually sees, so it is
   * synthesized from the detected polarity — unless an image or gradient sits on
   * `html`/`body`, in which case painting an opaque colour would hide it.
   */
  function canvasFallbackColor(siteMode) {
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const bi = getComputedStyle(el).backgroundImage;
      if (bi && bi !== 'none') return null;
    }
    return siteMode === 'light' ? { r: 255, g: 255, b: 255, a: 1 } : { r: 18, g: 18, b: 18, a: 1 };
  }

  /**
   * Pass C: derive `--ntb-base-*` tokens for colors a stylesheet never declared.
   * We only register a role when a sampled element's painted colour is neither one
   * of the already-captured token colours nor covered by a captured selector, so a
   * CSS-variable site gains zero redundant tokens.
   */
  function collectBaseHtmlTokens(coveredColorKeys, coverageSources, siteMode) {
    const out = [];
    const covered = (el, property) => {
      const fam = familyOfProperty(property);
      for (let i = 0; i < coverageSources.length; i++) {
        const src = coverageSources[i];
        if (src.family !== fam) continue;
        try {
          if (el.matches(src.selector)) return true;
        } catch (_) {}
      }
      return false;
    };
    const sample = (sel) => {
      try {
        return Array.prototype.slice.call(document.querySelectorAll(sel), 0, 6);
      } catch (_) {
        return [];
      }
    };

    for (const spec of BASE_HTML_ROLES) {
      let chosen = null;
      let anyUncovered = false;
      for (const sel of spec.samples) {
        for (const el of sample(sel)) {
          const cs = getComputedStyle(el);
          const raw =
            spec.property === 'border-color' ? cs.borderTopColor : spec.property === 'color' ? cs.color : cs.backgroundColor;
          const rgba = parseComputedCssColor(raw);
          if (!rgba || rgba.a <= 0.05) continue;
          if (spec.property === 'border-color' && (parseFloat(cs.borderTopWidth) || 0) <= 0) continue;
          if (!chosen) chosen = rgba;
          if (coveredColorKeys.has(colorKeyOf(rgbToOklch(rgba.r, rgba.g, rgba.b, rgba.a)))) continue;
          if (covered(el, spec.property)) continue;
          anyUncovered = true;
        }
        if (anyUncovered) break;
      }
      if (!anyUncovered && spec.role === 'bg') {
        const canvas = canvasFallbackColor(siteMode);
        if (canvas) {
          chosen = canvas;
          anyUncovered = true;
        }
      }
      if (!anyUncovered || !chosen) continue;
      out.push({
        key: `--ntb-base-${spec.role}`,
        rawValue: serializeRgba(chosen),
        computedValue: serializeRgba(chosen),
        formatKind: 'color',
        aliasTarget: null,
        originalOklch: rgbToOklch(chosen.r, chosen.g, chosen.b, chosen.a),
        selectors: spec.bind.slice(),
        usedOn: [spec.property],
        sourceType: 'base-html',
        virtualCategory: spec.category,
        bindings: spec.bind.map((selector) => ({ selector, property: spec.property, at: [] })),
      });
    }
    return out;
  }

  function findSampleElementForSelectors(selectors) {
    const rootEl = document.documentElement;
    for (const sel of selectors) {
      if (!sel || sel === ':root' || sel === 'html' || sel === 'body') continue;
      if (sel.includes(':hover') || sel.includes(':focus') || sel.includes('::')) continue;
      try {
        const el = document.querySelector(sel);
        if (el) return el;
      } catch (_) {}
    }
    return document.body || rootEl;
  }

  function collectAllShadowRoots(startNode, out = []) {
    if (!startNode || !startNode.querySelectorAll) return out;
    if (startNode.shadowRoot && startNode.id !== INSPECTOR_HOST_ID) {
      out.push(startNode.shadowRoot);
      collectAllShadowRoots(startNode.shadowRoot, out);
    }
    const els = startNode.querySelectorAll('*');
    for (let i = 0; i < els.length; i++) {
      if (els[i].id === INSPECTOR_HOST_ID) continue;
      const sr = els[i].shadowRoot;
      if (sr) {
        out.push(sr);
        collectAllShadowRoots(sr, out);
      }
    }
    return out;
  }

  async function scanPageTokens() {
    const candidates = new Map();
    const usageMap = new Map();
    const hardcoded = new Map(); // unique hardcoded color value -> declaring bindings
    const externalUrls = [];
    let sameOriginCount = 0;

    // 1. Walk document.styleSheets & document.adoptedStyleSheets
    const sheets = Array.from(document.styleSheets || []);
    for (const sheet of sheets) {
      if (sheet.ownerNode && (sheet.ownerNode.id === OVERRIDE_STYLE_ID || sheet.ownerNode.id === BINDINGS_STYLE_ID)) continue;
      try {
        const rules = sheet.cssRules;
        walkCssRuleList(rules, candidates, usageMap, hardcoded);
        sameOriginCount++;
      } catch (_) {
        if (sheet.href && /^https?:\/\//i.test(sheet.href)) {
          externalUrls.push(sheet.href);
        }
      }
    }
    for (const sheet of Array.from(document.adoptedStyleSheets || [])) {
      try {
        walkCssRuleList(sheet.cssRules, candidates, usageMap, hardcoded);
        sameOriginCount++;
      } catch (_) {}
    }

    // 2. Walk open Shadow DOM <style> and adoptedStyleSheets
    const shadowRoots = collectAllShadowRoots(document.documentElement);
    for (const sr of shadowRoots) {
      const srSheets = Array.from(sr.styleSheets || []);
      for (const sheet of srSheets) {
        try {
          // Shadow-tree selectors are scoped to that root: capturing their
          // hardcoded colours would emit rules that match light-DOM elements.
          walkCssRuleList(sheet.cssRules, candidates, usageMap, null);
          sameOriginCount++;
        } catch (_) {
          if (sheet.href && /^https?:\/\//i.test(sheet.href)) externalUrls.push(sheet.href);
        }
      }
      const adopted = Array.from(sr.adoptedStyleSheets || []);
      for (const sheet of adopted) {
        try {
          // Skip our own shared override sheet
          if (sheet.cssRules && sheet.cssRules.length === 1 && sheet.cssRules[0].selectorText === ':host, :root') {
            continue;
          }
          walkCssRuleList(sheet.cssRules, candidates, usageMap, null);
        } catch (_) {}
      }
    }

    // 3. Scan inline styles containing custom properties
    if (document.documentElement) {
      const inlineNodes = [document.documentElement, ...(document.querySelectorAll('[style*="--"]') || [])];
      for (const el of inlineNodes) {
        if (!el || el.id === INSPECTOR_HOST_ID) continue;
        const st = el.style;
        if (!st) continue;
        for (let i = 0; i < st.length; i++) {
          const prop = st[i];
          if (prop.startsWith('--')) {
            recordCandidate(candidates, prop, st.getPropertyValue(prop).trim(), el.tagName.toLowerCase());
          }
        }
      }
    }

    // 4. Fetch cross-origin CDN CSS via background service worker
    let externalTexts = {};
    if (externalUrls.length > 0 && chrome?.runtime?.sendMessage) {
      try {
        const resp = await chrome.runtime.sendMessage({ type: MSG_FETCH_CSS, urls: externalUrls });
        if (resp && resp.ok && resp.texts) externalTexts = resp.texts;
      } catch (_) {}
    }
    for (const cssText of Object.values(externalTexts)) {
      if (typeof cssText === 'string' && cssText.length > 0) {
        parseCssTextIntoMap(cssText, candidates, usageMap, hardcoded);
      }
    }

    // 5. Probe live computed values using one reusable offscreen probe element.
    // Temporarily disable #chroma-studio-override synchronously so we measure
    // the website's true original colors with zero paint flicker.
    // Both of our own sheets must be off while we measure, otherwise Pass B/C
    // would sample our themed colours as if they were the site's originals.
    const ownSheets = [OVERRIDE_STYLE_ID, BINDINGS_STYLE_ID]
      .map((id) => document.getElementById(id))
      .filter(Boolean);
    const prevDisabled = ownSheets.map((el) => el.disabled);
    ownSheets.forEach((el) => {
      el.disabled = true;
    });

    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;pointer-events:none;visibility:hidden;contain:strict;';

    const tokens = [];
    let siteMode = 'dark';
    try {
      const mount = document.body || document.documentElement;
      if (mount) mount.appendChild(probe);

      siteMode = detectSiteMode();
      const rootEl = document.documentElement;
      const rootComputed = rootEl ? getComputedStyle(rootEl) : null;
      const rootColorScheme = rootComputed ? rootComputed.colorScheme : '';

      for (const entry of candidates.values()) {
        const key = entry.key;
        const selectors = [...entry.selectors];
        const usedOn = usageMap.has(key) ? [...usageMap.get(key)] : [];
        const rawValue = entry.rawValues[0] || '';

        const fmtInfo = detectFormatKind(rawValue, usedOn);
        if (!fmtInfo) continue;

        // Read computed property value from :root or matching selector element
        let targetEl = rootEl;
        let computedVal = rootComputed ? rootComputed.getPropertyValue(key).trim() : '';
        if (!computedVal && selectors.length) {
          targetEl = findSampleElementForSelectors(selectors);
          if (targetEl) computedVal = getComputedStyle(targetEl).getPropertyValue(key).trim();
        }
        const valueToTest = computedVal || rawValue;
        const targetScheme = targetEl && targetEl !== rootEl ? getComputedStyle(targetEl).colorScheme : rootColorScheme;

        let testCss = valueToTest;
        let resolvedFormatKind = fmtInfo.formatKind;
        if (fmtInfo.formatKind === 'rgb-channels') {
          testCss = `rgb(${valueToTest})`;
        } else if (fmtInfo.formatKind === 'hsl-channels') {
          testCss = `hsl(${valueToTest})`;
        } else if (fmtInfo.formatKind === 'var-ref') {
          // If computedVal already expanded the var(), detect if it expanded to rgb/hsl channels
          const innerFmt = computedVal ? detectFormatKind(computedVal, usedOn) : null;
          if (innerFmt && innerFmt.formatKind === 'rgb-channels') testCss = `rgb(${computedVal})`;
          else if (innerFmt && innerFmt.formatKind === 'hsl-channels') testCss = `hsl(${computedVal})`;
          else testCss = computedVal || rawValue;
        }

        probe.style.colorScheme = targetScheme || '';
        probe.style.color = '';
        probe.style.color = testCss;

        // If CSS parser rejected testCss (e.g. non-color string), probe.style.color remains ''
        if (!probe.style.color) continue;

        const painted = getComputedStyle(probe).color;
        const rgba = parseComputedCssColor(painted);
        if (!rgba) continue;

        const originalOklch = rgbToOklch(rgba.r, rgba.g, rgba.b, rgba.a);
        tokens.push({
          key,
          rawValue,
          computedValue: valueToTest,
          formatKind: resolvedFormatKind,
          aliasTarget: fmtInfo.aliasTarget || null,
          originalOklch,
          selectors,
          usedOn,
        });
      }

      // ---- Pass B: hardcoded stylesheet colours -> synthesized `--ntb-*` tokens ----
      // One probe per *unique* declaration value, then every declaring selector
      // becomes a binding on the token for that (role bucket + colour) pair.
      const virtualByKey = new Map();
      const virtualTokens = [];
      const coveredColorKeys = new Set();
      for (const t of tokens) {
        if (t.originalOklch) coveredColorKeys.add(colorKeyOf(t.originalOklch));
      }

      let totalBindings = 0;
      for (const entry of hardcoded.values()) {
        probe.style.colorScheme = rootColorScheme || '';
        probe.style.color = '';
        probe.style.color = entry.rawValue;
        // The CSS parser rejects non-colour values (`1px solid red`, `url(...)`),
        // leaving `style.color` empty: those are skipped, never guessed.
        if (!probe.style.color) continue;
        const painted = getComputedStyle(probe).color;
        const rgba = parseComputedCssColor(painted);
        if (!rgba || rgba.a <= 0.02) continue;
        const oklch = rgbToOklch(rgba.r, rgba.g, rgba.b, rgba.a);

        for (const bind of entry.binds) {
          const bucket = bucketForBinding(bind.property, bind.selector);
          // Images, videos, canvases and iframes keep their own pixels untouched.
          if (
            (bucket === 'bg' || bucket === 'well' || bucket === 'control-bg') &&
            RE_SEL_MEDIA.test(bind.selector)
          ) {
            continue;
          }
          const key = virtualTokenKey(bucket, rgba);
          let tok = virtualByKey.get(key);
          if (!tok) {
            if (virtualTokens.length >= MAX_VIRTUAL_TOKENS) continue;
            tok = {
              key,
              rawValue: serializeRgba(rgba),
              computedValue: serializeRgba(rgba),
              formatKind: 'color',
              aliasTarget: null,
              originalOklch: oklch,
              selectors: [],
              usedOn: [],
              sourceType: 'hardcoded',
              virtualCategory: BUCKET_CATEGORY[bucket] || 'Surfaces',
              bindings: [],
            };
            virtualByKey.set(key, tok);
            virtualTokens.push(tok);
            coveredColorKeys.add(colorKeyOf(oklch));
          }
          if (tok.usedOn.indexOf(bind.property) === -1) tok.usedOn.push(bind.property);
          if (tok.selectors.indexOf(bind.selector) === -1 && tok.selectors.length < MAX_SELECTORS_PER_TOKEN) {
            tok.selectors.push(bind.selector);
          }
          if (tok.bindings.length < MAX_BINDINGS_PER_TOKEN && totalBindings < MAX_TOTAL_BINDINGS) {
            tok.bindings.push({ selector: bind.selector, property: bind.property, at: bind.at });
            totalBindings += 1;
          }
        }
      }

      for (const tok of virtualTokens) {
        tok.bindings = collapseBorderSides(tok.bindings);
      }

      // ---- Pass C: browser defaults / plain-HTML colours -> `--ntb-base-*` ----
      if (virtualTokens.length < MAX_VIRTUAL_TOKENS) {
        const coverageSources = [];
        const pushCoverage = (selector, property) => {
          if (coverageSources.length >= 700) return;
          if (!selector || selector.length > 200 || selector.indexOf('::') !== -1) return;
          coverageSources.push({ family: familyOfProperty(property), selector });
        };
        for (const t of tokens) {
          const prop = (t.usedOn || [])[0];
          for (const sel of t.selectors || []) pushCoverage(sel, prop);
        }
        for (const t of virtualTokens) {
          for (const b of t.bindings) pushCoverage(b.selector, b.property);
        }
        for (const tok of collectBaseHtmlTokens(coveredColorKeys, coverageSources, siteMode)) {
          if (virtualTokens.length >= MAX_VIRTUAL_TOKENS) break;
          if (virtualByKey.has(tok.key)) continue;
          virtualByKey.set(tok.key, tok);
          virtualTokens.push(tok);
          coveredColorKeys.add(colorKeyOf(tok.originalOklch));
        }
      }

      tokens.push(...virtualTokens);
    } finally {
      if (probe.parentNode) probe.parentNode.removeChild(probe);
      ownSheets.forEach((el, i) => {
        el.disabled = prevDisabled[i];
      });
    }

    return {
      tokens,
      siteMode,
      scannedSheets: sameOriginCount,
      externalSheets: Object.keys(externalTexts).length,
      shadowRootCount: shadowRoots.length,
      virtualTokenCount: tokens.filter((t) => t.sourceType).length,
      bindingCount: tokens.reduce((n, t) => n + (t.bindings ? t.bindings.length : 0), 0),
    };
  }

  window.__ChromaScanner = {
    scanPageTokens,
    detectSiteMode,
  };
})();

================================================================================
# FILE: src/engine/color-math.js
================================================================================

/**
 * @file color-math.js
 * Responsibility: Full OKLCH / sRGB color math, gamut clipping & reduction,
 * WCAG 2.x contrast calculations, harmony hue computation, and 10-step ramp
 * palette generation.
 *
 * Public contract:
 * - Preserves every mathematical function from `custom-theme-builder.js`:
 *   `oklchToRgb`, `rgbToOklch`, `hexToOklch`, `roundedOklch`, `oklchToCss`,
 *   `oklchToHex`, `rgbToHex`, `hexToRgb`, `linearRgb`, `isGamutClipped`,
 *   `parseOklch`, `parseColor`, `srgbLuminance`, `getContrastRatio`,
 *   `normaliseHue`, `maxSrgbChroma`, `pastelHueLightnessBoost`, `gamutSafeCss`,
 *   `safeInterpolate`, `generateAdvancedPalette`, `generateHarmonies`, `randomInRange`.
 *
 * Design notes:
 * - `gamutSafeCss` quantizes to the CSS 0.001 / 0.1-degree grid BEFORE
 *   gamut reduction so the serialized string is guaranteed sRGB-safe when painted.
 */

export const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

export function normaliseHue(h) {
  return ((h % 360) + 360) % 360;
}

export function srgbTransfer(v) {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export function srgbTransferInv(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function oklchToRgb(l, c, h) {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.2914855480 * b;
  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;
  const r = clamp(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3, 0, 1);
  const g = clamp(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3, 0, 1);
  const bl = clamp(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3, 0, 1);
  return {
    r: Math.round(srgbTransfer(r) * 255),
    g: Math.round(srgbTransfer(g) * 255),
    b: Math.round(srgbTransfer(bl) * 255),
  };
}

export function roundedOklch(l, c, h) {
  return {
    l: clamp(Math.round(l * 1000) / 1000, 0, 1),
    c: clamp(Math.round(c * 1000) / 1000, 0, 0.4),
    h: normaliseHue(Math.round(h * 10) / 10),
  };
}

export function oklchToCss(l, c, h) {
  const q = roundedOklch(l, c, h);
  return `oklch(${q.l} ${q.c} ${q.h})`;
}

export function rgbToHex(r, g, b) {
  return (
    '#' +
    [r, g, b]
      .map((x) => {
        const s = clamp(Math.round(x), 0, 255).toString(16);
        return s.length === 1 ? '0' + s : s;
      })
      .join('')
  );
}

export function oklchToHex(l, c, h) {
  const { r, g, b } = oklchToRgb(l, c, h);
  return rgbToHex(r, g, b);
}

export function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
  if (m) return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
  const s = /^#?([a-f\d])([a-f\d])([a-f\d])$/i.exec(hex || '');
  if (s) return { r: parseInt(s[1] + s[1], 16), g: parseInt(s[2] + s[2], 16), b: parseInt(s[3] + s[3], 16) };
  return { r: 0, g: 0, b: 0 };
}

export function rgbToOklch(r, g, b) {
  const lr = srgbTransferInv(r / 255);
  const lg = srgbTransferInv(g / 255);
  const lb = srgbTransferInv(b / 255);
  const l_ = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m_ = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s_ = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l3 = Math.cbrt(l_);
  const m3 = Math.cbrt(m_);
  const s3 = Math.cbrt(s_);
  const L = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3;
  const a = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3;
  const bb = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3;
  let h = (Math.atan2(bb, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c: Math.sqrt(a * a + bb * bb), h };
}

export function hexToOklch(hex) {
  const { r, g, b } = hexToRgb(hex);
  return rgbToOklch(r, g, b);
}

export function linearRgb(l, c, h) {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.2914855480 * b;
  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3,
  ];
}

export function isGamutClipped(l, c, h) {
  return linearRgb(l, c, h).some((v) => v < -0.001 || v > 1.001);
}

export function parseOklch(str) {
  if (typeof str !== 'string' || !str.startsWith('oklch')) return null;
  const m = str.match(/oklch\(([-+\d.]+)\s+([-+\d.]+)\s+([-+\d.]+)(?:\s*\/\s*([-+\d.%]+))?\)/);
  if (!m) return null;
  const l = parseFloat(m[1]);
  const c = parseFloat(m[2]);
  const h = parseFloat(m[3]);
  if ([l, c, h].some((v) => !Number.isFinite(v))) return null;
  return { l, c, h };
}

export function parseColor(str) {
  if (typeof str !== 'string') return { r: 0, g: 0, b: 0 };
  if (str.startsWith('#')) return hexToRgb(str);
  const ok = parseOklch(str);
  return ok ? oklchToRgb(ok.l, ok.c, ok.h) : { r: 0, g: 0, b: 0 };
}

export function srgbLuminance({ r, g, b }) {
  const f = (v) => {
    const vn = v / 255;
    return vn <= 0.03928 ? vn / 12.92 : Math.pow((vn + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function getContrastRatio(a, b) {
  const l1 = srgbLuminance(parseColor(a));
  const l2 = srgbLuminance(parseColor(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function safeInterpolate(t, min, max, gamma) {
  return min + (max - min) * Math.pow(t, 1 / gamma);
}

export function maxSrgbChroma(l, h) {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (isGamutClipped(l, mid, h)) hi = mid;
    else lo = mid;
  }
  return lo;
}

export function pastelHueLightnessBoost(h) {
  const d = Math.abs((((h - 95) + 540) % 360) - 180);
  if (d >= 40) return 0;
  return 0.055 * Math.cos((d / 40) * (Math.PI / 2));
}

export function gamutSafeCss(l, c, h) {
  const q = roundedOklch(l, c, h);
  let ql = q.l;
  let qc = q.c;
  const qh = q.h;
  while (qc > 0 && isGamutClipped(ql, qc, qh)) {
    qc = Math.max(0, Math.round((qc - 0.001) * 1000) / 1000);
  }
  return oklchToCss(ql, qc, qh);
}

export function generateAdvancedPalette(p) {
  const out = [];
  const minL = Math.max(0.01, p.lift);
  const maxL = Math.min(0.99, p.gain);
  for (let i = 0; i < 10; i++) {
    const t = i / 9;
    const l = safeInterpolate(1 - t, minL, maxL, p.gamma);
    let h = p.hue;
    if (p.temperature !== 0) h += (p.temperature / 100) * 15 * ((l - 0.5) * 2);
    const factor = Math.max(0.2, 1 - Math.pow((l - 0.6) * 1.5, 2));
    out.push(gamutSafeCss(l, p.chroma * factor, h));
  }
  return out;
}

export function generateHarmonies(baseHue, type, spread = 30) {
  const mod = (h) => (h + 360) % 360;
  switch (type) {
    case 'analogous':
      return [mod(baseHue - spread), mod(baseHue + spread)];
    case 'complementary':
      return [mod(baseHue + 180)];
    case 'split-complementary':
      return [mod(baseHue + 180 - spread), mod(baseHue + 180 + spread)];
    case 'triadic':
      return [mod(baseHue + 120), mod(baseHue + 240)];
    default:
      return [];
  }
}

export function randomInRange(a, b) {
  return a + Math.random() * (b - a);
}

================================================================================
# FILE: src/engine/generator.js
================================================================================

/**
 * @file generator.js
 * Responsibility: All theme generation, randomization, shuffle modes
 * (`full`, `pastel` Light/Dark/Mix, `rich`, `creative`), creative rule-breaking
 * (`splitHues`, `vividSurfaces`, `splitPolarity`, `wildStatus`), `mutateCreativeTheme`,
 * `creativeAnyColorAnywhere`, `shuffleWithin`, `freeShuffle`, and `SLIDER_SPEC`.
 *
 * Public contract:
 * - Preserves every generator algorithm, slider bound, quantizer, and recipe
 *   from `custom-theme-builder.js`.
 *
 * Design notes:
 * - Pure functions operating on explicit `(stateSnapshot, options)` inputs
 *   rather than global DOM state so Popup, Side Panel, and Editor Tab can
 *   share the exact same engine.
 */

import { TOKENS, COUPLED_TOKENS } from './presets.js';
import {
  clamp,
  normaliseHue,
  roundedOklch,
  oklchToCss,
  hexToOklch,
  parseOklch,
  isGamutClipped,
  maxSrgbChroma,
  pastelHueLightnessBoost,
  gamutSafeCss,
  generateHarmonies,
  randomInRange,
} from './color-math.js';

export const HARMONIES = ['monochromatic', 'analogous', 'complementary', 'split-complementary', 'triadic'];

export const RANDOMIZE_PARAMS = [
  { key: 'hue', label: 'Base hue' },
  { key: 'chroma', label: 'Chroma' },
  { key: 'spread', label: 'Harmony spread' },
  { key: 'lift', label: 'Lift (black point)' },
  { key: 'gain', label: 'Gain (white point)' },
  { key: 'gamma', label: 'Gamma' },
  { key: 'temperature', label: 'Temperature' },
  { key: 'mode', label: 'Light / dark mode' },
];

export const RANDOMIZE_DEFAULTS = Object.fromEntries(RANDOMIZE_PARAMS.map((p) => [p.key, true]));

const signedInt = (v) => {
  const n = Math.round(v);
  return (n > 0 ? '+' : '') + n;
};

export const SLIDER_SPEC = {
  'ed-l': { min: 0, max: 1, step: 0.001, format: (v) => v.toFixed(3) },
  'ed-c': { min: 0, max: 0.4, step: 0.001, format: (v) => v.toFixed(3) },
  'ed-h': { min: 0, max: 360, step: 1, format: (v) => String(Math.round(v)) },
  'gen-h': { min: 0, max: 360, step: 1, format: (v) => String(Math.round(v)), param: 'hue' },
  'gen-c': { min: 0, max: 0.4, step: 0.001, format: (v) => v.toFixed(3), param: 'chroma' },
  'gen-spread': { min: 15, max: 120, step: 1, format: (v) => String(Math.round(v)) },
  'gen-lift': { min: 0, max: 0.2, step: 0.01, format: (v) => v.toFixed(2), param: 'lift' },
  'gen-gain': { min: 0.8, max: 1, step: 0.01, format: (v) => v.toFixed(2), param: 'gain' },
  'gen-gamma': { min: 0.5, max: 2, step: 0.01, format: (v) => v.toFixed(2), param: 'gamma' },
  'gen-temp': { min: -100, max: 100, step: 1, format: signedInt, param: 'temperature' },
  'sh-hue': { min: -180, max: 180, step: 1, format: (v) => String(Math.round(v)) },
  'sh-chroma': { min: 0, max: 2, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-light': { min: -0.5, max: 0.5, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-contrast': { min: 0.5, max: 1.8, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-separation': { min: 0.5, max: 2, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-dehaze': { min: 0, max: 0.6, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-vibrance': { min: -0.5, max: 1, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-warmth': { min: -30, max: 30, step: 1, format: signedInt },
  'sh-fx-lift': { min: 0, max: 0.2, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-gain': { min: 0.8, max: 1, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-gamma': { min: 0.5, max: 2, step: 0.01, format: (v) => v.toFixed(2) },
};

export function quantizeSliderValue(id, value) {
  const spec = SLIDER_SPEC[id];
  if (!spec || !Number.isFinite(Number(value))) return null;
  const steps = Math.round((Number(value) - spec.min) / spec.step);
  return Number(clamp(spec.min + steps * spec.step, spec.min, spec.max).toFixed(4));
}

export function normalizeGeneratorParams(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const pick = (field, id, fallback) => {
    const v = quantizeSliderValue(id, r[field] != null ? r[field] : fallback);
    return v == null ? quantizeSliderValue(id, fallback) : v;
  };
  return {
    hue: pick('hue', 'gen-h', 340),
    chroma: pick('chroma', 'gen-c', 0.15),
    harmony: HARMONIES.includes(r.harmony) ? r.harmony : 'monochromatic',
    spread: pick('spread', 'gen-spread', 30),
    lift: pick('lift', 'gen-lift', 0.05),
    gain: pick('gain', 'gen-gain', 0.95),
    gamma: pick('gamma', 'gen-gamma', 1),
    temperature: pick('temperature', 'gen-temp', -10),
    mode: r.mode === 'light' ? 'light' : 'dark',
  };
}

export function randomParamValue(key, forcedMode = null) {
  switch (key) {
    case 'hue':
      return Math.floor(Math.random() * 360);
    case 'chroma':
      return Math.round(randomInRange(0.1, 0.2) * 1000) / 1000;
    case 'harmony':
      return HARMONIES[Math.floor(Math.random() * HARMONIES.length)];
    case 'spread':
      return Math.round(randomInRange(20, 45));
    case 'lift':
      return Math.round(randomInRange(0, 0.12) * 100) / 100;
    case 'gain':
      return Math.round(randomInRange(0.88, 1) * 100) / 100;
    case 'gamma':
      return Math.round(randomInRange(0.6, 1.8) * 100) / 100;
    case 'temperature':
      return Math.floor(randomInRange(-60, 61));
    case 'mode':
      return forcedMode || (Math.random() < 0.7 ? 'dark' : 'light');
    default:
      return null;
  }
}

export function generateSmartTokenColor(key, bounds, smart = true, mode = 'dark') {
  let h = randomInRange(bounds.minHue, bounds.maxHue);
  const cr = bounds.maxChroma - bounds.minChroma;
  const lr = bounds.maxLight - bounds.minLight;
  let c;
  let l;
  if (!smart) {
    c = randomInRange(bounds.minChroma, bounds.maxChroma);
    l = randomInRange(bounds.minLight, bounds.maxLight);
  } else {
    const isBg = key.includes('bg') || key.includes('surface');
    const isText = key.includes('text');
    if (isBg || isText) c = randomInRange(bounds.minChroma, bounds.minChroma + cr * 0.25);
    else c = randomInRange(bounds.maxChroma - cr * 0.5, bounds.maxChroma);
    if (mode === 'dark') {
      if (isBg) l = randomInRange(bounds.minLight, bounds.minLight + lr * 0.35);
      else if (isText) l = randomInRange(bounds.maxLight - lr * 0.45, bounds.maxLight);
      else l = randomInRange(bounds.minLight + lr * 0.4, bounds.maxLight - lr * 0.1);
    } else {
      if (isBg) l = randomInRange(bounds.maxLight - lr * 0.35, bounds.maxLight);
      else if (isText) l = randomInRange(bounds.minLight, bounds.minLight + lr * 0.45);
      else l = randomInRange(bounds.minLight + lr * 0.2, bounds.maxLight - lr * 0.4);
    }
  }
  h = ((h % 360) + 360) % 360;
  return oklchToCss(clamp(l, 0, 1), clamp(c, 0, 0.4), h);
}

export function borderTokensFromBase(baseHue, neutralChroma, mode, remap, borderL) {
  remap = remap || ((l) => l);
  const L = borderL || (mode === 'light' ? { bd: 0.69, bs: 0.54 } : { bd: 0.31, bs: 0.46 });
  return {
    '--border-dim': gamutSafeCss(remap(L.bd), neutralChroma, baseHue),
    '--border-strong': gamutSafeCss(remap(L.bs), neutralChroma, baseHue),
  };
}

export function generateCohesiveTheme(seed) {
  const mode = seed.mode === 'light' ? 'light' : 'dark';
  const lift = clamp(seed.lift != null ? seed.lift : 0.05, 0, 0.2);
  const gain = clamp(seed.gain != null ? seed.gain : 0.95, 0.8, 1);
  const gamma = clamp(seed.gamma != null ? seed.gamma : 1, 0.5, 2);
  const remap = (l) => clamp(lift + (gain - lift) * Math.pow(clamp(l, 0, 1), 1 / gamma), 0, 1);

  const fillTargetL = mode === 'light' ? 0.38 : 0.62;
  const refL = remap(fillTargetL);
  const tempShift = ((seed.temperature || 0) / 100) * 15 * ((refL - 0.5) * 2);
  const baseHue = normaliseHue(seed.hue + tempShift);

  const accentRange = seed.accentChromaRange || [0, 0.4];
  const neutralRange = seed.neutralChromaRange || [0.008, 0.035];
  const chroma = seed.chroma != null ? seed.chroma : seed.accentChroma;
  const accentChroma = clamp(chroma, accentRange[0], accentRange[1]);
  const neutralChroma =
    seed.neutralChroma != null
      ? clamp(seed.neutralChroma, neutralRange[0], neutralRange[1])
      : clamp(accentChroma * 0.14, neutralRange[0], neutralRange[1]);

  const harmonyHues = generateHarmonies(baseHue, seed.harmony, seed.spread);
  const accentHue = normaliseHue(harmonyHues.length ? harmonyHues[0] : baseHue);

  if (seed.pastel === true) {
    const secondaryHue = normaliseHue(harmonyHues.length > 1 ? harmonyHues[1] : baseHue);
    const gamutC = (l, h, ratio, cap) => {
      const lim = maxSrgbChroma(l, h);
      return clamp(Math.min(lim * ratio, cap), 0, 0.4);
    };
    const tone = seed.pastelTone === 'dark' || mode === 'dark' ? 'dark' : 'light';
    const boost = pastelHueLightnessBoost(accentHue);
    const accentRatio = clamp(
      seed.pastelAccentRatio != null ? seed.pastelAccentRatio : tone === 'dark' ? 0.72 : 0.78,
      0.5,
      0.92,
    );
    const tintBase = clamp(seed.pastelTint != null ? seed.pastelTint : tone === 'dark' ? 0.024 : 0.026, 0.012, 0.042);
    const textStyle = seed.pastelTextStyle || 'accent';
    const textHue =
      textStyle === 'contrast'
        ? normaliseHue(baseHue + (seed.pastelTextShift != null ? seed.pastelTextShift : 155))
        : textStyle === 'same'
          ? baseHue
          : accentHue;
    const textRatio = clamp(seed.pastelTextRatio != null ? seed.pastelTextRatio : 0.8, 0.52, 0.94);

    if (tone === 'light') {
      const appL = clamp(0.942 + (seed.lightnessShift || 0), 0.915, 0.96);
      const s1L = clamp(appL + 0.036, 0.965, 0.986);
      const s2L = clamp(appL - 0.032, 0.885, 0.93);
      const s3L = clamp(s1L + 0.014, 0.98, 0.995);
      const fillL = clamp(0.8 + boost + (seed.lightnessShift || 0) * 0.5, 0.76, 0.875);
      const fillC = clamp(gamutC(fillL, accentHue, accentRatio, 0.132), 0.062, 0.132);
      const primaryFill = gamutSafeCss(fillL, fillC, accentHue);

      const secL = clamp(appL - 0.052, 0.865, 0.915);
      const secC = clamp(gamutC(secL, secondaryHue, 0.46, 0.058), 0.022, 0.058);

      const STATUS_HUES = [148, 72, 22];
      const STATUS_L = [0.65, 0.72, 0.63];
      let statusC = 0.125;
      while (
        statusC > 0 &&
        STATUS_HUES.some((h, i) => {
          const q = roundedOklch(STATUS_L[i], statusC, h);
          return isGamutClipped(q.l, q.c, q.h);
        })
      ) {
        statusC = Math.max(0, Math.round((statusC - 0.001) * 1000) / 1000);
      }

      const tpL = clamp(seed.pastelTextL != null ? seed.pastelTextL : 0.295, 0.245, 0.345);
      const tsL = clamp(tpL + 0.145, 0.4, 0.475);
      const ttL = clamp(tpL + 0.255, 0.52, 0.6);
      const onPrimL = clamp(tpL - 0.03, 0.22, 0.295);
      const onSecL = clamp(tpL - 0.01, 0.24, 0.315);

      return {
        '--app-bg': gamutSafeCss(appL, gamutC(appL, baseHue, 0.82, tintBase), baseHue),
        '--surface-1': gamutSafeCss(s1L, gamutC(s1L, baseHue, 0.7, tintBase * 0.42), baseHue),
        '--surface-2': gamutSafeCss(s2L, gamutC(s2L, baseHue, 0.84, tintBase * 1.18), baseHue),
        '--surface-3': gamutSafeCss(s3L, gamutC(s3L, baseHue, 0.65, tintBase * 0.28), baseHue),
        '--text-primary': gamutSafeCss(tpL, gamutC(tpL, textHue, textRatio, 0.105), textHue),
        '--text-secondary': gamutSafeCss(tsL, gamutC(tsL, textHue, textRatio * 0.92, 0.095), textHue),
        '--text-tertiary': gamutSafeCss(ttL, gamutC(ttL, textHue, textRatio * 0.82, 0.082), textHue),
        '--primary-fill': primaryFill,
        '--primary-content': gamutSafeCss(onPrimL, gamutC(onPrimL, accentHue, 0.82, 0.095), accentHue),
        '--secondary-fill': gamutSafeCss(secL, secC, secondaryHue),
        '--secondary-content': gamutSafeCss(onSecL, gamutC(onSecL, secondaryHue, 0.8, 0.09), secondaryHue),
        '--border-dim': gamutSafeCss(0.855, gamutC(0.855, baseHue, 0.72, tintBase * 1.15), baseHue),
        '--border-strong': gamutSafeCss(0.755, gamutC(0.755, baseHue, 0.75, tintBase * 1.45), baseHue),
        '--accent-marker': primaryFill,
        '--status-success': gamutSafeCss(STATUS_L[0], statusC, STATUS_HUES[0]),
        '--status-warning': gamutSafeCss(STATUS_L[1], statusC, STATUS_HUES[1]),
        '--status-danger': gamutSafeCss(STATUS_L[2], statusC, STATUS_HUES[2]),
      };
    }

    // Dark pastel
    const appL = clamp(0.175 + (seed.lightnessShift || 0), 0.15, 0.205);
    const s1L = clamp(appL + 0.048, 0.2, 0.26);
    const s2L = clamp(s1L + 0.044, 0.245, 0.31);
    const s3L = clamp(s2L + 0.044, 0.29, 0.355);
    const fillL = clamp(0.8 + boost * 0.5, 0.77, 0.855);
    const fillC = clamp(gamutC(fillL, accentHue, accentRatio, 0.118), 0.062, 0.118);
    const primaryFill = gamutSafeCss(fillL, fillC, accentHue);

    const secL = clamp(s2L + 0.035, 0.285, 0.345);
    const secC = clamp(gamutC(secL, secondaryHue, 0.5, 0.044), 0.018, 0.044);

    const STATUS_HUES = [148, 78, 22];
    const STATUS_L = [0.78, 0.82, 0.75];
    let statusC = 0.115;
    while (
      statusC > 0 &&
      STATUS_HUES.some((h, i) => {
        const q = roundedOklch(STATUS_L[i], statusC, h);
        return isGamutClipped(q.l, q.c, q.h);
      })
    ) {
      statusC = Math.max(0, Math.round((statusC - 0.001) * 1000) / 1000);
    }

    const tpL = clamp(seed.pastelTextL != null ? seed.pastelTextL : 0.915, 0.885, 0.945);
    const tsL = clamp(tpL - 0.145, 0.74, 0.805);
    const ttL = clamp(tpL - 0.305, 0.58, 0.645);

    return {
      '--app-bg': gamutSafeCss(appL, gamutC(appL, baseHue, 0.45, tintBase), baseHue),
      '--surface-1': gamutSafeCss(s1L, gamutC(s1L, baseHue, 0.46, tintBase * 1.15), baseHue),
      '--surface-2': gamutSafeCss(s2L, gamutC(s2L, baseHue, 0.48, tintBase * 1.3), baseHue),
      '--surface-3': gamutSafeCss(s3L, gamutC(s3L, baseHue, 0.48, tintBase * 1.4), baseHue),
      '--text-primary': gamutSafeCss(tpL, gamutC(tpL, textHue, textRatio, 0.072), textHue),
      '--text-secondary': gamutSafeCss(tsL, gamutC(tsL, textHue, textRatio * 0.92, 0.085), textHue),
      '--text-tertiary': gamutSafeCss(ttL, gamutC(ttL, textHue, textRatio * 0.82, 0.075), textHue),
      '--primary-fill': primaryFill,
      '--primary-content': gamutSafeCss(0.245, gamutC(0.245, accentHue, 0.8, 0.088), accentHue),
      '--secondary-fill': gamutSafeCss(secL, secC, secondaryHue),
      '--secondary-content': gamutSafeCss(0.895, gamutC(0.895, secondaryHue, 0.78, 0.068), secondaryHue),
      '--border-dim': gamutSafeCss(0.335, gamutC(0.335, baseHue, 0.48, 0.028), baseHue),
      '--border-strong': gamutSafeCss(0.465, gamutC(0.465, baseHue, 0.48, 0.036), baseHue),
      '--accent-marker': primaryFill,
      '--status-success': gamutSafeCss(STATUS_L[0], statusC, STATUS_HUES[0]),
      '--status-warning': gamutSafeCss(STATUS_L[1], statusC, STATUS_HUES[1]),
      '--status-danger': gamutSafeCss(STATUS_L[2], statusC, STATUS_HUES[2]),
    };
  }

  const L =
    mode === 'dark'
      ? { app: 0.14, s1: 0.19, s2: 0.24, s3: 0.29, tp: 0.94, ts: 0.72, tt: 0.52, fill: 0.62, secFill: 0.26, secText: 0.86, onAccent: 0.99, success: 0.68, warning: 0.74, danger: 0.6 }
      : { app: 0.86, s1: 0.81, s2: 0.76, s3: 0.71, tp: 0.06, ts: 0.28, tt: 0.48, fill: 0.38, secFill: 0.74, secText: 0.14, onAccent: 0.01, success: 0.32, warning: 0.26, danger: 0.4 };

  if (seed.lightnessShift) {
    Object.keys(L).forEach((k) => {
      L[k] = clamp(L[k] + seed.lightnessShift, 0, 1);
    });
  }
  if (seed.surfaceLightnessSpread && seed.surfaceLightnessSpread !== 1) {
    const k = clamp(seed.surfaceLightnessSpread, 0.4, 1.6);
    const dir = mode === 'light' ? -1 : 1;
    L.s1 = clamp(L.app + dir * 0.05 * k, 0, 1);
    L.s2 = clamp(L.app + dir * 0.1 * k, 0, 1);
    L.s3 = clamp(L.app + dir * 0.15 * k, 0, 1);
  }

  let statusChroma = clamp(accentChroma * 0.8, 0, 0.4);
  const STATUS_HUES = [145, 85, 25];
  const STATUS_L = [L.success, L.warning, L.danger];
  while (
    statusChroma > 0 &&
    STATUS_HUES.some((h, i) => {
      const q = roundedOklch(remap(STATUS_L[i]), statusChroma, h);
      return isGamutClipped(q.l, q.c, q.h);
    })
  ) {
    statusChroma = Math.max(0, Math.round((statusChroma - 0.001) * 1000) / 1000);
  }

  const primaryFill = gamutSafeCss(remap(L.fill), accentChroma, accentHue);
  return {
    '--app-bg': gamutSafeCss(remap(L.app), neutralChroma, baseHue),
    '--surface-1': gamutSafeCss(remap(L.s1), neutralChroma, baseHue),
    '--surface-2': gamutSafeCss(remap(L.s2), neutralChroma, baseHue),
    '--surface-3': gamutSafeCss(remap(L.s3), neutralChroma, baseHue),
    '--text-primary': gamutSafeCss(remap(L.tp), neutralChroma, baseHue),
    '--text-secondary': gamutSafeCss(remap(L.ts), neutralChroma, baseHue),
    '--text-tertiary': gamutSafeCss(remap(L.tt), neutralChroma, baseHue),
    '--primary-fill': primaryFill,
    '--primary-content': gamutSafeCss(remap(L.onAccent), neutralChroma * 0.5, accentHue),
    '--secondary-fill': gamutSafeCss(remap(L.secFill), neutralChroma * 1.5, baseHue),
    '--secondary-content': gamutSafeCss(remap(L.secText), neutralChroma, baseHue),
    ...borderTokensFromBase(baseHue, neutralChroma, mode, remap, null),
    '--accent-marker': primaryFill,
    '--status-success': gamutSafeCss(remap(L.success), statusChroma, 145),
    '--status-warning': gamutSafeCss(remap(L.warning), statusChroma, 85),
    '--status-danger': gamutSafeCss(remap(L.danger), statusChroma, 25),
  };
}

export function generateCreativeTheme(seed = {}) {
  const rules = {
    splitHues: true,
    vividSurfaces: true,
    splitPolarity: false,
    wildStatus: false,
    ...(seed.creativeRules || {}),
  };
  const baseHue = normaliseHue(seed.hue != null ? seed.hue : Math.random() * 360);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const rot = (h, deg) => normaliseHue(h + deg);
  const sign = () => (Math.random() < 0.5 ? -1 : 1);
  const relC = (l, h, frac, cap = 0.36) => {
    const lim = maxSrgbChroma(l, h);
    return clamp(Math.min(lim * frac, cap), 0, 0.4);
  };
  const heavyTail = (lo, hi) => {
    const u = Math.random();
    const s = u < 0.5 ? Math.pow(u * 2, 1.7) * 0.5 : 1 - Math.pow((1 - u) * 2, 1.7) * 0.5;
    return lo + s * (hi - lo);
  };

  // Respect explicit mode lock when supplied (strict Light/Dark separation), else random
  const baseLight = seed.mode ? seed.mode === 'light' : Math.random() < 0.48;
  const pickHue = (fallback, minJump = 35, maxJump = 180) =>
    rules.splitHues ? rot(baseHue, sign() * randomInRange(minJump, maxJump)) : fallback;

  const bgHue = baseHue;
  const s1Hue = rules.splitHues ? rot(bgHue, sign() * randomInRange(35, 175)) : bgHue;
  const s2Hue = rules.splitHues ? rot(s1Hue, sign() * randomInRange(35, 165)) : bgHue;
  const s3Hue = rules.splitHues ? rot(bgHue, sign() * randomInRange(45, 180)) : bgHue;
  const accentHue = rot(bgHue, pick([95, 130, 165, 180, 215, 250, 290]));
  const secHue = pickHue(rot(accentHue, 40), 50, 170);
  const markerHue = rules.splitHues ? rot(accentHue, sign() * randomInRange(45, 175)) : accentHue;
  const borderHue = rules.splitHues ? pick([accentHue, markerHue, s2Hue, Math.random() * 360]) : bgHue;
  const textHue = rules.splitHues ? rot(s1Hue, sign() * randomInRange(0, 170)) : bgHue;

  let appL;
  let s1L;
  let s2L;
  let s3L;
  if (rules.splitPolarity) {
    const appIsLight = baseLight;
    const cardIsLight = Math.random() < 0.72 ? !appIsLight : appIsLight;
    const wellIsLight = Math.random() < 0.5 ? cardIsLight : !cardIsLight;
    const modalIsLight = Math.random() < 0.5 ? cardIsLight : !cardIsLight;
    appL = appIsLight ? heavyTail(0.62, 0.86) : heavyTail(0.11, 0.38);
    s1L = cardIsLight ? heavyTail(0.72, 0.96) : heavyTail(0.13, 0.36);
    s2L = wellIsLight ? heavyTail(0.66, 0.92) : heavyTail(0.14, 0.4);
    s3L = modalIsLight ? heavyTail(0.76, 0.97) : heavyTail(0.16, 0.42);
  } else if (baseLight) {
    appL = heavyTail(0.64, 0.87);
    s1L = clamp(appL + pick([-0.08, 0.07]), 0.66, 0.97);
    s2L = clamp(s1L + (s1L > appL ? -0.09 : 0.08), 0.64, 0.95);
    s3L = clamp(s1L + (s1L > appL ? 0.04 : -0.05), 0.66, 0.98);
  } else {
    appL = heavyTail(0.12, 0.36);
    s1L = clamp(appL + randomInRange(0.05, 0.11), 0.18, 0.44);
    s2L = clamp(s1L + pick([-0.06, 0.06]), 0.14, 0.42);
    s3L = clamp(s1L + randomInRange(0.05, 0.09), 0.24, 0.48);
  }

  const surfC = (l, h, lo, hi, cap) =>
    rules.vividSurfaces ? relC(l, h, heavyTail(lo, hi), cap) : relC(l, h, randomInRange(0.1, 0.28), 0.032);

  const cardLight = s1L >= 0.5;
  const tpL = cardLight ? randomInRange(0.13, 0.24) : randomInRange(0.9, 0.97);
  const tsL = cardLight ? randomInRange(0.28, 0.41) : randomInRange(0.72, 0.84);
  const ttL = cardLight ? randomInRange(0.43, 0.54) : randomInRange(0.56, 0.68);
  const textCap = rules.vividSurfaces ? 0.16 : 0.045;
  const textFrac = rules.vividSurfaces ? randomInRange(0.4, 0.92) : randomInRange(0.15, 0.4);

  const fillL = heavyTail(0.3, 0.88);
  const secL = heavyTail(0.2, 0.88);
  const onPrimL = fillL >= 0.6 ? randomInRange(0.13, 0.22) : randomInRange(0.92, 0.98);
  const onSecL = secL >= 0.58 ? randomInRange(0.13, 0.24) : randomInRange(0.9, 0.97);

  const bdL = cardLight ? clamp(s1L - 0.15, 0.42, 0.84) : clamp(s1L + 0.17, 0.34, 0.66);
  const bsL = cardLight ? clamp(s1L - 0.3, 0.28, 0.72) : clamp(s1L + 0.32, 0.5, 0.84);
  const bDimC =
    rules.vividSurfaces || rules.splitHues
      ? relC(bdL, borderHue, randomInRange(0.45, 0.88), 0.24)
      : relC(bdL, borderHue, 0.25, 0.035);
  const bStrongC =
    rules.vividSurfaces || rules.splitHues
      ? relC(bsL, borderHue, randomInRange(0.72, 0.98), 0.32)
      : relC(bsL, borderHue, 0.35, 0.05);

  const stBase = Math.random() * 360;
  const stHues = rules.wildStatus
    ? [rot(stBase, 0), rot(stBase, randomInRange(90, 145)), rot(stBase, randomInRange(215, 275))]
    : [rot(145, randomInRange(-18, 18)), rot(85, randomInRange(-14, 14)), rot(25, randomInRange(-18, 18))];
  const stL = cardLight ? [0.55, 0.64, 0.53] : [0.76, 0.83, 0.72];

  const primaryFill = gamutSafeCss(fillL, relC(fillL, accentHue, heavyTail(0.68, 0.98), 0.34), accentHue);
  const markerL = rules.splitHues ? heavyTail(0.48, 0.86) : fillL;
  const accentMarker = rules.splitHues
    ? gamutSafeCss(markerL, relC(markerL, markerHue, heavyTail(0.75, 0.98), 0.34), markerHue)
    : primaryFill;

  return {
    '--app-bg': gamutSafeCss(appL, surfC(appL, bgHue, 0.7, 1.0, 0.28), bgHue),
    '--surface-1': gamutSafeCss(s1L, surfC(s1L, s1Hue, 0.35, 0.94, 0.22), s1Hue),
    '--surface-2': gamutSafeCss(s2L, surfC(s2L, s2Hue, 0.4, 0.96, 0.24), s2Hue),
    '--surface-3': gamutSafeCss(s3L, surfC(s3L, s3Hue, 0.35, 0.92, 0.22), s3Hue),
    '--text-primary': gamutSafeCss(tpL, relC(tpL, textHue, textFrac, textCap), textHue),
    '--text-secondary': gamutSafeCss(tsL, relC(tsL, textHue, textFrac * 0.92, textCap), textHue),
    '--text-tertiary': gamutSafeCss(ttL, relC(ttL, textHue, textFrac * 0.82, textCap * 0.9), textHue),
    '--primary-fill': primaryFill,
    '--primary-content': gamutSafeCss(onPrimL, relC(onPrimL, accentHue, 0.5, 0.09), accentHue),
    '--secondary-fill': gamutSafeCss(secL, relC(secL, secHue, heavyTail(0.45, 0.96), 0.28), secHue),
    '--secondary-content': gamutSafeCss(onSecL, relC(onSecL, secHue, 0.5, 0.09), secHue),
    '--border-dim': gamutSafeCss(bdL, bDimC, borderHue),
    '--border-strong': gamutSafeCss(bsL, bStrongC, borderHue),
    '--accent-marker': accentMarker,
    '--status-success': gamutSafeCss(stL[0], relC(stL[0], stHues[0], 0.9, 0.28), stHues[0]),
    '--status-warning': gamutSafeCss(stL[1], relC(stL[1], stHues[1], 0.9, 0.28), stHues[1]),
    '--status-danger': gamutSafeCss(stL[2], relC(stL[2], stHues[2], 0.9, 0.28), stHues[2]),
  };
}

export function buildMutatedCreativeTheme(currentTheme, lockedSet, creativeRules = {}) {
  const rules = creativeRules || {};
  // Callers may hand us a Set, a deserialized `locked` array, or nothing at all.
  const locked = lockedSet instanceof Set ? lockedSet : new Set(Array.isArray(lockedSet) ? lockedSet : []);
  const theme = currentTheme && typeof currentTheme === 'object' ? currentTheme : {};
  const unlocked = TOKENS.filter((t) => !locked.has(t.key));
  if (!unlocked.length) return { next: null, count: 0 };

  const next = { ...theme };
  const count = Math.min(unlocked.length, 2 + Math.floor(Math.random() * 4));
  const pool = [...unlocked];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const chosen = pool.slice(0, count);
  const globalHueNudge = (Math.random() < 0.5 ? -1 : 1) * randomInRange(18, 55);

  chosen.forEach((t) => {
    const ok = parseOklch(theme[t.key]) || hexToOklch(theme[t.key]);
    if (!ok) return;
    let l = ok.l;
    let c = ok.c;
    let h = ok.h;
    const isSurface = t.type === 'surface';
    const isStatus = t.type === 'status';

    if (rules.splitHues || !isSurface) {
      if (!isStatus || rules.wildStatus) {
        h = normaliseHue(h + (Math.random() < 0.5 ? -1 : 1) * randomInRange(35, 165));
      } else {
        h = normaliseHue(h + randomInRange(-12, 12));
      }
    } else {
      h = normaliseHue(h + globalHueNudge);
    }

    if (rules.splitPolarity && isSurface && Math.random() < 0.55) {
      l = clamp(1 - l + randomInRange(-0.08, 0.08), 0.12, 0.96);
    } else {
      l = clamp(l + randomInRange(-0.14, 0.14), 0.1, 0.96);
    }

    const lim = maxSrgbChroma(l, h);
    if (isSurface && !rules.vividSurfaces) {
      c = clamp(Math.min(lim * randomInRange(0.12, 0.3), 0.032), 0, 0.4);
    } else {
      c = clamp(Math.min(lim * randomInRange(0.35, 0.96), 0.34), 0.02, 0.4);
    }

    const css = gamutSafeCss(l, c, h);
    next[t.key] = css;
    if (!rules.splitHues && COUPLED_TOKENS[t.key] && !locked.has(COUPLED_TOKENS[t.key])) {
      next[COUPLED_TOKENS[t.key]] = css;
    }
  });

  return { next, count: chosen.length };
}

export function buildCreativeAnyColorAnywhere(currentTheme, lockedSet, creativeRules = {}) {
  const rules = creativeRules || {};
  const locked = lockedSet instanceof Set ? lockedSet : new Set(Array.isArray(lockedSet) ? lockedSet : []);
  const theme = currentTheme && typeof currentTheme === 'object' ? currentTheme : {};
  const unlocked = TOKENS.filter((t) => !locked.has(t.key));
  if (!unlocked.length) return null;

  const values = unlocked.map((t) => theme[t.key]);
  const injectCount = Math.min(values.length, rules.vividSurfaces ? 3 : 2);
  for (let i = 0; i < injectCount; i++) {
    const h = Math.random() * 360;
    const l = randomInRange(0.14, 0.94);
    const lim = maxSrgbChroma(l, h);
    const c = clamp(Math.min(lim * randomInRange(0.45, 0.98), 0.34), 0.03, 0.4);
    values[Math.floor(Math.random() * values.length)] = gamutSafeCss(l, c, h);
  }
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  const next = { ...theme };
  unlocked.forEach((t, i) => {
    next[t.key] = values[i];
  });
  return next;
}

export const SHUFFLE_BANDS = [
  ['--app-bg', '--surface-1', '--surface-2', '--surface-3'],
  ['--text-primary', '--text-secondary', '--text-tertiary'],
  ['--secondary-fill', '--secondary-content'],
  ['--border-dim', '--border-strong'],
  [['--primary-fill', '--accent-marker'], '--primary-content'],
  ['--status-success', '--status-warning', '--status-danger'],
];

export const PASTEL_RECIPES = [
  { harmonies: ['analogous', 'split-complementary'], spread: [22, 42], tint: [0.022, 0.032], accentRatio: [0.76, 0.88], shift: [-0.008, 0.008] },
  { harmonies: ['monochromatic', 'analogous'], spread: [16, 28], tint: [0.018, 0.026], accentRatio: [0.68, 0.8], shift: [0.0, 0.01] },
  { harmonies: ['complementary', 'triadic'], spread: [24, 38], tint: [0.024, 0.036], accentRatio: [0.8, 0.9], shift: [-0.012, 0.004] },
];

export function pickFreshPastelHue(lastPastelHue) {
  let h = Math.floor(Math.random() * 360);
  if (lastPastelHue != null) {
    for (let tries = 0; tries < 12; tries++) {
      const dist = Math.abs((((h - lastPastelHue) + 540) % 360) - 180);
      if (dist >= 48) break;
      h = Math.floor(Math.random() * 360);
    }
  }
  return h;
}

export function buildModeSeed(shuffleMode, baseParams, options = {}) {
  const { pastelTone = 'light', lastPastelHue = null, creativeRules = {}, siteMode = null } = options;
  const effectiveSiteMode = siteMode === 'light' || siteMode === 'dark' ? siteMode : null;

  if (shuffleMode === 'pastel') {
    const recipe = PASTEL_RECIPES[Math.floor(Math.random() * PASTEL_RECIPES.length)];
    // Enforce strict Light/Dark separation when attached to a live website,
    // otherwise respect pastelTone (light | dark | mix)
    const tone = effectiveSiteMode
      ? effectiveSiteMode
      : pastelTone === 'mix'
        ? Math.random() < 0.65
          ? 'light'
          : 'dark'
        : pastelTone === 'dark'
          ? 'dark'
          : 'light';
    const hue = pickFreshPastelHue(lastPastelHue);
    const harmony = recipe.harmonies[Math.floor(Math.random() * recipe.harmonies.length)];
    const spread = Math.round(randomInRange(recipe.spread[0], recipe.spread[1]));
    const pastelTint = randomInRange(recipe.tint[0], recipe.tint[1]);
    const pastelAccentRatio = randomInRange(recipe.accentRatio[0], recipe.accentRatio[1]);
    const chroma = Math.round(randomInRange(0.075, 0.125) * 1000) / 1000;
    return {
      ...baseParams,
      pastel: true,
      pastelTone: tone,
      mode: tone,
      hue,
      chroma,
      pastelTint,
      pastelAccentRatio,
      pastelTextStyle: ['same', 'accent', 'accent', 'contrast'][Math.floor(Math.random() * 4)],
      pastelTextShift: (Math.random() < 0.5 ? 1 : -1) * Math.round(randomInRange(115, 185)),
      pastelTextRatio: randomInRange(0.66, 0.92),
      pastelTextL: tone === 'light' ? randomInRange(0.255, 0.335) : randomInRange(0.89, 0.94),
      lightnessShift: randomInRange(recipe.shift[0], recipe.shift[1]),
      harmony,
      spread,
      lift: 0.02,
      gain: 0.99,
      gamma: 1,
      temperature: Math.round(randomInRange(-12, 12)),
    };
  }

  if (shuffleMode === 'rich') {
    return {
      ...baseParams,
      hue: Math.floor(Math.random() * 360),
      chroma: randomInRange(0.15, 0.22),
      accentChromaRange: [0.15, 0.22],
      mode: effectiveSiteMode || (Math.random() < 0.7 ? 'dark' : 'light'),
    };
  }

  if (shuffleMode === 'creative') {
    return {
      ...baseParams,
      creative: true,
      creativeRules: { ...creativeRules },
      hue: Math.floor(Math.random() * 360),
      chroma: Math.round(randomInRange(0.16, 0.32) * 1000) / 1000,
      ...(effectiveSiteMode ? { mode: effectiveSiteMode } : {}),
    };
  }

  return null;
}

export const SHUFFLE_BOUND_SPEC = {
  minHue: { lo: 0, hi: 360 },
  maxHue: { lo: 0, hi: 360 },
  minChroma: { lo: 0, hi: 0.4 },
  maxChroma: { lo: 0, hi: 0.4 },
  minLight: { lo: 0, hi: 1 },
  maxLight: { lo: 0, hi: 1 },
};

export function sanitizeShuffleBounds(raw) {
  const fallback = { minHue: 0, maxHue: 360, minChroma: 0, maxChroma: 0.3, minLight: 0.05, maxLight: 0.98 };
  const out = {};
  Object.entries(SHUFFLE_BOUND_SPEC).forEach(([key, spec]) => {
    const v = Number(raw && raw[key]);
    out[key] = Number.isFinite(v) ? clamp(v, spec.lo, spec.hi) : fallback[key];
  });
  [
    ['minHue', 'maxHue'],
    ['minChroma', 'maxChroma'],
    ['minLight', 'maxLight'],
  ].forEach(([lo, hi]) => {
    if (out[lo] > out[hi]) {
      const t = out[lo];
      out[lo] = out[hi];
      out[hi] = t;
    }
  });
  return out;
}

================================================================================
# FILE: src/engine/presets.js
================================================================================

/**
 * @file presets.js
 * Responsibility: Canonical 17-role engine token definitions, groupings,
 * coupled pairs, WCAG contrast pairs, and built-in presets (tagged with strict
 * `light` or `dark` mode).
 *
 * Public contract:
 * - Exports `TOKENS`, `TOKEN_MAP`, `BORDER_KEYS`, `TOKEN_GROUPS`,
 *   `COUPLED_TOKENS`, `CONTRAST_PAIRS`, `TUNER_ACCENT_TYPES`, `PRESETS`.
 * - Invariant: Preserves all 17 canonical slots from `custom-theme-builder.js`
 *   without modification.
 *
 * Design notes:
 * - Each preset includes `mode: 'light' | 'dark'` so strict Light/Dark
 *   separation can filter or guard against cross-mode application.
 */

export const TOKENS = [
  { key: '--app-bg', label: 'App Background', type: 'surface', group: 'Surfaces' },
  { key: '--surface-1', label: 'Surface 1 (Card)', type: 'surface', group: 'Surfaces' },
  { key: '--surface-2', label: 'Surface 2 (Inner)', type: 'surface', group: 'Surfaces' },
  { key: '--surface-3', label: 'Surface 3 (Modal)', type: 'surface', group: 'Surfaces' },
  { key: '--text-primary', label: 'Text Main', type: 'text', group: 'Text' },
  { key: '--text-secondary', label: 'Text Muted', type: 'text', group: 'Text' },
  { key: '--text-tertiary', label: 'Text Subtle', type: 'text', group: 'Text' },
  { key: '--primary-fill', label: 'Action Primary', type: 'action', group: 'Actions' },
  { key: '--primary-content', label: 'Action Text', type: 'text', group: 'Actions' },
  { key: '--secondary-fill', label: 'Action Secondary', type: 'action', group: 'Actions' },
  { key: '--secondary-content', label: 'Action Sec. Text', type: 'text', group: 'Actions' },
  { key: '--border-dim', label: 'Border Dim', type: 'border', group: 'Borders' },
  { key: '--border-strong', label: 'Border Strong', type: 'border', group: 'Borders' },
  { key: '--accent-marker', label: 'Accent Marker', type: 'accent', group: 'Accent' },
  { key: '--status-success', label: 'Success', type: 'status', group: 'Status' },
  { key: '--status-warning', label: 'Warning', type: 'status', group: 'Status' },
  { key: '--status-danger', label: 'Danger', type: 'status', group: 'Status' },
];

export const TOKEN_MAP = Object.fromEntries(TOKENS.map((t) => [t.key, t]));
export const BORDER_KEYS = TOKENS.filter((t) => t.type === 'border').map((t) => t.key);
export const TOKEN_GROUPS = [...new Set(TOKENS.map((t) => t.group))];
export const COUPLED_TOKENS = {
  '--primary-fill': '--accent-marker',
  '--accent-marker': '--primary-fill',
};
export const TUNER_ACCENT_TYPES = new Set(['action', 'accent', 'status']);

export const CONTRAST_PAIRS = [
  ['--app-bg', '--text-primary'],
  ['--app-bg', '--text-secondary'],
  ['--surface-1', '--text-primary'],
  ['--surface-1', '--text-secondary'],
  ['--primary-fill', '--primary-content'],
  ['--secondary-fill', '--secondary-content'],
];

export const PRESETS = [
  {
    id: 'preset-default-dark',
    name: 'Default Dark',
    category: 'Presets',
    mode: 'dark',
    isPreset: true,
    date: 1,
    tokens: {
      '--app-bg': 'oklch(0.14 0.005 60)',
      '--surface-1': 'oklch(0.20 0.005 60)',
      '--surface-2': 'oklch(0.24 0.005 60)',
      '--surface-3': 'oklch(0.28 0.005 60)',
      '--text-primary': 'oklch(0.92 0.01 80)',
      '--text-secondary': 'oklch(0.65 0.01 80)',
      '--text-tertiary': 'oklch(0.45 0.01 80)',
      '--primary-fill': 'oklch(0.60 0.18 350)',
      '--primary-content': 'oklch(0.99 0.00 0)',
      '--secondary-fill': 'oklch(0.26 0.01 60)',
      '--secondary-content': 'oklch(0.85 0.01 80)',
      '--border-dim': 'oklch(0.30 0.005 60)',
      '--border-strong': 'oklch(0.45 0.005 60)',
      '--accent-marker': 'oklch(0.60 0.18 350)',
      '--status-success': 'oklch(0.65 0.15 140)',
      '--status-warning': 'oklch(0.75 0.15 85)',
      '--status-danger': 'oklch(0.60 0.20 25)',
    },
  },
  {
    id: 'preset-midnight',
    name: 'Midnight Purple',
    category: 'Presets',
    mode: 'dark',
    isPreset: true,
    date: 2,
    tokens: {
      '--app-bg': 'oklch(0.12 0.03 280)',
      '--surface-1': 'oklch(0.18 0.04 280)',
      '--surface-2': 'oklch(0.22 0.05 280)',
      '--surface-3': 'oklch(0.26 0.06 280)',
      '--text-primary': 'oklch(0.92 0.02 280)',
      '--text-secondary': 'oklch(0.70 0.04 280)',
      '--text-tertiary': 'oklch(0.50 0.05 280)',
      '--primary-fill': 'oklch(0.65 0.25 300)',
      '--primary-content': 'oklch(0.98 0 0)',
      '--secondary-fill': 'oklch(0.30 0.1 280)',
      '--secondary-content': 'oklch(0.85 0.05 280)',
      '--border-dim': 'oklch(0.30 0.05 280)',
      '--border-strong': 'oklch(0.50 0.1 280)',
      '--accent-marker': 'oklch(0.65 0.25 300)',
      '--status-success': 'oklch(0.7 0.15 150)',
      '--status-warning': 'oklch(0.8 0.15 80)',
      '--status-danger': 'oklch(0.65 0.2 20)',
    },
  },
  {
    id: 'preset-sakura-cream',
    name: 'Sakura Cream (Pastel)',
    category: 'Presets',
    mode: 'light',
    isPreset: true,
    date: 3,
    tokens: {
      '--app-bg': 'oklch(0.945 0.024 352)',
      '--surface-1': 'oklch(0.980 0.010 352)',
      '--surface-2': 'oklch(0.912 0.030 352)',
      '--surface-3': 'oklch(0.992 0.006 352)',
      '--text-primary': 'oklch(0.230 0.030 352)',
      '--text-secondary': 'oklch(0.440 0.034 352)',
      '--text-tertiary': 'oklch(0.560 0.026 352)',
      '--primary-fill': 'oklch(0.805 0.098 352)',
      '--primary-content': 'oklch(0.220 0.042 352)',
      '--secondary-fill': 'oklch(0.892 0.044 25)',
      '--secondary-content': 'oklch(0.250 0.038 25)',
      '--border-dim': 'oklch(0.858 0.028 352)',
      '--border-strong': 'oklch(0.758 0.038 352)',
      '--accent-marker': 'oklch(0.805 0.098 352)',
      '--status-success': 'oklch(0.650 0.118 148)',
      '--status-warning': 'oklch(0.720 0.118 72)',
      '--status-danger': 'oklch(0.630 0.118 22)',
    },
  },
  {
    id: 'preset-matcha-mist',
    name: 'Matcha Mist (Pastel)',
    category: 'Presets',
    mode: 'light',
    isPreset: true,
    date: 4,
    tokens: {
      '--app-bg': 'oklch(0.946 0.024 148)',
      '--surface-1': 'oklch(0.980 0.010 148)',
      '--surface-2': 'oklch(0.914 0.029 148)',
      '--surface-3': 'oklch(0.992 0.006 148)',
      '--text-primary': 'oklch(0.230 0.028 148)',
      '--text-secondary': 'oklch(0.440 0.032 148)',
      '--text-tertiary': 'oklch(0.560 0.024 148)',
      '--primary-fill': 'oklch(0.810 0.102 152)',
      '--primary-content': 'oklch(0.220 0.040 152)',
      '--secondary-fill': 'oklch(0.895 0.042 88)',
      '--secondary-content': 'oklch(0.250 0.036 88)',
      '--border-dim': 'oklch(0.858 0.028 148)',
      '--border-strong': 'oklch(0.758 0.036 148)',
      '--accent-marker': 'oklch(0.810 0.102 152)',
      '--status-success': 'oklch(0.650 0.118 148)',
      '--status-warning': 'oklch(0.720 0.118 72)',
      '--status-danger': 'oklch(0.630 0.118 22)',
    },
  },
  {
    id: 'preset-velvet-macchiato',
    name: 'Velvet Macchiato (Dark Pastel)',
    category: 'Presets',
    mode: 'dark',
    isPreset: true,
    date: 5,
    tokens: {
      '--app-bg': 'oklch(0.175 0.022 285)',
      '--surface-1': 'oklch(0.225 0.026 285)',
      '--surface-2': 'oklch(0.270 0.030 285)',
      '--surface-3': 'oklch(0.315 0.032 285)',
      '--text-primary': 'oklch(0.925 0.018 285)',
      '--text-secondary': 'oklch(0.745 0.024 285)',
      '--text-tertiary': 'oklch(0.565 0.022 285)',
      '--primary-fill': 'oklch(0.805 0.095 318)',
      '--primary-content': 'oklch(0.190 0.032 318)',
      '--secondary-fill': 'oklch(0.305 0.040 250)',
      '--secondary-content': 'oklch(0.895 0.024 250)',
      '--border-dim': 'oklch(0.335 0.026 285)',
      '--border-strong': 'oklch(0.465 0.034 285)',
      '--accent-marker': 'oklch(0.805 0.095 318)',
      '--status-success': 'oklch(0.780 0.110 148)',
      '--status-warning': 'oklch(0.820 0.110 78)',
      '--status-danger': 'oklch(0.750 0.110 22)',
    },
  },
];

================================================================================
# FILE: src/engine/resolver.js
================================================================================

/**
 * @file resolver.js
 * Responsibility: Token Link Map resolution (`auto`, `link:<token>`, `none`,
 * `transparent`), border cohesion (`coerceBorderCohesion`), Smart Contrast WCAG
 * guardrail (`enforceThemeContrast`), `shuffleWithin` role-band permutation, and
 * `autonomousValueFor` recovery when unlinking.
 *
 * Public contract:
 * - Exports `linkModeFor`, `coerceBorderCohesion`, `resolveLinks`, `resolveTheme`,
 *   `valueOwner`, `nudgeLightness`, `contrastDeficit`, `enforceThemeContrast`,
 *   `autonomousValueFor`, `shuffleWithinTheme`.
 * - Invariant: Locks ALWAYS win over links, border cohesion, and contrast adjustments.
 * - Invariant: Exported functions never throw on omitted/deserialized `ctx` inputs;
 *   `lockedTokens` (a `Set`) and `tokenLinks` (a plain object) are normalized on entry.
 */

import { TOKENS, TOKEN_MAP, BORDER_KEYS, COUPLED_TOKENS, CONTRAST_PAIRS, TUNER_ACCENT_TYPES } from './presets.js';
import { clamp, parseOklch, getContrastRatio, gamutSafeCss } from './color-math.js';
import { generateCohesiveTheme, SHUFFLE_BANDS } from './generator.js';

/**
 * Accept a `Set`, an array (e.g. a theme restored from JSON backup/history), or
 * nothing at all, and always return a usable `Set`.
 */
const asSet = (v) => (v instanceof Set ? v : new Set(Array.isArray(v) ? v : []));

/** Accept a token-link map or fall back to an empty map. */
const asLinks = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * Normalize an engine `ctx` bag. Call sites routinely pass a partial context
 * (`{ currentParams }`) because they only need one behaviour; without this every
 * `lockedTokens.has(...)` downstream would throw `TypeError`.
 */
function normalizeCtx(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  return {
    ...c,
    lockedTokens: asSet(c.lockedTokens),
    tokenLinks: asLinks(c.tokenLinks),
    shuffleMode: c.shuffleMode || 'full',
    currentParams: c.currentParams && typeof c.currentParams === 'object' ? c.currentParams : {},
  };
}

export function linkModeFor(tokenLinks, key) {
  const l = tokenLinks && tokenLinks[key];
  return l && l.mode ? l.mode : 'auto';
}

export function coerceBorderCohesion(theme, ctx) {
  const {
    lockedTokens,
    tokenLinks,
    shuffleMode,
    cohesionSig,
    currentParams,
    preserveBorders = false,
  } = normalizeCtx(ctx);
  const surface = parseOklch(theme['--surface-1']) || parseOklch(theme['--app-bg']);
  if (!surface) return { theme, cohesionSig };
  const mode = surface.l >= 0.5 ? 'light' : 'dark';
  const sig = [surface.l, surface.c, surface.h, mode].map((v) => Number(v).toFixed(3)).join('|');
  if (preserveBorders || shuffleMode === 'creative' || surface.c >= 0.045) {
    return { theme, cohesionSig: sig };
  }
  if (cohesionSig === sig) return { theme, cohesionSig: sig };

  const fill = parseOklch(theme['--primary-fill']);
  const pastel =
    !!fill &&
    ((mode === 'light' && fill.l >= 0.7 && surface.l >= 0.86) ||
      (mode === 'dark' && fill.l >= 0.74 && fill.c <= 0.13 && surface.l <= 0.32));

  const generated = generateCohesiveTheme({
    ...currentParams,
    hue: surface.h,
    temperature: 0,
    mode,
    ...(pastel ? { pastel: true, pastelTone: mode } : {}),
  });

  const out = { ...theme };
  BORDER_KEYS.forEach((k) => {
    if (lockedTokens.has(k)) return;
    if (linkModeFor(tokenLinks, k) !== 'auto') return;
    out[k] = generated[k];
  });
  return { theme: out, cohesionSig: sig };
}

export function resolveLinks(theme, lockedTokens, tokenLinks) {
  const locked = asSet(lockedTokens);
  const links = asLinks(tokenLinks);
  const out = { ...(theme || {}) };
  const keys = TOKENS.map((t) => t.key);
  for (let pass = 0; pass <= keys.length; pass++) {
    let changed = false;
    keys.forEach((k) => {
      if (locked.has(k)) return;
      const link = links[k];
      if (!link || link.mode === 'auto') return;
      if (link.mode === 'link') {
        if (link.source && out[link.source] !== undefined && out[k] !== out[link.source]) {
          out[k] = out[link.source];
          changed = true;
        }
      } else if (out[k] !== 'transparent') {
        out[k] = 'transparent';
        changed = true;
      }
    });
    if (!changed) break;
  }
  return out;
}

export function resolveTheme(theme, ctx) {
  const normalized = normalizeCtx(ctx);
  const linked = resolveLinks(theme, normalized.lockedTokens, normalized.tokenLinks);
  return coerceBorderCohesion(linked, normalized);
}

export function valueOwner(tokenLinks, key) {
  let cur = key;
  const seen = new Set([cur]);
  for (;;) {
    const link = tokenLinks && tokenLinks[cur];
    const src = link && link.mode === 'link' ? link.source : null;
    if (!src || !TOKEN_MAP[src] || seen.has(src)) return cur;
    seen.add(src);
    cur = src;
  }
}

export function nudgeLightness(theme, key, delta, ctx) {
  const { lockedTokens, shuffleMode, creativeRules } = normalizeCtx(ctx);
  if (lockedTokens.has(key)) return false;
  const ok = parseOklch(theme[key]);
  if (!ok) return false;
  theme[key] = gamutSafeCss(clamp(ok.l + delta, 0, 1), ok.c, ok.h);
  const coupled = !(shuffleMode === 'creative' && creativeRules && creativeRules.splitHues);
  const mate = coupled ? COUPLED_TOKENS[key] : null;
  if (mate && !lockedTokens.has(mate)) {
    const mok = parseOklch(theme[mate]);
    if (mok) theme[mate] = gamutSafeCss(clamp(mok.l + delta, 0, 1), mok.c, mok.h);
  }
  return true;
}

export function contrastDeficit(theme, minRatio = 4.5) {
  if (minRatio <= 0) return 0;
  let sum = 0;
  for (const [bgKey, fgKey] of CONTRAST_PAIRS) {
    if (!parseOklch(theme[bgKey]) || !parseOklch(theme[fgKey])) continue;
    sum += Math.max(0, minRatio - getContrastRatio(theme[bgKey], theme[fgKey]));
  }
  return sum;
}

export function enforceThemeContrast(theme, minRatio, ctx) {
  const normalized = normalizeCtx(ctx);
  const out = { ...(theme || {}) };
  if (!(minRatio > 0)) return out;
  for (const STEP of [0.05, 0.025, 0.0125, 0.00625, 0.003, 0.0015, 0.001]) {
    for (let pass = 0; pass < 60; pass++) {
      const before = contrastDeficit(out, minRatio);
      if (before <= 1e-6) return out;
      const owners = new Set();
      for (const [bgKey, fgKey] of CONTRAST_PAIRS) {
        if (!parseOklch(out[bgKey]) || !parseOklch(out[fgKey])) continue;
        if (getContrastRatio(out[bgKey], out[fgKey]) >= minRatio) continue;
        owners.add(valueOwner(normalized.tokenLinks, fgKey));
        owners.add(valueOwner(normalized.tokenLinks, bgKey));
      }
      let best = null;
      for (const key of owners) {
        if (normalized.lockedTokens.has(key)) continue;
        for (const d of [-STEP, STEP]) {
          const trial = { ...out };
          if (!nudgeLightness(trial, key, d, normalized)) continue;
          const resolved = resolveLinks(trial, normalized.lockedTokens, normalized.tokenLinks);
          const deficit = contrastDeficit(resolved, minRatio);
          if (!best || deficit < best.deficit - 1e-6) best = { deficit, resolved };
        }
      }
      if (!best) break;
      Object.assign(out, best.resolved);
    }
  }
  return out;
}

export function autonomousValueFor(key, theme, currentParams) {
  const base = theme && typeof theme === 'object' ? theme : {};
  const params = currentParams && typeof currentParams === 'object' ? currentParams : {};
  const generated = generateCohesiveTheme(params);
  if (key === '--accent-marker') return base['--primary-fill'] || generated[key];
  const surface = parseOklch(base['--surface-1']) || parseOklch(base['--app-bg']);
  const accentish = TUNER_ACCENT_TYPES.has((TOKEN_MAP[key] || {}).type);
  const anchor = accentish ? parseOklch(base['--primary-fill']) || surface : surface;
  if (!anchor) return generated[key] || base[key];
  const own = generateCohesiveTheme({
    ...params,
    hue: anchor.h,
    temperature: 0,
    harmony: accentish ? 'monochromatic' : params.harmony,
    mode: anchor.l >= 0.5 ? 'light' : 'dark',
  });
  return own[key] || generated[key] || base[key];
}

export function shuffleWithinTheme(pre, lockedTokens, tokenLinks, floor) {
  const locked = asSet(lockedTokens);
  const links = asLinks(tokenLinks);
  const contrastFloor = Number(floor) > 0 ? Number(floor) : 0;
  const theme = pre && typeof pre === 'object' ? pre : {};
  const unitKeys = (u) => (Array.isArray(u) ? u : [u]);
  const eligible = (band) =>
    band.filter((u) => unitKeys(u).every((k) => !locked.has(k) && !links[k]));

  const candidate = () => {
    const next = { ...theme };
    SHUFFLE_BANDS.forEach((band) => {
      const units = eligible(band);
      const values = units.map((u) => theme[unitKeys(u)[0]]);
      for (let i = values.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = values[i];
        values[i] = values[j];
        values[j] = tmp;
      }
      units.forEach((u, i) =>
        unitKeys(u).forEach((k) => {
          next[k] = values[i];
        }),
      );
    });
    return next;
  };

  const deficitOf = (trial) => contrastDeficit(resolveLinks(trial, locked, links), contrastFloor);
  const baseline = deficitOf(theme);
  let next = null;
  let best = null;
  let bestDeficit = Infinity;

  for (let attempt = 0; attempt < 120 && !next; attempt++) {
    const trial = candidate();
    const d = deficitOf(trial);
    if (d < bestDeficit && Object.keys(trial).some((k) => trial[k] !== theme[k])) {
      best = trial;
      bestDeficit = d;
    }
    if (d <= 1e-6) next = trial;
  }

  if (!next) {
    search: for (const band of SHUFFLE_BANDS) {
      const units = eligible(band);
      for (let i = 0; i < units.length; i++) {
        for (let j = i + 1; j < units.length; j++) {
          const a = unitKeys(units[i]);
          const b = unitKeys(units[j]);
          const trial = { ...theme };
          a.forEach((k) => {
            trial[k] = theme[b[0]];
          });
          b.forEach((k) => {
            trial[k] = theme[a[0]];
          });
          const d = deficitOf(trial);
          if (d < bestDeficit) {
            best = trial;
            bestDeficit = d;
          }
          if (d <= 1e-6) {
            next = trial;
            break search;
          }
        }
      }
    }
  }

  let degraded = false;
  if (!next && best && bestDeficit <= baseline + 1e-6) {
    next = best;
    degraded = true;
  }
  return { next, degraded };
}

================================================================================
# FILE: src/engine/tuner.js
================================================================================

/**
 * @file tuner.js
 * Responsibility: Global OKLCH Tuner (Hue shift, Chroma gain, Lightness shift)
 * and all 8 colour after-effects (Contrast, Separation, Dehaze/dullness,
 * Vibrance, Warmth/temperature, Black point/lift, White point/gain, Gamma)
 * across the 6 token type scopes (`surface`, `text`, `action`, `border`, `accent`, `status`).
 *
 * Public contract:
 * - Exports `TUNER_DEFAULTS`, `TUNER_FX_KEYS`, `TUNER_IDS`, `applyThemeOffsets`,
 *   and `computeTunerProposal`.
 * - Invariant: All transforms are pure functions of a frozen `tunerBase`,
 *   preventing repeated drag accumulation/drift.
 * - Invariant: Locked tokens and coupled fill/marker pairs are respected.
 * - Invariant: `lockedSet` / `tunerScopes` may be Sets, deserialized arrays or
 *   omitted entirely; they are normalized on entry so no caller can trigger a
 *   `TypeError` on `.has()`.
 */

import { TOKENS, TOKEN_MAP, COUPLED_TOKENS, TUNER_ACCENT_TYPES } from './presets.js';
import { clamp, parseOklch, hexToOklch, gamutSafeCss } from './color-math.js';

export const TUNER_DEFAULTS = {
  'sh-hue': 0,
  'sh-chroma': 1,
  'sh-light': 0,
  'sh-fx-contrast': 1,
  'sh-fx-separation': 1,
  'sh-fx-dehaze': 0,
  'sh-fx-vibrance': 0,
  'sh-fx-warmth': 0,
  'sh-fx-lift': 0,
  'sh-fx-gain': 1,
  'sh-fx-gamma': 1,
};

export const TUNER_FX_KEYS = ['contrast', 'separation', 'dehaze', 'vibrance', 'warmth', 'lift', 'gain', 'gamma'];
export const TUNER_IDS = ['hue', 'chroma', 'light', ...TUNER_FX_KEYS.map((k) => 'fx-' + k)].map((k) => 'sh-' + k);

export function applyThemeOffsets(theme, hueShift, chromaGain, lightShift, fx = {}) {
  const source = theme && typeof theme === 'object' ? theme : {};
  const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
  const separation = clamp(num(fx.separation, 1), 0.5, 2);
  const vibrance = clamp(num(fx.vibrance, 0), -0.5, 1);
  const dehaze = clamp(num(fx.dehaze, 0), 0, 0.6);
  const contrast = clamp(num(fx.contrast, 1), 0.5, 1.8);
  const lift = clamp(num(fx.lift, 0), 0, 0.2);
  const gain = clamp(num(fx.gain, 1), 0.8, 1);
  const gamma = clamp(num(fx.gamma, 1), 0.5, 2);
  const warmth = clamp(num(fx.warmth, 0), -30, 30);

  const out = {};
  for (const [key, value] of Object.entries(source)) {
    const ok = parseOklch(value) || (typeof value === 'string' && value.startsWith('#') ? hexToOklch(value) : null);
    if (!ok) {
      out[key] = value;
      continue;
    }
    let l = clamp(ok.l + lightShift, 0, 1);
    let c = clamp(ok.c * chromaGain, 0, 0.4);
    let h = (((ok.h + hueShift) % 360) + 360) % 360;

    if (separation !== 1) {
      const accent = TUNER_ACCENT_TYPES.has((TOKEN_MAP[key] || {}).type);
      c = accent ? clamp(c * separation, 0, 0.4) : clamp(c / separation, 0, 0.4);
    }
    if (vibrance !== 0) {
      c = clamp(c + vibrance * 0.18 * Math.pow(1 - c / 0.4, 2), 0, 0.4);
    }
    if (dehaze !== 0) {
      c = clamp(c * (1 - dehaze), 0, 0.4);
      l = clamp(0.6 + (l - 0.6) * (1 - 0.5 * dehaze), 0, 1);
    }
    if (contrast !== 1) {
      l = clamp(0.6 + (l - 0.6) * contrast, 0, 1);
    }
    if (lift !== 0 || gain !== 1 || gamma !== 1) {
      l = clamp(lift + (gain - lift) * Math.pow(l, 1 / gamma), 0, 1);
    }
    if (warmth !== 0) {
      h = (((h + warmth * 0.75) % 360) + 360) % 360;
    }

    out[key] = gamutSafeCss(l, c, h);
  }
  return out;
}

export function computeTunerProposal(base, sliderValues, lockedSet, tunerScopes) {
  const source = base && typeof base === 'object' ? base : {};
  const sliders = sliderValues && typeof sliderValues === 'object' ? sliderValues : {};
  const locked = lockedSet instanceof Set ? lockedSet : new Set(Array.isArray(lockedSet) ? lockedSet : []);
  const scopes = tunerScopes instanceof Set ? tunerScopes : new Set(Array.isArray(tunerScopes) ? tunerScopes : []);
  const fx = {};
  TUNER_FX_KEYS.forEach((k) => {
    fx[k] = Number(sliders['sh-fx-' + k] ?? TUNER_DEFAULTS['sh-fx-' + k]);
  });
  const proposed = applyThemeOffsets(
    source,
    Number(sliders['sh-hue'] ?? 0),
    Number(sliders['sh-chroma'] ?? 1),
    Number(sliders['sh-light'] ?? 0),
    fx,
  );
  const next = { ...source };
  const allowed = (t) => {
    if (locked.has(t.key)) return false;
    if (scopes.has(t.type)) return true;
    const mate = COUPLED_TOKENS[t.key];
    return !!mate && !locked.has(mate) && scopes.has((TOKEN_MAP[mate] || {}).type);
  };
  TOKENS.forEach((t) => {
    if (!allowed(t)) return;
    if (t.key in proposed) next[t.key] = proposed[t.key];
  });
  return next;
}

================================================================================
# FILE: src/shared/color-formats.js
================================================================================

/**
 * @file color-formats.js
 * Responsibility: Lossless conversion between OKLCH, HEX, RGB, and HSL plus
 * raw channel serialization (`rgb-channels` / `hsl-channels`) with alpha preservation.
 *
 * Public contract:
 * - Exports `parseAnyColor`, `formatOklchAs`, `rgbToHsl`, `hslToRgb`,
 *   `serializeTokenColor`, `clamp01`, and `normalizeHue`.
 * - Alpha `a` is preserved in `[0, 1]` whenever present and < 1.
 *
 * Design notes:
 * - Uses the exact Björn Ottosson OKLab/OKLCH matrices from the core engine so
 *   1-click UI conversions never drift from engine math.
 * - Preserves comma vs. space channel delimiters on raw channel tokens
 *   (e.g. `24, 24, 27` vs `24 24 27`) so `rgba(var(--x), .5)` and
 *   `rgb(var(--x) / .5)` both remain syntactically valid CSS.
 */

export const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
export const clamp01 = (v) => clamp(v, 0, 1);
export const normalizeHue = (h) => ((h % 360) + 360) % 360;

function srgbTransfer(v) {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}
function srgbTransferInv(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function oklchToRgbObj(l, c, h, a = 1) {
  const rad = (normalizeHue(h) * Math.PI) / 180;
  const okA = c * Math.cos(rad);
  const okB = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * okA + 0.2158037573 * okB;
  const m_ = l - 0.1055613458 * okA - 0.0638541728 * okB;
  const s_ = l - 0.0894841775 * okA - 1.2914855480 * okB;
  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;
  const lr = clamp01(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3);
  const lg = clamp01(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3);
  const lb = clamp01(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3);
  return {
    r: Math.round(srgbTransfer(lr) * 255),
    g: Math.round(srgbTransfer(lg) * 255),
    b: Math.round(srgbTransfer(lb) * 255),
    a: clamp01(Number.isFinite(a) ? a : 1),
  };
}

export function rgbToOklchObj(r, g, b, a = 1) {
  const lr = srgbTransferInv(r / 255);
  const lg = srgbTransferInv(g / 255);
  const lb = srgbTransferInv(b / 255);
  const l_ = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m_ = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s_ = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l3 = Math.cbrt(l_);
  const m3 = Math.cbrt(m_);
  const s3 = Math.cbrt(s_);
  const l = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3;
  const okA = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3;
  const okB = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3;
  let h = (Math.atan2(okB, okA) * 180) / Math.PI;
  if (h < 0) h += 360;
  return {
    l: clamp01(l),
    c: Math.max(0, Math.sqrt(okA * okA + okB * okB)),
    h,
    a: clamp01(Number.isFinite(a) ? a : 1),
  };
}

export function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
  }
  return {
    h: Math.round(normalizeHue(h)),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export function hslToRgb(h, s, l) {
  const hn = normalizeHue(h) / 360;
  const sn = clamp01(s / 100);
  const ln = clamp01(l / 100);
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return { r: v, g: v, b: v };
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return {
    r: Math.round(hue2rgb(hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(hn) * 255),
    b: Math.round(hue2rgb(hn - 1 / 3) * 255),
  };
}

function parseAlphaToken(raw) {
  if (raw == null || raw === '') return 1;
  const s = String(raw).trim();
  if (s.endsWith('%')) return clamp01(parseFloat(s) / 100);
  return clamp01(parseFloat(s));
}

/**
 * Parse any CSS color string (oklch, hex, rgb/rgba, hsl/hsla, color(srgb ...))
 * into `{ l, c, h, a }` or null.
 */
export function parseAnyColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (!s) return null;
  if (s === 'transparent') return { l: 0, c: 0, h: 0, a: 0 };

  // oklch(L C H [/ A]) where L can be 0..1 or 0%..100%
  if (s.startsWith('oklch(')) {
    const inner = s.slice(6, -1).trim();
    const [coordsPart, alphaPart] = inner.split('/');
    const parts = coordsPart.trim().split(/\s+/);
    if (parts.length >= 3) {
      let l = parseFloat(parts[0]);
      if (parts[0].endsWith('%')) l /= 100;
      const c = parseFloat(parts[1]);
      let h = parseFloat(parts[2]);
      if (parts[2].endsWith('rad')) h = (h * 180) / Math.PI;
      if (parts[2].endsWith('turn')) h *= 360;
      const a = alphaPart != null ? parseAlphaToken(alphaPart) : 1;
      if ([l, c, h, a].every(Number.isFinite)) {
        return { l: clamp01(l), c: Math.max(0, c), h: normalizeHue(h), a };
      }
    }
  }

  // #RGB, #RGBA, #RRGGBB, #RRGGBBAA
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (/^[a-f\d]{3,4}$/i.test(hex)) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      return rgbToOklchObj(r, g, b, a);
    }
    if (/^[a-f\d]{6}([a-f\d]{2})?$/i.test(hex)) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return rgbToOklchObj(r, g, b, a);
    }
  }

  // rgb(...) / rgba(...)
  const rgbMatch = /^rgba?\((.+)\)$/i.exec(s);
  if (rgbMatch) {
    const inner = rgbMatch[1].trim();
    const [main, slashAlpha] = inner.split('/');
    const nums = main.trim().split(/[\s,]+/).filter(Boolean);
    if (nums.length >= 3) {
      const to255 = (tok) => (tok.endsWith('%') ? (parseFloat(tok) / 100) * 255 : parseFloat(tok));
      const r = clamp(Math.round(to255(nums[0])), 0, 255);
      const g = clamp(Math.round(to255(nums[1])), 0, 255);
      const b = clamp(Math.round(to255(nums[2])), 0, 255);
      const a = slashAlpha != null ? parseAlphaToken(slashAlpha) : nums[3] != null ? parseAlphaToken(nums[3]) : 1;
      if ([r, g, b, a].every(Number.isFinite)) return rgbToOklchObj(r, g, b, a);
    }
  }

  // hsl(...) / hsla(...)
  const hslMatch = /^hsla?\((.+)\)$/i.exec(s);
  if (hslMatch) {
    const inner = hslMatch[1].trim();
    const [main, slashAlpha] = inner.split('/');
    const nums = main.trim().split(/[\s,]+/).filter(Boolean);
    if (nums.length >= 3) {
      const h = parseFloat(nums[0]);
      const sat = parseFloat(nums[1]);
      const lit = parseFloat(nums[2]);
      const a = slashAlpha != null ? parseAlphaToken(slashAlpha) : nums[3] != null ? parseAlphaToken(nums[3]) : 1;
      if ([h, sat, lit, a].every(Number.isFinite)) {
        const { r, g, b } = hslToRgb(h, sat, lit);
        return rgbToOklchObj(r, g, b, a);
      }
    }
  }

  // color(srgb r g b [/ a])
  const srgbMatch = /^color\(\s*srgb\s+([^)]+)\)$/i.exec(s);
  if (srgbMatch) {
    const [main, slashAlpha] = srgbMatch[1].trim().split('/');
    const nums = main.trim().split(/\s+/);
    if (nums.length >= 3) {
      const r = clamp(Math.round(parseFloat(nums[0]) * 255), 0, 255);
      const g = clamp(Math.round(parseFloat(nums[1]) * 255), 0, 255);
      const b = clamp(Math.round(parseFloat(nums[2]) * 255), 0, 255);
      const a = slashAlpha != null ? parseAlphaToken(slashAlpha) : 1;
      if ([r, g, b, a].every(Number.isFinite)) return rgbToOklchObj(r, g, b, a);
    }
  }

  return null;
}

export function roundAlpha(a) {
  return Math.round(clamp01(a) * 1000) / 1000;
}

/**
 * Format an OKLCH object `{ l, c, h, a? }` into `oklch` | `hex` | `rgb` | `hsl`.
 */
export function formatOklchAs(ok, format = 'oklch') {
  if (!ok) return '';
  const a = ok.a != null ? roundAlpha(ok.a) : 1;
  const hasAlpha = a < 0.999;

  if (format === 'oklch') {
    const l = Math.round(clamp01(ok.l) * 1000) / 1000;
    const c = Math.round(clamp(ok.c, 0, 0.4) * 1000) / 1000;
    const h = Math.round(normalizeHue(ok.h) * 10) / 10;
    const hNorm = h >= 360 ? 0 : h;
    return hasAlpha ? `oklch(${l} ${c} ${hNorm} / ${a})` : `oklch(${l} ${c} ${hNorm})`;
  }

  const { r, g, b } = oklchToRgbObj(ok.l, ok.c, ok.h, a);
  if (format === 'hex') {
    const hex2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    const base = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    return hasAlpha ? base + hex2(Math.round(a * 255)) : base;
  }
  if (format === 'rgb') {
    return hasAlpha ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`;
  }
  if (format === 'hsl') {
    const hsl = rgbToHsl(r, g, b);
    return hasAlpha
      ? `hsla(${hsl.h}, ${hsl.s}%, ${hsl.l}%, ${a})`
      : `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`;
  }
  return formatOklchAs(ok, 'oklch');
}

/**
 * Serialize an OKLCH color back into the website token's native formatKind:
 * - 'color' -> CSS `oklch(L C H [/ a])`
 * - 'rgb-channels' -> `"R, G, B"` or `"R G B"` matching rawValue delimiter
 * - 'hsl-channels' -> `"H, S%, L%"` or `"H S% L%"` matching rawValue delimiter
 */
export function serializeTokenColor(ok, formatKind = 'color', rawValueHint = '') {
  if (typeof ok === 'string') {
    if (ok === 'transparent' || ok === 'none') {
      if (formatKind === 'rgb-channels') return '0, 0, 0';
      if (formatKind === 'hsl-channels') return '0 0% 0%';
      return 'transparent';
    }
    const parsed = parseAnyColor(ok);
    if (!parsed) return ok;
    ok = parsed;
  }
  const hasComma = String(rawValueHint || '').includes(',');
  if (formatKind === 'rgb-channels') {
    const { r, g, b } = oklchToRgbObj(ok.l, ok.c, ok.h, ok.a);
    return hasComma ? `${r}, ${g}, ${b}` : `${r} ${g} ${b}`;
  }
  if (formatKind === 'hsl-channels') {
    const { r, g, b } = oklchToRgbObj(ok.l, ok.c, ok.h, ok.a);
    const { h, s, l } = rgbToHsl(r, g, b);
    return hasComma ? `${h}, ${s}%, ${l}%` : `${h} ${s}% ${l}%`;
  }
  return formatOklchAs(ok, 'oklch');
}

================================================================================
# FILE: src/shared/protocol.js
================================================================================

/**
 * @file protocol.js
 * Responsibility: Single source of truth for all Chrome runtime/tab message
 * types and payload contracts across background, content scripts, and UI pages.
 *
 * Public contract:
 * - Exports frozen `MSG` enum and `createErrorResponse` / `createOkResponse`.
 * - Every cross-context message uses `{ type: MSG.*, ...payload }`.
 *
 * Design notes:
 * - Content scripts cannot import ES modules directly without exposing files via
 *   web_accessible_resources, so content scripts mirror these exact string
 *   literals and reference this file in their headers as the canonical spec.
 */

export const MSG = Object.freeze({
  // Content <-> Background
  FETCH_CSS: 'CS_FETCH_CSS',
  UPDATE_BADGE: 'CS_UPDATE_BADGE',
  PROJECT_SAVED_THEME: 'CS_PROJECT_SAVED_THEME',

  // UI -> Content (via chrome.tabs.sendMessage)
  GET_TAB_STATE: 'UI_GET_TAB_STATE',
  RESCAN_TOKENS: 'UI_RESCAN_TOKENS',
  APPLY_LIVE_THEME: 'UI_APPLY_LIVE_THEME',
  CLEAR_LIVE_THEME: 'UI_CLEAR_LIVE_THEME',
  SET_SITE_PAUSED: 'UI_SET_SITE_PAUSED',
  TOGGLE_INSPECTOR: 'UI_TOGGLE_INSPECTOR',
  HIGHLIGHT_TOKEN_USAGE: 'UI_HIGHLIGHT_TOKEN_USAGE',
  CLEAR_HIGHLIGHTS: 'UI_CLEAR_HIGHLIGHTS',
  RELOAD_SAVED_THEME: 'UI_RELOAD_SAVED_THEME',

  // Content -> UI / Background (broadcasts)
  TAB_TOKENS_UPDATED: 'CS_TAB_TOKENS_UPDATED',
  TAB_MODE_CHANGED: 'CS_TAB_MODE_CHANGED',
  INSPECTOR_TOKEN_PICKED: 'CS_INSPECTOR_TOKEN_PICKED',
  INSPECTOR_CLOSED: 'CS_INSPECTOR_CLOSED',

  // UI <-> UI sync (when Popup, Side Panel, and Editor Tab are open together)
  STUDIO_STATE_SYNC: 'UI_STUDIO_STATE_SYNC',
  FOCUS_TOKEN_IN_STUDIO: 'UI_FOCUS_TOKEN_IN_STUDIO',

  // UI -> Background
  GET_ACTIVE_TAB_INFO: 'UI_GET_ACTIVE_TAB_INFO',
});

export function createOkResponse(data = {}) {
  return { ok: true, ...data };
}

export function createErrorResponse(error) {
  return { ok: false, error: error instanceof Error ? error.message : String(error || 'Unknown error') };
}

================================================================================
# FILE: src/shared/scopes.js
================================================================================

/**
 * @file scopes.js
 * Responsibility: URL parsing, 4-level scope key construction, specificity
 * matching (`path` > `subdomain` > `domain` > `global`), and strict light/dark
 * theme lookup.
 *
 * Public contract:
 * - Exports `SCOPE_TYPES`, `parseUrlParts`, `registrableDomain`, `buildScopeKey`,
 *   `normalizePathPrefix`, `matchesScope`, `resolveThemeForUrl`,
 *   `listMatchingScopesForUrl`, and `describeScope`.
 * - Invariant: `path` > `subdomain` > `domain` > `global`.
 * - Invariant: Only themes whose `mode` strictly matches `activeMode`
 *   ('light' | 'dark') can ever resolve. Light and Dark never cross-apply.
 *
 * Design notes:
 * - `injector.js` (classic `document_start` script) maintains an identical
 *   copy of the matching logic so FOUC prevention runs before any module load.
 * - Common multi-label public suffixes (co.uk, com.au, etc.) are handled
 *   compactly without bundling the full Public Suffix List.
 */

export const SCOPE_TYPES = Object.freeze(['path', 'subdomain', 'domain', 'global']);

const TWO_LABEL_SLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'co.nz', 'org.nz', 'govt.nz',
  'com.br', 'org.br', 'net.br',
  'com.cn', 'net.cn', 'org.cn',
  'co.in', 'org.in', 'net.in',
  'co.za', 'com.mx', 'com.sg', 'com.hk', 'com.tw',
]);

/**
 * Extract the registrable domain (eTLD+1 heuristic) from a hostname.
 * IP addresses and single-label hosts (localhost) return themselves.
 */
export function registrableDomain(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return '';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || !host.includes('.')) {
    return host;
  }
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join('.');
  if (TWO_LABEL_SLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

/**
 * Normalize a pathname prefix for path-scoped rules: always starts with `/`,
 * strips trailing `/` unless it is root `/`.
 */
export function normalizePathPrefix(pathInput) {
  let p = String(pathInput || '/').trim();
  const qIdx = p.indexOf('?');
  if (qIdx !== -1) p = p.slice(0, qIdx);
  const hIdx = p.indexOf('#');
  if (hIdx !== -1) p = p.slice(0, hIdx);
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

/**
 * Parse a URL string into normalized hostname, registrable domain, and pathname.
 */
export function parseUrlParts(urlStr) {
  try {
    const u = new URL(String(urlStr || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return { valid: false, protocol: u.protocol, hostname: '', domain: '', pathname: '/' };
    }
    const hostname = u.hostname.toLowerCase();
    return {
      valid: true,
      protocol: u.protocol,
      hostname,
      domain: registrableDomain(hostname),
      pathname: normalizePathPrefix(u.pathname || '/'),
    };
  } catch {
    return { valid: false, protocol: '', hostname: '', domain: '', pathname: '/' };
  }
}

/**
 * Build canonical scope key for storage under `byScope[type][key]`.
 * For `path`: `<hostname><normalizedPathPrefix>` (e.g. `google.com/aimode`).
 * For `subdomain`: `<hostname>` (e.g. `docs.google.com`).
 * For `domain`: `<registrableDomain>` (e.g. `google.com`).
 * For `global`: `'global'`.
 */
export function buildScopeKey(scopeType, urlOrHost, customPath = null) {
  const parts = String(urlOrHost || '').includes('://')
    ? parseUrlParts(urlOrHost)
    : parseUrlParts('https://' + String(urlOrHost || '').replace(/^\/+/, ''));

  if (scopeType === 'global') return 'global';
  if (!parts.valid) return '';
  if (scopeType === 'domain') return parts.domain;
  if (scopeType === 'subdomain') return parts.hostname;
  if (scopeType === 'path') {
    const path = customPath != null ? normalizePathPrefix(customPath) : parts.pathname;
    return parts.hostname + (path === '/' ? '/' : path);
  }
  return '';
}

/**
 * Check whether a saved `(scopeType, scopeKey)` matches a target URL's parsed parts.
 */
export function matchesScope(scopeType, scopeKey, urlParts) {
  if (!urlParts || !urlParts.valid) return false;
  if (scopeType === 'global') return true;
  if (!scopeKey) return false;

  if (scopeType === 'domain') {
    return urlParts.domain === scopeKey || urlParts.hostname === scopeKey || urlParts.hostname.endsWith('.' + scopeKey);
  }
  if (scopeType === 'subdomain') {
    return urlParts.hostname === scopeKey;
  }
  if (scopeType === 'path') {
    const slash = scopeKey.indexOf('/');
    const targetHost = slash === -1 ? scopeKey : scopeKey.slice(0, slash);
    const targetPath = slash === -1 ? '/' : normalizePathPrefix(scopeKey.slice(slash));
    const hostOk = urlParts.hostname === targetHost || urlParts.domain === targetHost;
    if (!hostOk) return false;
    if (targetPath === '/') return true;
    return urlParts.pathname === targetPath || urlParts.pathname.startsWith(targetPath + '/');
  }
  return false;
}

/**
 * Resolve the single highest-precedence saved theme matching `(url, activeMode)`.
 * Precedence: path (longest matching path first) > subdomain > domain > global.
 * Strictly filters by `mode === activeMode`.
 */
export function resolveThemeForUrl(data, url, activeMode) {
  const mode = activeMode === 'light' ? 'light' : 'dark';
  const parts = parseUrlParts(url);
  if (!parts.valid || !data || !data.themes) return null;

  const byScope = data.themes.byScope || {};

  // 1. Path scope (most specific, longest path wins on nested paths)
  const pathMap = byScope.path || {};
  let bestPathEntry = null;
  let bestPathLen = -1;
  for (const [scopeKey, modesObj] of Object.entries(pathMap)) {
    const entry = modesObj && modesObj[mode];
    if (!entry) continue;
    if (matchesScope('path', scopeKey, parts) && scopeKey.length > bestPathLen) {
      bestPathLen = scopeKey.length;
      bestPathEntry = { scopeType: 'path', scopeKey, theme: entry };
    }
  }
  if (bestPathEntry) return bestPathEntry;

  // 2. Subdomain scope
  const subMap = byScope.subdomain || {};
  for (const [scopeKey, modesObj] of Object.entries(subMap)) {
    const entry = modesObj && modesObj[mode];
    if (entry && matchesScope('subdomain', scopeKey, parts)) {
      return { scopeType: 'subdomain', scopeKey, theme: entry };
    }
  }

  // 3. Domain scope
  const domMap = byScope.domain || {};
  for (const [scopeKey, modesObj] of Object.entries(domMap)) {
    const entry = modesObj && modesObj[mode];
    if (entry && matchesScope('domain', scopeKey, parts)) {
      return { scopeType: 'domain', scopeKey, theme: entry };
    }
  }

  // 4. Global scope
  const globalEntry = data.themes.global && data.themes.global[mode];
  if (globalEntry) {
    return { scopeType: 'global', scopeKey: 'global', theme: globalEntry };
  }

  return null;
}

/**
 * Return all saved themes matching the given URL, grouped strictly into `light` and `dark`.
 * Used by Popup and Library to show Light and Dark themes separately.
 */
export function listMatchingScopesForUrl(data, url) {
  const result = { light: [], dark: [] };
  const parts = parseUrlParts(url);
  if (!parts.valid || !data || !data.themes) return result;
  const byScope = data.themes.byScope || {};

  for (const mode of ['light', 'dark']) {
    for (const scopeType of ['path', 'subdomain', 'domain']) {
      const map = byScope[scopeType] || {};
      for (const [scopeKey, modesObj] of Object.entries(map)) {
        const entry = modesObj && modesObj[mode];
        if (entry && matchesScope(scopeType, scopeKey, parts)) {
          result[mode].push({ scopeType, scopeKey, theme: entry });
        }
      }
    }
    const gEntry = data.themes.global && data.themes.global[mode];
    if (gEntry) {
      result[mode].push({ scopeType: 'global', scopeKey: 'global', theme: gEntry });
    }
  }
  return result;
}

export function describeScope(scopeType, scopeKey) {
  if (scopeType === 'global') return 'Global (all websites)';
  if (scopeType === 'domain') return `Domain (${scopeKey})`;
  if (scopeType === 'subdomain') return `Subdomain (${scopeKey})`;
  if (scopeType === 'path') return `Path (${scopeKey})`;
  return scopeKey || scopeType;
}

================================================================================
# FILE: src/shared/storage.js
================================================================================

/**
 * @file storage.js
 * Responsibility: Persistent `chrome.storage.local` repository for saved themes
 * (separated strictly by scope and light/dark mode), per-site token metadata,
 * vault/engine preferences, extrapolation copies, and portable JSON export/import.
 *
 * Public contract:
 * - Single storage key `STORAGE_KEY = 'chroma_studio_v1'`.
 * - Exports `loadStore`, `saveStore`, `saveThemeToScope`, `deleteThemeFromScope`,
 *   `extrapolateThemeToScope`, `getSiteMeta`, `updateSiteMeta`, `isSitePaused`,
 *   `setSitePaused`, `exportStoreJson`, and `importStoreJson`.
 * - Invariant: Light and Dark themes are strictly separate; never bundled.
 * - Invariant: Extrapolating creates an independent duplicate copy (no sync).
 *
 * Design notes:
 * - Zero `localStorage` usage; everything lives in `chrome.storage.local` with
 *   `unlimitedStorage` so large multi-site token sets never hit 5MB caps.
 * - Background state is never held solely in ephemeral service worker memory.
 */

import { buildScopeKey, parseUrlParts } from './scopes.js';

export const STORAGE_KEY = 'chroma_studio_v1';
export const SCHEMA_VERSION = 1;

export function createEmptyStore() {
  return {
    version: SCHEMA_VERSION,
    themes: {
      byScope: {
        path: {},
        subdomain: {},
        domain: {},
      },
      global: {},
      shared: {},
    },
    siteMeta: {},
    pausedHosts: [],
    vault: [],
    enginePrefs: {
      harmony: 'monochromatic',
      spread: 30,
      paletteParams: { hue: 340, chroma: 0.15, lift: 0.05, gamma: 1, gain: 0.95, temperature: -10 },
      shuffleMode: 'full',
      pastelTone: 'light',
      creativeRules: { splitHues: true, vividSurfaces: true, splitPolarity: false, wildStatus: false },
      creativeContrast: 3,
      contrastOn: true,
      playSpeed: 5,
      shuffleBounds: { minHue: 0, maxHue: 360, minChroma: 0, maxChroma: 0.3, minLight: 0.05, maxLight: 0.98 },
      randomizeSelection: null,
      readoutFormat: 'oklch',
    },
  };
}

function normalizeStore(raw) {
  const base = createEmptyStore();
  if (!raw || typeof raw !== 'object') return base;
  const themes = raw.themes && typeof raw.themes === 'object' ? raw.themes : {};
  const byScope = themes.byScope && typeof themes.byScope === 'object' ? themes.byScope : {};
  return {
    version: SCHEMA_VERSION,
    themes: {
      byScope: {
        path: byScope.path && typeof byScope.path === 'object' ? byScope.path : {},
        subdomain: byScope.subdomain && typeof byScope.subdomain === 'object' ? byScope.subdomain : {},
        domain: byScope.domain && typeof byScope.domain === 'object' ? byScope.domain : {},
      },
      global: themes.global && typeof themes.global === 'object' ? themes.global : {},
      shared: themes.shared && typeof themes.shared === 'object' ? themes.shared : {},
    },
    siteMeta: raw.siteMeta && typeof raw.siteMeta === 'object' ? raw.siteMeta : {},
    pausedHosts: Array.isArray(raw.pausedHosts) ? raw.pausedHosts : [],
    vault: Array.isArray(raw.vault) ? raw.vault : [],
    enginePrefs: {
      ...base.enginePrefs,
      ...(raw.enginePrefs && typeof raw.enginePrefs === 'object' ? raw.enginePrefs : {}),
    },
  };
}

export async function loadStore() {
  const res = await chrome.storage.local.get([STORAGE_KEY]);
  return normalizeStore(res[STORAGE_KEY]);
}

export async function saveStore(store) {
  const normalized = normalizeStore(store);
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  return normalized;
}

export function createEmptySiteMeta() {
  return {
    nicknames: {},
    categories: {},
    customCategories: [],
    pins: {},
    links: {},
    locked: [],
    manualOverrides: {},
  };
}

export function siteMetaKeyForUrl(url) {
  const parts = parseUrlParts(url);
  return parts.valid ? parts.domain || parts.hostname : '';
}

export function getSiteMeta(store, siteKey) {
  const base = createEmptySiteMeta();
  const raw = siteKey && store.siteMeta ? store.siteMeta[siteKey] : null;
  if (!raw || typeof raw !== 'object') return base;
  return {
    nicknames: { ...(raw.nicknames || {}) },
    categories: { ...(raw.categories || {}) },
    customCategories: Array.isArray(raw.customCategories) ? [...raw.customCategories] : [],
    pins: { ...(raw.pins || {}) },
    links: { ...(raw.links || {}) },
    locked: Array.isArray(raw.locked) ? [...raw.locked] : [],
    manualOverrides: { ...(raw.manualOverrides || {}) },
  };
}

export async function updateSiteMeta(siteKey, patchOrUpdater) {
  if (!siteKey) return createEmptySiteMeta();
  const store = await loadStore();
  const current = getSiteMeta(store, siteKey);
  const next = typeof patchOrUpdater === 'function' ? patchOrUpdater(current) : { ...current, ...patchOrUpdater };
  store.siteMeta[siteKey] = next;
  await saveStore(store);
  return next;
}

export function isHostPaused(store, hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  return Array.isArray(store.pausedHosts) && store.pausedHosts.includes(host);
}

export async function setHostPaused(hostname, paused) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  const store = await loadStore();
  const set = new Set(store.pausedHosts || []);
  if (paused) set.add(host);
  else set.delete(host);
  store.pausedHosts = [...set];
  await saveStore(store);
  return paused;
}

/**
 * Save a theme strictly into `(scopeType, scopeKey, mode)`.
 * `themePayload` stores both canonical 17 `engineTokens` and concrete `siteTokens`
 * plus `selectors` so `injector.js` can apply instantly at `document_start`.
 */
export async function saveThemeToScope(scopeType, scopeKey, mode, themePayload) {
  const m = mode === 'light' ? 'light' : 'dark';
  const store = await loadStore();
  const existing =
    scopeType === 'global'
      ? store.themes.global[m]
      : store.themes.byScope[scopeType]?.[scopeKey]?.[m];
  const now = Date.now();
  const entry = {
    id: themePayload.id || existing?.id || 'th-' + Math.random().toString(36).slice(2, 10),
    name: String(themePayload.name || 'Custom theme').trim(),
    mode: m,
    scopeType,
    scopeKey: scopeType === 'global' ? 'global' : scopeKey,
    engineTokens: { ...(themePayload.engineTokens || {}) },
    siteTokens: { ...(themePayload.siteTokens || {}) },
    selectors: themePayload.selectors && typeof themePayload.selectors === 'object' ? { ...themePayload.selectors } : {},
    // Structural half of the hybrid engine: hardcoded/HTML-default declarations
    // re-pointed at synthesized tokens. Persisted so reload re-applies every
    // captured surface/text/border with zero FOUC.
    bindings: Array.isArray(themePayload.bindings) ? themePayload.bindings.map((b) => ({ ...b })) : [],
    links: themePayload.links ? JSON.parse(JSON.stringify(themePayload.links)) : {},
    locked: Array.isArray(themePayload.locked) ? [...themePayload.locked] : [],
    createdAt: themePayload.createdAt || existing?.createdAt || now,
    updatedAt: now,
  };

  if (scopeType === 'global') {
    store.themes.global[m] = entry;
  } else {
    if (!store.themes.byScope[scopeType]) store.themes.byScope[scopeType] = {};
    if (!store.themes.byScope[scopeType][scopeKey]) store.themes.byScope[scopeType][scopeKey] = {};
    store.themes.byScope[scopeType][scopeKey][m] = entry;
  }

  await saveStore(store);
  return { store, entry };
}

export async function deleteThemeFromScope(scopeType, scopeKey, mode) {
  const m = mode === 'light' ? 'light' : 'dark';
  const store = await loadStore();
  if (scopeType === 'global') {
    delete store.themes.global[m];
  } else if (store.themes.byScope[scopeType] && store.themes.byScope[scopeType][scopeKey]) {
    delete store.themes.byScope[scopeType][scopeKey][m];
    if (Object.keys(store.themes.byScope[scopeType][scopeKey]).length === 0) {
      delete store.themes.byScope[scopeType][scopeKey];
    }
  }
  await saveStore(store);
  return store;
}

/**
 * Extrapolate (duplicate) an existing saved theme independently onto another
 * domain, subdomain, or path. No syncing machinery exists between copies.
 */
export async function extrapolateThemeToScope(sourceTheme, targetScopeType, targetInput, customPath = null) {
  if (!sourceTheme) throw new Error('No source theme provided');
  const scopeType = ['path', 'subdomain', 'domain', 'global'].includes(targetScopeType)
    ? targetScopeType
    : 'domain';
  const scopeKey = buildScopeKey(scopeType, targetInput, customPath);
  if (!scopeKey) throw new Error('Invalid target domain or path');

  const copyPayload = {
    ...sourceTheme,
    id: 'th-' + Math.random().toString(36).slice(2, 10),
    extrapolatedFrom: sourceTheme.scopeKey || null,
    // Clear source site's concrete variable names so target site projects cleanly
    // from canonical engineTokens unless target already shares exact var names.
    siteTokens: {},
    selectors: {},
    bindings: [],
  };
  return saveThemeToScope(scopeType, scopeKey, sourceTheme.mode, copyPayload);
}

/**
 * Build clean portable JSON matching the documented backup schema.
 */
export async function exportStoreJson() {
  const store = await loadStore();
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      themes: store.themes,
      siteMeta: store.siteMeta,
      vault: store.vault,
    },
    null,
    2,
  );
}

/**
 * Validate and safely merge an imported JSON backup without wiping unrelated themes.
 */
export async function importStoreJson(rawJsonText) {
  let parsed;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    throw new Error('Invalid JSON syntax.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Backup JSON must be an object.');
  }

  const store = await loadStore();
  let importedCount = 0;

  // Support single-theme JSON import into vault or scope
  if (!parsed.themes && (parsed.engineTokens || parsed.tokens || parsed.siteTokens)) {
    const mode = parsed.mode === 'light' ? 'light' : 'dark';
    const entry = {
      id: parsed.id || 'th-' + Math.random().toString(36).slice(2, 10),
      name: String(parsed.name || 'Imported theme').trim(),
      mode,
      scopeType: parsed.scopeType || null,
      scopeKey: parsed.scopeKey || null,
      engineTokens: { ...(parsed.engineTokens || parsed.tokens || {}) },
      siteTokens: { ...(parsed.siteTokens || {}) },
      selectors: parsed.selectors && typeof parsed.selectors === 'object' ? { ...parsed.selectors } : {},
      bindings: Array.isArray(parsed.bindings) ? parsed.bindings.map((b) => ({ ...b })) : [],
      links: parsed.links ? JSON.parse(JSON.stringify(parsed.links)) : {},
      locked: Array.isArray(parsed.locked) ? [...parsed.locked] : [],
      createdAt: parsed.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
    if (entry.scopeType === 'global') {
      store.themes.global[mode] = entry;
    } else if (entry.scopeType && entry.scopeKey && store.themes.byScope[entry.scopeType]) {
      if (!store.themes.byScope[entry.scopeType][entry.scopeKey]) {
        store.themes.byScope[entry.scopeType][entry.scopeKey] = {};
      }
      store.themes.byScope[entry.scopeType][entry.scopeKey][mode] = entry;
    } else {
      const idx = store.vault.findIndex((v) => v && v.id === entry.id);
      if (idx >= 0) store.vault[idx] = entry;
      else store.vault.push(entry);
    }
    importedCount++;
    await saveStore(store);
    return { importedCount, store };
  }

  if (!parsed.themes || typeof parsed.themes !== 'object') {
    throw new Error('Backup JSON must contain a top-level "themes" object or theme tokens.');
  }

  // Merge byScope (path, subdomain, domain)
  const inByScope = parsed.themes.byScope || {};
  for (const scopeType of ['path', 'subdomain', 'domain']) {
    const srcMap = inByScope[scopeType];
    if (!srcMap || typeof srcMap !== 'object') continue;
    for (const [scopeKey, modesObj] of Object.entries(srcMap)) {
      if (!modesObj || typeof modesObj !== 'object') continue;
      if (!store.themes.byScope[scopeType][scopeKey]) {
        store.themes.byScope[scopeType][scopeKey] = {};
      }
      for (const mode of ['light', 'dark']) {
        if (modesObj[mode] && typeof modesObj[mode] === 'object') {
          store.themes.byScope[scopeType][scopeKey][mode] = {
            ...modesObj[mode],
            mode,
            scopeType,
            scopeKey,
          };
          importedCount++;
        }
      }
    }
  }

  // Merge global
  const inGlobal = parsed.themes.global || {};
  for (const mode of ['light', 'dark']) {
    if (inGlobal[mode] && typeof inGlobal[mode] === 'object') {
      store.themes.global[mode] = { ...inGlobal[mode], mode, scopeType: 'global', scopeKey: 'global' };
      importedCount++;
    }
  }

  // Merge shared
  if (parsed.themes.shared && typeof parsed.themes.shared === 'object') {
    store.themes.shared = { ...store.themes.shared, ...parsed.themes.shared };
  }

  // Merge siteMeta safely
  if (parsed.siteMeta && typeof parsed.siteMeta === 'object') {
    for (const [siteKey, meta] of Object.entries(parsed.siteMeta)) {
      if (!meta || typeof meta !== 'object') continue;
      const existing = getSiteMeta(store, siteKey);
      store.siteMeta[siteKey] = {
        nicknames: { ...existing.nicknames, ...(meta.nicknames || {}) },
        categories: { ...existing.categories, ...(meta.categories || {}) },
        customCategories: [...new Set([...existing.customCategories, ...(meta.customCategories || [])])],
        pins: { ...existing.pins, ...(meta.pins || {}) },
        links: { ...existing.links, ...(meta.links || {}) },
        locked: [...new Set([...existing.locked, ...(meta.locked || [])])],
        manualOverrides: { ...existing.manualOverrides, ...(meta.manualOverrides || {}) },
      };
    }
  }

  // Merge vault entries by id
  if (Array.isArray(parsed.vault)) {
    const seen = new Set(store.vault.map((v) => v && v.id).filter(Boolean));
    for (const item of parsed.vault) {
      if (item && item.id && !seen.has(item.id)) {
        store.vault.push(item);
        seen.add(item.id);
        importedCount++;
      }
    }
  }

  await saveStore(store);
  return { importedCount, store };
}

================================================================================
# FILE: src/ui/editor.css
================================================================================

/**
 * @file editor.css
 * Responsibility: 3-column resizable workspace layout for the Full Editor Tab (`editor.html`).
 */

body.cs-editor {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  background: var(--canvas);
}

.ntb-root {
  --ntb-left-size: 372px;
  --ntb-right-size: 340px;
  display: grid;
  grid-template-columns: var(--ntb-left-size) 8px minmax(0, 1fr) 8px var(--ntb-right-size);
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.ntb-left,
.ntb-preview,
.ntb-right {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  background: var(--surface);
}

.ntb-preview {
  background: var(--canvas);
  padding: 14px 16px;
  overflow-y: auto;
}

.ntb-left {
  border-right: 1px solid var(--stroke);
}

.ntb-right {
  border-left: 1px solid var(--stroke);
}

.ntb-resizer {
  display: grid;
  place-items: center;
  background: var(--canvas);
  cursor: col-resize;
  touch-action: none;
  border-left: 1px solid var(--stroke);
  border-right: 1px solid var(--stroke);
}
.ntb-resizer:hover,
.ntb-resizer[aria-busy="true"] {
  background: rgba(56, 155, 255, 0.16);
}
.ntb-resizer-grip {
  width: 2px;
  height: 36px;
  border-radius: 999px;
  background: var(--stroke-strong);
}

body.ntb-resizing,
body.ntb-resizing * {
  cursor: col-resize !important;
  user-select: none !important;
}

.cs-right-tabs {
  display: flex;
  gap: 4px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--stroke);
  background: var(--surface-2);
  flex: 0 0 auto;
}

.cs-right-tab {
  flex: 1;
  padding: 6px 8px;
  border-radius: var(--r-small);
  border: 1px solid var(--stroke);
  background: var(--fill-1);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 600;
}

.cs-right-tab.is-active {
  background: var(--fill-3);
  color: var(--text);
  border-color: var(--stroke-strong);
}

.cs-right-pane {
  display: none;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
}

.cs-right-pane.is-active {
  display: block;
}

.cs-center-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

@media (max-width: 960px) {
  .ntb-root {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
  .ntb-resizer {
    display: none;
  }
  .ntb-left,
  .ntb-preview,
  .ntb-right {
    border: 0;
    border-bottom: 1px solid var(--stroke);
    overflow: visible;
  }
}

================================================================================
# FILE: src/ui/editor.html
================================================================================

<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Chroma Studio — Full Editor</title>
  <link rel="stylesheet" href="../../vendor/glass/styles.css">
  <link rel="stylesheet" href="./shared-studio.css">
  <link rel="stylesheet" href="./editor.css">
</head>
<body class="cs-editor">

  <header class="cs-header">
    <div class="cs-header-left">
      <span class="cs-brand-dot" aria-hidden="true"></span>
      <strong style="font-size:13px;letter-spacing:0.04em">CHROMA STUDIO</strong>
      <span id="cs-site-host" class="cs-site-host">Connecting...</span>
      <span id="cs-mode-badge" class="cs-pill" data-mode="dark">Dark mode</span>
      <span id="cs-token-count" class="cs-pill">0 tokens</span>
    </div>
    <div class="cs-header-actions">
      <button type="button" id="cs-focus-tab-btn" class="ntb-ctl" title="Switch to target webpage tab">Focus Webpage</button>
      <button type="button" id="cs-rescan-btn" class="ntb-ctl">Rescan</button>
      <button type="button" id="cs-inspect-btn" class="ntb-ctl" aria-pressed="false">Inspect</button>
      <button type="button" id="cs-pause-btn" class="ntb-ctl is-active" aria-pressed="true">Live ON</button>
      <button type="button" id="tk-save" class="ntb-btn is-primary" style="padding:5px 12px">Save to Scope</button>
    </div>
  </header>

  <div id="cs-notice" class="cs-notice" hidden role="status"></div>
  <div id="cs-coverage-banner" class="cs-coverage-banner" hidden>
    <span><strong id="cs-coverage-count">0</strong> uncategorized site tokens not covered by preset.</span>
    <button type="button" id="cs-show-missing-btn" class="ntb-ctl">Inspect Uncategorized</button>
  </div>

  <main class="ntb-root">
    <!-- ── Left Column: Engine Tools ── -->
    <aside id="ntb-left" class="ntb-left" aria-label="Color Studio Tools">
      <nav class="cs-tab-grid-4" role="tablist" aria-label="Builder tools">
        <button type="button" class="ntb-tab is-active" role="tab" aria-selected="true" data-selected="" data-value="editor" data-tab="editor">Editor</button>
        <button type="button" class="ntb-tab" role="tab" aria-selected="false" data-value="generator" data-tab="generator">Generate</button>
        <button type="button" class="ntb-tab" role="tab" aria-selected="false" data-value="shuffler" data-tab="shuffler">Shuffle</button>
        <button type="button" class="ntb-tab" role="tab" aria-selected="false" data-value="scopes" data-tab="scopes">Scopes</button>
      </nav>

      <section class="ntb-panel is-active" data-panel="editor">
        <div class="ntb-edit-target">
          <span class="ntb-edit-target-label">Editing</span>
          <span id="ed-target-name" class="ntb-edit-target-name">Primary Fill</span>
          <code id="ed-target-key" class="ntb-edit-target-key">--primary-fill</code>
        </div>
        <div id="ed-wheel" class="ntb-wheel" tabindex="0" role="slider" aria-label="Hue and Chroma wheel" aria-valuemin="0" aria-valuemax="359" aria-valuenow="0">
          <canvas id="ed-wheel-canvas" class="ntb-wheel-canvas"></canvas>
          <div id="ed-wheel-dot" class="ntb-wheel-dot"></div>
        </div>
        <p class="ntb-wheel-hint">Drag wheel for Hue &amp; Chroma · Arrow keys nudge · Shift ×10</p>

        <div class="ntb-readout">
          <div id="ed-swatch" class="ntb-readout-swatch"></div>
          <div class="ntb-readout-text">
            <div class="ntb-hex-field">
              <input id="ed-hex" type="text" aria-label="Color value" spellcheck="false">
              <button type="button" id="ed-hex-copy" class="ntb-copy-btn">Copy</button>
            </div>
            <div id="ed-oklch" class="ntb-mono"></div>
            <div id="ed-format-tabs" class="ntb-chip-row" style="margin:6px 0 0">
              <button type="button" class="ntb-chip is-active" data-fmt="oklch" aria-pressed="true">OKLCH</button>
              <button type="button" class="ntb-chip" data-fmt="hex" aria-pressed="false">HEX</button>
              <button type="button" class="ntb-chip" data-fmt="rgb" aria-pressed="false">RGB</button>
              <button type="button" class="ntb-chip" data-fmt="hsl" aria-pressed="false">HSL</button>
            </div>
            <div class="ntb-badges">
              <span id="ed-gamut" class="ntb-badge">IN GAMUT</span>
              <span id="ed-contrast" class="ntb-badge">AA</span>
            </div>
          </div>
        </div>

        <div class="ntb-slider-row">
          <label for="ed-l">Lightness <output for="ed-l" id="ed-l-val" class="ntb-mono">0.60</output></label>
          <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
            <input id="ed-l" type="range" min="0" max="1" step="0.001" value="0.6">
          </div>
        </div>
        <div class="ntb-slider-row">
          <label for="ed-c">Chroma <output for="ed-c" id="ed-c-val" class="ntb-mono">0.180</output></label>
          <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
            <input id="ed-c" type="range" min="0" max="0.37" step="0.001" value="0.18">
          </div>
        </div>
        <div class="ntb-slider-row">
          <label for="ed-h">Hue <output for="ed-h" id="ed-h-val" class="ntb-mono">350°</output></label>
          <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
            <input id="ed-h" type="range" min="0" max="360" step="1" value="350">
          </div>
        </div>

        <button type="button" id="ed-advanced-btn" class="ntb-disclosure" aria-expanded="false">
          <span>Alpha &amp; Shades</span>
          <span class="ntb-disclosure-caret">▸</span>
        </button>
        <div id="ed-advanced" hidden>
          <div class="ntb-slider-row">
            <label for="ed-a">Alpha <output for="ed-a" id="ed-a-val" class="ntb-mono">100%</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="ed-a" type="range" min="0" max="1" step="0.01" value="1">
            </div>
          </div>
          <div id="ed-shades" class="ntb-shades"></div>
        </div>

        <div class="ntb-row">
          <button type="button" id="ed-apply" class="ntb-btn is-primary" style="flex:1">Commit Color</button>
        </div>
        <p id="ed-edit-status" class="ntb-edit-status" role="status"></p>
      </section>

      <section class="ntb-panel" data-panel="generator">
        <h2 class="ntb-panel-title">Harmony &amp; Palette Generator</h2>
        <div id="gen-harmonies" class="ntb-chip-row">
          <button type="button" class="ntb-chip is-active" data-harmony="monochromatic" aria-pressed="true">Mono</button>
          <button type="button" class="ntb-chip" data-harmony="analogous" aria-pressed="false">Analogous</button>
          <button type="button" class="ntb-chip" data-harmony="complementary" aria-pressed="false">Complement</button>
          <button type="button" class="ntb-chip" data-harmony="split-complementary" aria-pressed="false">Split-Comp</button>
          <button type="button" class="ntb-chip" data-harmony="triadic" aria-pressed="false">Triadic</button>
          <button type="button" class="ntb-chip" data-harmony="tetradic" aria-pressed="false">Tetradic</button>
        </div>
        <div id="gen-mode" class="ntb-chip-row">
          <button type="button" class="ntb-chip is-active" data-mode="dark" aria-pressed="true">Dark</button>
          <button type="button" class="ntb-chip" data-mode="light" aria-pressed="false">Light</button>
        </div>
        <div class="ntb-row">
          <input id="genux-color" type="color" value="#63231f" aria-label="Seed color picker" style="width:36px;height:30px;padding:0;border:0;background:none">
          <input id="genux-hex" class="ntb-input" type="text" placeholder="#hex or oklch(...)" style="flex:1">
          <button type="button" id="genux-set" class="ntb-ctl">Set</button>
        </div>
        <p id="genux-entry-status" class="ntb-mono"></p>
        <div class="ntb-slider-row">
          <label for="gen-h">Seed Hue <output for="gen-h" id="gen-h-val" class="ntb-mono">340°</output></label>
          <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
            <input id="gen-h" type="range" min="0" max="360" step="1" value="340">
          </div>
        </div>
        <div class="ntb-slider-row">
          <label for="gen-c">Seed Chroma <output for="gen-c" id="gen-c-val" class="ntb-mono">0.150</output></label>
          <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
            <input id="gen-c" type="range" min="0" max="0.35" step="0.002" value="0.15">
          </div>
        </div>
        <div id="gen-palette" class="ntb-palette-strip"></div>
        <div id="genux-contrast-summary" class="ntb-mono" style="margin-bottom:6px"></div>
        <div id="genux-swatch-rack" class="ntb-genux-rack"></div>

        <button type="button" id="gen-advanced-btn" class="ntb-disclosure" aria-expanded="false">
          <span>Lift / Gain / Gamma / Temp</span>
          <span class="ntb-disclosure-caret">▸</span>
        </button>
        <div id="gen-advanced" hidden>
          <div class="ntb-slider-row">
            <label for="gen-spread">Spread <output for="gen-spread" id="gen-spread-val" class="ntb-mono">30°</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="gen-spread" type="range" min="10" max="90" step="1" value="30">
            </div>
          </div>
          <div class="ntb-slider-row">
            <label for="gen-lift">Lift <output for="gen-lift" id="gen-lift-val" class="ntb-mono">0.05</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="gen-lift" type="range" min="0" max="0.2" step="0.005" value="0.05">
            </div>
          </div>
          <div class="ntb-slider-row">
            <label for="gen-gain">Gain <output for="gen-gain" id="gen-gain-val" class="ntb-mono">0.95</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="gen-gain" type="range" min="0.7" max="1" step="0.005" value="0.95">
            </div>
          </div>
          <div class="ntb-slider-row">
            <label for="gen-gamma">Gamma <output for="gen-gamma" id="gen-gamma-val" class="ntb-mono">1.00</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="gen-gamma" type="range" min="0.5" max="1.8" step="0.02" value="1">
            </div>
          </div>
          <div class="ntb-slider-row">
            <label for="gen-temp">Temperature <output for="gen-temp" id="gen-temp-val" class="ntb-mono">-10</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="gen-temp" type="range" min="-30" max="30" step="1" value="-10">
            </div>
          </div>
        </div>

        <div class="ntb-options" style="margin-bottom:10px">
          <button type="button" id="gen-options-btn" class="ntb-options-btn" aria-expanded="false" data-open="false">
            <span class="ntb-options-label">Randomize parameters</span>
            <span class="ntb-options-chevron">▾</span>
          </button>
          <div id="gen-options-panel" class="ntb-options-panel" hidden>
            <div class="ntb-rand-actions">
              <button type="button" id="gen-randomize-all" class="ntb-mini">All</button>
              <button type="button" id="gen-randomize-none" class="ntb-mini">None</button>
            </div>
            <div id="gen-randomize-list" class="ntb-rand-grid"></div>
          </div>
        </div>
        <div class="ntb-row">
          <button type="button" id="gen-generate" class="ntb-btn is-primary" style="flex:1">Generate</button>
          <button type="button" id="gen-random" class="ntb-btn" style="flex:1">Randomize</button>
        </div>
        <div class="ntb-row">
          <button type="button" id="gen-live" class="ntb-ctl is-active" aria-pressed="true">Live: on</button>
          <button type="button" id="gen-apply" class="ntb-ctl">Apply</button>
          <button type="button" id="gen-export" class="ntb-ctl">Palette JSON</button>
        </div>
      </section>

      <section class="ntb-panel" data-panel="shuffler">
        <h2 class="ntb-panel-title">Shuffler &amp; Global Tuner</h2>
        <div id="sh-mode" class="ntb-chip-row">
          <button type="button" class="ntb-chip is-active" data-shuffle-mode="full" aria-pressed="true">Full</button>
          <button type="button" class="ntb-chip" data-shuffle-mode="pastel" aria-pressed="false">Pastel</button>
          <button type="button" class="ntb-chip" data-shuffle-mode="rich" aria-pressed="false">Rich</button>
          <button type="button" class="ntb-chip" data-shuffle-mode="creative" aria-pressed="false">Creative</button>
        </div>
        <p id="sh-mode-help" class="ntb-mono" style="margin:0 0 8px"></p>

        <div id="sh-pastel-tone-wrap" hidden style="margin-bottom:10px">
          <div id="sh-pastel-tone" class="ntb-chip-row">
            <button type="button" class="ntb-chip is-active" data-pastel-tone="dark" aria-pressed="true">Dark Pastel</button>
            <button type="button" class="ntb-chip" data-pastel-tone="light" aria-pressed="false">Light Pastel</button>
            <button type="button" class="ntb-chip" data-pastel-tone="mix" aria-pressed="false">Mix</button>
          </div>
        </div>

        <div id="sh-creative-panel" hidden style="margin-bottom:10px;padding:8px;border:1px solid var(--stroke);border-radius:var(--r-field);background:var(--surface-2)">
          <div class="ntb-subhead" style="margin-top:0">Rule Breakers</div>
          <div id="sh-creative-rules" class="ntb-chip-row">
            <button type="button" class="ntb-chip is-active" data-creative-rule="splitHues" aria-pressed="true">Split Hues</button>
            <button type="button" class="ntb-chip is-active" data-creative-rule="vividSurfaces" aria-pressed="true">Vivid Surfaces</button>
            <button type="button" class="ntb-chip" data-creative-rule="splitPolarity" aria-pressed="false">Split Polarity</button>
            <button type="button" class="ntb-chip" data-creative-rule="wildStatus" aria-pressed="false">Wild Status</button>
          </div>
          <div class="ntb-subhead">Readability Floor</div>
          <div id="sh-creative-contrast" class="ntb-chip-row">
            <button type="button" class="ntb-chip" data-creative-contrast="4.5" aria-pressed="false">AA 4.5</button>
            <button type="button" class="ntb-chip is-active" data-creative-contrast="3" aria-pressed="true">UI 3.0</button>
            <button type="button" class="ntb-chip" data-creative-contrast="0" aria-pressed="false">Off</button>
          </div>
          <div class="ntb-row" style="margin-bottom:0">
            <button type="button" id="sh-creative-mutate" class="ntb-ctl">Mutate Unlocked</button>
            <button type="button" id="sh-creative-anywhere" class="ntb-ctl">Any Color Anywhere</button>
          </div>
        </div>

        <div class="ntb-row">
          <button type="button" id="sh-smart" class="ntb-btn is-primary" style="flex:1">Shuffle</button>
          <button type="button" id="sh-within" class="ntb-btn">Rearrange</button>
          <button type="button" id="sh-undo" class="ntb-ctl" disabled>Undo</button>
          <button type="button" id="sh-redo" class="ntb-ctl" disabled>Redo</button>
        </div>
        <div class="ntb-row">
          <button type="button" id="sh-play" class="ntb-ctl" aria-pressed="false">Autoplay: off</button>
          <label class="ntb-mono">Speed <input id="sh-speed" class="ntb-input" type="number" min="1" max="10" value="5" style="width:48px;padding:3px 5px">s</label>
          <label class="ntb-check"><input id="sh-contrast" type="checkbox" checked> WCAG AA</label>
        </div>
        <p id="sh-status" class="ntb-mono" role="status"></p>

        <h3 class="ntb-subhead">Global Tuner</h3>
        <div id="sh-scopes" class="ntb-chip-row">
          <button type="button" class="ntb-chip is-active" data-scope="surface" aria-pressed="true">Surface</button>
          <button type="button" class="ntb-chip is-active" data-scope="text" aria-pressed="true">Text</button>
          <button type="button" class="ntb-chip is-active" data-scope="action" aria-pressed="true">Action</button>
          <button type="button" class="ntb-chip is-active" data-scope="border" aria-pressed="true">Border</button>
          <button type="button" class="ntb-chip is-active" data-scope="accent" aria-pressed="true">Accent</button>
          <button type="button" class="ntb-chip is-active" data-scope="status" aria-pressed="true">Status</button>
        </div>
        <div class="ntb-slider-row">
          <label for="sh-hue">Hue Shift <output for="sh-hue" id="sh-hue-val" class="ntb-mono">0°</output></label>
          <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
            <input id="sh-hue" type="range" min="-180" max="180" step="1" value="0">
          </div>
        </div>
        <div class="ntb-slider-row">
          <label for="sh-chroma">Chroma Gain <output for="sh-chroma" id="sh-chroma-val" class="ntb-mono">1.00×</output></label>
          <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
            <input id="sh-chroma" type="range" min="0" max="2" step="0.02" value="1">
          </div>
        </div>
        <div class="ntb-slider-row">
          <label for="sh-light">Lightness Shift <output for="sh-light" id="sh-light-val" class="ntb-mono">0.00</output></label>
          <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
            <input id="sh-light" type="range" min="-0.3" max="0.3" step="0.005" value="0">
          </div>
        </div>

        <button type="button" id="sh-advanced-btn" class="ntb-disclosure" aria-expanded="false">
          <span>8 Colour After-Effects &amp; Free Bounds</span>
          <span class="ntb-disclosure-caret">▸</span>
        </button>
        <div id="sh-advanced" hidden>
          <div class="ntb-slider-row ntb-fx-row">
            <label for="sh-fx-contrast">Contrast <output for="sh-fx-contrast" id="sh-fx-contrast-val" class="ntb-mono">1.00×</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="sh-fx-contrast" type="range" min="0.5" max="1.8" step="0.02" value="1">
            </div>
          </div>
          <div class="ntb-slider-row ntb-fx-row">
            <label for="sh-fx-separation">Separation <output for="sh-fx-separation" id="sh-fx-separation-val" class="ntb-mono">1.00×</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="sh-fx-separation" type="range" min="0.5" max="2" step="0.02" value="1">
            </div>
          </div>
          <div class="ntb-slider-row ntb-fx-row">
            <label for="sh-fx-dehaze">Dehaze <output for="sh-fx-dehaze" id="sh-fx-dehaze-val" class="ntb-mono">0.00</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="sh-fx-dehaze" type="range" min="0" max="0.6" step="0.01" value="0">
            </div>
          </div>
          <div class="ntb-slider-row ntb-fx-row">
            <label for="sh-fx-vibrance">Vibrance <output for="sh-fx-vibrance" id="sh-fx-vibrance-val" class="ntb-mono">0.00</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="sh-fx-vibrance" type="range" min="-0.5" max="1" step="0.02" value="0">
            </div>
          </div>
          <div class="ntb-slider-row ntb-fx-row">
            <label for="sh-fx-warmth">Warmth <output for="sh-fx-warmth" id="sh-fx-warmth-val" class="ntb-mono">0°</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="sh-fx-warmth" type="range" min="-30" max="30" step="1" value="0">
            </div>
          </div>
          <div class="ntb-slider-row ntb-fx-row">
            <label for="sh-fx-lift">Black Point (Lift) <output for="sh-fx-lift" id="sh-fx-lift-val" class="ntb-mono">0.00</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="sh-fx-lift" type="range" min="0" max="0.2" step="0.005" value="0">
            </div>
          </div>
          <div class="ntb-slider-row ntb-fx-row">
            <label for="sh-fx-gain">White Point (Gain) <output for="sh-fx-gain" id="sh-fx-gain-val" class="ntb-mono">1.00</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="sh-fx-gain" type="range" min="0.8" max="1" step="0.005" value="1">
            </div>
          </div>
          <div class="ntb-slider-row ntb-fx-row">
            <label for="sh-fx-gamma">Gamma <output for="sh-fx-gamma" id="sh-fx-gamma-val" class="ntb-mono">1.00</output></label>
            <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
              <input id="sh-fx-gamma" type="range" min="0.5" max="2" step="0.02" value="1">
            </div>
          </div>
          <h4 class="ntb-subhead">Free Shuffle Bounds</h4>
          <div class="ntb-bounds-grid">
            <label>Min H <input id="sh-minh" type="number" min="0" max="360" value="0"></label>
            <label>Max H <input id="sh-maxh" type="number" min="0" max="360" value="360"></label>
            <label>Min C <input id="sh-minc" type="number" min="0" max="0.4" step="0.01" value="0"></label>
            <label>Max C <input id="sh-maxc" type="number" min="0" max="0.4" step="0.01" value="0.3"></label>
            <label>Min L <input id="sh-minl" type="number" min="0" max="1" step="0.01" value="0.05"></label>
            <label>Max L <input id="sh-maxl" type="number" min="0" max="1" step="0.01" value="0.98"></label>
          </div>
          <div class="ntb-row">
            <button type="button" id="sh-free" class="ntb-ctl">Free Shuffle</button>
            <button type="button" id="sh-pastel" class="ntb-ctl">Quick Pastel</button>
          </div>
        </div>
        <div class="ntb-row" style="margin-top:8px">
          <button type="button" id="sh-tune" class="ntb-ctl">Commit Tuner</button>
          <button type="button" id="sh-tune-reset" class="ntb-ctl">Reset Tuner</button>
        </div>
      </section>

      <section class="ntb-panel" data-panel="scopes">
        <h2 class="ntb-panel-title">Color Scopes &amp; WCAG</h2>
        <div class="ntb-row">
          <label class="ntb-check"><input id="sc-show-bg" type="checkbox" checked> Surfaces</label>
          <label class="ntb-check"><input id="sc-show-accent" type="checkbox" checked> Accents</label>
          <label class="ntb-check"><input id="sc-show-text" type="checkbox"> Text</label>
        </div>
        <div class="ntb-scope-tabs" role="tablist">
          <button type="button" class="ntb-scope-tab is-active" data-scope="vectorscope">Vectorscope</button>
          <button type="button" class="ntb-scope-tab" data-scope="scatter">L/C Plot</button>
          <button type="button" class="ntb-scope-tab" data-scope="matrix">WCAG Matrix</button>
          <button type="button" class="ntb-scope-tab" data-scope="staircase">Elevation</button>
        </div>
        <div class="ntb-scope-view is-active" data-scope-view="vectorscope">
          <svg id="sc-vectorscope" class="ntb-vs-svg" viewBox="0 0 300 300"></svg>
        </div>
        <div class="ntb-scope-view" data-scope-view="scatter">
          <div id="sc-scatter" class="ntb-scatter"></div>
        </div>
        <div class="ntb-scope-view ntb-matrix-wrap" data-scope-view="matrix">
          <table id="sc-matrix" class="ntb-matrix"></table>
        </div>
        <div class="ntb-scope-view" data-scope-view="staircase">
          <div id="sc-staircase" class="ntb-staircase"></div>
        </div>
      </section>
    </aside>

    <div class="ntb-resizer" data-resize="left" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize left panel">
      <span class="ntb-resizer-grip"></span>
    </div>

    <!-- ── Center Column: Unlimited Website N-Token Bridge ── -->
    <section class="ntb-preview" aria-label="Website Variables Bridge">
      <div class="cs-center-head">
        <div>
          <h2 class="ntb-panel-title" style="margin:0">Live Website Variables (N-Token Bridge)</h2>
          <span class="ntb-mono">Click any swatch to edit · Rename · Override category · Pin to canonical role · Map usage on page</span>
        </div>
      </div>
      <div class="cs-site-toolbar">
        <input id="cs-site-search" class="cs-site-search" type="search" placeholder="Search --var, nickname, CSS property...">
        <div id="cs-site-cats" class="cs-site-cats"></div>
      </div>
      <div id="cs-site-token-list" class="cs-site-token-list"></div>
    </section>

    <div class="ntb-resizer" data-resize="right" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize right panel">
      <span class="ntb-resizer-grip"></span>
    </div>

    <!-- ── Right Column: 17-Role Engine Rack & Library ── -->
    <aside class="ntb-right" aria-label="Engine Roles and Library">
      <div class="cs-right-tabs" role="tablist">
        <button type="button" class="cs-right-tab is-active" data-right-tab="roles" role="tab" aria-selected="true">Engine Roles (17)</button>
        <button type="button" class="cs-right-tab" data-right-tab="library" role="tab" aria-selected="false">Library &amp; Scopes</button>
      </div>

      <div class="cs-right-pane is-active" data-right-pane="roles">
        <div class="ntb-row">
          <button type="button" id="tk-lockall" class="ntb-ctl">Lock All</button>
          <button type="button" id="tk-unlockall" class="ntb-ctl">Unlock</button>
          <button type="button" id="tk-sort" class="ntb-ctl">Sort: default</button>
          <button type="button" id="tk-links-btn" class="ntb-ctl" aria-pressed="true">Links: on</button>
          <button type="button" id="preview-links-btn" class="ntb-ctl">Link Map</button>
        </div>
        <div id="ntb-group-locks" class="ntb-group-locks"></div>
        <p id="ntb-link-hint" class="ntb-mono" style="margin:0 0 6px">Linked tokens follow their target role automatically.</p>
        <ul id="ntb-token-list" class="ntb-token-list"></ul>
      </div>

      <div class="cs-right-pane" data-right-pane="library">
        <div class="ntb-row">
          <input id="tk-search" class="cs-site-search" type="search" placeholder="Search saved themes, domains, presets...">
        </div>
        <div class="ntb-row">
          <button type="button" id="tk-export" class="ntb-ctl">Export</button>
          <button type="button" id="tk-import" class="ntb-ctl">Import</button>
          <button type="button" id="tk-backup" class="ntb-ctl">Backup JSON</button>
          <button type="button" id="tk-restore" class="ntb-ctl">Restore</button>
        </div>
        <div id="ntb-library-list"></div>
      </div>
    </aside>
  </main>

  <!-- ── Modals ── -->
  <div class="ntb-modal" data-modal="save" hidden role="dialog" aria-modal="true" aria-label="Save Theme">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Save Theme <span id="save-mode-badge" class="ntb-badge">DARK</span></h3>
      <label class="ntb-modal-field">Theme Name <input id="save-name" class="ntb-input" type="text" data-autofocus></label>
      <label class="ntb-modal-field">Scope
        <select id="save-scope" class="ntb-select">
          <option value="path">Exact URL Path</option>
          <option value="subdomain">Subdomain</option>
          <option value="domain" selected>Whole Domain</option>
          <option value="global">Global Fallback</option>
        </select>
      </label>
      <label id="save-path-wrap" class="ntb-modal-field" hidden>Path Prefix <input id="save-path-input" class="ntb-input" type="text" value="/"></label>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="save-confirm" class="ntb-btn is-primary">Save</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="extrapolate" hidden role="dialog" aria-modal="true" aria-label="Reuse Theme">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Copy Theme to Another Scope</h3>
      <label class="ntb-modal-field">Target Scope
        <select id="extrap-scope" class="ntb-select">
          <option value="domain">Domain</option>
          <option value="subdomain">Subdomain</option>
          <option value="path">Path</option>
          <option value="global">Global</option>
        </select>
      </label>
      <label class="ntb-modal-field">Target Hostname <input id="extrap-target" class="ntb-input" type="text" placeholder="e.g. github.com" data-autofocus></label>
      <label class="ntb-modal-field">Path (if Path scope) <input id="extrap-path" class="ntb-input" type="text" value="/"></label>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="extrap-confirm" class="ntb-btn is-primary">Copy Independently</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="links" hidden role="dialog" aria-modal="true" aria-label="Token Link Map">
    <div class="ntb-modal-box">
      <div class="ntb-row" style="justify-content:space-between">
        <h3 class="ntb-modal-title" style="margin:0">Token Link Map</h3>
        <button type="button" id="link-clear" class="ntb-ctl">Clear All</button>
      </div>
      <ul id="link-editor-list" class="ntb-link-list" style="margin-top:10px"></ul>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn is-primary ntb-modal-cancel">Done</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="export" hidden role="dialog" aria-modal="true" aria-label="Export Theme">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Export Theme</h3>
      <div id="export-formats" class="ntb-chip-row">
        <button type="button" class="ntb-chip is-active" data-format="css" aria-pressed="true">CSS !important</button>
        <button type="button" class="ntb-chip" data-format="json" aria-pressed="false">Theme JSON</button>
        <button type="button" class="ntb-chip" data-format="full-json" aria-pressed="false">Full Store</button>
      </div>
      <pre id="export-output" class="ntb-pre"></pre>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Close</button>
        <button type="button" id="export-copy" class="ntb-btn is-primary">Copy</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="import" hidden role="dialog" aria-modal="true" aria-label="Import Theme">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Import Theme</h3>
      <label class="ntb-modal-field">Format
        <select id="import-format" class="ntb-select">
          <option value="json">Theme JSON</option>
          <option value="css">CSS Custom Properties</option>
        </select>
      </label>
      <label class="ntb-modal-field">Paste JSON or CSS <textarea id="import-text" class="ntb-textarea" rows="6" data-autofocus></textarea></label>
      <p id="import-status" class="ntb-mono" style="color:var(--red)"></p>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="import-confirm" class="ntb-btn is-primary">Import</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="restore" hidden role="dialog" aria-modal="true" aria-label="Restore Backup">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Restore Full Store Backup</h3>
      <label class="ntb-modal-field">Choose JSON File <input id="restore-file" type="file" accept=".json,application/json"></label>
      <label class="ntb-modal-field">Or Paste Backup JSON <textarea id="restore-text" class="ntb-textarea" rows="6"></textarea></label>
      <p id="restore-status" class="ntb-mono" style="color:var(--red)"></p>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="restore-confirm" class="ntb-btn is-primary">Restore</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="palette" hidden role="dialog" aria-modal="true" aria-label="Palette JSON">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Generated Palette</h3>
      <pre id="palette-output" class="ntb-pre"></pre>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn is-primary ntb-modal-cancel">Close</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="new-category" hidden role="dialog" aria-modal="true" aria-label="New Category">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Create Token Category</h3>
      <label class="ntb-modal-field">Category Name <input id="new-cat-name" class="ntb-input" type="text" placeholder="e.g. Sidebar, Code Block" data-autofocus></label>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="new-cat-confirm" class="ntb-btn is-primary">Create</button>
      </div>
    </div>
  </div>

  <div id="sc-tooltip" class="sc-tooltip" hidden role="tooltip">
    <div class="sc-tip-head">
      <span class="sc-tip-swatch"></span>
      <span class="sc-tip-title"></span>
    </div>
    <dl class="sc-tip-grid"></dl>
    <div class="sc-tip-verdict"></div>
    <div class="sc-tip-advice"></div>
  </div>

  <script src="../../vendor/glass/liquid-glass.js" defer></script>
  <script type="module" src="./editor.js"></script>
</body>
</html>

================================================================================
# FILE: src/ui/editor.js
================================================================================

/**
 * @file editor.js
 * Responsibility: Entry point for the 3-column Full Editor Tab (`editor.html`).
 */

import { initStudio } from './shared-studio.js';
import { initLayoutResizer } from './layout-resizer.js';

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const rawTabId = params.get('tabId');
  let targetTabId = rawTabId != null && /^\d+$/.test(rawTabId) ? parseInt(rawTabId, 10) : null;

  if (targetTabId == null) {
    try {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const webTab = tabs.find((t) => t.url && /^https?:/.test(t.url)) || tabs[0];
      if (webTab && webTab.id != null) targetTabId = webTab.id;
    } catch (_) {}
  }

  // Wire right-column switcher (Engine Roles vs Library)
  document.querySelectorAll('.cs-right-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.rightTab;
      document.querySelectorAll('.cs-right-tab').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
      document.querySelectorAll('.cs-right-pane').forEach((p) => {
        p.classList.toggle('is-active', p.dataset.rightPane === target);
      });
    });
  });

  initLayoutResizer(document.querySelector('.ntb-root'));
  initStudio({ surface: 'editor', targetTabId });
}

boot();

================================================================================
# FILE: src/ui/layout-resizer.js
================================================================================

/**
 * @file layout-resizer.js
 * Responsibility: Keyboard-accessible resizable 3-column splitters for the
 * Full Editor Tab (`editor.html`). Adapted from `builder-layout.js`.
 *
 * Public contract:
 * - Exports `initLayoutResizer(rootElement)`.
 * - Stores column widths in `--ntb-left-size` / `--ntb-right-size` CSS
 *   custom properties so sidebar collapse state keeps working.
 *
 * Design notes:
 * - Chrome only; never writes theme tokens or touches the colour engine.
 */

export function initLayoutResizer(root) {
  if (!root) return;

  const LIMITS = {
    left: { min: 280, max: 560, fallback: 368, prop: '--ntb-left-size' },
    right: { min: 260, max: 520, fallback: 310, prop: '--ntb-right-size' },
  };
  const sizes = { left: 0, right: 0 };

  function initial(side) {
    const inline = parseFloat(root.style.getPropertyValue(LIMITS[side].prop));
    if (Number.isFinite(inline) && inline > 0) return inline;
    const track = getComputedStyle(root).gridTemplateColumns.split(' ').map(parseFloat);
    const measured = side === 'left' ? track[0] : track[track.length - 1];
    return Number.isFinite(measured) && measured >= LIMITS[side].min ? measured : LIMITS[side].fallback;
  }

  function apply(side, requested) {
    const cfg = LIMITS[side];
    const other = side === 'left' ? sizes.right : sizes.left;
    const room = root.clientWidth - other - 16 - 320;
    const cap = Math.max(cfg.min, Math.min(cfg.max, room));
    const next = Math.max(cfg.min, Math.min(cap, requested));
    sizes[side] = next;
    root.style.setProperty(cfg.prop, next + 'px');
    const handle = root.querySelector(`[data-resize="${side}"]`);
    if (handle) {
      handle.setAttribute('aria-valuemin', String(cfg.min));
      handle.setAttribute('aria-valuemax', String(Math.round(cap)));
      handle.setAttribute('aria-valuenow', String(Math.round(next)));
    }
  }

  function wire(handle) {
    const side = handle.getAttribute('data-resize');
    if (!LIMITS[side]) return;

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.setAttribute('aria-busy', 'true');
      document.body.classList.add('ntb-resizing');
      const startX = e.clientX;
      const start = sizes[side];
      const move = (ev) => {
        const delta = side === 'left' ? ev.clientX - startX : startX - ev.clientX;
        apply(side, start + delta);
      };
      const stop = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', stop);
        handle.removeEventListener('pointercancel', stop);
        handle.removeAttribute('aria-busy');
        document.body.classList.remove('ntb-resizing');
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', stop);
      handle.addEventListener('pointercancel', stop);
    });

    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 48 : 16;
      const dir = side === 'left' ? 1 : -1;
      if (e.key === 'ArrowRight') apply(side, sizes[side] + step * dir);
      else if (e.key === 'ArrowLeft') apply(side, sizes[side] - step * dir);
      else if (e.key === 'Home') apply(side, LIMITS[side].fallback);
      else return;
      e.preventDefault();
    });

    handle.addEventListener('dblclick', () => apply(side, LIMITS[side].fallback));
  }

  sizes.left = initial('left');
  sizes.right = initial('right');
  root.querySelectorAll('.ntb-resizer').forEach(wire);
  apply('left', sizes.left);
  apply('right', sizes.right);
  window.addEventListener('resize', () => {
    apply('left', sizes.left);
    apply('right', sizes.right);
  });
}

================================================================================
# FILE: src/ui/popup.css
================================================================================

/**
 * @file popup.css
 * Responsibility: Compact 360px popup shell styles.
 */

body.cs-popup {
  width: 360px;
  height: auto;
  min-height: 260px;
  max-height: 580px;
  overflow-y: auto;
  background: var(--canvas);
}

.cs-pop-body {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cs-pop-launch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.cs-pop-card {
  padding: 10px;
  border-radius: var(--r-tile);
  background: var(--surface);
  border: 1px solid var(--stroke);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cs-pop-card-title {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--text-3);
  margin: 0;
}

.cs-pop-swatches {
  display: grid;
  grid-template-columns: repeat(17, 1fr);
  height: 18px;
  border-radius: var(--r-small);
  overflow: hidden;
  border: 1px solid var(--stroke-strong);
}

.cs-pop-presets {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 170px;
  overflow-y: auto;
}

.cs-pop-status {
  font-size: 11px;
  color: var(--text-2);
  margin: 0;
}

================================================================================
# FILE: src/ui/popup.html
================================================================================

<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Chroma Studio</title>
  <link rel="stylesheet" href="./shared-studio.css">
  <link rel="stylesheet" href="./popup.css">
</head>
<body class="cs-popup">

  <header class="cs-header">
    <div class="cs-header-left">
      <span class="cs-brand-dot" aria-hidden="true"></span>
      <span id="pop-host" class="cs-site-host">Loading...</span>
      <span id="pop-mode" class="cs-pill" data-mode="dark">Dark</span>
      <span id="pop-count" class="cs-pill">0 tokens</span>
    </div>
  </header>

  <div id="pop-notice" class="cs-notice" hidden role="status"></div>

  <main class="cs-pop-body">
    <div class="cs-pop-launch">
      <button type="button" id="pop-open-sidepanel" class="ntb-btn is-primary">Open Side Panel</button>
      <button type="button" id="pop-open-editor" class="ntb-btn">Full Editor Tab</button>
      <button type="button" id="pop-pause" class="ntb-ctl is-active" aria-pressed="true" style="justify-content:center;padding:7px">Live ON</button>
      <button type="button" id="pop-inspect" class="ntb-ctl" aria-pressed="false" style="justify-content:center;padding:7px">Inspect Element</button>
    </div>

    <section class="cs-pop-card">
      <h2 class="cs-pop-card-title">Quick Shuffle</h2>
      <div id="pop-shuffle-modes" class="ntb-chip-row" style="margin-bottom:0">
        <button type="button" class="ntb-chip is-active" data-mode="full" aria-pressed="true">Full</button>
        <button type="button" class="ntb-chip" data-mode="pastel" aria-pressed="false">Pastel</button>
        <button type="button" class="ntb-chip" data-mode="rich" aria-pressed="false">Rich</button>
        <button type="button" class="ntb-chip" data-mode="creative" aria-pressed="false">Creative</button>
      </div>
      <div class="ntb-row" style="margin-bottom:0">
        <button type="button" id="pop-shuffle-btn" class="ntb-btn is-primary" style="flex:1">Shuffle Live</button>
        <button type="button" id="pop-reset-btn" class="ntb-btn" title="Clear live draft and revert to saved/original">Revert</button>
      </div>
      <div id="pop-swatches" class="cs-pop-swatches" aria-label="Current 17-role palette"></div>
      <p id="pop-status" class="cs-pop-status"></p>
    </section>

    <section class="cs-pop-card">
      <h2 class="cs-pop-card-title">Matching Presets &amp; Saved</h2>
      <div id="pop-presets" class="cs-pop-presets"></div>
    </section>
  </main>

  <script type="module" src="./popup.js"></script>
</body>
</html>

================================================================================
# FILE: src/ui/popup.js
================================================================================

/**
 * @file popup.js
 * Responsibility: Lightweight popup controller for quick shuffle, mode-matched
 * preset switching, inspector toggle, pause toggle, and synchronous Side Panel
 * opening (preserving Chrome's user gesture with a pre-cached windowId).
 */

import { MSG } from '../shared/protocol.js';
import { loadStore, saveStore, getSiteMeta, siteMetaKeyForUrl, setHostPaused } from '../shared/storage.js';
import { resolveThemeForUrl } from '../shared/scopes.js';
import { TOKENS, PRESETS } from '../engine/presets.js';
import {
  normalizeGeneratorParams,
  randomParamValue,
  generateCohesiveTheme,
  generateCreativeTheme,
  buildModeSeed,
  RANDOMIZE_PARAMS,
} from '../engine/generator.js';
import { enforceThemeContrast, resolveTheme } from '../engine/resolver.js';
import { projectThemeToSite } from '../bridge/theme-projector.js';
import { esc } from './studio-views.js';

const $ = (id) => document.getElementById(id);

let cachedTabId = null;
let cachedWindowId = null;
let tabState = null;
let store = null;
let siteMeta = null;
let shuffleMode = 'full';
let currentEngineTokens = { ...PRESETS[0].tokens };

function showNotice(msg, tone = 'info') {
  const el = $('pop-notice');
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.dataset.tone = tone;
  el.textContent = msg;
}

function renderSwatches() {
  const host = $('pop-swatches');
  if (!host) return;
  host.innerHTML = TOKENS.map((t) => `<i style="background:${esc(currentEngineTokens[t.key] || '#222')}" title="${esc(t.label)}"></i>`).join('');
}

function renderHeader() {
  if (!tabState) return;
  $('pop-host').textContent = tabState.hostname || 'Unsupported page';
  const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
  $('pop-mode').textContent = mode === 'light' ? 'Light' : 'Dark';
  $('pop-mode').dataset.mode = mode;
  $('pop-count').textContent = `${(tabState.tokens || []).length} tokens`;
  const pauseBtn = $('pop-pause');
  pauseBtn.textContent = tabState.paused ? 'Paused' : 'Live ON';
  pauseBtn.classList.toggle('is-active', !tabState.paused);
  pauseBtn.setAttribute('aria-pressed', String(!tabState.paused));
}

function renderPresets() {
  const host = $('pop-presets');
  if (!host || !tabState) return;
  const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
  const items = [...(store?.vault || []), ...PRESETS].filter((p) => !p.mode || p.mode === mode);
  host.innerHTML = items
    .map((p) => {
      const tk = p.engineTokens || p.tokens || {};
      return `<div class="ntb-theme">
        <div class="ntb-theme-swatches">
          <i style="background:${esc(tk['--app-bg'] || '#000')}"></i>
          <i style="background:${esc(tk['--surface-1'] || '#000')}"></i>
          <i style="background:${esc(tk['--primary-fill'] || '#000')}"></i>
        </div>
        <button type="button" class="ntb-theme-main" data-preset-id="${esc(p.id)}">
          <span class="cs-theme-name">${esc(p.name)}</span>
        </button>
      </div>`;
    })
    .join('');
}

async function applyEngineTokensToTab(nextEngineTokens, isLiveDraft = true) {
  if (cachedTabId == null || !tabState) return;
  const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
  currentEngineTokens = nextEngineTokens;
  renderSwatches();

  const projected = projectThemeToSite(currentEngineTokens, tabState.tokens || [], mode, siteMeta);
  await chrome.tabs
    .sendMessage(cachedTabId, {
      type: MSG.APPLY_LIVE_THEME,
      engineTokens: currentEngineTokens,
      siteTokens: projected.siteTokens,
      selectors: projected.selectors,
      bindings: projected.bindings || [],
      links: {},
      locked: [],
      mode,
      isLiveDraft,
      siteMeta,
    })
    .catch(() => {});
}

function runQuickShuffle() {
  if (!tabState) return;
  const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
  let seed = normalizeGeneratorParams({ mode });
  if (shuffleMode === 'full') {
    RANDOMIZE_PARAMS.forEach(({ key }) => {
      const val = randomParamValue(key, key === 'mode' ? mode : null);
      if (val !== null) seed[key] = val;
    });
    seed.mode = mode;
  } else {
    seed = buildModeSeed(shuffleMode, seed, { pastelTone: mode, siteMode: mode });
  }
  const generated = seed.creative ? generateCreativeTheme(seed) : generateCohesiveTheme(seed);
  // The popup has no lock/link editor: always hand the resolver an explicit, empty
  // context so `lockedTokens.has()` can never run against `undefined`.
  const quickCtx = { lockedTokens: new Set(), tokenLinks: {}, currentParams: seed, preserveBorders: Boolean(seed.creative) };
  const res = resolveTheme(generated, quickCtx);
  const enforced = enforceThemeContrast(res.theme, seed.creative ? 3 : 4.5, quickCtx);
  applyEngineTokensToTab(enforced, true);
  $('pop-status').textContent = `Shuffled (${shuffleMode} · ${mode})`;
}

async function initPopup() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      cachedTabId = tab.id;
      cachedWindowId = tab.windowId;
    }
  } catch (_) {}

  store = await loadStore();
  shuffleMode = store?.enginePrefs?.shuffleMode || 'full';
  document.querySelectorAll('#pop-shuffle-modes [data-mode]').forEach((b) => {
    const on = b.dataset.mode === shuffleMode;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', String(on));
  });

  if (cachedTabId != null) {
    try {
      const resp = await chrome.tabs.sendMessage(cachedTabId, { type: MSG.GET_TAB_STATE });
      if (resp && resp.ok && resp.tabState) {
        tabState = resp.tabState;
        siteMeta = getSiteMeta(store, siteMetaKeyForUrl(tabState.url));
        const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
        if (tabState.liveDraft?.engineTokens && tabState.liveDraft.mode === mode) {
          currentEngineTokens = { ...tabState.liveDraft.engineTokens };
        } else {
          const saved = resolveThemeForUrl(store, tabState.url, mode);
          if (saved?.theme?.engineTokens) currentEngineTokens = { ...saved.theme.engineTokens };
          else currentEngineTokens = { ...(PRESETS.find((p) => p.mode === mode) || PRESETS[0]).tokens };
        }
        renderHeader();
        renderSwatches();
        renderPresets();
      } else {
        throw new Error('No state');
      }
    } catch {
      showNotice('Open an HTTP/HTTPS webpage to theme it live.', 'warn');
      $('pop-host').textContent = 'Unavailable on this tab';
    }
  }

  // Synchronous Side Panel open using pre-cached windowId
  $('pop-open-sidepanel')?.addEventListener('click', () => {
    if (chrome.sidePanel?.open && cachedWindowId != null) {
      chrome.sidePanel.open({ windowId: cachedWindowId }).then(() => window.close()).catch(() => {});
    }
  });

  $('pop-open-editor')?.addEventListener('click', () => {
    const q = cachedTabId != null ? `?tabId=${cachedTabId}` : '';
    chrome.tabs.create({ url: chrome.runtime.getURL(`src/ui/editor.html${q}`) });
    window.close();
  });

  $('pop-pause')?.addEventListener('click', async () => {
    if (!tabState || cachedTabId == null) return;
    const nextPaused = !tabState.paused;
    await setHostPaused(tabState.hostname, nextPaused);
    await chrome.tabs.sendMessage(cachedTabId, { type: MSG.SET_SITE_PAUSED, paused: nextPaused }).catch(() => {});
    tabState.paused = nextPaused;
    renderHeader();
  });

  $('pop-inspect')?.addEventListener('click', async () => {
    if (cachedTabId == null) return;
    const resp = await chrome.tabs
      .sendMessage(cachedTabId, { type: MSG.TOGGLE_INSPECTOR, siteMeta })
      .catch(() => null);
    if (resp && resp.ok) {
      $('pop-inspect').classList.toggle('is-active', Boolean(resp.enabled));
      if (resp.enabled) window.close();
    }
  });

  document.querySelectorAll('#pop-shuffle-modes [data-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      shuffleMode = btn.dataset.mode;
      document.querySelectorAll('#pop-shuffle-modes [data-mode]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      if (store) {
        store.enginePrefs.shuffleMode = shuffleMode;
        await saveStore(store);
      }
    });
  });

  $('pop-shuffle-btn')?.addEventListener('click', runQuickShuffle);

  $('pop-reset-btn')?.addEventListener('click', async () => {
    if (cachedTabId == null) return;
    await chrome.tabs.sendMessage(cachedTabId, { type: MSG.CLEAR_LIVE_THEME }).catch(() => {});
    await chrome.tabs.sendMessage(cachedTabId, { type: MSG.RELOAD_SAVED_THEME }).catch(() => {});
    $('pop-status').textContent = 'Reverted to saved/original.';
  });

  $('pop-presets')?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-preset-id]');
    if (!btn) return;
    const p = [...(store?.vault || []), ...PRESETS].find((x) => x.id === btn.dataset.presetId);
    if (!p) return;
    applyEngineTokensToTab({ ...(p.engineTokens || p.tokens) }, true);
    $('pop-status').textContent = `Applied "${p.name}".`;
  });
}

/**
 * Chrome keeps already-open extension pages alive across an extension reload or
 * update. Their `chrome.*` APIs are then dead and every call rejects with
 * "Extension context invalidated". Catching it here turns a silently
 * half-rendered popup (and an uncaught promise rejection) into a clear message
 * telling the user to reopen the popup.
 */
function isDeadContext(err) {
  return /Extension context invalidated|message port closed|Receiving end does not exist/i.test(
    String((err && err.message) || err || ''),
  );
}

async function boot() {
  try {
    await initPopup();
  } catch (err) {
    const host = $('pop-host');
    if (host) host.textContent = isDeadContext(err) ? 'Reload required' : 'Unavailable';
    showNotice(
      isDeadContext(err)
        ? 'Chroma Studio was reloaded or updated. Close this popup and open it again.'
        : `Popup could not start: ${(err && err.message) || err}`,
      'warn',
    );
  }
}

boot();

================================================================================
# FILE: src/ui/shared-studio.css
================================================================================

/**
 * @file shared-studio.css
 * Responsibility: Self-contained Liquid Glass studio stylesheet shared by
 * Side Panel, Full Editor Tab, and Popup. Isolates extension chrome from
 * website theme tokens.
 */

:root {
  color-scheme: dark;

  --canvas: #09090b;
  --surface: #18181b;
  --surface-2: #242428;
  --surface-3: #323238;

  --text: #f5f5f7;
  --text-2: #b0b0b5;
  --text-3: #8e8e95;

  --accent: #0071e3;
  --accent-hover: #0062c4;
  --accent-text: #389bff;
  --green: #30d158;
  --orange: #ff9f0a;
  --red: #ff453a;

  --separator: #3f3f46;
  --stroke: rgba(255, 255, 255, 0.09);
  --stroke-strong: rgba(255, 255, 255, 0.18);
  --fill-1: rgba(255, 255, 255, 0.04);
  --fill-2: rgba(255, 255, 255, 0.08);
  --fill-3: rgba(255, 255, 255, 0.13);

  --r-card: 14px;
  --r-tile: 10px;
  --r-field: 8px;
  --r-small: 6px;
  --r-chip: 999px;

  --fs-caption: 11px;
  --fs-footnote: 12px;
  --fs-subhead: 13px;
  --fs-callout: 14px;

  --font-display: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
  --font-text: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
  --font-mono: "SF Mono", ui-monospace, Menlo, Consolas, monospace;

  --dur-1: 120ms;
  --dur-2: 200ms;
  --ease-standard: cubic-bezier(0.32, 0.72, 0, 1);
  --ease-spring-tight: linear(0, 0.04, 0.14, 0.28, 0.42, 0.56, 0.68, 0.78, 0.86, 0.92, 0.96, 0.98, 1);

  --lg-fill: var(--accent);
  --lg-font: var(--font-text);
  --lg-glass: rgb(48 48 54 / 0.68);
  --lg-glass-active: rgb(78 78 88 / 0.76);
  --lg-edge: rgb(255 255 255 / 0.14);
  --lg-drop: rgb(0 0 0 / 0.45);
  --lg-lens: rgb(255 255 255 / 0.09);
  --lg-highlight: rgb(255 255 255 / 0.24);
}

*, *::before, *::after { box-sizing: border-box; }
html, body { height: 100%; margin: 0; padding: 0; }
body {
  font-family: var(--font-text);
  font-size: var(--fs-subhead);
  color: var(--text);
  background: var(--canvas);
  -webkit-font-smoothing: antialiased;
}
button, input, select, textarea { font: inherit; color: inherit; }
button { cursor: pointer; }
[hidden] { display: none !important; }

/* ── Studio Header & Notices ───────────────────────────────────────────── */

.cs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--stroke);
  flex: 0 0 auto;
}

.cs-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.cs-brand-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: conic-gradient(from 0deg, #ff375f, #ff9f0a, #30d158, #0071e3, #bf5af2, #ff375f);
  flex: 0 0 auto;
}

.cs-site-host {
  font-weight: 600;
  font-size: 13px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 180px;
}

.cs-pill {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  padding: 2px 7px;
  border-radius: var(--r-chip);
  background: var(--fill-2);
  border: 1px solid var(--stroke);
  color: var(--text-2);
  white-space: nowrap;
}

.cs-pill[data-mode="light"] {
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  border-color: rgba(255, 255, 255, 0.25);
}

.cs-pill[data-mode="dark"] {
  background: rgba(56, 155, 255, 0.15);
  color: #8cc8ff;
  border-color: rgba(56, 155, 255, 0.3);
}

.cs-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  flex-wrap: wrap;
}

.cs-notice {
  padding: 7px 12px;
  font-size: 12px;
  background: rgba(56, 155, 255, 0.12);
  border-bottom: 1px solid rgba(56, 155, 255, 0.25);
  color: #cfe8ff;
  flex: 0 0 auto;
}

.cs-notice[data-tone="warn"] {
  background: rgba(255, 159, 10, 0.14);
  border-bottom-color: rgba(255, 159, 10, 0.35);
  color: #ffd58a;
}

.cs-coverage-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: rgba(255, 159, 10, 0.12);
  border-bottom: 1px solid rgba(255, 159, 10, 0.3);
  font-size: 12px;
  color: #ffd58a;
  flex: 0 0 auto;
}

/* ── Tabs & Panels ─────────────────────────────────────────────────────── */

.ntb-tab-bar {
  display: flex;
  gap: 2px;
  padding: 4px;
  margin: 8px 10px 4px;
  border-radius: var(--r-chip);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
  flex: 0 0 auto;
}

.ntb-tab {
  flex: 1 1 0;
  padding: 6px 6px;
  border: 0;
  border-radius: var(--r-chip);
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  transition: color var(--dur-1), background var(--dur-1);
}

.ntb-tab:hover { color: var(--text); }
.ntb-tab.is-active {
  background: var(--fill-3);
  color: var(--text);
  box-shadow: inset 0 0 0 0.5px var(--stroke-strong);
}

.ntb-panel {
  display: none;
  padding: 12px;
  overflow-y: auto;
  flex: 1 1 auto;
  min-height: 0;
}

.ntb-panel.is-active { display: block; }

.ntb-panel-title {
  font-size: 11px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-2);
  margin: 0 0 12px;
  font-weight: 700;
}

.ntb-subhead {
  font-size: 10px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--text-3);
  margin: 14px 0 6px;
  font-weight: 700;
}

.ntb-mono {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-2);
}

/* ── Buttons, Chips, Controls ──────────────────────────────────────────── */

.ntb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 12px;
  border-radius: var(--r-field);
  border: 1px solid var(--stroke-strong);
  background: var(--surface-2);
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  transition: background var(--dur-1), border-color var(--dur-1), transform var(--dur-1);
}
.ntb-btn:hover:not(:disabled) { background: var(--surface-3); }
.ntb-btn:active:not(:disabled) { transform: scale(0.98); }
.ntb-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.ntb-btn.is-primary {
  background: var(--accent);
  border-color: rgba(255, 255, 255, 0.2);
  color: #fff;
}
.ntb-btn.is-primary:hover:not(:disabled) { background: var(--accent-hover); }

.ntb-ctl {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: var(--r-chip);
  border: 1px solid var(--stroke-strong);
  background: var(--fill-2);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 600;
}
.ntb-ctl:hover:not(:disabled) { color: var(--text); background: var(--fill-3); }
.ntb-ctl.is-active, .ntb-ctl[aria-pressed="true"] {
  background: rgba(56, 155, 255, 0.22);
  border-color: rgba(56, 155, 255, 0.5);
  color: #fff;
}
.ntb-ctl:disabled { opacity: 0.4; cursor: not-allowed; }

.ntb-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.ntb-chip {
  padding: 4px 10px;
  border-radius: var(--r-chip);
  border: 1px solid var(--stroke);
  background: var(--fill-1);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 500;
}
.ntb-chip:hover { background: var(--fill-2); color: var(--text); }
.ntb-chip.is-active, .ntb-chip[aria-pressed="true"] {
  background: var(--accent);
  border-color: transparent;
  color: #fff;
}

.ntb-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
}

.ntb-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}

.ntb-badge {
  display: inline-flex;
  align-items: center;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--stroke-strong);
  background: var(--fill-1);
  color: var(--text-2);
}
.ntb-badge.is-clip, .ntb-badge[data-tone="wip"] {
  color: #ff9f0a;
  border-color: rgba(255, 159, 10, 0.4);
  background: rgba(255, 159, 10, 0.1);
}
.ntb-badge.is-pass, .ntb-badge[data-tone="ready"] {
  color: #30d158;
  border-color: rgba(48, 209, 88, 0.4);
  background: rgba(48, 209, 88, 0.1);
}
.ntb-badges { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }

/* ── Editor: Wheel, Readout, Sliders, Shades ───────────────────────────── */

.ntb-edit-target {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: var(--r-field);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
}
.ntb-edit-target-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--text-3); }
.ntb-edit-target-name { font-size: 12px; font-weight: 600; color: var(--text); }
.ntb-edit-target-key { font-family: var(--font-mono); font-size: 11px; color: var(--accent-text); }

.ntb-wheel {
  position: relative;
  width: min(100%, 232px);
  aspect-ratio: 1;
  margin: 4px auto 8px;
  border-radius: 50%;
  border: 1px solid var(--stroke-strong);
  cursor: grab;
  touch-action: none;
  background: var(--surface-2);
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.5);
}
.ntb-wheel:active { cursor: grabbing; }
.ntb-wheel:focus-visible { outline: 2px solid var(--accent-text); outline-offset: 3px; }
.ntb-wheel-canvas { position: absolute; inset: 0; width: 100%; height: 100%; border-radius: 50%; pointer-events: none; }
.ntb-wheel-dot {
  position: absolute;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2.5px solid #fff;
  box-shadow: 0 0 0 1.5px #000, 0 2px 8px rgba(0, 0, 0, 0.6);
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.ntb-wheel-hint { margin: 0 0 10px; text-align: center; font-size: 11px; color: var(--text-3); }

.ntb-readout { display: flex; gap: 10px; align-items: flex-start; margin-bottom: 12px; }
.ntb-readout-swatch {
  width: 52px;
  height: 52px;
  border-radius: var(--r-tile);
  border: 1px solid var(--stroke-strong);
  flex: 0 0 auto;
}
.ntb-readout-text { flex: 1; min-width: 0; }
.ntb-hex-field { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; }
.ntb-hex-field input {
  flex: 1;
  min-width: 0;
  background: var(--surface-2);
  border: 1px solid var(--stroke-strong);
  border-radius: var(--r-small);
  padding: 5px 8px;
  font-family: var(--font-mono);
  font-size: 12px;
}
.ntb-copy-btn {
  padding: 5px 9px;
  border-radius: var(--r-small);
  border: 1px solid var(--stroke-strong);
  background: var(--surface-3);
  font-size: 11px;
  font-weight: 600;
}
.ntb-copy-btn.is-copied { border-color: var(--green); color: var(--green); }

.ntb-slider-row { margin-bottom: 10px; }
.ntb-slider-row label {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-2);
  margin-bottom: 4px;
}
.ntb-slider-row input[type="range"] { width: 100%; accent-color: var(--accent); }

.ntb-shades {
  display: grid;
  grid-template-columns: repeat(20, 1fr);
  height: 18px;
  border-radius: var(--r-small);
  overflow: hidden;
  border: 1px solid var(--stroke);
  margin: 8px 0 12px;
}

.ntb-edit-status { font-size: 11px; color: var(--green); margin: 6px 0 0; }

/* ── Disclosures & Options ─────────────────────────────────────────────── */

.ntb-disclosure {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 8px 10px;
  margin: 8px 0;
  border-radius: var(--r-field);
  border: 1px solid var(--stroke);
  background: var(--surface-2);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
.ntb-disclosure:hover { color: var(--text); }

.ntb-palette-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(18px, 1fr));
  height: 28px;
  border-radius: var(--r-field);
  overflow: hidden;
  border: 1px solid var(--stroke-strong);
  margin-bottom: 10px;
}

.ntb-genux-rack { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; }
.ntb-genux-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: var(--r-field);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
}
.ntb-genux-row.is-held { border-color: var(--accent-text); }
.ntb-genux-chip {
  width: 24px;
  height: 24px;
  border-radius: var(--r-small);
  border: 1px solid var(--stroke-strong);
  flex: 0 0 auto;
}
.ntb-genux-info { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.ntb-genux-hex { font-family: var(--font-mono); font-size: 11px; }
.ntb-genux-aa { font-size: 10px; color: var(--text-3); }
.ntb-genux-aa[data-tone="ready"] { color: var(--green); }
.ntb-genux-aa[data-tone="wip"] { color: var(--orange); }
.ntb-genux-acts { display: flex; gap: 4px; }
.ntb-genux-icon {
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--stroke);
  background: var(--fill-1);
  font-size: 9px;
  font-weight: 700;
  color: var(--text-2);
}
.ntb-genux-icon.is-active { background: var(--accent); color: #fff; border-color: transparent; }

.ntb-rand-field {
  border: 1px solid var(--stroke);
  border-radius: var(--r-field);
  padding: 8px 10px;
  margin-bottom: 10px;
}
.ntb-rand-field legend { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--text-3); padding: 0 4px; }
.ntb-rand-actions { display: flex; justify-content: flex-end; gap: 6px; margin-bottom: 6px; }
.ntb-mini {
  padding: 2px 8px;
  border-radius: var(--r-chip);
  border: 1px solid var(--stroke);
  background: var(--fill-1);
  font-size: 10px;
  color: var(--text-2);
}
.ntb-rand-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 4px 8px; }

.ntb-options-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border-radius: var(--r-field);
  border: 1px solid var(--stroke);
  background: var(--surface-2);
  font-size: 12px;
  font-weight: 600;
}
.ntb-options-panel {
  margin-top: 6px;
  padding: 8px;
  border-radius: var(--r-field);
  border: 1px solid var(--stroke);
  background: var(--surface-2);
}

.ntb-bounds-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px 10px;
  margin-bottom: 10px;
}
.ntb-bounds-grid label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: var(--text-2);
}
.ntb-bounds-grid input, .ntb-input, .ntb-select, .ntb-textarea {
  background: var(--surface-2);
  border: 1px solid var(--stroke-strong);
  border-radius: var(--r-small);
  padding: 6px 8px;
  font-size: 12px;
  color: var(--text);
}

/* ── Canonical 17-Role Token Rack ──────────────────────────────────────── */

.ntb-group-locks { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px; }
.ntb-group-pill {
  padding: 3px 8px;
  border-radius: var(--r-chip);
  border: 1px solid var(--stroke);
  background: var(--fill-1);
  font-size: 10px;
  color: var(--text-2);
}
.ntb-group-pill.is-locked { background: rgba(255, 159, 10, 0.16); border-color: rgba(255, 159, 10, 0.45); color: #ffd58a; }
.ntb-group-pill.is-partial { border-color: rgba(255, 159, 10, 0.35); }

.ntb-token-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.ntb-token-list.hide-links .ntb-token-link { display: none; }
.ntb-token-group {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-3);
  padding: 8px 2px 2px;
  font-weight: 700;
}
.ntb-group-lock-btn {
  padding: 1px 6px;
  border-radius: var(--r-chip);
  border: 1px solid var(--stroke);
  background: var(--fill-1);
  font-size: 9px;
  color: var(--text-2);
}
.ntb-group-lock-btn.is-locked { background: rgba(255, 159, 10, 0.2); color: #ffd58a; border-color: rgba(255, 159, 10, 0.4); }

.ntb-token {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 7px;
  border-radius: var(--r-field);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
}
.ntb-token.is-active { border-color: var(--accent-text); background: rgba(56, 155, 255, 0.09); }
.ntb-token-swatch {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: 1px solid var(--stroke-strong);
  flex: 0 0 auto;
}
.ntb-token-main {
  flex: 1;
  min-width: 0;
  text-align: left;
  background: transparent;
  border: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.ntb-token-label { font-size: 12px; font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ntb-token-key { font-family: var(--font-mono); font-size: 10px; color: var(--text-3); }
.ntb-token-link {
  max-width: 84px;
  font-size: 10px;
  background: var(--surface-3);
  border: 1px solid var(--stroke);
  border-radius: 4px;
  padding: 2px 4px;
}
.ntb-token-state { font-size: 10px; color: var(--text-3); white-space: nowrap; }
.ntb-token-lock {
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--stroke);
  background: var(--fill-1);
  font-size: 9px;
  font-weight: 700;
  color: var(--text-3);
}
.ntb-token-lock[aria-pressed="true"], .ntb-token.is-locked .ntb-token-lock {
  background: rgba(255, 159, 10, 0.2);
  border-color: rgba(255, 159, 10, 0.45);
  color: #ffd58a;
}

/* ── Site N-Token Bridge Cards ─────────────────────────────────────────── */

.cs-site-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}
.cs-site-search {
  width: 100%;
  padding: 7px 10px;
  border-radius: var(--r-field);
  border: 1px solid var(--stroke-strong);
  background: var(--surface-2);
  font-size: 12px;
}
.cs-site-cats { display: flex; flex-wrap: wrap; gap: 4px; }
.cs-site-token-list { display: flex; flex-direction: column; gap: 6px; }

.cs-site-token {
  padding: 8px;
  border-radius: var(--r-field);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cs-site-token.is-active { border-color: var(--accent-text); background: rgba(56, 155, 255, 0.08); }
.cs-st-top { display: flex; align-items: center; gap: 8px; }
.cs-st-swatch {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--stroke-strong);
  flex: 0 0 auto;
}
.cs-st-ident { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.cs-st-nick {
  background: transparent;
  border: 0;
  border-bottom: 1px solid transparent;
  padding: 1px 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  width: 100%;
}
.cs-st-nick:focus { outline: none; border-bottom-color: var(--accent-text); background: var(--fill-1); }
.cs-st-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.cs-st-var { font-family: var(--font-mono); font-size: 10px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; max-width: 150px; }
.cs-st-val { font-family: var(--font-mono); font-size: 10px; color: var(--accent-text); cursor: pointer; }
.cs-st-btns { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.cs-st-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.cs-st-select {
  font-size: 11px;
  padding: 3px 6px;
  border-radius: var(--r-small);
  border: 1px solid var(--stroke);
  background: var(--surface-3);
  color: var(--text-2);
  max-width: 145px;
}
.cs-st-badges { display: flex; flex-wrap: wrap; gap: 4px; }
.cs-st-group {
  border: 1px solid var(--stroke);
  border-radius: var(--r-field);
  background: var(--surface);
  overflow: hidden;
}
.cs-st-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--stroke);
}
.cs-st-group-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  background: transparent;
  border: 0;
  padding: 2px 0;
  text-align: left;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text);
}
.cs-st-caret { font-size: 11px; color: var(--text-3); width: 12px; }
.cs-st-group-count { font-family: var(--font-mono); font-size: 10px; color: var(--text-3); font-weight: 500; }
.cs-st-group-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
}

.cs-tab-grid-4 {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  margin: 6px 10px 0;
  border-radius: var(--r-field);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
  flex: 0 0 auto;
}
.cs-tab-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  margin: 4px 10px 4px;
  border-radius: var(--r-field);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
  flex: 0 0 auto;
}
.cs-tab-grid-4 .ntb-tab,
.cs-tab-grid-2 .ntb-tab {
  min-width: 0;
  padding: 6px 4px;
  border-radius: var(--r-small);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
}
.cs-rack-toggle {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 3px;
  border-radius: var(--r-small);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
  margin-bottom: 10px;
}
.cs-empty-notice {
  padding: 18px 14px;
  border-radius: var(--r-tile);
  background: var(--surface-2);
  border: 1px dashed var(--stroke-strong);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.5;
}

/* ── Scopes: Vectorscope, Scatter, Matrix, Staircase ───────────────────── */

.ntb-scope-tabs { display: flex; gap: 4px; margin-bottom: 10px; }
.ntb-scope-tab {
  flex: 1;
  padding: 5px 6px;
  border-radius: var(--r-small);
  border: 1px solid var(--stroke);
  background: var(--fill-1);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 600;
}
.ntb-scope-tab.is-active { background: var(--fill-3); color: var(--text); border-color: var(--stroke-strong); }
.ntb-scope-view { display: none; }
.ntb-scope-view.is-active { display: block; }
.ntb-vs-svg { width: 100%; max-width: 280px; height: auto; display: block; margin: 8px auto; }
.ntb-vs-axis { fill: var(--text-3); font-size: 10px; text-anchor: middle; dominant-baseline: central; }
.ntb-scatter {
  position: relative;
  width: 100%;
  height: 220px;
  border-radius: var(--r-tile);
  background: #101012;
  border: 1px solid var(--stroke);
  margin: 8px 0;
}
.ntb-scatter-point {
  position: absolute;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 1.5px solid #fff;
  transform: translate(-50%, -50%);
}
.ntb-scatter-point.is-text { border-radius: 2px; }
.ntb-scatter-point.is-clip { outline: 2px solid var(--red); }

.ntb-matrix-wrap { overflow-x: auto; }
.ntb-matrix { border-collapse: collapse; width: 100%; font-size: 10px; }
.ntb-matrix th, .ntb-matrix td { border: 1px solid var(--stroke); padding: 3px; text-align: center; }
.ntb-matrix-swatch { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 3px; border: 1px solid var(--stroke-strong); }
.ntb-matrix-cell { width: 100%; padding: 3px 2px; border: 0; border-radius: 3px; font-size: 9px; font-weight: 700; }
.ntb-matrix-cell.is-aaa { background: rgba(48, 209, 88, 0.25); color: #86efac; }
.ntb-matrix-cell.is-aa { background: rgba(56, 155, 255, 0.2); color: #93c5fd; }
.ntb-matrix-cell.is-fail { background: rgba(255, 69, 58, 0.22); color: #fca5a5; }

.ntb-staircase {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 160px;
  padding: 10px;
  border-radius: var(--r-tile);
  background: #101012;
  border: 1px solid var(--stroke);
}
.ntb-stair-step {
  flex: 1;
  border: 1px solid var(--stroke-strong);
  border-radius: 4px 4px 0 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 4px;
  font-size: 10px;
  font-weight: 700;
  color: #fff;
  text-shadow: 0 1px 2px #000;
}

.sc-tooltip {
  position: fixed;
  z-index: 9999;
  width: 220px;
  padding: 10px;
  border-radius: var(--r-tile);
  background: rgba(24, 24, 27, 0.96);
  border: 1px solid var(--stroke-strong);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.7);
  pointer-events: none;
  font-size: 11px;
}
.sc-tip-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.sc-tip-swatch { width: 16px; height: 16px; border-radius: 4px; border: 1px solid var(--stroke-strong); }
.sc-tip-title { font-weight: 700; }
.sc-tip-grid { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; margin: 0 0 6px; }
.sc-tip-grid dt { color: var(--text-3); }
.sc-tip-grid dd { margin: 0; font-family: var(--font-mono); text-align: right; }
.sc-tip-verdict { color: var(--text); font-weight: 600; margin-bottom: 2px; }
.sc-tip-advice { color: var(--text-2); }

/* ── Library ───────────────────────────────────────────────────────────── */

.ntb-category {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-3);
  margin: 12px 0 6px;
  font-weight: 700;
}
.ntb-theme {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--r-field);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
  margin-bottom: 5px;
}
.ntb-theme.is-mode-mismatch { opacity: 0.55; }
.ntb-theme-swatches { display: flex; gap: 2px; }
.ntb-theme-swatches i { width: 12px; height: 22px; border-radius: 3px; border: 1px solid var(--stroke); display: block; }
.ntb-theme-main {
  flex: 1;
  min-width: 0;
  text-align: left;
  background: transparent;
  border: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cs-theme-name { font-size: 12px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-scope-tag { font-size: 10px; color: var(--accent-text); }
.ntb-theme-del {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 16px;
  line-height: 1;
}
.ntb-theme-del:hover { color: var(--red); background: rgba(255, 69, 58, 0.14); }
.cs-lib-empty { padding: 16px; text-align: center; color: var(--text-3); font-size: 12px; }

/* ── Modals & Link Editor ──────────────────────────────────────────────── */

.ntb-modal {
  position: fixed;
  inset: 0;
  z-index: 5000;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.65);
  backdrop-filter: blur(6px);
}
.ntb-modal-box {
  width: min(100%, 440px);
  max-height: 88vh;
  overflow-y: auto;
  padding: 16px;
  border-radius: var(--r-card);
  background: var(--surface);
  border: 1px solid var(--stroke-strong);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.8);
}
.ntb-modal-title { margin: 0 0 12px; font-size: 15px; font-weight: 700; }
.ntb-modal-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; font-size: 12px; color: var(--text-2); }
.ntb-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
.ntb-pre {
  background: #0d0d10;
  border: 1px solid var(--stroke);
  border-radius: var(--r-small);
  padding: 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  max-height: 240px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.ntb-link-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 5px; }
.ntb-link-group { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--text-3); margin-top: 8px; }
.ntb-link-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--r-small);
  background: var(--surface-2);
  border: 1px solid var(--stroke);
}
.ntb-link-row.is-active { border-color: var(--accent-text); }
.ntb-link-swatch { width: 16px; height: 16px; border-radius: 4px; border: 1px solid var(--stroke-strong); flex: 0 0 auto; }
.ntb-link-name { flex: 1; min-width: 0; display: flex; flex-direction: column; font-size: 11px; }
.ntb-link-name code { font-family: var(--font-mono); font-size: 10px; color: var(--text-3); }
.ntb-link-follows { font-size: 10px; color: var(--text-3); }
.ntb-link-select { max-width: 130px; font-size: 11px; background: var(--surface-3); border: 1px solid var(--stroke); border-radius: 4px; padding: 3px 5px; }

================================================================================
# FILE: src/ui/shared-studio.js
================================================================================

/**
 * @file shared-studio.js
 * Responsibility: Unified studio controller shared by Side Panel (`sidepanel.html`)
 * and Full Editor Tab (`editor.html`). Drives all 13 Custom Theme Builder engine
 * capabilities, the Universal Website Bridge (`auto-mapper` + `theme-projector`),
 * `chrome.storage.local` persistence, live 60fps `requestAnimationFrame` streaming
 * to the target website tab, Hover Inspector toggle, 4-scope saving, extrapolation,
 * and JSON export/import.
 *
 * Public contract:
 * - Exports `initStudio({ surface: 'sidepanel' | 'editor', targetTabId?: number })`.
 * - Invariant: All engine theme writes go through `applyMany` / `applyToken` so
 *   links, border cohesion, locks, WCAG contrast guardrail, and 50-step deduped
 *   undo/redo stay on one authoritative seam.
 * - Invariant: Zero `localStorage`, zero `alert()`, zero inline event handlers.
 *
 * Design notes:
 * - Decouples engine state from host chrome so the studio never leaks theme
 *   tokens onto its own UI panels.
 * - Syncs open studio surfaces via `UI_STUDIO_STATE_SYNC` when Popup, Side Panel,
 *   or Editor Tab modify the active tab.
 */

import { MSG } from '../shared/protocol.js';
import { parseUrlParts, buildScopeKey, describeScope } from '../shared/scopes.js';
import { parseAnyColor, formatOklchAs, serializeTokenColor } from '../shared/color-formats.js';
import {
  loadStore,
  saveStore,
  getSiteMeta,
  updateSiteMeta,
  siteMetaKeyForUrl,
  saveThemeToScope,
  deleteThemeFromScope,
  extrapolateThemeToScope,
  setHostPaused,
  exportStoreJson,
  importStoreJson,
  createEmptySiteMeta,
} from '../shared/storage.js';
import { TOKENS, TOKEN_MAP, TOKEN_GROUPS, COUPLED_TOKENS, PRESETS } from '../engine/presets.js';
import {
  clamp,
  oklchToCss,
  oklchToHex,
  hexToOklch,
  parseOklch,
  isGamutClipped,
  getContrastRatio,
  generateAdvancedPalette,
  maxSrgbChroma,
} from '../engine/color-math.js';
import {
  HARMONIES,
  RANDOMIZE_PARAMS,
  RANDOMIZE_DEFAULTS,
  SLIDER_SPEC,
  normalizeGeneratorParams,
  randomParamValue,
  generateSmartTokenColor,
  generateCohesiveTheme,
  generateCreativeTheme,
  buildMutatedCreativeTheme,
  buildCreativeAnyColorAnywhere,
  pickFreshPastelHue,
  buildModeSeed,
  sanitizeShuffleBounds,
} from '../engine/generator.js';
import { TUNER_DEFAULTS, TUNER_FX_KEYS, TUNER_IDS, computeTunerProposal } from '../engine/tuner.js';
import {
  linkModeFor,
  resolveTheme,
  contrastDeficit,
  enforceThemeContrast,
  autonomousValueFor,
  shuffleWithinTheme,
} from '../engine/resolver.js';
import { ALL_DEFAULT_CATEGORIES, classifyAllSiteTokens } from '../bridge/auto-mapper.js';
import { projectThemeToSite, evaluateThemeCoverage } from '../bridge/theme-projector.js';
import {
  esc,
  renderScopesViews,
  renderSiteTokensMarkup,
  renderCanonicalTokensMarkup,
  renderLibraryMarkup,
} from './studio-views.js';

export function initStudio(config = {}) {
  const $ = (id) => document.getElementById(id);

  const state = {
    surface: config.surface || 'sidepanel',
    targetTabId: config.targetTabId ?? null,
    tabUrl: '',
    hostname: '',
    siteKey: '',
    siteMode: 'dark',
    paused: false,
    inspectorOn: false,

    // Scanned website tokens (unlimited N)
    scannedTokens: [],
    classifiedTokens: [],
    siteTokens: {},
    selectors: {},
    // Structural bindings from the projector: hardcoded selector -> `--ntb-*`
    // rewiring for pages that never declare CSS color variables.
    bindings: [],
    siteSearch: '',
    siteCategoryFilter: 'ALL',
    collapsedSiteGroups: new Set(),
    tokenRackView: 'site', // 'site' | 'engine'
    diagnostics: { scannedCount: 0, injectedCount: 0, stubbornCount: 0, verifiedChangedCount: 0 },
    readoutFormat: 'oklch', // 'oklch' | 'hex' | 'rgb' | 'hsl'

    // Canonical 17-role engine state
    themeState: { ...PRESETS[0].tokens },
    lockedTokens: new Set(),
    tokenLinks: {},
    preLinkValues: {},
    cohesionSig: null,
    activeTokenKey: '--primary-fill',
    editorTargetType: 'canonical', // 'canonical' | 'site'
    activeSiteTokenKey: null,
    editorColor: { l: 0.6, c: 0.18, h: 350, a: 1 },

    // Generator / Shuffler / Tuner state
    harmony: 'monochromatic',
    spread: 30,
    mode: 'dark',
    paletteParams: { hue: 340, chroma: 0.15, lift: 0.05, gamma: 1, gain: 0.95, temperature: -10 },
    shuffleBounds: { minHue: 0, maxHue: 360, minChroma: 0, maxChroma: 0.3, minLight: 0.05, maxLight: 0.98 },
    shuffleMode: 'full',
    pastelTone: 'dark',
    lastPastelHue: null,
    creativeRules: { splitHues: true, vividSurfaces: true, splitPolarity: false, wildStatus: false },
    creativeContrast: 3,
    isPlaying: false,
    playTimer: null,
    playSpeed: 5,
    contrastOn: true,
    sortMode: 'default',
    exportFormat: 'css',
    livePreview: true,
    randomizeSelection: { ...RANDOMIZE_DEFAULTS },
    tunerBase: null,
    tunerScopes: new Set(['surface', 'text', 'action', 'border', 'accent', 'status']),

    // History (50-step deduped)
    history: [],
    historyIndex: -1,

    // Persistent store & per-site metadata
    store: null,
    siteMeta: createEmptySiteMeta(),
    coverage: { perfect: true, missingTokens: [] },
    extrapolateSourceTheme: null,
    pendingNewCatTokenKey: null,

    // GenUX held rack swatches
    genuxHeld: Object.create(null),
    genuxLastSeed: '#63231f',
  };

  let resettingTuner = false;
  let suppressTunerStatus = false;
  let wheelDiscKey = '';
  let lastModalTrigger = null;
  let liveStreamRaf = 0;
  let pendingStreamPayload = null;
  let storeSaveTimer = null;

  function showNotice(msg, tone = 'info') {
    const bar = $('cs-notice');
    if (!bar) return;
    if (!msg) {
      bar.hidden = true;
      bar.textContent = '';
      return;
    }
    bar.hidden = false;
    bar.dataset.tone = tone;
    bar.textContent = msg;
  }

  function shuffleStatus(msg) {
    const el = $('sh-status');
    if (el && el.textContent !== msg) el.textContent = msg;
  }

  function themeObject() {
    const out = {};
    TOKENS.forEach((t) => {
      out[t.key] = state.themeState[t.key] || PRESETS[0].tokens[t.key];
    });
    return out;
  }

  function activeContrastFloor(override) {
    if (override != null) return override;
    if (!state.contrastOn) return 0;
    if (state.shuffleMode === 'creative') return Number(state.creativeContrast ?? 3);
    return 4.5;
  }

  function currentGeneratorParams() {
    return normalizeGeneratorParams({
      hue: state.paletteParams.hue,
      chroma: state.paletteParams.chroma,
      harmony: state.harmony,
      spread: state.spread,
      lift: state.paletteParams.lift,
      gain: state.paletteParams.gain,
      gamma: state.paletteParams.gamma,
      temperature: state.paletteParams.temperature,
      mode: state.siteMode || state.mode || 'dark',
    });
  }

  function adoptGeneratorParams(params) {
    const p = normalizeGeneratorParams(params);
    Object.assign(state.paletteParams, {
      hue: p.hue,
      chroma: p.chroma,
      lift: p.lift,
      gain: p.gain,
      gamma: p.gamma,
      temperature: p.temperature,
    });
    state.harmony = p.harmony;
    state.spread = p.spread;
    state.mode = p.mode;
    return p;
  }

  function resolverCtx(preserveBorders = false) {
    return {
      lockedTokens: state.lockedTokens,
      tokenLinks: state.tokenLinks,
      shuffleMode: state.shuffleMode,
      creativeRules: state.creativeRules,
      cohesionSig: state.cohesionSig,
      currentParams: currentGeneratorParams(),
      preserveBorders: preserveBorders || state.shuffleMode === 'creative',
    };
  }

  function cloneLinks(src = state.tokenLinks) {
    return JSON.parse(JSON.stringify(src || {}));
  }

  function setLockedFrom(list) {
    state.lockedTokens = new Set((Array.isArray(list) ? list : []).filter((k) => TOKEN_MAP[k]));
  }

  function defaultEditableToken() {
    const editable = (k) => !!TOKEN_MAP[k] && !state.lockedTokens.has(k) && linkModeFor(state.tokenLinks, k) === 'auto';
    if (editable('--accent-marker')) return '--accent-marker';
    if (editable('--primary-fill')) return '--primary-fill';
    const first = TOKENS.find((t) => editable(t.key));
    return first ? first.key : TOKENS[0].key;
  }

  // ---- Live Website Tab Bridge ----
  function projectAndStreamToTab(isLiveDraft = true) {
    const projected = projectThemeToSite(
      themeObject(),
      state.scannedTokens,
      state.siteMode,
      state.siteMeta,
      { existingSiteTokens: state.siteTokens },
    );
    state.classifiedTokens = projected.classifiedTokens;
    state.siteTokens = projected.siteTokens;
    state.selectors = projected.selectors;
    state.bindings = projected.bindings || [];

    if (state.targetTabId == null) return;

    pendingStreamPayload = {
      type: MSG.APPLY_LIVE_THEME,
      engineTokens: themeObject(),
      siteTokens: state.siteTokens,
      selectors: state.selectors,
      bindings: state.bindings,
      links: cloneLinks(),
      locked: [...state.lockedTokens],
      mode: state.siteMode,
      isLiveDraft,
      siteMeta: state.siteMeta,
    };

    if (!liveStreamRaf) {
      liveStreamRaf = requestAnimationFrame(() => {
        liveStreamRaf = 0;
        if (!pendingStreamPayload || state.targetTabId == null) return;
        const payload = pendingStreamPayload;
        pendingStreamPayload = null;
        chrome.tabs
          .sendMessage(state.targetTabId, payload)
          .then((resp) => {
            if (resp && resp.diagnostics) {
              state.diagnostics = resp.diagnostics;
              renderHeaderStatus();
            }
          })
          .catch(() => {});
      });
    }
  }

  function schedulePersistPrefs() {
    clearTimeout(storeSaveTimer);
    storeSaveTimer = setTimeout(async () => {
      if (!state.store) return;
      state.store.enginePrefs = {
        ...state.store.enginePrefs,
        harmony: state.harmony,
        spread: state.spread,
        paletteParams: { ...state.paletteParams },
        shuffleMode: state.shuffleMode,
        pastelTone: state.pastelTone,
        creativeRules: { ...state.creativeRules },
        creativeContrast: state.creativeContrast,
        contrastOn: state.contrastOn,
        playSpeed: state.playSpeed,
        shuffleBounds: { ...state.shuffleBounds },
        randomizeSelection: { ...state.randomizeSelection },
        readoutFormat: state.readoutFormat,
      };
      await saveStore(state.store);
    }, 250);
  }

  async function saveCurrentSiteMeta() {
    if (!state.siteKey) return;
    state.siteMeta = await updateSiteMeta(state.siteKey, state.siteMeta);
  }

  // ---- Single Write Seam ----
  function applyToken(key, value, record = true, writeStorage = true) {
    if (!TOKEN_MAP[key] || typeof value !== 'string' || state.lockedTokens.has(key)) return;
    state.tunerBase = null;
    resetTunerSliders();
    delete state.preLinkValues[key];
    const preserveBorders = state.shuffleMode === 'creative';
    const res1 = resolveTheme({ ...themeObject(), [key]: value }, resolverCtx(preserveBorders));
    state.cohesionSig = res1.cohesionSig;
    let next = res1.theme;
    const floor = activeContrastFloor();
    if (floor > 0) {
      const enforced = enforceThemeContrast(next, floor, resolverCtx(preserveBorders));
      const res2 = resolveTheme(enforced, resolverCtx(preserveBorders));
      state.cohesionSig = res2.cohesionSig;
      next = res2.theme;
    }
    Object.entries(next).forEach(([k, v]) => {
      state.themeState[k] = v;
    });
    projectAndStreamToTab(true);
    if (record) pushHistory();
    if (writeStorage) schedulePersistPrefs();
    renderTokens();
    renderSiteTokens();
    renderScopes();
  }

  function applyMany(next, record = true, options = {}) {
    const {
      writeStorage = true,
      render = true,
      protectLocked = false,
      resetTunerBase = true,
      preserveBorders = false,
      minContrast = null,
    } = options;

    Object.keys(next).forEach((k) => {
      delete state.preLinkValues[k];
    });
    if (resetTunerBase) {
      state.tunerBase = null;
      resetTunerSliders();
    }

    const keepBorders = preserveBorders || state.shuffleMode === 'creative';
    const res1 = resolveTheme(next, resolverCtx(keepBorders));
    state.cohesionSig = res1.cohesionSig;
    let final = res1.theme;

    const floor = activeContrastFloor(minContrast);
    if (floor > 0) {
      final = enforceThemeContrast(final, floor, resolverCtx(keepBorders));
    }
    if (protectLocked) {
      final = { ...final };
      TOKENS.forEach((t) => {
        if (state.lockedTokens.has(t.key) && t.key in next) final[t.key] = next[t.key];
      });
    }
    const res2 = resolveTheme(final, resolverCtx(keepBorders));
    state.cohesionSig = res2.cohesionSig;
    final = res2.theme;

    Object.entries(final).forEach(([k, v]) => {
      state.themeState[k] = v;
    });

    projectAndStreamToTab(true);
    if (record) pushHistory();
    if (writeStorage) schedulePersistPrefs();
    if (render) renderAll();
  }

  // ---- 50-Step Deduped History ----
  function pushHistory() {
    const snap = {
      theme: { ...state.themeState },
      links: cloneLinks(),
      locked: [...state.lockedTokens],
      siteManual: { ...(state.siteMeta.manualOverrides || {}) },
    };
    if (state.historyIndex >= 0 && JSON.stringify(state.history[state.historyIndex]) === JSON.stringify(snap)) {
      return;
    }
    state.history = state.history.slice(0, state.historyIndex + 1);
    state.history.push(snap);
    if (state.history.length > 50) state.history.shift();
    state.historyIndex = state.history.length - 1;
    syncHistoryButtons();
  }

  function jumpHistory(index) {
    if (index < 0 || index >= state.history.length) return;
    state.tunerBase = null;
    resetTunerSliders();
    state.historyIndex = index;
    const snap = state.history[index];
    state.themeState = { ...snap.theme };
    state.tokenLinks = cloneLinks(snap.links);
    setLockedFrom(snap.locked || []);
    state.siteMeta.manualOverrides = { ...(snap.siteManual || {}) };
    saveCurrentSiteMeta();
    projectAndStreamToTab(true);
    syncHistoryButtons();
    schedulePersistPrefs();
    renderAll();
  }

  function syncHistoryButtons() {
    const u = $('sh-undo');
    const r = $('sh-redo');
    if (u) {
      u.disabled = state.historyIndex <= 0;
      u.title = u.disabled ? 'No earlier snapshot' : 'Undo the last theme write';
    }
    if (r) {
      r.disabled = state.historyIndex >= state.history.length - 1;
      r.title = r.disabled ? 'No later snapshot' : 'Redo the undone theme write';
    }
  }

  // ---- Link Map Actions ----
  function linkBaseTheme() {
    const base = { ...themeObject() };
    Object.keys(state.preLinkValues).forEach((k) => {
      if (linkModeFor(state.tokenLinks, k) === 'auto' && state.preLinkValues[k] != null) {
        base[k] = state.preLinkValues[k];
      }
    });
    return base;
  }

  function commitLinkState() {
    const preserveBorders = state.shuffleMode === 'creative';
    const res1 = resolveTheme(linkBaseTheme(), resolverCtx(preserveBorders));
    state.cohesionSig = res1.cohesionSig;
    let next = res1.theme;
    const floor = activeContrastFloor();
    if (floor > 0) {
      const enforced = enforceThemeContrast(next, floor, resolverCtx(preserveBorders));
      const res2 = resolveTheme(enforced, resolverCtx(preserveBorders));
      state.cohesionSig = res2.cohesionSig;
      next = res2.theme;
    }
    Object.entries(next).forEach(([k, v]) => {
      state.themeState[k] = v;
    });
    projectAndStreamToTab(true);
    state.tunerBase = null;
    resetTunerSliders();
    pushHistory();
    schedulePersistPrefs();
    renderAll();
  }

  function setTokenLink(key, value) {
    if (!TOKEN_MAP[key] || state.lockedTokens.has(key)) return;
    const wasAuto = linkModeFor(state.tokenLinks, key) === 'auto';
    let nextLink = null;
    if (value === 'none' || value === 'transparent') nextLink = { mode: value, source: null };
    else if (value.startsWith('link:') && TOKEN_MAP[value.slice(5)] && value.slice(5) !== key) {
      nextLink = { mode: 'link', source: value.slice(5) };
    }
    if (nextLink) {
      if (wasAuto) state.preLinkValues[key] = state.themeState[key];
      state.tokenLinks[key] = nextLink;
    } else {
      delete state.tokenLinks[key];
      if (state.preLinkValues[key] == null) {
        state.preLinkValues[key] = autonomousValueFor(key, themeObject(), currentGeneratorParams());
      }
    }
    commitLinkState();
    if (!nextLink) delete state.preLinkValues[key];
  }

  function clearAllLinks() {
    Object.keys(state.tokenLinks).forEach((k) => {
      if (!state.lockedTokens.has(k)) delete state.tokenLinks[k];
    });
    state.preLinkValues = {};
    commitLinkState();
  }

  // ---- Color Wheel & Editor ----
  const WHEEL_CHROMA_MAX = SLIDER_SPEC['ed-c'].max;

  function maxChromaAt(l, h) {
    let c = WHEEL_CHROMA_MAX;
    while (c > 0 && isGamutClipped(l, c, h)) c = Math.max(0, Math.round((c - 0.004) * 1000) / 1000);
    return c;
  }

  function wheelGeometry() {
    const wheel = $('ed-wheel');
    const rect = wheel.getBoundingClientRect();
    const layoutW = wheel.offsetWidth || rect.width;
    const scale = layoutW ? rect.width / layoutW : 1;
    const cs = getComputedStyle(wheel);
    const bl = parseFloat(cs.borderLeftWidth) || 0;
    const bt = parseFloat(cs.borderTopWidth) || 0;
    return {
      originX: rect.left + bl * scale,
      originY: rect.top + bt * scale,
      scale,
      radius: (wheel.clientWidth || layoutW) / 2,
    };
  }

  function paintWheelDisc() {
    const wheel = $('ed-wheel');
    const canvas = $('ed-wheel-canvas');
    if (!wheel || !canvas || !wheel.clientWidth) return;
    const size = Math.max(1, Math.round(wheel.clientWidth));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const key = size + '|' + state.editorColor.l.toFixed(3) + '|' + dpr;
    if (key === wheelDiscKey) return;
    wheelDiscKey = key;
    const px = Math.round(size * dpr);
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(px, px);
    const R = size / 2;
    const L = state.editorColor.l;
    const ceiling = new Float32Array(361);
    for (let h = 0; h <= 360; h++) ceiling[h] = maxChromaAt(L, h);
    for (let y = 0; y < px; y++) {
      const cy = (y + 0.5) / dpr - R;
      for (let x = 0; x < px; x++) {
        const cx = (x + 0.5) / dpr - R;
        const i = (y * px + x) * 4;
        const d = Math.hypot(cx, cy);
        if (d > R) {
          img.data[i + 3] = 0;
          continue;
        }
        let h = (Math.atan2(cy, cx) * 180) / Math.PI;
        if (h < 0) h += 360;
        const c = Math.min(1, d / R) * ceiling[Math.round(h) % 360];
        const rgb = parseAnyColor(oklchToCss(L, c, h));
        // Use fast direct sRGB conversion via oklchToHex/parse or oklchToRgb
        const hex = oklchToHex(L, c, h);
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        img.data[i] = r;
        img.data[i + 1] = g;
        img.data[i + 2] = b;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    ctx.lineWidth = 1;
    [1 / 3, 2 / 3].forEach((f) => {
      ctx.beginPath();
      ctx.arc(R, R, R * f, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,.22)';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(R, R, R * f, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,.20)';
      ctx.stroke();
    });
  }

  function updateWheelThumb() {
    const dot = $('ed-wheel-dot');
    const wheel = $('ed-wheel');
    if (!dot || !wheel || !wheel.clientWidth) return;
    const g = wheelGeometry();
    const { l, c, h } = state.editorColor;
    const ceiling = maxChromaAt(l, h);
    const r = g.radius * (ceiling > 0 ? clamp(c / ceiling, 0, 1) : 0);
    const a = (h * Math.PI) / 180;
    dot.style.left = g.radius + r * Math.cos(a) + 'px';
    dot.style.top = g.radius + r * Math.sin(a) + 'px';
    dot.style.background = oklchToCss(l, c, h);
  }

  function setSliderOutput(id, value) {
    const out = $(id + '-val');
    const spec = SLIDER_SPEC[id];
    if (out && spec) out.textContent = spec.format(value);
  }

  function updateReadout() {
    const { l, c, h, a = 1 } = state.editorColor;
    const css = formatOklchAs({ l, c, h, a }, 'oklch');
    const hex = oklchToHex(l, c, h);
    if ($('ed-swatch')) $('ed-swatch').style.background = css;
    if ($('ed-hex')) $('ed-hex').value = hex;
    if ($('ed-oklch')) $('ed-oklch').textContent = formatOklchAs({ l, c, h, a }, state.readoutFormat);

    const clipped = isGamutClipped(l, c, h);
    const badge = $('ed-gamut');
    if (badge) {
      badge.textContent = clipped ? 'GAMUT CLIP' : 'IN GAMUT';
      badge.className = 'ntb-badge' + (clipped ? ' is-clip' : '');
      badge.dataset.tone = clipped ? 'wip' : 'ready';
    }
    const ratio = getContrastRatio(oklchToCss(l, c, h), '#ffffff');
    const cb = $('ed-contrast');
    if (cb) {
      cb.textContent = `AA vs white ${ratio.toFixed(1)}:1`;
      cb.className = 'ntb-badge ' + (ratio >= 4.5 ? 'is-pass' : 'is-clip');
      cb.dataset.tone = ratio >= 4.5 ? 'ready' : 'wip';
    }

    const targetName = $('ed-target-name');
    const targetKey = $('ed-target-key');
    if (state.editorTargetType === 'site' && state.activeSiteTokenKey) {
      const nick = state.siteMeta.nicknames[state.activeSiteTokenKey];
      if (targetName) targetName.textContent = nick || 'Site variable';
      if (targetKey) targetKey.textContent = state.activeSiteTokenKey;
    } else {
      const key = state.activeTokenKey;
      if (targetName) targetName.textContent = key && TOKEN_MAP[key] ? TOKEN_MAP[key].label : 'No token selected';
      if (targetKey) targetKey.textContent = key || '\u2014';
    }

    document.querySelectorAll('#ed-format-tabs [data-fmt]').forEach((btn) => {
      const on = btn.dataset.fmt === state.readoutFormat;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });

    paintWheelDisc();
    updateWheelThumb();

    const wheel = $('ed-wheel');
    if (wheel) {
      const now = Math.min(359, Math.max(0, Math.round(h)));
      wheel.setAttribute('aria-valuenow', String(now));
      wheel.setAttribute('aria-valuetext', `Hue ${now} degrees, chroma ${Number(c).toFixed(3)}`);
    }

    const wrap = $('ed-l') && $('ed-l').closest('.lg-slider');
    const track = wrap && wrap.querySelector('.lg-slider-track');
    if (track) {
      const mid = oklchToHex(0.55, Math.min(c, 0.2), h);
      track.style.background = `linear-gradient(90deg, #000 0%, ${mid} 50%, #fff 100%)`;
    }
  }

  function renderEditor() {
    const { l, c, h, a = 1 } = state.editorColor;
    if ($('ed-l')) $('ed-l').value = l;
    if ($('ed-c')) $('ed-c').value = c;
    if ($('ed-h')) $('ed-h').value = h;
    if ($('ed-a')) $('ed-a').value = a;
    setSliderOutput('ed-l', l);
    setSliderOutput('ed-c', c);
    setSliderOutput('ed-h', h);
    if ($('ed-a-val')) $('ed-a-val').textContent = Math.round(a * 100) + '%';
    updateReadout();
    const shades = $('ed-shades');
    if (shades) {
      shades.innerHTML = Array.from({ length: 20 }, (_, i) => {
        const t = i / 19;
        const sl = clamp(0.98 - t * 0.92, 0, 1);
        return `<div style="background:${oklchToCss(sl, c, h)}"></div>`;
      }).join('');
    }
  }

  function setEditor(patch) {
    state.editorColor = { ...state.editorColor, ...patch };
    state.editorColor.l = clamp(state.editorColor.l, 0, 1);
    state.editorColor.c = clamp(state.editorColor.c, 0, 0.4);
    state.editorColor.h = clamp(state.editorColor.h, 0, 360);
    state.editorColor.a = clamp(state.editorColor.a != null ? state.editorColor.a : 1, 0, 1);
    renderEditor();
  }

  function liveTokenEdit(record) {
    if (state.editorTargetType === 'site' && state.activeSiteTokenKey) {
      const key = state.activeSiteTokenKey;
      if ((state.siteMeta.locked || []).includes(key)) return false;
      const tok = state.classifiedTokens.find((t) => t.key === key);
      const serialized = serializeTokenColor(state.editorColor, tok ? tok.formatKind : 'color', tok ? tok.rawValue : '');
      state.siteMeta.manualOverrides[key] = serialized;
      projectAndStreamToTab(true);
      renderSiteTokens();
      if (record) {
        pushHistory();
        saveCurrentSiteMeta();
      }
      return true;
    }
    if (!state.activeTokenKey || state.lockedTokens.has(state.activeTokenKey)) return false;
    const { l, c, h } = state.editorColor;
    applyToken(state.activeTokenKey, oklchToCss(l, c, h), record, record);
    return true;
  }

  function selectCanonicalToken(key) {
    state.editorTargetType = 'canonical';
    state.activeTokenKey = key;
    state.activeSiteTokenKey = null;
    const ok = parseOklch(state.themeState[key]) || hexToOklch(state.themeState[key]);
    if (ok) {
      state.editorColor = { ...ok, a: 1 };
      renderEditor();
    }
    renderTokens();
    renderSiteTokens();
  }

  function selectSiteToken(key) {
    const tok = state.classifiedTokens.find((t) => t.key === key);
    if (!tok) return;
    state.editorTargetType = 'site';
    state.activeSiteTokenKey = key;
    const currentVal = state.siteTokens[key] || tok.computedValue || tok.rawValue;
    const parsed = parseAnyColor(currentVal) || tok.originalOklch || { l: 0.5, c: 0.1, h: 0, a: 1 };
    state.editorColor = { ...parsed };
    renderEditor();
    renderTokens();
    renderSiteTokens();
    // Switch to Editor tab automatically so user can immediately edit
    activateToolTab('editor');
  }

  // ---- Generator & GenUX ----
  function renderGenerator() {
    const p = state.paletteParams;
    const colors = generateAdvancedPalette(p);
    const pal = $('gen-palette');
    if (pal) {
      pal.innerHTML = colors.map((c, i) => `<div data-index="${i}" style="background:${c}" title="${c}"></div>`).join('');
    }
    ['h', 'c', 'spread', 'lift', 'gamma', 'gain', 'temp'].forEach((k) => {
      const id = 'gen-' + k;
      const el = $(id);
      if (!el) return;
      const val = k === 'spread' ? state.spread : p[SLIDER_SPEC[id].param];
      el.value = val;
      setSliderOutput(id, val);
    });
    if ($('genux-h')) {
      $('genux-h').value = p.hue;
      if ($('genux-h-val')) $('genux-h-val').textContent = String(Math.round(p.hue));
    }
    if ($('genux-c')) {
      $('genux-c').value = p.chroma;
      if ($('genux-c-val')) $('genux-c-val').textContent = Number(p.chroma).toFixed(3);
    }

    document.querySelectorAll('#gen-harmonies .ntb-chip').forEach((b) => {
      const on = b.dataset.harmony === state.harmony;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#gen-mode .ntb-chip').forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#genux-tone [data-tone]').forEach((b) => {
      const on = b.dataset.tone === state.mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    buildGenuxRack(colors);
  }

  function buildGenuxRack(colors) {
    const host = $('genux-swatch-rack');
    if (!host || !colors.length) return;
    if (host.childElementCount !== colors.length) {
      host.innerHTML = colors
        .map(
          (_, i) => `<div class="ntb-genux-row" data-genux-row="${i}">
          <button type="button" class="ntb-genux-chip lg-glass" data-genux-act="edit" data-index="${i}"></button>
          <span class="ntb-genux-info"><code class="ntb-genux-hex"></code><span class="ntb-genux-aa"></span></span>
          <span class="ntb-genux-acts">
            <button type="button" class="ntb-genux-icon lg-glass" data-genux-act="hex" title="Copy hex">HEX</button>
            <button type="button" class="ntb-genux-icon lg-glass" data-genux-act="oklch" title="Copy OKLCH">OKL</button>
            <button type="button" class="ntb-genux-icon lg-glass" data-genux-act="base" title="Use as base">BASE</button>
            <button type="button" class="ntb-genux-icon lg-glass" data-genux-act="hold" aria-pressed="false" title="Hold colour">HOLD</button>
          </span>
        </div>`,
        )
        .join('');
    }
    const appBg = state.themeState['--app-bg'] || 'oklch(0.14 0.005 60)';
    let pass = 0;
    colors.forEach((rawColor, i) => {
      const row = host.querySelector(`[data-genux-row="${i}"]`);
      if (!row) return;
      const color = Object.prototype.hasOwnProperty.call(state.genuxHeld, i) ? state.genuxHeld[i] : rawColor;
      row.dataset.color = color;
      const ok = parseOklch(color);
      const hex = ok ? oklchToHex(ok.l, ok.c, ok.h) : color;
      const ratio = getContrastRatio(color, appBg);
      const chip = row.querySelector('[data-genux-act="edit"]');
      chip.style.background = color;
      row.querySelector('.ntb-genux-hex').textContent = hex;
      const aa = row.querySelector('.ntb-genux-aa');
      if (Number.isFinite(ratio)) {
        if (ratio >= 4.5) pass += 1;
        aa.textContent = `${ratio.toFixed(1)}:1 ${ratio >= 4.5 ? 'AA' : 'low'}`;
        aa.dataset.tone = ratio >= 4.5 ? 'ready' : 'wip';
      }
      const on = Object.prototype.hasOwnProperty.call(state.genuxHeld, i);
      const hold = row.querySelector('[data-genux-act="hold"]');
      hold.setAttribute('aria-pressed', String(on));
      hold.classList.toggle('is-active', on);
      row.classList.toggle('is-held', on);
    });
    const summary = $('genux-contrast-summary');
    if (summary) summary.textContent = `${pass}/${colors.length} steps AA on App Background`;
  }

  function paletteToTheme() {
    const params = currentGeneratorParams();
    // Enforce siteMode on live website projection so Light and Dark never cross-apply
    if (state.siteMode) params.mode = state.siteMode;
    const generated = generateCohesiveTheme(params);
    const next = { ...themeObject() };
    TOKENS.forEach((t) => {
      if (!state.lockedTokens.has(t.key)) next[t.key] = generated[t.key];
    });
    return next;
  }

  function generateTheme() {
    applyMany(paletteToTheme(), true, { protectLocked: true });
  }

  function randomizeGeneratorParams() {
    const next = currentGeneratorParams();
    RANDOMIZE_PARAMS.forEach(({ key }) => {
      if (state.randomizeSelection[key] !== false) {
        const val = randomParamValue(key, key === 'mode' ? state.siteMode : null);
        if (val !== null) next[key] = val;
      }
    });
    if (state.siteMode) next.mode = state.siteMode;
    return adoptGeneratorParams(next);
  }

  function randomizeAndApply() {
    randomizeGeneratorParams();
    renderGenerator();
    generateTheme();
  }

  function onParamInput() {
    if (state.livePreview) {
      applyMany(paletteToTheme(), false, { writeStorage: false, protectLocked: true });
    } else {
      renderGenerator();
    }
  }

  function onParamCommit() {
    if (state.livePreview) {
      pushHistory();
      schedulePersistPrefs();
    }
  }

  // ---- Shuffler & Creative & Tuner ----
  const MODE_HELP = {
    full: 'Full theme: cohesive family. Hue and accent relationship move on every shuffle.',
    pastel: 'Pastel: gamut-balanced soft palettes with tinted ink text and crisp elevation.',
    rich: 'Rich: saturated family. Deeper surfaces and stronger accents.',
    creative: 'Creative sandbox: choose which rules to break and readability floor.',
  };

  function syncCreativePanelUI() {
    const pWrap = $('sh-pastel-tone-wrap');
    if (pWrap) pWrap.hidden = state.shuffleMode !== 'pastel';
    document.querySelectorAll('#sh-pastel-tone [data-pastel-tone]').forEach((btn) => {
      const on = btn.dataset.pastelTone === state.pastelTone;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });

    const panel = $('sh-creative-panel');
    if (panel) panel.hidden = state.shuffleMode !== 'creative';
    document.querySelectorAll('#sh-creative-rules [data-creative-rule]').forEach((btn) => {
      const on = !!(state.creativeRules && state.creativeRules[btn.dataset.creativeRule]);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#sh-creative-contrast [data-creative-contrast]').forEach((btn) => {
      const on = Number(state.creativeContrast) === Number(btn.dataset.creativeContrast);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  function applyCohesiveSeed(seed, record, writeStorage) {
    const grid = adoptGeneratorParams(seed);
    const effective = { ...seed, ...grid, mode: state.siteMode || grid.mode };
    if (effective.pastel) {
      effective.pastelTone = state.siteMode || effective.pastelTone;
      state.lastPastelHue = effective.hue;
    }
    const generated = effective.creative === true ? generateCreativeTheme(effective) : generateCohesiveTheme(effective);
    const next = {};
    TOKENS.forEach((t) => {
      if (!state.lockedTokens.has(t.key)) next[t.key] = generated[t.key];
    });
    applyMany({ ...themeObject(), ...next }, record, {
      protectLocked: true,
      writeStorage: writeStorage !== false,
      preserveBorders: effective.creative === true,
    });
    renderGenerator();
  }

  function shuffleByMode() {
    const mode = state.shuffleMode || 'full';
    const label = mode === 'pastel' ? 'Pastel' : mode === 'rich' ? 'Rich' : mode === 'creative' ? 'Creative' : 'Full theme';
    if (mode === 'full') {
      randomizeAndApply();
    } else {
      const seed = buildModeSeed(mode, currentGeneratorParams(), {
        pastelTone: state.pastelTone,
        lastPastelHue: state.lastPastelHue,
        creativeRules: state.creativeRules,
        siteMode: state.siteMode,
      });
      applyCohesiveSeed(seed, true, true);
    }
    shuffleStatus(`${label} shuffled.`);
  }

  function shuffleWithin() {
    const { next, degraded } = shuffleWithinTheme(
      themeObject(),
      state.lockedTokens,
      state.tokenLinks,
      activeContrastFloor(),
    );
    if (!next) {
      shuffleStatus('No rearrangement available; colours unchanged.');
      return;
    }
    applyMany(next, true, {
      protectLocked: true,
      preserveBorders: true,
      ...(degraded ? { minContrast: 0 } : {}),
    });
    shuffleStatus(
      degraded
        ? 'Shuffled current palette (locked token limits contrast).'
        : 'Shuffled within theme using only the current palette.',
    );
  }

  function smartShuffle() {
    const b = state.shuffleBounds;
    const mode = state.siteMode || 'dark';
    const next = themeObject();
    TOKENS.forEach((t) => {
      if (!state.lockedTokens.has(t.key)) next[t.key] = generateSmartTokenColor(t.key, b, true, mode);
    });
    applyMany(next, true, { protectLocked: true });
  }

  function autoplayStep() {
    const mode = state.shuffleMode || 'full';
    if (mode === 'full') {
      randomizeGeneratorParams();
      renderGenerator();
      applyCohesiveSeed(currentGeneratorParams(), false, false);
    } else {
      const seed = buildModeSeed(mode, currentGeneratorParams(), {
        pastelTone: state.pastelTone,
        lastPastelHue: state.lastPastelHue,
        creativeRules: state.creativeRules,
        siteMode: state.siteMode,
      });
      applyCohesiveSeed(seed, false, false);
    }
  }

  function toggleAutoplay() {
    state.isPlaying = !state.isPlaying;
    const btn = $('sh-play');
    if (btn) {
      btn.setAttribute('aria-pressed', String(state.isPlaying));
      btn.textContent = state.isPlaying ? 'Autoplay: on' : 'Autoplay: off';
    }
    if (state.isPlaying) {
      state.playTimer = setInterval(autoplayStep, clamp(state.playSpeed, 1, 10) * 1000);
      shuffleStatus(`Autoplay on (${state.playSpeed}s interval, no history churn).`);
    } else {
      clearInterval(state.playTimer);
      state.playTimer = null;
      shuffleStatus('Autoplay off.');
    }
  }

  function resetTunerSliders() {
    resettingTuner = true;
    TUNER_IDS.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.value = String(TUNER_DEFAULTS[id]);
      setSliderOutput(id, TUNER_DEFAULTS[id]);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    resettingTuner = false;
  }

  function readTunerValues() {
    const out = {};
    TUNER_IDS.forEach((id) => {
      const el = $(id);
      out[id] = el ? parseFloat(el.value) : TUNER_DEFAULTS[id];
    });
    return out;
  }

  function previewTuner() {
    const base = state.tunerBase || themeObject();
    const next = computeTunerProposal(base, readTunerValues(), state.lockedTokens, state.tunerScopes);
    applyMany(next, false, { writeStorage: false, protectLocked: true, resetTunerBase: false });
  }

  function commitTuner() {
    previewTuner();
    pushHistory();
    schedulePersistPrefs();
  }

  // ---- Rendering ----
  function renderTokens() {
    const list = $('ntb-token-list');
    const pillsHost = $('ntb-group-locks');
    if (!list) return;
    const { rowsHtml, groupPillsHtml } = renderCanonicalTokensMarkup(state);
    list.innerHTML = rowsHtml;
    if (pillsHost) pillsHost.innerHTML = groupPillsHtml;
  }

  function renderSiteTokens() {
    const host = $('cs-site-token-list');
    if (!host) return;
    const filterHost = $('cs-site-cats');
    if (filterHost) {
      const custom = state.siteMeta.customCategories || [];
      const cats = ['ALL', ...ALL_DEFAULT_CATEGORIES, ...custom.filter((c) => !ALL_DEFAULT_CATEGORIES.includes(c))];
      filterHost.innerHTML = cats
        .map((c) => {
          const count =
            c === 'ALL'
              ? state.classifiedTokens.length
              : state.classifiedTokens.filter((t) => t.category === c).length;
          if (c !== 'ALL' && count === 0) return '';
          const on = state.siteCategoryFilter === c;
          return `<button type="button" class="ntb-chip ${on ? 'is-active' : ''}" data-site-cat="${esc(c)}" aria-pressed="${on}">${c === 'ALL' ? 'All' : esc(c)} (${count})</button>`;
        })
        .join('');
    }
    host.innerHTML = renderSiteTokensMarkup(state.classifiedTokens, state.siteTokens, state.siteMeta, {
      searchQuery: state.siteSearch,
      categoryFilter: state.siteCategoryFilter,
      activeSiteTokenKey: state.editorTargetType === 'site' ? state.activeSiteTokenKey : null,
      readoutFormat: state.readoutFormat,
      collapsedGroups: state.collapsedSiteGroups,
    });
  }

  function renderLibrary() {
    const host = $('ntb-library-list');
    if (!host) return;
    const q = $('tk-search') ? $('tk-search').value : '';
    host.innerHTML = renderLibraryMarkup(state.store, PRESETS, q, state.siteMode);
  }

  function renderScopes() {
    renderScopesViews($, state);
  }

  function renderLinkEditor() {
    const list = $('link-editor-list');
    if (!list) return;
    const linkOptions = (key) => {
      const modes = [
        ['auto', 'Auto'],
        ['none', 'None'],
        ['transparent', 'Transparent'],
      ]
        .map(([v, label]) => `<option value="${v}">${label}</option>`)
        .join('');
      const targets = TOKENS.filter((t) => t.key !== key)
        .map((t) => `<option value="link:${t.key}">${esc(t.label)}</option>`)
        .join('');
      return modes + '<optgroup label="Follow canonical role">' + targets + '</optgroup>';
    };

    if (list.dataset.built !== '1') {
      const rows = [];
      TOKEN_GROUPS.forEach((group) => {
        rows.push(`<li class="ntb-link-group" aria-hidden="true">${esc(group)}</li>`);
        TOKENS.filter((t) => t.group === group).forEach((t) => {
          const id = 'link-follow-' + t.key.replace(/^--/, '');
          rows.push(`<li class="ntb-link-row" data-link-row="${t.key}">
            <span class="ntb-link-swatch" aria-hidden="true"></span>
            <span class="ntb-link-name"><strong>${esc(t.label)}</strong><code>${esc(t.key)}</code></span>
            <label class="ntb-link-follows" for="${id}">Follows</label>
            <select id="${id}" class="ntb-link-select" data-link-edit="${t.key}">${linkOptions(t.key)}</select>
          </li>`);
        });
      });
      list.innerHTML = rows.join('');
      list.dataset.built = '1';
    }

    TOKENS.forEach((t) => {
      const row = list.querySelector(`[data-link-row="${t.key}"]`);
      if (!row) return;
      const sel = row.querySelector('select');
      const link = state.tokenLinks[t.key];
      const val = link && link.mode === 'link' ? 'link:' + link.source : linkModeFor(state.tokenLinks, t.key);
      if (sel.value !== val) sel.value = val;
      const locked = state.lockedTokens.has(t.key);
      sel.disabled = locked;
      row.querySelector('.ntb-link-swatch').style.background = state.themeState[t.key] || '#333';
      row.classList.toggle('is-active', state.activeTokenKey === t.key);
    });
  }

  function renderHeaderStatus() {
    if ($('cs-site-host')) $('cs-site-host').textContent = state.hostname || 'No active webpage';
    if ($('cs-mode-badge')) {
      $('cs-mode-badge').textContent = state.siteMode === 'light' ? 'Light mode' : 'Dark mode';
      $('cs-mode-badge').dataset.mode = state.siteMode;
    }
    if ($('cs-token-count')) {
      const total = state.scannedTokens.length;
      const inj = state.diagnostics?.injectedCount || Object.keys(state.siteTokens || {}).length;
      const stub = state.diagnostics?.stubbornCount || 0;
      const ver = state.diagnostics?.verifiedChangedCount || 0;
      const countEl = $('cs-token-count');
      if (total > 0 && inj > 0) {
        countEl.textContent = `Applied ${inj}/${total}`;
        countEl.title = `Scanned: ${total} · Injected: ${inj} · Forced cascade: ${stub} · Verified DOM: ${ver}`;
      } else {
        countEl.textContent = `${total} tokens`;
        countEl.title = `Scanned ${total} CSS color tokens`;
      }
    }
    const pauseBtn = $('cs-pause-btn');
    if (pauseBtn) {
      pauseBtn.textContent = state.paused ? 'Paused' : 'Live ON';
      pauseBtn.setAttribute('aria-pressed', String(!state.paused));
      pauseBtn.classList.toggle('is-active', !state.paused);
    }
    const inspBtn = $('cs-inspect-btn');
    if (inspBtn) {
      inspBtn.setAttribute('aria-pressed', String(state.inspectorOn));
      inspBtn.classList.toggle('is-active', state.inspectorOn);
      inspBtn.textContent = state.inspectorOn ? 'Inspecting (Esc)' : 'Inspect';
    }
    const covBanner = $('cs-coverage-banner');
    if (covBanner) {
      if (state.coverage && !state.coverage.perfect && state.coverage.missingTokens.length > 0) {
        covBanner.hidden = false;
        const cntEl = $('cs-coverage-count');
        if (cntEl) cntEl.textContent = String(state.coverage.missingTokens.length);
      } else {
        covBanner.hidden = true;
      }
    }
  }

  function renderRandomizeSelector() {
    const grid = $('gen-randomize-list');
    if (!grid) return;
    grid.innerHTML = RANDOMIZE_PARAMS.map(
      (p) =>
        `<label class="ntb-check" for="rand-${p.key}"><input type="checkbox" id="rand-${p.key}" data-randomize="${p.key}"${state.randomizeSelection[p.key] !== false ? ' checked' : ''}> ${esc(p.label)}</label>`,
    ).join('');
  }

  function renderAll() {
    renderHeaderStatus();
    renderTokens();
    renderSiteTokens();
    renderEditor();
    renderGenerator();
    renderScopes();
    renderLibrary();
    renderLinkEditor();
    syncHistoryButtons();
    syncCreativePanelUI();
    const help = $('sh-mode-help');
    if (help) help.textContent = MODE_HELP[state.shuffleMode] || MODE_HELP.full;
  }

  // ---- Modals ----
  function openModal(name) {
    const m = document.querySelector(`.ntb-modal[data-modal="${name}"]`);
    if (!m) return;
    lastModalTrigger = document.activeElement;
    m.hidden = false;
    const f = m.querySelector('[data-autofocus], input, select, textarea, button:not([disabled])');
    if (f) f.focus();
  }

  function closeModals() {
    document.querySelectorAll('.ntb-modal').forEach((m) => {
      m.hidden = true;
    });
    if (lastModalTrigger && document.contains(lastModalTrigger)) {
      try {
        lastModalTrigger.focus();
      } catch (_) {}
    }
    lastModalTrigger = null;
  }

  function activateToolTab(tabName) {
    document.querySelectorAll('.ntb-tab').forEach((t) => {
      const on = t.dataset.tab === tabName;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
      if (on) t.setAttribute('data-selected', '');
      else t.removeAttribute('data-selected');
    });
    document.querySelectorAll('.ntb-panel').forEach((p) => {
      p.classList.toggle('is-active', p.dataset.panel === tabName);
    });
    // Sync Liquid Glass tab lens if present
    const bar = document.querySelector('[data-bar="tools"]');
    if (bar) bar.dispatchEvent(new Event('change'));
  }

  // ---- Tab State Hydration ----
  async function connectToTab(tabId) {
    state.targetTabId = tabId;
    if (tabId == null) {
      showNotice('Open an HTTP/HTTPS webpage tab to scan and theme it live.', 'warn');
      return;
    }
    try {
      const resp = await chrome.tabs.sendMessage(tabId, { type: MSG.GET_TAB_STATE });
      if (!resp || !resp.ok || !resp.tabState) throw new Error('No response from page');
      await hydrateFromTabState(resp.tabState);
      showNotice('');
    } catch {
      showNotice('Cannot access this tab (reload the page or switch to an HTTP/HTTPS tab).', 'warn');
    }
  }

  async function hydrateFromTabState(tabState) {
    state.store = await loadStore();
    state.tabUrl = tabState.url || '';
    state.hostname = tabState.hostname || '';
    state.siteKey = siteMetaKeyForUrl(state.tabUrl);
    state.siteMode = tabState.siteMode === 'light' ? 'light' : 'dark';
    state.paused = Boolean(tabState.paused);
    state.scannedTokens = Array.isArray(tabState.tokens) ? tabState.tokens : [];
    state.diagnostics = tabState.diagnostics || { scannedCount: state.scannedTokens.length, injectedCount: 0, stubbornCount: 0, verifiedChangedCount: 0 };
    state.siteMeta = getSiteMeta(state.store, state.siteKey);

    // Load preferences
    const prefs = state.store.enginePrefs || {};
    state.harmony = prefs.harmony || 'monochromatic';
    state.spread = prefs.spread ?? 30;
    if (prefs.paletteParams) Object.assign(state.paletteParams, prefs.paletteParams);
    state.shuffleMode = prefs.shuffleMode || 'full';
    state.pastelTone = state.siteMode;
    if (prefs.creativeRules) Object.assign(state.creativeRules, prefs.creativeRules);
    if (prefs.creativeContrast != null) state.creativeContrast = prefs.creativeContrast;
    if (typeof prefs.contrastOn === 'boolean') state.contrastOn = prefs.contrastOn;
    if (prefs.playSpeed != null) state.playSpeed = prefs.playSpeed;
    if (prefs.shuffleBounds) state.shuffleBounds = sanitizeShuffleBounds(prefs.shuffleBounds);
    if (prefs.randomizeSelection) state.randomizeSelection = { ...RANDOMIZE_DEFAULTS, ...prefs.randomizeSelection };
    state.readoutFormat = prefs.readoutFormat || 'oklch';
    state.mode = state.siteMode;

    // Load active liveDraft or saved theme for this mode
    const draft = tabState.liveDraft;
    if (draft && draft.engineTokens && Object.keys(draft.engineTokens).length > 0 && draft.mode === state.siteMode) {
      state.themeState = { ...draft.engineTokens };
      state.tokenLinks = cloneLinks(draft.links || {});
      setLockedFrom(draft.locked || []);
      state.coverage = draft.coverage || { perfect: true, missingTokens: [] };
    } else {
      const modePreset = PRESETS.find((p) => p.mode === state.siteMode) || PRESETS[0];
      state.themeState = { ...modePreset.tokens };
      state.tokenLinks = {};
      setLockedFrom([]);
      state.coverage = { perfect: true, missingTokens: [] };
    }

    const projected = projectThemeToSite(themeObject(), state.scannedTokens, state.siteMode, state.siteMeta, {
      existingSiteTokens: (draft && draft.siteTokens) || {},
    });
    state.classifiedTokens = projected.classifiedTokens;
    state.siteTokens = projected.siteTokens;
    state.selectors = projected.selectors;
    state.bindings = projected.bindings || [];

    // For large sites (e.g. YouTube ~600 tokens), collapse non-Surface groups initially for instant render
    if (state.classifiedTokens.length > 80) {
      state.collapsedSiteGroups = new Set(
        ALL_DEFAULT_CATEGORIES.filter((c) => c !== 'Surfaces'),
      );
    } else {
      state.collapsedSiteGroups = new Set();
    }

    state.activeTokenKey = defaultEditableToken();
    const lockedSiteSet = new Set(state.siteMeta.locked || []);
    const firstSiteTok =
      state.classifiedTokens.find((t) => !lockedSiteSet.has(t.key) && t.category === 'Surfaces') ||
      state.classifiedTokens.find((t) => !lockedSiteSet.has(t.key));
    if (firstSiteTok) {
      state.editorTargetType = 'site';
      state.activeSiteTokenKey = firstSiteTok.key;
      const currentVal = state.siteTokens[firstSiteTok.key] || firstSiteTok.computedValue || firstSiteTok.rawValue;
      const parsed = parseAnyColor(currentVal) || firstSiteTok.originalOklch;
      if (parsed) state.editorColor = { ...parsed };
    } else {
      state.editorTargetType = 'canonical';
      state.activeSiteTokenKey = null;
      const ok = parseOklch(state.themeState[state.activeTokenKey]);
      if (ok) state.editorColor = { ...ok, a: 1 };
    }

    state.history = [
      {
        theme: { ...state.themeState },
        links: cloneLinks(),
        locked: [...state.lockedTokens],
        siteManual: { ...(state.siteMeta.manualOverrides || {}) },
      },
    ];
    state.historyIndex = 0;

    syncControlsFromState();
    renderAll();
  }

  function syncControlsFromState() {
    Object.entries(SLIDER_SPEC).forEach(([id, spec]) => {
      const el = $(id);
      if (!el) return;
      el.min = String(spec.min);
      el.max = String(spec.max);
      el.step = String(spec.step);
    });
    document.querySelectorAll('[data-sl-wrap]').forEach((wrap) => {
      const thumb = wrap.querySelector('.lg-slider-thumb');
      if (thumb && !thumb.querySelector('.lg-thumb-face')) {
        const face = document.createElement('span');
        face.className = 'lg-thumb-face';
        thumb.appendChild(face);
      }
    });
    if ($('sh-contrast')) $('sh-contrast').checked = state.contrastOn;
    if ($('sh-speed')) $('sh-speed').value = String(state.playSpeed);
    document.querySelectorAll('#sh-mode [data-shuffle-mode]').forEach((c) => {
      const on = c.dataset.shuffleMode === state.shuffleMode;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-pressed', String(on));
    });
    const boundIds = {
      minHue: 'sh-minh',
      maxHue: 'sh-maxh',
      minChroma: 'sh-minc',
      maxChroma: 'sh-maxc',
      minLight: 'sh-minl',
      maxLight: 'sh-maxl',
    };
    Object.entries(boundIds).forEach(([k, id]) => {
      if ($(id)) $(id).value = String(state.shuffleBounds[k]);
    });
    renderRandomizeSelector();
  }

  // ---- Wire Events ----
  function wireEvents() {
    // Top bar actions
    $('cs-rescan-btn')?.addEventListener('click', async () => {
      if (state.targetTabId == null) return;
      const resp = await chrome.tabs.sendMessage(state.targetTabId, { type: MSG.RESCAN_TOKENS }).catch(() => null);
      if (resp && resp.ok && resp.tabState) await hydrateFromTabState(resp.tabState);
    });

    $('cs-pause-btn')?.addEventListener('click', async () => {
      if (!state.hostname || state.targetTabId == null) return;
      const nextPaused = !state.paused;
      await setHostPaused(state.hostname, nextPaused);
      await chrome.tabs.sendMessage(state.targetTabId, { type: MSG.SET_SITE_PAUSED, paused: nextPaused }).catch(() => {});
      state.paused = nextPaused;
      renderHeaderStatus();
    });

    $('cs-inspect-btn')?.addEventListener('click', async () => {
      if (state.targetTabId == null) return;
      const resp = await chrome.tabs
        .sendMessage(state.targetTabId, { type: MSG.TOGGLE_INSPECTOR, siteMeta: state.siteMeta })
        .catch(() => null);
      if (resp && resp.ok) {
        state.inspectorOn = Boolean(resp.enabled);
        renderHeaderStatus();
      }
    });

    $('cs-open-full-btn')?.addEventListener('click', () => {
      if (state.targetTabId == null) return;
      chrome.tabs.create({ url: chrome.runtime.getURL(`src/ui/editor.html?tabId=${state.targetTabId}`) });
    });

    $('cs-focus-tab-btn')?.addEventListener('click', async () => {
      if (state.targetTabId == null) return;
      try {
        await chrome.tabs.update(state.targetTabId, { active: true });
      } catch (_) {}
    });

    $('cs-show-missing-btn')?.addEventListener('click', () => {
      state.siteCategoryFilter = 'Uncategorized';
      activateToolTab('tokens');
      renderSiteTokens();
    });

    // Disclosures
    const wireDisclosure = (btnId, targetId) => {
      const btn = $(btnId);
      const target = $(targetId);
      if (!btn || !target) return;
      btn.addEventListener('click', () => {
        const open = target.hidden;
        target.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        const caret = btn.querySelector('.ntb-disclosure-caret');
        if (caret) caret.textContent = open ? '\u25be' : '\u25b8';
      });
    };
    wireDisclosure('ed-advanced-btn', 'ed-advanced');
    wireDisclosure('gen-advanced-btn', 'gen-advanced');
    wireDisclosure('sh-advanced-btn', 'sh-advanced');

    // Main tab bars
    document.querySelectorAll('.ntb-tab').forEach((tab) => {
      tab.addEventListener('click', () => activateToolTab(tab.dataset.tab));
    });
    document.querySelectorAll('.ntb-scope-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.ntb-scope-tab').forEach((t) => t.classList.toggle('is-active', t === tab));
        document.querySelectorAll('.ntb-scope-view').forEach((v) => v.classList.toggle('is-active', v.dataset.scopeView === tab.dataset.scope));
      });
    });

    // Scope filters & tooltips
    ['sc-show-bg', 'sc-show-accent', 'sc-show-text'].forEach((id) => $(id)?.addEventListener('change', renderScopes));
    const hideTip = () => {
      if ($('sc-tooltip')) $('sc-tooltip').hidden = true;
    };
    const showTip = (el) => {
      const tip = $('sc-tooltip');
      if (!tip || !el) return;
      const d = el.dataset;
      const sw = tip.querySelector('.sc-tip-swatch');
      sw.style.background = d.tipSwatch || 'var(--fill-3)';
      sw.hidden = !d.tipSwatch;
      tip.querySelector('.sc-tip-title').textContent = d.tipTitle || '';
      let pairs = [];
      try {
        pairs = JSON.parse(d.tipGrid || '[]');
      } catch (_) {}
      tip.querySelector('.sc-tip-grid').innerHTML = pairs.map((p) => `<dt>${esc(p[0])}</dt><dd>${esc(p[1])}</dd>`).join('');
      const v = tip.querySelector('.sc-tip-verdict');
      v.textContent = d.tipVerdict || '';
      v.hidden = !d.tipVerdict;
      const a = tip.querySelector('.sc-tip-advice');
      a.textContent = d.tipAdvice || '';
      a.hidden = !d.tipAdvice;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      tip.style.left = clamp(r.left + r.width / 2 - t.width / 2, 8, Math.max(8, window.innerWidth - t.width - 8)) + 'px';
      let top = r.top - t.height - 10;
      if (top < 8) top = r.bottom + 10;
      tip.style.top = clamp(top, 8, Math.max(8, window.innerHeight - t.height - 8)) + 'px';
    };
    ['sc-vectorscope', 'sc-scatter', 'sc-matrix', 'sc-staircase'].forEach((id) => {
      const host = $(id);
      if (!host) return;
      host.addEventListener('pointerover', (e) => {
        const mark = e.target.closest?.('[data-tip-title]');
        if (mark) showTip(mark);
      });
      host.addEventListener('pointerout', () => hideTip());
      host.addEventListener('focusin', (e) => {
        const mark = e.target.closest?.('[data-tip-title]');
        if (mark) showTip(mark);
      });
      host.addEventListener('focusout', () => hideTip());
    });

    // Editor format switcher & sliders & wheel
    document.querySelectorAll('#ed-format-tabs [data-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.readoutFormat = btn.dataset.fmt;
        schedulePersistPrefs();
        updateReadout();
        renderSiteTokens();
      });
    });

    ['l', 'c', 'h', 'a'].forEach((k) => {
      const el = $('ed-' + k);
      if (!el) return;
      el.addEventListener('input', (e) => {
        setEditor({ [k]: parseFloat(e.target.value) });
        liveTokenEdit(false);
      });
      el.addEventListener('change', () => liveTokenEdit(true));
    });

    $('ed-hex')?.addEventListener('change', (e) => {
      const ok = parseAnyColor(e.target.value.trim());
      if (!ok) {
        renderEditor();
        if ($('ed-edit-status')) $('ed-edit-status').textContent = 'Unrecognised colour. Last valid value kept.';
        return;
      }
      setEditor(ok);
      liveTokenEdit(true);
    });

    $('ed-hex-copy')?.addEventListener('click', () => {
      const txt = $('ed-oklch')?.textContent || $('ed-hex')?.value || '';
      navigator.clipboard?.writeText(txt).catch(() => {});
      const btn = $('ed-hex-copy');
      btn.textContent = 'Copied';
      btn.classList.add('is-copied');
      setTimeout(() => {
        btn.textContent = 'Copy';
        btn.classList.remove('is-copied');
      }, 1400);
    });

    const wheel = $('ed-wheel');
    if (wheel) {
      let dragging = false;
      const pointToColor = (e) => {
        const g = wheelGeometry();
        const x = (e.clientX - g.originX) / g.scale - g.radius;
        const y = (e.clientY - g.originY) / g.scale - g.radius;
        let h = (Math.atan2(y, x) * 180) / Math.PI;
        if (h < 0) h += 360;
        const c = clamp(Math.hypot(x, y) / g.radius, 0, 1) * maxChromaAt(state.editorColor.l, h);
        setEditor({ h, c });
        liveTokenEdit(false);
      };
      const endDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        wheel.classList.remove('is-dragging');
        if (e && wheel.hasPointerCapture?.(e.pointerId)) {
          try {
            wheel.releasePointerCapture(e.pointerId);
          } catch (_) {}
        }
        liveTokenEdit(true);
      };
      wheel.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        dragging = true;
        wheel.classList.add('is-dragging');
        wheel.focus({ preventScroll: true });
        try {
          wheel.setPointerCapture(e.pointerId);
        } catch (_) {}
        pointToColor(e);
        e.preventDefault();
      });
      wheel.addEventListener('pointermove', (e) => {
        if (dragging) pointToColor(e);
      });
      wheel.addEventListener('pointerup', endDrag);
      wheel.addEventListener('pointercancel', endDrag);
      wheel.addEventListener('lostpointercapture', endDrag);
      wheel.addEventListener('keydown', (e) => {
        const { c, h } = state.editorColor;
        const big = e.shiftKey;
        let patch;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') patch = { h: h + (big ? 10 : 1) };
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') patch = { h: h - (big ? 10 : 1) };
        else if (e.key === 'PageUp') patch = { c: c + (big ? 0.05 : 0.01) };
        else if (e.key === 'PageDown') patch = { c: c - (big ? 0.05 : 0.01) };
        else if (e.key === 'Home') patch = { h: 0 };
        else if (e.key === 'End') patch = { h: 359 };
        else return;
        e.preventDefault();
        setEditor(patch);
        liveTokenEdit(true);
      });
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => {
          paintWheelDisc();
          updateWheelThumb();
        }).observe(wheel);
      }
    }

    $('ed-apply')?.addEventListener('click', () => {
      liveTokenEdit(true);
      if ($('ed-edit-status')) {
        $('ed-edit-status').textContent = 'Applied live.';
        setTimeout(() => {
          if ($('ed-edit-status')) $('ed-edit-status').textContent = '';
        }, 1500);
      }
    });

    // Generator & GenUX
    document.querySelectorAll('#gen-harmonies .ntb-chip').forEach((b) =>
      b.addEventListener('click', () => {
        state.harmony = b.dataset.harmony;
        onParamInput();
        onParamCommit();
      }),
    );
    document.querySelectorAll('#gen-mode .ntb-chip').forEach((b) =>
      b.addEventListener('click', () => {
        const req = b.dataset.mode === 'light' ? 'light' : 'dark';
        if (state.siteMode && req !== state.siteMode) {
          showNotice(`Site is in ${state.siteMode} mode. Live/saved themes stay strictly matched to ${state.siteMode}.`, 'warn');
        }
        state.mode = state.siteMode || req;
        onParamInput();
        onParamCommit();
      }),
    );
    document.querySelectorAll('#genux-tone [data-tone]').forEach((b) =>
      b.addEventListener('click', () => {
        const req = b.dataset.tone === 'light' ? 'light' : 'dark';
        if (state.siteMode && req !== state.siteMode) {
          showNotice(`Site is in ${state.siteMode} mode. Live/saved themes stay strictly matched to ${state.siteMode}.`, 'warn');
        }
        state.mode = state.siteMode || req;
        onParamInput();
        onParamCommit();
      }),
    );

    ['h', 'c', 'spread', 'lift', 'gamma', 'gain', 'temp'].forEach((k) => {
      const id = 'gen-' + k;
      const el = $(id);
      if (!el) return;
      el.addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        if (k === 'spread') state.spread = v;
        else state.paletteParams[SLIDER_SPEC[id].param] = v;
        onParamInput();
      });
      el.addEventListener('change', onParamCommit);
    });

    ['h', 'c'].forEach((k) => {
      const quick = $('genux-' + k);
      if (!quick) return;
      quick.addEventListener('input', () => {
        const v = parseFloat(quick.value);
        state.paletteParams[k === 'h' ? 'hue' : 'chroma'] = v;
        onParamInput();
      });
      quick.addEventListener('change', onParamCommit);
    });

    $('genux-set')?.addEventListener('click', () => {
      const raw = $('genux-hex')?.value.trim();
      const ok = parseAnyColor(raw);
      if (!ok) {
        if ($('genux-entry-status')) $('genux-entry-status').textContent = 'Invalid colour. Use #RRGGBB or oklch(L C H).';
        return;
      }
      state.genuxLastSeed = raw;
      state.paletteParams.hue = Math.round(ok.h) % 360;
      state.paletteParams.chroma = clamp(Math.round(ok.c * 1000) / 1000, 0, 0.4);
      if ($('genux-color')) $('genux-color').value = oklchToHex(ok.l, ok.c, ok.h);
      onParamInput();
      onParamCommit();
    });
    $('genux-color')?.addEventListener('change', () => {
      if ($('genux-hex')) $('genux-hex').value = $('genux-color').value;
      $('genux-set')?.click();
    });

    $('genux-swatch-rack')?.addEventListener('click', (e) => {
      const btn = e.target.closest?.('[data-genux-act]');
      if (!btn) return;
      const row = btn.closest('[data-genux-row]');
      const i = Number(row?.dataset.genuxRow);
      const color = row?.dataset.color;
      if (btn.dataset.genuxAct === 'edit' && color) {
        const ok = parseOklch(color);
        if (ok) {
          setEditor(ok);
          activateToolTab('editor');
        }
      } else if (btn.dataset.genuxAct === 'hex' && color) {
        const ok = parseOklch(color);
        if (ok) navigator.clipboard?.writeText(oklchToHex(ok.l, ok.c, ok.h)).catch(() => {});
      } else if (btn.dataset.genuxAct === 'oklch' && color) {
        navigator.clipboard?.writeText(color).catch(() => {});
      } else if (btn.dataset.genuxAct === 'base' && color) {
        const ok = parseOklch(color);
        if (ok) {
          state.paletteParams.hue = Math.round(ok.h) % 360;
          state.paletteParams.chroma = clamp(Math.round(ok.c * 1000) / 1000, 0, 0.4);
          onParamInput();
          onParamCommit();
        }
      } else if (btn.dataset.genuxAct === 'hold' && color) {
        if (Object.prototype.hasOwnProperty.call(state.genuxHeld, i)) delete state.genuxHeld[i];
        else state.genuxHeld[i] = color;
        renderGenerator();
      }
    });

    $('gen-options-btn')?.addEventListener('click', () => {
      const panel = $('gen-options-panel');
      if (!panel) return;
      const open = panel.hidden;
      panel.hidden = !open;
      $('gen-options-btn').setAttribute('aria-expanded', String(open));
      $('gen-options-btn').dataset.open = open ? 'true' : 'false';
    });

    $('gen-randomize-list')?.addEventListener('change', (e) => {
      const key = e.target?.dataset?.randomize;
      if (!key) return;
      state.randomizeSelection[key] = e.target.checked;
      schedulePersistPrefs();
    });
    $('gen-randomize-all')?.addEventListener('click', () => {
      RANDOMIZE_PARAMS.forEach((p) => {
        state.randomizeSelection[p.key] = true;
      });
      renderRandomizeSelector();
      schedulePersistPrefs();
    });
    $('gen-randomize-none')?.addEventListener('click', () => {
      RANDOMIZE_PARAMS.forEach((p) => {
        state.randomizeSelection[p.key] = false;
      });
      renderRandomizeSelector();
      schedulePersistPrefs();
    });

    $('gen-generate')?.addEventListener('click', generateTheme);
    $('gen-random')?.addEventListener('click', randomizeAndApply);
    $('gen-apply')?.addEventListener('click', () => applyMany(paletteToTheme(), true, { protectLocked: true }));
    $('gen-live')?.addEventListener('click', () => {
      state.livePreview = !state.livePreview;
      const btn = $('gen-live');
      btn.setAttribute('aria-pressed', String(state.livePreview));
      btn.textContent = state.livePreview ? 'Live: on' : 'Live: off';
      if (state.livePreview) applyMany(paletteToTheme(), false, { writeStorage: false, protectLocked: true });
      else {
        pushHistory();
        schedulePersistPrefs();
      }
    });
    $('gen-export')?.addEventListener('click', () => {
      if ($('palette-output')) {
        $('palette-output').textContent = JSON.stringify(generateAdvancedPalette(state.paletteParams), null, 2);
      }
      openModal('palette');
    });

    // Shuffler & Creative & Tuner
    $('sh-undo')?.addEventListener('click', () => {
      jumpHistory(state.historyIndex - 1);
      shuffleStatus('Undo applied.');
    });
    $('sh-redo')?.addEventListener('click', () => {
      jumpHistory(state.historyIndex + 1);
      shuffleStatus('Redo applied.');
    });
    $('sh-smart')?.addEventListener('click', shuffleByMode);
    $('sh-within')?.addEventListener('click', shuffleWithin);
    $('sh-play')?.addEventListener('click', toggleAutoplay);
    $('sh-speed')?.addEventListener('change', (e) => {
      state.playSpeed = clamp(parseInt(e.target.value, 10) || 5, 1, 10);
      e.target.value = String(state.playSpeed);
      if (state.isPlaying) {
        clearInterval(state.playTimer);
        state.playTimer = setInterval(autoplayStep, state.playSpeed * 1000);
      }
      schedulePersistPrefs();
    });
    $('sh-contrast')?.addEventListener('change', (e) => {
      state.contrastOn = e.target.checked;
      schedulePersistPrefs();
    });

    document.querySelectorAll('#sh-mode [data-shuffle-mode]').forEach((chip) =>
      chip.addEventListener('click', () => {
        state.shuffleMode = chip.dataset.shuffleMode;
        document.querySelectorAll('#sh-mode [data-shuffle-mode]').forEach((c) => {
          const on = c === chip;
          c.classList.toggle('is-active', on);
          c.setAttribute('aria-pressed', String(on));
        });
        syncCreativePanelUI();
        if ($('sh-mode-help')) $('sh-mode-help').textContent = MODE_HELP[state.shuffleMode] || MODE_HELP.full;
        schedulePersistPrefs();
      }),
    );

    document.querySelectorAll('#sh-pastel-tone [data-pastel-tone]').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.pastelTone = btn.dataset.pastelTone;
        if (state.siteMode && state.pastelTone !== 'mix' && state.pastelTone !== state.siteMode) {
          showNotice(`Site is in ${state.siteMode} mode. Live Pastel stays matched to ${state.siteMode}.`, 'warn');
        }
        syncCreativePanelUI();
        schedulePersistPrefs();
      }),
    );

    document.querySelectorAll('#sh-creative-rules [data-creative-rule]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const key = btn.dataset.creativeRule;
        state.creativeRules[key] = !state.creativeRules[key];
        syncCreativePanelUI();
        schedulePersistPrefs();
      }),
    );
    document.querySelectorAll('#sh-creative-contrast [data-creative-contrast]').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.creativeContrast = Number(btn.dataset.creativeContrast);
        syncCreativePanelUI();
        schedulePersistPrefs();
      }),
    );
    $('sh-creative-mutate')?.addEventListener('click', () => {
      const res = buildMutatedCreativeTheme(themeObject(), state.lockedTokens, state.creativeRules);
      if (!res.next) {
        shuffleStatus('All tokens locked — unlock a layer to mutate.');
        return;
      }
      applyMany(res.next, true, { protectLocked: true, preserveBorders: true });
      shuffleStatus(`Mutated ${res.count} unlocked tokens.`);
    });
    $('sh-creative-anywhere')?.addEventListener('click', () => {
      const next = buildCreativeAnyColorAnywhere(themeObject(), state.lockedTokens, state.creativeRules);
      if (!next) {
        shuffleStatus('All tokens locked.');
        return;
      }
      applyMany(next, true, { protectLocked: true, preserveBorders: true });
      shuffleStatus('Any color anywhere applied.');
    });

    // Global Tuner + 8 FX
    let tunerCommitTimer = null;
    let tunerPointerTarget = null;
    const finishTuner = () => {
      clearTimeout(tunerCommitTimer);
      tunerCommitTimer = null;
      commitTuner();
      if (!suppressTunerStatus) shuffleStatus('Tuner applied.');
    };
    TUNER_IDS.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('pointerdown', () => {
        tunerPointerTarget = el;
      });
      el.addEventListener('pointercancel', () => {
        if (tunerPointerTarget === el) tunerPointerTarget = null;
      });
      el.addEventListener('pointerup', () =>
        setTimeout(() => {
          if (tunerPointerTarget === el) tunerPointerTarget = null;
        }, 0),
      );
      el.addEventListener('input', (e) => {
        if (resettingTuner) return;
        clearTimeout(tunerCommitTimer);
        if (!state.tunerBase) state.tunerBase = themeObject();
        previewTuner();
        setSliderOutput(id, Number(e.target.value));
      });
      el.addEventListener('change', () => {
        if (resettingTuner) return;
        clearTimeout(tunerCommitTimer);
        const isPtr = tunerPointerTarget === el;
        tunerPointerTarget = null;
        if (isPtr) finishTuner();
        else tunerCommitTimer = setTimeout(finishTuner, 300);
      });
    });

    document.querySelectorAll('#sh-scopes .ntb-chip').forEach((b) => {
      const sc = b.dataset.scope;
      b.addEventListener('click', () => {
        if (state.tunerScopes.has(sc)) state.tunerScopes.delete(sc);
        else state.tunerScopes.add(sc);
        state.tunerBase = themeObject();
        const on = state.tunerScopes.has(sc);
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });

    $('sh-tune')?.addEventListener('click', finishTuner);
    $('sh-tune-reset')?.addEventListener('click', () => {
      const base = state.tunerBase || themeObject();
      state.tunerBase = null;
      resetTunerSliders();
      suppressTunerStatus = true;
      applyMany(base, true, { protectLocked: true });
      shuffleStatus('Tuner reset.');
      setTimeout(() => {
        suppressTunerStatus = false;
      }, 600);
    });

    [
      ['minh', 'minHue'],
      ['maxh', 'maxHue'],
      ['minc', 'minChroma'],
      ['maxc', 'maxChroma'],
      ['minl', 'minLight'],
      ['maxl', 'maxLight'],
    ].forEach(([id, key]) => {
      $('sh-' + id)?.addEventListener('change', (e) => {
        state.shuffleBounds = sanitizeShuffleBounds({ ...state.shuffleBounds, [key]: e.target.value });
        schedulePersistPrefs();
      });
    });

    $('sh-free')?.addEventListener('click', () => {
      smartShuffle();
      shuffleStatus('Free shuffle applied.');
    });
    $('sh-pastel')?.addEventListener('click', () => {
      document.querySelector('#sh-mode [data-shuffle-mode="pastel"]')?.click();
      shuffleByMode();
    });

    // Canonical 17-role rack delegated handlers
    $('ntb-token-list')?.addEventListener('click', (e) => {
      const selBtn = e.target.closest?.('[data-select]');
      if (selBtn) {
        selectCanonicalToken(selBtn.dataset.select);
        return;
      }
      const lockBtn = e.target.closest?.('[data-lock]');
      if (lockBtn) {
        const k = lockBtn.dataset.lock;
        if (state.lockedTokens.has(k)) state.lockedTokens.delete(k);
        else state.lockedTokens.add(k);
        pushHistory();
        renderTokens();
        renderLinkEditor();
        return;
      }
      const gHead = e.target.closest?.('[data-lock-group-head]');
      if (gHead) {
        const group = gHead.dataset.lockGroupHead;
        const keys = TOKENS.filter((t) => t.group === group).map((t) => t.key);
        const all = keys.every((k) => state.lockedTokens.has(k));
        keys.forEach((k) => (all ? state.lockedTokens.delete(k) : state.lockedTokens.add(k)));
        pushHistory();
        renderTokens();
        renderLinkEditor();
      }
    });
    $('ntb-token-list')?.addEventListener('change', (e) => {
      const sel = e.target.closest?.('[data-link]');
      if (sel) setTokenLink(sel.dataset.link, sel.value);
    });
    $('ntb-group-locks')?.addEventListener('click', (e) => {
      const btn = e.target.closest?.('[data-lock-group]');
      if (!btn) return;
      const group = btn.dataset.lockGroup;
      const keys = TOKENS.filter((t) => t.group === group).map((t) => t.key);
      const all = keys.every((k) => state.lockedTokens.has(k));
      keys.forEach((k) => (all ? state.lockedTokens.delete(k) : state.lockedTokens.add(k)));
      pushHistory();
      renderTokens();
      renderLinkEditor();
    });

    $('tk-lockall')?.addEventListener('click', () => {
      TOKENS.forEach((t) => state.lockedTokens.add(t.key));
      pushHistory();
      renderTokens();
      renderLinkEditor();
    });
    $('tk-unlockall')?.addEventListener('click', () => {
      state.lockedTokens.clear();
      pushHistory();
      renderTokens();
      renderLinkEditor();
    });
    $('tk-sort')?.addEventListener('click', () => {
      state.sortMode = state.sortMode === 'default' ? 'focus' : 'default';
      $('tk-sort').textContent = 'Sort: ' + state.sortMode;
      renderTokens();
    });
    $('tk-links-btn')?.addEventListener('click', () => {
      const btn = $('tk-links-btn');
      const on = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(on));
      btn.textContent = on ? 'Links: on' : 'Links: off';
      $('ntb-token-list')?.classList.toggle('hide-links', !on);
      if ($('ntb-link-hint')) $('ntb-link-hint').hidden = !on;
    });

    // Site N-token rack delegated handlers
    document.querySelectorAll('#cs-rack-view-toggle [data-rack-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tokenRackView = btn.dataset.rackView;
        document.querySelectorAll('#cs-rack-view-toggle [data-rack-view]').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', String(on));
        });
        if ($('cs-site-rack-pane')) $('cs-site-rack-pane').hidden = state.tokenRackView !== 'site';
        if ($('cs-engine-rack-pane')) $('cs-engine-rack-pane').hidden = state.tokenRackView !== 'engine';
      });
    });

    $('cs-site-search')?.addEventListener('input', (e) => {
      state.siteSearch = e.target.value;
      renderSiteTokens();
    });
    $('cs-site-cats')?.addEventListener('click', (e) => {
      const chip = e.target.closest?.('[data-site-cat]');
      if (!chip) return;
      state.siteCategoryFilter = chip.dataset.siteCat;
      renderSiteTokens();
    });
    $('cs-site-token-list')?.addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest?.('[data-st-toggle-group]');
      if (toggleBtn) {
        const cat = toggleBtn.dataset.stToggleGroup;
        if (state.collapsedSiteGroups.has(cat)) state.collapsedSiteGroups.delete(cat);
        else state.collapsedSiteGroups.add(cat);
        renderSiteTokens();
        return;
      }
      const groupLockBtn = e.target.closest?.('[data-st-group-lock]');
      if (groupLockBtn) {
        const cat = groupLockBtn.dataset.stGroupLock;
        const keys = state.classifiedTokens.filter((t) => t.category === cat).map((t) => t.key);
        const set = new Set(state.siteMeta.locked || []);
        const allLocked = keys.length > 0 && keys.every((k) => set.has(k));
        keys.forEach((k) => (allLocked ? set.delete(k) : set.add(k)));
        state.siteMeta.locked = [...set];
        await saveCurrentSiteMeta();
        renderSiteTokens();
        return;
      }
      const actEl = e.target.closest?.('[data-st-act]');
      if (!actEl) return;
      const act = actEl.dataset.stAct;
      const key = actEl.dataset.key;
      if (act === 'edit') {
        selectSiteToken(key);
      } else if (act === 'cycle-fmt') {
        const order = ['oklch', 'hex', 'rgb', 'hsl'];
        state.readoutFormat = order[(order.indexOf(state.readoutFormat) + 1) % order.length];
        schedulePersistPrefs();
        updateReadout();
        renderSiteTokens();
      } else if (act === 'lock') {
        const set = new Set(state.siteMeta.locked || []);
        if (set.has(key)) set.delete(key);
        else set.add(key);
        state.siteMeta.locked = [...set];
        await saveCurrentSiteMeta();
        renderSiteTokens();
      } else if (act === 'map' && state.targetTabId != null) {
        const resp = await chrome.tabs
          .sendMessage(state.targetTabId, { type: MSG.HIGHLIGHT_TOKEN_USAGE, tokenKey: key })
          .catch(() => null);
        if (resp && resp.ok) {
          showNotice(`Highlighted ${resp.count} element${resp.count === 1 ? '' : 's'} using ${key}.`);
        }
      }
    });
    $('cs-site-token-list')?.addEventListener('change', async (e) => {
      const nickInput = e.target.closest?.('[data-st-nick]');
      if (nickInput) {
        const key = nickInput.dataset.stNick;
        const val = nickInput.value.trim();
        if (val) state.siteMeta.nicknames[key] = val;
        else delete state.siteMeta.nicknames[key];
        await saveCurrentSiteMeta();
        return;
      }
      const catSel = e.target.closest?.('[data-st-cat]');
      if (catSel) {
        const key = catSel.dataset.stCat;
        if (catSel.value === '__NEW_CATEGORY__') {
          state.pendingNewCatTokenKey = key;
          if ($('new-cat-name')) $('new-cat-name').value = '';
          openModal('new-category');
          return;
        }
        state.siteMeta.categories[key] = catSel.value;
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true);
        renderSiteTokens();
        return;
      }
      const pinSel = e.target.closest?.('[data-st-pin]');
      if (pinSel) {
        const key = pinSel.dataset.stPin;
        if (pinSel.value) state.siteMeta.pins[key] = pinSel.value;
        else delete state.siteMeta.pins[key];
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true);
        renderSiteTokens();
        return;
      }
      const linkSel = e.target.closest?.('[data-st-link]');
      if (linkSel) {
        const key = linkSel.dataset.stLink;
        const val = linkSel.value;
        if (val === 'auto') delete state.siteMeta.links[key];
        else if (val === 'none' || val === 'transparent') state.siteMeta.links[key] = { mode: val, source: null };
        else if (val.startsWith('link:')) state.siteMeta.links[key] = { mode: 'link', source: val.slice(5) };
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true);
        renderSiteTokens();
      }
    });

    $('new-cat-confirm')?.addEventListener('click', async () => {
      const name = ($('new-cat-name')?.value || '').trim();
      const key = state.pendingNewCatTokenKey;
      state.pendingNewCatTokenKey = null;
      if (name && key) {
        if (!state.siteMeta.customCategories.includes(name)) state.siteMeta.customCategories.push(name);
        state.siteMeta.categories[key] = name;
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true);
      }
      closeModals();
      renderSiteTokens();
    });

    // Link map dialog
    $('preview-links-btn')?.addEventListener('click', () => {
      renderLinkEditor();
      openModal('links');
    });
    $('link-editor-list')?.addEventListener('change', (e) => {
      const sel = e.target.closest?.('[data-link-edit]');
      if (!sel) return;
      setTokenLink(sel.dataset.linkEdit, sel.value);
      state.activeTokenKey = sel.dataset.linkEdit;
      renderLinkEditor();
    });
    $('link-clear')?.addEventListener('click', () => {
      clearAllLinks();
      renderLinkEditor();
    });

    // Save Modal (4 scopes + strict light/dark)
    const openSaveModal = () => {
      const parts = parseUrlParts(state.tabUrl);
      if ($('save-name')) $('save-name').value = `${state.hostname || 'Site'} ${state.siteMode}`;
      if ($('save-mode-badge')) $('save-mode-badge').textContent = state.siteMode.toUpperCase();
      if ($('save-path-input')) $('save-path-input').value = parts.valid ? parts.pathname : '/';
      if ($('save-scope')) $('save-scope').value = parts.valid ? 'domain' : 'global';
      if ($('save-path-wrap')) $('save-path-wrap').hidden = $('save-scope')?.value !== 'path';
      openModal('save');
    };
    $('tk-save')?.addEventListener('click', openSaveModal);
    $('tk-save-header')?.addEventListener('click', openSaveModal);
    $('save-scope')?.addEventListener('change', (e) => {
      if ($('save-path-wrap')) $('save-path-wrap').hidden = e.target.value !== 'path';
    });
    $('save-confirm')?.addEventListener('click', async () => {
      const scopeType = $('save-scope')?.value || 'domain';
      const customPath = $('save-path-input')?.value || '/';
      const name = ($('save-name')?.value || 'Custom theme').trim();
      const scopeKey = buildScopeKey(scopeType, state.tabUrl || 'https://example.com', customPath);
      if (!scopeKey) {
        showNotice('Invalid scope for current URL. Choose Global or open a webpage.', 'warn');
        closeModals();
        return;
      }
      const { store, entry } = await saveThemeToScope(scopeType, scopeKey, state.siteMode, {
        name,
        engineTokens: themeObject(),
        siteTokens: state.siteTokens,
        selectors: state.selectors,
        bindings: state.bindings,
        links: cloneLinks(),
        locked: [...state.lockedTokens],
      });
      state.store = store;
      if (state.targetTabId != null) {
        chrome.tabs
          .sendMessage(state.targetTabId, {
            type: MSG.APPLY_LIVE_THEME,
            engineTokens: entry.engineTokens,
            siteTokens: entry.siteTokens,
            selectors: entry.selectors,
            bindings: entry.bindings || [],
            links: entry.links,
            locked: entry.locked,
            mode: entry.mode,
            appliedThemeId: entry.id,
            appliedThemeName: entry.name,
            scopeType: entry.scopeType,
            scopeKey: entry.scopeKey,
            isLiveDraft: false,
            siteMeta: state.siteMeta,
          })
          .catch(() => {});
      }
      renderLibrary();
      closeModals();
      showNotice(`Saved "${entry.name}" (${describeScope(scopeType, scopeKey)}, ${entry.mode}).`);
    });

    // Extrapolate Modal
    $('extrap-confirm')?.addEventListener('click', async () => {
      const src = state.extrapolateSourceTheme || {
        name: `${state.hostname || 'Shared'} ${state.siteMode}`,
        mode: state.siteMode,
        engineTokens: themeObject(),
        links: cloneLinks(),
        locked: [...state.lockedTokens],
      };
      const scopeType = $('extrap-scope')?.value || 'domain';
      const targetHost = ($('extrap-target')?.value || '').trim();
      const customPath = $('extrap-path')?.value || '/';
      try {
        const { store, entry } = await extrapolateThemeToScope(src, scopeType, targetHost, customPath);
        state.store = store;
        renderLibrary();
        closeModals();
        showNotice(`Copied "${entry.name}" independently to ${describeScope(scopeType, entry.scopeKey)}.`);
      } catch (err) {
        showNotice(err.message, 'warn');
      }
    });

    // Library clicks (Saved Scopes / Vault / Presets / Reuse / Delete)
    $('tk-search')?.addEventListener('input', renderLibrary);
    $('ntb-library-list')?.addEventListener('click', async (e) => {
      const extrapBtn = e.target.closest?.('[data-extrap-id]');
      if (extrapBtn) {
        const { scopeType, scopeKey, mode } = extrapBtn.dataset;
        const entry =
          scopeType === 'global'
            ? state.store?.themes?.global?.[mode]
            : state.store?.themes?.byScope?.[scopeType]?.[scopeKey]?.[mode];
        if (entry) {
          state.extrapolateSourceTheme = entry;
          if ($('extrap-target')) $('extrap-target').value = '';
          openModal('extrapolate');
        }
        return;
      }

      const delBtn = e.target.closest?.('[data-del]');
      if (delBtn) {
        const { scopeType, scopeKey, mode, del } = delBtn.dataset;
        if (scopeType) {
          state.store = await deleteThemeFromScope(scopeType, scopeKey, mode);
        } else {
          state.store.vault = (state.store.vault || []).filter((v) => v.id !== del);
          await saveStore(state.store);
        }
        renderLibrary();
        return;
      }

      const loadBtn = e.target.closest?.('[data-load], [data-scope-type]');
      if (!loadBtn) return;
      let themeObj = null;
      if (loadBtn.dataset.scopeType) {
        const { scopeType, scopeKey, mode } = loadBtn.dataset;
        themeObj =
          scopeType === 'global'
            ? state.store?.themes?.global?.[mode]
            : state.store?.themes?.byScope?.[scopeType]?.[scopeKey]?.[mode];
      } else {
        const id = loadBtn.dataset.load;
        themeObj = [...PRESETS, ...(state.store?.vault || [])].find((x) => x.id === id);
      }
      if (!themeObj) return;

      // Strict Light/Dark separation guard
      if (themeObj.mode && themeObj.mode !== state.siteMode) {
        showNotice(
          `Cannot apply a ${themeObj.mode} theme onto a ${state.siteMode} site. Switch the site's theme mode first.`,
          'warn',
        );
        return;
      }

      state.tokenLinks = themeObj.links ? cloneLinks(themeObj.links) : {};
      setLockedFrom(themeObj.locked || []);
      const nextEngine = themeObj.engineTokens || themeObj.tokens || {};
      state.coverage = evaluateThemeCoverage(themeObj, state.classifiedTokens);
      applyMany({ ...themeObject(), ...nextEngine }, true, { protectLocked: true });
      if (!state.coverage.perfect) {
        showNotice('Theme applied, but not perfectly — check Uncategorized tokens for manual colors.', 'warn');
      } else {
        showNotice(`Applied "${themeObj.name}".`);
      }
    });

    // Export / Import / Backup / Restore
    const renderExportModal = async () => {
      if (!$('export-output')) return;
      if (state.exportFormat === 'full-json') {
        $('export-output').textContent = await exportStoreJson();
      } else if (state.exportFormat === 'css') {
        const entries = Object.entries(state.siteTokens);
        $('export-output').textContent =
          ':root {\n' + entries.map(([k, v]) => `  ${k}: ${v} !important;`).join('\n') + '\n}';
      } else {
        $('export-output').textContent = JSON.stringify(
          { name: state.hostname || 'Theme', mode: state.siteMode, engineTokens: themeObject(), siteTokens: state.siteTokens },
          null,
          2,
        );
      }
    };
    $('tk-export')?.addEventListener('click', () => {
      renderExportModal();
      openModal('export');
    });
    document.querySelectorAll('#export-formats .ntb-chip').forEach((b) =>
      b.addEventListener('click', () => {
        state.exportFormat = b.dataset.format;
        document.querySelectorAll('#export-formats .ntb-chip').forEach((x) => {
          x.classList.toggle('is-active', x === b);
          x.setAttribute('aria-pressed', String(x === b));
        });
        renderExportModal();
      }),
    );
    $('export-copy')?.addEventListener('click', () => {
      navigator.clipboard?.writeText($('export-output')?.textContent || '').catch(() => {});
    });
    $('tk-backup')?.addEventListener('click', async () => {
      const json = await exportStoreJson();
      const blob = new Blob([json], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `chroma-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('tk-restore')?.addEventListener('click', () => openModal('restore'));
    $('restore-confirm')?.addEventListener('click', async () => {
      const status = $('restore-status');
      try {
        const res = await importStoreJson($('restore-text')?.value || '');
        state.store = res.store;
        renderLibrary();
        closeModals();
        showNotice(`Imported backup (${res.importedCount} items merged).`);
      } catch (err) {
        if (status) status.textContent = err.message;
      }
    });
    $('restore-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const txt = await file.text();
      if ($('restore-text')) $('restore-text').value = txt;
    });

    $('tk-import')?.addEventListener('click', () => openModal('import'));
    $('import-confirm')?.addEventListener('click', () => {
      const raw = $('import-text')?.value || '';
      const fmt = $('import-format')?.value || 'json';
      const status = $('import-status');
      let tokens = null;
      if (fmt === 'css') {
        tokens = {};
        const re = /(--[\w-]+)\s*:\s*([^;}]+)/g;
        let m;
        while ((m = re.exec(raw)) !== null) if (TOKEN_MAP[m[1]]) tokens[m[1]] = m[2].trim();
      } else {
        try {
          const parsed = JSON.parse(raw);
          const src = parsed.engineTokens || parsed.tokens || parsed;
          tokens = {};
          TOKENS.forEach((t) => {
            if (typeof src[t.key] === 'string') tokens[t.key] = src[t.key];
          });
          if (parsed.links) state.tokenLinks = cloneLinks(parsed.links);
          if (Array.isArray(parsed.locked)) setLockedFrom(parsed.locked);
        } catch (_) {}
      }
      if (!tokens || !Object.keys(tokens).length) {
        if (status) status.textContent = 'No recognised theme tokens found.';
        return;
      }
      applyMany({ ...themeObject(), ...tokens }, true, { protectLocked: true });
      closeModals();
    });

    // Modal close
    document.querySelectorAll('.ntb-modal-cancel').forEach((b) => b.addEventListener('click', closeModals));
    document.querySelectorAll('.ntb-modal').forEach((m) =>
      m.addEventListener('click', (e) => {
        if (e.target === m) closeModals();
      }),
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideTip();
        closeModals();
      }
    });

    // Listen to content script updates (SPA navigation, mode toggle, Inspector pick)
    chrome.runtime.onMessage.addListener((message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === MSG.INSPECTOR_TOKEN_PICKED && message.tokenKey) {
        selectSiteToken(message.tokenKey);
        showNotice(`Inspector selected ${message.tokenKey} (${message.usageCount} elements highlighted).`);
      } else if (message.type === MSG.INSPECTOR_CLOSED) {
        state.inspectorOn = false;
        renderHeaderStatus();
      } else if (message.type === MSG.TAB_TOKENS_UPDATED && message.tabState && message.tabState.url) {
        // Merge updated tokens smoothly
        state.scannedTokens = message.tabState.tokens || state.scannedTokens;
        state.siteMode = message.tabState.siteMode || state.siteMode;
        if (message.tabState.diagnostics) state.diagnostics = message.tabState.diagnostics;
        const projected = projectThemeToSite(themeObject(), state.scannedTokens, state.siteMode, state.siteMeta, {
          existingSiteTokens: state.siteTokens,
        });
        state.classifiedTokens = projected.classifiedTokens;
        state.siteTokens = projected.siteTokens;
        state.selectors = projected.selectors;
        renderHeaderStatus();
        renderSiteTokens();
      } else if (message.type === MSG.TAB_MODE_CHANGED && message.tabState) {
        hydrateFromTabState(message.tabState);
      }
    });

    // In Side Panel, automatically follow active tab switches
    if (state.surface === 'sidepanel' && chrome.tabs?.onActivated) {
      chrome.tabs.onActivated.addListener(({ tabId }) => {
        connectToTab(tabId);
      });
      chrome.tabs.onUpdated.addListener((tabId, info) => {
        if (tabId === state.targetTabId && info.status === 'complete') {
          connectToTab(tabId);
        }
      });
    }
  }

  wireEvents();
  connectToTab(state.targetTabId);
}

================================================================================
# FILE: src/ui/sidepanel.css
================================================================================

/**
 * @file sidepanel.css
 * Responsibility: Full-height single-column layout for the Chrome Side Panel
 * with clean non-overlapping header and 4-column tab bar down to 280px width.
 */

body.cs-sidepanel {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  background: var(--canvas);
}

.cs-sidepanel .cs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: 6px;
  padding: 8px 10px;
  min-width: 0;
}

.cs-sidepanel .cs-header-left {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 5px;
  min-width: 0;
  flex: 1 1 auto;
}

.cs-sidepanel .cs-site-host {
  min-width: 0;
  max-width: none;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.cs-sidepanel .cs-header-actions {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 4px;
  flex: 0 0 auto;
}

.cs-sidepanel .cs-header-actions .ntb-ctl,
.cs-sidepanel .cs-header-actions .ntb-btn {
  padding: 4px 6px;
  font-size: 10px;
  white-space: nowrap;
}

.cs-sidepanel .cs-pill {
  font-size: 9px;
  padding: 2px 5px;
  flex: 0 0 auto;
}

.cs-sp-tokens-split {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

================================================================================
# FILE: src/ui/sidepanel.html
================================================================================

<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Chroma Studio</title>
  <link rel="stylesheet" href="../../vendor/glass/styles.css">
  <link rel="stylesheet" href="./shared-studio.css">
  <link rel="stylesheet" href="./sidepanel.css">
</head>
<body class="cs-sidepanel">

  <header class="cs-header">
    <div class="cs-header-left">
      <span class="cs-brand-dot" aria-hidden="true"></span>
      <span id="cs-site-host" class="cs-site-host">Loading...</span>
      <span id="cs-mode-badge" class="cs-pill" data-mode="dark">Dark</span>
      <span id="cs-token-count" class="cs-pill">0</span>
    </div>
    <div class="cs-header-actions">
      <button type="button" id="cs-pause-btn" class="ntb-ctl is-active" aria-pressed="true" title="Toggle Live Overrides">Live</button>
      <button type="button" id="cs-inspect-btn" class="ntb-ctl" aria-pressed="false" title="Inspect Element">Inspect</button>
      <button type="button" id="cs-rescan-btn" class="ntb-ctl" title="Rescan CSS tokens">Rescan</button>
      <button type="button" id="tk-save-header" class="ntb-btn is-primary" title="Save Theme to Scope">Save</button>
      <button type="button" id="cs-open-full-btn" class="ntb-ctl" title="Open 3-Column Full Editor Tab">Full</button>
    </div>
  </header>

  <div id="cs-notice" class="cs-notice" hidden role="status"></div>
  <div id="cs-coverage-banner" class="cs-coverage-banner" hidden>
    <span><strong id="cs-coverage-count">0</strong> uncategorized site tokens not covered by preset.</span>
    <button type="button" id="cs-show-missing-btn" class="ntb-ctl">Inspect</button>
  </div>

  <nav class="cs-tab-grid-4" role="tablist" aria-label="Studio tools">
    <button type="button" class="ntb-tab is-active" role="tab" aria-selected="true" data-selected="" data-value="editor" data-tab="editor">Editor</button>
    <button type="button" class="ntb-tab" role="tab" aria-selected="false" data-value="generator" data-tab="generator">Generate</button>
    <button type="button" class="ntb-tab" role="tab" aria-selected="false" data-value="shuffler" data-tab="shuffler">Shuffle</button>
    <button type="button" class="ntb-tab" role="tab" aria-selected="false" data-value="scopes" data-tab="scopes">Scopes</button>
  </nav>
  <nav class="cs-tab-grid-2" role="tablist" aria-label="Tokens and Library">
    <button type="button" class="ntb-tab" role="tab" aria-selected="false" data-value="tokens" data-tab="tokens">Site Tokens</button>
    <button type="button" class="ntb-tab" role="tab" aria-selected="false" data-value="library" data-tab="library">Library</button>
  </nav>

  <!-- ── Editor Panel ── -->
  <section class="ntb-panel is-active" data-panel="editor" aria-label="Color Editor">
    <div class="ntb-edit-target">
      <span class="ntb-edit-target-label">Editing</span>
      <span id="ed-target-name" class="ntb-edit-target-name">Primary Fill</span>
      <code id="ed-target-key" class="ntb-edit-target-key">--primary-fill</code>
    </div>

    <div id="ed-wheel" class="ntb-wheel" tabindex="0" role="slider" aria-label="Hue and Chroma wheel" aria-valuemin="0" aria-valuemax="359" aria-valuenow="0">
      <canvas id="ed-wheel-canvas" class="ntb-wheel-canvas"></canvas>
      <div id="ed-wheel-dot" class="ntb-wheel-dot"></div>
    </div>
    <p class="ntb-wheel-hint">Drag wheel for Hue &amp; Chroma · Arrow keys nudge · Shift ×10</p>

    <div class="ntb-readout">
      <div id="ed-swatch" class="ntb-readout-swatch"></div>
      <div class="ntb-readout-text">
        <div class="ntb-hex-field">
          <input id="ed-hex" type="text" aria-label="Color value" spellcheck="false">
          <button type="button" id="ed-hex-copy" class="ntb-copy-btn">Copy</button>
        </div>
        <div id="ed-oklch" class="ntb-mono"></div>
        <div id="ed-format-tabs" class="ntb-chip-row" style="margin:6px 0 0">
          <button type="button" class="ntb-chip is-active" data-fmt="oklch" aria-pressed="true">OKLCH</button>
          <button type="button" class="ntb-chip" data-fmt="hex" aria-pressed="false">HEX</button>
          <button type="button" class="ntb-chip" data-fmt="rgb" aria-pressed="false">RGB</button>
          <button type="button" class="ntb-chip" data-fmt="hsl" aria-pressed="false">HSL</button>
        </div>
        <div class="ntb-badges">
          <span id="ed-gamut" class="ntb-badge">IN GAMUT</span>
          <span id="ed-contrast" class="ntb-badge">AA</span>
        </div>
      </div>
    </div>

    <div class="ntb-slider-row">
      <label for="ed-l">Lightness <output for="ed-l" id="ed-l-val" class="ntb-mono">0.60</output></label>
      <div class="lg-slider" data-sl-wrap>
        <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
        <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
        <input id="ed-l" type="range" min="0" max="1" step="0.001" value="0.6">
      </div>
    </div>

    <div class="ntb-slider-row">
      <label for="ed-c">Chroma <output for="ed-c" id="ed-c-val" class="ntb-mono">0.180</output></label>
      <div class="lg-slider" data-sl-wrap>
        <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
        <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
        <input id="ed-c" type="range" min="0" max="0.37" step="0.001" value="0.18">
      </div>
    </div>

    <div class="ntb-slider-row">
      <label for="ed-h">Hue <output for="ed-h" id="ed-h-val" class="ntb-mono">350°</output></label>
      <div class="lg-slider" data-sl-wrap>
        <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
        <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
        <input id="ed-h" type="range" min="0" max="360" step="1" value="350">
      </div>
    </div>

    <button type="button" id="ed-advanced-btn" class="ntb-disclosure" aria-expanded="false">
      <span>Alpha &amp; Shades</span>
      <span class="ntb-disclosure-caret">▸</span>
    </button>
    <div id="ed-advanced" hidden>
      <div class="ntb-slider-row">
        <label for="ed-a">Alpha <output for="ed-a" id="ed-a-val" class="ntb-mono">100%</output></label>
        <div class="lg-slider" data-sl-wrap>
          <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
          <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="ed-a" type="range" min="0" max="1" step="0.01" value="1">
        </div>
      </div>
      <div id="ed-shades" class="ntb-shades" aria-label="Lightness scale"></div>
    </div>

    <div class="ntb-row">
      <button type="button" id="ed-apply" class="ntb-btn is-primary" style="flex:1">Commit Color</button>
    </div>
    <p id="ed-edit-status" class="ntb-edit-status" role="status"></p>
  </section>

  <!-- ── Generator Panel ── -->
  <section class="ntb-panel" data-panel="generator" aria-label="Palette Generator">
    <h2 class="ntb-panel-title">Harmony &amp; Palette Generator</h2>

    <div id="gen-harmonies" class="ntb-chip-row">
      <button type="button" class="ntb-chip is-active" data-harmony="monochromatic" aria-pressed="true">Mono</button>
      <button type="button" class="ntb-chip" data-harmony="analogous" aria-pressed="false">Analogous</button>
      <button type="button" class="ntb-chip" data-harmony="complementary" aria-pressed="false">Complement</button>
      <button type="button" class="ntb-chip" data-harmony="split-complementary" aria-pressed="false">Split-Comp</button>
      <button type="button" class="ntb-chip" data-harmony="triadic" aria-pressed="false">Triadic</button>
      <button type="button" class="ntb-chip" data-harmony="tetradic" aria-pressed="false">Tetradic</button>
    </div>

    <div id="gen-mode" class="ntb-chip-row">
      <button type="button" class="ntb-chip is-active" data-mode="dark" aria-pressed="true">Dark</button>
      <button type="button" class="ntb-chip" data-mode="light" aria-pressed="false">Light</button>
    </div>

    <div class="ntb-row">
      <input id="genux-color" type="color" value="#63231f" aria-label="Seed color picker" style="width:36px;height:30px;padding:0;border:0;background:none">
      <input id="genux-hex" class="ntb-input" type="text" placeholder="#hex or oklch(...)" style="flex:1">
      <button type="button" id="genux-set" class="ntb-ctl">Set</button>
    </div>
    <p id="genux-entry-status" class="ntb-mono"></p>

    <div class="ntb-slider-row">
      <label for="gen-h">Seed Hue <output for="gen-h" id="gen-h-val" class="ntb-mono">340°</output></label>
      <div class="lg-slider" data-sl-wrap>
        <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
        <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
        <input id="gen-h" type="range" min="0" max="360" step="1" value="340">
      </div>
    </div>

    <div class="ntb-slider-row">
      <label for="gen-c">Seed Chroma <output for="gen-c" id="gen-c-val" class="ntb-mono">0.150</output></label>
      <div class="lg-slider" data-sl-wrap>
        <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
        <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
        <input id="gen-c" type="range" min="0" max="0.35" step="0.002" value="0.15">
      </div>
    </div>

    <div id="gen-palette" class="ntb-palette-strip"></div>
    <div id="genux-contrast-summary" class="ntb-mono" style="margin-bottom:6px"></div>
    <div id="genux-swatch-rack" class="ntb-genux-rack"></div>

    <button type="button" id="gen-advanced-btn" class="ntb-disclosure" aria-expanded="false">
      <span>Lift / Gain / Gamma / Temp</span>
      <span class="ntb-disclosure-caret">▸</span>
    </button>
    <div id="gen-advanced" hidden>
      <div class="ntb-slider-row">
        <label for="gen-spread">Spread <output for="gen-spread" id="gen-spread-val" class="ntb-mono">30°</output></label>
        <div class="lg-slider" data-sl-wrap>
          <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
          <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="gen-spread" type="range" min="10" max="90" step="1" value="30">
        </div>
      </div>
      <div class="ntb-slider-row">
        <label for="gen-lift">Lift <output for="gen-lift" id="gen-lift-val" class="ntb-mono">0.05</output></label>
        <div class="lg-slider" data-sl-wrap>
          <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
          <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="gen-lift" type="range" min="0" max="0.2" step="0.005" value="0.05">
        </div>
      </div>
      <div class="ntb-slider-row">
        <label for="gen-gain">Gain <output for="gen-gain" id="gen-gain-val" class="ntb-mono">0.95</output></label>
        <div class="lg-slider" data-sl-wrap>
          <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
          <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="gen-gain" type="range" min="0.7" max="1" step="0.005" value="0.95">
        </div>
      </div>
      <div class="ntb-slider-row">
        <label for="gen-gamma">Gamma <output for="gen-gamma" id="gen-gamma-val" class="ntb-mono">1.00</output></label>
        <div class="lg-slider" data-sl-wrap>
          <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
          <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="gen-gamma" type="range" min="0.5" max="1.8" step="0.02" value="1">
        </div>
      </div>
      <div class="ntb-slider-row">
        <label for="gen-temp">Temperature <output for="gen-temp" id="gen-temp-val" class="ntb-mono">-10</output></label>
        <div class="lg-slider" data-sl-wrap>
          <div class="lg-slider-track"><span class="lg-slider-fill"></span></div>
          <span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="gen-temp" type="range" min="-30" max="30" step="1" value="-10">
        </div>
      </div>
    </div>

    <div class="ntb-options" style="margin-bottom:10px">
      <button type="button" id="gen-options-btn" class="ntb-options-btn" aria-expanded="false" data-open="false">
        <span class="ntb-options-label">Randomize parameters</span>
        <span class="ntb-options-chevron">▾</span>
      </button>
      <div id="gen-options-panel" class="ntb-options-panel" hidden>
        <div class="ntb-rand-actions">
          <button type="button" id="gen-randomize-all" class="ntb-mini">All</button>
          <button type="button" id="gen-randomize-none" class="ntb-mini">None</button>
        </div>
        <div id="gen-randomize-list" class="ntb-rand-grid"></div>
      </div>
    </div>

    <div class="ntb-row">
      <button type="button" id="gen-generate" class="ntb-btn is-primary" style="flex:1">Generate</button>
      <button type="button" id="gen-random" class="ntb-btn" style="flex:1">Randomize</button>
    </div>
    <div class="ntb-row">
      <button type="button" id="gen-live" class="ntb-ctl is-active" aria-pressed="true">Live: on</button>
      <button type="button" id="gen-apply" class="ntb-ctl">Apply</button>
      <button type="button" id="gen-export" class="ntb-ctl">Palette JSON</button>
    </div>
  </section>

  <!-- ── Shuffler & Tuner Panel ── -->
  <section class="ntb-panel" data-panel="shuffler" aria-label="Shuffle and Global Tuner">
    <h2 class="ntb-panel-title">Shuffler &amp; Global Tuner</h2>

    <div id="sh-mode" class="ntb-chip-row">
      <button type="button" class="ntb-chip is-active" data-shuffle-mode="full" aria-pressed="true">Full</button>
      <button type="button" class="ntb-chip" data-shuffle-mode="pastel" aria-pressed="false">Pastel</button>
      <button type="button" class="ntb-chip" data-shuffle-mode="rich" aria-pressed="false">Rich</button>
      <button type="button" class="ntb-chip" data-shuffle-mode="creative" aria-pressed="false">Creative</button>
    </div>
    <p id="sh-mode-help" class="ntb-mono" style="margin:0 0 8px"></p>

    <div id="sh-pastel-tone-wrap" hidden style="margin-bottom:10px">
      <div id="sh-pastel-tone" class="ntb-chip-row">
        <button type="button" class="ntb-chip is-active" data-pastel-tone="dark" aria-pressed="true">Dark Pastel</button>
        <button type="button" class="ntb-chip" data-pastel-tone="light" aria-pressed="false">Light Pastel</button>
        <button type="button" class="ntb-chip" data-pastel-tone="mix" aria-pressed="false">Mix</button>
      </div>
    </div>

    <div id="sh-creative-panel" hidden style="margin-bottom:10px;padding:8px;border:1px solid var(--stroke);border-radius:var(--r-field);background:var(--surface-2)">
      <div class="ntb-subhead" style="margin-top:0">Rule Breakers</div>
      <div id="sh-creative-rules" class="ntb-chip-row">
        <button type="button" class="ntb-chip is-active" data-creative-rule="splitHues" aria-pressed="true">Split Hues</button>
        <button type="button" class="ntb-chip is-active" data-creative-rule="vividSurfaces" aria-pressed="true">Vivid Surfaces</button>
        <button type="button" class="ntb-chip" data-creative-rule="splitPolarity" aria-pressed="false">Split Polarity</button>
        <button type="button" class="ntb-chip" data-creative-rule="wildStatus" aria-pressed="false">Wild Status</button>
      </div>
      <div class="ntb-subhead">Readability Floor</div>
      <div id="sh-creative-contrast" class="ntb-chip-row">
        <button type="button" class="ntb-chip" data-creative-contrast="4.5" aria-pressed="false">AA 4.5</button>
        <button type="button" class="ntb-chip is-active" data-creative-contrast="3" aria-pressed="true">UI 3.0</button>
        <button type="button" class="ntb-chip" data-creative-contrast="0" aria-pressed="false">Off</button>
      </div>
      <div class="ntb-row" style="margin-bottom:0">
        <button type="button" id="sh-creative-mutate" class="ntb-ctl">Mutate Unlocked</button>
        <button type="button" id="sh-creative-anywhere" class="ntb-ctl">Any Color Anywhere</button>
      </div>
    </div>

    <div class="ntb-row">
      <button type="button" id="sh-smart" class="ntb-btn is-primary" style="flex:1">Shuffle</button>
      <button type="button" id="sh-within" class="ntb-btn">Rearrange</button>
      <button type="button" id="sh-undo" class="ntb-ctl" disabled>Undo</button>
      <button type="button" id="sh-redo" class="ntb-ctl" disabled>Redo</button>
    </div>

    <div class="ntb-row">
      <button type="button" id="sh-play" class="ntb-ctl" aria-pressed="false">Autoplay: off</button>
      <label class="ntb-mono">Speed <input id="sh-speed" class="ntb-input" type="number" min="1" max="10" value="5" style="width:48px;padding:3px 5px">s</label>
      <label class="ntb-check"><input id="sh-contrast" type="checkbox" checked> WCAG AA</label>
    </div>
    <p id="sh-status" class="ntb-mono" role="status"></p>

    <h3 class="ntb-subhead">Global Tuner</h3>
    <div id="sh-scopes" class="ntb-chip-row">
      <button type="button" class="ntb-chip is-active" data-scope="surface" aria-pressed="true">Surface</button>
      <button type="button" class="ntb-chip is-active" data-scope="text" aria-pressed="true">Text</button>
      <button type="button" class="ntb-chip is-active" data-scope="action" aria-pressed="true">Action</button>
      <button type="button" class="ntb-chip is-active" data-scope="border" aria-pressed="true">Border</button>
      <button type="button" class="ntb-chip is-active" data-scope="accent" aria-pressed="true">Accent</button>
      <button type="button" class="ntb-chip is-active" data-scope="status" aria-pressed="true">Status</button>
    </div>

    <div class="ntb-slider-row">
      <label for="sh-hue">Hue Shift <output for="sh-hue" id="sh-hue-val" class="ntb-mono">0°</output></label>
      <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
        <input id="sh-hue" type="range" min="-180" max="180" step="1" value="0">
      </div>
    </div>
    <div class="ntb-slider-row">
      <label for="sh-chroma">Chroma Gain <output for="sh-chroma" id="sh-chroma-val" class="ntb-mono">1.00×</output></label>
      <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
        <input id="sh-chroma" type="range" min="0" max="2" step="0.02" value="1">
      </div>
    </div>
    <div class="ntb-slider-row">
      <label for="sh-light">Lightness Shift <output for="sh-light" id="sh-light-val" class="ntb-mono">0.00</output></label>
      <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
        <input id="sh-light" type="range" min="-0.3" max="0.3" step="0.005" value="0">
      </div>
    </div>

    <button type="button" id="sh-advanced-btn" class="ntb-disclosure" aria-expanded="false">
      <span>8 Colour After-Effects &amp; Free Bounds</span>
      <span class="ntb-disclosure-caret">▸</span>
    </button>
    <div id="sh-advanced" hidden>
      <div class="ntb-slider-row ntb-fx-row">
        <label for="sh-fx-contrast">Contrast <output for="sh-fx-contrast" id="sh-fx-contrast-val" class="ntb-mono">1.00×</output></label>
        <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="sh-fx-contrast" type="range" min="0.5" max="1.8" step="0.02" value="1">
        </div>
      </div>
      <div class="ntb-slider-row ntb-fx-row">
        <label for="sh-fx-separation">Separation <output for="sh-fx-separation" id="sh-fx-separation-val" class="ntb-mono">1.00×</output></label>
        <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="sh-fx-separation" type="range" min="0.5" max="2" step="0.02" value="1">
        </div>
      </div>
      <div class="ntb-slider-row ntb-fx-row">
        <label for="sh-fx-dehaze">Dehaze <output for="sh-fx-dehaze" id="sh-fx-dehaze-val" class="ntb-mono">0.00</output></label>
        <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="sh-fx-dehaze" type="range" min="0" max="0.6" step="0.01" value="0">
        </div>
      </div>
      <div class="ntb-slider-row ntb-fx-row">
        <label for="sh-fx-vibrance">Vibrance <output for="sh-fx-vibrance" id="sh-fx-vibrance-val" class="ntb-mono">0.00</output></label>
        <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="sh-fx-vibrance" type="range" min="-0.5" max="1" step="0.02" value="0">
        </div>
      </div>
      <div class="ntb-slider-row ntb-fx-row">
        <label for="sh-fx-warmth">Warmth <output for="sh-fx-warmth" id="sh-fx-warmth-val" class="ntb-mono">0°</output></label>
        <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="sh-fx-warmth" type="range" min="-30" max="30" step="1" value="0">
        </div>
      </div>
      <div class="ntb-slider-row ntb-fx-row">
        <label for="sh-fx-lift">Black Point (Lift) <output for="sh-fx-lift" id="sh-fx-lift-val" class="ntb-mono">0.00</output></label>
        <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="sh-fx-lift" type="range" min="0" max="0.2" step="0.005" value="0">
        </div>
      </div>
      <div class="ntb-slider-row ntb-fx-row">
        <label for="sh-fx-gain">White Point (Gain) <output for="sh-fx-gain" id="sh-fx-gain-val" class="ntb-mono">1.00</output></label>
        <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="sh-fx-gain" type="range" min="0.8" max="1" step="0.005" value="1">
        </div>
      </div>
      <div class="ntb-slider-row ntb-fx-row">
        <label for="sh-fx-gamma">Gamma <output for="sh-fx-gamma" id="sh-fx-gamma-val" class="ntb-mono">1.00</output></label>
        <div class="lg-slider" data-sl-wrap><div class="lg-slider-track"><span class="lg-slider-fill"></span></div><span class="lg-slider-thumb"><span class="lg-thumb-face"></span></span>
          <input id="sh-fx-gamma" type="range" min="0.5" max="2" step="0.02" value="1">
        </div>
      </div>

      <h4 class="ntb-subhead">Free Shuffle Bounds</h4>
      <div class="ntb-bounds-grid">
        <label>Min H <input id="sh-minh" type="number" min="0" max="360" value="0"></label>
        <label>Max H <input id="sh-maxh" type="number" min="0" max="360" value="360"></label>
        <label>Min C <input id="sh-minc" type="number" min="0" max="0.4" step="0.01" value="0"></label>
        <label>Max C <input id="sh-maxc" type="number" min="0" max="0.4" step="0.01" value="0.3"></label>
        <label>Min L <input id="sh-minl" type="number" min="0" max="1" step="0.01" value="0.05"></label>
        <label>Max L <input id="sh-maxl" type="number" min="0" max="1" step="0.01" value="0.98"></label>
      </div>
      <div class="ntb-row">
        <button type="button" id="sh-free" class="ntb-ctl">Free Shuffle</button>
        <button type="button" id="sh-pastel" class="ntb-ctl">Quick Pastel</button>
      </div>
    </div>

    <div class="ntb-row" style="margin-top:8px">
      <button type="button" id="sh-tune" class="ntb-ctl">Commit Tuner</button>
      <button type="button" id="sh-tune-reset" class="ntb-ctl">Reset Tuner</button>
    </div>
  </section>

  <!-- ── Tokens & Site Bridge Panel ── -->
  <section class="ntb-panel" data-panel="tokens" aria-label="Site and Engine Tokens">
    <div class="ntb-row" style="justify-content:space-between;margin-bottom:8px">
      <div id="cs-rack-view-toggle" class="cs-rack-toggle" style="flex:1;margin-bottom:0">
        <button type="button" class="ntb-chip is-active" data-rack-view="site" aria-pressed="true">Site Tokens</button>
        <button type="button" class="ntb-chip" data-rack-view="engine" aria-pressed="false">17 Engine Roles</button>
      </div>
      <button type="button" id="tk-save" class="ntb-btn is-primary" style="padding:5px 10px">Save</button>
    </div>

    <div id="cs-site-rack-pane" class="cs-sp-tokens-split">
      <div class="cs-site-toolbar">
        <input id="cs-site-search" class="cs-site-search" type="search" placeholder="Search --var, nickname, property...">
        <div id="cs-site-cats" class="cs-site-cats"></div>
      </div>
      <div id="cs-site-token-list" class="cs-site-token-list"></div>
    </div>

    <div id="cs-engine-rack-pane" hidden>
      <div class="ntb-row">
        <button type="button" id="tk-lockall" class="ntb-ctl">Lock All</button>
        <button type="button" id="tk-unlockall" class="ntb-ctl">Unlock</button>
        <button type="button" id="tk-sort" class="ntb-ctl">Sort: default</button>
        <button type="button" id="tk-links-btn" class="ntb-ctl" aria-pressed="true">Links: on</button>
        <button type="button" id="preview-links-btn" class="ntb-ctl">Link Map</button>
      </div>
      <div id="ntb-group-locks" class="ntb-group-locks"></div>
      <p id="ntb-link-hint" class="ntb-mono" style="margin:0 0 6px">Linked tokens follow their target role automatically.</p>
      <ul id="ntb-token-list" class="ntb-token-list"></ul>
    </div>
  </section>

  <!-- ── Scopes Panel ── -->
  <section class="ntb-panel" data-panel="scopes" aria-label="Color Scopes">
    <h2 class="ntb-panel-title">Color Scopes &amp; WCAG</h2>

    <div class="ntb-row">
      <label class="ntb-check"><input id="sc-show-bg" type="checkbox" checked> Surfaces</label>
      <label class="ntb-check"><input id="sc-show-accent" type="checkbox" checked> Accents</label>
      <label class="ntb-check"><input id="sc-show-text" type="checkbox"> Text</label>
    </div>

    <div class="ntb-scope-tabs" role="tablist">
      <button type="button" class="ntb-scope-tab is-active" data-scope="vectorscope">Vectorscope</button>
      <button type="button" class="ntb-scope-tab" data-scope="scatter">L/C Plot</button>
      <button type="button" class="ntb-scope-tab" data-scope="matrix">WCAG Matrix</button>
      <button type="button" class="ntb-scope-tab" data-scope="staircase">Elevation</button>
    </div>

    <div class="ntb-scope-view is-active" data-scope-view="vectorscope">
      <svg id="sc-vectorscope" class="ntb-vs-svg" viewBox="0 0 300 300"></svg>
    </div>
    <div class="ntb-scope-view" data-scope-view="scatter">
      <div id="sc-scatter" class="ntb-scatter"></div>
    </div>
    <div class="ntb-scope-view ntb-matrix-wrap" data-scope-view="matrix">
      <table id="sc-matrix" class="ntb-matrix"></table>
    </div>
    <div class="ntb-scope-view" data-scope-view="staircase">
      <div id="sc-staircase" class="ntb-staircase"></div>
    </div>
  </section>

  <!-- ── Library Panel ── -->
  <section class="ntb-panel" data-panel="library" aria-label="Theme Library">
    <h2 class="ntb-panel-title">Saved Scopes &amp; Presets</h2>
    <div class="ntb-row">
      <input id="tk-search" class="cs-site-search" type="search" placeholder="Search saved themes, domains, presets...">
    </div>
    <div class="ntb-row">
      <button type="button" id="tk-export" class="ntb-ctl">Export</button>
      <button type="button" id="tk-import" class="ntb-ctl">Import</button>
      <button type="button" id="tk-backup" class="ntb-ctl">Backup JSON</button>
      <button type="button" id="tk-restore" class="ntb-ctl">Restore</button>
    </div>
    <div id="ntb-library-list"></div>
  </section>

  <!-- ── Modals ── -->
  <div class="ntb-modal" data-modal="save" hidden role="dialog" aria-modal="true" aria-label="Save Theme">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Save Theme <span id="save-mode-badge" class="ntb-badge">DARK</span></h3>
      <label class="ntb-modal-field">Theme Name <input id="save-name" class="ntb-input" type="text" data-autofocus></label>
      <label class="ntb-modal-field">Scope
        <select id="save-scope" class="ntb-select">
          <option value="path">Exact URL Path</option>
          <option value="subdomain">Subdomain</option>
          <option value="domain" selected>Whole Domain</option>
          <option value="global">Global Fallback</option>
        </select>
      </label>
      <label id="save-path-wrap" class="ntb-modal-field" hidden>Path Prefix <input id="save-path-input" class="ntb-input" type="text" value="/"></label>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="save-confirm" class="ntb-btn is-primary">Save</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="extrapolate" hidden role="dialog" aria-modal="true" aria-label="Reuse Theme">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Copy Theme to Another Scope</h3>
      <label class="ntb-modal-field">Target Scope
        <select id="extrap-scope" class="ntb-select">
          <option value="domain">Domain</option>
          <option value="subdomain">Subdomain</option>
          <option value="path">Path</option>
          <option value="global">Global</option>
        </select>
      </label>
      <label class="ntb-modal-field">Target Hostname <input id="extrap-target" class="ntb-input" type="text" placeholder="e.g. github.com" data-autofocus></label>
      <label class="ntb-modal-field">Path (if Path scope) <input id="extrap-path" class="ntb-input" type="text" value="/"></label>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="extrap-confirm" class="ntb-btn is-primary">Copy Independently</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="links" hidden role="dialog" aria-modal="true" aria-label="Token Link Map">
    <div class="ntb-modal-box">
      <div class="ntb-row" style="justify-content:space-between">
        <h3 class="ntb-modal-title" style="margin:0">Token Link Map</h3>
        <button type="button" id="link-clear" class="ntb-ctl">Clear All</button>
      </div>
      <ul id="link-editor-list" class="ntb-link-list" style="margin-top:10px"></ul>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn is-primary ntb-modal-cancel">Done</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="export" hidden role="dialog" aria-modal="true" aria-label="Export Theme">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Export Theme</h3>
      <div id="export-formats" class="ntb-chip-row">
        <button type="button" class="ntb-chip is-active" data-format="css" aria-pressed="true">CSS !important</button>
        <button type="button" class="ntb-chip" data-format="json" aria-pressed="false">Theme JSON</button>
        <button type="button" class="ntb-chip" data-format="full-json" aria-pressed="false">Full Store</button>
      </div>
      <pre id="export-output" class="ntb-pre"></pre>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Close</button>
        <button type="button" id="export-copy" class="ntb-btn is-primary">Copy</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="import" hidden role="dialog" aria-modal="true" aria-label="Import Theme">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Import Theme</h3>
      <label class="ntb-modal-field">Format
        <select id="import-format" class="ntb-select">
          <option value="json">Theme JSON</option>
          <option value="css">CSS Custom Properties</option>
        </select>
      </label>
      <label class="ntb-modal-field">Paste JSON or CSS <textarea id="import-text" class="ntb-textarea" rows="6" data-autofocus></textarea></label>
      <p id="import-status" class="ntb-mono" style="color:var(--red)"></p>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="import-confirm" class="ntb-btn is-primary">Import</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="restore" hidden role="dialog" aria-modal="true" aria-label="Restore Backup">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Restore Full Store Backup</h3>
      <label class="ntb-modal-field">Choose JSON File <input id="restore-file" type="file" accept=".json,application/json"></label>
      <label class="ntb-modal-field">Or Paste Backup JSON <textarea id="restore-text" class="ntb-textarea" rows="6"></textarea></label>
      <p id="restore-status" class="ntb-mono" style="color:var(--red)"></p>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="restore-confirm" class="ntb-btn is-primary">Restore</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="palette" hidden role="dialog" aria-modal="true" aria-label="Palette JSON">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Generated Palette</h3>
      <pre id="palette-output" class="ntb-pre"></pre>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn is-primary ntb-modal-cancel">Close</button>
      </div>
    </div>
  </div>

  <div class="ntb-modal" data-modal="new-category" hidden role="dialog" aria-modal="true" aria-label="New Category">
    <div class="ntb-modal-box">
      <h3 class="ntb-modal-title">Create Token Category</h3>
      <label class="ntb-modal-field">Category Name <input id="new-cat-name" class="ntb-input" type="text" placeholder="e.g. Sidebar, Code Block" data-autofocus></label>
      <div class="ntb-modal-actions">
        <button type="button" class="ntb-btn ntb-modal-cancel">Cancel</button>
        <button type="button" id="new-cat-confirm" class="ntb-btn is-primary">Create</button>
      </div>
    </div>
  </div>

  <div id="sc-tooltip" class="sc-tooltip" hidden role="tooltip">
    <div class="sc-tip-head">
      <span class="sc-tip-swatch"></span>
      <span class="sc-tip-title"></span>
    </div>
    <dl class="sc-tip-grid"></dl>
    <div class="sc-tip-verdict"></div>
    <div class="sc-tip-advice"></div>
  </div>

  <script src="../../vendor/glass/liquid-glass.js" defer></script>
  <script type="module" src="./sidepanel.js"></script>
</body>
</html>

================================================================================
# FILE: src/ui/sidepanel.js
================================================================================

/**
 * @file sidepanel.js
 * Responsibility: Entry point for the Chrome Side Panel studio surface.
 */

import { initStudio } from './shared-studio.js';

async function boot() {
  let targetTabId = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id != null) targetTabId = tab.id;
  } catch (_) {}
  initStudio({ surface: 'sidepanel', targetTabId });
}

boot();

================================================================================
# FILE: src/ui/studio-views.js
================================================================================

/**
 * @file studio-views.js
 * Responsibility: Stateless HTML rendering helpers for the dynamic `N`-token
 * website rack, canonical 17-role engine rack, Scopes diagnostics (Vectorscope,
 * L/C scatter, WCAG contrast matrix, surface staircase), Link Map dialog, and
 * Saved Scopes / Vault Library.
 *
 * Public contract:
 * - Exports `esc`, `renderScopesViews`, `renderSiteTokenCards`,
 *   `renderCanonicalTokenRows`, `renderLibraryList`, `renderLinkDialogList`.
 * - Pure DOM-string / event-delegation friendly helpers; zero direct chrome
 *   storage or tab calls.
 *
 * Design notes:
 * - Site token lists can contain 500+ tokens; rendering uses compact markup
 *   with category/search filtering so Side Panel and Editor Tab stay 60fps.
 */

import { TOKENS, TOKEN_MAP, TOKEN_GROUPS } from '../engine/presets.js';
import { clamp, parseOklch, hexToOklch, isGamutClipped, getContrastRatio } from '../engine/color-math.js';
import { parseAnyColor, formatOklchAs } from '../shared/color-formats.js';
import { ALL_DEFAULT_CATEGORIES } from '../bridge/auto-mapper.js';
import { describeScope } from '../shared/scopes.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const shortForeground = (label) => label.replace(/^(Text|Action)\s+/, '') || label;

export function renderScopesViews($, state) {
  const showBg = $('sc-show-bg')?.checked ?? true;
  const showText = $('sc-show-text')?.checked ?? false;
  const showAccent = $('sc-show-accent')?.checked ?? true;

  const visibleToken = (token) => {
    if (token.type === 'surface' && !showBg) return false;
    if (token.type === 'text' && !showText) return false;
    if ((token.type === 'accent' || token.type === 'status') && !showAccent) return false;
    return true;
  };

  const all = TOKENS.map((t) => {
    const value = state.themeState[t.key];
    const ok = parseOklch(value) || (value && value.startsWith('#') ? hexToOklch(value) : null);
    return ok ? { ...t, ...ok, css: value } : null;
  }).filter(Boolean);

  const tokens = all.filter(visibleToken);
  const size = 300;
  const center = size / 2;
  const radius = size / 2 - 20;
  const svg = $('sc-vectorscope');
  if (svg) {
    let markup = `<circle cx="${center}" cy="${center}" r="${radius}" fill="#101012" stroke="#3f3f46"/>`;
    [0.25, 0.5, 0.75].forEach((f) => {
      markup += `<circle cx="${center}" cy="${center}" r="${radius * f}" fill="none" stroke="#3f3f46" stroke-dasharray="4 4"/>`;
    });
    markup += `<line x1="${center}" y1="20" x2="${center}" y2="${size - 20}" stroke="#3f3f46"/><line x1="20" y1="${center}" x2="${size - 20}" y2="${center}" stroke="#3f3f46"/>`;
    [
      ['R', 0],
      ['Y', 60],
      ['G', 120],
      ['B', 240],
    ].forEach(([name, h]) => {
      const a = (h * Math.PI) / 180;
      const gx = center + (radius + 11) * Math.cos(a);
      const gy = center + (radius + 11) * Math.sin(a);
      markup += `<text class="ntb-vs-axis" x="${gx.toFixed(1)}" y="${gy.toFixed(1)}">${name}</text>`;
    });
    tokens.forEach((t) => {
      const r = Math.min(t.c / 0.35, 1) * radius;
      const x = center + r * Math.cos((t.h * Math.PI) / 180);
      const y = center + r * Math.sin((t.h * Math.PI) / 180);
      const clipped = isGamutClipped(t.l, t.c, t.h);
      const grid = [
        ['Lightness L', (t.l * 100).toFixed(1) + '%'],
        ['Chroma C', t.c.toFixed(3)],
        ['Hue H', Math.round(t.h) + '\u00b0'],
      ];
      markup += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="${t.css}" stroke="white" stroke-opacity=".2" tabindex="0" role="button" aria-label="${esc(t.label)}: hue ${Math.round(t.h)} degrees, chroma ${t.c.toFixed(3)}" data-tip-title="${esc(t.label)}" data-tip-swatch="${esc(t.css)}" data-tip-grid="${esc(JSON.stringify(grid))}" data-tip-verdict="${clipped ? 'Outside the display gamut — clipped.' : 'Inside the display gamut.'}"><title>${esc(t.label)}</title></circle>`;
    });
    svg.innerHTML = markup;
  }

  const scatter = $('sc-scatter');
  if (scatter) {
    scatter.innerHTML = tokens
      .map((t) => {
        const x = clamp(t.c / 0.4, 0, 1) * 100;
        const y = clamp(1 - t.l, 0, 1) * 100;
        const clipped = isGamutClipped(t.l, t.c, t.h);
        const cls = 'ntb-scatter-point' + (t.type === 'text' ? ' is-text' : '') + (clipped ? ' is-clip' : '');
        const grid = [
          ['Lightness L', (t.l * 100).toFixed(1) + '%'],
          ['Chroma C', t.c.toFixed(3)],
          ['Hue H', Math.round(t.h) + '\u00b0'],
        ];
        return `<button type="button" class="${cls}" style="left:${x}%;top:${y}%;background:${t.css}" aria-label="${esc(t.label)}" data-tip-title="${esc(t.label)}" data-tip-swatch="${esc(t.css)}" data-tip-grid="${esc(JSON.stringify(grid))}" data-tip-verdict="${clipped ? 'Gamut clipped.' : 'Within sRGB gamut.'}" data-tip-advice="Radius is chroma, height is lightness."></button>`;
      })
      .join('');
  }

  const matrix = $('sc-matrix');
  if (matrix) {
    const backgrounds = all.filter((t) => t.type === 'surface' || t.key.includes('fill'));
    const foregrounds = all.filter((t) => t.type === 'text' || t.key.includes('content'));
    const headerTip = (t) =>
      esc(JSON.stringify([['Token', t.key], ['Lightness L', t.l.toFixed(3)], ['Chroma C', t.c.toFixed(3)]]));
    let table = `<thead><tr><th scope="col" class="ntb-matrix-corner">BG / FG</th>${foregrounds
      .map(
        (f) =>
          `<th scope="col" tabindex="0" data-tip-title="${esc(f.label)}" data-tip-swatch="${esc(f.css)}" data-tip-grid="${headerTip(f)}"><span class="ntb-matrix-swatch" style="background:${f.css}"></span>${esc(shortForeground(f.label))}</th>`,
      )
      .join('')}</tr></thead><tbody>`;
    backgrounds.forEach((bg) => {
      table += `<tr><th scope="row" tabindex="0" data-tip-title="${esc(bg.label)}" data-tip-swatch="${esc(bg.css)}" data-tip-grid="${headerTip(bg)}"><span class="ntb-matrix-swatch" style="background:${bg.css}"></span>${esc(bg.label)}</th>`;
      foregrounds.forEach((fg) => {
        const ratio = getContrastRatio(bg.css, fg.css);
        const gradeKey = ratio >= 7 ? 'aaa' : ratio >= 4.5 ? 'aa' : 'fail';
        const gradeWord = gradeKey === 'aaa' ? 'AAA' : gradeKey === 'aa' ? 'AA' : 'Fail';
        const verdict =
          gradeKey === 'aaa'
            ? 'Passes AAA — strongest grade.'
            : gradeKey === 'aa'
              ? 'Passes AA for body text.'
              : 'Fails AA — below 4.5:1.';
        const advice =
          gradeKey === 'fail'
            ? 'Darken text or lighten surface until >= 4.5:1.'
            : gradeKey === 'aa'
              ? 'Fine for body text; 7:1 earns AAA.'
              : 'Great for small or dense text.';
        const grid = [
          ['Contrast ratio', ratio.toFixed(2) + ':1'],
          ['Background', bg.label],
          ['Text colour', fg.label],
        ];
        table += `<td><button type="button" class="ntb-matrix-cell is-${gradeKey}" aria-label="${esc(bg.label)} with ${esc(shortForeground(fg.label))}: ${gradeWord}" data-tip-title="${esc(bg.label)} + ${esc(shortForeground(fg.label))}" data-tip-swatch="${esc(fg.css)}" data-tip-grid="${esc(JSON.stringify(grid))}" data-tip-verdict="${esc(verdict)}" data-tip-advice="${esc(advice)}">${gradeWord}</button></td>`;
      });
      table += '</tr>';
    });
    matrix.innerHTML = table + '</tbody>';
  }

  const staircase = $('sc-staircase');
  if (staircase) {
    const surfaces = all.filter((t) => t.type === 'surface').sort((a, b) => b.l - a.l);
    staircase.innerHTML = surfaces
      .map((s, i) => {
        const grid = [
          ['Lightness L', s.l.toFixed(3)],
          ['Token', s.label],
        ];
        return `<button type="button" class="ntb-stair-step" style="height:${clamp(s.l, 0.05, 1) * 100}%;background:${s.css}" aria-label="Step ${i + 1}: ${esc(s.label)}" data-tip-title="Step ${i + 1} — ${esc(s.label)}" data-tip-swatch="${esc(s.css)}" data-tip-grid="${esc(JSON.stringify(grid))}" data-tip-verdict="Lightness L ${s.l.toFixed(3)}"><span>${i + 1}</span></button>`;
      })
      .join('');
  }
}

export function renderSiteTokensMarkup(classifiedTokens, siteTokens, siteMeta, options = {}) {
  const {
    searchQuery = '',
    categoryFilter = 'ALL',
    activeSiteTokenKey = null,
    readoutFormat = 'oklch',
    collapsedGroups = new Set(),
  } = options;

  const q = searchQuery.trim().toLowerCase();
  const customCats = (siteMeta && siteMeta.customCategories) || [];
  const allCats = [...ALL_DEFAULT_CATEGORIES, ...customCats.filter((c) => !ALL_DEFAULT_CATEGORIES.includes(c))];
  const lockedSet = new Set((siteMeta && siteMeta.locked) || []);
  const pins = (siteMeta && siteMeta.pins) || {};
  const links = (siteMeta && siteMeta.links) || {};
  const manual = (siteMeta && siteMeta.manualOverrides) || {};

  const filtered = (classifiedTokens || []).filter((t) => {
    if (categoryFilter !== 'ALL' && t.category !== categoryFilter) return false;
    if (!q) return true;
    return (
      t.key.toLowerCase().includes(q) ||
      (t.nickname || '').toLowerCase().includes(q) ||
      t.category.toLowerCase().includes(q) ||
      (t.usedOn || []).some((u) => u.includes(q))
    );
  });

  if (!classifiedTokens || classifiedTokens.length === 0) {
    return `<div class="cs-empty-notice">
      <strong>No colours found on this page.</strong>
      <p>The page may still be loading, or it renders its colours inside a closed Shadow DOM. Rescan the tab, or open the page itself in a normal tab.</p>
    </div>`;
  }

  if (!filtered.length) {
    return `<div class="cs-empty-notice"><p>No tokens match your current filter or search.</p></div>`;
  }

  const roleOptions = (selectedPin) =>
    `<option value="">Auto (${esc(selectedPin || 'cat')})</option>` +
    TOKENS.map((rt) => `<option value="${esc(rt.key)}"${selectedPin === rt.key ? ' selected' : ''}>Pin: ${esc(rt.label)}</option>`).join('');

  const categoryOptions = (selectedCat) =>
    allCats.map((c) => `<option value="${esc(c)}"${selectedCat === c ? ' selected' : ''}>${esc(c)}</option>`).join('') +
    `<option value="__NEW_CATEGORY__">+ New category...</option>`;

  const linkTargetList = (classifiedTokens || []).slice(0, 120);
  const siteLinkOptions = (key, linkInfo) => {
    const val =
      linkInfo && linkInfo.mode === 'link' && linkInfo.source
        ? 'link:' + linkInfo.source
        : linkInfo && linkInfo.mode
          ? linkInfo.mode
          : 'auto';
    let html = [
      ['auto', 'Link: Auto'],
      ['none', 'None'],
      ['transparent', 'Transparent'],
    ]
      .map(([v, label]) => `<option value="${v}"${val === v ? ' selected' : ''}>${label}</option>`)
      .join('');
    html += linkTargetList
      .filter((other) => other.key !== key)
      .map((other) => {
        const label = other.nickname ? `${other.nickname} (${other.key})` : other.key;
        return `<option value="link:${esc(other.key)}"${val === 'link:' + other.key ? ' selected' : ''}>→ ${esc(label)}</option>`;
      })
      .join('');
    return html;
  };

  // Group filtered tokens by category
  const byCat = new Map();
  for (const cat of allCats) byCat.set(cat, []);
  for (const t of filtered) {
    const cat = t.category || 'Uncategorized';
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat).push(t);
  }

  const forceExpand = Boolean(q || categoryFilter !== 'ALL');
  const sections = [];

  for (const [cat, items] of byCat.entries()) {
    if (!items.length) continue;
    const isCollapsed = !forceExpand && collapsedGroups.has(cat);
    const lockedCount = items.filter((t) => lockedSet.has(t.key)).length;
    const allLocked = lockedCount === items.length;
    const someLocked = lockedCount > 0 && lockedCount < items.length;
    const lockLabel = allLocked ? 'Locked' : someLocked ? `${lockedCount}/${items.length}` : 'Lock';

    const cardsHtml = isCollapsed
      ? ''
      : items
          .map((t) => {
            const val = siteTokens[t.key] || t.computedValue || t.rawValue;
            const ok = parseAnyColor(val) || t.originalOklch;
            const formattedVal = ok ? formatOklchAs(ok, readoutFormat) : val;
            const swatchBg =
              t.formatKind === 'rgb-channels'
                ? `rgb(${val})`
                : t.formatKind === 'hsl-channels'
                  ? `hsl(${val})`
                  : val;
            const isLocked = lockedSet.has(t.key);
            const isActive = activeSiteTokenKey === t.key;
            const isManual = Boolean(manual[t.key]);
            const pin = pins[t.key] || '';
            const linkInfo = links[t.key];
            const linkBadge =
              linkInfo && linkInfo.mode === 'link'
                ? `Linked → ${linkInfo.source}`
                : linkInfo && linkInfo.mode !== 'auto'
                  ? linkInfo.mode
                  : t.aliasTarget
                    ? `var → ${t.aliasTarget}`
                    : '';
            const alphaBadge =
              t.originalOklch && t.originalOklch.a < 0.999 ? `α ${Math.round(t.originalOklch.a * 100)}%` : '';
            // Origin badge: an authored CSS variable, a hardcoded stylesheet
            // colour, or a browser/plain-HTML default.
            const sourceBadge = t.sourceType === 'hardcoded' ? 'CSS' : t.sourceType === 'base-html' ? 'HTML' : 'VAR';
            const sourceTitle =
              t.sourceType === 'hardcoded'
                ? `Hardcoded colour captured from ${(t.bindings || []).length} declaration(s)`
                : t.sourceType === 'base-html'
                  ? 'Browser default / inherited plain-HTML colour'
                  : 'Authored CSS custom property';
            const bindingsBadge =
              t.bindings && t.bindings.length ? `${t.bindings.length} rule${t.bindings.length === 1 ? '' : 's'}` : '';

            return `<div class="cs-site-token ${isActive ? 'is-active' : ''} ${isLocked ? 'is-locked' : ''}" data-site-token="${esc(t.key)}">
              <div class="cs-st-top">
                <button type="button" class="cs-st-swatch" data-st-act="edit" data-key="${esc(t.key)}" style="background:${esc(swatchBg)}" title="Edit ${esc(t.key)} in Colour Editor" aria-label="Edit ${esc(t.key)}"></button>
                <div class="cs-st-ident">
                  <input type="text" class="cs-st-nick" data-st-nick="${esc(t.key)}" value="${esc(t.nickname || '')}" placeholder="Add nickname..." aria-label="Nickname for ${esc(t.key)}">
                  <div class="cs-st-meta">
                    <code class="cs-st-var" title="${esc(t.key)}">${esc(t.key)}</code>
                    <span class="cs-st-val" data-st-act="cycle-fmt" title="Click to switch OKLCH / HEX / RGB / HSL">${esc(formattedVal)}</span>
                  </div>
                </div>
                <div class="cs-st-btns">
                  <button type="button" class="ntb-ctl cs-st-map" data-st-act="map" data-key="${esc(t.key)}" title="Highlight all elements using this token on the page">Map</button>
                  <button type="button" class="ntb-token-lock" data-st-act="lock" data-key="${esc(t.key)}" aria-pressed="${isLocked}">${isLocked ? 'ON' : 'OFF'}</button>
                </div>
              </div>
              <div class="cs-st-controls">
                <select class="cs-st-select" data-st-cat="${esc(t.key)}" aria-label="Category for ${esc(t.key)}">${categoryOptions(t.category)}</select>
                <select class="cs-st-select" data-st-pin="${esc(t.key)}" aria-label="Role pin for ${esc(t.key)}">${roleOptions(pin)}</select>
                <select class="cs-st-select" data-st-link="${esc(t.key)}" aria-label="Link ${esc(t.key)}">${siteLinkOptions(t.key, linkInfo)}</select>
                <span class="cs-st-badges">
                  <span class="ntb-badge" data-source="${esc(t.sourceType || 'var')}" title="${esc(sourceTitle)}">${esc(sourceBadge)}</span>
                  ${bindingsBadge ? `<span class="ntb-badge">${esc(bindingsBadge)}</span>` : ''}
                  ${t.formatKind !== 'color' ? `<span class="ntb-badge">${esc(t.formatKind)}</span>` : ''}
                  ${alphaBadge ? `<span class="ntb-badge">${esc(alphaBadge)}</span>` : ''}
                  ${isManual ? `<span class="ntb-badge" data-tone="ready">manual</span>` : ''}
                  ${linkBadge ? `<span class="ntb-badge">${esc(linkBadge)}</span>` : ''}
                </span>
              </div>
            </div>`;
          })
          .join('');

    sections.push(`<section class="cs-st-group" data-st-group="${esc(cat)}">
      <div class="cs-st-group-head">
        <button type="button" class="cs-st-group-toggle" data-st-toggle-group="${esc(cat)}" aria-expanded="${!isCollapsed}">
          <span class="cs-st-caret">${isCollapsed ? '▸' : '▾'}</span>
          <span>${esc(cat)}</span>
          <span class="cs-st-group-count">(${items.length})</span>
        </button>
        <button type="button" class="ntb-group-lock-btn${allLocked ? ' is-locked' : someLocked ? ' is-partial' : ''}" data-st-group-lock="${esc(cat)}" aria-pressed="${allLocked ? 'true' : someLocked ? 'mixed' : 'false'}">${lockLabel}</button>
      </div>
      ${isCollapsed ? '' : `<div class="cs-st-group-body">${cardsHtml}</div>`}
    </section>`);
  }

  return sections.join('');
}

export function renderCanonicalTokensMarkup(state) {
  const linkModeFor = (k) => (state.tokenLinks[k] && state.tokenLinks[k].mode ? state.tokenLinks[k].mode : 'auto');
  const tokens = [...TOKENS];
  if (state.sortMode === 'focus') {
    tokens.sort((a, b) => (state.lockedTokens.has(a.key) ? 1 : 0) - (state.lockedTokens.has(b.key) ? 1 : 0));
  }

  const groupStats = (group) => {
    const keys = TOKENS.filter((t) => t.group === group).map((t) => t.key);
    const lockedCount = keys.filter((k) => state.lockedTokens.has(k)).length;
    return {
      keys,
      total: keys.length,
      lockedCount,
      all: lockedCount === keys.length,
      some: lockedCount > 0 && lockedCount < keys.length,
    };
  };

  const linkOptions = (key) => {
    const link = state.tokenLinks[key];
    const value = link && link.mode === 'link' ? 'link:' + link.source : linkModeFor(key);
    let html = [
      ['auto', 'Auto'],
      ['none', 'None'],
      ['transparent', 'Transparent'],
    ]
      .map(([v, label]) => `<option value="${v}"${value === v ? ' selected' : ''}>${label}</option>`)
      .join('');
    html += TOKENS.filter((t) => t.key !== key)
      .map((t) => `<option value="link:${t.key}"${value === 'link:' + t.key ? ' selected' : ''}>Link: ${esc(t.label)}</option>`)
      .join('');
    return html;
  };

  const rows = [];
  let lastGroup = null;
  tokens.forEach((t) => {
    if (state.sortMode === 'default' && t.group && t.group !== lastGroup) {
      const gst = groupStats(t.group);
      const gLabel = gst.all ? 'Locked' : gst.some ? `${gst.lockedCount}/${gst.total}` : 'Lock';
      rows.push(
        `<li class="ntb-token-group"><span>${esc(t.group)}</span><button type="button" class="ntb-group-lock-btn${gst.all ? ' is-locked' : gst.some ? ' is-partial' : ''}" data-lock-group-head="${esc(t.group)}" aria-pressed="${gst.all ? 'true' : gst.some ? 'mixed' : 'false'}">${gLabel}</button></li>`,
      );
      lastGroup = t.group;
    }
    const value = state.themeState[t.key] || '';
    const locked = state.lockedTokens.has(t.key);
    const active = state.activeTokenKey === t.key && state.editorTargetType === 'canonical';
    const link = state.tokenLinks[t.key];
    const mode = linkModeFor(t.key);
    const parts = [];
    let cls = '';
    if (mode === 'link' && link && link.source) {
      parts.push('\u2192 ' + (TOKEN_MAP[link.source] ? TOKEN_MAP[link.source].label : link.source));
      cls = 'is-linked';
    } else if (mode === 'none') {
      parts.push('none');
      cls = 'is-none';
    } else if (mode === 'transparent') {
      parts.push('transparent');
      cls = 'is-transparent';
    }
    if (locked) {
      parts.push('locked');
      if (!cls) cls = 'is-locked';
    }
    rows.push(`<li class="ntb-token ${active ? 'is-active' : ''} ${locked ? 'is-locked' : ''}" data-key="${t.key}">
      <div class="ntb-token-swatch" draggable="true" data-color="${esc(value)}" style="background:${esc(value)}"></div>
      <button type="button" class="ntb-token-main" data-select="${t.key}"${active ? ' aria-current="true"' : ''}><span class="ntb-token-label">${esc(t.label)}</span><span class="ntb-token-key">${t.key}</span></button>
      <select class="ntb-token-link" data-link="${t.key}" aria-label="Source for ${esc(t.label)}">${linkOptions(t.key)}</select>
      <span class="ntb-token-state ${cls}">${esc(parts.join(' \u00b7 '))}</span>
      <button type="button" class="ntb-token-lock" data-lock="${t.key}" aria-label="${locked ? 'Unlock' : 'Lock'} ${esc(t.label)}">${locked ? 'ON' : 'OFF'}</button>
    </li>`);
  });

  const groupPills = TOKEN_GROUPS.map((group) => {
    const st = groupStats(group);
    const cls = 'ntb-group-pill' + (st.all ? ' is-locked' : st.some ? ' is-partial' : '');
    const badge = st.all ? ' ON' : st.some ? ` ${st.lockedCount}/${st.total}` : '';
    return `<button type="button" class="${cls}" data-lock-group="${esc(group)}" aria-pressed="${st.all ? 'true' : st.some ? 'mixed' : 'false'}">${esc(group)}<span class="ntb-group-pill-count">${badge}</span></button>`;
  }).join('');

  return { rowsHtml: rows.join(''), groupPillsHtml: groupPills };
}

export function renderLibraryMarkup(store, presets, searchQuery, activeSiteMode) {
  const q = (searchQuery || '').toLowerCase();
  const savedItems = [];

  const byScope = (store && store.themes && store.themes.byScope) || {};
  for (const scopeType of ['path', 'subdomain', 'domain']) {
    const map = byScope[scopeType] || {};
    for (const [scopeKey, modesObj] of Object.entries(map)) {
      for (const mode of ['dark', 'light']) {
        const entry = modesObj && modesObj[mode];
        if (entry) {
          savedItems.push({
            ...entry,
            scopeType,
            scopeKey,
            mode,
            section: mode === 'dark' ? 'Saved · Dark' : 'Saved · Light',
            isSavedScope: true,
          });
        }
      }
    }
  }
  const gMap = (store && store.themes && store.themes.global) || {};
  for (const mode of ['dark', 'light']) {
    if (gMap[mode]) {
      savedItems.push({
        ...gMap[mode],
        scopeType: 'global',
        scopeKey: 'global',
        mode,
        section: mode === 'dark' ? 'Saved · Dark' : 'Saved · Light',
        isSavedScope: true,
      });
    }
  }

  const vaultItems = ((store && store.vault) || []).map((t) => ({
    ...t,
    section: `Vault · ${t.mode === 'light' ? 'Light' : 'Dark'}`,
  }));
  const presetItems = (presets || []).map((t) => ({
    ...t,
    section: `Presets · ${t.mode === 'light' ? 'Light' : 'Dark'}`,
  }));

  const all = [...savedItems, ...vaultItems, ...presetItems].filter((t) => {
    if (!q) return true;
    const hay = `${t.name || ''} ${t.section || ''} ${t.scopeKey || ''} ${t.mode || ''}`.toLowerCase();
    return hay.includes(q);
  });

  const cats = {};
  all.forEach((t) => {
    const c = t.section || 'Uncategorized';
    (cats[c] = cats[c] || []).push(t);
  });

  if (!all.length) return `<div class="cs-lib-empty">No matching themes found.</div>`;

  return Object.keys(cats)
    .map(
      (cat) =>
        `<div class="ntb-category">${esc(cat)}</div>` +
        cats[cat]
          .map((t) => {
            const tokens = t.engineTokens || t.tokens || {};
            const mismatch = activeSiteMode && t.mode && t.mode !== activeSiteMode;
            const scopeTag = t.isSavedScope ? `<span class="cs-scope-tag">${esc(describeScope(t.scopeType, t.scopeKey))}</span>` : '';
            const extraAttr = t.isSavedScope
              ? `data-scope-type="${esc(t.scopeType)}" data-scope-key="${esc(t.scopeKey)}" data-mode="${esc(t.mode)}"`
              : `data-load="${esc(t.id)}"`;
            return `<div class="ntb-theme ${mismatch ? 'is-mode-mismatch' : ''}">
              <div class="ntb-theme-swatches">
                <i style="background:${esc(tokens['--app-bg'] || '#000')}"></i>
                <i style="background:${esc(tokens['--surface-1'] || '#000')}"></i>
                <i style="background:${esc(tokens['--primary-fill'] || '#000')}"></i>
              </div>
              <button type="button" class="ntb-theme-main" ${extraAttr} title="${mismatch ? `Built for ${t.mode} mode (site is ${activeSiteMode})` : 'Apply theme'}">
                <span class="cs-theme-name">${esc(t.name)}</span>
                ${scopeTag}
              </button>
              ${t.isSavedScope ? `<button type="button" class="ntb-ctl cs-extrap-btn" data-extrap-id="${esc(t.id)}" ${extraAttr} title="Extrapolate to another domain">Reuse</button>` : ''}
              ${
                t.isPreset
                  ? ''
                  : `<button type="button" class="ntb-theme-del" data-del="${esc(t.id)}" ${extraAttr} aria-label="Delete ${esc(t.name)}">×</button>`
              }
            </div>`;
          })
          .join(''),
    )
    .join('');
}

================================================================================
# FILE: vendor/glass/liquid-glass.js
================================================================================

// Liquid Glass — bundled classic script (generated from glass/*.js).
// Loading it as a plain script keeps the behaviour working from file://.
var LG = {};

(function () {
// ---- spring.js
const moving = new Set();
let frame = 0;
let last = 0;

function advance(s, dt) {
  const x = s.value - s.target;
  const v = s.velocity;
  const half = s.damping / 2;
  const discriminant = half * half - s.stiffness;

  if (Math.abs(discriminant) < 1e-4) {
    const decay = Math.exp(-half * dt);
    const b = v + half * x;
    s.value = s.target + decay * (x + b * dt);
    s.velocity = decay * (v - half * b * dt);
  } else if (discriminant > 0) {
    const root = Math.sqrt(discriminant);
    const r1 = -half + root;
    const r2 = -half - root;
    const a = (v - r2 * x) / (r1 - r2);
    const b = x - a;
    s.value = s.target + a * Math.exp(r1 * dt) + b * Math.exp(r2 * dt);
    s.velocity = a * r1 * Math.exp(r1 * dt) + b * r2 * Math.exp(r2 * dt);
  } else {
    const omega = Math.sqrt(-discriminant);
    const decay = Math.exp(-half * dt);
    const cos = Math.cos(omega * dt);
    const sin = Math.sin(omega * dt);
    s.value = s.target + decay * (x * cos + ((v + half * x) / omega) * sin);
    s.velocity = decay * (v * cos - ((half * v + s.stiffness * x) / omega) * sin);
  }
}

function tick(time) {
  frame = 0;
  const dt = Math.min(0.1, Math.max(0, (time - last) / 1000));
  last = time;
  for (const s of moving) {
    advance(s, dt);
    if (Math.abs(s.value - s.target) < 1e-4 && Math.abs(s.velocity) < 1e-3) {
      s.value = s.target;
      s.velocity = 0;
      moving.delete(s);
    }
    s.paint(s.value);
  }
  if (moving.size) frame = requestAnimationFrame(tick);
}

function prefersReducedMotion() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function createSpring(
  value,
  stiffness,
  damping,
  paint,
) {
  const s = { value, target: value, velocity: 0, stiffness, damping, paint };
  return {
    paint: () => paint(s.value),
    set(target, instant = false) {
      s.target = target;
      if (instant || document.hidden || prefersReducedMotion()) {
        s.value = target;
        s.velocity = 0;
        moving.delete(s);
        paint(target);
        return;
      }
      moving.add(s);
      if (!frame) {
        // Measure from the start of the current frame, so the next one
        // already shows a frame's worth of motion.
        last = Number(document.timeline?.currentTime ?? performance.now());
        frame = requestAnimationFrame(tick);
      }
    },
    tune(nextStiffness, nextDamping) {
      s.stiffness = nextStiffness;
      s.damping = nextDamping;
    },
    stop: () => {
      moving.delete(s);
    },
  };
}

LG['spring'] = { createSpring, prefersReducedMotion };
})();

(function () {
// ---- hold.js
/**
 * How long a touch rests on a control before it belongs to the control rather
 * than the page, as with UIScrollView's delay before its controls take a
 * touch. A quick swipe that starts on a control still scrolls the page; a
 * press held this long, or a drag already under way, keeps the touch.
 */
const HOLD = 150;

const held = (at, moved) => moved || performance.now() - at >= HOLD;

LG['hold'] = { HOLD, held };
})();

(function () {
// ---- cx.js
function cx(...names) {
  return names.filter(Boolean).join(" ");
}

LG['cx'] = { cx };
})();

(function () {
// ---- press.js
const { createSpring } = LG['spring'];
// A mouse press stays subtle.
const POINTER = { grow: 6, press: [417.6, 29.2], release: [230, 23.7] };
// A finger gets the iOS 26 glass button: it grows until its longer side is
// about 15pt bigger, and bounces back past its resting size on release.
const TOUCH = { grow: 15, press: [515, 27.3], release: [250, 11.8] };

/** Presses like a glass button: it swells, follows the drag, and springs back. */
function enhancePress(element) {
  const value = [1, 1, 0, 0];
  const paint = () => {
    element.style.scale = `${value[0]} ${value[1]}`;
    element.style.translate = `${value[2]}px ${value[3]}px`;
  };
  const springs = value.map((initial, index) =>
    createSpring(initial, ...POINTER.release, (next) => {
      value[index] = next;
      paint();
    }),
  );

  let pointer = null;

  const target = (next, [stiffness, damping]) => {
    springs.forEach((spring, index) => {
      spring.tune(stiffness, damping);
      spring.set(next[index] ?? 0);
    });
  };

  const track = (event) => {
    if (!pointer) return;
    const { box, feel } = pointer;
    element.style.setProperty("--lg-x", `${((event.clientX - box.left) / box.width) * 100}%`);
    element.style.setProperty("--lg-y", `${((event.clientY - box.top) / box.height) * 100}%`);

    const { width, height } = box;
    const base = 1 + feel.grow / Math.max(width, height);
    const aspect = width / height;
    const dx = (event.clientX - pointer.x) / aspect;
    const dy = event.clientY - pointer.y;
    const length = Math.hypot(dx, dy);
    if (!length) return target([base, base, 0, 0], feel.press);

    const nx = dx / length;
    const ny = dy / length;
    const rubber = 1 - 1 / (1 + length / height / (5 * aspect));
    const stretch = 1 + (6 / height) * rubber * Math.abs(Math.abs(nx) - Math.abs(ny));
    const horizontal = Math.abs(nx) > Math.abs(ny);
    target(
      [
        base * (horizontal ? stretch : 1 / stretch),
        base * (horizontal ? 1 / stretch : stretch),
        nx * 8 * rubber,
        ny * 8 * rubber,
      ],
      feel.press,
    );
  };

  const move = (event) => {
    if (event.pointerId === pointer?.id) track(event);
  };

  const end = (event) => {
    if (event && event.pointerId !== pointer?.id) return;
    const feel = pointer?.feel ?? POINTER;
    pointer = null;
    delete element.dataset.pressed;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    target([1, 1, 0, 0], feel.release);
  };

  const down = (event) => {
    if (!event.isPrimary || event.button !== 0 || pointer || element.matches(":disabled")) return;
    pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      box: element.getBoundingClientRect(),
      feel: event.pointerType === "mouse" ? POINTER : TOUCH,
    };
    // The tint lands at once; the motion rides the springs.
    element.dataset.pressed = "";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    track(event);
  };

  const reset = () => end();

  element.addEventListener("pointerdown", down);
  window.addEventListener("blur", reset);
  return () => {
    end();
    springs.forEach((spring) => spring.stop());
    element.removeEventListener("pointerdown", down);
    window.removeEventListener("blur", reset);
    delete element.dataset.pressed;
    element.style.removeProperty("scale");
    element.style.removeProperty("translate");
  };
}

LG['press'] = { enhancePress };
})();

(function () {
// ---- refraction.js
// Refraction model: https://kube.io/blog/liquid-glass-css-svg/

const SVG = "http://www.w3.org/2000/svg";

const lenses = new Map();
let defs;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function svg(name, attributes) {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function container() {
  if (defs?.isConnected) return defs;
  const root = svg("svg", { width: 0, height: 0, "aria-hidden": "true" });
  root.style.cssText = "position:absolute;pointer-events:none";
  defs = svg("defs", {}) ;
  root.append(defs);
  document.body.append(root);
  return defs;
}

function profile(bezel, thickness) {
  const samples = new Float32Array(128);
  let maximum = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = Math.max(0.001, i / (samples.length - 1));
    const surface = (1 - (1 - t) ** 4) ** 0.25;
    const incident = Math.atan((1 - t) ** 3 / surface ** 3);
    const refracted = Math.asin(Math.sin(incident) / 1.5);
    samples[i] = Math.tan(incident - refracted) * (thickness + surface * bezel);
    maximum = Math.max(maximum, samples[i]);
  }
  return { samples, maximum };
}

function maps(width, height, radius, selection, shape) {
  const density = Math.min(devicePixelRatio || 1, 2);
  const bezel = shape.bezel ?? clamp(Math.min(width, height) * 0.12, 4, 10);
  const thickness = shape.thickness ?? clamp(Math.min(width, height) * 0.2, 8, 24);
  const { samples, maximum } = profile(bezel, thickness);

  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * density);
  canvas.height = Math.ceil(height * density);
  const context = canvas.getContext("2d") ;
  const field = context.createImageData(canvas.width, canvas.height);
  const shine = context.createImageData(canvas.width, canvas.height);
  const magnify = shape.zoom > 1 ? context.createImageData(canvas.width, canvas.height) : undefined;
  const reach = Math.max(width, height) / 2;
  const direction = selection ? 1 : -1;

  // Past this distance from the edge both gaussians in the highlight are
  // already zero to the nearest byte, so they don't have to be evaluated.
  const band = bezel * 2.5;
  const inner = radius - band;

  // Hoisted out of the loop: canvas.width and ImageData.data are DOM getters,
  // and re-reading them per pixel was the bulk of the bake time.
  const columns = canvas.width;
  const rows = canvas.height;
  const fieldData = field.data;
  const shineData = shine.data;
  const magnifyData = magnify ? magnify.data : undefined;
  const halfWidth = width / 2 - radius;
  const halfHeight = height / 2 - radius;
  const lastSample = samples.length - 1;

  // The interior of the face neither bends the backdrop nor catches light, so
  // both maps start out at its flat value and only a bezel around the rim is
  // computed. Running the trig over the whole field made a single lens cost a
  // couple of hundred milliseconds, which stalled every morph that pre-bakes
  // one.
  const fieldFill = new Uint32Array(1);
  new Uint8Array(fieldFill.buffer).set([128, 128, 128, 255]);
  const shineFill = new Uint32Array(1);
  new Uint8Array(shineFill.buffer).set([255, 255, 255, 0]);
  new Uint32Array(fieldData.buffer).fill(fieldFill[0]);
  new Uint32Array(shineData.buffer).fill(shineFill[0]);

  const xLimit = halfWidth + inner;
  const leftEnd = Math.ceil(((width / 2 - xLimit) * columns) / width - 0.5) - 1;
  const rightStart = Math.floor(((width / 2 + xLimit) * columns) / width - 0.5) + 1;

  for (let y = 0; y < rows; y++) {
    const py = ((y + 0.5) * height) / rows - height / 2;
    const qy = Math.abs(py) - halfHeight;
    const rowStart = y * columns * 4;
    // Rows crossing the top or bottom bezel are walked end to end; the rest
    // only touch the two bands down the sides. Selection lenses ramp colour
    // across the whole face and a magnified one carries a gradient over all of
    // it, so those always walk every pixel.
    const wholeRow = selection || magnifyData !== undefined || qy > inner;
    for (let x = 0; x < columns; x++) {
      if (!wholeRow && x > leftEnd && x < rightStart) {
        if (rightStart >= columns) break;
        x = rightStart - 1;
        continue;
      }
      const px = ((x + 0.5) * width) / columns - width / 2;
      const qx = Math.abs(px) - halfWidth;
      const i = rowStart + x * 4;
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const length = Math.hypot(ox, oy);
      const distance = radius - (length + Math.min(Math.max(qx, qy), 0));
      const nx = length > 0 ? (ox / length) * Math.sign(px) : qx > qy ? Math.sign(px) : 0;
      const ny = length > 0 ? (oy / length) * Math.sign(py) : qx > qy ? 0 : Math.sign(py);

      let shift = 0;
      if (distance >= 0 && distance < bezel) {
        const sample = (distance / bezel) * lastSample;
        const lower = Math.floor(sample);
        const a = samples[lower];
        const b = samples[Math.min(lower + 1, lastSample)];
        shift = a + (b - a) * (sample - lower);
      }

      fieldData[i] = shift ? Math.round(127.5 + ((direction * nx * shift) / maximum) * 127.5) : 128;
      fieldData[i + 1] = shift ? Math.round(127.5 + ((direction * ny * shift) / maximum) * 127.5) : 128;
      fieldData[i + 2] = 128;
      fieldData[i + 3] = 255;

      const light = -(nx + ny) * Math.SQRT1_2;
      const glint = Math.max(light, 0) ** 3;
      const reflected = Math.max(-light, 0) ** 3;
      shineData[i] = shineData[i + 1] = shineData[i + 2] = 255;

      let alpha = 0;
      if (distance >= 0 && selection) {
        // Keep the same three highlight bands without allocating an array and
        // running map/spread for every pixel in the displacement image.
        const redBand = Math.exp(-(((distance - 0.18) / 0.22) ** 2));
        const greenBand = Math.exp(-(((distance - 0.42) / 0.22) ** 2));
        const blueBand = Math.exp(-(((distance - 0.66) / 0.22) ** 2));
        const peak = Math.max(redBand, greenBand, blueBand);
        alpha = peak * (0.06 + 0.8 * glint + 0.35 * reflected) * 0.85;
        shineData[i] = Math.round(255 * (0.65 + 0.35 * (peak ? redBand / peak : 0)));
        shineData[i + 1] = Math.round(255 * (0.65 + 0.35 * (peak ? greenBand / peak : 0)));
        shineData[i + 2] = Math.round(255 * (0.65 + 0.35 * (peak ? blueBand / peak : 0)));
      } else if (distance >= 0 && distance < band) {
        const rim = Math.exp(-(((distance - 0.4) / 0.38) ** 2));
        const bloom = Math.exp(-((distance / (bezel * 0.22)) ** 2));
        alpha = rim * (0.045 + 0.52 * glint + 0.2 * reflected) + bloom * 0.02 * glint;
      }
      shineData[i + 3] = Math.round(clamp(alpha, 0, 1) * 255);

      // A linear field: each point samples from closer to the centre, which
      // enlarges the whole face evenly.
      if (magnifyData) {
        magnifyData[i] = Math.round(127.5 - (px / reach) * 127.5);
        magnifyData[i + 1] = Math.round(127.5 - (py / reach) * 127.5);
        magnifyData[i + 2] = 128;
        magnifyData[i + 3] = 255;
      }
    }
  }

  context.putImageData(field, 0, 0);
  const displacement = canvas.toDataURL();
  context.putImageData(shine, 0, 0);
  const highlight = canvas.toDataURL();
  let zoom;
  if (magnify) {
    context.putImageData(magnify, 0, 0);
    zoom = { map: canvas.toDataURL(), scale: 2 * reach * (1 - 1 / shape.zoom) };
  }
  return { displacement, highlight, zoom, scale: maximum * 2 * shape.level };
}

// The filter only bends the rim. Blur and the rim highlight are applied in CSS,
// which Chromium positions correctly when it repaints part of the glass.
function lens(width, height, radius, selection, shape, cachedOnly = false) {
  const key = Object.values({ width, height, radius, selection, ...shape }).join("-");
  const cached = lenses.get(key);
  if (cached) return cached;
  // A caller that wants the material from its first frame — a morph about to
  // start — must not pay for a miss: baking one costs a frame's worth of work
  // and would delay the animation instead of decorating it.
  if (cachedOnly) return undefined;

  const { displacement, highlight, zoom, scale } = maps(width, height, radius, selection, shape);
  const id = `glisse-${lenses.size}`;
  const box = { x: 0, y: 0, width, height };
  const filter = svg("filter", {
    id,
    ...box,
    filterUnits: "userSpaceOnUse",
    primitiveUnits: "userSpaceOnUse",
    "color-interpolation-filters": "sRGB",
  });

  filter.append(svg("feImage", { href: displacement, ...box, preserveAspectRatio: "none", result: "field" }));

  if (selection) {
    const channels = [
      ["r", 1.035, "1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"],
      ["g", 1, "0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0"],
      ["b", 0.965, "0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0"],
    ];
    for (const [name, factor, values] of channels) {
      filter.append(
        svg("feDisplacementMap", {
          in: "SourceGraphic",
          in2: "field",
          scale: scale * factor,
          xChannelSelector: "R",
          yChannelSelector: "G",
          result: `${name}-ray`,
        }),
        svg("feColorMatrix", { in: `${name}-ray`, type: "matrix", values, result: name }),
      );
    }
    filter.append(
      svg("feComposite", { in: "r", in2: "g", operator: "arithmetic", k2: 1, k3: 1, result: "rg" }),
      svg("feComposite", { in: "rg", in2: "b", operator: "arithmetic", k2: 1, k3: 1 }),
    );
  } else {
    if (zoom) {
      filter.append(
        svg("feImage", { href: zoom.map, ...box, preserveAspectRatio: "none", result: "zoom" }),
        svg("feDisplacementMap", {
          in: "SourceGraphic",
          in2: "zoom",
          scale: zoom.scale,
          xChannelSelector: "R",
          yChannelSelector: "G",
          result: "magnified",
        }),
      );
    }
    filter.append(
      svg("feDisplacementMap", {
        in: zoom ? "magnified" : "SourceGraphic",
        in2: "field",
        scale,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: "bent",
      }),
      // The displacement samples the nearest pixel, which leaves stair-steps
      // where the rim bends hardest; a sub-pixel blur smooths them.
      svg("feGaussianBlur", { in: "bent", stdDeviation: 0.4, result: "displaced" }),
      svg("feColorMatrix", { in: "displaced", type: "saturate", values: 1.5, result: "face" }),
    );
    // Along the rim highlight, show the bent backdrop far more saturated, so
    // strong edges break into colour where they cross it.
    if (shape.saturation > 1) {
      const mask = svg("feComponentTransfer", { in: "shine", result: "mask" });
      mask.append(svg("feFuncA", { type: "linear", slope: 1.8 }));
      filter.append(
        svg("feColorMatrix", { in: "displaced", type: "saturate", values: shape.saturation, result: "vivid" }),
        svg("feImage", { href: highlight, ...box, preserveAspectRatio: "none", result: "shine" }),
        mask,
        svg("feComposite", { in: "vivid", in2: "mask", operator: "in", result: "edge" }),
        svg("feBlend", { in: "edge", in2: "face", mode: "normal" }),
      );
    }
  }
  container().append(filter);

  const result = { filter: `url("#${id}")`, rim: `url("${highlight}")` };
  lenses.set(key, result);
  if (lenses.size > 200) lenses.clear();
  return result;
}

function fit(element, selection, filtered, cachedOnly = false) {
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  if (!width || !height) return;
  const style = getComputedStyle(element);
  const corner = style.borderTopLeftRadius;
  const radius = Math.min(
    width / 2,
    height / 2,
    corner.endsWith("%") ? (Math.min(width, height) * parseFloat(corner)) / 100 : parseFloat(corner),
  );
  const length = (name) => {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : undefined;
  };
  const shape = {
    bezel: length("--lg-bezel"),
    thickness: length("--lg-thickness"),
    level: length("--lg-refraction") ?? 1,
    zoom: Math.max(1, length("--lg-zoom") ?? 1),
    saturation: Math.max(1, length("--lg-rim-saturation") ?? 1),
  };
  const result = lens(width, height, radius, selection, shape, cachedOnly);
  if (!result) return;
  if (filtered) element.style.setProperty("--lg-filter", result.filter);
  element.style.setProperty("--lg-rim", result.rim);
}

function whenIdle(callback) {
  if ("requestIdleCallback" in window) {
    const handle = requestIdleCallback(callback, { timeout: 500 });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(callback, 50);
  return () => clearTimeout(handle);
}

/** Only Chromium applies SVG filters to the live backdrop. */
const refractsBackdrop = () => /Chrom(?:e|ium)\//.test(navigator.userAgent);

// Refits the lens whenever the element changes size. Unfiltered, it sets only
// the rim highlight: the nearest Safari and Firefox come to refraction over
// content they have no copy of.
// The shape variables the lens is built from; changing any of them means the
// maps have to be rebuilt.
const SHAPE = ["--lg-bezel", "--lg-thickness", "--lg-refraction", "--lg-zoom", "--lg-rim-saturation"];

// Every copy-backdrop layer shares one animation loop, rather than running a
// loop of its own: one rAF drives all of them.
const layers = new Set();
let layerFrame = 0;
function pump() {
  layerFrame = 0;
  for (const layer of layers) {
    layer.restyle();
    layer.animate();
    layer.align();
  }
  if (layers.size) layerFrame = requestAnimationFrame(pump);
}

function refract(element, selection, filtered) {
  let cancel;
  let seen;
  const shape = () => {
    const style = getComputedStyle(element);
    return SHAPE.map((name) => style.getPropertyValue(name)).join("|");
  };
  const bake = (options) => {
    cancel?.();
    fit(element, selection, filtered, options?.cachedOnly);
  };
  // Exposed so a morph can bake the lens synchronously before it starts.
  element.refitGlass = bake;
  const schedule = () => {
    // A morph owns the box: the lens stays frozen at the size it was baked
    // at and refits once, when the element lands. Rebuilding the displacement
    // map on every morph frame (a fresh PNG + filter id each time) was what
    // glitched the menu-open animation.
    if (element.hasAttribute("data-morph")) return;
    cancel?.();
    cancel = whenIdle(() => {
      // A morph may have started while this was queued; baking now would freeze
      // the lens at a size the box is already leaving.
      if (element.hasAttribute("data-morph")) return;
      fit(element, selection, filtered);
    });
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(element);
  // The shape variables are read when the lens is fitted, so a change to any
  // of them (this element's own style, or the root's) refits it.
  const style = new MutationObserver((records) => {
    if (records.some((record) => record.attributeName === "data-morph")) {
      if (element.hasAttribute("data-morph")) return;
      seen = shape();
      schedule();
      return;
    }
    const next = shape();
    if (next === seen) return;
    seen = next;
    schedule();
  });
  style.observe(element, { attributes: true, attributeFilter: ["style", "data-morph"] });
  style.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  seen = shape();
  return () => {
    cancel?.();
    observer.disconnect();
    style.disconnect();
    delete element.refitGlass;
    element.style.removeProperty("--lg-filter");
    element.style.removeProperty("--lg-rim");
  };
}

const MARK = "data-glisse-backdrop";

// The part of an element that can be seen, cut down by every ancestor that
// clips its overflow (a large image inside a small scroller shows only the scroller).
function visibleBox(element) {
  let { left, top, right, bottom } = element.getBoundingClientRect();
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (!/hidden|clip|auto|scroll/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)) continue;
    const clip = node.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

/** The marked content behind the glass: the closest one whose visible part it overlaps. */
function findBackdrop(element) {
  const box = element.getBoundingClientRect();
  const behind = (candidate) => {
    if (candidate.contains(element) || element.contains(candidate)) return false;
    const other = visibleBox(candidate);
    return other.left < box.right && other.right > box.left && other.top < box.bottom && other.bottom > box.top;
  };
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const found = [...node.querySelectorAll (`[${MARK}]`)].find(behind);
    if (found) return found;
  }
  return null;
}

// A copy never animates on its own (it follows the original instead), and its
// root is placed by the layer rather than where the original sits.
const STILL = /^(transition|animation|view-transition)/;
const PLACED = {
  position: "absolute",
  top: "0px",
  left: "0px",
  right: "auto",
  bottom: "auto",
  "margin-top": "0px",
  "margin-right": "0px",
  "margin-bottom": "0px",
  "margin-left": "0px",
  transform: "none",
  translate: "none",
  scale: "none",
  rotate: "none",
};

const kebab = (name ) => (name.startsWith("--") ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));

// Writes an element's computed style onto its copy: every property, or only
// the named ones.
function inline(original, copy, root, names) {
  const computed = getComputedStyle(original);
  const write = (name) => {
    if (STILL.test(name) || (root && (name in PLACED || name === "width" || name === "height"))) return;
    const value = computed.getPropertyValue(name);
    if (copy.style.getPropertyValue(name) !== value) copy.style.setProperty(name, value);
  };
  if (names) for (const name of names) write(name);
  else for (let i = 0; i < computed.length; i++) write(computed[i]);
  if (!root) return;
  for (const [name, value] of Object.entries(PLACED)) copy.style.setProperty(name, value);
  copy.style.width = `${original.offsetWidth}px`;
  copy.style.height = `${original.offsetHeight}px`;
}

// A deep copy that renders like the original wherever it's placed: each
// element carries its computed style inline, minus anything that would animate
// it or tie it to the original.
function copyOf(source) {
  const root = source.cloneNode(true);
  const originals = [source, ...source.querySelectorAll("*")];
  const copies = [root, ...root.querySelectorAll ("*")];
  const pairs = new Map();
  originals.forEach((original, index) => {
    const copy = copies[index];
    if (!copy) return;
    pairs.set(original, copy);
    copy.removeAttribute("id");
    // Detached, a lazy image would never load.
    if (copy instanceof HTMLImageElement) copy.loading = "eager";
    copy.style.transition = copy.style.animation = "none";
    copy.style.setProperty("view-transition-name", "none");
    inline(original, copy, original === source);
  });
  root.removeAttribute(MARK);
  return { root, pairs };
}

const TIMING = new Set(["offset", "computedOffset", "easing", "composite"]);

// The properties that each running transition or animation in the original
// is changing, by element.
function animating(source) {
  const found = new Map();
  if (typeof source.getAnimations !== "function") return found;
  for (const animation of source.getAnimations({ subtree: true })) {
    const effect = animation.effect;
    if (!effect?.target || effect.pseudoElement) continue;
    const names = found.get(effect.target) ?? new Set();
    if ("transitionProperty" in animation) names.add(String(animation.transitionProperty));
    else
      for (const keyframe of effect.getKeyframes())
        for (const key of Object.keys(keyframe)) if (!TIMING.has(key)) names.add(kebab(key));
    found.set(effect.target, names);
  }
  return found;
}

const SOURCE = new Set(["src", "srcset", "sizes"]);

// Where the live backdrop can't be filtered, a copy of the marked content is
// filtered instead, in a layer laid just behind the glass and matched to its
// box. The glass then paints its tint, rim and shadows over it, as it would
// over the live backdrop.
function copyBackdrop(element, source) {
  const layer = document.createElement("div");
  const frame = document.createElement("div");
  layer.className = "lg-glass-copy";
  layer.setAttribute("aria-hidden", "true");
  layer.setAttribute("inert", "");
  layer.append(frame);
  element.before(layer);
  element.setAttribute("data-copy", "");

  // The layer is a sibling, so it copies the glass's filter, shape and
  // opacity rather than inheriting them. Checked every frame so transitions
  // on the glass carry over.
  const style = getComputedStyle(element);
  let styled = "";
  const restyle = () => {
    const blur = style.getPropertyValue("--lg-blur").trim() || "3px";
    const filter = style.getPropertyValue("--lg-filter").trim() || "saturate(1.5)";
    const next = [`blur(${blur}) ${filter}`, style.borderRadius, style.opacity, style.visibility];
    if (next.join("|") === styled) return;
    styled = next.join("|");
    layer.style.filter = next[0];
    layer.style.borderRadius = next[1];
    layer.style.clipPath = `inset(0 round ${next[1]})`;
    layer.style.opacity = next[2];
    layer.style.visibility = next[3];
  };

  let placed = "";
  let shift = { x: 0, y: 0 };
  const align = () => {
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (!width || !height || !source.offsetWidth || !source.offsetHeight) {
      layer.style.display = "none";
      return;
    }
    layer.style.display = "";
    const box = element.getBoundingClientRect();
    const from = source.getBoundingClientRect();
    const at = layer.getBoundingClientRect();
    const sx = box.width / width;
    const sy = box.height / height;
    // The layer's untransformed origin, recovered from where it sits now.
    const x = box.left - (at.left - shift.x);
    const y = box.top - (at.top - shift.y);
    const next = [
      width,
      height,
      `translate(${x}px, ${y}px) scale(${sx}, ${sy})`,
      `translate(${(from.left - box.left) / sx}px, ${(from.top - box.top) / sy}px) scale(${
        from.width / source.offsetWidth / sx
      }, ${from.height / source.offsetHeight / sy})`,
    ].join("|");
    if (next === placed) return;
    placed = next;
    shift = { x, y };
    layer.style.width = `${width}px`;
    layer.style.height = `${height}px`;
    layer.style.transform = `translate(${x}px, ${y}px) scale(${sx}, ${sy})`;
    frame.style.transform = next.split("|")[3] ;
  };

  let copy = copyOf(source);
  frame.append(copy.root);
  let stopped = false;

  // Restyles the copy in place, for anything that changes how the original
  // looks without changing what it holds.
  const follow = () => {
    for (const [original, target] of copy.pairs) inline(original, target, original === source);
    placed = "";
    align();
  };

  // Takes a new copy when the original's content changes, keeping the old one
  // up until the new one's images can paint.
  let refresh = 0;
  let version = 0;
  const recopy = () => {
    refresh = 0;
    const next = copyOf(source);
    const id = ++version;
    const images = [...next.root.querySelectorAll("img")];
    if (next.root instanceof HTMLImageElement) images.push(next.root);
    void Promise.all(
      images.map((image) => (typeof image.decode === "function" ? image.decode().catch(() => undefined) : undefined)),
    ).then(() => {
      if (stopped || id !== version) return;
      frame.replaceChildren(next.root);
      copy = next;
      placed = "";
      align();
    });
  };
  const schedule = () => {
    refresh ||= requestAnimationFrame(recopy);
  };

  // Transitions and animations in the original play in the copy too: each
  // frame, whatever they're changing is copied across, and once more after
  // they finish so the copy settles where the original does.
  let moving = new Map();
  const animate = () => {
    const now = animating(source);
    for (const [original, names] of new Map([...moving, ...now])) {
      const target = copy.pairs.get(original);
      if (target) inline(original, target, original === source, names);
    }
    moving = now;
  };

  // Moving or restyling the glass realigns before the frame is drawn, so the
  // copy never trails it. Scrolls and resizes realign as they happen, and a
  // per-frame check catches anything else that moves either one.
  const moved = new MutationObserver(() => {
    restyle();
    align();
  });
  moved.observe(element, { attributes: true, attributeFilter: ["style", "class", "disabled"] });
  const changed = new MutationObserver((records) => {
    let content = false;
    for (const record of records) {
      const name = record.attributeName;
      if (record.type !== "attributes" || SOURCE.has(name )) {
        content = true;
        continue;
      }
      const target = copy.pairs.get(record.target);
      if (!target || name === "id" || name === "style" || name === MARK) continue;
      const value = (record.target).getAttribute(name);
      if (value === null) target.removeAttribute(name);
      else target.setAttribute(name, value);
    }
    if (content) schedule();
    follow();
  });
  changed.observe(source, { attributes: true, childList: true, characterData: true, subtree: true });
  // A theme or state set further up, such as data-theme on the page, restyles
  // the original without touching it.
  const context = new MutationObserver(follow);
  for (let node = source.parentElement; node; node = node.parentElement) context.observe(node, { attributes: true });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", follow);
  const resized = new ResizeObserver(follow);
  resized.observe(source);
  source.addEventListener("load", follow, true);
  source.addEventListener("transitionend", follow);
  document.addEventListener("scroll", align, { capture: true, passive: true });
  window.addEventListener("resize", align);
  restyle();
  align();
  const ticker = { restyle, animate, align };
  layers.add(ticker);
  if (!layerFrame) layerFrame = requestAnimationFrame(pump);

  return () => {
    stopped = true;
    layers.delete(ticker);
    cancelAnimationFrame(refresh);
    moved.disconnect();
    changed.disconnect();
    context.disconnect();
    resized.disconnect();
    scheme.removeEventListener("change", follow);
    source.removeEventListener("load", follow, true);
    source.removeEventListener("transitionend", follow);
    document.removeEventListener("scroll", align, { capture: true });
    window.removeEventListener("resize", align);
    layer.remove();
    element.removeAttribute("data-copy");
  };
}

/**
 * Refracts what's behind the element. Chromium filters the live backdrop.
 * Safari and Firefox filter a copy of content marked `data-glisse-backdrop`
 * nearby, and otherwise keep the blur with the rim highlight.
 */
function attachRefraction(element, selection = false) {
  if (refractsBackdrop()) return refract(element, selection, true);
  const source = selection ? null : findBackdrop(element);
  if (!source) return refract(element, selection, false);
  const stop = copyBackdrop(element, source);
  const unfit = refract(element, selection, true);
  return () => {
    unfit();
    stop();
  };
}

function refitGlass(element, options) {
  element.refitGlass?.(options);
}

LG['refraction'] = { attachRefraction, refractsBackdrop, refitGlass };
})();

(function () {
// ---- glass.js
const { attachRefraction } = LG['refraction'];
const done = new WeakSet();

/**
 * Attaches the lens engine to an element that already carries the glass styles
 * (`.lg-glass`). Mark an element `data-refraction="selection"` for the tab
 * bar's dispersion variant.
 */
function enhanceGlass(element) {
  if (done.has(element)) return;
  done.add(element);
  const detach = attachRefraction(element, element.dataset.refraction === "selection");
  element.detachGlass = detach;
}

LG['glass'] = { enhanceGlass };
})();

(function () {
// ---- button.js
const { enhancePress } = LG['press'];
const done = new WeakSet();

/**
 * Enhances a real `<button class="lg-glass lg-button">`. Give it an icon by
 * putting an `<svg data-icon>` (or any `[data-icon]`) inside; `data-icon`
 * becomes `only` when there is no label. `data-variant`, `data-destructive`
 * and `data-tint` are read straight from the markup by the stylesheet.
 */
function enhanceButton(element) {
  if (done.has(element)) return;
  done.add(element);
  // As React's Button does: default to a non-submitting button, but never
  // override an explicit `type` the markup asked for.
  if (!element.hasAttribute("type")) element.type = "button";

  if (!element.hasAttribute("data-icon")) {
    const icon = element.querySelector("[data-icon]");
    if (icon) {
      const labelled = [...element.childNodes].some(
        (node) =>
          (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) ||
          (node.nodeType === Node.ELEMENT_NODE && node !== icon),
      );
      element.setAttribute("data-icon", labelled ? "" : "only");
    }
  }

  element.detachPress = enhancePress(element);
}

LG['button'] = { enhanceButton };
})();

(function () {
// ---- input.js
const done = new WeakSet();

const CLEAR = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden><path d="m4.5 4.5 7 7m0-7-7 7"/></svg>`;

/**
 * Enhances `<div class="lg-glass lg-input">` with an `<input>` inside. Put the
 * icon in `<span class="lg-input-icon">`. A `type="search"` input gets the
 * clear button while it has a value, as `SearchField` does.
 */
function enhanceInput(element) {
  if (done.has(element)) return;
  done.add(element);
  const input = element.querySelector("input");
  if (!input) return;

  // Anywhere on the glass focuses the field, not just the text itself.
  const focus = (event) => {
    if (event.target !== input) input.focus();
  };
  element.addEventListener("pointerdown", focus);

  let clear = null;
  const make = () => {
    clear = document.createElement("button");
    clear.type = "button";
    clear.className = "lg-input-clear";
    clear.setAttribute("aria-label", "Clear");
    clear.innerHTML = CLEAR;
    clear.addEventListener("pointerdown", (event) => event.preventDefault());
    clear.addEventListener("click", () => {
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.focus();
    });
  };

  const sync = () => {
    const wanted = input.type === "search" && input.value !== "" && !input.disabled;
    if (wanted && !clear) {
      make();
      element.append(clear);
    } else if (!wanted && clear) {
      clear.remove();
      clear = null;
    }
  };

  input.addEventListener("input", sync);
  input.addEventListener("change", sync);
  sync();

  return () => {
    element.removeEventListener("pointerdown", focus);
    input.removeEventListener("input", sync);
    input.removeEventListener("change", sync);
    clear?.remove();
    clear = null;
  };
}

LG['input'] = { enhanceInput };
})();

(function () {
// ---- menu.js
const { enhanceButton } = LG['button'];
const { enhancePress } = LG['press'];
const { createSpring } = LG['spring'];
const { enhanceGlass } = LG['glass'];
const { refitGlass } = LG['refraction'];
const done = new WeakSet();
const clamp = (value) => Math.min(1, Math.max(0, value));
const resistance = (value) => Math.sign(value) * 7 * (1 - Math.exp((-Math.abs(value) * 0.12) / 7));

/**
 * Enhances `<div class="lg-menu">`: the first `.lg-button` inside is the
 * trigger, every other child is an item (`.lg-menu-separator` or an `hr`
 * separates groups). Items are real buttons, so their own click listeners run;
 * the menu adds the iOS glass morph, the sliding plate, drag and keyboard.
 * Give the menu an `aria-label`; `data-align="start"` lines the card up with
 * the trigger's leading edge instead of its trailing one.
 */
function enhanceMenu(element) {
  if (done.has(element)) return;
  done.add(element);
  const trigger = element.querySelector(".lg-button, [data-menu-trigger]");
  if (!trigger) return;

  const label = element.getAttribute("aria-label") ?? "Menu";
  const items = [...element.children].filter((child) => child !== trigger && !child.matches(".lg-menu-card"));
  for (const item of items) {
    if (item.matches("hr, .lg-menu-separator")) {
      item.classList.add("lg-menu-separator");
      item.setAttribute("role", "separator");
      item.setAttribute("aria-hidden", "");
    }
  }

  enhanceButton(trigger);
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  if (!trigger.hasAttribute("aria-label")) trigger.setAttribute("aria-label", label);

  let phase = "closed";
  let card = null;
  let instance = null;

  const teardown = () => {
    instance?.destroy();
    instance = null;
    card?.remove();
    card = null;
    trigger.style.opacity = "";
    trigger.setAttribute("aria-expanded", "false");
    delete element.dataset.lifted;
    phase = "closed";
  };

  const setPhase = (next) => {
    if (phase === next) return;
    phase = next;
    if (next === "open") instance?.morph.set(1);
    if (next === "leaving") instance?.morph.set(0);
    if (next === "closed") teardown();
  };

  const leave = (restoreFocus = true) => {
    setPhase("leaving");
    if (restoreFocus) trigger.focus({ preventScroll: true });
  };

  const build = () => {
    card = document.createElement("div");
    card.className = "lg-menu-card";
    card.setAttribute("role", "menu");
    card.setAttribute("aria-label", label);
    card.dataset.align = element.dataset.align === "start" ? "start" : "end";
    // A multi-select menu stays open while its options are toggled, as a
    // filter menu does; a normal menu closes on the choice.
    if (element.hasAttribute("data-multi")) card.dataset.multi = "";

    const surface = document.createElement("span");
    // The surface is a glass element too, so it gets the library's rim map and
    // displacement lens rather than a plain tinted rectangle.
    surface.className = "lg-menu-surface lg-glass";
    surface.setAttribute("aria-hidden", "");

    const glyph = document.createElement("span");
    glyph.className = "lg-menu-glyph";
    glyph.setAttribute("aria-hidden", "");
    glyph.innerHTML = trigger.innerHTML;
    // The copy is decoration only: its ids would collide with the trigger's.
    glyph.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));

    const content = document.createElement("div");
    content.className = "lg-menu-content";
    content.setAttribute("role", "none");
    const plate = document.createElement("span");
    plate.className = "lg-menu-plate";
    plate.setAttribute("aria-hidden", "");
    content.append(plate);

    items.forEach((item, index) => {
      if (item.matches("hr, .lg-menu-separator")) {
        item.classList.add("lg-menu-separator");
        item.setAttribute("role", "separator");
        content.append(item);
        return;
      }
      item.classList.add("lg-menu-item");
      item.setAttribute("role", "menuitem");
      // Rows are glass buttons too: they swell, follow the finger and spring
      // back like the trigger, with the tint coming from the pressed state.
      if (!item.detachPress) item.detachPress = enhancePress(item);
      item.dataset.index = String(index);
      content.append(item);
    });

    card.append(surface, glyph, content);
    element.append(card);
    trigger.setAttribute("aria-expanded", "true");
    element.dataset.lifted = "";
    // One spring owns the open (Apple's choreography from the Landmarks
    // sample): freeze the lens at the card's final box for the whole flight.
    // The morph only stretches the baked map; refitting it every frame meant a
    // fresh PNG + filter id per frame, which was the visible glitch on open.
    // Reopening a menu hits the lens cache, so baking here costs milliseconds
    // and gives the flight its glass from the first frame. A first open would
    // cost a frame's worth of work and stall the start, so that bake is left
    // to the frame the morph lands on.
    enhanceGlass(surface);
    surface.dataset.morph = "";
    refitGlass(surface, { cachedOnly: true });

    instance = attach(card, { trigger, content, surface, glyph, plate, items, leave, done: () => setPhase("closed") });
    card.dataset.phase = "open";
    phase = "open";
    instance.morph.set(1);
  };

  trigger.addEventListener("click", () => {
    if (phase === "open") setPhase("leaving");
    else if (phase === "closed") build();
  });

  element.__lgMenu = {
    open: () => {
      if (phase === "closed") build();
    },
    close: leave,
  };
}

/** The behaviour of one open menu: morph, plate, drag, keyboard, dismissal. */
function attach(card, { trigger, content, surface, glyph, plate, items, leave, done }) {
  // As on iOS, the glass grows out of the trigger while the items scale up
  // from its centre and come into focus. Closing runs it back.
  const from = { width: trigger.offsetWidth, height: trigger.offsetHeight };
  const to = { width: card.offsetWidth, height: card.offsetHeight };
  const radius = parseFloat(getComputedStyle(surface).borderTopLeftRadius);
  const trailing = card.dataset.align !== "start";
  const origin = { x: trailing ? to.width - from.width / 2 : from.width / 2, y: from.height / 2 };
  content.style.transformOrigin = `${origin.x}px ${origin.y}px`;
  glyph.style.width = `${from.width}px`;
  glyph.style.height = `${from.height}px`;

  let leaving = false;
  // Shared feel: the card opens and closes with the panel in glass/styles.css.
  const shape = createSpring(0, 1400, 150, (value) => {
    const t = clamp(value);
    const settled = t === 1;
    const width = from.width + (to.width - from.width) * t;
    const height = from.height + (to.height - from.height) * t;
    const scale = 0.5 + 0.5 * t;
    // The items stay inside the glass: clip them to its rect, mapped back
    // through their own scale.
    const local = (edge, centre) => centre + (edge - centre) / scale;
    const left = local(trailing ? to.width - width : 0, origin.x);
    const right = local(trailing ? to.width : width, origin.x);
    const bottom = local(height, origin.y);
    const top = local(0, origin.y);    // The lens is frozen while the box is in flight and bakes once more the
    // frame it lands — same size as the pre-bake, so it's a cache hit: no
    // repaint, no pop.
    if (settled) {
      if (surface.hasAttribute("data-morph")) delete surface.dataset.morph;
    } else if (!surface.hasAttribute("data-morph")) {
      surface.dataset.morph = "";
    }
    surface.style.width = settled ? "" : `${width}px`;
    surface.style.height = settled ? "" : `${height}px`;
    surface.style.opacity = String(clamp(t / 0.2));
    trigger.style.opacity = t === 0 ? "" : String(1 - clamp(t / 0.2));
    // The trigger's icon rides the glass towards its centre, swelling and
    // blurring away as the items arrive.
    const drift = 0.3 * t;
    const dx = ((trailing ? to.width - width / 2 : width / 2) - origin.x) * drift;
    const dy = (height / 2 - origin.y) * drift;
    glyph.style.opacity = String(1 - clamp(t / 0.45));
    glyph.style.transform = `translate(${dx}px, ${dy}px) scale(${1 + 0.6 * t})`;
    glyph.style.filter = `blur(${8 * t}px)`;
    content.style.opacity = String(leaving ? clamp((t - 0.55) / 0.45) : clamp((t - 0.15) / 0.6));
    content.style.transform = settled ? "" : `scale(${scale})`;
    content.style.filter = settled ? "" : `blur(${4 * (1 - t)}px)`;
    content.style.clipPath = settled
      ? ""
      : `inset(${top}px ${to.width - right}px ${to.height - bottom}px ${left}px round ${radius / scale}px)`;
    if (leaving && value === 0) done();
  });

  const morph = {
    ...shape,
    set(target, instant) {
      leaving = target === 0;
      if (leaving) shape.tune(1600, 160);
      else shape.tune(1400, 150);
      shape.set(target, instant);
    },
  };
  shape.paint();

  const rows = () => [...card.querySelectorAll(".lg-menu-item:not(:disabled)")];
  rows()[0]?.focus({ preventScroll: true });

  const offset = { scale: 1, x: 0, y: 0 };
  const paint = () => {
    card.style.scale = String(offset.scale);
    card.style.translate = `${offset.x}px ${offset.y}px`;
  };
  const scale = createSpring(1, 1400, 150, (value) => {
    offset.scale = value;
    paint();
  });
  const x = createSpring(0, 1400, 150, (value) => {
    offset.x = value;
    paint();
  });
  const y = createSpring(0, 1400, 150, (value) => {
    offset.y = value;
    paint();
  });

  let gesture = null;
  let current = null;
  let suppressClickUntil = 0;

  // The plate slides between rows for a drag and for a hovering mouse alike.
  const highlight = (row) => {
    if (current === row) return;
    const first = !current;
    current = row;
    if (!row) {
      delete card.dataset.scrubbing;
      plate.style.opacity = "0";
      return;
    }
    card.dataset.scrubbing = "";
    plate.style.width = `${row.offsetWidth}px`;
    plate.style.height = `${row.offsetHeight}px`;
    // The first row lights up in place and at once, taking over from the
    // row's own hover background without a gap; later rows slide to it.
    if (first) plate.style.transition = "none";
    plate.style.transform = `translate(${row.offsetLeft}px, ${row.offsetTop}px)`;
    plate.style.opacity = "1";
    if (first) {
      void plate.offsetWidth;
      plate.style.transition = "";
    }
  };

  const rowAt = (clientX, clientY) => {
    const row = document.elementFromPoint(clientX, clientY)?.closest(".lg-menu-item");
    return row && !row.disabled && card.contains(row) ? row : null;
  };

  const down = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
    card.setPointerCapture(event.pointerId);
    scale.set(1 + 5 / Math.max(card.offsetWidth, card.offsetHeight, 200));
    card.dataset.pressed = "";
    highlight(rowAt(event.clientX, event.clientY));
  };

  const move = (event) => {
    if (!gesture) {
      // Crossing a separator keeps the plate on the last row, so it slides
      // across the gap to the next one instead of fading out and reappearing.
      const row = event.pointerType === "mouse" ? rowAt(event.clientX, event.clientY) : null;
      if (row) highlight(row);
      return;
    }
    if (event.pointerId !== gesture.id) return;
    highlight(rowAt(event.clientX, event.clientY));
    x.set(resistance(event.clientX - gesture.x), true);
    y.set(resistance(event.clientY - gesture.y), true);
  };

  const end = (event) => {
    if (event.pointerId !== gesture?.id) return;
    const chosen = event.type === "pointerup" ? rowAt(event.clientX, event.clientY) : null;
    highlight(null);
    gesture = null;
    scale.set(1);
    delete card.dataset.pressed;
    x.set(0);
    y.set(0);
    suppressClickUntil = performance.now() + 500;
    chosen?.click();
  };

  const out = (event) => {
    if (!gesture && event.pointerType === "mouse") highlight(null);
  };

  const click = (event) => {
    const row = event.target.closest?.(".lg-menu-item");
    if (!row || (event.detail !== 0 && performance.now() < suppressClickUntil)) return;
    const item = items[Number(row.dataset.index)];
    if (!item || item.matches("hr, .lg-menu-separator")) return;
    row.dispatchEvent(new CustomEvent("select", { bubbles: true, detail: { item, index: Number(row.dataset.index) } }));
    if (!card.hasAttribute("data-multi")) leave(true);
  };

  const key = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      leave(true);
    } else if (event.key === "Tab") {
      leave(false);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      if (!gesture) highlight(null);
      const list = rows();
      const index = list.indexOf(document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? list.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    }
  };

  const outside = (event) => {
    const target = event.target;
    if (!card.contains(target) && !trigger.contains(target)) leave(false);
  };

  card.addEventListener("pointerdown", down);
  card.addEventListener("pointermove", move);
  card.addEventListener("pointerleave", out);
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
  card.addEventListener("lostpointercapture", end);
  card.addEventListener("click", click);
  card.addEventListener("keydown", key);
  document.addEventListener("pointerdown", outside, true);

  return {
    morph,
    destroy() {
      surface.detachGlass?.();
      [shape, scale, x, y].forEach((spring) => spring.stop());
      card.removeEventListener("pointerdown", down);
      card.removeEventListener("pointermove", move);
      card.removeEventListener("pointerleave", out);
      card.removeEventListener("pointerup", end);
      card.removeEventListener("pointercancel", end);
      card.removeEventListener("lostpointercapture", end);
      card.removeEventListener("click", click);
      card.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside, true);
    },
  };
}

LG['menu'] = { enhanceMenu };
})();

(function () {
// ---- slider.js
const { createSpring } = LG['spring'];
const done = new WeakSet();

/**
 * Enhances `<div class="lg-slider">` with a native `<input type="range">`
 * inside. The native input keeps the touch, the keyboard and the events; the
 * glass track and thumb are drawn behind it.
 */
function enhanceSlider(element) {
  if (done.has(element)) return;
  done.add(element);
  const input = element.querySelector('input[type="range"]');
  if (!input) return;

  if (!element.querySelector(".lg-slider-track")) {
    const track = document.createElement("span");
    track.className = "lg-slider-track";
    track.setAttribute("aria-hidden", "");
    const fill = document.createElement("span");
    fill.className = "lg-slider-fill";
    track.append(fill);

    const thumb = document.createElement("span");
    thumb.className = "lg-slider-thumb";
    thumb.setAttribute("aria-hidden", "");
    const face = document.createElement("span");
    face.className = "lg-thumb-face";
    thumb.append(face);

    input.before(track, thumb);
  }

  const thumb = element.querySelector(".lg-slider-thumb");
  const face = element.querySelector(".lg-thumb-face");

  const progress = () => {
    const min = Number(input.min) || 0;
    const max = input.max === "" ? 100 : Number(input.max);
    return max > min ? Math.min(1, Math.max(0, (input.valueAsNumber - min) / (max - min))) : 0;
  };
  const paint = () => element.style.setProperty("--lg-progress", String(progress()));
  input.addEventListener("input", paint);
  paint();

  const lift = createSpring(0, 2000, 80, (amount) => {
    thumb.style.scale = String(0.6 + 0.4 * amount);
    face.style.opacity = String(1 - 0.85 * Math.min(1, Math.max(0, amount)));
  });

  const hold = () => {
    if (!input.disabled) lift.set(1);
  };
  const release = () => lift.set(0);
  const ends = ["pointerup", "pointercancel", "lostpointercapture", "blur"];

  input.addEventListener("pointerdown", hold);
  ends.forEach((type) => input.addEventListener(type, release));
  window.addEventListener("pointerup", release);
  return () => {
    lift.stop();
    input.removeEventListener("input", paint);
    input.removeEventListener("pointerdown", hold);
    ends.forEach((type) => input.removeEventListener(type, release));
    window.removeEventListener("pointerup", release);
  };
}

LG['slider'] = { enhanceSlider };
})();

(function () {
// ---- switch.js
const { held } = LG['hold'];
const { createSpring } = LG['spring'];
const done = new WeakSet();

// How far the thumb travels across the 60px track.
const TRAVEL = 57.9 * 0.375;
const unit = (value) => Math.min(1, Math.max(0, value));

/**
 * Enhances a `<button class="lg-switch">`. `checked` is a property; toggling it
 * fires `input` and `change` events, and the switch animates with springs, the
 * way the iOS one does. A drag lands where it is let go; a tap only counts on
 * the switch itself. A quick swipe starting on it still scrolls the page.
 */
function enhanceSwitch(element) {
  if (done.has(element)) return;
  done.add(element);

  if (element.tagName === "BUTTON" && !element.hasAttribute("type")) element.type = "button";
  if (!element.hasAttribute("role")) element.setAttribute("role", "switch");
  if (!element.hasAttribute("aria-checked")) {
    element.setAttribute("aria-checked", element.hasAttribute("checked") ? "true" : "false");
  }
  element.removeAttribute("checked");

  if (!element.querySelector(".lg-switch-fill")) {
    const fill = document.createElement("span");
    fill.className = "lg-switch-fill";
    fill.setAttribute("aria-hidden", "");

    const thumb = document.createElement("span");
    thumb.className = "lg-switch-thumb";
    thumb.setAttribute("aria-hidden", "");
    const face = document.createElement("span");
    face.className = "lg-thumb-face";
    thumb.append(face);

    element.append(fill, thumb);
  }

  const fill = element.querySelector(".lg-switch-fill");
  const thumb = element.querySelector(".lg-switch-thumb");
  const face = element.querySelector(".lg-thumb-face");

  let x = 0;
  let scale = 0.65;
  const paint = () => {
    thumb.style.transform = `translate(${x}px, -50%) scale(${scale})`;
  };

  const isChecked = () => element.getAttribute("aria-checked") === "true";
  const initial = isChecked() ? 1 : 0;

  const position = createSpring(initial, 1000, 80, (value) => {
    x = value * TRAVEL;
    paint();
  });
  const color = createSpring(initial, 1000, 80, (value) => {
    fill.style.opacity = String(unit(value));
  });
  const lift = createSpring(0, 2000, 80, (value) => {
    scale = 0.65 + 0.25 * value;
    face.style.opacity = String(1 - 0.85 * unit(value));
    paint();
  });
  position.paint();
  color.paint();
  lift.paint();

  const setChecked = (next, emit = true) => {
    const value = Boolean(next);
    if (value === isChecked()) return;
    element.setAttribute("aria-checked", String(value));
    position.set(value ? 1 : 0);
    color.set(value ? 1 : 0);
    if (emit) {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };

  Object.defineProperty(element, "checked", {
    get: isChecked,
    set: (value) => setChecked(value, false),
    configurable: true,
  });

  let gesture = null;
  let ignoreClick = false;

  const sync = () => {
    position.set(isChecked() ? 1 : 0);
    color.set(isChecked() ? 1 : 0);
  };

  const settle = (next) => {
    const old = gesture;
    gesture = null;
    lift.set(0);
    if (old && element.hasPointerCapture?.(old.id)) element.releasePointerCapture(old.id);
    if (next === undefined || next === isChecked()) return sync();
    setChecked(next);
    requestAnimationFrame(sync);
  };

  const down = (event) => {
    if (!event.isPrimary || event.button !== 0 || element.disabled) return;
    event.preventDefault();
    ignoreClick = false;
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: isChecked() ? 1 : 0,
      moved: false,
      at: performance.now(),
      box: element.getBoundingClientRect(),
    };
    element.setPointerCapture(event.pointerId);
    lift.set(1);
  };

  const move = (event) => {
    if (event.pointerId !== gesture?.id) return;
    const dx = event.clientX - gesture.x;
    const dy = Math.abs(event.clientY - gesture.y);
    // A quick vertical swipe is a scroll; once held, the switch keeps it.
    if (!held(gesture.at, gesture.moved) && dy > 10 && dy > Math.abs(dx) + 4) {
      ignoreClick = true;
      return settle();
    }
    if (!gesture.moved && Math.abs(dx) < 4) return;
    gesture.moved = true;
    const value = gesture.from + dx / TRAVEL;
    const overshoot = value < 0 ? value : value > 1 ? value - 1 : 0;
    position.set(unit(value) + overshoot / 22);
    color.set(value > 0.5 ? 1 : 0);
  };

  const up = (event) => {
    if (event.pointerId !== gesture?.id) return;
    ignoreClick = true;
    const { from, x: startX, moved, box } = gesture;
    const value = from + (event.clientX - startX) / TRAVEL;
    // A drag lands where it's let go; a tap only counts on the switch.
    const near = event.clientY >= box.top - 24 && event.clientY <= box.bottom + 24;
    settle(moved ? value > 0.5 : near ? !isChecked() : undefined);
  };

  const keep = (event) => {
    if (gesture && event.cancelable && held(gesture.at, gesture.moved)) event.preventDefault();
  };

  const cancel = () => {
    if (!gesture) return;
    ignoreClick = true;
    settle();
  };

  const click = () => {
    if (ignoreClick) ignoreClick = false;
    else if (!element.disabled) setChecked(!isChecked());
  };

  element.addEventListener("pointerdown", down);
  element.addEventListener("pointermove", move);
  element.addEventListener("pointerup", up);
  element.addEventListener("pointercancel", cancel);
  element.addEventListener("lostpointercapture", cancel);
  element.addEventListener("touchmove", keep, { passive: false });
  element.addEventListener("click", click);

  return () => {
    [position, color, lift].forEach((spring) => spring.stop());
    element.removeEventListener("pointerdown", down);
    element.removeEventListener("pointermove", move);
    element.removeEventListener("pointerup", up);
    element.removeEventListener("pointercancel", cancel);
    element.removeEventListener("lostpointercapture", cancel);
    element.removeEventListener("touchmove", keep);
    element.removeEventListener("click", click);
  };
}

LG['switch'] = { enhanceSwitch };
})();

(function () {
// ---- tab-bar.js
const { enhanceGlass } = LG['glass'];
const { held } = LG['hold'];
const { createSpring } = LG['spring'];
const done = new WeakSet();

const KEYS = ["ArrowLeft", "ArrowRight", "Home", "End"];
const REST = [1024, 58.9, 676, 47.8];
const DRAG = [2500, 94, 576, 44.2];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Enhances `<div class="lg-tab-bar">` with tabs as its children (buttons, or
 * links when every tab has an `href`). Set the selected tab with
 * `value="…"` on the bar (or `data-value` on a tab); changing it fires a
 * `change` event. The selection lens is the library's dispersion variant:
 * red, green and blue are bent by different amounts, as the iOS 26 tab bar does.
 */
function enhanceTabBar(element) {
  if (done.has(element)) return;
  done.add(element);

  const tabs = [...element.children].filter((child) => child.matches("button, a, .lg-tab"));
  if (!tabs.length) return;
  const navigation = tabs.every((tab) => tab instanceof HTMLAnchorElement);
  const tabValue = (tab, index) => tab.dataset.value ?? String(index);

  const glass = document.createElement("span");
  glass.className = "lg-glass lg-tab-bar-glass";
  glass.setAttribute("aria-hidden", "");
  element.prepend(glass);

  const tint = document.createElement("span");
  tint.className = "lg-tab-tint";
  tint.setAttribute("aria-hidden", "");
  const row = document.createElement("span");
  row.className = "lg-tab-row";
  tint.append(row);

  const lens = document.createElement("span");
  lens.className = "lg-glass lg-tab-lens";
  lens.setAttribute("aria-hidden", "");
  lens.dataset.refraction = "selection";
  element.append(tint, lens);

  element.setAttribute("role", navigation ? "navigation" : "tablist");
  element.style.setProperty("--lg-tabs", String(tabs.length));

  tabs.forEach((tab, index) => {
    tab.classList.add("lg-tab");
    tab.draggable = false;
    if (tab instanceof HTMLAnchorElement) {
      tab.removeAttribute("aria-current");
    } else {
      tab.setAttribute("role", "tab");
      if (tab.tagName === "BUTTON" && !tab.hasAttribute("type")) tab.type = "button";
    }
    const copy = document.createElement("span");
    copy.className = "lg-tab-copy";
    copy.innerHTML = tab.innerHTML;
    row.append(copy);
  });

  enhanceGlass(glass);
  enhanceGlass(lens);

  let selected = tabs.findIndex((tab, index) => tab.dataset.selected !== undefined || tabValue(tab, index) === element.getAttribute("value"));
  if (element.getAttribute("value") === null && selected < 0) selected = tabs.findIndex((tab) => tab.hasAttribute("data-selected"));

  /** The selection, kept in sync across the markup, the lens and the events. */
  const setValue = (next, emit = true) => {
    const index = tabs.findIndex((tab, position) => tabValue(tab, position) === next);
    apply(index, emit);
  };

  const apply = (index, emit) => {
    selected = index;
    const value = index >= 0 ? tabValue(tabs[index], index) : null;
    if (value === null) element.removeAttribute("value");
    else element.setAttribute("value", value);
    element.style.setProperty("--lg-index", String(Math.max(index, 0)));
    tabs.forEach((tab, position) => {
      const on = position === index;
      if (on) tab.dataset.selected = "";
      else delete tab.dataset.selected;
      if (tab instanceof HTMLAnchorElement) {
        if (on) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      } else {
        tab.setAttribute("aria-selected", String(on));
        tab.setAttribute("tabindex", String(on || (index < 0 && position === 0) ? 0 : -1));
      }
    });
    controller?.setActive(index);
    if (emit && value !== null) element.dispatchEvent(new CustomEvent("change", { bubbles: true, detail: { value } }));
  };

  Object.defineProperty(element, "value", {
    get: () => (selected >= 0 ? tabValue(tabs[selected], selected) : null),
    set: (next) => setValue(next, false),
    configurable: true,
  });

  // The attribute is how a selection is written in markup, so a page that sets
  // it directly — rather than through the property — moves the lens too. Like
  // the property it stays silent: `change` is for interaction only.
  new MutationObserver(() => {
    const next = element.getAttribute("value");
    const current = selected >= 0 ? tabValue(tabs[selected], selected) : null;
    if (next !== current) setValue(next, false);
  }).observe(element, { attributes: true, attributeFilter: ["value"] });

  const controller = attach({ bar: element, glass, lens, tint, row, tabs }, (index) => apply(index, true));

  apply(selected, false);
}

/** The lens controller: measure, springs, drag, tap, keyboard, resize. */
function attach({ bar, glass, lens, tint, row, tabs }, select) {
  let slot = 0;
  let height = 0;
  let growX = 16;
  let growY = 12;
  let active = -1;
  let shown = false;
  let gesture = null;
  const state = { x: 0, lift: 0 };

  const measure = () => {
    const style = getComputedStyle(bar);
    slot = (bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) / tabs.length;
    height = lens.offsetHeight;
    growX = parseFloat(style.getPropertyValue("--lg-lens-grow-x")) || 0;
    growY = parseFloat(style.getPropertyValue("--lg-lens-grow-y")) || 0;
  };

  const paint = () => {
    const { x, lift } = state;
    const sx = 1 + (growX / slot) * lift;
    const sy = 1 + (growY / height) * lift;
    lens.style.transform = tint.style.transform = `translateX(${x}px) scale(${sx}, ${sy})`;
    row.style.transform = `scale(${1 / sx}, ${1 / sy}) translate(${-x + ((sx - 1) * slot) / 2}px, ${((sy - 1) * height) / 2}px)`;
    if (!gesture && lift < 0.01) delete bar.dataset.refracting;
  };

  const x = createSpring(0, REST[0], REST[1], (value) => {
    state.x = value;
    paint();
  });
  const lift = createSpring(0, REST[2], REST[3], (value) => {
    state.lift = value;
    paint();
  });

  const move = (target, lifted, instant = false) => {
    const [slideStiffness, slideDamping, liftStiffness, liftDamping] = gesture ? DRAG : REST;
    x.tune(slideStiffness, slideDamping);
    lift.tune(liftStiffness, liftDamping);
    x.set(target, instant);
    lift.set(lifted ? 1 : 0, instant);
  };

  const settle = (instant = false) => {
    if (gesture) return;
    const show = active >= 0;
    if (show) delete bar.dataset.hidden;
    else bar.dataset.hidden = "";
    if (show) move(active * slot, false, instant || !shown);
    shown = show;
  };

  const position = (event) => clamp(gesture.anchor + event.clientX - gesture.x, 0, slot * (tabs.length - 1));

  const light = (event, box) => {
    glass.style.setProperty("--lg-x", `${clamp(((event.clientX - box.left) / box.width) * 100, 0, 100)}%`);
    lens.style.setProperty("--lg-x", `${clamp(((event.clientX - box.left - 4 - state.x) / slot) * 100, 0, 100)}%`);
  };

  const release = () => {
    const old = gesture;
    gesture = null;
    delete bar.dataset.lifted;
    if (old && bar.hasPointerCapture(old.id)) bar.releasePointerCapture(old.id);
    return old;
  };

  let suppressClick = false;

  const onPointerDown = (event) => {
    const tab = event.target.closest?.(".lg-tab");
    if (!event.isPrimary || event.button !== 0 || gesture || !tab) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    measure();
    const box = bar.getBoundingClientRect();
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      anchor: tabs.indexOf(tab) * slot,
      moved: false,
      box,
      at: performance.now(),
    };
    suppressClick = false;
    bar.dataset.lifted = "";
    bar.dataset.refracting = "";
    delete bar.dataset.hidden;
    light(event, box);
    lens.dataset.pressed = "";
    move(gesture.anchor, true, !shown);
    shown = true;
  };

  const onPointerMove = (event) => {
    if (event.pointerId !== gesture?.id) return;
    if (!gesture.moved && Math.abs(event.clientX - gesture.x) > 6) {
      gesture.moved = true;
      bar.setPointerCapture(event.pointerId);
    }
    if (gesture.moved) move(position(event), true);
    light(event, gesture.box);
  };

  const onPointerEnd = (event) => {
    if (event.pointerId !== gesture?.id) return;
    // Touch implicitly captures the tab before a drag captures the bar. The
    // tab's bubbling capture-loss event is a handoff, not the end of the drag.
    if (event.type === "lostpointercapture" && event.target !== bar) return;
    const index = Math.round(position(event) / slot);
    const { moved, box } = release();
    // A drag selects wherever it leaves the lens, even released off the bar.
    // A tap only counts if it ends on the bar, as with a button.
    const near = event.clientY >= box.top - 24 && event.clientY <= box.bottom + 24;
    if (event.type === "pointerup" && (moved || near)) {
      // Activate taps and drags at release, before settling.
      suppressClick = true;
      tabs[index]?.click();
    } else {
      suppressClick = moved;
      settle();
    }
  };

  // A quick swipe that starts on the bar still scrolls the page, but a press
  // that has rested there, or a drag already under way, keeps the touch.
  const onTouchMove = (event) => {
    if (gesture && event.cancelable && held(gesture.at, gesture.moved)) event.preventDefault();
  };

  const onClick = (event) => {
    if (event.isTrusted && suppressClick && event.detail !== 0) {
      suppressClick = false;
      event.preventDefault();
      return;
    }
    const tab = event.target.closest?.(".lg-tab");
    if (!tab || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    select(tabs.indexOf(tab));
  };

  const onKeyDown = (event) => {
    const tab = event.target.closest?.(".lg-tab");
    if (!tab || tab instanceof HTMLAnchorElement || !KEYS.includes(event.key)) return;
    event.preventDefault();
    const current = tabs.indexOf(tab);
    const index =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (current + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
    select(index);
    tabs[index]?.focus();
  };

  const reset = () => {
    release();
    settle(true);
  };
  const onVisibilityChange = () => {
    if (document.hidden) reset();
  };
  const observer = new ResizeObserver(() => {
    measure();
    if (!gesture) settle(true);
  });

  measure();
  bar.dataset.ready = "";
  bar.addEventListener("pointerdown", onPointerDown);
  // A mouse isn't captured until it has moved, so follow it past the bar.
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerEnd);
  window.addEventListener("pointercancel", onPointerEnd);
  bar.addEventListener("lostpointercapture", onPointerEnd);
  bar.addEventListener("touchmove", onTouchMove, { passive: false });
  bar.addEventListener("click", onClick, true);
  bar.addEventListener("keydown", onKeyDown);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("blur", reset);
  observer.observe(bar);

  return {
    setActive(index) {
      active = index;
      settle();
    },
    destroy() {
      x.stop();
      lift.stop();
      observer.disconnect();
      for (const key of ["ready", "hidden", "lifted", "refracting"]) delete bar.dataset[key];
      bar.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      bar.removeEventListener("lostpointercapture", onPointerEnd);
      bar.removeEventListener("touchmove", onTouchMove);
      bar.removeEventListener("click", onClick, true);
      bar.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", reset);
    },
  };
}

LG['tab-bar'] = { enhanceTabBar };
})();

(function () {
// ---- index.js
const { enhanceButton } = LG['button'];
const { enhanceGlass } = LG['glass'];
const { enhanceInput } = LG['input'];
const { enhanceMenu } = LG['menu'];
const { enhanceSlider } = LG['slider'];
const { enhanceSwitch } = LG['switch'];
const { enhanceTabBar } = LG['tab-bar'];
// Liquid Glass — plain JavaScript + CSS port of the glisse components.
//
// Markup carries the styles; this module attaches the behaviour. Import it
// once and everything with a `lg-` class is enhanced, including content added
// later. `enhance(root)` does the same on demand for a subtree.









const SELECTOR = ".lg-menu, .lg-tab-bar, .lg-glass, .lg-button, .lg-switch, .lg-slider, .lg-input";

// Order matters only in that menus and tab bars build the glass they need
// themselves; every enhancer is idempotent, so overlap is harmless.
const ORDER = [
  [".lg-menu", enhanceMenu],
  [".lg-tab-bar", enhanceTabBar],
  [".lg-glass", enhanceGlass],
  [".lg-button", enhanceButton],
  [".lg-switch", enhanceSwitch],
  [".lg-slider", enhanceSlider],
  [".lg-input", enhanceInput],
];

/** Enhances every component in `root` (a document or an element). */
function enhance(root = document) {
  const nodes = [];
  for (const node of root instanceof Element ? [root] : [document.documentElement]) {
    if (node.matches?.(SELECTOR)) nodes.push(node);
    nodes.push(...(node.querySelectorAll?.(SELECTOR) ?? []));
  }
  for (const [selector, run] of ORDER) {
    for (const node of nodes) if (node.matches(selector)) run(node);
  }
}

if (typeof document !== "undefined") {
  const auto = () => {
    enhance(document);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches?.(SELECTOR) || node.querySelector?.(SELECTOR)) enhance(node);
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.__lgEnhancer = observer;
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto, { once: true });
  else auto();
}

LG['index'] = { enhance, enhanceButton, enhanceGlass, enhanceInput, enhanceMenu, enhanceSlider, enhanceSwitch, enhanceTabBar };
})();

================================================================================
# FILE: vendor/glass/styles.css
================================================================================

:where(:root, [data-theme="light"]) {
  --lg-foreground: rgb(0 0 0 / 0.88);
  --lg-muted: rgb(60 60 67 / 0.6);
  --lg-glass: rgb(255 255 255 / 0.6);
  --lg-glass-active: rgb(236 236 240 / 0.85);
  --lg-edge: rgb(0 0 0 / 0.08);
  --lg-drop: rgb(0 0 0 / 0.06);
  --lg-selection: rgb(0 0 0 / 0.1);
  --lg-lens: rgb(255 255 255 / 0.3);
  --lg-surface: rgb(250 250 252 / 0.86);
  --lg-surface-edge: rgb(0 0 0 / 0.08);
  --lg-shadow: rgb(25 25 35 / 0.12);
  --lg-highlight: rgb(60 60 67 / 0.09);
  --lg-separator: rgb(60 60 67 / 0.15);
  --lg-destructive: #ff383c;
  --lg-track: rgb(59 59 66 / 0.3);
  --lg-rail: rgb(0 0 0 / 0.1);
  --lg-on: #34c759;
  --lg-fill: #0088ff;
  --lg-ring: rgb(0 0 0 / 0.4);
  --lg-ease: cubic-bezier(0.25, 0.1, 0.25, 1);
}

:where([data-theme="dark"]) {
  --lg-foreground: rgb(255 255 255);
  --lg-muted: rgba(239, 239, 247, 0.6);
  --lg-glass: rgb(40 40 40 / 0.62);
  --lg-glass-active: rgb(70 70 70 / 0.62);
  --lg-edge: rgb(255 255 255 / 0.08);
  --lg-drop: transparent;
  --lg-selection: rgb(255 255 255 / 0.145);
  --lg-lens: rgb(255 255 255 / 0.055);
  --lg-surface: rgb(28 28 31 / 0.86);
  --lg-surface-edge: rgb(255 255 255 / 0.13);
  --lg-shadow: rgb(0 0 0 / 0.38);
  --lg-highlight: rgb(242 239 243 / 0.22);
  --lg-separator: rgb(235 235 245 / 0.16);
  --lg-destructive: #ff4245;
  --lg-track: rgb(235 235 245 / 0.3);
  --lg-rail: rgb(255 255 255 / 0.1);
  --lg-on: #30d158;
  --lg-fill: #0091ff;
  --lg-ring: rgb(255 255 255 / 0.5);
}

@media (prefers-color-scheme: dark) {
  :where(:root:not([data-theme="light"])) {
    --lg-foreground: rgb(255 255 255);
    --lg-muted: rgb(235 235 245 / 0.6);
    --lg-glass: rgb(40 40 40 / 0.62);
    --lg-glass-active: rgb(70 70 70 / 0.62);
    --lg-edge: rgb(255 255 255 / 0.08);
    --lg-drop: transparent;
    --lg-selection: rgb(255 255 255 / 0.145);
    --lg-lens: rgb(255 255 255 / 0.055);
    --lg-surface: rgb(28 28 31 / 0.86);
    --lg-surface-edge: rgb(255 255 255 / 0.13);
    --lg-shadow: rgb(0 0 0 / 0.38);
    --lg-highlight: rgb(242 239 243 / 0.22);
    --lg-separator: rgb(235 235 245 / 0.16);
    --lg-destructive: #ff4245;
    --lg-track: rgb(235 235 245 / 0.3);
    --lg-rail: rgb(255 255 255 / 0.1);
    --lg-on: #30d158;
    --lg-fill: #0091ff;
    --lg-ring: rgb(255 255 255 / 0.5);
  }
}

/* Glass */

.lg-glass {
  position: relative;
  background-color: var(--lg-glass);
  background-image: var(--lg-rim, none);
  background-size: 100% 100%;
  -webkit-backdrop-filter: blur(var(--lg-blur, 3px)) var(--lg-filter, saturate(1.5));
  backdrop-filter: blur(var(--lg-blur, 3px)) var(--lg-filter, saturate(1.5));
  box-shadow:
    inset 0 0 0 0.5px var(--lg-edge),
    0 1px 3px var(--lg-drop);
}

.lg-glass::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  background: radial-gradient(
    circle 240px at var(--lg-x, 50%) var(--lg-y, 50%),
    rgb(255 255 255 / 0.035),
    rgb(255 255 255 / 0.025) 50%,
    transparent
  );
  opacity: 0;
  transition: opacity 220ms ease-in-out;
}

.lg-glass[data-pressed]::after {
  opacity: 1;
  transition-duration: 0s;
}

/* Glass refracting a copy of its backdrop, where the live one can't be filtered */

.lg-glass[data-copy] {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.lg-glass-copy {
  position: absolute;
  top: 0;
  left: 0;
  margin: 0;
  overflow: hidden;
  transform-origin: 0 0;
  pointer-events: none;
}


/*  This is the code */
.lg-glass-copy > div {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
}

/* Button */

.lg-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 40px;
  padding: 0 16px;
  border: 0;
  border-radius: 999px;
  color: var(--lg-foreground);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  /* A long press keeps pressing, as on iOS, rather than selecting the label. */
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  -webkit-touch-callout: none;
  user-select: none;
  -webkit-user-select: none;
  transition: background-color 200ms ease;
}

.lg-button[data-icon] {
  padding-left: 12px;
}

.lg-button[data-icon="only"] {
  width: 40px;
  padding: 0;
}

.lg-button > svg {
  flex: none;
  width: 20px;
  height: 20px;
}

/* Lights up at once when pressed, as on iOS, and fades on release. */
.lg-button:is(:active, [data-pressed]) {
  background-color: var(--lg-glass-active);
  transition-duration: 0s;
}

@media (hover: hover) and (pointer: fine) {
  .lg-button:hover {
    background-color: var(--lg-glass-active);
    color: var(--lg-foreground);
  }
}

.lg-button:disabled {
  background-color: var(--lg-glass);
  opacity: 0.35;
  cursor: default;
}

.lg-button[data-destructive]:not([data-tint]) {
  --lg-tint: var(--lg-destructive);
}

.lg-button:is([data-tint], [data-destructive]) {
  color: var(--lg-tint);
}

.lg-button[data-variant="filled"] {
  --lg-button-fill: var(--lg-tint, var(--lg-fill));
  color: #fff;
}

.lg-button[data-variant="filled"],
.lg-button[data-variant="filled"]:disabled {
  background-color: var(--lg-button-fill);
}

.lg-button[data-variant="filled"]:is(:active, [data-pressed]) {
  background-color: color-mix(in srgb, var(--lg-button-fill) 85%, #000);
}

@media (hover: hover) and (pointer: fine) {
  .lg-button[data-variant="filled"]:hover {
    background-color: color-mix(in srgb, var(--lg-button-fill) 88%, #fff);
  }

  .lg-button[data-variant="filled"]:hover:is(:active, [data-pressed]) {
    background-color: color-mix(in srgb, var(--lg-button-fill) 85%, #000);
  }
}

.lg-button:focus-visible,
.lg-tab:focus-visible,
.lg-switch:focus-visible,
.lg-menu-item:focus-visible {
  outline: 2px solid var(--lg-ring);
  outline-offset: -3px;
}

/* Tab bar */

.lg-tab-bar {
  --lg-tab-width: 84px;
  --lg-tab-height: 32px;
  --lg-lens-grow-x: 27px;
  --lg-lens-grow-y: 20px;
  position: relative;
  display: inline-flex;
  padding: 4px;
  border-radius: calc(var(--lg-tab-height) / 2 + 4px);
  touch-action: pan-y;
  -webkit-tap-highlight-color: transparent;
  user-select: none;
  -webkit-user-select: none;
}

.lg-tab-bar-glass {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
}

.lg-tab-bar-glass::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: radial-gradient(
    circle 260px at var(--lg-x, 20%) 50%,
    rgb(255 255 255 / 0.09),
    rgb(255 255 255 / 0.045) 60%,
    transparent
  );
  opacity: 0;
  transition: opacity 160ms ease;
}

.lg-tab-bar[data-lifted] .lg-tab-bar-glass::before {
  opacity: 1;
  transition-duration: 120ms;
}

.lg-tab,
.lg-tab-copy {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: var(--lg-tab-width);
  height: var(--lg-tab-height);
  font: inherit;
  font-size: 14px;
}

.lg-tab {
  position: relative;
  z-index: 1;
  padding: 0;
  border: 0;
  border-radius: calc(var(--lg-tab-height) / 2);
  color: var(--lg-muted);
  background: none;
  text-decoration: none;
  cursor: pointer;
  -webkit-touch-callout: none;
  transition: color 200ms ease;
}

.lg-tab:focus-visible {
  outline-offset: -2px;
}

@media (hover: hover) and (pointer: fine) {
  .lg-tab:hover {
    color: var(--lg-foreground);
  }
}

.lg-tab-lens,
.lg-tab-tint {
  position: absolute;
  top: 4px;
  left: 4px;
  width: var(--lg-tab-width);
  height: var(--lg-tab-height);
  border-radius: calc(var(--lg-tab-height) / 2);
  pointer-events: none;
  transform: translateX(calc(var(--lg-tab-width) * var(--lg-index, 0)));
  transition: opacity 140ms ease;
  will-change: transform;
}

.lg-tab-tint {
  z-index: 1;
  overflow: hidden;
  color: var(--lg-foreground);
}

.lg-tab-row {
  display: flex;
  height: 100%;
  transform: translateX(calc(var(--lg-tab-width) * var(--lg-index, 0) * -1));
  transform-origin: 0 0;
  will-change: transform;
}

.lg-tab-lens.lg-glass {
  z-index: 2;
  background-color: transparent;
  background-image: none;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  box-shadow: none;
  transition:
    opacity 140ms ease,
    background-color 140ms ease;
}

.lg-tab-bar[data-lifted] .lg-tab-lens.lg-glass {
  background-color: var(--lg-lens);
  transition-duration: 100ms;
}

.lg-tab-lens::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--lg-selection);
  transition: opacity 140ms ease;
}

.lg-tab-lens[data-pressed]::after {
  opacity: 0.2;
}

.lg-tab-bar[data-lifted] .lg-tab-lens::before {
  opacity: 0;
  transition-duration: 100ms;
}

.lg-tab-bar[data-refracting] .lg-tab-lens.lg-glass {
  background-image: var(--lg-rim, none);
  -webkit-backdrop-filter: var(--lg-filter, none);
  backdrop-filter: var(--lg-filter, none);
}

.lg-tab-bar[data-hidden] :is(.lg-tab-lens, .lg-tab-tint),
.lg-tab-bar:not([data-ready]):not(:has([data-selected])) :is(.lg-tab-lens, .lg-tab-tint) {
  opacity: 0;
}

/* Input */

.lg-input {
  display: flex;
  align-items: center;
  gap: 10px;
  box-sizing: border-box;
  width: 100%;
  max-width: 360px;
  height: 40px;
  padding: 0 14px;
  border-radius: 999px;
  color: var(--lg-foreground);
  transition: background-color 200ms ease;
}

.lg-input:focus-within {
  background-color: var(--lg-glass-active);
}

.lg-input input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  outline: 0;
  color: inherit;
  background: none;
  font: inherit;
  font-size: 14px;
}

.lg-input input::placeholder {
  color: var(--lg-muted);
}

.lg-input input::-webkit-search-cancel-button {
  display: none;
}

.lg-input-icon {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--lg-muted);
}

.lg-input-icon {
  display: grid;
  place-items: center;
}

.lg-input-icon > svg {
  width: 100%;
  height: 100%;
}

.lg-input-clear {
  display: grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  margin-right: -8px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  color: var(--lg-muted);
  background: none;
  cursor: pointer;
}

.lg-input-clear svg {
  width: 14px;
  height: 14px;
}

.lg-input:has(input:disabled) {
  opacity: 0.35;
}

/* Switch and slider thumbs */

.lg-switch-thumb,
.lg-slider-thumb {
  position: absolute;
  border-radius: 999px;
  pointer-events: none;
  -webkit-backdrop-filter: blur(2px) brightness(1.15) saturate(1.5);
  backdrop-filter: blur(2px) brightness(1.15) saturate(1.5);
  box-shadow:
    0 6px 24px rgb(0 0 0 / 0.2),
    inset 0 0 0 1.5px rgb(255 255 255 / 0.5),
    inset 0 2px 1px rgb(255 255 255 / 0.45),
    inset 2px 7px 24px rgb(0 0 0 / 0.09),
    inset -2px -7px 24px rgb(255 255 255 / 0.16);
}

.lg-thumb-face {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: #fff;
}

/* Switch */

.lg-switch {
  --lg-scale: 0.375;
  position: relative;
  flex: none;
  width: calc(160px * var(--lg-scale));
  height: calc(67px * var(--lg-scale));
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--lg-track);
  cursor: pointer;
  touch-action: pan-y;
  -webkit-tap-highlight-color: transparent;
}


.lg-switch::before {
  content: "";
  position: absolute;
  inset: min(0px, calc((67px * var(--lg-scale) - 44px) / 2)) -8px;
}

.lg-switch-fill {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--lg-on);
  opacity: 0;
}

.lg-switch-thumb {
  top: 50%;
  left: calc(-21.95px * var(--lg-scale));
  width: calc(146px * var(--lg-scale));
  height: calc(92px * var(--lg-scale));
  transform: translate(0, -50%) scale(0.65);
}

.lg-switch[aria-checked="true"] .lg-switch-fill {
  opacity: 1;
}

.lg-switch[aria-checked="true"] .lg-switch-thumb {
  transform: translate(calc(57.9px * var(--lg-scale)), -50%) scale(0.65);
}

.lg-switch:disabled {
  opacity: 0.35;
  cursor: default;
}

/* Slider */

.lg-slider {
  position: relative;
  width: 100%;
  height: 40px;
}

.lg-slider-track {
  position: absolute;
  inset: 17px 0 auto;
  height: 6px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--lg-rail);
  pointer-events: none;
}

.lg-slider-fill {
  display: block;
  height: 100%;
  background: var(--lg-fill);
  transform: scaleX(var(--lg-progress));
  transform-origin: left;
}

.lg-slider-thumb {
  top: 0;
  left: calc((100% - 36px) * var(--lg-progress) - 12px);
  width: 60px;
  height: 40px;
  scale: 0.6;
}

.lg-slider input {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  height: 40px;
  margin: 0;
  background: transparent;
  outline: none;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
  touch-action: pan-y;
  -webkit-tap-highlight-color: transparent;
}

.lg-slider input::-webkit-slider-runnable-track {
  height: 6px;
  background: transparent;
}

/* The native thumb only takes the touch; the glass thumb is drawn beneath.
   iOS shades the native one even without its appearance, so hide it. */
.lg-slider input::-webkit-slider-thumb {
  width: 36px;
  height: 40px;
  margin-top: -17px;
  border: 0;
  background: transparent;
  box-shadow: none;
  opacity: 0;
  /* A touch on the thumb drags it rather than scrolling the page; the rest of
     the track still scrolls. Blocking touchmove instead would stop Safari's
     own drag. */
  touch-action: none;
  appearance: none;
  -webkit-appearance: none;
}

.lg-slider input::-moz-range-track {
  height: 6px;
  background: transparent;
}

.lg-slider input::-moz-range-thumb {
  width: 36px;
  height: 40px;
  border: 0;
  background: transparent;
  box-shadow: none;
  opacity: 0;
}

.lg-slider:has(input:focus-visible) .lg-slider-thumb {
  outline: 2px solid var(--lg-ring);
  outline-offset: 3px;
}

.lg-slider:has(input:disabled) {
  opacity: 0.35;
}

.lg-slider input:disabled {
  cursor: default;
}

/* Menu */

.lg-menu {
  position: relative;
  display: inline-flex;
}

/* The React version draws the items only while the menu is mounted, so a closed
   menu shows just its trigger. Here the markup keeps them as children until the
   card is built, so they stay out of view until then. */
.lg-menu > :not(.lg-button):not([data-menu-trigger]):not(.lg-menu-card) {
  display: none;
}

.lg-menu-card {
  position: absolute;
  top: 0;
  right: 0;
  z-index: 10;
  box-sizing: border-box;
  width: 200px;
  border-radius: 26px;
  color: var(--lg-foreground);
  font-size: 14px;
  transform-origin: calc(100% - 20px) 20px;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}

.lg-menu-card[data-align="start"] {
  right: auto;
  left: 0;
  transform-origin: 20px 20px;
}

.lg-menu-card[data-phase="leaving"] {
  pointer-events: none;
}

.lg-menu-surface {
  position: absolute;
  top: 0;
  right: 0;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  /* A sheet of glass, not a grey box: one translucent body (no gradient wash),
     a lit top rim and enough blur that the page genuinely reads through it. */
  background-color: var(--lg-surface);
  background-image: var(--lg-rim, none);
  background-size: 100% 100%;
  -webkit-backdrop-filter: blur(44px) var(--lg-filter, saturate(1.6));
  backdrop-filter: blur(44px) var(--lg-filter, saturate(1.6));
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.2),
    inset 0 0 0 0.5px var(--lg-surface-edge),
    0 32px 80px rgb(0 0 0 / 0.72),
    0 6px 20px rgb(0 0 0 / 0.5);
  pointer-events: none;
}

.lg-menu-card[data-align="start"] .lg-menu-surface {
  right: auto;
  left: 0;
}

.lg-menu-glyph {
  position: absolute;
  top: 0;
  right: 0;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  pointer-events: none;
}

.lg-menu-card[data-align="start"] .lg-menu-glyph {
  right: auto;
  left: 0;
}

.lg-menu-glyph > svg {
  width: 20px;
  height: 20px;
}

.lg-menu-content {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 6px;
}

/* Warm, low-contrast Apple-like tints for the interactive glass. The card
   itself takes its press from the spring in menu.js, never from a wash. */
.lg-menu-plate {
  position: absolute;
  top: 0;
  left: 0;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.1);
  /* The sliding selection is a pill of glass, not a flat wash: the ring reads
     as its own lit edge over the card's face, as on iOS. */
  box-shadow: inset 0 0 0 0.5px rgb(255 255 255 / 0.09);
  opacity: 0;
  pointer-events: none;
  transition:
    transform 100ms cubic-bezier(0.2, 0.8, 0.2, 1),
    opacity 80ms ease-out;
}

.lg-menu-item {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
  padding: 6px 12px;
  border: 0;
  border-radius: 999px;
  color: inherit;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 150ms ease,
    color 150ms ease;
}

.lg-menu-item > svg {
  flex: none;
  width: 16px;
  height: 16px;
}

.lg-menu-item:focus-visible {
  outline-offset: -2px;
  background: var(--lg-highlight);
}

@media (hover: hover) and (pointer: fine) {
  .lg-menu-item:hover:not(:disabled) {
    background: rgb(255 255 255 / 0.09);
  }
}

.lg-menu-card[data-scrubbing] .lg-menu-item {
  background: transparent;
  outline: none;
}

/* The press engine marks the row it is pressing; the warm tint lands at once
   and the motion itself comes from the spring in press.js. */
.lg-menu-item[data-pressed]:not(:disabled) {
  background: rgb(255 255 255 / 0.15);
}

.lg-menu-item[data-destructive] {
  color: var(--lg-destructive);
}

.lg-menu-item:disabled {
  opacity: 0.38;
  cursor: default;
}

.lg-menu-separator {
  flex: none;
  margin: 7px 11px;
  border-top: 0.5px solid var(--lg-separator);
}

@media (prefers-reduced-motion: reduce) {
  .lg-menu-plate {
    transition: opacity 80ms ease-out;
  }

  .lg-menu-card {
    animation: lg-menu-fade 100ms ease-out;
  }
}

@keyframes lg-menu-fade {
  from {
    opacity: 0;
  }
}


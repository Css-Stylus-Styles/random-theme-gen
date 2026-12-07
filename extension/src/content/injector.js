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
 * - Three style elements, deliberately split by update frequency:
 *   `#chroma-studio-bindings` is structural (hardcoded selector -> `var(--ntb-*)`
 *   rewiring) and only rewritten when a scan produces new bindings, while
 *   `#chroma-studio-override` holds the live values and is rewritten on every
 *   slider frame. A drag therefore updates hundreds of hardcoded selectors by
 *   touching a handful of custom-property declarations.
 *   `#chroma-studio-element-rules` is the semantic element layer (Paragraphs,
 *   Headings, Links, Buttons, custom selectors). It is a PRE-BUILT string built
 *   by `engine/element-rules.js` and emitted strictly AFTER the override sheet,
 *   so it ties on specificity and wins by source order. Content scripts are
 *   classic scripts and cannot import that module, so the UI ships the rendered
 *   CSS here (`applyElementCss`) and the injector only stores/paints it.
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

  const STORAGE_KEY = 'chroma_studio_v2';
  const LEGACY_STORAGE_KEY = 'chroma_studio_v1';
  const STYLE_ID = 'chroma-studio-override';
  const BINDINGS_ID = 'chroma-studio-bindings';
  const ELEMENT_STYLE_ID = 'chroma-studio-element-rules';
  const INSPECTOR_HOST_ID = 'chroma-inspector-host';
  const EYEDROPPER_HOST_ID = 'chroma-eyedropper-host';

  // ---- Extension-context guard --------------------------------------------
  //
  // Reloading or updating the unpacked extension invalidates the script world
  // of every already-open tab: `chrome.runtime.id` disappears and EVERY
  // `chrome.*` call throws SYNCHRONOUSLY ("Extension context invalidated")
  // before a `.catch()` can be attached. Our observers and debounce timers keep
  // firing on that dead context, so a stale YouTube tab would throw on every
  // SPA mutation until the user happened to refresh it.
  //
  // `isContextAlive()` is therefore checked at every entry point, and the first
  // negative answer tears the stale script down for good.
  function isContextAlive() {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  let domObserver = null;
  let announcedTeardown = false;

  /** Stop observing, drop every pending timer, leave the page untouched. */
  function teardownStaleInjector() {
    try {
      if (domObserver) domObserver.disconnect();
    } catch (_) {}
    domObserver = null;
    if (shadowTimer) {
      clearTimeout(shadowTimer);
      shadowTimer = 0;
    }
    if (stubbornTimer) {
      clearTimeout(stubbornTimer);
      stubbornTimer = 0;
    }
    pendingRoots.clear();
    if (!announcedTeardown) {
      announcedTeardown = true;
      // One quiet note instead of a stream of exceptions; reloading the page is
      // the only way to reconnect this tab to the new extension build.
      console.info('[Chroma Studio] Extension was reloaded - this tab has stopped theming. Reload the page to re-theme it.');
    }
  }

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

  /**
   * Resolve the active theme for this page.
   *
   * Schema v2 keeps every saved theme in `themesById` and only the ACTIVE id per
   * `(scope, mode)` in `activeByScope`, so this walks the pointers in specificity
   * order and dereferences them. A pre-migration page (only `chroma_studio_v1`
   * present) falls back to the legacy single-slot scan below.
   */
  function resolveThemeForUrl(data, url, activeMode) {
    if (data && data.themesById && data.activeByScope) return resolveActiveV2(data, url, activeMode);
    return resolveLegacyV1(data, url, activeMode);
  }

  function resolveActiveV2(data, url, activeMode) {
    const mode = activeMode === 'light' ? 'light' : 'dark';
    const parts = parseUrlParts(url);
    if (!parts.valid) return null;
    const active = data.activeByScope || {};
    const themes = data.themesById || {};

    const lookup = (scopeType, scopeKey) => {
      const slot =
        scopeType === 'global' ? active.global : active[scopeType] && active[scopeType][scopeKey];
      const id = slot ? slot[mode] : null;
      if (!id) return null;
      const theme = themes[id];
      if (!theme) return null;
      // Light and Dark never cross-apply.
      if ((theme.mode === 'light' ? 'light' : 'dark') !== mode) return null;
      return { scopeType, scopeKey: scopeType === 'global' ? 'global' : scopeKey, theme };
    };

    let best = null;
    for (const scopeKey of Object.keys(active.path || {})) {
      if (!matchesScope('path', scopeKey, parts)) continue;
      const hit = lookup('path', scopeKey);
      if (hit && (!best || scopeKey.length > best.scopeKey.length)) best = hit;
    }
    if (best) return best;

    for (const scopeKey of Object.keys(active.subdomain || {})) {
      if (!matchesScope('subdomain', scopeKey, parts)) continue;
      const hit = lookup('subdomain', scopeKey);
      if (hit) return hit;
    }

    for (const scopeKey of Object.keys(active.domain || {})) {
      if (!matchesScope('domain', scopeKey, parts)) continue;
      const hit = lookup('domain', scopeKey);
      if (hit) return hit;
    }

    return lookup('global', 'global');
  }

  function resolveLegacyV1(data, url, activeMode) {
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

  // Every element inherits `--ntb-*` from the root. Declaring the property on `*`
  // with its initial value is a pure registration: it has no visual effect and it
  // stops an unrelated ancestor declaration from ever shadowing the theme, so a
  // stubborn token never needs a wildcard COLOUR rule.
  const ROOT_REGISTRY_SELECTOR = "*, ::before, ::after";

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
    // The universal rule only REGISTERS custom properties (`initial`, zero visual
    // effect) so every element inherits the theme value through the cascade; the
    // authoritative values still live in `:root` and thus in one live declaration.
    const registry = entries.map(([k]) => `  ${k}: initial !important;`).join('\n');
    let docCss = `:root, html, body, :root:not(#_#_), html:not(#_#_), body:not(#_#_) {\n${decls}\n}`;
    docCss += `\n${ROOT_REGISTRY_SELECTOR} {\n${registry}\n}`;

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
      // Stubborn tokens are resolved from the ROOT cascade: `:root` (an element
      // rule, so it beats any site rule that declares a custom property on the
      // same element) plus an inherited-:root copy behind a universal custom-
      // property registration, which makes the whole element tree inherit the
      // value whatever selector the site used. No `*` colour rule is emitted.
      if (stubbornDecls.length > 0) {
        docCss += `\n${ROOT_REGISTRY_SELECTOR} {\n${stubbornDecls.join('\n')}\n}`;
        docCss += `\n:root, :root:not(#_#_) {\n${stubbornDecls.join('\n')}\n}`;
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
      // Weak bindings stand in for a presentational hint: they must beat the
      // hint (specificity 0) but lose to the site's own author CSS and to our
      // strong bindings, so no `:not(#_#_)` boost and no `!important` here.
      const weak = b.weak === true;
      const sel = weak ? rawSel : boostSelector(rawSel);
      if (!sel) continue;
      const important = weak ? '' : ' !important';
      rules.push(wrapAtRules(`${sel} { ${prop}: var(${tokenKey})${important}; }`, b.at));
    }
    return rules.join('\n');
  }

  let sharedShadowSheet = null;
  const adoptedRoots = new WeakSet();
  let currentSiteTokens = {};
  let currentSelectors = {};
  let currentBindings = [];
  // Pre-rendered semantic element sheet (document scope) and the shadow-scoped
  // copy of the token sheet it is appended to.
  let currentElementCss = '';
  let currentShadowCss = '';
  let bindingSig = '';
  let currentMeta = null; // { appliedThemeId, scopeType, scopeKey, mode, isLiveDraft }
  let isPaused = false;
  let stubbornKeys = new Set();
  let lastDiagnostics = { totalInjected: 0, stubbornCount: 0, stubbornKeys: [], verifiedChangedCount: 0 };
  // Stubborn-token verification is a layout-thrashing pass (`getComputedStyle`
  // on every shell element for every token). It is cached per token-key set and
  // debounced so a 60fps slider drag never triggers it, and it is re-run only
  // once after a fresh scan or when the scanned key set actually changes.
  let stubbornKeySig = '';
  let stubbornTimer = 0;

  function tokenKeysSignature(tokens) {
    const keys = Object.keys(tokens || {});
    let h = keys.length;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      for (let j = 0; j < k.length; j++) h = (h * 31 + k.charCodeAt(j)) | 0;
    }
    return String(h);
  }

  function scheduleStubbornVerify() {
    if (stubbornTimer) clearTimeout(stubbornTimer);
    stubbornTimer = setTimeout(() => {
      stubbornTimer = 0;
      // Skip work if the page dropped every token in the meantime.
      if (Object.keys(currentSiteTokens).length) verifyAndForceStubbornTokens();
    }, 400);
  }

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

  // Full serialisation of every field buildBindingsCss reads. A lossy digest
  // (count/length/ends) let different binding lists collide and skipped the
  // rewrite, leaving the page with stale selectors.
  function bindingsSignature(list) {
    return JSON.stringify(list.map((b) => (b
      ? [b.selector, b.property, b.tokenKey, b.weak === true, b.at]
      : null)));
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
      // Keep override style at the very end of documentElement so late page styles never win on source order.
      parent.appendChild(styleEl);
      // Re-anchoring re-orders the sheets, so the element layer must follow it
      // back to the end or the two swap places and locks lose the cascade tie.
      ensureElementStyleElement();
    }
    return styleEl;
  }

  /** The semantic element sheet, always the LAST child of <html>. */
  function ensureElementStyleElement() {
    const parent = document.documentElement || document.head;
    if (!parent) return null;
    let el = document.getElementById(ELEMENT_STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = ELEMENT_STYLE_ID;
      el.setAttribute('data-chroma-studio', 'element-rules');
    }
    if (el.parentNode !== parent || parent.lastElementChild !== el) parent.appendChild(el);
    return el;
  }

  /**
   * Shadow-scoped copy of the element sheet. The generator always starts with
   * `:root, html, body {` (see `ELEMENT_DECL_SELECTOR` in element-rules.js), so
   * one substitution is all a shadow root needs; a module test pins the prefix.
   */
  function elementShadowCss(css) {
    if (!css) return '';
    const prefix = ':root, html, body {';
    return css.startsWith(prefix) ? ':host, :root {' + css.slice(prefix.length) : css;
  }

  function refreshShadowSheet() {
    const sheet = getShadowSheet();
    if (!sheet) return;
    const element = elementShadowCss(currentElementCss);
    const css = currentShadowCss + (element ? `\n${element}` : '');
    try {
      sheet.replaceSync(css);
    } catch (_) {}
  }

  /**
   * Paint the pre-rendered semantic element sheet. Zero-lock = zero CSS, so an
   * untouched page pays nothing beyond an empty <style> node.
   */
  function applyElementCss(css) {
    currentElementCss = typeof css === 'string' ? css : '';
    const el = ensureElementStyleElement();
    if (el && el.textContent !== currentElementCss) el.textContent = currentElementCss;
    refreshShadowSheet();
  }

  function normVal(v) {
    return String(v || '').replace(/\s+/g, ' ').trim();
  }

  // Sites that own the root cascade either publish a theme signal attribute or a
  // single app mount node; neither is a site name, and a page that has neither
  // simply contributes no extra sample.
  const SHELL_SIGNAL_ATTRS = ['dark', 'light', 'data-theme', 'data-color-mode', 'data-darkreader-scheme'];
  const SHELL_MOUNT_SELECTORS = ['main', '[id]'];

  function getShellSampleElements() {
    const els = [document.documentElement, document.body];
    for (const attr of SHELL_SIGNAL_ATTRS) els.push(document.querySelector(`[${attr}]`));
    for (const sel of SHELL_MOUNT_SELECTORS) {
      // `[id]` is only a hint: sample the largest few id carriers (app mounts).
      const nodes = document.querySelectorAll(sel);
      for (let i = 0; i < nodes.length && i < (sel === '[id]' ? 300 : 5); i++) els.push(nodes[i]);
    }
    const sized = els
      .filter(Boolean)
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return { el, area: Math.max(0, rect.width) * Math.max(0, rect.height) };
      })
      .sort((a, b) => b.area - a.area)
      .slice(0, 10)
      .map((x) => x.el);
    return [...new Set(sized)];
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

  function applyOverrides(siteTokens, selectors, meta, bindings, elementCss) {
    currentSiteTokens = siteTokens && typeof siteTokens === 'object' ? { ...siteTokens } : {};
    // `undefined`/`null` means "structure unchanged". A slider drag sends only
    // values, so the selector map and bindings list are reused verbatim.
    if (selectors && typeof selectors === 'object') currentSelectors = { ...selectors };
    if (meta !== undefined) currentMeta = meta;
    if (Array.isArray(bindings)) applyBindingSheet(bindings);

    // Verify stubborn tokens only when the scanned key set changes, never per
    // drag frame, and never twice for the same set.
    const sig = tokenKeysSignature(currentSiteTokens);
    if (sig !== stubbornKeySig) {
      stubbornKeySig = sig;
      for (const k of [...stubbornKeys]) {
        if (!(k in currentSiteTokens)) stubbornKeys.delete(k);
      }
      scheduleStubbornVerify();
    }

    const { docCss, shadowCss } = buildCssText(currentSiteTokens, currentSelectors, stubbornKeys);
    const styleEl = ensureStyleElement();
    if (styleEl) {
      if (styleEl.textContent !== docCss) styleEl.textContent = docCss;
    }

    currentShadowCss = shadowCss;
    // `undefined` means "element layer unchanged", so drag frames never rebuild it.
    if (typeof elementCss === 'string') currentElementCss = elementCss;
    applyElementCss(currentElementCss);
    // No DOM walk here on purpose. Shadow roots are adopted once at scan time
    // and incrementally by `domObserver`, and because every root shares ONE
    // CSSStyleSheet the `replaceSync()` above already repaints all of them in
    // O(1). Calling `adoptShadowRoots(document.documentElement)` from this hot
    // path walked every node in the document on every slider frame.
  }

  function clearOverrides(keepMeta = false) {
    currentSiteTokens = {};
    currentSelectors = {};
    currentBindings = [];
    currentElementCss = '';
    bindingSig = '';
    stubbornKeys = new Set();
    stubbornKeySig = '';
    if (stubbornTimer) {
      clearTimeout(stubbornTimer);
      stubbornTimer = 0;
    }
    lastDiagnostics = { totalInjected: 0, stubbornCount: 0, stubbornKeys: [], verifiedChangedCount: 0 };
    if (!keepMeta) currentMeta = null;
    const styleEl = document.getElementById(STYLE_ID);
    if (styleEl) styleEl.textContent = '';
    // Removing the bindings sheet restores every hardcoded rule to its original
    // value, leaving zero residue on the page.
    const bindingsEl = document.getElementById(BINDINGS_ID);
    if (bindingsEl) bindingsEl.textContent = '';
    const elementEl = document.getElementById(ELEMENT_STYLE_ID);
    if (elementEl) elementEl.textContent = '';
    currentShadowCss = '';
    const sheet = getShadowSheet();
    if (sheet) {
      try {
        sheet.replaceSync('');
      } catch (_) {}
    }
  }

  function loadAndApplySaved(modeOverride = null) {
    if (!isContextAlive()) {
      teardownStaleInjector();
      return Promise.resolve(null);
    }

    let req;
    try {
      if (!chrome?.storage?.local) return Promise.resolve(null);
      req = chrome.storage.local.get([STORAGE_KEY, LEGACY_STORAGE_KEY]);
    } catch (_) {
      // Synchronous "Extension context invalidated": there is no promise to
      // catch, so the stale script has to shut itself down here.
      teardownStaleInjector();
      return Promise.resolve(null);
    }

    return Promise.resolve(req)
      .then((res) => {
        if (!isContextAlive()) {
          teardownStaleInjector();
          return null;
        }
        // v2 is authoritative; v1 is only read when migration has not run yet.
        const data =
          (res && res[STORAGE_KEY]) && typeof res[STORAGE_KEY] === 'object'
            ? res[STORAGE_KEY]
            : res && res[LEGACY_STORAGE_KEY];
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
              elementCss: typeof t.elementCss === 'string' ? t.elementCss : '',
            },
            Array.isArray(t.bindings) ? t.bindings : [],
            // Saved semantic element layer: applied with the very first paint so
            // locked Links / custom Headings survive a reload with zero FOUC.
            typeof t.elementCss === 'string' ? t.elementCss : '',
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
            elementRules: t.elementRules || {},
            elementCss: typeof t.elementCss === 'string' ? t.elementCss : '',
            links: t.links || {},
            locked: t.locked || [],
          };
          // The element layer is independent of token projection, so it can paint
          // immediately at document_start instead of waiting for document_idle.
          if (typeof t.elementCss === 'string' && t.elementCss) applyElementCss(t.elementCss);
        }
        return { paused: false, resolved };
      })
      .catch(() => {
        // An async rejection here means the port died mid-flight.
        if (!isContextAlive()) teardownStaleInjector();
        return null;
      });
  }

  // Watch DOM for newly attached shadow roots and protect our sheets against
  // frameworks that wipe <head> during hydration.
  let shadowTimer = 0;
  const pendingRoots = new Set();
  // Our own nodes must never feed the observer, or sheet updates re-trigger
  // adoption (and adoption re-triggers the observer).
  const IGNORED_NODE_IDS = new Set([
    STYLE_ID,
    BINDINGS_ID,
    ELEMENT_STYLE_ID,
    INSPECTOR_HOST_ID,
    EYEDROPPER_HOST_ID,
  ]);

  function flushShadowAdoption() {
    shadowTimer = 0;
    if (!isContextAlive()) {
      teardownStaleInjector();
      return;
    }
    if (pendingRoots.size) {
      for (const node of pendingRoots) {
        if (node.isConnected) adoptShadowRoots(node);
      }
      pendingRoots.clear();
    }
    // Re-anchor the existing <style> nodes instead of rebuilding CSS: their
    // text still holds the current bindings and values, so a hydration wipe
    // cannot drop the structural sheet or reset the live draft.
    if (Object.keys(currentSiteTokens).length > 0) {
      if (currentBindings.length) ensureBindingsElement();
      ensureStyleElement();
    }
    if (currentElementCss) ensureElementStyleElement();
  }

  domObserver = new MutationObserver((records) => {
    // Cheap first: a stale script must not walk nodes or queue timers.
    if (!isContextAlive()) {
      teardownStaleInjector();
      return;
    }
    let sawRelevant = false;
    for (let i = 0; i < records.length; i++) {
      const added = records[i].addedNodes;
      for (let j = 0; j < added.length; j++) {
        const n = added[j];
        if (n.nodeType !== 1) continue;
        if (n.id && IGNORED_NODE_IDS.has(n.id)) continue;
        pendingRoots.add(n);
        sawRelevant = true;
      }
    }
    // Debounced (not microtask) so rapidly mutating SPAs such as YouTube do not
    // queue a DOM walk behind every single insertion.
    if (sawRelevant && !shadowTimer) shadowTimer = setTimeout(flushShadowAdoption, 250);
  });

  if (document.documentElement) {
    domObserver.observe(document.documentElement, { childList: true, subtree: true });
  } else {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        if (!isContextAlive()) {
          teardownStaleInjector();
          return;
        }
        if (document.documentElement && domObserver) {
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
    applyElementCss,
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
      elementCss: currentElementCss,
      paused: isPaused,
    }),
    setPausedFlag: (v) => {
      isPaused = Boolean(v);
    },
  };
})();

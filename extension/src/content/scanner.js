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
  const ELEMENT_STYLE_ID = 'chroma-studio-element-rules';
  const INSPECTOR_HOST_ID = 'chroma-inspector-host';

  // Safety valves so a giant design system can never freeze the page or blow up
  // the message/storage payload. Real-world pages need far fewer than these.
  const MAX_VIRTUAL_TOKENS = 200;
  const MAX_HARDCODED_VALUES = 400;
  const MAX_BINDINGS_PER_TOKEN = 120;
  const MAX_SELECTORS_PER_TOKEN = 60;
  // Keeps the message/storage payload bounded on very large design systems.
  const MAX_TOTAL_BINDINGS = 1400;
  // Share of MAX_TOTAL_BINDINGS reserved for the surfaces that actually paint the
  // most pixels. The remainder is spent first-come, first-served as before.
  const AREA_RESERVE_RATIO = 0.5;
  const MAX_AREA_PROBES = 400;
  // Painted-colour census: one bounded walk of the rendered DOM ranks every token
  // by what the viewport actually paints, so primacy is a measurement, not a guess.
  const MAX_CENSUS_ELEMENTS = 2500;
  const CENSUS_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'BR', 'SVG', 'PATH']);
  // A repeated (selector, property) pair is collapsed into a pattern group.
  const GROUP_PATTERN_MIN = 3;
  let HARDCODED_ORDER = 0;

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
          const prevGroup = CURRENT_GROUP;
          CURRENT_GROUP = effectiveSel;
          flushDecls(effectiveSel, body, atStack);
          CURRENT_GROUP = prevGroup;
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

  // Elements tried when a custom property does not resolve on :root itself.
  const INHERIT_SAMPLE_LIMIT = 24;

  /**
   * Resolve a custom property the way the CASCADE paints it: walk the elements
   * matched by the declaring selectors plus the elements they inherit into, and
   * take the first value the registered-property machinery actually serializes.
   * This is what makes `.host { --theme-surface-surface: var(--a); }` (declared on
   * a wrapper, never on :root) a first-class token instead of an invisible one.
   */
  function findInheritedCustomProperty(key, selectors, limit = INHERIT_SAMPLE_LIMIT) {
    const tried = new Set();
    const consider = (el) => {
      if (!el || tried.has(el) || tried.size > limit) return null;
      tried.add(el);
      const value = (getComputedStyle(el).getPropertyValue(key) || '').trim();
      return value ? { value, el } : null;
    };
    for (const sel of selectors) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (let i = 0; i < nodes.length && tried.size <= limit; i++) {
        const hit = consider(nodes[i]);
        if (hit) return hit;
      }
    }
    // The value may be declared under a selector that only BODY inherits.
    return consider(document.body) || null;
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
        const prevGroup = CURRENT_GROUP;
        CURRENT_GROUP = sel;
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
        CURRENT_GROUP = prevGroup;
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

  const RE_CUSTOM_PROPERTY = /^--[\w-]+$/;
  const RE_CUSTOM_PROPERTY_USE = /^var\(\s*--[\w-]+/;

  /**
   * Weakest selector that still targets exactly one declared element: the tag plus
   * that element's own `class` / `id` / `style` attribute VALUES, never a
   * site-specific name. Fifth-class matches are rare, so it beats the element's
   * author CSS only when nothing more specific also styles it.
   */
  function fingerprintSelector(el) {
    const tag = String(el.localName || '').toLowerCase();
    if (!tag || tag === 'html' || tag === 'body') return null;
    const raw = [];
    const classAttr = el.getAttribute('class');
    if (classAttr) {
      for (const cls of classAttr.split(/\s+/)) {
        if (!cls || cls.length > 80) continue;
        raw.push('[class~="' + cls.replace(/["\\]/g, '\\  function virtualTokenKey(bucket, rgba) {') + '"]');
      }
    }
    for (const attr of ['id', 'style']) {
      const value = el.getAttribute(attr);
      if (value && value.length <= 200) raw.push('[' + attr + '="' + value.replace(/["\\]/g, '\\  function virtualTokenKey(bucket, rgba) {') + '"]');
    }
    // Bound the selector: an element with 40 classes must not emit a 4KB selector.
    const parts = Array.from(new Set(raw)).sort().slice(0, 3);
    if (!parts.length) return null;
    return tag + parts.join('');
  }

  // Selector -> painted area (px2) for the current scan run, filled once per scan.
  let BIND_AREA = new Map();

  /**
   * Largest painted area of every DISTINCT selector recorded in this scan. One
   * `querySelectorAll` + one rect read per selector is cheap at scan time and is
   * what lets the binding budget be spent on what the page actually paints.
   */
  function measureSelectorAreas(hardcoded) {
    const areas = new Map();
    let budget = MAX_AREA_PROBES;
    for (const entry of hardcoded.values()) {
      for (const b of entry.binds) {
        const sel = b.selector;
        if (!sel || areas.has(sel)) continue;
        if (budget <= 0) {
          areas.set(sel, 0);
          continue;
        }
        budget -= 1;
        let best = 0;
        try {
          const nodes = sel === 'html' || sel === 'body' ? [document.documentElement] : document.querySelectorAll(sel);
          for (const el of nodes) {
            const rect = el.getBoundingClientRect();
            const area = Math.max(0, rect.width) * Math.max(0, rect.height);
            if (area > best) best = area;
          }
        } catch (_) {
          best = 0;
        }
        areas.set(sel, best);
      }
    }
    return areas;
  }
  /**
   * Map every declaration that was lost to the binding/selector budget back onto
   * the element that actually paints it. Budgets are first-come, first-served, so
   * on a page with a long tail of tiny rules the largest painted surface can lose
   * its binding entirely (a 77k px2 translucent header on a 400-value page). The
   * declaration is still known, so it is re-bound to an attribute fingerprint of
   * the matched element - generic, no site knowledge.
   */
  function fillMissedBindings(hardcoded, virtualTokens, virtualByKey) {
    const boundSelectors = new Set();
    for (const t of virtualTokens) {
      for (const b of t.bindings) if (!b.weak) boundSelectors.add(b.selector);
    }
    // 1. Which recorded declarations never made it into a strong binding?
    const orphanSelectors = new Set();
    for (const entry of hardcoded.values()) {
      for (const b of entry.binds) {
        if (b.weak) continue;
        if (!boundSelectors.has(b.selector)) orphanSelectors.add(b.selector);
      }
    }
    const groups = new Set();
    for (const sel of orphanSelectors) if (sel.length <= 240) groups.add(sel);
    if (!groups.size) return 0;

    const areaOf = (sel) => {
      try {
        let best = 0;
        for (const el of document.querySelectorAll(sel)) {
          const rect = el.getBoundingClientRect();
          const area = Math.max(0, rect.width) * Math.max(0, rect.height);
          if (area > best) best = area;
        }
        return best;
      } catch (_) {
        return 0;
      }
    };
    const candidates = [];
    for (const sel of groups) {
      if (candidates.length >= MAX_AREA_PROBES) break;
      let el = null;
      try {
        el = document.querySelector(sel);
      } catch (_) {
        el = null;
      }
      if (!el) continue;
      const selector = fingerprintSelector(el);
      if (!selector || selector.length > 400) continue;
      candidates.push({ sel, selector, area: areaOf(sel) });
    }
    candidates.sort((a, b) => b.area - a.area);
    const fingerprintByGroup = new Map(candidates.map((c) => [c.sel, c.selector]));

    // 2. Re-probe ONLY the colours of lost-larger-area groups (bounded work).
    const wanted = new Set();
    let seen = 0;
    for (const c of candidates) {
      seen += 1;
      if (seen > 60) break;
      wanted.add(c.sel);
      void seen;
    }
    if (!wanted.size) return 0;
    const probe = document.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0;pointer-events:none;';
    (document.body || document.documentElement).appendChild(probe);
    const colorOf = (rawValue) => {
      try {
        probe.style.color = '';
        probe.style.color = rawValue;
        if (!probe.style.color) return null;
        const rgba = parseComputedCssColor(getComputedStyle(probe).color);
        if (!rgba || rgba.a <= 0.02) return null;
        return rgba;
      } catch (_) {
        return null;
      }
    };
    let added = 0;
    try {
      for (const entry of hardcoded.values()) {
        const lost = entry.binds.filter((b) => !b.weak && wanted.has(b.selector));
        if (!lost.length) continue;
        const rgba = colorOf(entry.rawValue);
        if (!rgba) continue;
        for (const bind of lost) {
          const bucket = bucketForBinding(bind.property, bind.selector);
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
              originalOklch: rgbToOklch(rgba.r, rgba.g, rgba.b, rgba.a),
              selectors: [],
              usedOn: [],
              sourceType: 'hardcoded',
              virtualCategory: BUCKET_CATEGORY[bucket] || 'Surfaces',
              bindings: [],
            };
            virtualByKey.set(key, tok);
            virtualTokens.push(tok);
          }
          if (tok.usedOn.indexOf(bind.property) === -1) tok.usedOn.push(bind.property);
          if (tok.bindings.length >= MAX_BINDINGS_PER_TOKEN) continue;
          if (tok.bindings.some((b) => b.selector === bind.selector && b.property === bind.property)) continue;
          tok.bindings.push({
            selector: (pick && pick.selector) || bind.selector,
            property: bind.property,
            at: bind.at,
            weak: true,
          });
          added += 1;
        }
      }
    } finally {
      if (probe.parentNode) probe.parentNode.removeChild(probe);
    }
    return added;
  }

  /**
   * Selector groups: a design system often repeats one pattern hundreds of times
   * (`table[bgcolor] table`, `ol > li:nth-child(2) span`). Those collapses keep
   * the binding budget for the rules that actually paint large areas.
   */
  function groupBindings(list, restoreAll) {
    // Group a duplicated rule only when it is genuinely a pattern: repeated as one
    // longhand, and never a shorthand (a multi-value border or transition rule is
    // distinct per element even when the longhands happen to agree).
    const patterns = new Map();
    for (const b of list) {
      const key = b.bind.selector + '\u0000' + b.bind.property;
      patterns.set(key, (patterns.get(key) || 0) + 1);
    }
    const duplicated = new Set();
    for (const b of list) {
      const key = b.bind.selector + '\u0000' + b.bind.property;
      if ((patterns.get(key) || 0) >= GROUP_PATTERN_MIN) duplicated.add(b.bind.group || b.bind.selector);
    }
    const byKey = new Map();
    for (const b of list) {
      const key = b.selector + '\u0000' + b.property;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(b);
    }
    const out = [];
    for (const [key, group] of byKey) {
      if (!duplicated.has(group[0].bind.group || group[0].bind.selector)) {
        out.push(...group);
        continue;
      }
      const ordered = group.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
      const kept = restoreAll ? ordered : ordered.slice(0, Math.ceil(GROUP_PATTERN_MIN / 2));
      out.push(...kept);
    }
    return out;
  }
  function virtualTokenKey(bucket, rgba) {
    const a = rgba.a == null ? 1 : clamp(rgba.a, 0, 1);
    const suffix = a < 0.999 ? `-a${Math.max(1, Math.round(a * 100))}` : '';
    return `--ntb-${bucket}-${hex2(rgba.r)}${hex2(rgba.g)}${hex2(rgba.b)}${suffix}`;
  }

  /**
   * Walk the visible DOM once (bounded) and total, per resolved colour, the area it
   * paints as a background and how many visible elements draw it as text. Tokens
   * are then stably sorted so the most-painted colours come first. Pure
   * measurement: no colour is changed, nothing is dropped.
   */
  function rankByPaint(tokens) {
    if (!document.body || !tokens.length) return;
    const bgArea = new Map();
    const inkHits = new Map();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const all = document.body.getElementsByTagName('*');
    const limit = Math.min(all.length, MAX_CENSUS_ELEMENTS);
    for (let i = 0; i < limit; i++) {
      const el = all[i];
      if (CENSUS_SKIP_TAGS.has(el.tagName)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility !== 'visible' || cs.display === 'none') continue;
      const bg = parseComputedCssColor(cs.backgroundColor);
      if (bg && bg.a > 0.5) {
        const k = colorKeyOf(rgbToOklch(bg.r, bg.g, bg.b, bg.a));
        bgArea.set(k, (bgArea.get(k) || 0) + Math.min(rect.width, vw) * Math.min(rect.height, vh));
      }
      let hasText = false;
      for (const node of el.childNodes) {
        if (node.nodeType === 3 && node.nodeValue.trim()) {
          hasText = true;
          break;
        }
      }
      if (hasText) {
        const ink = parseComputedCssColor(cs.color);
        if (ink && ink.a > 0.5) {
          const k = colorKeyOf(rgbToOklch(ink.r, ink.g, ink.b, ink.a));
          inkHits.set(k, (inkHits.get(k) || 0) + 1);
        }
      }
    }
    for (const t of tokens) {
      const k = t.originalOklch ? colorKeyOf(t.originalOklch) : '';
      t.paintArea = Math.round(bgArea.get(k) || 0);
      t.inkHits = inkHits.get(k) || 0;
    }
    // Stable sort: painted first (by area, then text hits); unpainted keep scan order.
    const order = new Map(tokens.map((t, i) => [t, i]));
    tokens.sort((a, b) => b.paintArea - a.paintArea || b.inkHits - a.inkHits || order.get(a) - order.get(b));
    // Alias groups: tokens that resolve to the same colour share one leader (the first
    // one in rank order). Followers carry `sameColorAs` so a UI can collapse them.
    const leaderByKey = new Map();
    for (const t of tokens) {
      const k = t.originalOklch ? colorKeyOf(t.originalOklch) : '';
      if (!k) continue;
      if (!leaderByKey.has(k)) leaderByKey.set(k, t.key);
      else t.sameColorAs = leaderByKey.get(k);
    }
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
  // Enclosing selector list of the rule currently being walked. A declaration that
  // loses the binding budget can still be tied to the element that paints it,
  // because the group it belongs to is known when it is recorded.
  let CURRENT_GROUP = '';

  function recordHardcoded(hardcoded, selector, prop, rawValue, atStack, opts) {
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
    const bind = { selector, property: longhand, at };
    // Weak bindings mirror a presentational hint: they must beat the hint but
    // lose to the site's own author CSS, exactly like the hint itself would.
    if (opts && opts.weak) bind.weak = true;
    if (CURRENT_GROUP) bind.group = CURRENT_GROUP;
    bind.order = HARDCODED_ORDER++;
    entry.binds.push(bind);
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
      samples: ['body', 'p', 'li', 'ol', 'ul', 'td', 'dd'],
      bind: ['html', 'body', 'p', 'li', 'ol', 'ul', 'dd', 'dt', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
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
    const ownSheets = [OVERRIDE_STYLE_ID, BINDINGS_STYLE_ID, ELEMENT_STYLE_ID]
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

        // Read computed property value from :root or matching selector element.
        // `style.getPropertyValue` is the AUTHORED value, while `getComputedStyle`
        // serializes a registered custom property to an EMPTY string, so tokens
        // whose value never lands on :root itself (declared on a class, inherited
        // or expanded from var()/color-mix()/light-dark()) must be resolved through
        // real elements that inherit it.
        let targetEl = rootEl;
        let computedVal = rootComputed ? (rootComputed.getPropertyValue(key) || '').trim() : '';
        if (!computedVal && selectors.length) {
          targetEl = findSampleElementForSelectors(selectors);
          if (targetEl) computedVal = getComputedStyle(targetEl).getPropertyValue(key).trim();
        }
        if (!computedVal && selectors.length) {
          const inherited = findInheritedCustomProperty(key, selectors);
          if (inherited) {
            computedVal = inherited.value;
            targetEl = inherited.el;
          }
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

      // ---- Pass B0: HTML presentational background attributes ----
      // Legacy table layouts paint surfaces with the HTML `bgcolor` attribute
      // instead of a CSS declaration. Without this pass those elements are
      // invisible to the classifier and keep their original colour forever
      // (e.g. a page background table that stays beige while everything else
      // themes). Attribute selectors keep the fix generic: no per-site
      // selectors, one binding per distinct declared value, and the value
      // flows through the exact same synthesized-token path as a CSS
      // `background-color` declaration.
      if (hardcoded.size < MAX_HARDCODED_VALUES) {
        const bgAttrEls = document.querySelectorAll('[bgcolor]');
        for (let i = 0; i < bgAttrEls.length && i < 800; i++) {
          const el = bgAttrEls[i];
          const raw = el.getAttribute('bgcolor');
          if (!raw) continue;
          const tag = (el.tagName || '').toLowerCase();
          if (!tag) continue;
          const escaped = raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          // Legacy markup often omits the '#'. The CSS probe would reject the
          // bare form, so normalise it for parsing while the selector keeps the
          // literal attribute value (attribute matching is a string match).
          const probeValue = /^[0-9a-fA-F]{3,8}$/.test(raw) ? '#' + raw.toLowerCase() : raw;
          recordHardcoded(hardcoded, tag + '[bgcolor="' + escaped + '"]', 'background-color', probeValue, [], { weak: true });
        }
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

      // Area of every distinct selector, measured once per scan (the scan itself is
      // throttled by the caller, so this never runs on the paint path).
      BIND_AREA = measureSelectorAreas(hardcoded);

      const ALL_BINDS = [];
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
          // The binding budget is spent in AREA order below, never first-come
          // first-served: a page's largest painted surface must not lose its rule
          // to a long tail of tiny declarations that happen to come first.
          ALL_BINDS.push({ bind, tok, area: BIND_AREA.get(bind.selector) || 0 });
        }
      }

      // Group collapses: a pattern repeated hundreds of times keeps a couple of
      // representatives, so the budget below reaches the rare large surfaces.
      const grouped = groupBindings(ALL_BINDS, false);
      grouped.sort((a, b) => b.area - a.area || (a.bind.order || 0) - (b.bind.order || 0));
      const reserve = Math.floor(MAX_TOTAL_BINDINGS * AREA_RESERVE_RATIO);
      for (let i = 0; i < grouped.length; i++) {
        const { bind, tok } = grouped[i];
        if (tok.selectors.indexOf(bind.selector) === -1 && tok.selectors.length < MAX_SELECTORS_PER_TOKEN) {
          tok.selectors.push(bind.selector);
        }
        // Large painted areas are admitted regardless of arrival order.
        if (i >= reserve && totalBindings >= MAX_TOTAL_BINDINGS) continue;
        if (tok.bindings.length >= MAX_BINDINGS_PER_TOKEN) continue;
        const atKey = (bind.at || []).join(' ');
        if (tok.bindings.some((b) => b.selector === bind.selector && b.property === bind.property && (b.at || []).join(' ') === atKey)) {
          continue;
        }
        tok.bindings.push({ selector: bind.selector, property: bind.property, at: bind.at, weak: bind.weak === true });
        totalBindings += 1;
      }

      // Generic fallback: a declaration the budget dropped is re-bound to an
      // attribute fingerprint of the element that actually paints it.
      totalBindings += fillMissedBindings(hardcoded, virtualTokens, virtualByKey);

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
      rankByPaint(tokens);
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

  // ---- Painted pair census (measurement only; classified by src/engine/roles.js) ----
  // For each visible text run, measure the ink actually painted and the surface it
  // sits on (ancestor backgrounds composited, alpha included). Results are grouped
  // so the pure role module can score each distinct pair once. Read-only: no
  // stylesheet is touched and no token is created.
  const PAIR_MAX_DEPTH = 80;
  const PAIR_MAX_ENTRIES = 300;
  const PAIR_SKIP_TAGS = CENSUS_SKIP_TAGS;

  function overRgb(top, under) {
    const a = top.a;
    return { r: top.r * a + under.r * (1 - a), g: top.g * a + under.g * (1 - a), b: top.b * a + under.b * (1 - a), a: 1 };
  }

  function wcagRatio(c1, c2) {
    const l1 = srgbLuminance(c1);
    const l2 = srgbLuminance(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function collectPaintedPairs(options = {}) {
    const siteMode = options.siteMode || detectSiteMode();
    const canvas = canvasFallbackColor(siteMode) || (siteMode === 'light' ? { r: 255, g: 255, b: 255, a: 1 } : { r: 18, g: 18, b: 18, a: 1 });
    const memo = new WeakMap();
    // Effective surface under `el`: its own opaque/translucent backgrounds composited
    // over the parent's effective surface. `image` is true if any layer above the
    // canvas carries a background-image, so the pair is "not guaranteed".
    const surfaceOf = (el, depth) => {
      if (!el || el.nodeType !== 1) return { c: canvas, image: false };
      const hit = memo.get(el);
      if (hit) return hit;
      let out;
      if (depth > PAIR_MAX_DEPTH) {
        out = { c: canvas, image: false };
      } else {
        const parent = el === document.documentElement ? null : el.parentElement;
        const up = parent ? surfaceOf(parent, depth + 1) : { c: canvas, image: false };
        const cs = getComputedStyle(el);
        const own = parseComputedCssColor(cs.backgroundColor);
        const hasImg = !!cs.backgroundImage && cs.backgroundImage !== 'none';
        out = { c: own && own.a > 0 ? overRgb(own, up.c) : up.c, image: up.image || hasImg };
      }
      memo.set(el, out);
      return out;
    };

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const all = document.body ? document.body.getElementsByTagName('*') : [];
    const limit = Math.min(all.length, MAX_CENSUS_ELEMENTS);
    const groups = new Map();
    let sampled = 0;
    for (let i = 0; i < limit; i++) {
      const el = all[i];
      if (PAIR_SKIP_TAGS.has(el.tagName)) continue;
      let hasText = false;
      for (const node of el.childNodes) {
        if (node.nodeType === 3 && node.nodeValue.trim()) {
          hasText = true;
          break;
        }
      }
      if (!hasText) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility !== 'visible' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
      const ink = parseComputedCssColor(cs.color);
      if (!ink) continue;
      const surface = surfaceOf(el, 0);
      const painted = overRgb({ ...ink, a: ink.a }, surface.c);
      const ratio = wcagRatio(painted, surface.c);
      const fontPx = Math.round(parseFloat(cs.fontSize) || 16);
      const fontWeight = parseInt(cs.fontWeight, 10) || 400;
      const isLink = !!el.closest('a[href]');
      const role = (el.getAttribute('role') || '').trim().split(/\s+/)[0].toLowerCase();
      const isControl = el.tagName === 'BUTTON' || el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || role === 'button';
      const inkKey = [Math.round(painted.r), Math.round(painted.g), Math.round(painted.b)].join(',');
      const bgKey = [Math.round(surface.c.r), Math.round(surface.c.g), Math.round(surface.c.b)].join(',');
      const key = [el.tagName, role, isLink ? 1 : 0, isControl ? 1 : 0, fontPx, fontWeight, inkKey, bgKey, surface.image ? 1 : 0].join('|');
      sampled++;
      const area = Math.min(rect.width, vw) * Math.min(rect.height, vh);
      let g = groups.get(key);
      if (!g) {
        g = {
          tag: el.tagName, role, isLink, isControl, fontPx, fontWeight,
          ink: inkKey, bg: bgKey, image: !!surface.image, ratio: Math.round(ratio * 100) / 100, count: 0, area: 0,
        };
        groups.set(key, g);
      }
      g.count++;
      g.area += Math.round(area);
    }
    const pairs = [...groups.values()].sort((a, b) => b.area - a.area).slice(0, PAIR_MAX_ENTRIES);
    return { siteMode, scanned: limit, sampled, groups: groups.size, truncated: groups.size > PAIR_MAX_ENTRIES, pairs };
  }

  window.__ChromaScanner = {
    scanPageTokens,
    detectSiteMode,
    collectPaintedPairs,
  };
})();

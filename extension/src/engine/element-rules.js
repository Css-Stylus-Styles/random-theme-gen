/**
 * @file element-rules.js
 * Responsibility: Semantic HTML element groups (Paragraphs, Headings, Links,
 * Quotes, Code, Buttons, Rules + user custom selectors), cascade-safe CSS rule
 * generation, and WCAG-aware single-element colour shuffling.
 *
 * Why a separate layer exists: on real sites `p`, `h1` and `li` frequently share
 * ONE custom property (`--text-primary`, `--color-base`). Locking or shuffling
 * that variable freezes / mutates all of them. So semantic groups own their own
 * `--ntb-el-<group>-<prop>` variables, emitted into a dedicated stylesheet that
 * wins the cascade by source order, and each group only emits CSS while it is
 * locked or customised.
 *
 * Key invariants:
 * - Rule order is strictly bottom-up by nesting: paragraphs -> headings -> quotes
 *   -> code -> links -> buttons -> dividers -> custom. An `<a>` inside `<p>` or
 *   `<h2>` therefore stays link-coloured instead of inheriting the parent rule.
 * - Selectors are boosted with the same `:not(#_#_)` trick `injector.js` uses, so
 *   the element layer ties on specificity with the token sheet and wins purely
 *   by being emitted later. Without that, `:is(p):not(#_#_)` in the token sheet
 *   would beat a plain `p { color }` and element locks would silently no-op.
 * - Links exclude button-styled anchors so recolouring text links never breaks
 *   CTA label contrast.
 * - Groups with no lock and no custom values emit ZERO CSS.
 * - The declaration block selector is exactly `ELEMENT_DECL_SELECTOR`; the
 *   injector derives its Shadow DOM copy with one substitution (`:host, :root`)
 *   instead of duplicating the generator.
 *
 * Zero DOM, zero storage: pure functions only, so this is trivially testable.
 */

import {
  clamp,
  normaliseHue,
  gamutSafeCss,
  parseOklch,
  getContrastRatio,
  oklchToHex,
} from './color-math.js';
import { computeReadingContrastBand, clampOklchToContrastBand } from './contrast-harmony.js';

/** Declaration block selector for the document sheet. Mirrored for shadow DOM. */
export const ELEMENT_DECL_SELECTOR = ':root, html, body';

/**
 * Built-in semantic element groups, ordered strictly by safe cascade order.
 * Earlier entries are broader containers; later entries are inner/interactive.
 */
export const ELEMENT_GROUPS = Object.freeze([
  {
    id: 'paragraphs',
    label: 'Text & Lists',
    badge: 'p · li',
    role: 'text',
    props: ['color'],
    selector: 'p, li, ol, ul, dd, dt',
    sampleSelector: 'p',
    description: 'Body copy, lists and reading text',
  },
  {
    id: 'headings',
    label: 'Headings',
    badge: 'h1–h6',
    role: 'heading',
    props: ['color'],
    selector: 'h1, h2, h3, h4, h5, h6',
    sampleSelector: 'h1, h2, h3',
    description: 'Page titles and section headings',
  },
  {
    id: 'quotes',
    label: 'Blockquotes',
    badge: 'quote',
    role: 'surface-accent',
    props: ['color', 'background-color', 'border-left-color'],
    selector: 'blockquote',
    sampleSelector: 'blockquote',
    description: 'Callouts and quoted passages',
  },
  {
    id: 'code',
    label: 'Code Blocks',
    badge: 'code',
    role: 'surface-code',
    props: ['color', 'background-color'],
    selector: 'pre, code, kbd, samp',
    sampleSelector: 'pre, code',
    description: 'Inline code and preformatted snippets',
  },
  {
    id: 'links',
    label: 'Links',
    badge: 'a',
    role: 'accent',
    props: ['color'],
    // Button-styled anchors are excluded so nav/CTA labels keep their contrast.
    selector:
      'a:not([role="button"]):not([class*="btn"]):not([class*="button"]), ' +
      'a:link:not([role="button"]):not([class*="btn"]):not([class*="button"])',
    visitedSelector:
      'a:visited:not([role="button"]):not([class*="btn"]):not([class*="button"])',
    sampleSelector: 'a[href]:not([role="button"])',
    description: 'Hyperlinks across the page (visited auto-tinted)',
  },
  {
    id: 'buttons',
    label: 'Buttons',
    badge: 'btn',
    role: 'action',
    props: ['background-color', 'color'],
    selector:
      'button:not([aria-hidden="true"]), input[type="submit"], input[type="button"], [role="button"]',
    sampleSelector: 'button',
    description: 'Interactive buttons and submit controls',
  },
  {
    id: 'dividers',
    label: 'Borders & Rules',
    badge: 'hr',
    role: 'border',
    props: ['border-color'],
    selector: 'hr, table, th, td',
    sampleSelector: 'hr, td',
    description: 'Horizontal rules and table borders',
  },
]);

export const ELEMENT_GROUP_MAP = Object.freeze(
  Object.fromEntries(ELEMENT_GROUPS.map((g) => [g.id, g])),
);

/** Properties a user-defined custom selector may drive. */
export const CUSTOM_PROP_KINDS = Object.freeze({
  text: { label: 'Text', props: ['color'] },
  background: { label: 'Background', props: ['background-color'] },
  border: { label: 'Border', props: ['border-color'] },
});

/**
 * State shape for one element rule (persisted in snapshots, drafts and themes):
 * {
 *   id: 'links',                 // built-in group id OR 'custom_<slug>'
 *   label: 'Links',
 *   selector: 'a:not(...)',      // custom selector for user-defined rules
 *   props: ['color'],            // properties controlled
 *   locked: false,               // when true, survives every full-page shuffle
 *   active: false,               // true when locked OR solo-shuffled / hand-picked
 *   values: { color: 'oklch(...)' }
 * }
 */

export function elementVarName(groupId, prop) {
  const safeId = String(groupId).replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
  const safeProp = String(prop).replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
  return `--ntb-el-${safeId}-${safeProp}`;
}

/** Deep clone of an element-rules map (plain data, so JSON is enough). */
export function cloneElementRules(rules) {
  if (!rules || typeof rules !== 'object') return {};
  try {
    return JSON.parse(JSON.stringify(rules));
  } catch (_) {
    return {};
  }
}

/**
 * Selector safety guard for user-entered CSS selectors. Rejects anything that
 * could break out of a declaration block or inject a second stylesheet, and
 * caps length so a pasted essay cannot bloat every theme record.
 */
export function sanitizeCustomSelector(input) {
  let sel = String(input == null ? '' : input).trim();
  if (!sel || sel.length > 200) return null;
  if (/[{}();\\<>]/.test(sel)) return null;
  if (/@|url\s*\(|expression|javascript:/i.test(sel)) return null;
  // Collapse whitespace so `p  >  a` and `p > a` are the same rule.
  sel = sel.replace(/\s+/g, ' ');
  return sel || null;
}

/** Build a state entry for a user-defined selector. */
export function makeCustomElementRule(input, propKind = 'text', label = '') {
  const selector = sanitizeCustomSelector(input);
  if (!selector) return null;
  const kind = CUSTOM_PROP_KINDS[propKind] ? propKind : 'text';
  const slug = selector.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40);
  return {
    id: `custom-${slug || 'rule'}-${kind}`,
    label: String(label || '').trim() || selector,
    selector,
    props: [...CUSTOM_PROP_KINDS[kind].props],
    custom: true,
    propKind: kind,
    locked: false,
    active: false,
    values: {},
  };
}

/** A selector list boosted to tie with the token sheet, so source order wins. */
function boost(selector) {
  const sel = String(selector || '').trim();
  if (!sel) return '';
  return `:is(${sel}):not(#_#_)`;
}

/**
 * Build the complete CSS text for `#chroma-studio-element-rules`.
 * Emits ONLY active (locked or customised) groups so untouched elements follow
 * the normal site theme with zero overhead.
 *
 * @param {Record<string, object>} elementRules
 * @param {'doc'|'shadow'} [scope] Shadow scope swaps the declaration selector.
 */
export function buildElementRulesCss(elementRules = {}, scope = 'doc') {
  const varDecls = [];
  const ruleBlocks = [];

  const orderedIds = [
    ...ELEMENT_GROUPS.map((g) => g.id),
    ...Object.keys(elementRules || {}).filter((id) => !ELEMENT_GROUP_MAP[id]),
  ];

  for (const id of orderedIds) {
    const rule = elementRules[id];
    if (!rule || !rule.active || !rule.values) continue;

    const builtin = ELEMENT_GROUP_MAP[id];
    const selector = (rule.selector || (builtin && builtin.selector) || '').trim();
    if (!selector) continue;

    const propLines = [];
    for (const [prop, val] of Object.entries(rule.values)) {
      if (!val || typeof val !== 'string') continue;
      // Strip declaration-breaking characters, as the token path does.
      const cleanVal = val.replace(/[;{}]/g, '').trim();
      if (!cleanVal) continue;
      const varName = elementVarName(id, prop);
      varDecls.push(`  ${varName}: ${cleanVal} !important;`);
      propLines.push(`  ${prop}: var(${varName}) !important;`);
    }
    if (!propLines.length) continue;

    ruleBlocks.push(`${boost(selector)} {\n${propLines.join('\n')}\n}`);

    // Subtle visited companion: distinguishable yet harmonious with the link.
    if (id === 'links' && builtin?.visitedSelector && rule.values.color && !rule.values['visited-color']) {
      const ok = parseOklch(rule.values.color);
      if (ok) {
        const visitedVar = elementVarName(id, 'visited-color');
        const visitedCss = gamutSafeCss(
          clamp(ok.l + (ok.l > 0.5 ? -0.08 : 0.08), 0.12, 0.92),
          clamp(ok.c * 0.82, 0, 0.35),
          normaliseHue(ok.h + 28),
        );
        varDecls.push(`  ${visitedVar}: ${visitedCss} !important;`);
        ruleBlocks.push(`${boost(builtin.visitedSelector)} {\n  color: var(${visitedVar}) !important;\n}`);
      }
    }
  }

  if (!varDecls.length) return '';
  const declSelector = scope === 'shadow' ? ':host, :root' : ELEMENT_DECL_SELECTOR;
  return `${declSelector} {\n${varDecls.join('\n')}\n}\n\n${ruleBlocks.join('\n\n')}`;
}

/**
 * Hand a previously generated document sheet to the Shadow DOM scope. Kept here
 * (not in the injector) so the substitution is covered by the module's tests.
 */
export function toShadowElementCss(docCss) {
  if (!docCss) return '';
  const prefix = `${ELEMENT_DECL_SELECTOR} {`;
  return docCss.startsWith(prefix) ? `:host, :root {${docCss.slice(prefix.length)}` : docCss;
}

/** How many groups currently paint anything (drives the panel badge). */
export function activeElementRuleCount(elementRules = {}) {
  return Object.values(elementRules || {}).filter((r) => r && r.active).length;
}

/**
 * A full-page Shuffle/Generate must repaint everything EXCEPT what the user
 * locked. Solo-shuffled-but-unlocked groups reset cleanly so no stale override
 * stays stuck on top of the fresh palette.
 */
export function resetUnlockedElementRules(elementRules = {}) {
  let changed = false;
  const out = {};
  for (const [id, rule] of Object.entries(elementRules || {})) {
    if (!rule) continue;
    if (rule.locked && rule.active) {
      out[id] = rule;
      continue;
    }
    if (rule.active || (rule.values && Object.keys(rule.values).length)) changed = true;
    if (rule.custom) {
      // A custom selector with no lock has nothing left to say; drop it so the
      // custom list only holds rules that are actually doing something.
      changed = true;
      continue;
    }
    out[id] = { ...rule, active: false, values: {} };
  }
  return { rules: out, changed };
}

/**
 * Roll a fresh, readable OKLCH colour for ONE element group, respecting the
 * current page background for WCAG contrast (unless the guardrail is off).
 */
export function shuffleElementRuleValues(groupId, {
  pageBgCss = 'oklch(0.16 0.01 260)',
  mode = 'full',
  contrastOn = true,
  props: customProps = null,
  refTextCss = null,
} = {}) {
  const builtin = ELEMENT_GROUP_MAP[groupId];
  const role = builtin ? builtin.role : 'text';
  const props = customProps || (builtin ? builtin.props : ['color']);

  const bgOk = parseOklch(pageBgCss) || { l: 0.16, c: 0.01, h: 260 };
  const isDarkBg = bgOk.l < 0.5;
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);

  const ensureReadable = (l, c, h, refBgCss, minRatio = 4.5) => {
    if (!contrastOn) return gamutSafeCss(l, c, h);
    let curL = l;
    const dir = (parseOklch(refBgCss)?.l ?? bgOk.l) < 0.5 ? 1 : -1;
    for (let i = 0; i < 40; i++) {
      const css = gamutSafeCss(curL, c, h);
      if (getContrastRatio(refBgCss, css) >= minRatio) return css;
      curL = clamp(curL + dir * 0.025, 0.03, 0.98);
    }
    return gamutSafeCss(curL, c, h);
  };

  const hue = Math.floor(Math.random() * 360);
  const out = {};

  if (!builtin) {
    // User-defined selector: honour exactly the properties they chose.
    if (props.includes('color')) {
      out.color = ensureReadable(isDarkBg ? 0.86 : 0.2, rand(0.04, 0.18), hue, pageBgCss, 4.5);
    }
    if (props.includes('background-color')) {
      out['background-color'] = gamutSafeCss(
        isDarkBg ? rand(0.18, 0.32) : rand(0.84, 0.95),
        rand(0.02, 0.08),
        hue,
      );
    }
    if (props.includes('border-color')) {
      out['border-color'] = gamutSafeCss(isDarkBg ? 0.38 : 0.7, rand(0.01, 0.06), hue);
    }
    return out;
  }

  if (role === 'accent') {
    const c = mode === 'pastel' ? rand(0.06, 0.11) : mode === 'rich' ? rand(0.16, 0.25) : rand(0.11, 0.22);
    const l = isDarkBg ? rand(0.68, 0.84) : rand(0.32, 0.52);
    out.color = ensureReadable(l, c, hue, pageBgCss, 4.5);
  } else if (role === 'heading') {
    const c = mode === 'creative' ? rand(0.08, 0.22) : mode === 'pastel' ? rand(0.04, 0.1) : rand(0.02, 0.14);
    const l = isDarkBg ? rand(0.78, 0.96) : rand(0.12, 0.34);
    out.color = ensureReadable(l, c, hue, pageBgCss, 4.5);
  } else if (role === 'text') {
    const c = mode === 'creative' ? rand(0.04, 0.12) : rand(0.008, 0.055);
    const l = isDarkBg ? rand(0.8, 0.94) : rand(0.14, 0.3);
    out.color = ensureReadable(l, c, hue, pageBgCss, 4.5);
  } else if (role === 'action') {
    const c = mode === 'pastel' ? rand(0.06, 0.12) : rand(0.12, 0.24);
    const fillL = mode === 'pastel' ? rand(0.76, 0.86) : rand(0.38, 0.68);
    const fillCss = gamutSafeCss(fillL, c, hue);
    const textL = fillL > 0.6 ? 0.16 : 0.96;
    out['background-color'] = fillCss;
    out.color = ensureReadable(textL, 0.02, hue, fillCss, 4.5);
  } else if (role === 'surface-code' || role === 'surface-accent') {
    const surfL = isDarkBg
      ? clamp(bgOk.l + rand(0.06, 0.14), 0.12, 0.4)
      : clamp(bgOk.l - rand(0.04, 0.1), 0.72, 0.95);
    const surfC = mode === 'creative' ? rand(0.03, 0.09) : rand(0.01, 0.035);
    const surfCss = gamutSafeCss(surfL, surfC, hue);
    out['background-color'] = surfCss;
    out.color = ensureReadable(isDarkBg ? 0.88 : 0.22, rand(0.02, 0.08), hue, surfCss, 4.5);
    if (props.includes('border-left-color')) {
      out['border-left-color'] = gamutSafeCss(isDarkBg ? 0.68 : 0.45, rand(0.1, 0.2), hue);
    }
  } else if (role === 'border') {
    const l = isDarkBg ? rand(0.3, 0.52) : rand(0.62, 0.82);
    out['border-color'] = gamutSafeCss(l, rand(0.01, 0.08), hue);
  }

  // Reading-contrast parity for solo-shuffled links / paragraphs: keep the
  // rolled colour inside the harmonized band around the page's body text.
  if (refTextCss && contrastOn && out.color && (groupId === 'links' || groupId === 'paragraphs')) {
    const ok = parseOklch(out.color);
    if (ok) {
      const refRatio = getContrastRatio(pageBgCss, refTextCss);
      if (Number.isFinite(refRatio) && refRatio >= 2) {
        const band =
          groupId === 'links'
            ? computeReadingContrastBand(refRatio, 4.5, mode)
            : {
                minRatio: Math.max(4.5, refRatio * 0.9),
                maxRatio: Math.min(21, refRatio * 1.1),
                idealRatio: refRatio,
              };
        const adjusted = clampOklchToContrastBand(ok, pageBgCss, band);
        out.color = gamutSafeCss(adjusted.l, adjusted.c, adjusted.h);
      }
    }
  }

  return out;
}

/** Hex for a `<input type="color">`, or null when the value is unparseable. */
export function elementValueHex(value) {
  const ok = parseOklch(value);
  return ok ? oklchToHex(ok.l, ok.c, ok.h) : null;
}

/** OKLCH string from a hex swatch pick. */
export function hexToElementValue(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || ''));
  if (!m) return null;
  const r = parseInt(m[1], 16);
  const g = parseInt(m[2], 16);
  const b = parseInt(m[3], 16);
  const lin = (v) => {
    const n = v / 255;
    return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  const lr = lin(r);
  const lg = lin(g);
  const lb = lin(b);
  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const hue = normaliseHue((Math.atan2(bb, a) * 180) / Math.PI);
  return gamutSafeCss(clamp(L, 0, 1), Math.sqrt(a * a + bb * bb), hue);
}

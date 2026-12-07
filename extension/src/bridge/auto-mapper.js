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

// Name evidence is matched per segment (`--bg-primary` -> [bg, primary]) so that
// substrings never leak across words (`tab` in `table`, `ink` in `link`, `line`
// in `inline`, `bg` inside `--icon-bg`). A segment that names a surface, text,
// border, accent or status role outweighs a bare action word such as `primary`.
const SEGMENT_RULES = [
  ['Status', /^(success|valid|positive|ok|passed|online|green|warn|warning|caution|pending|amber|yellow|orange|danger|error|err|fail|failed|critical|invalid|alert|destructive|red|negative)$/],
  ['Borders', /^(border|borders|divider|separator|hairline|stroke|outline|ring|rule|line|underline)$/],
  ['Text', /^(text|txt|fg|foreground|ink|font|title|heading|label|muted|subtle|placeholder|caption|icon|glyph|copy|on)$/],
  ['Surfaces', /^(bg|background|backgrounds|surface|surfaces|canvas|base|card|panel|modal|dialog|popover|menu|sheet|header|nav|sidebar|footer|well|elevated|elevation|layer|overlay|backdrop|scrim|wash|hover|page|paper|container)$/],
  ['Actions', /^(btn|button|buttons|cta|action|actions|control|controls|interactive|chip|pill|tab|switch|toggle|ghost|neutral)$/],
  ['Accent', /^(accent|brand|highlight|marker|badge|link|anchor|focus|tint|promo|selection)$/],
];
// Action words that are common in both Actions and Text/Surface names. They only
// count toward Actions when nothing more specific is present.
const SOFT_ACTION = /^(primary|secondary)$/;
// Control family words (Actions segment rule) and content words (Text segment rule).
const CONTROL_SEGMENT = SEGMENT_RULES[4][1];
const TEXT_SEGMENT = SEGMENT_RULES[2][1];

const RE_STATUS_SUCCESS = /(success|valid|positive|ok\b|passed|online|green)/i;
const RE_STATUS_WARNING = /(warn|warning|caution|pending|amber|yellow|orange)/i;
const RE_STATUS_DANGER = /(danger|error|err\b|fail|critical|invalid|alert|destructive|red)/i;

const CATEGORY_PRIORITY = ['Status', 'Borders', 'Text', 'Surfaces', 'Actions', 'Accent'];

function segmentsOf(name) {
  return String(name)
    .replace(/^--/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

// A "subtle"/"neutral" segment is a tone word: it colours a surface, an ink or a
// control depending entirely on what the variable PAINTS, so it is never a vote
// for the Text family (`--background-color-neutral-subtle`).
const AMBIGUOUS_TONE_SEGMENTS = new Set(['subtle', 'neutral', 'soft', 'quiet']);

/** True when the name itself points at a control (`--primary`, `--btn-text`). */
function controlFamily(name) {
  return segmentsOf(name).some((seg) => CONTROL_SEGMENT.test(seg) || SOFT_ACTION.test(seg));
}

/**
 * Tone encoded by a name. Design systems reuse one word for both a family and
 * its faded step (`--muted`, `--muted-foreground`, `subtle`), so a tone is a hint
 * about WHICH member of a family is meant, never about the family itself.
 */
function weakTone(name) {
  const low = String(name).toLowerCase();
  if (/subtle|soft|quiet/.test(low)) return 'subtle';
  if (/muted|faint|dim|disabled|tertiary/.test(low)) return 'muted';
  return null;
}

function nameScores(name) {
  const scores = { Surfaces: 0, Text: 0, Actions: 0, Borders: 0, Accent: 0, Status: 0 };
  const segs = segmentsOf(name);
  for (const seg of segs) {
    if (AMBIGUOUS_TONE_SEGMENTS.has(seg)) continue;
    for (const [category, re] of SEGMENT_RULES) {
      // Status words are explicit semantics (`--status-ok-text` is a status, not text).
      if (re.test(seg)) scores[category] += category === 'Status' ? 8 : 3;
    }
    if (SOFT_ACTION.test(seg)) scores.Actions += 1;
  }
  // Control content (`--btn-primary-text`, `--chip-fg`) belongs to the control, so
  // the text word inside an action name is an Actions signal, not a Text signal.
  // Tone words are excluded: `--background-color-neutral-subtle` is not a control.
  const hasStrongAction = segs.some((seg) => CONTROL_SEGMENT.test(seg) && !AMBIGUOUS_TONE_SEGMENTS.has(seg));
  if (hasStrongAction && segs.some((seg) => TEXT_SEGMENT.test(seg))) scores.Actions += 5;
  return scores;
}

/**
 * Category of one painted CSS property. Fills are reported apart from ink because
 * the same variable can legitimately paint both.
 */
function propertyKind(raw) {
  const p = String(raw || '').toLowerCase();
  if (!p) return null;
  if (p.startsWith('background') || p === 'fill' || p === '-webkit-text-fill-color') return 'SurfaceFill';
  if (p.startsWith('border') || p.startsWith('outline') || p === 'column-rule-color' || p === 'stroke') {
    return 'Borders';
  }
  if (p === 'accent-color') return 'Accent';
  if (p === 'color' || p === 'caret-color' || p === 'text-decoration-color' || p === 'text-shadow') return 'Text';
  return null;
}

/** Painted-property kinds of a token. */
function usageKinds(usedOn = []) {
  const kinds = new Set();
  for (const raw of usedOn || []) {
    const kind = propertyKind(raw);
    if (kind) kinds.add(kind);
  }
  return kinds;
}

// CSS usage is the ground truth for what a variable paints, so it outweighs any
// single name word; the name only refines the family (a fill over a control name
// is a control surface, a fill over a surface name is a surface). Mixed usage
// adds nothing and lets the name decide.
function usageScores(usedOn = [], name = '') {
  const scores = { Surfaces: 0, Text: 0, Borders: 0, Actions: 0, Accent: 0, Status: 0 };
  const kinds = usageKinds(usedOn);
  if (kinds.size > 1) return scores;
  if (kinds.has('SurfaceFill')) {
    scores.Surfaces += 2;
    if (controlFamily(name)) scores.Actions += 2;
    return scores;
  }
  const only = [...kinds][0];
  if (only) scores[only] += 4;
  return scores;
}

/**
 * Usage-anchored category. Resolves a name-score tie by what the variable
 * actually paints:
 * - fill only -> Surfaces (a fill over a control name -> Actions);
 * - ink only -> Text;
 * - border/accent only -> that family;
 * - both fill and ink (dual-use `--muted`/`--primary`) -> the control name wins,
 *   else the tone word decides (`muted` is a faded ink, `subtle` a faded fill).
 * Returns null when the usage carries no such evidence.
 */
function anchoredCategory(name, kinds, ok) {
  if (!kinds || !kinds.size) return null;
  const hasFill = kinds.has('SurfaceFill');
  const hasInk = kinds.has('Text');
  if (hasFill && hasInk) {
    if (controlFamily(name)) return 'Actions';
    const tone = weakTone(name);
    if (tone === 'muted') return 'Text';
    if (tone === 'subtle') return 'Surfaces';
    return null;
  }
  if (hasFill) return controlFamily(name) ? 'Actions' : 'Surfaces';
  if (hasInk) return 'Text';
  if (kinds.size === 1) {
    const only = [...kinds][0];
    if (only !== 'SurfaceFill') return only;
  }
  return null;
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

  let autoCategory = 'Uncategorized';
  // Synthesized tokens (hardcoded CSS colors, browser/HTML defaults) declare their
  // category at capture time so classification never depends on a hex suffix.
  const virtualCategory =
    token.virtualCategory && ALL_DEFAULT_CATEGORIES.includes(token.virtualCategory)
      ? token.virtualCategory
      : null;
  if (virtualCategory) {
    autoCategory = virtualCategory;
  } else {
    const scores = nameScores(key);
    const use = usageScores(token.usedOn, key);
    for (const cat of Object.keys(scores)) scores[cat] += use[cat] || 0;
    const best = Math.max(...Object.values(scores));
    if (best > 0) {
      // Anchored decision: understand what the variable PAINTS first, then read
      // the name inside that family. Before, a pure category vote let a static
      // order (Text before Surfaces before Actions) decide ties, so a fill named
      // `--background-color-neutral-subtle` became `--text-tertiary` and painted
      // captions almost invisible, while `--primary` (a fill) became primary ink.
      const anchored = anchoredCategory(key, usageKinds(token.usedOn), ok);
      const tied = CATEGORY_PRIORITY.filter((cat) => scores[cat] === best);
      autoCategory =
        anchored && tied.includes(anchored)
          ? anchored
          : CATEGORY_PRIORITY.find((cat) => scores[cat] === best) || 'Uncategorized';
    } else if (ok.c >= 0.08) {
      autoCategory = 'Accent';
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
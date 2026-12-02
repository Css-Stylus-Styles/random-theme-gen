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

/**
 * @file contrast-harmony.js
 * Responsibility: Enforces Reading Contrast Parity across all body-text and
 * inline-link roles (`p`, `li`, `ol`, `ul`, body copy, and `a` links) so
 * different hues share a balanced, cohesive contrast ratio against the page
 * background across Full, Pastel, Rich, and Creative modes.
 *
 * Bands (R = contrast of reading text against the reading background, F = floor):
 * - Body text:    [0.90R, 1.10R]
 * - Inline links: [0.80R, 1.15R] (pastel: [0.85R, 1.12R])
 * - Visited:      [0.74R, 1.00R]
 * Every band is clamped to [F, 21].
 *
 * Public contract:
 * - Exports `solveOklchForContrast`, `solveOklchInBand`, `harmonizeEngineTextLinkContrast`,
 *   `harmonizeSiteReadingContrast`, `isInlineLinkToken`, `isBodyTextToken`,
 *   `isSurfaceProtectedToken`, `computeReadingContrastBand`,
 *   `computeBodyContrastBand`, `computeVisitedContrastBand`, `clampOklchToContrastBand`.
 *
 * Invariants:
 * - Locks ALWAYS win: locked and manually overridden token keys are never modified.
 * - Hue is strictly preserved. A colour already inside its band is returned untouched (no-op).
 * - Chroma is only reduced where the sRGB gamut forces it at the lightness that
 *   reaches the band (minimum chroma loss).
 * - Button text and fills are never harmonized: tokens used as a background
 *   fill, or bound to button-like selectors, are protected (dual-use safe).
 * - Respects `minFloor <= 0` (Creative "Off/Raw" mode) as a clean no-op.
 */

import { clamp, normaliseHue, parseOklch, getContrastRatio, gamutSafeCss, maxSrgbChroma } from './color-math.js';
import { parseAnyColor, serializeTokenColor } from '../shared/color-formats.js';

const MAX_RATIO = 21;
const SAMPLE_COUNT = 64;
const CHROMA_TIE = 0.005;
const BAND_EPSILON = 0.005;

/**
 * Solve for an OKLCH colour whose contrast against `bgCss` lies inside `band`.
 * Hue is fixed. Candidate lightnesses are sampled across the full range, then
 * refined to the crossings of the band edges and the ideal ratio. Among in-band
 * candidates the one keeping the most chroma wins; ties go to the candidate
 * nearest `idealRatio`. If the band is unreachable at this hue, the candidate
 * nearest the band is returned.
 */
export function solveOklchInBand(fgOklch, bgCss, band, { preferSide = null } = {}) {
  const bgOk = parseOklch(bgCss) || parseAnyColor(bgCss);
  if (!fgOklch || !bgOk || !band) return fgOklch;
  const { minRatio, maxRatio } = band;
  if (!Number.isFinite(minRatio) || !Number.isFinite(maxRatio)) return fgOklch;
  const ideal = Number.isFinite(band.idealRatio) ? band.idealRatio : (minRatio + maxRatio) * 0.5;

  const h = normaliseHue(fgOklch.h || 0);
  const origC = clamp(fgOklch.c || 0, 0, 0.37);
  const a = fgOklch.a != null ? clamp(fgOklch.a, 0, 1) : 1;

  const evalAt = (l) => {
    const c = Math.min(origC, maxSrgbChroma(l, h));
    const ratio = getContrastRatio(bgCss, gamutSafeCss(l, c, h));
    return { l, c, ratio, side: l >= bgOk.l ? 'lighter' : 'darker' };
  };

  const candidates = [];
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    candidates.push(evalAt(0.01 + (0.98 * i) / SAMPLE_COUNT));
  }

  // Refine: bisect every adjacent pair whose ratio straddles a band threshold.
  const thresholds = [minRatio, ideal, maxRatio];
  const samples = candidates.slice();
  for (let i = 0; i < samples.length - 1; i++) {
    const p = samples[i];
    const q = samples[i + 1];
    for (const t of thresholds) {
      if ((p.ratio < t) === (q.ratio < t)) continue;
      let lo = p;
      let hi = q;
      for (let step = 0; step < 14; step++) {
        const mid = evalAt((lo.l + hi.l) * 0.5);
        if ((mid.ratio < t) === (lo.ratio < t)) lo = mid;
        else hi = mid;
      }
      candidates.push(lo, hi);
    }
  }

  const inBand = candidates.filter((k) => k.ratio >= minRatio - BAND_EPSILON && k.ratio <= maxRatio + BAND_EPSILON);
  let pool = inBand;
  if (preferSide && inBand.some((k) => k.side === preferSide)) {
    pool = inBand.filter((k) => k.side === preferSide);
  }

  let chosen;
  if (pool.length) {
    const bestC = Math.max(...pool.map((k) => k.c));
    const nearMax = pool.filter((k) => k.c >= bestC - CHROMA_TIE);
    chosen = nearMax.reduce((p, k) => (Math.abs(k.ratio - ideal) < Math.abs(p.ratio - ideal) ? k : p));
  } else {
    const distance = (k) => (k.ratio < minRatio ? minRatio - k.ratio : k.ratio - maxRatio);
    chosen = candidates.reduce((p, k) => {
      const dk = distance(k);
      const dp = distance(p);
      if (dk < dp - 1e-9) return k;
      if (Math.abs(dk - dp) <= 1e-9 && k.c > p.c) return k;
      return p;
    });
  }

  // Return exactly the 3-decimal, gamut-safe value that was measured, so the
  // serialized token has the same contrast as the solver's sample.
  const safe = parseOklch(gamutSafeCss(chosen.l, chosen.c, h));
  return {
    l: safe ? safe.l : clamp(chosen.l, 0, 1),
    c: safe ? safe.c : clamp(chosen.c, 0, 0.37),
    h,
    a,
  };
}

/**
 * Solve for a single target contrast ratio (a narrow band around `targetRatio`).
 */
export function solveOklchForContrast(fgOklch, bgCss, targetRatio, { preferSide = null } = {}) {
  if (!Number.isFinite(targetRatio) || targetRatio <= 1) return fgOklch;
  return solveOklchInBand(
    fgOklch,
    bgCss,
    { minRatio: targetRatio * 0.995, maxRatio: targetRatio * 1.005, idealRatio: targetRatio },
    { preferSide },
  );
}

export function clampOklchToContrastBand(fgOklch, bgCss, band) {
  if (!fgOklch || !bgCss || !band) return fgOklch;
  const currentCss = gamutSafeCss(fgOklch.l, fgOklch.c, fgOklch.h);
  const currentRatio = getContrastRatio(bgCss, currentCss);
  if (currentRatio >= band.minRatio && currentRatio <= band.maxRatio) {
    return fgOklch;
  }
  return solveOklchInBand(fgOklch, bgCss, band);
}

function buildBand(referenceRatio, floor, lowFactor, highFactor, idealFactor) {
  const minRatio = clamp(Math.max(floor, referenceRatio * lowFactor), 1, MAX_RATIO);
  const maxRatio = clamp(Math.max(minRatio + 0.3, referenceRatio * highFactor), 1, MAX_RATIO);
  const idealRatio = clamp(referenceRatio * idealFactor, minRatio, maxRatio);
  return { minRatio, maxRatio, idealRatio };
}

function normaliseFloor(minFloor) {
  return Math.max(1, Number(minFloor) || 4.5);
}

export function computeReadingContrastBand(textRatio, minFloor = 4.5, mode = 'full') {
  const isPastel = mode === 'pastel';
  return buildBand(
    textRatio,
    normaliseFloor(minFloor),
    isPastel ? 0.85 : 0.80,
    isPastel ? 1.12 : 1.15,
    isPastel ? 0.94 : 0.92,
  );
}

export function computeBodyContrastBand(textRatio, minFloor = 4.5) {
  return buildBand(textRatio, normaliseFloor(minFloor), 0.90, 1.10, 1.0);
}

export function computeVisitedContrastBand(textRatio, minFloor = 4.5) {
  return buildBand(textRatio, normaliseFloor(minFloor), 0.74, 1.00, 0.87);
}

export function harmonizeEngineTextLinkContrast(theme, {
  lockedTokens = new Set(),
  minFloor = 4.5,
  mode = 'full',
} = {}) {
  if (!theme || typeof theme !== 'object' || minFloor <= 0) return theme;
  const bgCss = theme['--surface-1'] || theme['--app-bg'];
  const textCss = theme['--text-primary'];
  if (!bgCss || !textCss) return theme;

  const textOk = parseOklch(textCss);
  if (!textOk) return theme;

  const out = { ...theme };
  const locked = lockedTokens instanceof Set ? lockedTokens : new Set(Array.isArray(lockedTokens) ? lockedTokens : []);
  const textRatio = getContrastRatio(bgCss, textCss);
  const linkBand = computeReadingContrastBand(textRatio, minFloor, mode);

  if (!locked.has('--accent-marker') && out['--accent-marker']) {
    const markerOk = parseOklch(out['--accent-marker']);
    if (markerOk) {
      const next = clampOklchToContrastBand(markerOk, bgCss, linkBand);
      out['--accent-marker'] = gamutSafeCss(next.l, next.c, next.h);
    }
  }

  return out;
}

const LINK_KEY_RE =
  /(^|[-_])(link|anchor|progressive|url|href|visited|wikilink|ntb-base-link|ntb-link)([-_]|$)/i;
const LINK_SELECTOR_RE = /(^|[\s,>+~])a(\b|:|\[|$)/i;
const BODY_TEXT_KEY_RE =
  /(^|[-_])(text-primary|body-text|color-base|color-emphasized|fg-default|ntb-base-text|paragraph|prose|content-text)([-_]|$)/i;
const BODY_TEXT_SELECTOR_RE = /(^|[\s,>+~])(p|li|ol|ul|body|article|main)(\b|\.|:|\[|$)/i;
const BUTTON_SELECTOR_RE = /(button|\bbtn\b|\bcta\b|role=["']?button)/i;
const FILL_PROPERTY_RE = /^background(-color)?$/i;

export function isInlineLinkToken(tok) {
  if (!tok || !tok.key) return false;
  if (tok.virtualRole === 'link' || tok.key === '--ntb-base-link') return true;
  const usedOn = Array.isArray(tok.usedOn) ? tok.usedOn : [];
  const onlyBgOrBorder =
    usedOn.length > 0 &&
    !usedOn.includes('color') &&
    !usedOn.includes('text-decoration-color') &&
    !usedOn.includes('-webkit-text-fill-color');
  if (onlyBgOrBorder) return false;

  if (LINK_KEY_RE.test(tok.key)) return true;

  if (Array.isArray(tok.bindings) && tok.bindings.length > 0) {
    const hasLinkColorBinding = tok.bindings.some(
      (b) => b && b.property === 'color' && LINK_SELECTOR_RE.test(String(b.selector || '')),
    );
    if (hasLinkColorBinding) return true;
  }
  return false;
}

export function isBodyTextToken(tok) {
  if (!tok || !tok.key) return false;
  if (tok.key === '--ntb-base-text') return true;
  if (tok.category !== 'Text') return false;
  if (BODY_TEXT_KEY_RE.test(tok.key)) return true;
  if (Array.isArray(tok.bindings) && tok.bindings.length > 0) {
    return tok.bindings.some(
      (b) => b && b.property === 'color' && BODY_TEXT_SELECTOR_RE.test(String(b.selector || '')),
    );
  }
  return false;
}

/**
 * True when harmonizing this token could break button text or a fill:
 * the token is used as a background (dual-use with text colour), or its colour
 * is bound to a button-like selector.
 */
export function isSurfaceProtectedToken(tok) {
  if (!tok) return true;
  const usedOn = Array.isArray(tok.usedOn) ? tok.usedOn : [];
  if (usedOn.some((p) => FILL_PROPERTY_RE.test(String(p)))) return true;
  const bindings = Array.isArray(tok.bindings) ? tok.bindings : [];
  return bindings.some((b) => {
    if (!b) return false;
    if (FILL_PROPERTY_RE.test(String(b.property || ''))) return true;
    return b.property === 'color' && BUTTON_SELECTOR_RE.test(String(b.selector || ''));
  });
}

export function harmonizeSiteReadingContrast(siteTokens, classifiedTokens, engineTokens, {
  lockedKeys = new Set(),
  manualOverrides = {},
  minFloor = 4.5,
  mode = 'full',
} = {}) {
  if (!siteTokens || !classifiedTokens?.length || minFloor <= 0) return siteTokens;

  const bgCss =
    siteTokens['--ntb-base-bg'] ||
    engineTokens?.['--surface-1'] ||
    engineTokens?.['--app-bg'];
  const refTextCss =
    siteTokens['--ntb-base-text'] ||
    engineTokens?.['--text-primary'];
  if (!bgCss || !refTextCss) return siteTokens;

  const bgOk = parseAnyColor(bgCss);
  const refTextOk = parseAnyColor(refTextCss);
  if (!bgOk || !refTextOk) return siteTokens;

  const bgCanonical = gamutSafeCss(bgOk.l, bgOk.c, bgOk.h);
  const refTextCanonical = gamutSafeCss(refTextOk.l, refTextOk.c, refTextOk.h);
  const refTextRatio = getContrastRatio(bgCanonical, refTextCanonical);
  if (!Number.isFinite(refTextRatio) || refTextRatio < 2) return siteTokens;

  const linkBand = computeReadingContrastBand(refTextRatio, minFloor, mode);
  const visitedBand = computeVisitedContrastBand(refTextRatio, minFloor);
  const bodyBand = computeBodyContrastBand(refTextRatio, minFloor);

  const locked = lockedKeys instanceof Set ? lockedKeys : new Set(Array.isArray(lockedKeys) ? lockedKeys : []);
  const out = { ...siteTokens };

  for (const tok of classifiedTokens) {
    const key = tok.key;
    if (!key || !(key in out)) continue;
    if (locked.has(key) || (manualOverrides && key in manualOverrides)) continue;

    const isLink = isInlineLinkToken(tok);
    const isBody = !isLink && isBodyTextToken(tok);
    if (!isLink && !isBody) continue;
    if (isSurfaceProtectedToken(tok)) continue;

    const parsed = parseAnyColor(out[key]);
    if (!parsed || (parsed.a != null && parsed.a < 0.35)) continue;

    const isVisited = /visited/i.test(key);
    const band = isLink ? (isVisited ? visitedBand : linkBand) : bodyBand;
    const adjusted = clampOklchToContrastBand(parsed, bgCanonical, band);

    if (adjusted !== parsed) {
      out[key] = serializeTokenColor(adjusted, tok.formatKind || 'color');
    }
  }

  return out;
}

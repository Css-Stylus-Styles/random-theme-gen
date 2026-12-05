/**
 * @file contrast-harmony.js
 * Responsibility: Enforces Reading Contrast Parity across all body-text and
 * inline-link roles (`p`, `li`, `ol`, `ul`, body copy, and `a` links) so
 * different hues share a balanced, cohesive contrast ratio against the page
 * background across Full, Pastel, Rich, and Creative modes.
 *
 * Public contract:
 * - Exports `solveOklchForContrast`, `harmonizeEngineTextLinkContrast`,
 *   `harmonizeSiteReadingContrast`, `isInlineLinkToken`, `isBodyTextToken`.
 *
 * Invariants:
 * - Locks ALWAYS win: locked token keys are never modified.
 * - Hue is strictly preserved; chroma is preserved unless sRGB gamut limits
 *   physically prevent hitting the target contrast band.
 * - Respects `minFloor <= 0` (Creative "Off/Raw" mode) as a clean no-op.
 */

import { clamp, normaliseHue, parseOklch, getContrastRatio, gamutSafeCss, maxSrgbChroma } from './color-math.js';
import { parseAnyColor, serializeTokenColor } from '../shared/color-formats.js';

/**
 * Given a background CSS color and a foreground OKLCH `{ l, c, h, a }`, solve
 * for the OKLCH lightness `L` that produces `targetRatio` contrast against `bgCss`
 * while keeping `h` exact and `c` as close to original as sRGB gamut allows.
 */
export function solveOklchForContrast(fgOklch, bgCss, targetRatio, { preferSide = null } = {}) {
  const bgOk = parseOklch(bgCss) || parseAnyColor(bgCss);
  if (!fgOklch || !bgOk || !Number.isFinite(targetRatio) || targetRatio <= 1) {
    return fgOklch;
  }

  const h = normaliseHue(fgOklch.h || 0);
  const origC = clamp(fgOklch.c || 0, 0, 0.37);
  const a = fgOklch.a != null ? clamp(fgOklch.a, 0, 1) : 1;

  const goLighter = preferSide === 'lighter' ? true : preferSide === 'darker' ? false : bgOk.l < 0.5;
  const extremeL = goLighter ? 0.99 : 0.01;

  const searchAtChroma = (c) => {
    let lo = goLighter ? bgOk.l : extremeL;
    let hi = goLighter ? extremeL : bgOk.l;
    let bestL = extremeL;
    let bestDiff = Infinity;
    let bestRatio = 1;

    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) * 0.5;
      const css = gamutSafeCss(mid, c, h);
      const ratio = getContrastRatio(bgCss, css);
      const diff = Math.abs(ratio - targetRatio);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestL = mid;
        bestRatio = ratio;
      }
      if (ratio < targetRatio) {
        if (goLighter) lo = mid;
        else hi = mid;
      } else {
        if (goLighter) hi = mid;
        else lo = mid;
      }
    }
    return { l: bestL, c, ratio: bestRatio, diff: bestDiff };
  };

  let best = searchAtChroma(origC);

  if (best.ratio < targetRatio * 0.94 && origC > 0.03) {
    let cLo = 0.03;
    let cHi = origC;
    for (let step = 0; step < 7; step++) {
      const cMid = (cLo + cHi) * 0.5;
      const attempt = searchAtChroma(cMid);
      if (attempt.ratio >= targetRatio * 0.96) {
        best = attempt;
        cLo = cMid;
      } else {
        cHi = cMid;
      }
    }
  }

  return { l: clamp(best.l, 0, 1), c: clamp(best.c, 0, 0.37), h, a };
}

export function clampOklchToContrastBand(fgOklch, bgCss, { minRatio, maxRatio, idealRatio }) {
  if (!fgOklch || !bgCss) return fgOklch;
  const currentCss = gamutSafeCss(fgOklch.l, fgOklch.c, fgOklch.h);
  const currentRatio = getContrastRatio(bgCss, currentCss);

  if (currentRatio >= minRatio && currentRatio <= maxRatio) {
    return fgOklch;
  }

  const target =
    currentRatio < minRatio
      ? Math.max(minRatio, Math.min(idealRatio, maxRatio))
      : Math.min(maxRatio, Math.max(idealRatio, minRatio));

  return solveOklchForContrast(fgOklch, bgCss, target);
}

export function computeReadingContrastBand(textRatio, minFloor = 4.5, mode = 'full') {
  const floor = Math.max(1, Number(minFloor) || 4.5);
  const isPastel = mode === 'pastel';
  const lowFactor = isPastel ? 0.84 : 0.78;
  const highFactor = isPastel ? 1.12 : 1.18;
  const idealFactor = isPastel ? 0.94 : 0.92;

  const minRatio = Math.min(18, Math.max(floor, textRatio * lowFactor));
  const maxRatio = Math.min(21, Math.max(minRatio + 0.6, textRatio * highFactor));
  const idealRatio = clamp(textRatio * idealFactor, minRatio, maxRatio);

  return { minRatio, maxRatio, idealRatio };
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
  const visitedBand = {
    minRatio: Math.max(minFloor, linkBand.minRatio * 0.88),
    maxRatio: Math.max(minFloor + 0.5, linkBand.maxRatio * 0.96),
    idealRatio: Math.max(minFloor, linkBand.idealRatio * 0.90),
  };
  const bodyBand = {
    minRatio: Math.min(18, Math.max(minFloor, refTextRatio * 0.90)),
    maxRatio: Math.min(21, Math.max(minFloor + 0.5, refTextRatio * 1.10)),
    idealRatio: clamp(refTextRatio, minFloor, 18),
  };

  const locked = lockedKeys instanceof Set ? lockedKeys : new Set(Array.isArray(lockedKeys) ? lockedKeys : []);
  const out = { ...siteTokens };

  for (const tok of classifiedTokens) {
    const key = tok.key;
    if (!key || !(key in out)) continue;
    if (locked.has(key) || (manualOverrides && key in manualOverrides)) continue;

    const isLink = isInlineLinkToken(tok);
    const isBody = !isLink && isBodyTextToken(tok);
    if (!isLink && !isBody) continue;

    const parsed = parseAnyColor(out[key]);
    if (!parsed || (parsed.a != null && parsed.a < 0.35)) continue;

    const isVisited = /visited/i.test(key);
    const band = isLink ? (isVisited ? visitedBand : linkBand) : bodyBand;
    const adjusted = clampOklchToContrastBand(parsed, bgCanonical, band);

    if (adjusted !== parsed) {
      // Keep the emitted chroma inside the sRGB gamut so the stored CSS is
      // valid and its real contrast matches the computed band.
      adjusted.c = Math.min(adjusted.c, maxSrgbChroma(adjusted.l, adjusted.h));
      out[key] = serializeTokenColor(adjusted, tok.formatKind || 'color');
    }
  }

  return out;
}
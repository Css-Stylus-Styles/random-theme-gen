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

import { clamp, normaliseHue, parseOklch, getContrastRatio, gamutSafeCss, maxSrgbChroma, oklchToRgb } from './color-math.js';
import { parseAnyColor, serializeTokenColor, oklchToRgbObj } from '../shared/color-formats.js';
import { requiredRatio, inkRoleOf } from './roles.js';

const MAX_RATIO = 21;
const SAMPLE_COUNT = 64;
const CHROMA_TIE = 0.005;
const BAND_EPSILON = 0.005;
// The smallest elevation step a surface ladder may show (matches
// palette-invariants MIN_VISIBLE_DELTA_L: two rungs must never read as one slab).
const MIN_VISIBLE_DELTA_L = 0.01;

// Per-mode reading-contrast bands, kept in lock-step with palette-invariants:
// every mode shares the 4.5 WCAG AA reading floor, so a band can never open
// below it; text is held to the 7:1 / 8:1 ladder on reading surfaces.
export const TEXT_FLOOR = 4.5;
export const MODE_FLOORS = Object.freeze({ full: 4.5, pastel: 4.5, rich: 4.5, creative: 3, generate: 4.5 });
export const MODE_TEXT_FLOOR = Object.freeze({ full: 8, pastel: 7, rich: 8, creative: 4.5, generate: 8 });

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

// Lightness step used when walking a colour toward a contrast target.
const PAIR_STEP = 0.01;

/**
 * Minimal-change solver for one measured (ink, surface) pair.
 *
 * 1. Move the ink's lightness alone (hue and chroma kept), toward whichever side
 *    needs the smaller move, until the ratio reaches `required`.
 * 2. If the ink cannot get there, move the surface's lightness instead, with the
 *    ink held at its original value.
 * 3. If neither works, report `ok: false` with the best ratio found. Nothing is
 *    silently passed.
 *
 * Inputs and outputs are OKLCH objects `{ l, c, h }`. Returns
 * `{ ink, surface, ratio, moved: 'none' | 'ink' | 'surface' | 'unsolved', ok }`.
 */
export function solvePairContrast({ ink, surface, required }) {
  const norm = (o) => ({ l: clamp(o.l || 0, 0, 1), c: clamp(o.c || 0, 0, 0.37), h: normaliseHue(o.h || 0) });
  const start = norm(ink);
  const bg = norm(surface);
  const css = (o) => gamutSafeCss(o.l, o.c, o.h);
  const ratioOf = (i, s) => getContrastRatio(css(s), css(i));
  const r0 = ratioOf(start, bg);
  if (!(required > 1) || r0 >= required) {
    return { ink: start, surface: bg, ratio: r0, moved: 'none', ok: true };
  }

  // Walk `from` in `dir` (+1 lighter, -1 darker) one step at a time; `hits` tests a
  // candidate. Returns the first candidate that passes, or null at the range edge.
  const walk = (from, dir, hits) => {
    for (let l = from.l + dir * PAIR_STEP; l >= 0 && l <= 1; l += dir * PAIR_STEP) {
      const cand = { ...from, l: Math.round(l * 1000) / 1000 };
      if (hits(cand)) return cand;
    }
    return null;
  };
  const shorter = (a, b, from) => {
    if (!a) return b;
    if (!b) return a;
    return Math.abs(a.l - from.l) <= Math.abs(b.l - from.l) ? a : b;
  };

  // 1. Ink first.
  const inkHit = shorter(
    walk(start, 1, (c) => ratioOf(c, bg) >= required),
    walk(start, -1, (c) => ratioOf(c, bg) >= required),
    start,
  );
  if (inkHit) {
    return { ink: inkHit, surface: bg, ratio: ratioOf(inkHit, bg), moved: 'ink', ok: true };
  }

  // 2. Surface, with the ink held at its original lightness.
  const surfHit = shorter(
    walk(bg, 1, (s) => ratioOf(start, s) >= required),
    walk(bg, -1, (s) => ratioOf(start, s) >= required),
    bg,
  );
  if (surfHit) {
    return { ink: start, surface: surfHit, ratio: ratioOf(start, surfHit), moved: 'surface', ok: true };
  }

  // 3. Unsolved: report the best the ink can do on its own side, honestly.
  const bestInk = [start.l, 0, 1].reduce((best, l) => {
    const cand = { ...start, l };
    const r = ratioOf(cand, bg);
    return r > best.ratio ? { ink: cand, ratio: r } : best;
  }, { ink: start, ratio: r0 });
  return { ink: bestInk.ink, surface: bg, ratio: bestInk.ratio, moved: 'unsolved', ok: false };
}

// A fully transparent backdrop is composited over the page class (a dark page
// sits on black); every other backdrop is used as authored.
const pageClassBackdrop = (ok) => (ok.l >= 0.5 ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)');

/**
 * Composite a translucent colour over its backdrop: what the eye actually sees.
 * Mixed in linear sRGB, because `getContrastRatio`'s `parseColor` keeps alpha and
 * therefore silently measures a translucent token as if it were opaque. Returns
 * the opaque result, or the input unchanged when nothing needs mixing.
 */
export function compositeOver(css, backdropCss) {
  const top = parseAnyColor(css);
  if (!top) return null;
  const ta = top.a == null ? 1 : top.a;
  if (ta >= 0.999) return top;
  let back = parseAnyColor(backdropCss);
  if (!back || (back.a ?? 1) <= 0) back = parseAnyColor(pageClassBackdrop(top));
  const ba = back.a == null ? 1 : back.a;
  const outA = ta + ba * (1 - ta);
  if (!(outA > 0)) return { ...top, a: 1 };
  const t = oklchToRgb(top.l, top.c ?? 0, top.h ?? 0);
  const b = oklchToRgb(back.l, back.c ?? 0, back.h ?? 0);
  const mix = (x, y) => (x * ta + y * ba * (1 - ta)) / outA;
  const any = parseAnyColor('rgb(' + [mix(t.r, b.r), mix(t.g, b.g), mix(t.b, b.b)].map((v) => Math.round(clamp(v, 0, 255))).join(' ') + ')');
  if (!any) return null;
  return { l: any.l, c: any.c, h: any.h, a: 1 };
}

/** WCAG contrast of two CSS colours as they are PAINTED (alpha composited). */
export function compositedContrast(fgCss, bgCss) {
  const fg = compositeOver(fgCss, bgCss);
  const bg = compositeOver(bgCss, null);
  if (!fg || !bg) return null;
  return getContrastRatio(serializeTokenColor({ ...bg, a: 1 }, 'color'), serializeTokenColor({ ...fg, a: 1 }, 'color'));
}

// Lowest translucency a token may fall back to before the layer stops reading
// as the ink it was authored to be.
export const MIN_TEXT_ALPHA = 0.35;

/**
 * Solve a TRANSLUCENT ink so the COMPOSITED colour (alpha over its effective
 * surface) sits inside `band`, and return the token to serialize.
 *
 * The parity pass used to measure such a token as if it were opaque, so
 * `oklch(0.104 0.02 210.3 / 0.5)` painted at roughly half the contrast it was
 * checked at. Deterministic tiers:
 *   1. keep the authored alpha and move L (what the author meant to paint);
 *   2. that alpha is too translucent for this surface -> raise it to the floor;
 *   3. even opaque cannot reach the band here -> the closest tier wins.
 */
export function solveTranslucentInBand(fgCss, backdropCss, band, { minAlpha = MIN_TEXT_ALPHA } = {}) {
  const fg = parseAnyColor(fgCss);
  const back = parseAnyColor(backdropCss);
  if (!fg || !back || !band) return fgCss;
  const a = fg.a == null ? 1 : fg.a;
  const target = serializeTokenColor({ ...compositeOver(backdropCss, null), a: 1 }, 'color');
  const ratioOf = (ok, alpha) => compositedContrast(serializeTokenColor({ ...ok, a: alpha }, 'color'), backdropCss);

  // Compositing is non-linear, so the composited L is fed back into the solver
  // until the painted result converges (a handful of passes).
  const solveAt = (alpha) => {
    const start = compositeOver(serializeTokenColor({ ...fg, a: alpha }, 'color'), backdropCss);
    if (!start) return null;
    let opaque = { l: start.l, c: fg.c, h: fg.h };
    for (let i = 0; i < 4; i++) {
      const solved = solveOklchInBand(opaque, target, band);
      if (!solved) return null;
      opaque = { l: solved.l, c: fg.c, h: solved.h ?? fg.h };
      const ratio = ratioOf(opaque, alpha);
      if (Number.isFinite(ratio) && ratio >= band.minRatio - BAND_EPSILON) return opaque;
    }
    return opaque;
  };

  let closest = null;
  const consider = (ok, alpha) => {
    const ratio = ratioOf(ok, alpha);
    if (!Number.isFinite(ratio)) return false;
    const banked = ratio >= band.minRatio - BAND_EPSILON;
    if (!closest || banked || ratio > closest.ratio) closest = { ...ok, a: alpha, ratio };
    return banked;
  };
  // Tier 1: the authored alpha ONLY. If a compliant L exists inside the gamut at
  // that exact translucency, the token keeps its authored look.
  const authored = solveAt(a);
  if (authored && consider(authored, a)) return serializeTokenColor({ ...authored, a }, 'color');

  // Tier 2/3: the surface cannot afford the authored translucency at any L, so
  // raise it (deterministically, in the smallest usable steps) until it can.
  for (const alpha of [...new Set([Math.max(a, minAlpha), 0.5, 0.6, 0.7, 0.8, 0.9, 1])].sort((x, y) => x - y)) {
    if (alpha <= a) continue;
    const solved = solveAt(alpha);
    if (!solved) continue;
    if (consider(solved, alpha)) return serializeTokenColor({ ...solved, a: alpha }, 'color');
    for (const lift of [0.5, 0.6, 0.7, 0.8, 0.9, 1]) {
      if (lift <= alpha) continue;
      if (consider(solved, lift)) return serializeTokenColor({ ...solved, a: lift }, 'color');
    }
  }
  return closest ? serializeTokenColor({ l: closest.l, c: closest.c, h: closest.h, a: closest.a }, 'color') : fgCss;
}

/** Clamp a possibly translucent ink so its COMPOSITED colour sits in `band`. */
export function clampCompositedToContrastBand(fgOklch, bgCss, band) {
  if (!fgOklch || !bgCss || !band) return fgOklch;
  const a = fgOklch.a == null ? 1 : fgOklch.a;
  if (a >= 0.999) return clampOklchToContrastBand(fgOklch, bgCss, band);
  const css = serializeTokenColor({ ...fgOklch, a }, 'color');
  const ratio = compositedContrast(css, bgCss);
  if (Number.isFinite(ratio) && ratio >= band.minRatio - BAND_EPSILON && ratio <= band.maxRatio + BAND_EPSILON) {
    return fgOklch;
  }
  return parseAnyColor(solveTranslucentInBand(css, bgCss, band)) || fgOklch;
}
function buildBand(referenceRatio, floor, lowFactor, highFactor, idealFactor) {
  const minRatio = clamp(Math.max(floor, referenceRatio * lowFactor), 1, MAX_RATIO);
  const maxRatio = clamp(Math.max(minRatio + 0.3, referenceRatio * highFactor), 1, MAX_RATIO);
  const idealRatio = clamp(referenceRatio * idealFactor, minRatio, maxRatio);
  return { minRatio, maxRatio, idealRatio };
}

function normaliseFloor(minFloor) {
  // 0 is an explicit "raw" opt-out (Creative Off); everything else is a real
  // floor, clamped to WCAG AA so a bad caller value can never open a hole.
  const v = Number(minFloor);
  if (v === 0) return 1;
  return Number.isFinite(v) && v > 1 ? Math.max(TEXT_FLOOR, v) : TEXT_FLOOR;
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

export const READING_SURFACES = ['--app-bg', '--surface-1', '--surface-2', '--surface-3'];
export const ENGINE_TEXT_ROLES = ['--text-primary', '--text-secondary', '--text-tertiary'];

/**
 * Lift an ink role until it clears `floor` on EVERY reading surface, moving the
 * shortest OKLCH L distance (hue kept). Strengthens only: a compliant role is
 * returned byte-identical, so this can never soften a theme.
 */
export function liftInkToFloor(css, surfaces, floor) {
  if (!css) return css;
  const ok = parseOklch(css);
  if (!ok || !surfaces.length) return css;
  const lowestRatio = (x) => Math.min(...surfaces.map((s) => getContrastRatio(s, x)));
  if (lowestRatio(css) >= floor) return css;
  const dirs = ok.l > 0.5 ? [1, -1] : [-1, 1];
  for (let d = 360; d <= 1000; d += 1) {
    for (const sgn of dirs) {
      const l = ok.l + sgn * d * 0.001;
      if (l < 0 || l > 1) continue;
      const trial = gamutSafeCss(l, ok.c, ok.h);
      if (lowestRatio(trial) >= floor) return trial;
    }
  }
  return css;
}

/**
 * Engine-side Reading Contrast Parity. The engine theme must obey the parity
 * bands BEFORE projection:
 * - text primary/secondary/tertiary clear the mode reading floor on every
 *   surface role they can land on (primary also its 7:1 / 8:1 text floor);
 * - inline links (`--accent-marker`) sit in the link band around the page's own
 *   reading ratio, never below the band floor.
 */
export function harmonizeEngineTextLinkContrast(theme, {
  lockedTokens = new Set(),
  minFloor = 4.5,
  mode = 'full',
} = {}) {
  if (!theme || typeof theme !== 'object' || minFloor <= 0) return theme;
  const bgCss = theme['--app-bg'] || theme['--surface-1'];
  const textCss = theme['--text-primary'];
  if (!bgCss || !textCss) return theme;

  const out = { ...theme };
  const locked = lockedTokens instanceof Set ? lockedTokens : new Set(Array.isArray(lockedTokens) ? lockedTokens : []);
  const readingFloor = Math.max(MODE_FLOORS[mode] || TEXT_FLOOR, Math.min(minFloor, TEXT_FLOOR));
  const surfaces = READING_SURFACES.map((k) => out[k]).filter((css) => parseOklch(css));

  // 1. Text ladder: primary clears its text floor on every surface, the lower
  // tiers clear the reading floor there too (steady state is a no-op).
  const primaryFloor = Math.max(readingFloor, Math.min(MODE_TEXT_FLOOR[mode] || TEXT_FLOOR, 21));
  ENGINE_TEXT_ROLES.forEach((key) => {
    if (locked.has(key) || !parseOklch(out[key])) return;
    out[key] = liftInkToFloor(out[key], surfaces, key === '--text-primary' ? primaryFloor : readingFloor);
  });

  // 2. Link band membership for the accent role (locked colours always win).
  if (out['--accent-marker'] && parseOklch(out['--accent-marker'])) {
    const bg = surfaces[0] || bgCss;
    const textRatio = getContrastRatio(bg, out['--text-primary']);
    const linkBand = computeReadingContrastBand(textRatio, readingFloor, mode);
    if (!locked.has('--accent-marker')) {
      const markerOk = parseOklch(out['--accent-marker']);
      const next = clampOklchToContrastBand(markerOk, bg, linkBand);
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
    // Translucent ink is not skipped: it painted at 0.5x its measured contrast, so
    // it is solved on the COMPOSITED colour (alpha over the effective surface).
    if (!parsed || (parsed.a != null && parsed.a < 0.05)) continue;

    const isVisited = /visited/i.test(key);
    const band = isLink ? (isVisited ? visitedBand : linkBand) : bodyBand;
    const adjusted = clampCompositedToContrastBand({ ...parsed, a: parsed.a ?? 1 }, bgCanonical, band);

    if (adjusted.l !== parsed.l || adjusted.c !== parsed.c || (adjusted.a ?? 1) !== (parsed.a ?? 1)) {
      out[key] = serializeTokenColor(adjusted, tok.formatKind || 'color', tok.rawValue);
    }
  }

  return out;
}
const CREATIVE_SURFACES = ['--app-bg', '--surface-1', '--surface-2', '--surface-3'];
const CREATIVE_TEXT = ['--text-primary', '--text-secondary', '--text-tertiary'];

/**
 * CREATIVE harmonic repair: keep split hues, vivid surfaces and wild statuses,
 * fix ONLY what is unreadable:
 * - every text role vs every surface (shortest OKLCH L move, hue kept);
 * - inline link band membership for `--accent-marker`;
 * - `--primary-content` / `--secondary-content` vs their fills.
 * Text repair runs before the link band so a bent primary never drags the band
 * somewhere unreadable; the text step is repeated once after the band moves.
 * A compliant theme is returned byte-identical.
 */
export function harmonizeCreativeTheme(theme, { floor = 3, tone = null, lockedTokens = new Set() } = {}) {
  if (!theme || typeof theme !== 'object') return theme;
  const locked = lockedTokens instanceof Set ? lockedTokens : new Set(Array.isArray(lockedTokens) ? lockedTokens : []);
  const out = { ...theme };
  const surfaces = CREATIVE_SURFACES.map((k) => out[k]).filter((css) => parseOklch(css));
  if (!surfaces.length) return out;
  const toneResolved = tone || (parseOklch(out['--app-bg']) || { l: 0 }).l >= 0.5 ? 'light' : 'dark';

  const repairText = (minFloor) => {
    CREATIVE_TEXT.forEach((key) => {
      if (locked.has(key) || !parseOklch(out[key])) return;
      out[key] = liftInkToFloor(out[key], surfaces, key === '--text-primary' ? Math.max(minFloor, 4.5) : minFloor);
    });
  };

  /**
   * Creative keeps its polarity freedom, but the elevation ladder still holds:
   * if a middle rung collapsed or flipped, push it back to the nearest monotone
   * position with the minimum visible delta. Only the offending rung moves.
   */
  const repairLadder = () => {
    const keys = CREATIVE_SURFACES;
    const dirn = (parseOklch(out[keys[0]]) || { l: 0 }).l >= 0.5 ? -1 : 1;
    for (let i = 1; i < keys.length; i += 1) {
      if (locked.has(keys[i])) continue;
      const prev = parseOklch(out[keys[i - 1]]);
      const cur = parseOklch(out[keys[i]]);
      if (!prev || !cur) continue;
      if ((cur.l - prev.l) * dirn < MIN_VISIBLE_DELTA_L) {
        const want = clamp(prev.l + dirn * MIN_VISIBLE_DELTA_L, 0.015, 0.995);
        out[keys[i]] = gamutSafeCss(want, cur.c, cur.h);
      }
    }
  };

  repairText(floor);

  if (!locked.has('--accent-marker') && parseOklch(out['--accent-marker'])) {
    const bg = surfaces[0];
    const textRatio = getContrastRatio(bg, out['--text-primary']);
    const band = computeReadingContrastBand(textRatio, Math.max(floor, 4.5), 'full');
    // The band must itself be readable: never below the AA link floor.
    band.minRatio = Math.max(band.minRatio, 4.5);
    const next = clampOklchToContrastBand(parseOklch(out['--accent-marker']), bg, band);
    out['--accent-marker'] = gamutSafeCss(next.l, next.c, next.h);
  }

  repairText(floor);
  repairLadder();
  repairText(floor);

  [['--primary-fill', '--primary-content'], ['--secondary-fill', '--secondary-content']].forEach(([fillKey, contentKey]) => {
    if (locked.has(contentKey) || !parseOklch(out[fillKey]) || !parseOklch(out[contentKey])) return;
    if (getContrastRatio(out[fillKey], out[contentKey]) >= Math.max(floor, 4.5)) return;
    out[contentKey] = liftInkToFloor(out[contentKey], [out[fillKey]], Math.max(floor, 4.5));
  });

  void toneResolved;
  return out;
}

/**
 * Order repair: a lower ink tier must never read LOUDER than the tier above it
 * on any reading surface (tertiary quieter than secondary, secondary quieter
 * than primary). Monotonic in "loudness", so it converges in one sweep and only
 * ever darkens/brightens the offending tier away from the surface.
 */
export function enforceInkTierOrder(theme, { lockedTokens = new Set() } = {}) {
  if (!theme || typeof theme !== 'object') return theme;
  const locked = lockedTokens instanceof Set ? lockedTokens : new Set(Array.isArray(lockedTokens) ? lockedTokens : []);
  const out = { ...theme };
  const surfaces = READING_SURFACES.map((k) => out[k]).filter((css) => parseOklch(css));
  if (!surfaces.length) return out;
  const loud = (css) => (css ? Math.max(...surfaces.map((s) => getContrastRatio(s, css))) : 0);
  // Walk from the loudest tier down: tertiary must stay below secondary.
  const pairs = [['--text-secondary', '--text-tertiary']];
  pairs.forEach(([upper, lower]) => {
    if (locked.has(lower) || !parseOklch(out[upper]) || !parseOklch(out[lower])) return;
    const ceiling = loud(out[upper]) * 0.995;
    if (loud(out[lower]) <= ceiling) return;
    const ok = parseOklch(out[lower]);
    const dirs = ok.l > 0.5 ? [-1, 1] : [1, -1];
    // Move the lower tier away from the surfaces (keeps its hue, loses loudness).
    for (let d = 8; d <= 1000; d += 1) {
      for (const sgn of dirs) {
        const l = ok.l + sgn * d * 0.001;
        if (l < 0 || l > 1) continue;
        const trial = gamutSafeCss(l, ok.c, ok.h);
        if (loud(trial) <= ceiling) {
          out[lower] = trial;
          return;
        }
      }
    }
  });
  return out;
}

/**
 * Per-element pair floor. The scanner measures real painted (ink, surface) pairs
 * on the ORIGINAL page (`paintedPairs`). Each failing pair whose ink is a text
 * token is solved against its projected surface: the ink's lightness moves (hue
 * and chroma kept) until the projected pair meets its WCAG role target. Surfaces
 * never move here, locked and manually overridden tokens are never touched, and
 * image-backed pairs are counted but not guaranteed. Unsolvable pairs are reported.
 *
 * Returns `{ siteTokens, report }`, where `report.remaining` counts pairs that still
 * fail after the pass, measured on the projected values.
 */
export function enforcePairFloors(siteTokens, classifiedTokens, scannedTokens, paintedPairs, {
  lockedKeys = new Set(),
  manualOverrides = {},
} = {}) {
  const report = { checked: 0, fixed: 0, unsolved: 0, unmapped: 0, imageBacked: 0, remaining: 0 };
  if (!siteTokens || !Array.isArray(paintedPairs) || !paintedPairs.length) return { siteTokens, report };

  const locked = lockedKeys instanceof Set ? lockedKeys : new Set(Array.isArray(lockedKeys) ? lockedKeys : []);
  const classifiedByKey = new Map((classifiedTokens || []).map((t) => [t.key, t]));
  const opaque = (css) => {
    const ok = parseAnyColor(css);
    return ok && (ok.a == null || ok.a >= 0.999) ? ok : null;
  };
  const rgbKeyOf = (ok) => {
    const c = oklchToRgbObj(ok.l, ok.c, ok.h, 1);
    return `${c.r},${c.g},${c.b}`;
  };

  // Painted RGB -> token keys whose ORIGINAL colour is exactly that RGB.
  const keysByRgb = new Map();
  for (const s of scannedTokens || []) {
    if (!s || !s.key || !(s.key in siteTokens)) continue;
    const ok = opaque(s.computedValue || s.rawValue);
    if (!ok) continue;
    const k = rgbKeyOf(ok);
    if (!keysByRgb.has(k)) keysByRgb.set(k, []);
    keysByRgb.get(k).push(s.key);
  }

  const isInkCandidate = (key) => {
    const tok = classifiedByKey.get(key);
    if (!tok || locked.has(key) || key in manualOverrides) return false;
    if (isSurfaceProtectedToken(tok)) return false;
    // A measured pair already proves this colour is painted as ink; the category
    // (Text, or a body/link token by key or binding) is what makes it safe to move.
    return tok.category === 'Text' || isBodyTextToken(tok) || isInlineLinkToken(tok);
  };
  const surfaceKeyFor = (rgb) => {
    const keys = (keysByRgb.get(rgb) || []).filter((k) => k in siteTokens);
    const cls = (k) => classifiedByKey.get(k)?.category === 'Surfaces' ? 0 : 1;
    return keys.sort((a, b) => cls(a) - cls(b))[0] || null;
  };

  const out = { ...siteTokens };
  const pairs = paintedPairs
    .filter((p) => p && p.ink && p.bg)
    .sort((a, b) => (a.ratio ?? 0) - (b.ratio ?? 0));
  const mapped = [];

  for (const p of pairs) {
    if (p.image) { report.imageBacked++; continue; }
    const role = inkRoleOf({ tag: p.tag, role: p.role, isLink: p.isLink, isControl: p.isControl });
    const required = requiredRatio(role, { fontPx: p.fontPx, fontWeight: p.fontWeight });
    const bgKey = surfaceKeyFor(p.bg);
    const inkAll = (keysByRgb.get(p.ink) || []).filter((k) => k !== bgKey);
    const inkKeys = inkAll.filter(isInkCandidate);
    const surface = bgKey ? opaque(out[bgKey]) : null;
    report.checked++;
    if (!surface || !inkAll.length) { report.unmapped++; continue; }
    if (!inkKeys.length) {
      // The ink exists but none of its tokens may move (locked, overridden, or unsafe).
      report.unsolved++;
      mapped.push({ required, bgKey, inkKey: inkAll[0] });
      continue;
    }
    const m = { required, bgKey, inkKey: inkKeys[0] };
    mapped.push(m);

    let solved = false;
    for (const key of inkKeys) {
      const ink = opaque(out[key]);
      if (!ink) continue;
      const res = solvePairContrast({ ink, surface, required });
      if (res.moved === 'none') { m.inkKey = key; solved = true; break; }
      if (res.moved === 'ink' && res.ok) {
        const tok = classifiedByKey.get(key);
        out[key] = serializeTokenColor(res.ink, tok?.formatKind || 'color', tok?.rawValue);
        report.fixed++;
        m.inkKey = key;
        solved = true;
        break;
      }
    }
    if (!solved) report.unsolved++;
  }

  // Final, honest tally on the projected values (a later pair can move an ink an
  // earlier pair already fixed, so the first count is not enough).
  for (const m of mapped) {
    const ink = opaque(out[m.inkKey]);
    const surface = opaque(out[m.bgKey]);
    if (!ink || !surface) continue;
    const ratio = getContrastRatio(gamutSafeCss(surface.l, surface.c, surface.h), gamutSafeCss(ink.l, ink.c, ink.h));
    if (ratio + 1e-9 < m.required) report.remaining++;
  }
  return { siteTokens: out, report };
}

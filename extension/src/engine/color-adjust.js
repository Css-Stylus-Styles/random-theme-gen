/**
 * @file color-adjust.js
 * Responsibility: the ONE authoritative OKLCH adjustment pipeline, shared by
 * whole-theme tuning (Fine-Tune → "All Colors") and selective Fine-Tune layers.
 * Works identically on the 17 canonical engine tokens AND on unlimited real
 * website tokens (authored CSS vars, hardcoded colours, virtual `--ntb-*` roles).
 *
 * Public contract:
 * - Exports `ADJUST_DEFAULTS`, `isAccentLikeToken`, `computePaletteStats`,
 *   `adjustSingleOklch`, `adjustOklchWithRole`, `applyUnifiedAdjustments`,
 *   `tokenCategoryOf`.
 *
 * Invariants:
 * - Always pure: every transform starts from a frozen base, so dragging back and
 *   forth can never compound or drift.
 * - Adaptive pivots: Contrast and Separation derive their midpoint from the real
 *   lightness spread of the input palette, so dark themes never crush to #000 and
 *   light themes never blow out to #fff.
 * - Gamut-safe and alpha-preserving: serialization goes through `gamutSafeCss`,
 *   and the returned object always carries the input alpha.
 *
 * Why the previous maths failed, and what replaced it:
 * - Separation used `TOKEN_MAP[key]`, which only knows the 17 engine roles. Real
 *   site tokens (`--yt-spec-*`, `--ntb-*`) fell through as "not an accent", so
 *   everything was desaturated. It now classifies by canonical role, then by
 *   scanned-token category, then by perceptual chroma, AND it pulls tonal layers
 *   (card vs page) apart as well as accent-vs-neutral chroma.
 * - Contrast pivoted around a hardcoded L = 0.60, crushing dark themes and blowing
 *   out light ones. It now pivots on the palette's own midpoint.
 * - Dehaze was inverted: higher values added haze. Positive now removes milky fog
 *   (micro-contrast + a small chroma lift); negative deliberately softens.
 */

import { clamp, normaliseHue, gamutSafeCss, parseOklch, hexToOklch } from './color-math.js';
import { TOKEN_MAP, TUNER_ACCENT_TYPES } from './presets.js';

/** Neutral values for every control. A control at its default changes nothing. */
export const ADJUST_DEFAULTS = Object.freeze({
  // Primary five (always visible in the studio).
  hueShift: 0, // -180 .. +180 deg
  chromaGain: 1, // 0 .. 2x
  lightShift: 0, // -0.5 .. +0.5
  contrast: 1, // 0.5 .. 1.8 (adaptive S-spread)
  separation: 1, // 0.4 .. 2.0 (tonal layers + accent chroma apart)

  // Collapsed "More Polish" accordion.
  dehaze: 0, // -0.6 matte/hazy .. +0.6 crisp/de-hazed
  vibrance: 0, // -0.5 .. +1.0 (boosts muted colours more than vivid ones)
  warmth: 0, // -30 .. +30 deg (hue temperature nudge)
  tintHue: 220, // 0 .. 360 (colourise hue, especially pure grays)
  tintChroma: 0, // 0 .. 0.25 (colourise strength)
  lift: 0, // 0 .. 0.20 (black point floor)
  gain: 1, // 0.80 .. 1.0 (white point ceiling)
  gamma: 1, // 0.50 .. 2.0 (midtone curve)
});

/** Token type ('surface' | 'text' | ...) for an engine key or a scanned token. */
export function tokenCategoryOf(key, metaMap) {
  const canon = TOKEN_MAP[key];
  if (canon) return canon.type;
  const meta = metaMap && (metaMap instanceof Map ? metaMap.get(key) : metaMap[key]);
  const cat = String((meta && meta.category) || '').toLowerCase();
  if (cat === 'surfaces') return 'surface';
  if (cat === 'actions') return 'action';
  if (cat === 'borders') return 'border';
  if (cat === 'text' || cat === 'accent' || cat === 'status') return cat;
  return cat || 'surface';
}

/**
 * Accent/action/status colour vs neutral surface/text/border.
 * Works for the 17 canonical roles and for any of the 600+ scanned site tokens.
 */
export function isAccentLikeToken(key, ok, metaMap) {
  // 1. Canonical 17-role engine map.
  const canon = TOKEN_MAP[key];
  if (canon) return TUNER_ACCENT_TYPES.has(canon.type);

  // 2. Scanned-token classification metadata (auto-mapper or a user category).
  const meta = metaMap && (metaMap instanceof Map ? metaMap.get(key) : metaMap[key]);
  if (meta && meta.category) {
    const cat = String(meta.category).toLowerCase();
    if (cat === 'actions' || cat === 'accent' || cat === 'status') return true;
    if (cat === 'surfaces' || cat === 'text' || cat === 'borders') return false;
  }

  // 3. Perceptual fallback: anything noticeably chromatic behaves as an accent.
  return Boolean(ok) && ok.c >= 0.055;
}

/**
 * Adaptive lightness statistics across a palette.
 * - `overallPivotL`: midpoint between the darkest and lightest token, clamped to
 *   [0.32, 0.68] so contrast always has headroom in both directions.
 * - `surfaceMeanL`: mean lightness of neutral surfaces, which Separation pivots
 *   tonal layers on (cards pull away from the page without crushing).
 * - `textMeanL`: mean lightness of text tokens.
 */
export function computePaletteStats(parsedEntries, metaMap) {
  let minL = 1;
  let maxL = 0;
  let surfSum = 0;
  let surfCount = 0;
  let textSum = 0;
  let textCount = 0;

  for (const entry of parsedEntries || []) {
    const ok = entry && entry.ok;
    if (!ok) continue;
    if (ok.l < minL) minL = ok.l;
    if (ok.l > maxL) maxL = ok.l;

    // Callers may hand over a resolved role (the 600-token drag loop already
    // knows whether a site token is an accent), otherwise resolve from the key.
    const type =
      entry.isAccent === true
        ? 'action'
        : entry.type || tokenCategoryOf(entry.key, metaMap);
    if (type === 'surface') {
      surfSum += ok.l;
      surfCount++;
    } else if (type === 'text') {
      textSum += ok.l;
      textCount++;
    }
  }

  const overallPivotL = minL < maxL ? clamp((minL + maxL) * 0.5, 0.32, 0.68) : 0.5;
  const surfaceMeanL = surfCount > 0 ? surfSum / surfCount : overallPivotL;
  const textMeanL = textCount > 0 ? textSum / textCount : overallPivotL;

  return { overallPivotL, surfaceMeanL, textMeanL, minL, maxL };
}

/**
 * Lightness is spread in logit space, not linearly.
 *
 * A linear S-curve has to clip at 0 and 1: a dark theme whose text sits at 0.92
 * gets a midpoint near 0.57, so raising contrast drives its 0.14 background below
 * zero (black crush, cards merging into the page) and a light theme's 0.99 card
 * above one (white blowout). Spreading `logit(L)` and mapping back is monotonic,
 * exact at amount = 1, approaches but never reaches 0 or 1, and keeps the tonal
 * ladder (background < card < raised) in order — so contrast widens the gaps it
 * should widen instead of flattening dark surfaces together.
 */
const LOGIT_EPS = 0.004;

function logit(l) {
  const x = clamp(l, LOGIT_EPS, 1 - LOGIT_EPS);
  return Math.log(x / (1 - x));
}

function logistic(z) {
  if (z > 14) return 1 - 1e-5;
  if (z < -14) return 1e-5;
  return 1 / (1 + Math.exp(-z));
}

/** Monotone, clip-free contrast spread around an adaptive pivot (1 = identity). */
function applyAdaptiveContrast(l, pivot, amount) {
  if (amount === 1) return l;
  const center = logit(pivot);
  return clamp(logistic(center + (logit(l) - center) * amount), 0, 1);
}

/**
 * Transform one OKLCH colour with an explicit accent/neutral role.
 *
 * Split out from `adjustSingleOklch` so the 600-token drag loop can pass the
 * projector's own classification instead of re-resolving a key map per frame.
 */
export function adjustOklchWithRole(ok, isAccent, params = {}, stats = null) {
  const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
  const hueShift = clamp(num(params.hueShift, 0), -180, 180);
  const chromaGain = clamp(num(params.chromaGain, 1), 0, 2);
  const lightShift = clamp(num(params.lightShift, 0), -0.5, 0.5);
  const contrast = clamp(num(params.contrast, 1), 0.5, 1.8);
  const separation = clamp(num(params.separation, 1), 0.4, 2);
  const dehaze = clamp(num(params.dehaze, 0), -0.6, 0.6);
  const vibrance = clamp(num(params.vibrance, 0), -0.5, 1);
  const warmth = clamp(num(params.warmth, 0), -30, 30);
  const tintHue = normaliseHue(num(params.tintHue, 220));
  const tintChroma = clamp(num(params.tintChroma, 0), 0, 0.25);
  const lift = clamp(num(params.lift, 0), 0, 0.2);
  const gain = clamp(num(params.gain, 1), 0.8, 1);
  const gamma = clamp(num(params.gamma, 1), 0.5, 2);

  const pivotL = Number.isFinite(stats?.overallPivotL) ? stats.overallPivotL : 0.5;
  const surfMeanL = Number.isFinite(stats?.surfaceMeanL) ? stats.surfaceMeanL : pivotL;

  let l = clamp(ok.l + lightShift, 0, 1);
  let c = clamp(ok.c * chromaGain, 0, 0.4);
  let h = normaliseHue(ok.h + hueShift);

  // 1. Separation: two axes. Tonal layers spread around the surface mean so flat
  //    UI gains depth; chroma goes up on accents and down on neutrals.
  if (separation !== 1) {
    const tonalPivot = isAccent ? pivotL : surfMeanL;
    const tonalSpread = 1 + (separation - 1) * 0.9;
    l = clamp(tonalPivot + (l - tonalPivot) * tonalSpread, 0.015, 0.985);

    const chromaFactor = Math.pow(separation, 0.7);
    c = isAccent ? clamp(c * chromaFactor, 0, 0.4) : clamp(c / chromaFactor, 0, 0.4);
  }

  // 2. Adaptive contrast around the palette's real midpoint.
  if (contrast !== 1) l = applyAdaptiveContrast(l, pivotL, contrast);

  // 3. Dehaze: positive clears milky fog, negative softens to a matte finish.
  if (dehaze !== 0) {
    if (dehaze > 0) {
      l = applyAdaptiveContrast(l, pivotL, 1 + dehaze * 0.45);
      c = clamp(c * (1 + dehaze * 0.35), 0, 0.4);
    } else {
      const haze = -dehaze;
      c = clamp(c * (1 - haze * 0.75), 0, 0.4);
      l = clamp(pivotL + (l - pivotL) * (1 - haze * 0.45), 0, 1);
    }
  }

  // 4. Vibrance protects colours that are already vivid.
  if (vibrance !== 0) {
    const head = 1 - c / 0.4;
    c = clamp(c + vibrance * 0.18 * head * head, 0, 0.4);
  }

  // 5. Tint: blend in Cartesian a/b, so a pure gray (C = 0) adopts the tint hue
  //    smoothly instead of rotating a meaningless hue angle.
  if (tintChroma > 0.0005) {
    const r1 = (h * Math.PI) / 180;
    const r2 = (tintHue * Math.PI) / 180;
    const a = c * Math.cos(r1) + tintChroma * Math.cos(r2);
    const b = c * Math.sin(r1) + tintChroma * Math.sin(r2);
    c = clamp(Math.hypot(a, b), 0, 0.4);
    h = normaliseHue((Math.atan2(b, a) * 180) / Math.PI);
  }

  // 6. Black point / white point / gamma remap.
  if (lift !== 0 || gain !== 1 || gamma !== 1) {
    l = clamp(lift + (gain - lift) * Math.pow(clamp(l, 0, 1), 1 / gamma), 0, 1);
  }

  // 7. Warmth.
  if (warmth !== 0) h = normaliseHue(h + warmth * 0.75);

  const out = { l, c, h, a: ok.a != null ? ok.a : 1 };
  return safeOklchOutput(out, ok);
}

/**
 * Guarantee an OKLCH object has finite, clamped numbers; fall back to input
 * so a math edge case can NEVER emit invalid CSS or revert the live page.
 */
export function safeOklchOutput(candidate, fallback) {
  const fb = fallback || { l: 0.5, c: 0, h: 0, a: 1 };
  const l = Number.isFinite(candidate?.l) ? clamp(candidate.l, 0, 1) : clamp(fb.l ?? 0.5, 0, 1);
  const c = Number.isFinite(candidate?.c) ? clamp(candidate.c, 0, 0.4) : clamp(fb.c ?? 0, 0, 0.4);
  const h = Number.isFinite(candidate?.h) ? normaliseHue(candidate.h) : normaliseHue(fb.h ?? 0);
  const a = Number.isFinite(candidate?.a) ? clamp(candidate.a, 0, 1) : clamp(fb.a ?? 1, 0, 1);
  return { l, c, h, a };
}

/** Transform one colour, resolving its role from an engine key or token meta. */
export function adjustSingleOklch(ok, key, params = {}, stats = null, metaMap = null) {
  return adjustOklchWithRole(ok, isAccentLikeToken(key, ok, metaMap), params, stats);
}

/**
 * Alpha as authored (`oklch(… / 40%)`, `oklch(… / 0.4)`). `parseOklch` only
 * returns L/C/H, and theme tokens can be translucent (overlays, scrims).
 */
function alphaOf(str) {
  const m = /\/\s*([-+\d.]+)(%?)\s*\)/.exec(str);
  if (!m) return 1;
  const v = parseFloat(m[1]);
  if (!Number.isFinite(v)) return 1;
  return clamp(m[2] === '%' ? v / 100 : v, 0, 1);
}

/** Parse a theme/token map into `[{ key, val, ok }]` (unparseable values kept). */
export function parsePaletteEntries(themeObj) {
  return Object.entries(themeObj || {}).map(([key, val]) => {
    let ok = null;
    if (typeof val === 'string') {
      ok = parseOklch(val) || (val.startsWith('#') ? hexToOklch(val) : null);
      if (ok && val.startsWith('oklch')) ok.a = alphaOf(val);
    }
    return { key, val, ok };
  });
}

/**
 * Whole-theme tuning.
 *
 * `options.allowedTypes` restricts the pass to a set of token types (the
 * Surfaces / Text / Actions / Borders / Accent / Status scope chips); tokens
 * outside the set are simply absent from the result so the caller can merge.
 */
export function applyUnifiedAdjustments(themeObj, params, metaMap = null, options = {}) {
  const allowed = options.allowedTypes ? new Set(options.allowedTypes) : null;
  const entries = parsePaletteEntries(themeObj);
  const stats = computePaletteStats(entries, metaMap);
  const out = {};
  for (const { key, val, ok } of entries) {
    if (!ok) {
      out[key] = val;
      continue;
    }
    if (allowed && !allowed.has(tokenCategoryOf(key, metaMap))) continue;
    const next = adjustSingleOklch(ok, key, params, stats, metaMap);
    const css = gamutSafeCss(next.l, next.c, next.h);
    // `gamutSafeCss` has no alpha channel; theme tokens can (rgb(... / 50%)).
    out[key] =
      next.a != null && next.a < 0.999
        ? css.replace(/\)$/, ` / ${Math.round(next.a * 1000) / 1000})`)
        : css;
  }
  return out;
}

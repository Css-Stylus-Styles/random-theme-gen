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
  getContrastRatio,
} from './color-math.js';
import { PALETTE_SPEC, toneSeed, applyTone } from './palette-invariants.js';
import { harmonizeCreativeTheme } from './contrast-harmony.js';

export const HARMONIES = ['monochromatic', 'analogous', 'complementary', 'split-complementary', 'triadic', 'tetradic'];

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
    ...(r.rich === true ? { rich: true } : {}),
    ...(r.creative === true ? { creative: true } : {}),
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

const GAMUT_STEP = [
  [-0.045, 0.003], [-0.03, 0.004], [-0.02, 0.003], [-0.012, 0.002], [-0.006, 0.0015], [0, 0],
  [0.006, 0.0015], [0.012, 0.002], [0.02, 0.003], [0.03, 0.004], [0.045, 0.003],
];

/** Serialized L of a gamut-safe CSS colour. */
function cssL(css) {
  const ok = parseOklch(css);
  return ok ? ok.l : null;
}

/** Slightly under the sRGB gamut ceiling so rounded/quantized output stays in gamut. */
function fitChroma(l, h, want) {
  const w = Math.max(0, Number.isFinite(want) ? want : 0);
  return clamp(Math.min(w, maxSrgbChroma(l, h) * 0.92), 0, w);
}

/**
 * Apply the tone anchors to an ABSOLUTE ladder: rise is scaled by (1 - lift)
 * and squash by (1 - gain), so a full ladder stays ordered and within [0,1].
 * The result stays monotone in the input index (both factors are positive).
 */
function applyAnchors(v, anchors) {
  return clamp(applyTone(v, anchors) * (1 - (anchors.lift || 0)) + (anchors.gain || 0), 0, 1);
}

/**
 * Contrast-driven ink ladder. Roles are solved from their contrast against
 * `surfaces[0]` in quantized OKLCH L steps, so the primary->secondary->tertiary
 * ratio steps hold BY CONSTRUCTION on every roll. Tried: full tinted ink, hue
 * dropped to near-grey (contrast parity only), then grey.
 */
function buildInkLadder(seedL, hue, maxChroma, surfaces, spec, tone, bgCss) {
  const bg = bgCss || surfaces[0];
  const steps = spec.textSteps;
  const ratiosOn = (css) => surfaces.map((s) => getContrastRatio(s, css));
  const worstRatio = (css) => Math.min(...ratiosOn(css));
  // Contrast is a steep non-linear function of L: below L ~ 0.25 every step of L
  // buys almost nothing, so a *ratio* ladder cannot be built by walking L from
  // black. Instead the ladder is anchored at the darkest (light) / lightest (dark)
  // ink that still clears the primary floor and then walked toward the
  // background in L until each tier drops by its ratio factor.
  const dir = seedL > 0.5 ? 1 : -1; // from the extreme ink back toward the page
  const extreme = seedL > 0.5 ? 1 : 0;
  const at = (l, chroma) => gamutSafeCss(clamp(l, 0, 1), fitChroma(clamp(l, 0, 1), hue, chroma), hue);
  const build = (chroma) => {
    // Anchor: the ink closest to the pure extreme (uniform to every hue) that
    // still clears the primary floor on the worst surface.
    let anchorL = null;
    for (let i = 0; i <= 1000; i += 1) {
      const l = Math.round((extreme + (seedL > 0.5 ? -1 : 1) * (i / 1000)) * 1000) / 1000;
      if (l < 0 || l > 1) continue;
      if (worstRatio(at(l, chroma)) >= spec.textPrimaryFloor) { anchorL = l; break; }
    }
    if (anchorL == null) anchorL = clamp(seedL, 0, 1);
    const tp = at(anchorL, chroma);
    // Walk AWAY from the extreme in L; each tier stops at its own ratio band.
    const picks = [tp];
    const targets = [tp ? worstRatio(tp) / steps['primary-secondary'] : spec.readingFloor];
    for (let i = 1; i <= 1000 && picks.length < 3; i += 1) {
      const l = Math.round((anchorL - dir * (i / 1000)) * 1000) / 1000;
      if (l < 0 || l > 1) continue;
      const css = at(l, chroma);
      const want = picks.length === 1 ? targets[0] : targets[0] / steps['secondary-tertiary'];
      if (worstRatio(css) <= want) picks.push(css);
    }
    while (picks.length < 3) picks.push(at(clamp(anchorL - dir * 0.06 * picks.length, 0, 1), chroma));
    return picks;
  };
  const neutralC = Math.min(maxChroma, tone === 'dark' ? 0.008 : 0.012);
  const candidates = [build(maxChroma), build(neutralC), build(0.0025), build(0)];
  // Prefer the tinted ladder unless its anchor is so close to the extreme that
  // the tint no longer reads; then fall back to progressively greyer ink.
  const distinct = (set) => new Set(set.map((c) => c)).size === 3;
  const ordered = (set) =>
    set.length === 3 &&
    (seedL > 0.5
      ? parseOklch(set[0]).l > parseOklch(set[1]).l && parseOklch(set[1]).l > parseOklch(set[2]).l
      : parseOklch(set[0]).l < parseOklch(set[1]).l && parseOklch(set[1]).l < parseOklch(set[2]).l);
  const ok = candidates.find((set) => distinct(set) && ordered(set) && worstRatio(set[2]) >= spec.readingFloor);
  return ok || candidates[candidates.length - 1];
}

/**
 * Links must read against the page. The marker starts as the accent fill; when
 * that fill is too low-chroma / too close to the surface (a pastel roll, a
 * near-neutral seed), walk it toward the readable extreme IN ITS OWN HUE FAMILY
 * so the link stays in band instead of collapsing into plain black text.
 */
function linkOn(fillCss, surfaceCss, wantC, readingFloor = 4.5) {
  if (getContrastRatio(surfaceCss, fillCss) >= readingFloor) return fillCss;
  const ok = parseOklch(fillCss);
  if (!ok) return fillCss;
  const dirs = ok.l >= (parseOklch(surfaceCss) || ok).l ? [1, -1] : [-1, 1];
  for (const d of dirs) {
    for (let i = 1; i <= 500; i += 1) {
      const l = clamp(ok.l + (d * i) / 1000, 0, 1);
      const c = clamp(Math.max(ok.c, wantC * 0.8), 0, 0.4);
      const css = gamutSafeCss(l, fitChroma(l, ok.h, c), ok.h);
      if (getContrastRatio(surfaceCss, css) >= readingFloor + 0.3) return css;
    }
  }
  return fillCss;
}

/**
 * The label colour that sits ON an accent fill. Picked by measuring, never by a
 * fixed offset: walk the ink direction from the fill until the palette's content
 * floor is met, and if the fill is too mid-toned for either extreme, nudge the
 * fill itself rather than shipping an unreadable label.
 */
function contentOn(fillCss, tone, hue) {
  const floor = PALETTE_SPEC.full.contentFloor || 4.5;
  const dirs = tone === 'light' ? ['dark', 'light'] : ['light', 'dark'];
  for (const d of dirs) {
    const start = d === 'dark' ? 0.02 : 0.99;
    const step = d === 'dark' ? 0.002 : -0.002;
    for (let i = 0; i <= 480; i += 1) {
      const l = clamp(start + step * i, 0.015, 0.99);
      const css = gamutSafeCss(l, fitChroma(l, hue, 0.012), hue);
      if (getContrastRatio(fillCss, css) >= floor + 0.35) return css;
    }
  }
  return gamutSafeCss(tone === 'light' ? 0.03 : 0.97, 0.012, hue);
}
/**
 * Tone-aware ladder shared by FULL and RICH. The absolute tables below are the
 * spec (palette-invariants)’s minimum deltas at their canonical spacing; the
 * seed shifts every rung, the anchors move the black/white ends, and dark/light
 * are the same table read from opposite ends of the tone axis.
 */
export function generateToneLadderTheme(seed, ctx) {
  const { mode, baseHue, accentHue } = ctx;
  const tone = mode === 'light' ? 'light' : 'dark';
  const anchors = { lift: seed.toneLift, gain: seed.toneGain, gamma: seed.toneGamma };
  const r = ctx.rich ? PALETTE_SPEC.rich : PALETTE_SPEC.full;
  const shift = clamp(Number(seed.lightnessShift) || 0, -0.05, 0.05);
  const spreadK = clamp(seed.surfaceLightnessSpread == null ? 1 : seed.surfaceLightnessSpread, 0.6, 1.5);
  // RICH tinted surfaces sit in a narrow, deliberately visible band; a seed can
  // steer inside it but never out of it.
  const surfaceChroma = ctx.rich
    ? clamp(seed.surfaceChroma != null ? seed.surfaceChroma : 0.05, 0.035, r.surfaceChroma.max)
    : clamp(ctx.neutralChroma, 0, r.surfaceChroma.max);
  const inkChroma = ctx.rich ? Math.min(surfaceChroma * 0.35, r.textChromaMax) : surfaceChroma;
  // The accent must actually SPEND its band: clamp to the mode floor first, then
  // let the gamut ceiling reduce it (the validator allows for that).
  const statusChroma = clamp(ctx.accentChroma * 0.8, 0, r.statusChromaMax);
  const STATUS_HUES = [145, 85, 25];

  /**
   * Absolute ladder: `base` is the page (--app-bg) and `step` the canonical
   * elevation distance. The result is squeezed into the mode's own band, so FULL
   * keeps its tight steps and RICH its wide ones whatever the anchors do.
   */
  const band = tone === 'light' ? r.surface.light : r.surface.dark;
  const stepSize = Math.abs(band.step);
  const table = (base, deltas) =>
    deltas
      .map((d) => applyAnchors(base + d * stepSize * spreadK, anchors) + shift)
      .map((v, i) => clamp(v, band.min + stepSize * i, band.max - stepSize * (deltas.length - 1 - i)));
  // Enforce the minimum delta, so a clamped/shifted rung can never invert.
  const ordered = (vals, minGap, dir) => {
    const out = vals.slice();
    for (let i = 1; i < out.length; i += 1) {
      if ((out[i] - out[i - 1]) * dir < minGap) out[i] = out[i - 1] + dir * minGap;
    }
    // Repair the free end by pushing the other way if we ran past the range.
    if (out[out.length - 1] > 0.995 || out[out.length - 1] < 0.02) {
      const over = out[out.length - 1] > 0.995 ? out[out.length - 1] - 0.995 : 0.02 - out[out.length - 1];
      for (let i = 0; i < out.length; i += 1) out[i] -= dir * over;
    }
    return out.map((v) => clamp(v, 0.02, 0.995));
  };

  const STATUS_L = ctx.rich
    ? tone === 'light'
      ? [0.36, 0.44, 0.44]
      : [0.78, 0.84, 0.72]
    : tone === 'light'
      ? [0.32, 0.3, 0.42]
      : [0.68, 0.74, 0.64];
  /**
   * Final authority on elevation. Light pages descend from --app-bg (app > S1 >
   * S2 > S3) and dark pages rise (app < S1 < S2 < S3); either way the direction
   * and the minimum delta are FIXED and only the seed's position/spacing move.
   */
  const fitBand = (vals) => {
    const b = tone === 'light' ? r.surface.light : r.surface.dark;
    const gap = Math.abs(b.step);
    const n = vals.length;
    const dirn = tone === 'light' ? -1 : 1;
    // Anchors may leave the raw ladder non-monotone; the band is the authority.
    const ascending = dirn > 0;
    const anchor = clamp(vals[0], b.min, b.max);
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const want = vals[i];
      const floorL = ascending ? b.min + gap * i : b.min;
      const ceilL = ascending ? b.max : b.max - gap * i;
      out.push(clamp(Math.min(Math.max(want, floorL), ceilL), b.min, b.max));
    }
    // Enforce the minimum delta from the ladder start, so spacing is real.
    const start = ascending
      ? clamp(out[0], b.min, Math.max(b.min, b.max - gap * (n - 1)))
      : clamp(out[0], Math.min(b.max, b.min + gap * (n - 1)), b.max);
    const res = [start];
    for (let i = 1; i < n; i += 1) {
      const minL = res[i - 1] + dirn * gap;
      res.push(ascending ? Math.max(Math.min(out[i], b.max), minL) : Math.max(Math.min(out[i], res[i - 1] - gap), b.min));
    }
    void anchor;
    return res.map((v) => clamp(v, 0.015, 0.995));
  };
  const statusC = (h, l) => clamp(Math.min(statusChroma, maxSrgbChroma(l, h) * 0.92), 0, r.statusChromaMax);

  /**
   * FINAL accent geometry. The fill spends its band's chroma floor no matter how
   * neutral the seed is (otherwise a grey seed silently ships a grey "accent"),
   * and the gamut ceiling is applied last, inside fitChroma.
   */
  const accentFloor = ctx.rich ? r.accent.chroma[0] : Math.max(r.accent.chroma[0], 0.06);
  const fillC = clamp(Math.max(ctx.accentChroma, accentFloor), r.accent.chroma[0], r.accent.chroma[1]);
  const build = (toneName) => {
    const light = toneName === 'light';
    const accBand = light ? r.accent.light : r.accent.dark;
    const fillL = clamp(ctx.rich ? (light ? 0.5 : 0.72) : light ? 0.52 : 0.74, accBand.l[0], accBand.l[1]);
    return {
      fillL,
      accentCss: gamutSafeCss(fillL, fitChroma(fillL, accentHue, fillC), accentHue),
      markerCss: gamutSafeCss(fillL, fitChroma(fillL, accentHue, Math.max(fillC, r.link.chroma[0])), accentHue),
    };
  };
  const STATUS_L = tone === 'light' ? (ctx.rich ? [0.36, 0.44, 0.44] : [0.32, 0.3, 0.42]) : ctx.rich ? [0.78, 0.84, 0.72] : [0.68, 0.74, 0.64];
  const statusTint = (h, l) => clamp(Math.min(statusChroma, maxSrgbChroma(l, h) * 0.92), 0, r.statusChromaMax);
  const fillGeom = build(tone);
  const accentCss = fillGeom.accentCss;
  const surfaces = tone === 'light'
    ? fitBand(table(ctx.rich ? 0.99 : 0.9, ctx.rich ? [0, -0.05, -0.1, -0.15] : [0, -0.03, -0.06, -0.094]))
    : fitBand(table(ctx.rich ? 0.035 : 0.11, [0, 0.04, 0.09, 0.15]));
  const surfaceCss = surfaces.map((l) => gamutSafeCss(l, fitChroma(l, baseHue, surfaceChroma), baseHue));
  const inkSeed = applyAnchors(tone === 'light' ? 0.06 : 0.95, anchors);
  const [tp, ts, tt] = buildInkLadder(inkSeed, baseHue, clamp(inkChroma, 0, r.textChromaMax), surfaceCss, r, tone, surfaceCss[0]);
  const tpL = cssL(tp);
  const light = tone === 'light';
  return {
    '--app-bg': surfaceCss[0],
    '--surface-1': surfaceCss[1],
    '--surface-2': surfaceCss[2],
    '--surface-3': surfaceCss[3],
    '--text-primary': tp,
    '--text-secondary': ts,
    '--text-tertiary': tt,
    '--primary-fill': accentCss,
    '--primary-content': contentOn(accentCss, tone, accentHue),
    '--secondary-fill': gamutSafeCss(
      applyAnchors(light ? 0.78 : 0.26, anchors),
      fitChroma(light ? 0.78 : 0.26, baseHue, surfaceChroma * 1.3),
      baseHue,
    ),
    '--secondary-content': gamutSafeCss(clamp(tpL + (light ? 0.06 : -0.03), light ? 0.16 : 0.9, light ? 0.3 : 0.97), inkChroma, baseHue),
    '--border-dim': gamutSafeCss(
      clamp((light ? 0.83 : 0.33) + shift, light ? 0.77 : 0.28, light ? 0.9 : 0.4),
      fitChroma(light ? 0.83 : 0.33, baseHue, surfaceChroma * 1.2),
      baseHue,
    ),
    '--border-strong': gamutSafeCss(
      clamp((light ? 0.72 : 0.48) + shift, light ? 0.64 : 0.42, light ? 0.84 : 0.56),
      fitChroma(light ? 0.72 : 0.48, baseHue, surfaceChroma * 1.4),
      baseHue,
    ),
    '--accent-marker': linkOn(fillGeom.markerCss, surfaceCss[0], r.link.chroma[0], r.readingFloor),
    '--status-success': gamutSafeCss(STATUS_L[0], statusTint(145, STATUS_L[0]), 145),
    '--status-warning': gamutSafeCss(STATUS_L[1], statusTint(85, STATUS_L[1]), 85),
    '--status-danger': gamutSafeCss(STATUS_L[2], statusTint(25, STATUS_L[2]), 25),
  };
}
}
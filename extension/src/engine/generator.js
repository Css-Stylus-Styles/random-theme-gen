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
} from './color-math.js';

export const HARMONIES = ['monochromatic', 'analogous', 'complementary', 'split-complementary', 'triadic'];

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
  'sh-hue': { min: -180, max: 180, step: 1, format: (v) => String(Math.round(v)) },
  'sh-chroma': { min: 0, max: 2, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-light': { min: -0.5, max: 0.5, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-contrast': { min: 0.5, max: 1.8, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-separation': { min: 0.5, max: 2, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-dehaze': { min: 0, max: 0.6, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-vibrance': { min: -0.5, max: 1, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-warmth': { min: -30, max: 30, step: 1, format: signedInt },
  'sh-fx-lift': { min: 0, max: 0.2, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-gain': { min: 0.8, max: 1, step: 0.01, format: (v) => v.toFixed(2) },
  'sh-fx-gamma': { min: 0.5, max: 2, step: 0.01, format: (v) => v.toFixed(2) },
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

export function generateCohesiveTheme(seed) {
  const mode = seed.mode === 'light' ? 'light' : 'dark';
  const lift = clamp(seed.lift != null ? seed.lift : 0.05, 0, 0.2);
  const gain = clamp(seed.gain != null ? seed.gain : 0.95, 0.8, 1);
  const gamma = clamp(seed.gamma != null ? seed.gamma : 1, 0.5, 2);
  const remap = (l) => clamp(lift + (gain - lift) * Math.pow(clamp(l, 0, 1), 1 / gamma), 0, 1);

  const fillTargetL = mode === 'light' ? 0.38 : 0.62;
  const refL = remap(fillTargetL);
  const tempShift = ((seed.temperature || 0) / 100) * 15 * ((refL - 0.5) * 2);
  const baseHue = normaliseHue(seed.hue + tempShift);

  const accentRange = seed.accentChromaRange || [0, 0.4];
  const neutralRange = seed.neutralChromaRange || [0.008, 0.035];
  const chroma = seed.chroma != null ? seed.chroma : seed.accentChroma;
  const accentChroma = clamp(chroma, accentRange[0], accentRange[1]);
  const neutralChroma =
    seed.neutralChroma != null
      ? clamp(seed.neutralChroma, neutralRange[0], neutralRange[1])
      : clamp(accentChroma * 0.14, neutralRange[0], neutralRange[1]);

  const harmonyHues = generateHarmonies(baseHue, seed.harmony, seed.spread);
  const accentHue = normaliseHue(harmonyHues.length ? harmonyHues[0] : baseHue);

  if (seed.pastel === true) {
    const secondaryHue = normaliseHue(harmonyHues.length > 1 ? harmonyHues[1] : baseHue);
    const gamutC = (l, h, ratio, cap) => {
      const lim = maxSrgbChroma(l, h);
      return clamp(Math.min(lim * ratio, cap), 0, 0.4);
    };
    const tone = seed.pastelTone === 'dark' || mode === 'dark' ? 'dark' : 'light';
    const boost = pastelHueLightnessBoost(accentHue);
    const accentRatio = clamp(
      seed.pastelAccentRatio != null ? seed.pastelAccentRatio : tone === 'dark' ? 0.72 : 0.78,
      0.5,
      0.92,
    );
    const tintBase = clamp(seed.pastelTint != null ? seed.pastelTint : tone === 'dark' ? 0.024 : 0.026, 0.012, 0.042);
    const textStyle = seed.pastelTextStyle || 'accent';
    const textHue =
      textStyle === 'contrast'
        ? normaliseHue(baseHue + (seed.pastelTextShift != null ? seed.pastelTextShift : 155))
        : textStyle === 'same'
          ? baseHue
          : accentHue;
    const textRatio = clamp(seed.pastelTextRatio != null ? seed.pastelTextRatio : 0.8, 0.52, 0.94);

    if (tone === 'light') {
      const appL = clamp(0.942 + (seed.lightnessShift || 0), 0.915, 0.96);
      const s1L = clamp(appL + 0.036, 0.965, 0.986);
      const s2L = clamp(appL - 0.032, 0.885, 0.93);
      const s3L = clamp(s1L + 0.014, 0.98, 0.995);
      const fillL = clamp(0.8 + boost + (seed.lightnessShift || 0) * 0.5, 0.76, 0.875);
      const fillC = clamp(gamutC(fillL, accentHue, accentRatio, 0.132), 0.062, 0.132);
      const primaryFill = gamutSafeCss(fillL, fillC, accentHue);

      const secL = clamp(appL - 0.052, 0.865, 0.915);
      const secC = clamp(gamutC(secL, secondaryHue, 0.46, 0.058), 0.022, 0.058);

      const STATUS_HUES = [148, 72, 22];
      const STATUS_L = [0.65, 0.72, 0.63];
      let statusC = 0.125;
      while (
        statusC > 0 &&
        STATUS_HUES.some((h, i) => {
          const q = roundedOklch(STATUS_L[i], statusC, h);
          return isGamutClipped(q.l, q.c, q.h);
        })
      ) {
        statusC = Math.max(0, Math.round((statusC - 0.001) * 1000) / 1000);
      }

      const tpL = clamp(seed.pastelTextL != null ? seed.pastelTextL : 0.295, 0.245, 0.345);
      const tsL = clamp(tpL + 0.145, 0.4, 0.475);
      const ttL = clamp(tpL + 0.255, 0.52, 0.6);
      const onPrimL = clamp(tpL - 0.03, 0.22, 0.295);
      const onSecL = clamp(tpL - 0.01, 0.24, 0.315);

      return {
        '--app-bg': gamutSafeCss(appL, gamutC(appL, baseHue, 0.82, tintBase), baseHue),
        '--surface-1': gamutSafeCss(s1L, gamutC(s1L, baseHue, 0.7, tintBase * 0.42), baseHue),
        '--surface-2': gamutSafeCss(s2L, gamutC(s2L, baseHue, 0.84, tintBase * 1.18), baseHue),
        '--surface-3': gamutSafeCss(s3L, gamutC(s3L, baseHue, 0.65, tintBase * 0.28), baseHue),
        '--text-primary': gamutSafeCss(tpL, gamutC(tpL, textHue, textRatio, 0.105), textHue),
        '--text-secondary': gamutSafeCss(tsL, gamutC(tsL, textHue, textRatio * 0.92, 0.095), textHue),
        '--text-tertiary': gamutSafeCss(ttL, gamutC(ttL, textHue, textRatio * 0.82, 0.082), textHue),
        '--primary-fill': primaryFill,
        '--primary-content': gamutSafeCss(onPrimL, gamutC(onPrimL, accentHue, 0.82, 0.095), accentHue),
        '--secondary-fill': gamutSafeCss(secL, secC, secondaryHue),
        '--secondary-content': gamutSafeCss(onSecL, gamutC(onSecL, secondaryHue, 0.8, 0.09), secondaryHue),
        '--border-dim': gamutSafeCss(0.855, gamutC(0.855, baseHue, 0.72, tintBase * 1.15), baseHue),
        '--border-strong': gamutSafeCss(0.755, gamutC(0.755, baseHue, 0.75, tintBase * 1.45), baseHue),
        '--accent-marker': primaryFill,
        '--status-success': gamutSafeCss(STATUS_L[0], statusC, STATUS_HUES[0]),
        '--status-warning': gamutSafeCss(STATUS_L[1], statusC, STATUS_HUES[1]),
        '--status-danger': gamutSafeCss(STATUS_L[2], statusC, STATUS_HUES[2]),
      };
    }

    // Dark pastel
    const appL = clamp(0.175 + (seed.lightnessShift || 0), 0.15, 0.205);
    const s1L = clamp(appL + 0.048, 0.2, 0.26);
    const s2L = clamp(s1L + 0.044, 0.245, 0.31);
    const s3L = clamp(s2L + 0.044, 0.29, 0.355);
    const fillL = clamp(0.8 + boost * 0.5, 0.77, 0.855);
    const fillC = clamp(gamutC(fillL, accentHue, accentRatio, 0.118), 0.062, 0.118);
    const primaryFill = gamutSafeCss(fillL, fillC, accentHue);

    const secL = clamp(s2L + 0.035, 0.285, 0.345);
    const secC = clamp(gamutC(secL, secondaryHue, 0.5, 0.044), 0.018, 0.044);

    const STATUS_HUES = [148, 78, 22];
    const STATUS_L = [0.78, 0.82, 0.75];
    let statusC = 0.115;
    while (
      statusC > 0 &&
      STATUS_HUES.some((h, i) => {
        const q = roundedOklch(STATUS_L[i], statusC, h);
        return isGamutClipped(q.l, q.c, q.h);
      })
    ) {
      statusC = Math.max(0, Math.round((statusC - 0.001) * 1000) / 1000);
    }

    const tpL = clamp(seed.pastelTextL != null ? seed.pastelTextL : 0.915, 0.885, 0.945);
    const tsL = clamp(tpL - 0.145, 0.74, 0.805);
    const ttL = clamp(tpL - 0.305, 0.58, 0.645);

    return {
      '--app-bg': gamutSafeCss(appL, gamutC(appL, baseHue, 0.45, tintBase), baseHue),
      '--surface-1': gamutSafeCss(s1L, gamutC(s1L, baseHue, 0.46, tintBase * 1.15), baseHue),
      '--surface-2': gamutSafeCss(s2L, gamutC(s2L, baseHue, 0.48, tintBase * 1.3), baseHue),
      '--surface-3': gamutSafeCss(s3L, gamutC(s3L, baseHue, 0.48, tintBase * 1.4), baseHue),
      '--text-primary': gamutSafeCss(tpL, gamutC(tpL, textHue, textRatio, 0.072), textHue),
      '--text-secondary': gamutSafeCss(tsL, gamutC(tsL, textHue, textRatio * 0.92, 0.085), textHue),
      '--text-tertiary': gamutSafeCss(ttL, gamutC(ttL, textHue, textRatio * 0.82, 0.075), textHue),
      '--primary-fill': primaryFill,
      '--primary-content': gamutSafeCss(0.245, gamutC(0.245, accentHue, 0.8, 0.088), accentHue),
      '--secondary-fill': gamutSafeCss(secL, secC, secondaryHue),
      '--secondary-content': gamutSafeCss(0.895, gamutC(0.895, secondaryHue, 0.78, 0.068), secondaryHue),
      '--border-dim': gamutSafeCss(0.335, gamutC(0.335, baseHue, 0.48, 0.028), baseHue),
      '--border-strong': gamutSafeCss(0.465, gamutC(0.465, baseHue, 0.48, 0.036), baseHue),
      '--accent-marker': primaryFill,
      '--status-success': gamutSafeCss(STATUS_L[0], statusC, STATUS_HUES[0]),
      '--status-warning': gamutSafeCss(STATUS_L[1], statusC, STATUS_HUES[1]),
      '--status-danger': gamutSafeCss(STATUS_L[2], statusC, STATUS_HUES[2]),
    };
  }

  const L =
    mode === 'dark'
      ? { app: 0.14, s1: 0.19, s2: 0.24, s3: 0.29, tp: 0.94, ts: 0.72, tt: 0.52, fill: 0.62, secFill: 0.26, secText: 0.86, onAccent: 0.99, success: 0.68, warning: 0.74, danger: 0.6 }
      : { app: 0.86, s1: 0.81, s2: 0.76, s3: 0.71, tp: 0.06, ts: 0.28, tt: 0.48, fill: 0.38, secFill: 0.74, secText: 0.14, onAccent: 0.01, success: 0.32, warning: 0.26, danger: 0.4 };

  if (seed.lightnessShift) {
    Object.keys(L).forEach((k) => {
      L[k] = clamp(L[k] + seed.lightnessShift, 0, 1);
    });
  }
  if (seed.surfaceLightnessSpread && seed.surfaceLightnessSpread !== 1) {
    const k = clamp(seed.surfaceLightnessSpread, 0.4, 1.6);
    const dir = mode === 'light' ? -1 : 1;
    L.s1 = clamp(L.app + dir * 0.05 * k, 0, 1);
    L.s2 = clamp(L.app + dir * 0.1 * k, 0, 1);
    L.s3 = clamp(L.app + dir * 0.15 * k, 0, 1);
  }

  let statusChroma = clamp(accentChroma * 0.8, 0, 0.4);
  const STATUS_HUES = [145, 85, 25];
  const STATUS_L = [L.success, L.warning, L.danger];
  while (
    statusChroma > 0 &&
    STATUS_HUES.some((h, i) => {
      const q = roundedOklch(remap(STATUS_L[i]), statusChroma, h);
      return isGamutClipped(q.l, q.c, q.h);
    })
  ) {
    statusChroma = Math.max(0, Math.round((statusChroma - 0.001) * 1000) / 1000);
  }

  const primaryFill = gamutSafeCss(remap(L.fill), accentChroma, accentHue);
  return {
    '--app-bg': gamutSafeCss(remap(L.app), neutralChroma, baseHue),
    '--surface-1': gamutSafeCss(remap(L.s1), neutralChroma, baseHue),
    '--surface-2': gamutSafeCss(remap(L.s2), neutralChroma, baseHue),
    '--surface-3': gamutSafeCss(remap(L.s3), neutralChroma, baseHue),
    '--text-primary': gamutSafeCss(remap(L.tp), neutralChroma, baseHue),
    '--text-secondary': gamutSafeCss(remap(L.ts), neutralChroma, baseHue),
    '--text-tertiary': gamutSafeCss(remap(L.tt), neutralChroma, baseHue),
    '--primary-fill': primaryFill,
    '--primary-content': gamutSafeCss(remap(L.onAccent), neutralChroma * 0.5, accentHue),
    '--secondary-fill': gamutSafeCss(remap(L.secFill), neutralChroma * 1.5, baseHue),
    '--secondary-content': gamutSafeCss(remap(L.secText), neutralChroma, baseHue),
    ...borderTokensFromBase(baseHue, neutralChroma, mode, remap, null),
    '--accent-marker': primaryFill,
    '--status-success': gamutSafeCss(remap(L.success), statusChroma, 145),
    '--status-warning': gamutSafeCss(remap(L.warning), statusChroma, 85),
    '--status-danger': gamutSafeCss(remap(L.danger), statusChroma, 25),
  };
}

export function generateCreativeTheme(seed = {}) {
  const rules = {
    splitHues: true,
    vividSurfaces: true,
    splitPolarity: false,
    wildStatus: false,
    ...(seed.creativeRules || {}),
  };
  const baseHue = normaliseHue(seed.hue != null ? seed.hue : Math.random() * 360);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const rot = (h, deg) => normaliseHue(h + deg);
  const sign = () => (Math.random() < 0.5 ? -1 : 1);
  const relC = (l, h, frac, cap = 0.36) => {
    const lim = maxSrgbChroma(l, h);
    return clamp(Math.min(lim * frac, cap), 0, 0.4);
  };
  const heavyTail = (lo, hi) => {
    const u = Math.random();
    const s = u < 0.5 ? Math.pow(u * 2, 1.7) * 0.5 : 1 - Math.pow((1 - u) * 2, 1.7) * 0.5;
    return lo + s * (hi - lo);
  };

  // Respect explicit mode lock when supplied (strict Light/Dark separation), else random
  const baseLight = seed.mode ? seed.mode === 'light' : Math.random() < 0.48;
  const pickHue = (fallback, minJump = 35, maxJump = 180) =>
    rules.splitHues ? rot(baseHue, sign() * randomInRange(minJump, maxJump)) : fallback;

  const bgHue = baseHue;
  const s1Hue = rules.splitHues ? rot(bgHue, sign() * randomInRange(35, 175)) : bgHue;
  const s2Hue = rules.splitHues ? rot(s1Hue, sign() * randomInRange(35, 165)) : bgHue;
  const s3Hue = rules.splitHues ? rot(bgHue, sign() * randomInRange(45, 180)) : bgHue;
  const accentHue = rot(bgHue, pick([95, 130, 165, 180, 215, 250, 290]));
  const secHue = pickHue(rot(accentHue, 40), 50, 170);
  const markerHue = rules.splitHues ? rot(accentHue, sign() * randomInRange(45, 175)) : accentHue;
  const borderHue = rules.splitHues ? pick([accentHue, markerHue, s2Hue, Math.random() * 360]) : bgHue;
  const textHue = rules.splitHues ? rot(s1Hue, sign() * randomInRange(0, 170)) : bgHue;

  let appL;
  let s1L;
  let s2L;
  let s3L;
  if (rules.splitPolarity) {
    const appIsLight = baseLight;
    const cardIsLight = Math.random() < 0.72 ? !appIsLight : appIsLight;
    const wellIsLight = Math.random() < 0.5 ? cardIsLight : !cardIsLight;
    const modalIsLight = Math.random() < 0.5 ? cardIsLight : !cardIsLight;
    appL = appIsLight ? heavyTail(0.62, 0.86) : heavyTail(0.11, 0.38);
    s1L = cardIsLight ? heavyTail(0.72, 0.96) : heavyTail(0.13, 0.36);
    s2L = wellIsLight ? heavyTail(0.66, 0.92) : heavyTail(0.14, 0.4);
    s3L = modalIsLight ? heavyTail(0.76, 0.97) : heavyTail(0.16, 0.42);
  } else if (baseLight) {
    appL = heavyTail(0.64, 0.87);
    s1L = clamp(appL + pick([-0.08, 0.07]), 0.66, 0.97);
    s2L = clamp(s1L + (s1L > appL ? -0.09 : 0.08), 0.64, 0.95);
    s3L = clamp(s1L + (s1L > appL ? 0.04 : -0.05), 0.66, 0.98);
  } else {
    appL = heavyTail(0.12, 0.36);
    s1L = clamp(appL + randomInRange(0.05, 0.11), 0.18, 0.44);
    s2L = clamp(s1L + pick([-0.06, 0.06]), 0.14, 0.42);
    s3L = clamp(s1L + randomInRange(0.05, 0.09), 0.24, 0.48);
  }

  const surfC = (l, h, lo, hi, cap) =>
    rules.vividSurfaces ? relC(l, h, heavyTail(lo, hi), cap) : relC(l, h, randomInRange(0.1, 0.28), 0.032);

  const cardLight = s1L >= 0.5;
  const tpL = cardLight ? randomInRange(0.13, 0.24) : randomInRange(0.9, 0.97);
  const tsL = cardLight ? randomInRange(0.28, 0.41) : randomInRange(0.72, 0.84);
  const ttL = cardLight ? randomInRange(0.43, 0.54) : randomInRange(0.56, 0.68);
  const textCap = rules.vividSurfaces ? 0.16 : 0.045;
  const textFrac = rules.vividSurfaces ? randomInRange(0.4, 0.92) : randomInRange(0.15, 0.4);

  const fillL = heavyTail(0.3, 0.88);
  const secL = heavyTail(0.2, 0.88);
  const onPrimL = fillL >= 0.6 ? randomInRange(0.13, 0.22) : randomInRange(0.92, 0.98);
  const onSecL = secL >= 0.58 ? randomInRange(0.13, 0.24) : randomInRange(0.9, 0.97);

  const bdL = cardLight ? clamp(s1L - 0.15, 0.42, 0.84) : clamp(s1L + 0.17, 0.34, 0.66);
  const bsL = cardLight ? clamp(s1L - 0.3, 0.28, 0.72) : clamp(s1L + 0.32, 0.5, 0.84);
  const bDimC =
    rules.vividSurfaces || rules.splitHues
      ? relC(bdL, borderHue, randomInRange(0.45, 0.88), 0.24)
      : relC(bdL, borderHue, 0.25, 0.035);
  const bStrongC =
    rules.vividSurfaces || rules.splitHues
      ? relC(bsL, borderHue, randomInRange(0.72, 0.98), 0.32)
      : relC(bsL, borderHue, 0.35, 0.05);

  const stBase = Math.random() * 360;
  const stHues = rules.wildStatus
    ? [rot(stBase, 0), rot(stBase, randomInRange(90, 145)), rot(stBase, randomInRange(215, 275))]
    : [rot(145, randomInRange(-18, 18)), rot(85, randomInRange(-14, 14)), rot(25, randomInRange(-18, 18))];
  const stL = cardLight ? [0.55, 0.64, 0.53] : [0.76, 0.83, 0.72];

  const primaryFill = gamutSafeCss(fillL, relC(fillL, accentHue, heavyTail(0.68, 0.98), 0.34), accentHue);
  const markerL = rules.splitHues ? heavyTail(0.48, 0.86) : fillL;
  const accentMarker = rules.splitHues
    ? gamutSafeCss(markerL, relC(markerL, markerHue, heavyTail(0.75, 0.98), 0.34), markerHue)
    : primaryFill;

  return {
    '--app-bg': gamutSafeCss(appL, surfC(appL, bgHue, 0.7, 1.0, 0.28), bgHue),
    '--surface-1': gamutSafeCss(s1L, surfC(s1L, s1Hue, 0.35, 0.94, 0.22), s1Hue),
    '--surface-2': gamutSafeCss(s2L, surfC(s2L, s2Hue, 0.4, 0.96, 0.24), s2Hue),
    '--surface-3': gamutSafeCss(s3L, surfC(s3L, s3Hue, 0.35, 0.92, 0.22), s3Hue),
    '--text-primary': gamutSafeCss(tpL, relC(tpL, textHue, textFrac, textCap), textHue),
    '--text-secondary': gamutSafeCss(tsL, relC(tsL, textHue, textFrac * 0.92, textCap), textHue),
    '--text-tertiary': gamutSafeCss(ttL, relC(ttL, textHue, textFrac * 0.82, textCap * 0.9), textHue),
    '--primary-fill': primaryFill,
    '--primary-content': gamutSafeCss(onPrimL, relC(onPrimL, accentHue, 0.5, 0.09), accentHue),
    '--secondary-fill': gamutSafeCss(secL, relC(secL, secHue, heavyTail(0.45, 0.96), 0.28), secHue),
    '--secondary-content': gamutSafeCss(onSecL, relC(onSecL, secHue, 0.5, 0.09), secHue),
    '--border-dim': gamutSafeCss(bdL, bDimC, borderHue),
    '--border-strong': gamutSafeCss(bsL, bStrongC, borderHue),
    '--accent-marker': accentMarker,
    '--status-success': gamutSafeCss(stL[0], relC(stL[0], stHues[0], 0.9, 0.28), stHues[0]),
    '--status-warning': gamutSafeCss(stL[1], relC(stL[1], stHues[1], 0.9, 0.28), stHues[1]),
    '--status-danger': gamutSafeCss(stL[2], relC(stL[2], stHues[2], 0.9, 0.28), stHues[2]),
  };
}

export function buildMutatedCreativeTheme(currentTheme, lockedSet, creativeRules = {}) {
  const rules = creativeRules || {};
  // Callers may hand us a Set, a deserialized `locked` array, or nothing at all.
  const locked = lockedSet instanceof Set ? lockedSet : new Set(Array.isArray(lockedSet) ? lockedSet : []);
  const theme = currentTheme && typeof currentTheme === 'object' ? currentTheme : {};
  const unlocked = TOKENS.filter((t) => !locked.has(t.key));
  if (!unlocked.length) return { next: null, count: 0 };

  const next = { ...theme };
  const count = Math.min(unlocked.length, 2 + Math.floor(Math.random() * 4));
  const pool = [...unlocked];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const chosen = pool.slice(0, count);
  const globalHueNudge = (Math.random() < 0.5 ? -1 : 1) * randomInRange(18, 55);

  chosen.forEach((t) => {
    const ok = parseOklch(theme[t.key]) || hexToOklch(theme[t.key]);
    if (!ok) return;
    let l = ok.l;
    let c = ok.c;
    let h = ok.h;
    const isSurface = t.type === 'surface';
    const isStatus = t.type === 'status';

    if (rules.splitHues || !isSurface) {
      if (!isStatus || rules.wildStatus) {
        h = normaliseHue(h + (Math.random() < 0.5 ? -1 : 1) * randomInRange(35, 165));
      } else {
        h = normaliseHue(h + randomInRange(-12, 12));
      }
    } else {
      h = normaliseHue(h + globalHueNudge);
    }

    if (rules.splitPolarity && isSurface && Math.random() < 0.55) {
      l = clamp(1 - l + randomInRange(-0.08, 0.08), 0.12, 0.96);
    } else {
      l = clamp(l + randomInRange(-0.14, 0.14), 0.1, 0.96);
    }

    const lim = maxSrgbChroma(l, h);
    if (isSurface && !rules.vividSurfaces) {
      c = clamp(Math.min(lim * randomInRange(0.12, 0.3), 0.032), 0, 0.4);
    } else {
      c = clamp(Math.min(lim * randomInRange(0.35, 0.96), 0.34), 0.02, 0.4);
    }

    const css = gamutSafeCss(l, c, h);
    next[t.key] = css;
    if (!rules.splitHues && COUPLED_TOKENS[t.key] && !locked.has(COUPLED_TOKENS[t.key])) {
      next[COUPLED_TOKENS[t.key]] = css;
    }
  });

  return { next, count: chosen.length };
}

export function buildCreativeAnyColorAnywhere(currentTheme, lockedSet, creativeRules = {}) {
  const rules = creativeRules || {};
  const locked = lockedSet instanceof Set ? lockedSet : new Set(Array.isArray(lockedSet) ? lockedSet : []);
  const theme = currentTheme && typeof currentTheme === 'object' ? currentTheme : {};
  const unlocked = TOKENS.filter((t) => !locked.has(t.key));
  if (!unlocked.length) return null;

  const values = unlocked.map((t) => theme[t.key]);
  const injectCount = Math.min(values.length, rules.vividSurfaces ? 3 : 2);
  for (let i = 0; i < injectCount; i++) {
    const h = Math.random() * 360;
    const l = randomInRange(0.14, 0.94);
    const lim = maxSrgbChroma(l, h);
    const c = clamp(Math.min(lim * randomInRange(0.45, 0.98), 0.34), 0.03, 0.4);
    values[Math.floor(Math.random() * values.length)] = gamutSafeCss(l, c, h);
  }
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  const next = { ...theme };
  unlocked.forEach((t, i) => {
    next[t.key] = values[i];
  });
  return next;
}

export const SHUFFLE_BANDS = [
  ['--app-bg', '--surface-1', '--surface-2', '--surface-3'],
  ['--text-primary', '--text-secondary', '--text-tertiary'],
  ['--secondary-fill', '--secondary-content'],
  ['--border-dim', '--border-strong'],
  [['--primary-fill', '--accent-marker'], '--primary-content'],
  ['--status-success', '--status-warning', '--status-danger'],
];

export const PASTEL_RECIPES = [
  { harmonies: ['analogous', 'split-complementary'], spread: [22, 42], tint: [0.022, 0.032], accentRatio: [0.76, 0.88], shift: [-0.008, 0.008] },
  { harmonies: ['monochromatic', 'analogous'], spread: [16, 28], tint: [0.018, 0.026], accentRatio: [0.68, 0.8], shift: [0.0, 0.01] },
  { harmonies: ['complementary', 'triadic'], spread: [24, 38], tint: [0.024, 0.036], accentRatio: [0.8, 0.9], shift: [-0.012, 0.004] },
];

export function pickFreshPastelHue(lastPastelHue) {
  let h = Math.floor(Math.random() * 360);
  if (lastPastelHue != null) {
    for (let tries = 0; tries < 12; tries++) {
      const dist = Math.abs((((h - lastPastelHue) + 540) % 360) - 180);
      if (dist >= 48) break;
      h = Math.floor(Math.random() * 360);
    }
  }
  return h;
}

export function buildModeSeed(shuffleMode, baseParams, options = {}) {
  const { pastelTone = 'light', lastPastelHue = null, creativeRules = {}, siteMode = null } = options;
  const effectiveSiteMode = siteMode === 'light' || siteMode === 'dark' ? siteMode : null;

  if (shuffleMode === 'pastel') {
    const recipe = PASTEL_RECIPES[Math.floor(Math.random() * PASTEL_RECIPES.length)];
    // Enforce strict Light/Dark separation when attached to a live website,
    // otherwise respect pastelTone (light | dark | mix)
    const tone = effectiveSiteMode
      ? effectiveSiteMode
      : pastelTone === 'mix'
        ? Math.random() < 0.65
          ? 'light'
          : 'dark'
        : pastelTone === 'dark'
          ? 'dark'
          : 'light';
    const hue = pickFreshPastelHue(lastPastelHue);
    const harmony = recipe.harmonies[Math.floor(Math.random() * recipe.harmonies.length)];
    const spread = Math.round(randomInRange(recipe.spread[0], recipe.spread[1]));
    const pastelTint = randomInRange(recipe.tint[0], recipe.tint[1]);
    const pastelAccentRatio = randomInRange(recipe.accentRatio[0], recipe.accentRatio[1]);
    const chroma = Math.round(randomInRange(0.075, 0.125) * 1000) / 1000;
    return {
      ...baseParams,
      pastel: true,
      pastelTone: tone,
      mode: tone,
      hue,
      chroma,
      pastelTint,
      pastelAccentRatio,
      pastelTextStyle: ['same', 'accent', 'accent', 'contrast'][Math.floor(Math.random() * 4)],
      pastelTextShift: (Math.random() < 0.5 ? 1 : -1) * Math.round(randomInRange(115, 185)),
      pastelTextRatio: randomInRange(0.66, 0.92),
      pastelTextL: tone === 'light' ? randomInRange(0.255, 0.335) : randomInRange(0.89, 0.94),
      lightnessShift: randomInRange(recipe.shift[0], recipe.shift[1]),
      harmony,
      spread,
      lift: 0.02,
      gain: 0.99,
      gamma: 1,
      temperature: Math.round(randomInRange(-12, 12)),
    };
  }

  if (shuffleMode === 'rich') {
    return {
      ...baseParams,
      hue: Math.floor(Math.random() * 360),
      chroma: randomInRange(0.15, 0.22),
      accentChromaRange: [0.15, 0.22],
      mode: effectiveSiteMode || (Math.random() < 0.7 ? 'dark' : 'light'),
    };
  }

  if (shuffleMode === 'creative') {
    return {
      ...baseParams,
      creative: true,
      creativeRules: { ...creativeRules },
      hue: Math.floor(Math.random() * 360),
      chroma: Math.round(randomInRange(0.16, 0.32) * 1000) / 1000,
      ...(effectiveSiteMode ? { mode: effectiveSiteMode } : {}),
    };
  }

  return null;
}

export const SHUFFLE_BOUND_SPEC = {
  minHue: { lo: 0, hi: 360 },
  maxHue: { lo: 0, hi: 360 },
  minChroma: { lo: 0, hi: 0.4 },
  maxChroma: { lo: 0, hi: 0.4 },
  minLight: { lo: 0, hi: 1 },
  maxLight: { lo: 0, hi: 1 },
};

export function sanitizeShuffleBounds(raw) {
  const fallback = { minHue: 0, maxHue: 360, minChroma: 0, maxChroma: 0.3, minLight: 0.05, maxLight: 0.98 };
  const out = {};
  Object.entries(SHUFFLE_BOUND_SPEC).forEach(([key, spec]) => {
    const v = Number(raw && raw[key]);
    out[key] = Number.isFinite(v) ? clamp(v, spec.lo, spec.hi) : fallback[key];
  });
  [
    ['minHue', 'maxHue'],
    ['minChroma', 'maxChroma'],
    ['minLight', 'maxLight'],
  ].forEach(([lo, hi]) => {
    if (out[lo] > out[hi]) {
      const t = out[lo];
      out[lo] = out[hi];
      out[hi] = t;
    }
  });
  return out;
}

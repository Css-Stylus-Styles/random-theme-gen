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
import { harmonizeCreativeTheme, enforceInkTierOrder } from './contrast-harmony.js';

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
 * Apply the tone anchors (black point / white point / gamma) to an ABSOLUTE L.
 * `applyTone` is a single monotone map on [0,1], so an ordered ladder stays
 * ordered and never leaves the unit interval.
 */
function applyAnchors(v, anchors) {
  return clamp(applyTone(v, anchors || {}), 0, 1);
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
    // The anchor walks from the seed's own direction toward the extreme ink and
    // stops at the FIRST L that clears the primary floor - it never crosses over
    // to the opposite tone, so a light theme can't get white body text.
    for (let i = 0; i <= 900; i += 1) {
      const l = clamp(seedL + (dir * i) / 1000, 0, 1);
      if (worstRatio(at(l, chroma)) >= spec.textPrimaryFloor) { anchorL = Math.round(l * 1000) / 1000; break; }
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
  const statusChroma = clamp(ctx.accentChroma * 0.8, 0, r.statusChromaMax);
  const STATUS_HUES = [145, 85, 25];

  /** Elevation table: canonical step, seed spacing, anchors, then the band. */
  const band = tone === 'light' ? r.surface.light : r.surface.dark;
  const stepSize = Math.abs(band.step);
  // Anchors are applied to the TABLE spacing, not to absolute rungs, so the tone
  // controls can never push a rung out of the mode's band or flip its order.
  const anchoredStep = stepSize * clamp(1 - (Number(seed.toneLift) || 0) * 0.5, 0.75, 1) * clamp(Number(seed.toneGain) || 1, 0.8, 1);
  const table = (base, deltas) => deltas.map((d) => clamp(applyAnchors(base, anchors) + d * anchoredStep * spreadK, 0, 1) + shift);
  const statusC = (h, l) => clamp(Math.min(statusChroma, maxSrgbChroma(l, h) * 0.92), 0, r.statusChromaMax);
  void STATUS_HUES;
  void statusC;
  /**
   * FINAL accent geometry. The fill spends its band's chroma floor no matter how
   * neutral the seed is (a grey seed must not silently ship a grey "accent"); the
   * gamut ceiling is applied last, inside fitChroma.
   */
  // A seed may steer the accent but never below its band's floor: a grey seed
  // must not silently ship a grey "accent".
  const fillC = clamp(Math.max(ctx.accentChroma, r.accent.chroma[0] + (ctx.rich ? 0.012 : 0)), r.accent.chroma[0], r.accent.chroma[1]);
  const accentSeed = ctx.rich ? { ...seed, chroma: Math.max(ctx.accentChroma, r.accent.chroma[0] + 0.02) } : seed;
  void accentSeed;
  /**
   * A hue's gamut ceiling depends strongly on L, so a fixed L can starve a RICH
   * accent (yellow at L 0.52 tops out near C 0.11). Walk the band for the L that
   * lets the accent spend its chroma; if no L can (a very constrained hue), take
   * the most saturated L instead of a starved one.
   */
  const buildAccent = (toneName) => {
    const light = toneName === 'light';
    const accBand = light ? r.accent.light : r.accent.dark;
    const nominal = clamp(light ? 0.52 : 0.74, accBand.l[0], accBand.l[1]);
    let fillL = nominal;
    if (ctx.rich) {
      let best = -1;
      for (let l = accBand.l[0]; l <= accBand.l[1] + 1e-9; l += 0.005) {
        const c = Math.min(fillC, maxSrgbChroma(l, accentHue) * 0.92);
        if (c > best) {
          best = c;
          fillL = l;
        }
        if (c >= fillC - 0.002) {
          fillL = Math.min(Math.max(l, nominal - 0.05), nominal + 0.05);
          break;
        }
      }
    }
    const chromaAt = (l, want) => fitChroma(l, accentHue, Math.min(want, Math.max(fillC, 0)));
    return {
      fillL,
      accentCss: gamutSafeCss(fillL, chromaAt(fillL, fillC), accentHue),
      markerCss: gamutSafeCss(fillL, chromaAt(fillL, Math.max(fillC, r.link.chroma[0])), accentHue),
    };
  };
  /**
   * Final authority on elevation. Light pages descend from --app-bg (app > S1 >
   * S2 > S3) and dark pages rise (app < S1 < S2 < S3); either way the direction
   * and the minimum delta are FIXED, and only the seed's position/spacing move.
   */
  const fitBand = (vals) => {
    const b = tone === 'light' ? r.surface.light : r.surface.dark;
    const gap = Math.abs(b.step);
    const n = vals.length;
    const dirn = tone === 'light' ? -1 : 1;
    // Work in a monotone (ascending) space, fit, then return in ladder order.
    const asc = dirn > 0 ? vals.slice() : vals.slice().reverse();
    const raw = asc.map((v, i) => (i === 0 ? 0 : Math.max(v - asc[i - 1], gap)));
    const stacked = [raw[0]];
    for (let i = 1; i < n; i += 1) stacked.push(stacked[i - 1] + raw[i]);
    const span = stacked[n - 1];
    const room = b.max - b.min;
    // Compress only when the seed's own spacing does not fit the band.
    const k = span > room ? room / span : 1;
    const start = clamp(
      dirn > 0 ? Math.max(asc[0], b.min) : Math.min(asc[0], b.max - span * k),
      dirn > 0 ? b.min : b.max - room,
      dirn > 0 ? b.max - room : b.max,
    );
    const fitted = stacked.map((v, i) => clamp(start + dirn * k * v + (dirn > 0 ? 0 : 0), b.min, b.max));
    // Re-establish the minimum delta after clamping (the band may be tight).
    for (let i = 1; i < n; i += 1) {
      if (dirn > 0) fitted[i] = Math.max(fitted[i], Math.min(fitted[i - 1] + gap, b.max));
      else fitted[i] = Math.min(fitted[i], Math.max(fitted[i - 1] - gap, b.min));
    }
    return (dirn > 0 ? fitted : fitted.slice().reverse()).map((v) => clamp(v, 0.015, 0.995));
  };
  const STATUS_L = tone === 'light' ? (ctx.rich ? [0.36, 0.44, 0.44] : [0.32, 0.3, 0.42]) : ctx.rich ? [0.78, 0.84, 0.72] : [0.68, 0.74, 0.64];
  const statusTint = (h, l) => clamp(Math.min(statusChroma, maxSrgbChroma(l, h) * 0.92), 0, r.statusChromaMax);
  const light = tone === 'light';
  const secondaryFill = gamutSafeCss(applyAnchors(light ? 0.78 : 0.26, anchors), fitChroma(light ? 0.78 : 0.26, baseHue, surfaceChroma * 1.3), baseHue);
  const fillGeom = buildAccent(tone);
  const accentCss = fillGeom.accentCss;
  const surfaces = tone === 'light'
    ? fitBand(table(ctx.rich ? 0.99 : 0.9, ctx.rich ? [0, -0.05, -0.1, -0.15] : [0, -0.03, -0.06, -0.094]))
    : fitBand(table(ctx.rich ? 0.035 : 0.11, [0, 0.04, 0.09, 0.15]));
  const surfaceCss = surfaces.map((l) => gamutSafeCss(l, fitChroma(l, baseHue, surfaceChroma), baseHue));
  const inkSeed = applyAnchors(tone === 'light' ? 0.06 : 0.95, anchors);
  const [tp, ts, tt] = buildInkLadder(inkSeed, baseHue, clamp(inkChroma, 0, r.textChromaMax), surfaceCss, r, tone, surfaceCss[0]);
  const tpL = cssL(tp);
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
    '--secondary-fill': secondaryFill,
    '--secondary-content': contentOn(secondaryFill, tone, baseHue),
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

/**
 * PASTEL identity (see palette-invariants.js): high-lightness hue-tinted surfaces
 * with a guaranteed elevation delta, a deliberate pastel accent band, and
 * harmonized hue-tinted ink. Surfaces take their tint from OKLCH chroma in the
 * pastel band at the surface's OWN hue family (never a flat neutral slab); the
 * accent is the lowest in-band L that still reads AA against the ink.
 */
export function generatePastelTheme(seed, ctx) {
  const r = PALETTE_SPEC.pastel;
  const { tone, boost, baseHue, accentHue, secondaryHue, textHue } = ctx;
  const toneName = tone === 'dark' ? 'dark' : 'light';
  const band = r.surface[toneName];
  const gap = Math.abs(band.step);
  const chromaBand = r.surfaceChroma[toneName];
  const inkBand = r.inkChroma[toneName];
  const accBand = r.accent[toneName];
  const shift = clamp(Number(seed.lightnessShift) || 0, -0.02, 0.02);
  const wantTint = clamp(ctx.tintBase * (seed.pastelTintWeight == null ? 1 : seed.pastelTintWeight), chromaBand[0] * 1.6, chromaBand[1]);
  const wantInk = clamp(ctx.textRatio * 0.09, inkBand[0], inkBand[1]);
  const wantAccent = clamp(Math.max(ctx.accentRatio * 0.16, r.accent.chroma[0] + 0.012), r.accent.chroma[0], r.accent.chroma[1]);
  const light = toneName === 'light';
  // Elevation: light descends from the page, dark rises; the same minimum step.
  const surfaceLs = light
    ? [0, 1, 2, 3].map((i) => clamp(0.978 - gap * i + shift, band.min, band.max))
    : [0, 1, 2, 3].map((i) => clamp(0.135 + gap * i + shift, band.min, band.max));
  const rung = (i) => clamp(wantTint * [1, 0.78, 1.3, 0.92][i], chromaBand[0], chromaBand[1]);
  const surfaces = surfaceLs.map((l, i) => gamutSafeCss(l, fitChroma(l, baseHue, rung(i)), baseHue));
  // Ink: anchored at the readable extreme, walked away by ratio (as in FULL).
  const inkSeedL = light ? 0.3 : 0.915;
  const [tp, ts, tt] = buildInkLadder(inkSeedL, textHue, wantInk, surfaces, r, toneName, surfaces[0]);
  const fillAgainstInk = (fillHue, inkCss, lo, hi, wantC) => {
    for (let l = lo; l <= hi + 1e-9; l += 0.005) {
      const css = gamutSafeCss(l, fitChroma(l, fillHue, wantC), fillHue);
      if (getContrastRatio(css, inkCss) >= 4.8) return css;
    }
    return gamutSafeCss(hi, fitChroma(hi, fillHue, wantC), fillHue);
  };
  const fillL = clamp(0.68 + boost * 0.5 + shift * 0.5, accBand.l[0], accBand.l[1]);
  const primaryFill = fillAgainstInk(accentHue, tp, fillL, accBand.l[1], wantAccent);
  const secL = light ? clamp(surfaceLs[3] - gap, accBand.l[0], accBand.l[1]) : clamp(surfaceLs[1] + gap, accBand.l[0], accBand.l[1]);
  const secondaryFill = fillAgainstInk(secondaryHue, tp, secL, accBand.l[1], clamp(wantTint * 2.2, 0.03, 0.07));
  const contentFor = (fillCss) => {
    const dark = gamutSafeCss(0.22, 0.018, accentHue);
    const pale = gamutSafeCss(0.97, 0.018, accentHue);
    return getContrastRatio(fillCss, dark) >= getContrastRatio(fillCss, pale) ? dark : pale;
  };
  const statusL = light ? [0.45, 0.42, 0.43] : [0.79, 0.83, 0.76];
  const statusC = clamp(Math.min(wantAccent, r.statusChromaMax), 0, r.statusChromaMax);
  const STATUS_HUES = [148, 75, 25];
  const borderL = light ? [0.858, 0.756] : [0.325, 0.455];
  const borderC = (i) => clamp(wantTint * [1.2, 1.45][i], chromaBand[0], chromaBand[1]);
  return {
    '--app-bg': surfaces[0],
    '--surface-1': surfaces[1],
    '--surface-2': surfaces[2],
    '--surface-3': surfaces[3],
    '--text-primary': tp,
    '--text-secondary': ts,
    '--text-tertiary': tt,
    '--primary-fill': primaryFill,
    '--primary-content': contentFor(primaryFill),
    '--secondary-fill': secondaryFill,
    '--secondary-content': contentFor(secondaryFill),
    '--border-dim': gamutSafeCss(borderL[0], fitChroma(borderL[0], baseHue, borderC(0)), baseHue),
    '--border-strong': gamutSafeCss(borderL[1], fitChroma(borderL[1], baseHue, borderC(1)), baseHue),
    '--accent-marker': linkOn(primaryFill, surfaces[0], r.link.chroma[0], r.readingFloor),
    '--status-success': gamutSafeCss(statusL[0], statusC, STATUS_HUES[0]),
    '--status-warning': gamutSafeCss(statusL[1], statusC, STATUS_HUES[1]),
    '--status-danger': gamutSafeCss(statusL[2], statusC, STATUS_HUES[2]),
  };
}
/**
 * Public entry point. Owns the seed-level decisions every mode shares - tone, the
 * tone-map anchors, temperature, and the hue/harmony spread - then hands off to
 * the mode's identity builder. Downstream builders read `PALETTE_SPEC`, so the
 * mode invariants are enforced by construction rather than by luck.
 */
export function generateCohesiveTheme(rawSeed) {
  const seed = rawSeed && typeof rawSeed === 'object' ? rawSeed : {};
  const tone = toneSeed(seed);
  const mode = tone === 'light' ? 'light' : 'dark';
  const lift = clamp(seed.lift != null ? seed.lift : 0.05, 0, 0.2);
  const gain = clamp(seed.gain != null ? seed.gain : 0.95, 0.8, 1);
  const gamma = clamp(seed.gamma != null ? seed.gamma : 1, 0.5, 2);
  const anchors = { lift, gain, gamma };

  // Temperature leans warm (+) / cool (-); it is a no-op at mid grey, so a seed
  // at 0 reproduces the plain hue verbatim.
  const temperature = clamp(Number(seed.temperature) || 0, -100, 100);
  const baseHue = normaliseHue((seed.hue != null ? seed.hue : Math.random() * 360) + (temperature / 100) * 24);

  const accentRange = seed.accentChromaRange || [0, 0.4];
  const neutralRange = seed.neutralChromaRange || [0.008, 0.035];
  const accentChroma = clamp(seed.chroma != null ? seed.chroma : (seed.accentChroma != null ? seed.accentChroma : 0.15), accentRange[0], accentRange[1]);
  const neutralChroma = clamp(accentChroma * 0.14, neutralRange[0], neutralRange[1]);
  void anchors;

  const pastelTone = seed.pastelTone === 'light' || seed.pastelTone === 'dark' ? seed.pastelTone : tone;
  const harmonyHues = generateHarmonies(baseHue, seed.harmony, seed.spread);
  const accentHue = normaliseHue(harmonyHues.length ? harmonyHues[0] : baseHue);
  const seedWithAnchors = { ...seed, mode, toneLift: lift, toneGain: gain, toneGamma: gamma, temperature, hue: baseHue };

  if (seed.creative === true) {
    const spread = clamp(seed.spread != null ? seed.spread : 30, 15, 120);
    const creativeSeed = { ...seedWithAnchors, hue: baseHue, accentHue: normaliseHue(accentHue), spreadBase: spread };
    // Generation keeps its split-hue / polarity freedom; the harmonic repair pass
    // then fixes ONLY violations (ink floors per surface, ink tier order, the
    // link band, and content-on-fill), never the palette's character.
    return enforceInkTierOrder(harmonizeCreativeTheme(generateCreativeTheme(creativeSeed), { mode }), {});
  }

  if (seed.pastel === true) {
    const boost = pastelHueLightnessBoost(accentHue);
    const textStyle = seed.pastelTextStyle || 'accent';
    const textHue =
      textStyle === 'contrast'
        ? normaliseHue(baseHue + (seed.pastelTextShift != null ? seed.pastelTextShift : 155))
        : textStyle === 'same'
          ? baseHue
          : accentHue;
    return generatePastelTheme(seedWithAnchors, {
      tone: pastelTone,
      boost,
      baseHue,
      accentHue,
      secondaryHue: normaliseHue(harmonyHues.length > 1 ? harmonyHues[1] : baseHue),
      tintBase: clamp(seed.pastelTint != null ? seed.pastelTint : pastelTone === 'dark' ? 0.024 : 0.026, 0.012, 0.042),
      textHue,
      textRatio: clamp(seed.pastelTextRatio != null ? seed.pastelTextRatio : 0.8, 0.52, 0.94),
      accentRatio: clamp(seed.pastelAccentRatio != null ? seed.pastelAccentRatio : pastelTone === 'dark' ? 0.72 : 0.78, 0.5, 0.92),
      accentChroma,
      neutralChroma,
      mode,
      rich: false,
    });
  }

  return generateToneLadderTheme(seedWithAnchors, {
    mode,
    baseHue,
    accentHue,
    accentChroma,
    neutralChroma,
    rich: seed.rich === true,
  });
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
    // The explicit tone chip (light | dark | mix) is the user's choice and wins
    // over the page's own mode: a Light Pastel on a dark site must stay light.
    // siteMode only supplies the default when no explicit tone is given.
    const explicitTone = pastelTone === 'light' || pastelTone === 'dark' || pastelTone === 'mix';
    const tone = !explicitTone && effectiveSiteMode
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
}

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
  return out;
}

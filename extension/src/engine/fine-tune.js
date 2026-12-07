/**
 * @file fine-tune.js
 * Responsibility: Selective-colour "adjustment layer" engine. Applies an ordered
 * stack of non-destructive OKLCH offsets to a *subset* of already-projected site
 * tokens, selects that subset by hue range, neutral lightness band, or picked
 * colour family, and condenses hundreds of painted colours into a small palette
 * of clickable clusters.
 *
 * Public contract:
 * - Exports `FT_OFFSET_DEFAULTS`, `FT_MASK_DEFAULTS`, `FT_HUE_PRESETS`,
 *   `FT_NEUTRAL_PRESETS`, `hueDistance`, `maskFalloff`, `computeMaskWeight`,
 *   `resolveLayerMask`, `resolveLayerOffsets`, `hueArcSpan`, `effectiveHueSpan`,
 *   `defaultFineTuneLayer`, `createLayerFromPickedOklch`, `hueFamilyName`,
 *   `describeFineTuneLayer`, `describeFineTuneOffsets`, `isIdentityLayer`,
 *   `inferFormatKind`, `prepareFineTuneBase`, `createFineTuneBuffer`,
 *   `applyFineTuneLayers`, `previewHueBandCss`, `previewNeutralBandCss`,
 *   `clusterSiteColors`.
 * - Zero DOM, zero `chrome.*`, zero I/O. Every export is a pure function of its
 *   arguments (layer ids are opaque random strings, nothing else is stateful).
 *
 * Invariants:
 * - A layer's mask is always evaluated against the colour *entering* that layer,
 *   never against its own output. Dragging `hueShift` to +120° therefore cannot
 *   drop the tokens it just matched and snap them back (the "drag snap-back" bug).
 * - Stacked layers compound: layer N sees layer N-1's composite, exactly like
 *   stacked Photoshop adjustment layers.
 * - Output keeps the token's original alpha and native serialization
 *   (`oklch` / `rgb-channels` / `hsl-channels`) so Tailwind and Bootstrap pages
 *   whose tokens are raw channel triples stay valid CSS.
 * - Cost is O(tokens x enabled layers) over pre-parsed numbers. `prepareFineTuneBase`
 *   is the only parser and callers cache its result per projected colour map, so a
 *   drag never parses, never re-projects and never touches the DOM.
 *   Measured on a 1.0GHz i5-1035G1, 600 tokens, warmed, buffered frame:
 *   1 layer 0.46ms, 2 layers 1.19ms, 4 layers 1.70ms (unbuffered: 10.6ms, dominated
 *   by the 600-key map copy). Buffers are the reason a drag is affordable at all.
 */

import { clamp, normaliseHue, oklchToCss, oklchToHex } from './color-math.js';
import { parseAnyColor, serializeTokenColor } from '../shared/color-formats.js';
import { ADJUST_DEFAULTS, adjustOklchWithRole, computePaletteStats, safeOklchOutput } from './color-adjust.js';

const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);

/**
 * Identity offsets. Anything equal to these leaves a colour visually untouched.
 * Deliberately the SAME table as whole-theme tuning: a Fine-Tune layer and an
 * "All Colors" pass must never disagree about what "contrast 1.2" means.
 */
export const FT_OFFSET_DEFAULTS = ADJUST_DEFAULTS;

/**
 * Mask geometry defaults. Every layer carries all three sub-masks at once so
 * switching selection mode (`kind`) never loses the other modes' settings.
 */
export const FT_MASK_DEFAULTS = Object.freeze({
  // kind === 'hue' — an explicit circular arc, Photoshop-style. `hueStart` and
  // `hueEnd` are the CORE edges; `featherLeft`/`featherRight` are independent
  // soft wings that extend OUTSIDE them, so a range can be tight on one side and
  // soft on the other. Start > end simply means the arc wraps through 0deg.
  hueStart: 345,
  hueEnd: 15,
  featherLeft: 12,
  featherRight: 12,
  // When true a zero-width arc means "all hues" instead of a hairline selection.
  allHues: false,
  // Legacy centre/spread mirror, kept in sync by `resolveLayerMask` so older
  // saved layers (and any caller still reading them) keep working unchanged.
  hueCenter: 0,
  hueSpread: 15,
  hueFeather: 12,
  minChroma: 0.03,
  // kind === 'neutral'
  lMin: 0,
  lMax: 0.35,
  lFeather: 0.06,
  maxChroma: 0.045,
  // kind === 'color'
  targetL: 0.5,
  targetC: 0.15,
  targetH: 240,
  tolerance: 0.14,
  feather: 0.05,
});

export const FT_HUE_PRESETS = Object.freeze([
  { id: 'all', hue: null, label: 'All', start: 0, end: 0, allHues: true },
  { id: 'reds', hue: 0, label: 'Reds', start: 345, end: 15 },
  { id: 'oranges', hue: 40, label: 'Oranges', start: 25, end: 55 },
  { id: 'yellows', hue: 75, label: 'Yellows', start: 58, end: 92 },
  { id: 'greens', hue: 125, label: 'Greens', start: 95, end: 155 },
  { id: 'cyans', hue: 185, label: 'Cyans', start: 165, end: 205 },
  { id: 'blues', hue: 235, label: 'Blues', start: 215, end: 255 },
  { id: 'purples', hue: 285, label: 'Purples', start: 265, end: 305 },
  { id: 'pinks', hue: 335, label: 'Pinks', start: 320, end: 350 },
]);

export const FT_NEUTRAL_PRESETS = Object.freeze([
  { id: 'darks', label: 'Darks', lMin: 0, lMax: 0.3 },
  { id: 'mids', label: 'Mid-grays', lMin: 0.3, lMax: 0.7 },
  { id: 'lights', label: 'Lights', lMin: 0.7, lMax: 1 },
  { id: 'all', label: 'All neutrals', lMin: 0, lMax: 1 },
]);

const HUE_FAMILIES = Object.freeze([
  [15, 'Reds'],
  [45, 'Oranges'],
  [75, 'Yellows'],
  [150, 'Greens'],
  [195, 'Cyans'],
  [255, 'Blues'],
  [300, 'Purples'],
  [345, 'Pinks'],
]);

/** Shortest circular distance between two hues, in degrees (0..180). */
export function hueDistance(a, b) {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}

/**
 * Smooth window: 1 inside `core`, 0 beyond `core + feather`, cosine in between
 * so mask edges never band and hover/active variants fade instead of popping.
 */
export function maskFalloff(dist, core, feather) {
  if (dist <= core) return 1;
  if (!(feather > 0) || dist >= core + feather) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * (dist - core)) / feather));
}

/** Human-readable hue family for a hue angle (used in auto-generated labels). */
export function hueFamilyName(h) {
  const hh = normaliseHue(h);
  for (let i = 0; i < HUE_FAMILIES.length; i++) {
    if (hh < HUE_FAMILIES[i][0]) return HUE_FAMILIES[i][1];
  }
  return 'Reds';
}

/**
 * Mask weight in [0, 1] for one colour and one layer.
 *
 * `hue`      — circular window around `hueCenter`, gated by `minChroma` so a gray
 *              page background can never shift while you edit the reds.
 * `neutral`  — band between `lMin`/`lMax`, gated by a chroma ceiling so saturated
 *              accents are never mistaken for grays.
 * `color`    — perceptual radius in OKLab Cartesian space (L, a, b) so
 *              "the same colour but lighter/darker" stays inside the family.
 */
/**
 * Clockwise span of a circular arc, in degrees (0..359). `start === end` is 0,
 * which callers read as "a hairline" unless `allHues` says otherwise.
 */
export function hueArcSpan(start, end) {
  const s = normaliseHue(num(start, 0));
  const e = normaliseHue(num(end, 0));
  return (((e - s) % 360) + 360) % 360;
}

/** The span a mask actually selects, honouring `allHues` for a zero-width arc. */
export function effectiveHueSpan(mask) {
  // `allHues` is an explicit user choice ("All" preset / full-span slider), so it
  // wins over any leftover arc endpoints instead of being silently ignored.
  if (mask && mask.allHues) return 360;
  const span = hueArcSpan(mask && mask.hueStart, mask && mask.hueEnd);
  return span > 0 ? span : 4;
}

/**
 * Merge a layer's partial mask with the defaults. Call ONCE per layer.
 *
 * Layers saved before explicit arcs existed carry only `hueCenter`/`hueSpread`;
 * they are converted to the identical window here, so a saved theme keeps
 * selecting exactly the hues it selected when it was made.
 */
export function resolveLayerMask(layer) {
  const raw = (layer && layer.mask) || {};
  const merged = { ...FT_MASK_DEFAULTS, ...raw };
  const hasArc = Number.isFinite(raw.hueStart) && Number.isFinite(raw.hueEnd);
  if (hasArc) {
    merged.hueStart = normaliseHue(raw.hueStart);
    merged.hueEnd = normaliseHue(raw.hueEnd);
    merged.featherLeft = clamp(num(raw.featherLeft, merged.featherLeft), 0, 60);
    merged.featherRight = clamp(num(raw.featherRight, merged.featherRight), 0, 60);
  } else if (Number.isFinite(raw.hueCenter) || Number.isFinite(raw.hueSpread)) {
    const centre = normaliseHue(num(raw.hueCenter, 0));
    const half = clamp(num(raw.hueSpread, 15), 0, 180);
    const feather = clamp(num(raw.hueFeather, 12), 0, 60);
    merged.hueStart = normaliseHue(centre - half);
    merged.hueEnd = normaliseHue(centre + half);
    merged.featherLeft = feather;
    merged.featherRight = feather;
    merged.allHues = half * 2 >= 360;
  }
  // Mirror the arc back into the legacy centre/spread fields so labels, the
  // picked-swatch preview and any older call site stay correct.
  const span = effectiveHueSpan(merged);
  merged.hueSpread = span / 2;
  merged.hueCenter = normaliseHue(merged.hueStart + span / 2);
  merged.hueFeather = Math.max(merged.featherLeft, merged.featherRight);
  return merged;
}

/**
 * Merge a layer's partial offsets with the identity defaults AND apply every
 * clamp `applyThemeOffsets()` applies. Doing it once per layer means the
 * per-token hot path reads plain numbers instead of re-checking 13 ranges 600
 * times a frame.
 */
export function resolveLayerOffsets(layer) {
  const raw = { ...FT_OFFSET_DEFAULTS, ...((layer && layer.offsets) || {}) };
  const n = (v, fallback) => (Number.isFinite(v) ? v : fallback);
  return {
    hueShift: clamp(n(raw.hueShift, 0), -180, 180),
    chromaGain: clamp(n(raw.chromaGain, 1), 0, 2),
    lightShift: clamp(n(raw.lightShift, 0), -0.5, 0.5),
    tintHue: normaliseHue(n(raw.tintHue, 220)),
    tintChroma: clamp(n(raw.tintChroma, 0), 0, 0.25),
    contrast: clamp(n(raw.contrast, 1), 0.5, 1.8),
    separation: clamp(n(raw.separation, 1), 0.4, 2),
    // Bipolar: negative mattes/softens, positive de-hazes and adds clarity.
    dehaze: clamp(n(raw.dehaze, 0), -0.6, 0.6),
    vibrance: clamp(n(raw.vibrance, 0), -0.5, 1),
    warmth: clamp(n(raw.warmth, 0), -30, 30),
    lift: clamp(n(raw.lift, 0), 0, 0.2),
    gain: clamp(n(raw.gain, 1), 0.8, 1),
    gamma: clamp(n(raw.gamma, 1), 0.5, 2),
  };
}

export function computeMaskWeight(ok, layer) {
  if (!ok || !layer) return 0;
  return makeMaskWeigher(layer.kind, resolveLayerMask(layer))(ok);
}

/**
 * Resolve one layer into the shape the per-token loop and the preview strips both
 * want: clamped offsets, a loaded mask, the tint direction as a vector, and a
 * mask-weight closure. Pure and allocation-light; called once per layer/frame.
 */
function prepareLayer(layer) {
  const kind = layer.kind === 'neutral' || layer.kind === 'color' ? layer.kind : 'hue';
  const mask = resolveLayerMask(layer);
  const offsets = resolveLayerOffsets(layer);
  return {
    id: layer.id,
    kind,
    mask,
    offsets,
    weigher: makeMaskWeigher(kind, mask),
  };
}

/**
 * Build a `(oklch) => weight` closure with the mask geometry hoisted into locals.
 *
 * One closure per layer per frame (so four closures, not 2,400 property loads and
 * kind comparisons). All three branches keep identical mathematics to
 * `computeMaskWeight`; only the ordering is cheapest-check-first.
 */
function makeMaskWeigher(kind, mask) {
  if (kind === 'neutral') {
    const lMin = mask.lMin;
    const lMax = mask.lMax;
    const lFeather = mask.lFeather;
    const maxChroma = mask.maxChroma;
    return (ok) => {
      // Cheap reject first: a saturated token can never be a neutral.
      if (ok.c > maxChroma + 0.02) return 0;
      const lDist = ok.l < lMin ? lMin - ok.l : ok.l > lMax ? ok.l - lMax : 0;
      return maskFalloff(lDist, 0, lFeather) * maskFalloff(ok.c, maxChroma, 0.02);
    };
  }

  if (kind === 'color') {
    const targetL = mask.targetL;
    const tolerance = mask.tolerance;
    const feather = mask.feather;
    const reach = tolerance + feather;
    const tRad = (mask.targetH * Math.PI) / 180;
    const tA = mask.targetC * Math.cos(tRad);
    const tB = mask.targetC * Math.sin(tRad);
    return (ok) => {
      if (!(reach > 0)) return 0;
      // The lightness term is a lower bound on the OKLab radius.
      if (Math.abs(ok.l - targetL) * 0.85 > reach) return 0;
      const rad = (ok.h * Math.PI) / 180;
      const a = ok.c * Math.cos(rad);
      const b = ok.c * Math.sin(rad);
      // 0.85 / 2.2 weights: a lightness step of 0.1 should feel roughly as
      // different as a chroma step of ~0.04, matching how the eye groups
      // "the same colour in another shade" on a real page.
      const dist = Math.hypot((ok.l - targetL) * 0.85, (a - tA) * 2.2, (b - tB) * 2.2);
      return maskFalloff(dist, tolerance, feather);
    };
  }

  // Hue arc: the CORE is everything from `start` clockwise to `end`; the gap
  // behind it is covered by two independent wings, `featherLeft` (just before
  // `start`) and `featherRight` (just after `end`). Both are measured as the
  // distance you would travel along the wheel, never by subtraction, so a range
  // that wraps through 0deg behaves exactly like one that does not.
  const start = mask.hueStart;
  const span = effectiveHueSpan(mask);
  const fullCircle = span >= 360;
  const featherLeft = mask.featherLeft;
  const featherRight = mask.featherRight;
  const gate = mask.minChroma;
  const gateFloor = gate > 0 ? gate * 0.4 : 0;
  return (ok) => {
    // The chroma gate is checked BEFORE the hue distance: most tokens on a real
    // page are neutrals, and skipping the trig for them is the biggest win here.
    if (ok.c <= gateFloor) return 0;
    let hWeight = 1;
    if (!fullCircle) {
      const dStart = (((ok.h - start) % 360) + 360) % 360;
      if (dStart <= span) {
        hWeight = 1;
      } else {
        const beyondEnd = dStart - span;
        const beforeStart = 360 - dStart;
        const wRight = featherRight > 0 ? maskFalloff(beyondEnd, 0, featherRight) : 0;
        const wLeft = featherLeft > 0 ? maskFalloff(beforeStart, 0, featherLeft) : 0;
        hWeight = wRight > wLeft ? wRight : wLeft;
      }
      if (hWeight <= 0) return 0;
    }
    if (!(gate > 0) || ok.c >= gate) return hWeight;
    // Soft chroma gate: full strength at `minChroma`, nothing at 40% of it,
    // linear between so a near-gray tinted surface fades in instead of flickering.
    return hWeight * ((ok.c - gateFloor) / (gate * 0.6));
  };
}

/**
 * Apply one layer's offsets to a single OKLCH colour.
 *
 * Delegates to `color-adjust.js` — the one pipeline shared with whole-theme
 * tuning — so adaptive contrast pivots, two-axis separation and honest dehaze
 * behave identically here and in "All Colors". It runs per token instead of per
 * theme because a string round-trip per token would blow the frame budget, and
 * it takes the projector's accent classification rather than re-resolving keys.
 */
function transformOklch(ok, o, stats, isAccent) {
  return safeOklchOutput(adjustOklchWithRole(ok, Boolean(isAccent), o, stats), ok);
}

/**
 * Reduce chroma until the colour fits sRGB, using scalars only.
 *
 * `color-math.js` has `maxSrgbChroma`, but that recomputes `cos`/`sin` and
 * allocates a 3-array on all 12 binary-search steps, which dominated a 600-token
 * drag. Here the hue direction is resolved once and the search works on numbers,
 * so a clipped token costs ~1 trig call instead of 12 plus 12 allocations.
 */
function fitChromaToGamut(l, c, h) {
  if (!(c > 0)) return 0;
  const rad = (h * Math.PI) / 180;
  const ca = Math.cos(rad);
  const cb = Math.sin(rad);
  const inGamut = (chroma) => {
    const a = chroma * ca;
    const b = chroma * cb;
    const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = l - 0.0894841775 * a - 1.2914855480 * b;
    const l3 = l_ * l_ * l_;
    const m3 = m_ * m_ * m_;
    const s3 = s_ * s_ * s_;
    const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
    const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
    const bl = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3;
    return r >= -0.001 && r <= 1.001 && g >= -0.001 && g <= 1.001 && bl >= -0.001 && bl <= 1.001;
  };
  if (inGamut(c)) return c;
  let lo = 0;
  let hi = c;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) * 0.5;
    if (inGamut(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Brand-new layer with every mask/offset at its default. */
export function defaultFineTuneLayer(kind = 'hue', maskOverrides = null, offsetsOverrides = null) {
  const layer = {
    id: 'ft-' + Math.random().toString(36).slice(2, 8),
    label: '',
    enabled: true,
    kind: kind === 'neutral' || kind === 'color' ? kind : 'hue',
    mask: { ...FT_MASK_DEFAULTS, ...(maskOverrides || {}) },
    offsets: { ...FT_OFFSET_DEFAULTS, ...(offsetsOverrides || {}) },
  };
  layer.label = describeFineTuneLayer(layer);
  return layer;
}

/**
 * Turn a picked colour (eyedropper, element swatch, cluster chip) into a layer
 * whose mask already selects that colour's family.
 * - Near-gray  -> `neutral` band around its lightness.
 * - Chromatic  -> `hue` window of +/-15deg (catches hover/active variants).
 * - `kind: 'color'` opts into an exact perceptual match instead.
 */
export function createLayerFromPickedOklch(ok, options = {}) {
  const src = ok || { l: 0.5, c: 0, h: 0, a: 1 };
  if (options.kind === 'color') {
    return defaultFineTuneLayer('color', {
      targetL: clamp(num(src.l, 0.5), 0, 1),
      targetC: clamp(num(src.c, 0), 0, 0.4),
      targetH: Math.round(normaliseHue(num(src.h, 0))),
    });
  }
  if (src.c <= 0.04) {
    return defaultFineTuneLayer('neutral', {
      lMin: clamp(src.l - 0.1, 0, 1),
      lMax: clamp(src.l + 0.1, 0, 1),
    });
  }
  const centre = normaliseHue(src.h);
  return defaultFineTuneLayer('hue', {
    hueStart: normaliseHue(centre - 15),
    hueEnd: normaliseHue(centre + 15),
    featherLeft: 12,
    featherRight: 12,
    allHues: false,
    hueCenter: Math.round(centre) % 360,
    hueSpread: 15,
  });
}

export function describeFineTuneLayer(layer) {
  if (!layer) return 'Adjustment';
  const mask = { ...FT_MASK_DEFAULTS, ...(layer.mask || {}) };
  if (layer.kind === 'neutral') {
    const band = mask.lMax <= 0.4 ? 'Darks' : mask.lMin >= 0.55 ? 'Lights' : 'Mid-grays';
    return `${band} (L ${Number(mask.lMin).toFixed(2)}-${Number(mask.lMax).toFixed(2)})`;
  }
  if (layer.kind === 'color') {
    return `Picked ${oklchToHex(mask.targetL, mask.targetC, mask.targetH)}`;
  }
  if (effectiveHueSpan(mask) >= 360) return 'All hues';
  const centre = normaliseHue(mask.hueStart + effectiveHueSpan(mask) / 2);
  return `${hueFamilyName(centre)} (${Math.round(normaliseHue(mask.hueStart))}\u00b0-${Math.round(
    normaliseHue(mask.hueEnd),
  )}\u00b0)`;
}

/** One-line summary of what a layer actually changes, for the layer list. */
export function describeFineTuneOffsets(layer) {
  const o = (layer && layer.offsets) || {};
  const signed = (v, digits) => `${v > 0 ? '+' : ''}${Number(v).toFixed(digits)}`;
  const parts = [];
  if (Math.abs(num(o.hueShift, 0)) > 0.4) parts.push(`Hue ${signed(Math.round(o.hueShift), 0)}\u00b0`);
  if (Math.abs(num(o.chromaGain, 1) - 1) > 0.005) parts.push(`C ${Number(o.chromaGain).toFixed(2)}\u00d7`);
  if (Math.abs(num(o.lightShift, 0)) > 0.002) parts.push(`L ${signed(o.lightShift, 2)}`);
  if (num(o.tintChroma, 0) > 0.002) parts.push(`Tint ${Math.round(num(o.tintChroma, 0) * 100)}%`);
  const fxKeys = ['contrast', 'separation', 'dehaze', 'vibrance', 'warmth', 'lift', 'gain', 'gamma'];
  const touched = fxKeys.filter((k) => Math.abs(num(o[k], FT_OFFSET_DEFAULTS[k]) - FT_OFFSET_DEFAULTS[k]) > 1e-6);
  if (touched.length) parts.push(`+${touched.length} FX`);
  return parts.length ? parts.join(' \u00b7 ') : 'No change yet';
}

/** True when a layer's offsets are all identity (i.e. it cannot repaint anything). */
export function isIdentityLayer(layer) {
  if (!layer || !layer.offsets) return true;
  return Object.keys(FT_OFFSET_DEFAULTS).every((k) => {
    const v = layer.offsets[k];
    return v == null || Math.abs(Number(v) - FT_OFFSET_DEFAULTS[k]) < 1e-6;
  });
}

const RGB_CHANNELS_RE = /^\d{1,3}([, ]\s*\d{1,3}){2}$/;
const HSL_CHANNELS_RE = /^\d{1,3}(?:deg)?[, ]\s*\d{1,3}%[, ]\s*\d{1,3}%$/;

/** Best-effort format detection when a caller has no classified token metadata. */
export function inferFormatKind(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return 'color';
  if (RGB_CHANNELS_RE.test(s)) return 'rgb-channels';
  if (HSL_CHANNELS_RE.test(s)) return 'hsl-channels';
  return 'color';
}

/**
 * Parse a projected `{ tokenKey: cssValue }` map once into the flat structure the
 * per-frame transform needs. Callers cache the result per colour-map identity.
 *
 * `tokenMeta[key]` = `{ formatKind, rawValue, isAccent }` from the bridge; it is
 * optional and only used to keep raw-channel tokens serializing natively.
 */
export function prepareFineTuneBase(baseSiteTokens, tokenMeta = null) {
  const out = [];
  for (const [key, value] of Object.entries(baseSiteTokens || {})) {
    const ok = parseAnyColor(value);
    if (!ok) continue;
    const meta = tokenMeta && tokenMeta[key] ? tokenMeta[key] : null;
    out.push({
      key,
      ok,
      formatKind: (meta && meta.formatKind) || inferFormatKind(value),
      rawValue: (meta && meta.rawValue) || '',
      isAccent: Boolean(meta && meta.isAccent),
    });
  }
  // Non-enumerable back-reference: lets `applyFineTuneLayers` refuse a cached
  // parse that belongs to a different colour map instead of silently producing
  // values for keys the caller never asked about.
  Object.defineProperty(out, 'base', { value: baseSiteTokens || null, enumerable: false });
  return out;
}

/**
 * Pre-allocated output buffer for drag frames.
 *
 * Copying a 600-key colour map costs ~1.7ms on its own, which is most of the
 * frame budget. A buffer copies once, then each frame restores only the keys the
 * previous frame wrote and patches the new ones, so a drag touches ~N keys
 * instead of re-copying the map.
 *
 * The caller owns the buffer and MUST invalidate it (`base` identity) whenever the
 * pre-tune projection changes.
 */
export function createFineTuneBuffer(baseSiteTokens) {
  const base = baseSiteTokens || {};
  return { base, out: { ...base }, touched: [] };
}

/**
 * Apply an ordered layer stack over a projected colour map.
 *
 * Returns `{ siteTokens, matchStatsByLayer }` where each layer's stats hold
 * `{ count, samples: [{ key, beforeCss, afterCss }] }` (up to 16 pairs) so the UI
 * can show "Matched 24 tokens" with before/after swatches without a second pass.
 *
 * Pass `options.buffer` (from `createFineTuneBuffer`) on the 60fps path; the
 * returned `siteTokens` is then the buffer's stable object, mutated in place.
 */
export function applyFineTuneLayers(baseSiteTokens, layers, options = {}) {
  const source = baseSiteTokens || {};
  const active = (Array.isArray(layers) ? layers : []).filter((l) => l && l.enabled !== false);
  const matchStatsByLayer = {};
  const buffer = options.buffer && options.buffer.base === source ? options.buffer : null;
  const cached = options.prepared;
  const entries =
    Array.isArray(cached) && (!cached.base || cached.base === source)
      ? cached
      : prepareFineTuneBase(source, options.tokenMeta);

  // Undo the previous frame's writes before anything else, so the buffer always
  // starts from the current pre-tune colours (a layer may have been deleted or
  // disabled since the last frame). `touched` holds indices into the parsed
  // entries, which are stable for as long as the buffer's base is.
  const restoreBuffer = () => {
    if (!buffer) return;
    const touched = buffer.touched;
    for (let i = 0; i < touched.length; i++) {
      const entry = entries[touched[i]];
      if (entry) buffer.out[entry.key] = source[entry.key];
    }
    touched.length = 0;
  };

  if (!active.length) {
    restoreBuffer();
    return { siteTokens: buffer ? buffer.out : source, matchStatsByLayer };
  }

  const locked =
    options.lockedKeys instanceof Set
      ? options.lockedKeys
      : new Set(Array.isArray(options.lockedKeys) ? options.lockedKeys : []);
  // Palette statistics for the adaptive contrast/separation pivots. Computed
  // once per pass from the PRE-tune colours, so every layer in the stack agrees
  // on the midpoint and a drag can never make the pivot chase itself.
  const paletteStats = computePaletteStats(entries);
  // Resolve each layer's defaults ONCE; the per-token loop must not allocate.
  const stack = active.map(prepareLayer);
  const out = buffer ? buffer.out : { ...source };
  const prevTouched = buffer ? buffer.touched : null;
  // Composite per token, indexed by position in `entries`: an array lookup is
  // cheaper than hashing 600 string keys twenty-four hundred times a frame.
  const running = new Array(entries.length);
  const lockedCount = locked.size;

  for (let li = 0; li < stack.length; li++) {
    const layer = stack[li];
    const matchStats = { count: 0, samples: [] };
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (lockedCount !== 0 && locked.has(entry.key)) continue;
      const current = running[i] || entry.ok;
      const w = layer.weigher(current);
      if (w <= 0.001) continue;

      const target = transformOklch(current, layer.offsets, paletteStats, entry.isAccent);
      const l = clamp(current.l + (target.l - current.l) * w, 0, 1);
      // Shortest-arc blend so a +170deg shift on a 20deg colour does not sweep
      // the wrong way round the wheel at partial weight.
      const arc = ((((target.h - current.h) % 360) + 540) % 360) - 180;
      const h = normaliseHue(current.h + arc * w);
      const rawC = current.c + (target.c - current.c) * w;
      const c = clamp(fitChromaToGamut(l, rawC, h), 0, 0.4);
      const next = { l, c, h, a: current.a != null ? current.a : 1 };

      running[i] = next;
      matchStats.count += 1;
      // Only the handful of preview pairs pay for a string here; every other
      // token is serialized once, after the whole stack has settled.
      if (matchStats.samples.length < 16) {
        matchStats.samples.push({
          key: entry.key,
          // "Before" is deliberately the PRE-tune colour: that is what the user
          // is comparing against, not an intermediate layer's output.
          beforeCss: source[entry.key] != null ? source[entry.key] : out[entry.key],
          afterCss: serializeTokenColor(next, entry.formatKind, entry.rawValue),
        });
      }
    }
    matchStatsByLayer[layer.id] = matchStats;
  }

  // Single write pass: one serialization and one property write per touched
  // token, however many layers touched it.
  const touchedNext = buffer ? [] : null;
  for (let i = 0; i < entries.length; i++) {
    const final = running[i];
    if (!final) continue;
    const entry = entries[i];
    const safeFinal = safeOklchOutput(final, entry.ok);
    out[entry.key] = serializeTokenColor(safeFinal, entry.formatKind, entry.rawValue);
    if (touchedNext) touchedNext.push(i);
  }
  if (buffer) {
    // Tokens the current stack no longer touches fall back to their pre-tune
    // colour, so disabling or deleting a layer shows up on the very next frame.
    for (let i = 0; i < prevTouched.length; i++) {
      const idx = prevTouched[i];
      if (running[idx]) continue;
      const entry = entries[idx];
      if (entry) out[entry.key] = source[entry.key];
    }
    buffer.touched = touchedNext;
  }

  return { siteTokens: out, matchStatsByLayer };
}

/**
 * One layer applied to a single colour, weight-blended exactly like the drag
 * loop. Deliberately NOT used on the hot path (the loop keeps its own inlined
 * copy); this is for the preview strips, which touch a few dozen samples.
 */
function sampleLayerColor(ok, prep) {
  const w = prep.weigher(ok);
  if (w <= 0.001) return ok;
  const target = transformOklch(ok, prep.offsets, null, false);
  const l = clamp(ok.l + (target.l - ok.l) * w, 0, 1);
  const arc = ((((target.h - ok.h) % 360) + 540) % 360) - 180;
  const h = normaliseHue(ok.h + arc * w);
  const c = clamp(fitChromaToGamut(l, ok.c + (target.c - ok.c) * w, h), 0, 0.4);
  return { l, c, h, a: ok.a == null ? 1 : ok.a };
}

function bandStops(count, sample) {
  const stops = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const out = sample(t);
    stops.push(`${oklchToCss(out.l, out.c, out.h)} ${(t * 100).toFixed(2)}%`);
  }
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

/**
 * The OUTPUT spectrum: the 0-360 hue wheel after this layer's offsets, applied
 * only where the mask selects. Painting this next to the input spectrum is what
 * makes "Reds -> Teals" visible before the page even repaints.
 */
export function previewHueBandCss(layer, options = {}) {
  const prep = prepareLayer(layer || {});
  const steps = clamp(Math.round(num(options.steps, 36)), 8, 72);
  const l = clamp(num(options.l, 0.62), 0, 1);
  const c = clamp(num(options.c, 0.16), 0, 0.4);
  return bandStops(steps, (t) => sampleLayerColor({ l, c, h: t * 360, a: 1 }, prep));
}

/** The same idea for the neutral ramp: black -> white after the layer's offsets. */
export function previewNeutralBandCss(layer, options = {}) {
  const prep = prepareLayer(layer || {});
  const steps = clamp(Math.round(num(options.steps, 20)), 4, 40);
  return bandStops(steps, (t) => sampleLayerColor({ l: t, c: 0.004, h: 0, a: 1 }, prep));
}

/**
 * Condense a whole page's painted colours into at most `maxClusters` chips.
 *
 * Two-stage: quantize into fast perceptual buckets (6 neutral lightness steps +
 * 12 hue sectors x 3 lightness bands), then greedily merge the closest pair until
 * the strip fits. Bucket count is capped at 6 + 36, so the O(n^2) merge scan never
 * exceeds ~900 comparisons no matter how many tokens the page has.
 *
 * Sorted neutrals dark -> light first, then chromatics around the hue wheel, so
 * the strip reads like a lighting ramp followed by a colour wheel.
 */
export function clusterSiteColors(siteTokens, maxClusters = 18) {
  const buckets = new Map();
  for (const [key, value] of Object.entries(siteTokens || {})) {
    const ok = parseAnyColor(value);
    if (!ok || ok.a < 0.05) continue;
    const isNeutral = ok.c <= 0.045;
    const bucketId = isNeutral
      ? 'n' + clamp(Math.round(ok.l * 5), 0, 5)
      : 'c' + Math.floor(normaliseHue(ok.h) / 30) + '-' + clamp(Math.floor(ok.l * 3), 0, 2);
    const rad = (ok.h * Math.PI) / 180;
    let bucket = buckets.get(bucketId);
    if (!bucket) {
      bucket = { isNeutral, l: 0, a: 0, b: 0, count: 0, keys: [] };
      buckets.set(bucketId, bucket);
    }
    bucket.l += ok.l;
    bucket.a += ok.c * Math.cos(rad);
    bucket.b += ok.c * Math.sin(rad);
    bucket.count += 1;
    if (bucket.keys.length < 8) bucket.keys.push(key);
  }

  const list = [...buckets.values()].map((b) => ({
    isNeutral: b.isNeutral,
    l: b.l / b.count,
    a: b.a / b.count,
    b: b.b / b.count,
    count: b.count,
    keys: b.keys,
  }));

  while (list.length > Math.max(1, maxClusters)) {
    let bi = 0;
    let bj = 1;
    let best = Infinity;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const d = Math.hypot(
          (list[i].l - list[j].l) * 0.85,
          (list[i].a - list[j].a) * 2.2,
          (list[i].b - list[j].b) * 2.2,
        );
        if (d < best) {
          best = d;
          bi = i;
          bj = j;
        }
      }
    }
    const A = list[bi];
    const B = list[bj];
    const total = A.count + B.count;
    list[bi] = {
      isNeutral: A.isNeutral || B.isNeutral,
      l: (A.l * A.count + B.l * B.count) / total,
      a: (A.a * A.count + B.a * B.count) / total,
      b: (A.b * A.count + B.b * B.count) / total,
      count: total,
      keys: [...new Set([...A.keys, ...B.keys])].slice(0, 8),
    };
    list.splice(bj, 1);
  }

  const clusters = list.map((b) => {
    const c = Math.hypot(b.a, b.b);
    const h = c > 1e-4 ? normaliseHue((Math.atan2(b.b, b.a) * 180) / Math.PI) : 0;
    const l = clamp(b.l, 0, 1);
    return {
      id: `${b.isNeutral ? 'n' : 'c'}${Math.round(l * 100)}-${Math.round(h)}`,
      css: oklchToCss(l, c, h),
      hex: oklchToHex(l, c, h),
      oklch: { l, c, h },
      count: b.count,
      isNeutral: b.isNeutral,
      sampleKeys: b.keys,
    };
  });

  clusters.sort((x, y) => {
    if (x.isNeutral !== y.isNeutral) return x.isNeutral ? -1 : 1;
    if (x.isNeutral) return x.oklch.l - y.oklch.l;
    return x.oklch.h - y.oklch.h || y.oklch.l - x.oklch.l;
  });
  return clusters;
}

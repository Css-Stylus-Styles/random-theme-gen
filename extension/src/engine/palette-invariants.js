/**
 * @file palette-invariants.js
 * Responsibility: the single mathematical OKLCH identity every generated
 * palette must satisfy, per mode, plus a \`validateTheme(theme, mode)\` oracle
 * that reports exact violations. GENERATORS are written to satisfy this spec by
 * construction; the test oracle (\`extension/test/verify-palettes.mjs\`) asserts
 * it independently from the spec (not from current output).
 *
 * Modes: \`full\` (light/dark), \`pastel\` (light/dark/mix), \`rich\`, \`creative\`,
 * \`generate\` (from-seed). A tone (\`light\` | \`dark\`) is derived from the theme's
 * own app background unless passed explicitly.
 *
 * Public contract:
 * - \`PALETTE_SPEC\`    frozen per-mode constants (the numbers below).
 * - \`SURFACE_ORDER\`   app-bg -> surface-1 -> surface-2 -> surface-3.
 * - \`resolveTone\`     \`(themeOrMode, toneHint)\` -> 'light' | 'dark'.
 * - \`validateTheme\`   \`(theme, mode, options)\` -> \`{ ok, violations[] }\`.
 * - \`toneSeed\`        seed prep for Generate so lift/gain are applied as tone
 *   anchors (fixes the property an OKLCH tone ladder must have: monotone,
 *   order-preserving and symmetric in L).
 *
 * Ladder direction is ALWAYS "elevation moves away from the page background":
 * light: S1 < S2 < S3 <= app-bg; dark: app-bg < S1 < S2 < S3. \`step\` is the
 * signed minimum delta in OKLCH L between consecutive roles.
 */

import { parseOklch, getContrastRatio, clamp, maxSrgbChroma } from './color-math.js';

export const SURFACE_ORDER = ['--app-bg', '--surface-1', '--surface-2', '--surface-3'];
export const TEXT_ORDER = ['--text-primary', '--text-secondary', '--text-tertiary'];

/** Minimum OKLCH L gap for two hex-quantized colours to read as distinct. */
export const MIN_VISIBLE_DELTA_L = 0.01;

const freeze = (o) => Object.freeze(JSON.parse(JSON.stringify(o)));

export const PALETTE_SPEC = freeze({
  full: {
    description: 'Cohesive family on a tone-aware L ladder; dark and light are mirror images in L.',
    surface: {
      light: { step: -0.026, min: 0.80, max: 0.99 },
      dark: { step: 0.026, min: 0.045, max: 0.34 },
    },
    surfaceChroma: { min: 0, max: 0.06 },
    // Every text role must clear the reading floor on every surface role.
    readingFloor: 4.5,
    textPrimaryFloor: 8,
    textSteps: { 'primary-secondary': 1.8, 'secondary-tertiary': 1.15 },
    textChromaMax: 0.06,
    inkTinted: false,
    accent: {
      chroma: [0.06, 0.25],
      light: { l: [0.45, 0.62] },
      dark: { l: [0.62, 0.80] },
    },
    link: { contrast: 4.5, chroma: [0.04, 0.26] },
    contentFloor: 4.5,
    statusChromaMax: 0.17,
    statusL: { light: [0.25, 0.50], dark: [0.62, 0.85] },
  },

  pastel: {
    description:
      'High-lightness, hue-tinted surfaces with crisp elevation; harmonized (hue-tinted) ink; accents in a deliberate pastel band.',
    surface: {
      light: { step: -0.012, min: 0.93, max: 1.0 },
      dark: { step: 0.012, min: 0.10, max: 0.30 },
    },
    surfaceChroma: { light: [0.01, 0.045], dark: [0.01, 0.05] },
    readingFloor: 4.5,
    textPrimaryFloor: 7,
    textSteps: { 'primary-secondary': 2.0, 'secondary-tertiary': 1.2 },
    // Ink is a near-neutral TINTED with its own hue family, never pure grey.
    inkTinted: true,
    inkChroma: { light: [0.008, 0.06], dark: [0.006, 0.045] },
    accent: {
      // Chroma 0.05-0.14 with L 0.45-0.80 (light) / 0.58-0.84 (dark), gamut-clamped.
      chroma: [0.05, 0.14],
      light: { l: [0.45, 0.80] },
      dark: { l: [0.58, 0.84] },
    },
    link: { contrast: 4.5, chroma: [0.045, 0.14] },
    contentFloor: 4.5,
    statusChromaMax: 0.12,
    statusL: { light: [0.25, 0.46], dark: [0.76, 0.92] },
  },

  rich: {
    description: 'Deep saturated palettes: surfaces carry real chroma at tight L steps, accents are gamut-clamped, ink stays near-neutral.',
    // RICH uses WIDE, deliberate steps (>= 0.045): the dark band keeps room for
    // three of them above its floor.
    surface: {
      light: { step: -0.045, min: 0.82, max: 0.99 },
      dark: { step: 0.045, min: 0.05, max: 0.32 },
    },
    surfaceChroma: { min: 0.03, max: 0.07 },
    readingFloor: 4.5,
    textPrimaryFloor: 8,
    textSteps: { 'primary-secondary': 1.8, 'secondary-tertiary': 1.15 },
    textChromaMax: 0.03,
    // No muddy mid-grey ink: roles must not sit in the 0.42-0.60 dark-on-light
    // (or 0.36-0.52 light-on-dark) chroma-poor valley.
    muddyBand: { light: [0.40, 0.62], dark: [0.34, 0.54] },
    inkTinted: false,
    accent: {
      chroma: [0.16, 0.24],
      light: { l: [0.40, 0.60] },
      dark: { l: [0.62, 0.84] },
    },
    link: { contrast: 4.5, chroma: [0.06, 0.28] },
    contentFloor: 4.5,
    statusChromaMax: 0.19,
    statusL: { light: [0.22, 0.55], dark: [0.60, 0.86] },
  },

  creative: {
    description:
      'Bold split-hue freedom with a readability floor: after generation a harmonic repair pass fixes only violations (text on each surface, link band, primary-content on primary-fill).',
    // Creative stays expressive: the elevation floor relaxes to the "not one
    // flat slab" threshold and a role may sit anywhere in tone.
    surface: {
      light: { step: -MIN_VISIBLE_DELTA_L, min: 0.05, max: 0.99 },
      dark: { step: MIN_VISIBLE_DELTA_L, min: 0.05, max: 0.50 },
    },
    surfaceChroma: { min: 0, max: 0.20 },
    readingFloor: 3,
    textPrimaryFloor: 4.5,
    // Creative repairs ONLY violations: the step structure is a preference, the
    // floors are the contract.
    textSteps: { 'primary-secondary': 1, 'secondary-tertiary': 1 },
    textChromaMax: 0.17,
    inkTinted: false,
    // Creative accents may be light (chip fills) or dark; only contrast is enforced.
    accent: { chroma: [0.0, 0.34], light: { l: [0.2, 0.9] }, dark: { l: [0.2, 0.9] } },
    link: { contrast: 4.5, chroma: [0, 0.34], band: false },
    contentFloor: 3,
    statusChromaMax: 0.28,
    statusL: { light: [0.0, 1.0], dark: [0.0, 1.0] },
  },

  // Generate-from-seed follows the Full identity for its tone; the extra
  // properties (hue/spread/temperature/lift/gain/gamma drive) are proved by
  // monotonicity tests in verify-palettes.mjs.
  generate: {
    description: 'Seed-driven: hue -> every surface/ink hue family, spread -> accent separation, temperature -> warm/cool lean, lift/gain/gamma -> black/white points and perceived contrast.',
  },
});

// Generate shares Full's numeric identity.
PALETTE_SPEC.generate.surface = PALETTE_SPEC.full.surface;

export function resolveTone(themeOrMode, toneHint = null) {
  if (toneHint === 'light' || toneHint === 'dark') return toneHint;
  if (themeOrMode === 'light' || themeOrMode === 'dark') return themeOrMode;
  const bg = themeOrMode && typeof themeOrMode === 'object' ? parseOklch(themeOrMode['--app-bg']) : null;
  return bg && bg.l >= 0.5 ? 'light' : 'dark';
}

export function specFor(mode) {
  return PALETTE_SPEC[mode] || PALETTE_SPEC.full;
}

const cssOf = (theme, key) => (theme && typeof theme[key] === 'string' ? theme[key] : null);

/**
 * Validate a theme against the mode identity.
 * options.mode: 'full'|'pastel'|'rich'|'creative'|'generate' (default full)
 * options.tone: force ladder sign; default derives from --app-bg.
 * options.checkTexture: also enforce the creative "surfaces not too close" rule.
 */
export function validateTheme(theme, mode = 'full', options = {}) {
  const spec = specFor(mode);
  const tone = resolveTone(theme, options.tone);
  // Light: app-bg is the highest surface (app > S1 > S2 > S3, i.e. DELTAS ARE
  // NEGATIVE). Dark: the page is the lowest and elevation rises (app < S1 < S2 <
  // S3, deltas positive). Mirror images in L.
  // Convention (matches the shipped engine ladder): light themes DESCEND from
  // --app-bg (app > S1 > S2 > S3), dark themes ASCEND (app < S1 < S2 < S3).
  const dir = tone === 'light' ? -1 : 1;
  const violations = [];
  const fail = (rule, detail) => violations.push({ rule, detail });
  const ok = (key) => {
    const css = cssOf(theme, key);
    if (!css) {
      fail('present', key + ' missing');
      return null;
    }
    if (/NaN|Infinity|undefined/.test(css)) {
      fail('finite', key + ' invalid: ' + css);
      return null;
    }
    const okc = parseOklch(css);
    if (!okc || ![okc.l, okc.c, okc.h].every(Number.isFinite)) {
      fail('parse', key + ' not OKLCH: ' + css);
      return null;
    }
    return okc;
  };

  // 1. Lightness ladder with a fixed direction and minimum delta.
  const ladder = SURFACE_ORDER.map(ok);
  const step = tone === 'light' ? spec.surface.light.step : spec.surface.dark.step;
  for (let i = 0; i < ladder.length; i += 1) {
    const cur = ladder[i];
    if (!cur) continue;
    const band = tone === 'light' ? spec.surface.light : spec.surface.dark;
    if (cur.l < band.min - 1e-9 || cur.l > band.max + 1e-9) {
      fail('surface-lightness-band', SURFACE_ORDER[i] + ' L ' + cur.l + ' outside [' + band.min + ',' + band.max + ']');
    }
    if (i > 0 && ladder[i - 1]) {
      const delta = cur.l - ladder[i - 1].l;
      if (Math.sign(delta) !== dir) {
        fail('ladder-direction', SURFACE_ORDER[i] + ' delta ' + delta.toFixed(4) + ' wrong way (' + tone + ')');
      } else if (Math.abs(delta) < Math.abs(step) - 1e-9) {
        fail('ladder-step', SURFACE_ORDER[i] + ' delta ' + delta.toFixed(4) + ' < ' + Math.abs(step));
      }
    }
  }
  const maxC = spec.surfaceChroma;
  const cBand = Array.isArray(maxC) ? maxC : [maxC.min, maxC.max];
  const cTone = maxC.light ? (tone === 'light' ? maxC.light : maxC.dark) : cBand;
  SURFACE_ORDER.forEach((key, i) => {
    const cur = ladder[i];
    if (!cur) return;
    if (cur.c < cTone[0] - 1e-9 || cur.c > cTone[1] + 1e-9) {
      fail('surface-chroma', key + ' C ' + cur.c + ' outside [' + cTone[0] + ',' + cTone[1] + ']');
    }
  });

  // 2. Text ladder: primary/secondary/tertiary contrast steps against the page.
  const bgCss = cssOf(theme, '--app-bg');
  const text = TEXT_ORDER.map(ok);
  TEXT_ORDER.forEach((key, i) => {
    const cur = text[i];
    if (!cur || !bgCss) return;
    const ratio = getContrastRatio(bgCss, cssOf(theme, key));
    if (!Number.isFinite(ratio)) fail('finite', key + ' contrast not finite');
    // The primary tier carries the 8:1/7:1 contract; lower tiers only have to
    // clear the mode's reading floor (checked per-surface in rule 4).
    const floor = key === '--text-primary' ? spec.textPrimaryFloor : spec.readingFloor;
    if (ratio < floor - 1e-9) {
      fail('text-floor', key + ' ' + ratio.toFixed(2) + ':1 on app-bg < ' + floor);
    }
    if (cur.c > (spec.textChromaMax != null ? spec.textChromaMax : Infinity) + 1e-9) {
      fail('text-chroma', key + ' C ' + cur.c + ' > ' + spec.textChromaMax);
    }
    if (spec.inkTinted && cur.c < spec.inkChroma[tone][0] - 1e-9) {
      fail('ink-tinted', key + ' C ' + cur.c + ' < ' + spec.inkChroma[tone][0] + ' (ink must be hue-tinted)');
    }
    if (spec.muddyBand && cur.c < 0.02) {
      const [a, b] = spec.muddyBand[tone];
      if (cur.l >= a && cur.l <= b) fail('muddy-ink', key + ' L ' + cur.l + ' C ' + cur.c + ' is mid-grey mud');
    }
    if (i > 0 && text[i - 1]) {
      const prev = getContrastRatio(bgCss, cssOf(theme, TEXT_ORDER[i - 1]));
      if (prev > 1.01 && ratio > prev + 1e-9) fail('text-order', key + ' contrast ' + ratio.toFixed(2) + ' exceeds ' + TEXT_ORDER[i - 1]);
    }
  });
  // Text steps are structural, not a floor: only asserted for modes that build
  // the ladder by construction (creative keeps its own free geometry).
  const rp = text[0] ? getContrastRatio(bgCss, cssOf(theme, '--text-primary')) : NaN;
  const stepFactor = spec.textSteps['primary-secondary'];
  if (stepFactor > 1) {
    ['--text-secondary', '--text-tertiary'].forEach((key) => {
      if (!Number.isFinite(rp)) return;
      const r = getContrastRatio(bgCss, cssOf(theme, key));
      if (r > 0 && rp / r < stepFactor - 1e-9) {
        fail('text-step', key + ' ' + r.toFixed(2) + ' vs primary ' + rp.toFixed(2) + ' < ' + stepFactor);
      }
    });
  }

  // 3. Accent (fills) envelope.
  const accentBand = tone === 'light' ? spec.accent.light : spec.accent.dark;
  ['--primary-fill', '--accent-marker'].forEach((key) => {
    const cur = ok(key);
    if (!cur) return;
    // sRGB cannot paint every hue at every chroma: the ceiling is the physical
    // gamut at this L/H, so a starved-but-maxed accent is valid, never a bug.
    const ceiling = maxSrgbChroma(cur.l, cur.h) * 0.92;
    const lo = spec.accent.chroma[0];
    const hi = Math.max(spec.accent.chroma[0], Math.min(spec.accent.chroma[1], ceiling));
    if (cur.c < lo - 1e-9 || cur.c > Math.max(hi, lo) + 0.01) {
      fail('accent-chroma', key + ' C ' + cur.c + ' outside [' + lo + ',' + hi.toFixed(3) + ']');
    }
    if (cur.l < accentBand.l[0] - 1e-9 || cur.l > accentBand.l[1] + 1e-9) {
      fail('accent-lightness', key + ' L ' + cur.l + ' outside [' + accentBand.l[0] + ',' + accentBand.l[1] + ']');
    }
  });

  // 4. Reading pairs. Auditioned roles (text) must clear the floor on EVERY
  // surface they can land on, and each tier must never read louder than the one
  // above it on any surface (no polarity inversion).
  const ratioOn = (bgKey, fgKey) => getContrastRatio(cssOf(theme, bgKey), cssOf(theme, fgKey));
  TEXT_ORDER.forEach((key, i) => {
    const css = cssOf(theme, key);
    if (!css) return;
    SURFACE_ORDER.forEach((bgKey) => {
      const ratio = ratioOn(bgKey, key);
      if (!Number.isFinite(ratio)) {
        fail('finite', key + ' on ' + bgKey);
      } else if (ratio < spec.readingFloor - 1e-9) {
        fail('reading-floor', key + ' on ' + bgKey + ' ' + ratio.toFixed(2) + ':1 < ' + spec.readingFloor);
      } else if (i > 0) {
        const prev = ratioOn(bgKey, TEXT_ORDER[i - 1]);
        if (Number.isFinite(prev) && ratio > prev + 1e-9) {
          fail('text-inversion', key + ' reads louder than ' + TEXT_ORDER[i - 1] + ' on ' + bgKey);
        }
      }
    });
  });
  if (spec.contentFloor != null) {
    [['--primary-fill', '--primary-content'], ['--secondary-fill', '--secondary-content']].forEach(([bgKey, fgKey]) => {
      const ratio = getContrastRatio(cssOf(theme, bgKey), cssOf(theme, fgKey));
      if (!Number.isFinite(ratio)) fail('finite', fgKey + ' on ' + bgKey);
      else if (ratio < Math.max(spec.contentFloor, spec.readingFloor) - 1e-9) {
        fail('content-floor', fgKey + ' on ' + bgKey + ' ' + ratio.toFixed(2) + ':1 < ' + Math.max(spec.contentFloor, spec.readingFloor));
      }
    });
  }

  // 5. Link band (accent marker read as inline link text on the page).
  if (spec.link && spec.link.band !== false) {
    const marker = parseOklch(cssOf(theme, '--accent-marker'));
    if (marker && bgCss) {
      const ratio = getContrastRatio(bgCss, cssOf(theme, '--accent-marker'));
      if (ratio < spec.readingFloor - 1e-9) fail('link-contrast', 'accent-marker ' + ratio.toFixed(2) + ':1 < ' + spec.readingFloor);
      if (marker.c < spec.link.chroma[0] - 1e-9 || marker.c > spec.link.chroma[1] + 1e-9) {
        fail('link-chroma', 'accent-marker C ' + marker.c + ' outside [' + spec.link.chroma[0] + ',' + spec.link.chroma[1] + ']');
      }
    }
  }

  // 6. Status colours: present, finite, and not neon.
  const statusL = spec.statusL[tone];
  ['--status-success', '--status-warning', '--status-danger'].forEach((key) => {
    const cur = ok(key);
    if (!cur) return;
    if (cur.c > spec.statusChromaMax + 1e-9) fail('status-neon', key + ' C ' + cur.c + ' > ' + spec.statusChromaMax);
    if (spec.statusL.light[1] - spec.statusL.light[0] < 0.99 && (cur.l < statusL[0] - 1e-9 || cur.l > statusL[1] + 1e-9)) {
      fail('status-lightness', key + ' L ' + cur.l + ' outside [' + statusL[0] + ',' + statusL[1] + ']');
    }
  });

  // 7. Creative texture: adjacent surfaces must not collapse into one slab.
  if (options.checkTexture && mode === 'creative') {
    for (let i = 1; i < ladder.length; i += 1) {
      if (!ladder[i] || !ladder[i - 1]) continue;
      const d = Math.abs(ladder[i].l - ladder[i - 1].l);
      const dh = Math.abs(((ladder[i].h - ladder[i - 1].h + 540) % 360) - 180);
      if (d < MIN_VISIBLE_DELTA_L && dh < 25) {
        fail('slab', SURFACE_ORDER[i] + ' indistinguishable from ' + SURFACE_ORDER[i - 1] + ' (dL ' + d.toFixed(3) + ', dH ' + dh.toFixed(1) + ')');
      }
    }
  }

  return { ok: violations.length === 0, tone, mode, violations };
}

export function formatViolations(result) {
  return result.violations.map((v) => v.rule + ': ' + v.detail).join('; ');
}

/**
 * Tone ladder with black/white anchors.
 * OKLCH L is perceptual luma, so there is no photographic "lift" in L: lift,
 * gain and gamma are read as the tone controls they are (black point, white
 * point, midtone gamma) and applied as tone-preserving bands anchored at the
 * black or white end of the ladder (dark: near-black surfaces, light: near-white
 * surfaces). The result is monotone non-decreasing in each input and never
 * inverts the ladder.
 */
export const TONE_LADDER = Object.freeze({
  darkTop: 0.34, // highest light surface L
  bright: 0.94, // highest ink L
  darkBase: 0.06, // lowest dark ink L
  lightBase: 0.85, // lowest light surface L
});

export function toneMap(l, { lift = 0.05, gain = 0.95, gamma = 1 } = {}) {
  const L = clamp(Number.isFinite(lift) ? lift : 0.05, 0, 0.2);
  const G = clamp(Number.isFinite(gain) ? gain : 0.95, 0.8, 1);
  const gm = clamp(Number.isFinite(gamma) ? gamma : 1, 0.5, 2);
  const v = clamp(l, 0, 1);
  if (v <= 0.5) return v * (1 - 2 * L) + 2 * L * Math.pow(v * 2, gm);
  return v * (1 - 2 * (1 - G)) + 2 * (1 - G) * (1 - Math.pow((1 - v) * 2, gm));
}

/**
 * Apply the tone controls (black point / white point / midtone gamma) to an
 * absolute L. ONE monotone map over the whole tone axis: the black point is
 * `lift`, the white point `gain`, and `gamma` bends the midtones. The map is
 * strictly non-decreasing, keeps [0,1] inside [0,1], and never inverts a ladder.
 */
export function applyTone(l, anchors = {}) {
  const L = clamp(Number.isFinite(anchors.lift) ? anchors.lift : 0.05, 0, 0.2);
  const G = clamp(Number.isFinite(anchors.gain) ? anchors.gain : 0.95, 0.8, 1);
  const gm = clamp(Number.isFinite(anchors.gamma) ? anchors.gamma : 1, 0.5, 2);
  const v = clamp(l, 0, 1);
  const shaped = Math.pow(v, gm);
  return clamp(L + (1 - L) * (1 - G * (1 - shaped)), 0, 1);
}

/** Generator seed helper: lift/gain replaced by tone anchors. */
export function toneSeed(seed = {}) {
  const anyLift = [seed.lift, seed.gain, seed.gamma].some((v) => Number.isFinite(v) && Math.abs(v - (v === seed.lift ? 0.05 : v === seed.gain ? 0.95 : 1)) > 1e-9);
  if (!anyLift) return seed;
  return {
    ...seed,
    toneLift: seed.lift != null ? seed.lift : 0.05,
    toneGain: seed.gain != null ? seed.gain : 0.95,
    toneGamma: seed.gamma != null ? seed.gamma : 1,
    lift: 0,
    gain: 1,
    gamma: 1,
  };
}

/**
 * @file tuner.js
 * Responsibility: Global OKLCH Tuner (Hue shift, Chroma gain, Lightness shift)
 * and all 8 colour after-effects (Contrast, Separation, Dehaze/dullness,
 * Vibrance, Warmth/temperature, Black point/lift, White point/gain, Gamma)
 * across the 6 token type scopes (`surface`, `text`, `action`, `border`, `accent`, `status`).
 *
 * Public contract:
 * - Exports `TUNER_DEFAULTS`, `TUNER_FX_KEYS`, `TUNER_IDS`, `applyThemeOffsets`,
 *   and `computeTunerProposal`.
 * - Invariant: All transforms are pure functions of a frozen `tunerBase`,
 *   preventing repeated drag accumulation/drift.
 * - Invariant: Locked tokens and coupled fill/marker pairs are respected.
 * - Invariant: `lockedSet` / `tunerScopes` may be Sets, deserialized arrays or
 *   omitted entirely; they are normalized on entry so no caller can trigger a
 *   `TypeError` on `.has()`.
 */

import { TOKENS, TOKEN_MAP, COUPLED_TOKENS, TUNER_ACCENT_TYPES } from './presets.js';
import { clamp, parseOklch, hexToOklch, gamutSafeCss } from './color-math.js';

export const TUNER_DEFAULTS = {
  'sh-hue': 0,
  'sh-chroma': 1,
  'sh-light': 0,
  'sh-fx-contrast': 1,
  'sh-fx-separation': 1,
  'sh-fx-dehaze': 0,
  'sh-fx-vibrance': 0,
  'sh-fx-warmth': 0,
  'sh-fx-lift': 0,
  'sh-fx-gain': 1,
  'sh-fx-gamma': 1,
};

export const TUNER_FX_KEYS = ['contrast', 'separation', 'dehaze', 'vibrance', 'warmth', 'lift', 'gain', 'gamma'];
export const TUNER_IDS = ['hue', 'chroma', 'light', ...TUNER_FX_KEYS.map((k) => 'fx-' + k)].map((k) => 'sh-' + k);

export function applyThemeOffsets(theme, hueShift, chromaGain, lightShift, fx = {}) {
  const source = theme && typeof theme === 'object' ? theme : {};
  const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
  const separation = clamp(num(fx.separation, 1), 0.5, 2);
  const vibrance = clamp(num(fx.vibrance, 0), -0.5, 1);
  const dehaze = clamp(num(fx.dehaze, 0), 0, 0.6);
  const contrast = clamp(num(fx.contrast, 1), 0.5, 1.8);
  const lift = clamp(num(fx.lift, 0), 0, 0.2);
  const gain = clamp(num(fx.gain, 1), 0.8, 1);
  const gamma = clamp(num(fx.gamma, 1), 0.5, 2);
  const warmth = clamp(num(fx.warmth, 0), -30, 30);

  const out = {};
  for (const [key, value] of Object.entries(source)) {
    const ok = parseOklch(value) || (typeof value === 'string' && value.startsWith('#') ? hexToOklch(value) : null);
    if (!ok) {
      out[key] = value;
      continue;
    }
    let l = clamp(ok.l + lightShift, 0, 1);
    let c = clamp(ok.c * chromaGain, 0, 0.4);
    let h = (((ok.h + hueShift) % 360) + 360) % 360;

    if (separation !== 1) {
      const accent = TUNER_ACCENT_TYPES.has((TOKEN_MAP[key] || {}).type);
      c = accent ? clamp(c * separation, 0, 0.4) : clamp(c / separation, 0, 0.4);
    }
    if (vibrance !== 0) {
      c = clamp(c + vibrance * 0.18 * Math.pow(1 - c / 0.4, 2), 0, 0.4);
    }
    if (dehaze !== 0) {
      c = clamp(c * (1 - dehaze), 0, 0.4);
      l = clamp(0.6 + (l - 0.6) * (1 - 0.5 * dehaze), 0, 1);
    }
    if (contrast !== 1) {
      l = clamp(0.6 + (l - 0.6) * contrast, 0, 1);
    }
    if (lift !== 0 || gain !== 1 || gamma !== 1) {
      l = clamp(lift + (gain - lift) * Math.pow(l, 1 / gamma), 0, 1);
    }
    if (warmth !== 0) {
      h = (((h + warmth * 0.75) % 360) + 360) % 360;
    }

    out[key] = gamutSafeCss(l, c, h);
  }
  return out;
}

export function computeTunerProposal(base, sliderValues, lockedSet, tunerScopes) {
  const source = base && typeof base === 'object' ? base : {};
  const sliders = sliderValues && typeof sliderValues === 'object' ? sliderValues : {};
  const locked = lockedSet instanceof Set ? lockedSet : new Set(Array.isArray(lockedSet) ? lockedSet : []);
  const scopes = tunerScopes instanceof Set ? tunerScopes : new Set(Array.isArray(tunerScopes) ? tunerScopes : []);
  const fx = {};
  TUNER_FX_KEYS.forEach((k) => {
    fx[k] = Number(sliders['sh-fx-' + k] ?? TUNER_DEFAULTS['sh-fx-' + k]);
  });
  const proposed = applyThemeOffsets(
    source,
    Number(sliders['sh-hue'] ?? 0),
    Number(sliders['sh-chroma'] ?? 1),
    Number(sliders['sh-light'] ?? 0),
    fx,
  );
  const next = { ...source };
  const allowed = (t) => {
    if (locked.has(t.key)) return false;
    if (scopes.has(t.type)) return true;
    const mate = COUPLED_TOKENS[t.key];
    return !!mate && !locked.has(mate) && scopes.has((TOKEN_MAP[mate] || {}).type);
  };
  TOKENS.forEach((t) => {
    if (!allowed(t)) return;
    if (t.key in proposed) next[t.key] = proposed[t.key];
  });
  return next;
}

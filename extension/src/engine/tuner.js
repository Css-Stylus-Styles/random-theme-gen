/**
 * @file tuner.js
 * Responsibility: whole-theme tuning entry point. The maths live in
 * `color-adjust.js` — the single pipeline shared with selective Fine-Tune — so
 * this module is only the scope/lock-aware wrapper plus the legacy slider id
 * tables that older callers still import.
 *
 * Public contract:
 * - Exports `TUNER_DEFAULTS`, `TUNER_FX_KEYS`, `TUNER_IDS`, `applyThemeOffsets`,
 *   `computeTunerProposal`.
 * - Invariant: All transforms are pure functions of a frozen base, preventing
 *   repeated drag accumulation/drift.
 * - Invariant: Locked tokens and coupled fill/marker pairs are respected.
 * - Invariant: `lockedSet` / `tunerScopes` may be Sets, deserialized arrays or
 *   omitted entirely; they are normalized on entry so no caller can trigger a
 *   `TypeError` on `.has()`.
 */

import { TOKENS, TOKEN_MAP, COUPLED_TOKENS } from './presets.js';
import { ADJUST_DEFAULTS, applyUnifiedAdjustments } from './color-adjust.js';

/**
 * Legacy per-slider defaults, keyed by the historical `sh-*` element ids. The
 * studio now drives every adjustment from one shared control set (`adj-*`), but
 * these ids are still part of the public surface (saved prefs, tests, older
 * callers), so they stay exported and neutral.
 */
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

/**
 * Apply the unified adjustments to a whole theme.
 *
 * Kept as a thin adapter so every existing caller (and every saved theme that
 * was produced by the old tuner) goes through exactly the same maths as
 * Fine-Tune: adaptive contrast pivot, two-axis separation, honest dehaze.
 */
export function applyThemeOffsets(theme, hueShift, chromaGain, lightShift, fx = {}) {
  const source = theme && typeof theme === 'object' ? theme : {};
  return applyUnifiedAdjustments(source, {
    ...ADJUST_DEFAULTS,
    ...fx,
    hueShift,
    chromaGain,
    lightShift,
  });
}

/** Scope- and lock-aware proposal over the 17 canonical engine tokens. */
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

/**
 * @file resolver.js
 * Responsibility: Token Link Map resolution (`auto`, `link:<token>`, `none`,
 * `transparent`), border cohesion (`coerceBorderCohesion`), Smart Contrast WCAG
 * guardrail (`enforceThemeContrast`), `shuffleWithin` role-band permutation, and
 * `autonomousValueFor` recovery when unlinking.
 *
 * Public contract:
 * - Exports `linkModeFor`, `coerceBorderCohesion`, `resolveLinks`, `resolveTheme`,
 *   `valueOwner`, `nudgeLightness`, `contrastDeficit`, `enforceThemeContrast`,
 *   `autonomousValueFor`, `shuffleWithinTheme`.
 * - Invariant: Locks ALWAYS win over links, border cohesion, and contrast adjustments.
 * - Invariant: Exported functions never throw on omitted/deserialized `ctx` inputs;
 *   `lockedTokens` (a `Set`) and `tokenLinks` (a plain object) are normalized on entry.
 */

import { TOKENS, TOKEN_MAP, BORDER_KEYS, COUPLED_TOKENS, CONTRAST_PAIRS, TUNER_ACCENT_TYPES } from './presets.js';
import { clamp, parseOklch, getContrastRatio, gamutSafeCss } from './color-math.js';
import { generateCohesiveTheme, SHUFFLE_BANDS } from './generator.js';

/**
 * Accept a `Set`, an array (e.g. a theme restored from JSON backup/history), or
 * nothing at all, and always return a usable `Set`.
 */
const asSet = (v) => (v instanceof Set ? v : new Set(Array.isArray(v) ? v : []));

/** Accept a token-link map or fall back to an empty map. */
const asLinks = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * Normalize an engine `ctx` bag. Call sites routinely pass a partial context
 * (`{ currentParams }`) because they only need one behaviour; without this every
 * `lockedTokens.has(...)` downstream would throw `TypeError`.
 */
function normalizeCtx(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  return {
    ...c,
    lockedTokens: asSet(c.lockedTokens),
    tokenLinks: asLinks(c.tokenLinks),
    shuffleMode: c.shuffleMode || 'full',
    currentParams: c.currentParams && typeof c.currentParams === 'object' ? c.currentParams : {},
  };
}

export function linkModeFor(tokenLinks, key) {
  const l = tokenLinks && tokenLinks[key];
  return l && l.mode ? l.mode : 'auto';
}

export function coerceBorderCohesion(theme, ctx) {
  const {
    lockedTokens,
    tokenLinks,
    shuffleMode,
    cohesionSig,
    currentParams,
    preserveBorders = false,
  } = normalizeCtx(ctx);
  const surface = parseOklch(theme['--surface-1']) || parseOklch(theme['--app-bg']);
  if (!surface) return { theme, cohesionSig };
  const mode = surface.l >= 0.5 ? 'light' : 'dark';
  const sig = [surface.l, surface.c, surface.h, mode].map((v) => Number(v).toFixed(3)).join('|');
  if (preserveBorders || shuffleMode === 'creative' || surface.c >= 0.045) {
    return { theme, cohesionSig: sig };
  }
  if (cohesionSig === sig) return { theme, cohesionSig: sig };

  const fill = parseOklch(theme['--primary-fill']);
  const pastel =
    !!fill &&
    ((mode === 'light' && fill.l >= 0.7 && surface.l >= 0.86) ||
      (mode === 'dark' && fill.l >= 0.74 && fill.c <= 0.13 && surface.l <= 0.32));

  const generated = generateCohesiveTheme({
    ...currentParams,
    hue: surface.h,
    temperature: 0,
    mode,
    ...(pastel ? { pastel: true, pastelTone: mode } : {}),
  });

  const out = { ...theme };
  BORDER_KEYS.forEach((k) => {
    if (lockedTokens.has(k)) return;
    if (linkModeFor(tokenLinks, k) !== 'auto') return;
    out[k] = generated[k];
  });
  return { theme: out, cohesionSig: sig };
}

export function resolveLinks(theme, lockedTokens, tokenLinks) {
  const locked = asSet(lockedTokens);
  const links = asLinks(tokenLinks);
  const out = { ...(theme || {}) };
  const keys = TOKENS.map((t) => t.key);
  for (let pass = 0; pass <= keys.length; pass++) {
    let changed = false;
    keys.forEach((k) => {
      if (locked.has(k)) return;
      const link = links[k];
      if (!link || link.mode === 'auto') return;
      if (link.mode === 'link') {
        if (link.source && out[link.source] !== undefined && out[k] !== out[link.source]) {
          out[k] = out[link.source];
          changed = true;
        }
      } else if (out[k] !== 'transparent') {
        out[k] = 'transparent';
        changed = true;
      }
    });
    if (!changed) break;
  }
  return out;
}

export function resolveTheme(theme, ctx) {
  const normalized = normalizeCtx(ctx);
  const linked = resolveLinks(theme, normalized.lockedTokens, normalized.tokenLinks);
  return coerceBorderCohesion(linked, normalized);
}

export function valueOwner(tokenLinks, key) {
  let cur = key;
  const seen = new Set([cur]);
  for (;;) {
    const link = tokenLinks && tokenLinks[cur];
    const src = link && link.mode === 'link' ? link.source : null;
    if (!src || !TOKEN_MAP[src] || seen.has(src)) return cur;
    seen.add(src);
    cur = src;
  }
}

export function nudgeLightness(theme, key, delta, ctx) {
  const { lockedTokens, shuffleMode, creativeRules } = normalizeCtx(ctx);
  if (lockedTokens.has(key)) return false;
  const ok = parseOklch(theme[key]);
  if (!ok) return false;
  theme[key] = gamutSafeCss(clamp(ok.l + delta, 0, 1), ok.c, ok.h);
  const coupled = !(shuffleMode === 'creative' && creativeRules && creativeRules.splitHues);
  const mate = coupled ? COUPLED_TOKENS[key] : null;
  if (mate && !lockedTokens.has(mate)) {
    const mok = parseOklch(theme[mate]);
    if (mok) theme[mate] = gamutSafeCss(clamp(mok.l + delta, 0, 1), mok.c, mok.h);
  }
  return true;
}

export function contrastDeficit(theme, minRatio = 4.5) {
  if (minRatio <= 0) return 0;
  let sum = 0;
  for (const [bgKey, fgKey] of CONTRAST_PAIRS) {
    if (!parseOklch(theme[bgKey]) || !parseOklch(theme[fgKey])) continue;
    sum += Math.max(0, minRatio - getContrastRatio(theme[bgKey], theme[fgKey]));
  }
  return sum;
}

export function enforceThemeContrast(theme, minRatio, ctx) {
  const normalized = normalizeCtx(ctx);
  const out = { ...(theme || {}) };
  if (!(minRatio > 0)) return out;
  for (const STEP of [0.05, 0.025, 0.0125, 0.00625, 0.003, 0.0015, 0.001]) {
    for (let pass = 0; pass < 60; pass++) {
      const before = contrastDeficit(out, minRatio);
      if (before <= 1e-6) return out;
      const owners = new Set();
      for (const [bgKey, fgKey] of CONTRAST_PAIRS) {
        if (!parseOklch(out[bgKey]) || !parseOklch(out[fgKey])) continue;
        if (getContrastRatio(out[bgKey], out[fgKey]) >= minRatio) continue;
        owners.add(valueOwner(normalized.tokenLinks, fgKey));
        owners.add(valueOwner(normalized.tokenLinks, bgKey));
      }
      let best = null;
      for (const key of owners) {
        if (normalized.lockedTokens.has(key)) continue;
        for (const d of [-STEP, STEP]) {
          const trial = { ...out };
          if (!nudgeLightness(trial, key, d, normalized)) continue;
          const resolved = resolveLinks(trial, normalized.lockedTokens, normalized.tokenLinks);
          const deficit = contrastDeficit(resolved, minRatio);
          if (!best || deficit < best.deficit - 1e-6) best = { deficit, resolved };
        }
      }
      if (!best) break;
      Object.assign(out, best.resolved);
    }
  }
  return out;
}

export function autonomousValueFor(key, theme, currentParams) {
  const base = theme && typeof theme === 'object' ? theme : {};
  const params = currentParams && typeof currentParams === 'object' ? currentParams : {};
  const generated = generateCohesiveTheme(params);
  if (key === '--accent-marker') return base['--primary-fill'] || generated[key];
  const surface = parseOklch(base['--surface-1']) || parseOklch(base['--app-bg']);
  const accentish = TUNER_ACCENT_TYPES.has((TOKEN_MAP[key] || {}).type);
  const anchor = accentish ? parseOklch(base['--primary-fill']) || surface : surface;
  if (!anchor) return generated[key] || base[key];
  const own = generateCohesiveTheme({
    ...params,
    hue: anchor.h,
    temperature: 0,
    harmony: accentish ? 'monochromatic' : params.harmony,
    mode: anchor.l >= 0.5 ? 'light' : 'dark',
  });
  return own[key] || generated[key] || base[key];
}

export function shuffleWithinTheme(pre, lockedTokens, tokenLinks, floor) {
  const locked = asSet(lockedTokens);
  const links = asLinks(tokenLinks);
  const contrastFloor = Number(floor) > 0 ? Number(floor) : 0;
  const theme = pre && typeof pre === 'object' ? pre : {};
  const unitKeys = (u) => (Array.isArray(u) ? u : [u]);
  const eligible = (band) =>
    band.filter((u) => unitKeys(u).every((k) => !locked.has(k) && !links[k]));

  const candidate = () => {
    const next = { ...theme };
    SHUFFLE_BANDS.forEach((band) => {
      const units = eligible(band);
      const values = units.map((u) => theme[unitKeys(u)[0]]);
      for (let i = values.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = values[i];
        values[i] = values[j];
        values[j] = tmp;
      }
      units.forEach((u, i) =>
        unitKeys(u).forEach((k) => {
          next[k] = values[i];
        }),
      );
    });
    return next;
  };

  const deficitOf = (trial) => contrastDeficit(resolveLinks(trial, locked, links), contrastFloor);
  const baseline = deficitOf(theme);
  let next = null;
  let best = null;
  let bestDeficit = Infinity;

  for (let attempt = 0; attempt < 120 && !next; attempt++) {
    const trial = candidate();
    const d = deficitOf(trial);
    if (d < bestDeficit && Object.keys(trial).some((k) => trial[k] !== theme[k])) {
      best = trial;
      bestDeficit = d;
    }
    if (d <= 1e-6) next = trial;
  }

  if (!next) {
    search: for (const band of SHUFFLE_BANDS) {
      const units = eligible(band);
      for (let i = 0; i < units.length; i++) {
        for (let j = i + 1; j < units.length; j++) {
          const a = unitKeys(units[i]);
          const b = unitKeys(units[j]);
          const trial = { ...theme };
          a.forEach((k) => {
            trial[k] = theme[b[0]];
          });
          b.forEach((k) => {
            trial[k] = theme[a[0]];
          });
          const d = deficitOf(trial);
          if (d < bestDeficit) {
            best = trial;
            bestDeficit = d;
          }
          if (d <= 1e-6) {
            next = trial;
            break search;
          }
        }
      }
    }
  }

  let degraded = false;
  if (!next && best && bestDeficit <= baseline + 1e-6) {
    next = best;
    degraded = true;
  }
  return { next, degraded };
}

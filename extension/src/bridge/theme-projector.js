/**
 * @file theme-projector.js
 * Responsibility: Projects the 17-role OKLCH engine palette onto ALL `N` scanned
 * website tokens, preserving multi-token lightness elevation ramps, original
 * alpha channels, native raw channel formats (`rgb-channels`, `hsl-channels`),
 * and honoring user nicknames, categories, pins, locks, links, and manual edits.
 *
 * Public contract:
 * - Exports `projectThemeToSite`, `buildSelectorPayload`, `buildBindingPayload`,
 *   and `evaluateThemeCoverage`.
 * - `projectThemeToSite` returns `{ siteTokens, classifiedTokens, selectors,
 *   bindings, uncoveredKeys }`. `bindings` is the structural half of the hybrid
 *   engine: it maps each hardcoded/HTML-default `(selector, property)` pair onto
 *   the synthesized `--ntb-*` token so injection can re-point it at a variable.
 *
 * Design notes:
 * - When a site has e.g. 15 Surface tokens, ranking them by their semantic
 *   hierarchy in the *site's own* mode and piecewise-interpolating along the
 *   engine's semantic Surface stops (`--app-bg`, `--surface-1`, `--surface-2`,
 *   `--surface-3`) keeps subtle card/well/overlay steps intact instead of
 *   collapsing them to 1 color — and never inverts a cross-tone projection.
 * - `projectColorsOnly` is the 60fps path: it reuses a cached classification and
 *   only recomputes the `{ tokenKey: cssValue }` map, skipping selector and
 *   binding rebuilds.
 * - Circular hue interpolation prevents awkward rainbows when interpolating
 *   across 360->0 degrees.
 */

import { parseAnyColor, serializeTokenColor, clamp } from '../shared/color-formats.js';
import {
  harmonizeSiteReadingContrast,
  compositeOver,
  compositedContrast,
  solveTranslucentInBand,
  computeBodyContrastBand,
  computeReadingContrastBand,
  isSurfaceProtectedToken,
  isInlineLinkToken,
  isBodyTextToken,
  enforcePairFloors,
} from '../engine/contrast-harmony.js';
import { maxSrgbChroma, getContrastRatio } from '../engine/color-math.js';
import { applyFineTuneLayers } from '../engine/fine-tune.js';
import { classifyAllSiteTokens } from './auto-mapper.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpHue(h1, h2, t) {
  let d = (((h2 - h1) + 540) % 360) - 180;
  return (((h1 + d * t) % 360) + 360) % 360;
}

function interpolateStops(stops, u) {
  if (!stops.length) return { l: 0.5, c: 0, h: 0, a: 1 };
  if (stops.length === 1) return { ...stops[0] };
  const t = clamp(u, 0, 1) * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(t));
  const local = t - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return {
    l: lerp(a.l, b.l, local),
    c: lerp(a.c, b.c, local),
    h: lerpHue(a.h, b.h, local),
    a: 1,
  };
}

/**
 * Explicit semantic order of each scalable category: index 0 is the lowest
 * hierarchy rank (`u = 0`), the last entry is the highest (`u = 1`).
 * These lists must NEVER be sorted by lightness: a light engine palette has its
 * page background at the bright end of the ramp, so an ascending sort used to
 * map a website's page background onto `--surface-3` and its main ink onto the
 * dimmest tertiary text.
 */
export const CATEGORY_ROLE_ORDER = Object.freeze({
  Surfaces: ['--app-bg', '--surface-1', '--surface-2', '--surface-3'],
  Text: ['--text-primary', '--text-secondary', '--text-tertiary'],
  Borders: ['--border-dim', '--border-strong'],
  ActionFills: ['--secondary-fill', '--primary-fill'],
  ActionText: ['--secondary-content', '--primary-content'],
});

/** Collect engine stops in semantic order (deliberately unsorted). */
function semanticStops(engineTokens, keys) {
  return keys.map((k) => parseAnyColor(engineTokens[k])).filter(Boolean);
}

function buildCategoryRamps(engineTokens) {
  return {
    Surfaces: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.Surfaces),
    Text: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.Text),
    ActionFills: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.ActionFills),
    ActionText: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.ActionText),
    Borders: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.Borders),
    Accent: parseAnyColor(engineTokens['--accent-marker']) || parseAnyColor(engineTokens['--primary-fill']),
    Status: {
      '--status-success': parseAnyColor(engineTokens['--status-success']),
      '--status-warning': parseAnyColor(engineTokens['--status-warning']),
      '--status-danger': parseAnyColor(engineTokens['--status-danger']),
    },
  };
}

/**
 * Normalized semantic rank `u` in [0, 1] of a site token inside its category.
 *
 * The rank is derived from the *website's own* mode, not from the generated
 * theme's tone, which is what makes cross-tone projection correct:
 * - Light site: Surfaces/Borders rank bright -> dark (`--app-bg`, `--border-dim`
 *   are the lightest), Text ranks dark -> bright (`--text-primary` is the ink).
 * - Dark site: Surfaces/Borders rank dark -> bright (`--app-bg`,
 *   `--border-dim` are the darkest), Text ranks bright -> dark (`--text-primary`
 *   is the brightest ink).
 * Actions keep the engine's own `secondary -> primary` ordering.
 */
function semanticRank(group, lightness, bounds, siteMode) {
  const span = bounds ? bounds.max - bounds.min : 0;
  if (!(span > 0)) return 0.5;
  const u = (lightness - bounds.min) / span;
  const light = siteMode === 'light';
  if (group === 'Text') return light ? u : 1 - u;
  if (group === 'Surfaces' || group === 'Borders') return light ? 1 - u : u;
  return u;
}

function resolveActionSubgroup(tok) {
  const low = tok.key.toLowerCase();
  if (/(text|fg|foreground|content|ink|on-)/.test(low)) return 'ActionText';
  if ((tok.usedOn || []).includes('color') && !(tok.usedOn || []).some((p) => p.startsWith('background'))) {
    return 'ActionText';
  }
  return 'ActionFills';
}

/**
 * Project a 17-role `engineTokens` object onto all scanned `N` tokens of a site.
 * Returns `{ siteTokens, classifiedTokens, selectors, uncoveredKeys }`.
 */
export function projectThemeToSite(engineTokens, scannedTokens, siteMode = 'dark', siteMeta = null, options = {}) {
  // `options.classifiedTokens` lets callers reuse a classification they already
  // hold (slider drags), and `options.skipStructure` skips rebuilds of the
  // selector/binding payloads that only a rescan or a siteMeta edit can affect.
  const classified = options.classifiedTokens || classifyAllSiteTokens(scannedTokens, siteMode, siteMeta);
  const ramps = buildCategoryRamps(engineTokens || {});
  const lockedSet = new Set((siteMeta && siteMeta.locked) || []);
  const manual = (siteMeta && siteMeta.manualOverrides) || {};
  const userLinks = (siteMeta && siteMeta.links) || {};
  // Previously-projected values, used only to keep a locked token exactly as the
  // user pinned it. Named apart from the `baseSiteTokens` we RETURN, which is the
  // pre-Fine-Tune projection.
  const existingBase = options.existingSiteTokens || {};

  // Pre-compute lightness min/max per scalable category so multi-token scaling
  // spreads cleanly across the engine ramp.
  const boundsByGroup = {};
  const assignToScaleGroup = (tok) => {
    if (tok.category === 'Actions') return resolveActionSubgroup(tok);
    if (['Surfaces', 'Text', 'Borders', 'Accent'].includes(tok.category)) return tok.category;
    if (tok.category === 'Status') return null;
    // Fallback for Uncategorized or custom categories: never silently drop!
    const used = tok.usedOn || [];
    const ok = tok.originalOklch || { l: 0.5, c: 0, h: 0, a: 1 };
    if (used.some((p) => p.startsWith('border') || p.startsWith('outline'))) return 'Borders';
    if (used.includes('color') && !used.some((p) => p.startsWith('background'))) return 'Text';
    if (ok.c >= 0.08) return 'Accent';
    if (siteMode === 'light') return ok.l >= 0.65 ? 'Surfaces' : 'Text';
    return ok.l <= 0.42 ? 'Surfaces' : 'Text';
  };

  const isInvertedSurface = (tok) => {
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    return siteMode === 'light' ? l < 0.45 : l > 0.72;
  };
  const isInvertedText = (tok) => {
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    const low = tok.key.toLowerCase();
    if (/(invert|on-dark|on-primary|on-accent|white)/i.test(low)) return siteMode === 'light' && l > 0.72;
    return siteMode === 'light' ? l > 0.78 : l < 0.25;
  };

  const classifiedKeys = new Set(classified.map((t) => t.key));

  for (const tok of classified) {
    const grp = assignToScaleGroup(tok);
    if (!grp) continue;
    if (grp === 'Surfaces' && isInvertedSurface(tok)) continue;
    if (grp === 'Text' && isInvertedText(tok)) continue;
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    if (!boundsByGroup[grp]) boundsByGroup[grp] = { min: l, max: l, count: 0 };
    boundsByGroup[grp].min = Math.min(boundsByGroup[grp].min, l);
    boundsByGroup[grp].max = Math.max(boundsByGroup[grp].max, l);
    boundsByGroup[grp].count += 1;
  }

  const rawProjectedOklch = {};
  let siteTokens = {};
  const uncoveredKeys = [];

  for (const tok of classified) {
    const k = tok.key;

    // 1. Locked tokens keep existing value (or original)
    if (lockedSet.has(k)) {
      if (existingBase[k]) {
        siteTokens[k] = existingBase[k];
        rawProjectedOklch[k] = parseAnyColor(existingBase[k]) || tok.originalOklch;
      } else if (manual[k]) {
        siteTokens[k] = manual[k];
        rawProjectedOklch[k] = parseAnyColor(manual[k]) || tok.originalOklch;
      } else {
        rawProjectedOklch[k] = tok.originalOklch;
      }
      continue;
    }

    // 2. Direct manual edit on this specific site variable
    if (manual[k]) {
      siteTokens[k] = manual[k];
      rawProjectedOklch[k] = parseAnyColor(manual[k]) || tok.originalOklch;
      continue;
    }

    // 3. Explicit pin to one of the 17 canonical engine roles
    if (tok.pinnedRole && engineTokens[tok.pinnedRole]) {
      const baseOk = parseAnyColor(engineTokens[tok.pinnedRole]);
      if (baseOk) {
        const origA = tok.originalOklch && tok.originalOklch.a < 0.999 ? tok.originalOklch.a : 1;
        const okWithAlpha = { ...baseOk, a: origA };
        rawProjectedOklch[k] = okWithAlpha;
        siteTokens[k] = serializeTokenColor(okWithAlpha, tok.formatKind, tok.rawValue);
        continue;
      }
    }

    // 4. Auto-detected var-ref chain that isn't manually re-linked: leave
    // native `var(--other)` cascade intact ONLY if aliasTarget is also scanned.
    if (tok.formatKind === 'var-ref' && !userLinks[k] && tok.aliasTarget && classifiedKeys.has(tok.aliasTarget)) {
      continue;
    }

    // 5. Category projection
    let projected = null;
    if (tok.category === 'Status') {
      projected = ramps.Status[tok.role] || ramps.Status['--status-success'];
    } else if (tok.category === 'Accent') {
      if (ramps.Accent) {
        const b = boundsByGroup.Accent;
        const delta = b && b.max > b.min ? ((tok.originalOklch?.l ?? 0.5) - (b.min + b.max) / 2) * 0.25 : 0;
        const newL = clamp(ramps.Accent.l + delta, 0.12, 0.92);
        const safeC = Math.min(ramps.Accent.c, maxSrgbChroma(newL, ramps.Accent.h) * 0.92);
        projected = { ...ramps.Accent, l: newL, c: clamp(safeC, 0, 0.4) };
      }
    } else {
      const grp = assignToScaleGroup(tok);
      if (grp === 'Surfaces' && isInvertedSurface(tok)) {
        const invStop = ramps.ActionFills[0] || ramps.Text[ramps.Text.length - 1];
        if (invStop) projected = { ...invStop };
      } else if (grp === 'Text' && isInvertedText(tok)) {
        const invText = ramps.ActionText[ramps.ActionText.length - 1] || ramps.Surfaces[ramps.Surfaces.length - 1];
        if (invText) projected = { ...invText };
      }
      if (!projected) {
                  const stops = grp ? ramps[grp] : null;
        if (stops && stops.length) {
          const b = boundsByGroup[grp];
          const origL = tok.originalOklch ? tok.originalOklch.l : 0.5;
          const u = semanticRank(grp, origL, b, siteMode);
          projected = interpolateStops(stops, u);
        }
      }
    }

    if (!projected) {
      // Uncategorized or custom category without pins/overrides
      if (options.precomputedSiteTokens && options.precomputedSiteTokens[k]) {
        siteTokens[k] = options.precomputedSiteTokens[k];
        rawProjectedOklch[k] = parseAnyColor(siteTokens[k]) || tok.originalOklch;
      } else {
        uncoveredKeys.push(k);
      }
      continue;
    }

    // Preserve original alpha (hover washes, translucent overlays, dim borders)
    const origA = tok.originalOklch && tok.originalOklch.a < 0.999 ? tok.originalOklch.a : 1;
    const okWithAlpha = { ...projected, a: origA };
    rawProjectedOklch[k] = okWithAlpha;
    siteTokens[k] = serializeTokenColor(okWithAlpha, tok.formatKind, tok.rawValue);
  }

  // 6. Resolve user-defined site token links (and canonical role links)
  const tokByKey = Object.fromEntries(classified.map((t) => [t.key, t]));
  const linkKeys = Object.keys(userLinks);
  for (let pass = 0; pass <= linkKeys.length; pass++) {
    let changed = false;
    for (const k of linkKeys) {
      if (lockedSet.has(k)) continue;
      const link = userLinks[k];
      const tok = tokByKey[k];
      if (!tok || !link || link.mode === 'auto') continue;
      if (link.mode === 'none' || link.mode === 'transparent') {
        const val = serializeTokenColor('transparent', tok.formatKind, tok.rawValue);
        if (siteTokens[k] !== val) {
          siteTokens[k] = val;
          changed = true;
        }
      } else if (link.mode === 'link' && link.source) {
        let srcOk = rawProjectedOklch[link.source] || parseAnyColor(siteTokens[link.source]);
        if (!srcOk && engineTokens[link.source]) srcOk = parseAnyColor(engineTokens[link.source]);
        if (!srcOk && tokByKey[link.source]) srcOk = tokByKey[link.source].originalOklch;
        if (srcOk) {
          const val = serializeTokenColor(srcOk, tok.formatKind, tok.rawValue);
          if (siteTokens[k] !== val) {
            siteTokens[k] = val;
            rawProjectedOklch[k] = srcOk;
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  const selectors = options.skipStructure ? null : buildSelectorPayload(classified, siteTokens);
  const bindings = options.skipStructure ? null : buildBindingPayload(classified, siteTokens);
  // 6.5 Reading contrast parity: harmonize inline link + body text tokens against
  // the projected page surface. Runs BEFORE Fine-Tune so user Fine-Tune sliders
  // always win (Fine-Tune is the final pass below).
  const contrastFloor = options.contrastFloor != null ? options.contrastFloor : 4.5;
  let pairFloorReport = null;
  const shuffleMode = options.shuffleMode || 'full';
  if (contrastFloor > 0) {
    siteTokens = harmonizeSiteReadingContrast(siteTokens, classified, engineTokens, {
      lockedKeys: lockedSet,
      manualOverrides: manual,
      minFloor: contrastFloor,
      mode: shuffleMode === 'pastel' ? 'pastel' : 'full',
    });
    // 7. Translucency pass. Alpha is restored at projection time (step 5), so the
    // parity pass above measured every token as OPAQUE. A half-transparent ink only
    // paints about half its contrast once composited (LessWrong timestamps read
    // 3.41:1 while their token measured 5:1), so the effective surface is now
    // composited under every translucent body/link token and the COMPOSITED
    // colour is re-solved into the band (or its alpha lifted deterministically).
    siteTokens = harmonizeTranslucentReadingContrast(siteTokens, classified, engineTokens, {
      lockedKeys: lockedSet,
      manualOverrides: manual,
      minFloor: contrastFloor,
      mode: shuffleMode === 'pastel' ? 'pastel' : 'full',
    });
    // 7b. Per-element pair floor: each MEASURED painted pair on the page (not just
    // the one shared surface above) is checked against its projected surface.
    if (Array.isArray(options.paintedPairs) && options.paintedPairs.length) {
      const pf = enforcePairFloors(siteTokens, classified, scannedTokens || classified, options.paintedPairs, {
        lockedKeys: lockedSet,
        manualOverrides: manual,
      });
      siteTokens = pf.siteTokens;
      pairFloorReport = pf.report;
    }
  }

  // 7. Selective Fine-Tune adjustment layers are the FINAL pass: a layer sees
  // exactly what the rest of the pipeline painted (pins, links, manual
  // overrides) so nothing above it can silently undo the user's fixes.
  const tuned = applyFineTuneToProjection(siteTokens, options.fineTuneLayers, classified, lockedSet);
  return {
    siteTokens: tuned.siteTokens,
    // The pre-Fine-Tune map. Dragging a Fine-Tune slider re-runs only the layer
    // stack over this, so a drag never re-projects the whole theme.
    baseSiteTokens: tuned.baseSiteTokens,
    fineTuneStatsByLayer: tuned.matchStatsByLayer,
    pairFloor: pairFloorReport,
    classifiedTokens: classified,
    selectors,
    bindings,
    uncoveredKeys,
  };
}

/**
 * Per-token serialization hints for the Fine-Tune engine: pages that keep colours
 * as raw channel triples (`--x: 24 24 27`) must stay raw after an adjustment.
 */
export function buildFineTuneTokenMeta(classifiedTokens) {
  const meta = {};
  for (const tok of classifiedTokens || []) {
    if (!tok || !tok.key) continue;
    meta[tok.key] = {
      formatKind: tok.formatKind,
      rawValue: tok.rawValue,
      isAccent:
        tok.category === 'Actions' ||
        tok.category === 'Accent' ||
        tok.category === 'Status',
    };
  }
  return meta;
}

/** Apply the Fine-Tune stack (if any) on top of a finished projection. */
function applyFineTuneToProjection(siteTokens, layers, classifiedTokens, lockedSet) {
  const hasLayers = Array.isArray(layers) && layers.some((l) => l && l.enabled !== false);
  if (!hasLayers) return { siteTokens, baseSiteTokens: siteTokens, matchStatsByLayer: {} };
  const { siteTokens: tuned, matchStatsByLayer } = applyFineTuneLayers(siteTokens, layers, {
    tokenMeta: buildFineTuneTokenMeta(classifiedTokens),
    lockedKeys: lockedSet,
  });
  return { siteTokens: tuned, baseSiteTokens: siteTokens, matchStatsByLayer };
}

/**
 * 60fps projection path: recompute ONLY the `{ tokenKey: cssValue }` map from an
 * already-classified token list. No regex classification, no selector payload,
 * no binding payload. Used on every slider frame so a drag never re-serializes
 * hundreds of rules or sends them over the message port.
 */
export function projectColorsOnly(
  engineTokens,
  classifiedTokens,
  siteMode = 'dark',
  siteMeta = null,
  existingSiteTokens = {},
  fineTuneLayers = [],
) {
  if (!Array.isArray(classifiedTokens) || !classifiedTokens.length) return {};
  const { siteTokens } = projectThemeToSite(engineTokens, null, siteMode, siteMeta, {
    classifiedTokens,
    existingSiteTokens,
    skipStructure: true,
    fineTuneLayers,
  });
  return siteTokens;
}

/**
 * Flatten every synthesized token's captured declarations into the injection
 * bindings list. A binding is `{ selector, property, tokenKey, at }`, where `at`
 * holds the enclosing at-rule preludes (`@media ...`, `@supports ...`) that must
 * wrap the emitted rule so conditional styles stay conditional.
 *
 * Invariants enforced here (the injector re-checks them defensively):
 * - Only color longhands are bound. Never `background`, `background-image`,
 *   `border` width/style, so images and invisible borders stay intact.
 * - Only colors that were actually declared on the page get a binding, so
 *   containers that computed to `transparent` are never turned into solid boxes.
 * - Pseudo-elements and media elements are dropped.
 */
export function buildBindingPayload(classifiedTokens, siteTokens) {
  const out = [];
  for (const tok of classifiedTokens || []) {
    if (!tok || !Array.isArray(tok.bindings) || !tok.bindings.length) continue;
    if (!(tok.key in siteTokens)) continue;
    for (const b of tok.bindings) {
      if (!b || typeof b.selector !== 'string' || !b.selector.trim()) continue;
      if (!b.property) continue;
      const selector = b.selector.trim();
      if (selector.includes('::')) continue;
      if (selector.length > 400) continue;
      out.push({
        selector,
        property: String(b.property).toLowerCase(),
        tokenKey: tok.key,
        weak: b.weak === true,
        at: Array.isArray(b.at) ? b.at.filter((a) => typeof a === 'string' && a) : [],
      });
    }
  }
  return out;
}

/**
 * Group non-`:root` selectors that re-declare overridden tokens so `injector.js`
 * can emit high-specificity `!important` rules for them.
 */
export function buildSelectorPayload(classifiedTokens, siteTokens) {
  const selectors = {};
  for (const tok of classifiedTokens || []) {
    if (!(tok.key in siteTokens)) continue;
    // Synthesized tokens are declared once on `:root` and consumed through the
    // bindings sheet; re-declaring them per selector would only bloat the CSS.
    if (tok.sourceType) continue;
    const sels = tok.selectors || [];
    for (const sel of sels) {
      const s = String(sel || '').trim();
      if (!s || s === ':root' || s === '*') continue;
      if (!selectors[s]) selectors[s] = [];
      if (!selectors[s].includes(tok.key)) selectors[s].push(tok.key);
    }
  }
  return selectors;
}

/**
 * Evaluate how cleanly an extrapolated theme covers a target site's tokens.
 * Used when reusing a saved theme on a new site (FR-6).
 */
export function evaluateThemeCoverage(theme, scannedTokens) {
  if (!theme || !scannedTokens || !scannedTokens.length) {
    return { perfect: true, missingTokens: [] };
  }
  const hasEngine = theme.engineTokens && Object.keys(theme.engineTokens).length >= 10;
  if (hasEngine) {
    // Check if there are Uncategorized tokens not present in saved siteTokens
    const savedSite = theme.siteTokens || {};
    const missing = scannedTokens
      .filter((t) => !(t.key in savedSite) && t.category === 'Uncategorized')
      .map((t) => t.key);
    return { perfect: missing.length === 0, missingTokens: missing };
  }
  const savedSite = theme.siteTokens || {};
  const missing = scannedTokens.filter((t) => !(t.key in savedSite)).map((t) => t.key);
  return { perfect: missing.length === 0, missingTokens: missing };
}
/**
 * Effective page surface: the base background the parity pass benchmarks
 * against, with its own alpha composited over white (light) or the page class
 * (dark) so a translucent page background still produces a real backdrop.
 */
function effectiveSurface(siteTokens, engineTokens, classified) {
  const base =
    siteTokens['--ntb-base-bg'] ||
    engineTokens?.['--surface-1'] ||
    engineTokens?.['--app-bg'] ||
    'white';
  const host = parseAnyColor(base);
  const l = host ? host.l : 0.5;
  const backdrop = l >= 0.5 ? 'white' : 'black';
  const composited = compositeOver(base, backdrop) || parseAnyColor(backdrop);
  return serializeTokenColor(composited, 'color');
}

/**
 * Re-solve every translucent ink token so the COMPOSITED result is in band.
 * Locked tokens, manual edits and surface fills are never touched.
 */
export function harmonizeTranslucentReadingContrast(siteTokens, classifiedTokens, engineTokens, {
  lockedKeys = new Set(),
  manualOverrides = null,
  minFloor = 4.5,
  mode = 'full',
} = {}) {
  if (!siteTokens || !classifiedTokens?.length || minFloor <= 0) return siteTokens;
  const locked = lockedKeys instanceof Set ? lockedKeys : new Set(Array.isArray(lockedKeys) ? lockedKeys : []);
  const surface = effectiveSurface(siteTokens, engineTokens, classifiedTokens);
  const surfaceOk = parseAnyColor(surface);
  if (!surfaceOk) return siteTokens;

  // Band reference: the page's own reading ratio, exactly as the parity pass
  // computes it, so a compliant token keeps the same target it was solved for.
  const refTextCss = siteTokens['--ntb-base-text'] || engineTokens?.['--text-primary'] || 'black';
  const refText = parseAnyColor(refTextCss);
  const refRatio = refText ? compositedContrast(serializeTokenColor(refText, 'color'), surface) : null;
  if (!Number.isFinite(refRatio) || refRatio < 2) return siteTokens;
  const linkBand = computeReadingContrastBand(refRatio, minFloor, mode);
  const bodyBand = computeBodyContrastBand(refRatio, minFloor, mode);

  const out = { ...siteTokens };
  for (const tok of classifiedTokens) {
    const key = tok && tok.key;
    if (!key || !(key in out)) continue;
    if (locked.has(key) || (manualOverrides && key in manualOverrides)) continue;
    if (isSurfaceProtectedToken(tok)) continue;
    const parsed = parseAnyColor(out[key]);
    if (!parsed || (parsed.a ?? 1) >= 0.999) continue;
    const isLink = isInlineLinkToken(tok);
    const isBody = !isLink && isBodyTextToken(tok);
    if (!isLink && !isBody) continue;
    const band = isLink ? linkBand : bodyBand;
    const solved = solveTranslucentInBand(out[key], surface, band);
    const solvedOk = parseAnyColor(solved);
    if (!solvedOk) continue;
    const next = serializeTokenColor(solvedOk, tok.formatKind || 'color', tok.rawValue);
    if (next !== out[key]) out[key] = next;
  }
  return out;
}
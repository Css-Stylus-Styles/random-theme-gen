/**
 * @file storage.js
 * Responsibility: Persistent `chrome.storage.local` repository for saved themes
 * (separated strictly by scope and light/dark mode), per-site token metadata,
 * vault/engine preferences, extrapolation copies, and portable JSON export/import.
 *
 * Public contract:
 * - Single storage key `STORAGE_KEY = 'chroma_studio_v1'`.
 * - Exports `loadStore`, `saveStore`, `saveThemeToScope`, `deleteThemeFromScope`,
 *   `extrapolateThemeToScope`, `getSiteMeta`, `updateSiteMeta`, `isSitePaused`,
 *   `setSitePaused`, `exportStoreJson`, and `importStoreJson`.
 * - Invariant: Light and Dark themes are strictly separate; never bundled.
 * - Invariant: Extrapolating creates an independent duplicate copy (no sync).
 *
 * Design notes:
 * - Zero `localStorage` usage; everything lives in `chrome.storage.local` with
 *   `unlimitedStorage` so large multi-site token sets never hit 5MB caps.
 * - Background state is never held solely in ephemeral service worker memory.
 */

import { buildScopeKey, parseUrlParts } from './scopes.js';

export const STORAGE_KEY = 'chroma_studio_v1';
export const SCHEMA_VERSION = 1;

export function createEmptyStore() {
  return {
    version: SCHEMA_VERSION,
    themes: {
      byScope: {
        path: {},
        subdomain: {},
        domain: {},
      },
      global: {},
      shared: {},
    },
    siteMeta: {},
    pausedHosts: [],
    vault: [],
    enginePrefs: {
      harmony: 'monochromatic',
      spread: 30,
      paletteParams: { hue: 340, chroma: 0.15, lift: 0.05, gamma: 1, gain: 0.95, temperature: -10 },
      shuffleMode: 'full',
      pastelTone: 'light',
      creativeRules: { splitHues: true, vividSurfaces: true, splitPolarity: false, wildStatus: false },
      creativeContrast: 3,
      contrastOn: true,
      playSpeed: 5,
      shuffleBounds: { minHue: 0, maxHue: 360, minChroma: 0, maxChroma: 0.3, minLight: 0.05, maxLight: 0.98 },
      randomizeSelection: null,
      readoutFormat: 'oklch',
    },
  };
}

function normalizeStore(raw) {
  const base = createEmptyStore();
  if (!raw || typeof raw !== 'object') return base;
  const themes = raw.themes && typeof raw.themes === 'object' ? raw.themes : {};
  const byScope = themes.byScope && typeof themes.byScope === 'object' ? themes.byScope : {};
  return {
    version: SCHEMA_VERSION,
    themes: {
      byScope: {
        path: byScope.path && typeof byScope.path === 'object' ? byScope.path : {},
        subdomain: byScope.subdomain && typeof byScope.subdomain === 'object' ? byScope.subdomain : {},
        domain: byScope.domain && typeof byScope.domain === 'object' ? byScope.domain : {},
      },
      global: themes.global && typeof themes.global === 'object' ? themes.global : {},
      shared: themes.shared && typeof themes.shared === 'object' ? themes.shared : {},
    },
    siteMeta: raw.siteMeta && typeof raw.siteMeta === 'object' ? raw.siteMeta : {},
    pausedHosts: Array.isArray(raw.pausedHosts) ? raw.pausedHosts : [],
    vault: Array.isArray(raw.vault) ? raw.vault : [],
    enginePrefs: {
      ...base.enginePrefs,
      ...(raw.enginePrefs && typeof raw.enginePrefs === 'object' ? raw.enginePrefs : {}),
    },
  };
}

export async function loadStore() {
  const res = await chrome.storage.local.get([STORAGE_KEY]);
  return normalizeStore(res[STORAGE_KEY]);
}

export async function saveStore(store) {
  const normalized = normalizeStore(store);
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  return normalized;
}

export function createEmptySiteMeta() {
  return {
    nicknames: {},
    categories: {},
    customCategories: [],
    pins: {},
    links: {},
    locked: [],
    manualOverrides: {},
  };
}

export function siteMetaKeyForUrl(url) {
  const parts = parseUrlParts(url);
  return parts.valid ? parts.domain || parts.hostname : '';
}

export function getSiteMeta(store, siteKey) {
  const base = createEmptySiteMeta();
  const raw = siteKey && store.siteMeta ? store.siteMeta[siteKey] : null;
  if (!raw || typeof raw !== 'object') return base;
  return {
    nicknames: { ...(raw.nicknames || {}) },
    categories: { ...(raw.categories || {}) },
    customCategories: Array.isArray(raw.customCategories) ? [...raw.customCategories] : [],
    pins: { ...(raw.pins || {}) },
    links: { ...(raw.links || {}) },
    locked: Array.isArray(raw.locked) ? [...raw.locked] : [],
    manualOverrides: { ...(raw.manualOverrides || {}) },
  };
}

export async function updateSiteMeta(siteKey, patchOrUpdater) {
  if (!siteKey) return createEmptySiteMeta();
  const store = await loadStore();
  const current = getSiteMeta(store, siteKey);
  const next = typeof patchOrUpdater === 'function' ? patchOrUpdater(current) : { ...current, ...patchOrUpdater };
  store.siteMeta[siteKey] = next;
  await saveStore(store);
  return next;
}

export function isHostPaused(store, hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  return Array.isArray(store.pausedHosts) && store.pausedHosts.includes(host);
}

export async function setHostPaused(hostname, paused) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  const store = await loadStore();
  const set = new Set(store.pausedHosts || []);
  if (paused) set.add(host);
  else set.delete(host);
  store.pausedHosts = [...set];
  await saveStore(store);
  return paused;
}

/**
 * Save a theme strictly into `(scopeType, scopeKey, mode)`.
 * `themePayload` stores both canonical 17 `engineTokens` and concrete `siteTokens`
 * plus `selectors` so `injector.js` can apply instantly at `document_start`.
 */
export async function saveThemeToScope(scopeType, scopeKey, mode, themePayload) {
  const m = mode === 'light' ? 'light' : 'dark';
  const store = await loadStore();
  const existing =
    scopeType === 'global'
      ? store.themes.global[m]
      : store.themes.byScope[scopeType]?.[scopeKey]?.[m];
  const now = Date.now();
  const entry = {
    id: themePayload.id || existing?.id || 'th-' + Math.random().toString(36).slice(2, 10),
    name: String(themePayload.name || 'Custom theme').trim(),
    mode: m,
    // Mode the *website* was in when the theme was saved. Storage stays keyed by
    // `m` so a theme never auto-applies across light/dark, while the theme keeps
    // whatever tone it was generated with (`engineTokens`).
    targetSiteMode: themePayload.targetSiteMode === 'light' ? 'light' : themePayload.targetSiteMode === 'dark' ? 'dark' : m,
    scopeType,
    scopeKey: scopeType === 'global' ? 'global' : scopeKey,
    engineTokens: { ...(themePayload.engineTokens || {}) },
    siteTokens: { ...(themePayload.siteTokens || {}) },
    selectors: themePayload.selectors && typeof themePayload.selectors === 'object' ? { ...themePayload.selectors } : {},
    // Structural half of the hybrid engine: hardcoded/HTML-default declarations
    // re-pointed at synthesized tokens. Persisted so reload re-applies every
    // captured surface/text/border with zero FOUC.
    bindings: Array.isArray(themePayload.bindings) ? themePayload.bindings.map((b) => ({ ...b })) : [],
    links: themePayload.links ? JSON.parse(JSON.stringify(themePayload.links)) : {},
    locked: Array.isArray(themePayload.locked) ? [...themePayload.locked] : [],
    createdAt: themePayload.createdAt || existing?.createdAt || now,
    updatedAt: now,
  };

  if (scopeType === 'global') {
    store.themes.global[m] = entry;
  } else {
    if (!store.themes.byScope[scopeType]) store.themes.byScope[scopeType] = {};
    if (!store.themes.byScope[scopeType][scopeKey]) store.themes.byScope[scopeType][scopeKey] = {};
    store.themes.byScope[scopeType][scopeKey][m] = entry;
  }

  await saveStore(store);
  return { store, entry };
}

export async function deleteThemeFromScope(scopeType, scopeKey, mode) {
  const m = mode === 'light' ? 'light' : 'dark';
  const store = await loadStore();
  if (scopeType === 'global') {
    delete store.themes.global[m];
  } else if (store.themes.byScope[scopeType] && store.themes.byScope[scopeType][scopeKey]) {
    delete store.themes.byScope[scopeType][scopeKey][m];
    if (Object.keys(store.themes.byScope[scopeType][scopeKey]).length === 0) {
      delete store.themes.byScope[scopeType][scopeKey];
    }
  }
  await saveStore(store);
  return store;
}

/**
 * Extrapolate (duplicate) an existing saved theme independently onto another
 * domain, subdomain, or path. No syncing machinery exists between copies.
 */
export async function extrapolateThemeToScope(sourceTheme, targetScopeType, targetInput, customPath = null) {
  if (!sourceTheme) throw new Error('No source theme provided');
  const scopeType = ['path', 'subdomain', 'domain', 'global'].includes(targetScopeType)
    ? targetScopeType
    : 'domain';
  const scopeKey = buildScopeKey(scopeType, targetInput, customPath);
  if (!scopeKey) throw new Error('Invalid target domain or path');

  const copyPayload = {
    ...sourceTheme,
    id: 'th-' + Math.random().toString(36).slice(2, 10),
    extrapolatedFrom: sourceTheme.scopeKey || null,
    // Clear source site's concrete variable names so target site projects cleanly
    // from canonical engineTokens unless target already shares exact var names.
    siteTokens: {},
    selectors: {},
    bindings: [],
  };
  return saveThemeToScope(scopeType, scopeKey, sourceTheme.mode, copyPayload);
}

/**
 * Build clean portable JSON matching the documented backup schema.
 */
export async function exportStoreJson() {
  const store = await loadStore();
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      themes: store.themes,
      siteMeta: store.siteMeta,
      vault: store.vault,
    },
    null,
    2,
  );
}

/**
 * Validate and safely merge an imported JSON backup without wiping unrelated themes.
 */
export async function importStoreJson(rawJsonText) {
  let parsed;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    throw new Error('Invalid JSON syntax.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Backup JSON must be an object.');
  }

  const store = await loadStore();
  let importedCount = 0;

  // Support single-theme JSON import into vault or scope
  if (!parsed.themes && (parsed.engineTokens || parsed.tokens || parsed.siteTokens)) {
    const mode = parsed.mode === 'light' ? 'light' : 'dark';
    const entry = {
      id: parsed.id || 'th-' + Math.random().toString(36).slice(2, 10),
      name: String(parsed.name || 'Imported theme').trim(),
      mode,
      scopeType: parsed.scopeType || null,
      scopeKey: parsed.scopeKey || null,
      engineTokens: { ...(parsed.engineTokens || parsed.tokens || {}) },
      siteTokens: { ...(parsed.siteTokens || {}) },
      selectors: parsed.selectors && typeof parsed.selectors === 'object' ? { ...parsed.selectors } : {},
      bindings: Array.isArray(parsed.bindings) ? parsed.bindings.map((b) => ({ ...b })) : [],
      links: parsed.links ? JSON.parse(JSON.stringify(parsed.links)) : {},
      locked: Array.isArray(parsed.locked) ? [...parsed.locked] : [],
      createdAt: parsed.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
    if (entry.scopeType === 'global') {
      store.themes.global[mode] = entry;
    } else if (entry.scopeType && entry.scopeKey && store.themes.byScope[entry.scopeType]) {
      if (!store.themes.byScope[entry.scopeType][entry.scopeKey]) {
        store.themes.byScope[entry.scopeType][entry.scopeKey] = {};
      }
      store.themes.byScope[entry.scopeType][entry.scopeKey][mode] = entry;
    } else {
      const idx = store.vault.findIndex((v) => v && v.id === entry.id);
      if (idx >= 0) store.vault[idx] = entry;
      else store.vault.push(entry);
    }
    importedCount++;
    await saveStore(store);
    return { importedCount, store };
  }

  if (!parsed.themes || typeof parsed.themes !== 'object') {
    throw new Error('Backup JSON must contain a top-level "themes" object or theme tokens.');
  }

  // Merge byScope (path, subdomain, domain)
  const inByScope = parsed.themes.byScope || {};
  for (const scopeType of ['path', 'subdomain', 'domain']) {
    const srcMap = inByScope[scopeType];
    if (!srcMap || typeof srcMap !== 'object') continue;
    for (const [scopeKey, modesObj] of Object.entries(srcMap)) {
      if (!modesObj || typeof modesObj !== 'object') continue;
      if (!store.themes.byScope[scopeType][scopeKey]) {
        store.themes.byScope[scopeType][scopeKey] = {};
      }
      for (const mode of ['light', 'dark']) {
        if (modesObj[mode] && typeof modesObj[mode] === 'object') {
          store.themes.byScope[scopeType][scopeKey][mode] = {
            ...modesObj[mode],
            mode,
            scopeType,
            scopeKey,
          };
          importedCount++;
        }
      }
    }
  }

  // Merge global
  const inGlobal = parsed.themes.global || {};
  for (const mode of ['light', 'dark']) {
    if (inGlobal[mode] && typeof inGlobal[mode] === 'object') {
      store.themes.global[mode] = { ...inGlobal[mode], mode, scopeType: 'global', scopeKey: 'global' };
      importedCount++;
    }
  }

  // Merge shared
  if (parsed.themes.shared && typeof parsed.themes.shared === 'object') {
    store.themes.shared = { ...store.themes.shared, ...parsed.themes.shared };
  }

  // Merge siteMeta safely
  if (parsed.siteMeta && typeof parsed.siteMeta === 'object') {
    for (const [siteKey, meta] of Object.entries(parsed.siteMeta)) {
      if (!meta || typeof meta !== 'object') continue;
      const existing = getSiteMeta(store, siteKey);
      store.siteMeta[siteKey] = {
        nicknames: { ...existing.nicknames, ...(meta.nicknames || {}) },
        categories: { ...existing.categories, ...(meta.categories || {}) },
        customCategories: [...new Set([...existing.customCategories, ...(meta.customCategories || [])])],
        pins: { ...existing.pins, ...(meta.pins || {}) },
        links: { ...existing.links, ...(meta.links || {}) },
        locked: [...new Set([...existing.locked, ...(meta.locked || [])])],
        manualOverrides: { ...existing.manualOverrides, ...(meta.manualOverrides || {}) },
      };
    }
  }

  // Merge vault entries by id
  if (Array.isArray(parsed.vault)) {
    const seen = new Set(store.vault.map((v) => v && v.id).filter(Boolean));
    for (const item of parsed.vault) {
      if (item && item.id && !seen.has(item.id)) {
        store.vault.push(item);
        seen.add(item.id);
        importedCount++;
      }
    }
  }

  await saveStore(store);
  return { importedCount, store };
}

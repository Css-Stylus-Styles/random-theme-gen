/**
 * @file storage.js
 * Responsibility: Persistent `chrome.storage.local` repository for Chroma Studio
 * themes. Schema v2 stores every saved theme in its own record (`themesById`)
 * and keeps "which theme is active" in a separate pointer map (`activeByScope`),
 * so saving a second theme for the same domain+mode can never overwrite the
 * first one.
 *
 * Public contract:
 * - Storage keys: `chroma_studio_v2` (authoritative). `chroma_studio_v1` is read
 *   once for lossless migration and then left untouched as a safety backup.
 * - Theme APIs: `saveNewTheme`, `updateExistingTheme`, `setActiveThemeForScope`,
 *   `adaptThemeToScope`, `duplicateTheme`, `softDeleteTheme`, `restoreFromTrash`,
 *   `getTheme`, `listThemesGroupedByDomain`, `listSavedThemesForUrl`.
 * - Draft APIs: `saveDraft`, `getDraft`, `clearDraft`.
 * - Site meta: `getSiteMeta`, `updateSiteMeta`, `siteMetaKeyForUrl`.
 * - Backup: `exportStoreJson`, `importStoreJson` (accepts v2, v1 and single-theme
 *   JSON; never silently destroys a modified local theme).
 * - Invariant: Light and Dark themes are strictly separate; a pointer in the
 *   `light` slot can only resolve to a `light` theme.
 * - Invariant: Adapting/copying always creates a brand-new record; no existing
 *   theme is ever mutated or replaced by a save.
 *
 * Design notes:
 * - Zero `localStorage` usage; everything lives in `chrome.storage.local` with
 *   `unlimitedStorage` so large multi-site token sets never hit 5MB caps.
 * - Overwrites and deletes are always reversible: the previous version of a theme
 *   is snapshotted into `trash` (capped at 40 entries) before it is replaced.
 */

import { buildScopeKey, parseUrlParts, registrableDomain, SCOPE_TYPES } from './scopes.js';

// The per-URL listing lives in `scopes.js` so the popup and the studio share one
// matching implementation with `resolveThemeForUrl`.
export { listSavedThemesForUrl } from './scopes.js';

export const STORAGE_KEY = 'chroma_studio_v2';
export const LEGACY_STORAGE_KEY = 'chroma_studio_v1';
export const SCHEMA_VERSION = 2;
export const MAX_TRASH_ENTRIES = 40;
export const MAX_DRAFT_ENTRIES = 15;

const MODES = ['light', 'dark'];

const DEFAULT_ENGINE_PREFS = {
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
};

export function createEmptyStore() {
  return {
    version: SCHEMA_VERSION,
    // 1. Every saved theme by unique immutable id — never a single slot per scope.
    themesById: {},
    // 2. Which theme id is currently active for each (scopeType, scopeKey, mode).
    activeByScope: {
      path: {},
      subdomain: {},
      domain: {},
      global: { light: null, dark: null },
    },
    // 3. Auto-saved in-progress edits, keyed `${hostname}::${mode}`.
    drafts: {},
    // 4. Soft-delete / pre-overwrite snapshots.
    trash: [],
    siteMeta: {},
    pausedHosts: [],
    // Kept for backwards compatibility only: v1 vault entries migrate into
    // `themesById` as inactive global themes, so this stays empty in v2.
    vault: [],
    enginePrefs: { ...DEFAULT_ENGINE_PREFS, paletteParams: { ...DEFAULT_ENGINE_PREFS.paletteParams } },
  };
}

export function normalizeMode(mode) {
  return mode === 'light' ? 'light' : 'dark';
}

function normalizeScopeType(scopeType) {
  return SCOPE_TYPES.includes(scopeType) ? scopeType : 'domain';
}

function newThemeId() {
  return 'th_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function newSnapshotId() {
  return 'snap_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function deepClone(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function draftKey(hostname, mode) {
  const host = String(hostname || '').toLowerCase().trim();
  if (!host) return '';
  return `${host}::${normalizeMode(mode)}`;
}

function siteMetaPayload(raw) {
  const src = asObject(raw);
  return {
    nicknames: { ...asObject(src.nicknames) },
    categories: { ...asObject(src.categories) },
    customCategories: Array.isArray(src.customCategories) ? [...src.customCategories] : [],
    pins: { ...asObject(src.pins) },
    links: { ...asObject(src.links) },
    locked: Array.isArray(src.locked) ? [...src.locked] : [],
    manualOverrides: { ...asObject(src.manualOverrides) },
  };
}

/**
 * Build a canonical ThemeRecord. Every field a reload needs is copied (never
 * referenced) so later in-memory edits can never mutate a saved theme.
 */
export function normalizeThemeRecord(raw, fallback = {}) {
  const src = asObject(raw);
  const scopeType = normalizeScopeType(src.scopeType || fallback.scopeType || 'domain');
  const mode = normalizeMode(src.mode || fallback.mode);
  const scopeKey =
    scopeType === 'global' ? 'global' : String(src.scopeKey || fallback.scopeKey || '').trim();
  const now = Date.now();
  const id = String(src.id || fallback.id || newThemeId());
  const links = src.links ? deepClone(src.links) : {};
  const fineTuneLayers = Array.isArray(src.fineTuneLayers) ? deepClone(src.fineTuneLayers) : [];
  return {
    id,
    name: String(src.name || fallback.name || 'Custom theme').trim() || 'Custom theme',
    scopeType,
    scopeKey,
    mode,
    // Mode the website was in when the theme was saved. Kept for backwards
    // compatibility with v1 exports; `mode` is what buckets the theme.
    targetSiteMode: normalizeMode(src.targetSiteMode || fallback.targetSiteMode || mode),
    engineTokens: { ...asObject(src.engineTokens || src.tokens) },
    siteTokens: { ...asObject(src.siteTokens) },
    // Per-token colour picks made while this theme was being tuned. They belong
    // to the theme (and to the in-progress edit session), never to `siteMeta`:
    // per-site metadata outlives every theme and every shuffle.
    manualOverrides: { ...asObject(src.manualOverrides) },
    selectors: { ...asObject(src.selectors) },
    bindings: Array.isArray(src.bindings) ? src.bindings.filter((b) => b && typeof b === 'object').map((b) => ({ ...b })) : [],
    fineTuneLayers,
    links,
    locked: Array.isArray(src.locked) ? [...src.locked] : [],
    // Semantic element layer (locked Links, custom Headings, user selectors).
    // Copied on save so a later in-session lock flip can never rewrite a theme.
    elementRules: deepClone(asObject(src.elementRules)),
    // The rendered sheet is cached with the record so document_start can paint
    // it before any projection runs (zero-FOUC reload).
    elementCss: typeof src.elementCss === 'string' ? src.elementCss : '',
    adaptedFrom:
      src.adaptedFrom && typeof src.adaptedFrom === 'object'
        ? {
            themeId: src.adaptedFrom.themeId || null,
            themeName: String(src.adaptedFrom.themeName || ''),
            sourceScopeKey: String(src.adaptedFrom.sourceScopeKey || ''),
          }
        : null,
    // v1 extrapolation marker, preserved so old backups keep their provenance.
    extrapolatedFrom: src.extrapolatedFrom ? String(src.extrapolatedFrom) : null,
    // Set when an import had to rename a record because its id was taken. It
    // makes re-importing the same backup idempotent instead of stacking copies.
    importedFrom: src.importedFrom ? String(src.importedFrom) : null,
    pinned: Boolean(src.pinned),
    revision: Number(src.revision) >= 1 ? Math.floor(Number(src.revision)) : 1,
    createdAt: Number(src.createdAt) || now,
    updatedAt: Number(src.updatedAt) || now,
  };
}

/** Push a snapshot of a theme into the trash bin (newest first, capped). */
function pushTrash(store, theme, reason) {
  if (!theme) return null;
  const snapshot = {
    snapshotId: newSnapshotId(),
    reason: reason === 'before-import' || reason === 'before-overwrite' ? reason : 'deleted',
    trashedAt: Date.now(),
    theme: deepClone(theme),
  };
  store.trash = [snapshot, ...(Array.isArray(store.trash) ? store.trash : [])].slice(0, MAX_TRASH_ENTRIES);
  return snapshot;
}

function setActivePointerRaw(store, scopeType, scopeKey, mode, themeIdOrNull) {
  const st = normalizeScopeType(scopeType);
  const m = normalizeMode(mode);
  if (st === 'global') {
    if (!store.activeByScope.global) store.activeByScope.global = { light: null, dark: null };
    store.activeByScope.global[m] = themeIdOrNull || null;
    return;
  }
  const key = String(scopeKey || '');
  if (!key) return;
  if (!store.activeByScope[st]) store.activeByScope[st] = {};
  const slot = store.activeByScope[st][key] || { light: null, dark: null };
  slot[m] = themeIdOrNull || null;
  store.activeByScope[st][key] = { light: slot.light || null, dark: slot.dark || null };
}

function clearActivePointerIf(store, scopeType, scopeKey, mode, themeId) {
  const st = normalizeScopeType(scopeType);
  const m = normalizeMode(mode);
  const slot = st === 'global' ? store.activeByScope.global : store.activeByScope[st]?.[scopeKey];
  if (!slot) return;
  if (slot[m] === themeId) slot[m] = null;
}

/** Remove every pointer in the store that references `themeId`. */
function dropPointersFor(store, themeId) {
  if (!themeId) return;
  for (const mode of MODES) {
    if (store.activeByScope.global?.[mode] === themeId) store.activeByScope.global[mode] = null;
  }
  for (const scopeType of ['path', 'subdomain', 'domain']) {
    const map = store.activeByScope[scopeType];
    if (!map) continue;
    for (const slot of Object.values(map)) {
      for (const mode of MODES) {
        if (slot && slot[mode] === themeId) slot[mode] = null;
      }
    }
  }
}

function normalizeV2(raw) {
  const base = createEmptyStore();
  const store = {
    version: SCHEMA_VERSION,
    themesById: {},
    activeByScope: { path: {}, subdomain: {}, domain: {}, global: { light: null, dark: null } },
    drafts: {},
    trash: [],
    siteMeta: {},
    pausedHosts: [],
    vault: [],
    enginePrefs: {
      ...base.enginePrefs,
      ...asObject(raw.enginePrefs),
      paletteParams: { ...base.enginePrefs.paletteParams, ...asObject(asObject(raw.enginePrefs).paletteParams) },
    },
  };

  const themes = asObject(raw.themesById);
  for (const [id, t] of Object.entries(themes)) {
    if (!t || typeof t !== 'object') continue;
    const rec = normalizeThemeRecord(t, { id });
    if (!rec.scopeKey) continue;
    store.themesById[rec.id] = rec;
  }

  const active = asObject(raw.activeByScope);
  const g = asObject(active.global);
  store.activeByScope.global = {
    light: g.light && store.themesById[g.light] ? g.light : null,
    dark: g.dark && store.themesById[g.dark] ? g.dark : null,
  };
  for (const scopeType of ['path', 'subdomain', 'domain']) {
    const map = asObject(active[scopeType]);
    for (const [scopeKey, modes] of Object.entries(map)) {
      if (!modes || typeof modes !== 'object' || !scopeKey) continue;
      const light = modes.light && store.themesById[modes.light] ? modes.light : null;
      const dark = modes.dark && store.themesById[modes.dark] ? modes.dark : null;
      if (!light && !dark) continue;
      store.activeByScope[scopeType][scopeKey] = { light, dark };
    }
  }

  const drafts = asObject(raw.drafts);
  const draftEntries = Object.entries(drafts)
    .filter(([, d]) => d && typeof d === 'object')
    .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0))
    .slice(0, MAX_DRAFT_ENTRIES);
  for (const [key, d] of draftEntries) {
    store.drafts[key] = {
      url: String(d.url || ''),
      hostname: String(d.hostname || key.split('::')[0] || ''),
      mode: normalizeMode(d.mode || key.split('::')[1]),
      baseThemeId: d.baseThemeId || null,
      name: String(d.name || ''),
      engineTokens: { ...asObject(d.engineTokens) },
      manualOverrides: { ...asObject(d.manualOverrides) },
      fineTuneLayers: Array.isArray(d.fineTuneLayers) ? deepClone(d.fineTuneLayers) : [],
      links: d.links ? deepClone(d.links) : {},
      locked: Array.isArray(d.locked) ? [...d.locked] : [],
      updatedAt: Number(d.updatedAt) || Date.now(),
    };
  }

  store.trash = (Array.isArray(raw.trash) ? raw.trash : [])
    .filter((s) => s && s.theme && typeof s.theme === 'object')
    .slice(0, MAX_TRASH_ENTRIES)
    .map((s) => ({
      snapshotId: String(s.snapshotId || newSnapshotId()),
      reason: ['deleted', 'before-overwrite', 'before-import'].includes(s.reason) ? s.reason : 'deleted',
      trashedAt: Number(s.trashedAt) || Date.now(),
      theme: normalizeThemeRecord(s.theme, {}),
    }));

  for (const [siteKey, meta] of Object.entries(asObject(raw.siteMeta))) {
    if (!meta || typeof meta !== 'object') continue;
    store.siteMeta[siteKey] = siteMetaPayload(meta);
  }
  store.pausedHosts = Array.isArray(raw.pausedHosts) ? [...new Set(raw.pausedHosts.map((h) => String(h).toLowerCase()))] : [];
  store.vault = Array.isArray(raw.vault) ? raw.vault : [];
  return store;
}

/**
 * Lossless v1 -> v2 migration.
 *
 * Each v1 single-slot entry (`byScope[type][key][mode]`, `global[mode]`) becomes
 * its own record in `themesById`, and the v1 slot becomes an `activeByScope`
 * pointer — so the site keeps looking exactly the same, but the theme is now
 * one of unlimited saved themes instead of the only possible one.
 */
export function migrateFromV1(v1) {
  const store = createEmptyStore();
  const now = Date.now();
  const addEntry = (entry, scopeType, scopeKey, mode) => {
    if (!entry || typeof entry !== 'object') return null;
    let id = typeof entry.id === 'string' && entry.id ? entry.id : newThemeId();
    if (store.themesById[id]) id = newThemeId();
    store.themesById[id] = normalizeThemeRecord(
      { ...entry, id, scopeType, scopeKey, mode },
      { id, scopeType, scopeKey, mode },
    );
    return id;
  };

  const byScope = asObject(asObject(v1.themes).byScope);
  for (const scopeType of ['path', 'subdomain', 'domain']) {
    for (const [scopeKey, modesObj] of Object.entries(asObject(byScope[scopeType]))) {
      if (!modesObj || typeof modesObj !== 'object' || !scopeKey) continue;
      for (const mode of MODES) {
        const id = addEntry(modesObj[mode], scopeType, scopeKey, mode);
        if (id) setActivePointerRaw(store, scopeType, scopeKey, mode, id);
      }
    }
  }
  const globalThemes = asObject(asObject(v1.themes).global);
  for (const mode of MODES) {
    const id = addEntry(globalThemes[mode], 'global', 'global', mode);
    if (id) setActivePointerRaw(store, 'global', 'global', mode, id);
  }

  // Vault presets become global themes but are deliberately NOT activated: a
  // stored preset must never silently take over every website.
  for (const item of Array.isArray(v1.vault) ? v1.vault : []) {
    if (!item || typeof item !== 'object') continue;
    let id = typeof item.id === 'string' && item.id ? item.id : newThemeId();
    if (store.themesById[id]) id = newThemeId();
    store.themesById[id] = normalizeThemeRecord(
      { ...item, id, scopeType: 'global', scopeKey: 'global', mode: normalizeMode(item.mode) },
      { id, scopeType: 'global', scopeKey: 'global', mode: normalizeMode(item.mode), createdAt: item.createdAt || now },
    );
  }

  for (const [siteKey, meta] of Object.entries(asObject(v1.siteMeta))) {
    if (!meta || typeof meta !== 'object') continue;
    store.siteMeta[siteKey] = siteMetaPayload(meta);
  }
  store.pausedHosts = Array.isArray(v1.pausedHosts) ? [...new Set(v1.pausedHosts.map((h) => String(h).toLowerCase()))] : [];
  store.enginePrefs = {
    ...store.enginePrefs,
    ...asObject(v1.enginePrefs),
    paletteParams: { ...store.enginePrefs.paletteParams, ...asObject(asObject(v1.enginePrefs).paletteParams) },
  };
  return store;
}

function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object') return createEmptyStore();
  // A v1 payload (or a very old export) still has `themes.byScope`.
  if (!raw.themesById && (raw.themes || raw.version === 1)) return migrateFromV1(raw);
  return normalizeV2(raw);
}

export async function loadStore() {
  const res = await chrome.storage.local.get([STORAGE_KEY, LEGACY_STORAGE_KEY]);
  const v2 = res && res[STORAGE_KEY];
  if (v2 && typeof v2 === 'object') return normalizeStore(v2);
  const v1 = res && res[LEGACY_STORAGE_KEY];
  if (v1 && typeof v1 === 'object') {
    const migrated = migrateFromV1(v1);
    try {
      // v1 stays in storage untouched as a read-only safety backup.
      await chrome.storage.local.set({ [STORAGE_KEY]: migrated });
    } catch {
      // Storage full: still return the migrated in-memory store.
    }
    return migrated;
  }
  return createEmptyStore();
}

export async function saveStore(store) {
  const normalized = normalizeStore(store);
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  return normalized;
}

export function getTheme(store, themeId) {
  if (!store || !themeId || !store.themesById) return null;
  return store.themesById[themeId] || null;
}

export function createEmptySiteMeta() {
  return siteMetaPayload({});
}

export function siteMetaKeyForUrl(url) {
  const parts = parseUrlParts(url);
  return parts.valid ? parts.domain || parts.hostname : '';
}

export function getSiteMeta(store, siteKey) {
  const raw = siteKey && store && store.siteMeta ? store.siteMeta[siteKey] : null;
  if (!raw || typeof raw !== 'object') return createEmptySiteMeta();
  return siteMetaPayload(raw);
}

export async function updateSiteMeta(siteKey, patchOrUpdater) {
  if (!siteKey) return createEmptySiteMeta();
  const store = await loadStore();
  const current = getSiteMeta(store, siteKey);
  const next = typeof patchOrUpdater === 'function' ? patchOrUpdater(current) : { ...current, ...patchOrUpdater };
  store.siteMeta[siteKey] = siteMetaPayload(next);
  await saveStore(store);
  return next;
}

export function isHostPaused(store, hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  return Array.isArray(store.pausedHosts) && store.pausedHosts.includes(host);
}

/** Backwards-compatible alias used by earlier UI code. */
export const isSitePaused = isHostPaused;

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

// ---------------------------------------------------------------------------
// Theme CRUD — every write creates or updates exactly one record
// ---------------------------------------------------------------------------

/**
 * Always creates a NEW theme record. Existing themes in `themesById` are never
 * touched, so a second save for the same domain+mode can never overwrite the
 * first. When `activate` is true, only the active pointer moves.
 */
export async function saveNewTheme(scopeType, scopeKey, mode, themePayload = {}, options = {}) {
  const { activate = true } = options;
  const store = await loadStore();
  const st = normalizeScopeType(scopeType);
  const m = normalizeMode(mode);
  const key = st === 'global' ? 'global' : String(scopeKey || '').trim();
  if (!key) throw new Error('Invalid scope key');

  const now = Date.now();
  const id = newThemeId();
  const record = normalizeThemeRecord(
    { ...themePayload, id, scopeType: st, scopeKey: key, mode: m },
    { id, scopeType: st, scopeKey: key, mode: m },
  );
  record.id = id;
  record.revision = 1;
  record.createdAt = now;
  record.updatedAt = now;
  store.themesById[id] = record;
  if (activate) setActivePointerRaw(store, st, key, m, id);

  const saved = await saveStore(store);
  return { store: saved, entry: saved.themesById[id] };
}

/**
 * Update one existing theme in place, after snapshotting its previous version
 * into `trash` so the change is always reversible.
 */
export async function updateExistingTheme(themeId, patchPayload = {}, options = {}) {
  const { activate = true } = options;
  const store = await loadStore();
  const existing = store.themesById[themeId];
  if (!existing) throw new Error('That theme no longer exists.');

  pushTrash(store, existing, 'before-overwrite');

  const scopeType = normalizeScopeType(patchPayload.scopeType || existing.scopeType);
  const mode = normalizeMode(patchPayload.mode || existing.mode);
  const scopeKey =
    scopeType === 'global' ? 'global' : String(patchPayload.scopeKey || existing.scopeKey || '').trim();
  if (!scopeKey) throw new Error('Invalid scope key');

  const merged = normalizeThemeRecord(
    {
      ...existing,
      ...patchPayload,
      id: themeId,
      scopeType,
      scopeKey,
      mode,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
      revision: (Number(existing.revision) || 1) + 1,
    },
    { id: themeId },
  );
  store.themesById[themeId] = merged;

  // A theme that moved scope/mode must stop being the active pick where it was.
  if (existing.scopeType !== scopeType || existing.scopeKey !== scopeKey || existing.mode !== mode) {
    clearActivePointerIf(store, existing.scopeType, existing.scopeKey, existing.mode, themeId);
  }
  if (activate) setActivePointerRaw(store, scopeType, scopeKey, mode, themeId);

  const saved = await saveStore(store);
  return { store: saved, entry: saved.themesById[themeId] };
}

/**
 * Point `(scopeType, scopeKey, mode)` at `themeIdOrNull`. Passing `null` turns
 * auto-apply off for that slot without deleting any saved theme.
 */
export async function setActiveThemeForScope(scopeType, scopeKey, mode, themeIdOrNull) {
  const store = await loadStore();
  if (themeIdOrNull && !store.themesById[themeIdOrNull]) {
    throw new Error('That theme no longer exists.');
  }
  setActivePointerRaw(store, scopeType, scopeKey, mode, themeIdOrNull || null);
  const saved = await saveStore(store);
  return saved;
}

/**
 * Create an independent copy of a theme on another scope/mode. The target
 * domain keeps every theme it already had — only the active pointer (optionally)
 * changes.
 */
export async function adaptThemeToScope(
  sourceThemeIdOrObj,
  targetScopeType,
  targetInput,
  customPath = null,
  options = {},
) {
  const { activate = true, customName = null, mode: explicitMode = null } = options;
  const store = await loadStore();
  const source =
    typeof sourceThemeIdOrObj === 'string' ? store.themesById[sourceThemeIdOrObj] : sourceThemeIdOrObj;
  if (!source || typeof source !== 'object') throw new Error('Source theme not found.');

  const st = normalizeScopeType(targetScopeType);
  const scopeKey = st === 'global' ? 'global' : buildScopeKey(st, targetInput || source.scopeKey, customPath);
  if (!scopeKey) throw new Error('Invalid target domain or path.');
  const m = normalizeMode(explicitMode || source.mode);

  const now = Date.now();
  const id = newThemeId();
  const record = normalizeThemeRecord(
    {
      name: (customName && customName.trim()) || `${source.name} (${scopeKey})`,
      scopeType: st,
      scopeKey,
      mode: m,
      engineTokens: source.engineTokens,
      // Clear the source site's concrete variables and colour picks so the
      // target site projects cleanly from the canonical engine tokens on load.
      siteTokens: {},
      selectors: {},
      bindings: [],
      manualOverrides: {},
      fineTuneLayers: source.fineTuneLayers,
      links: source.links,
      locked: source.locked,
      adaptedFrom: {
        themeId: source.id,
        themeName: source.name,
        sourceScopeKey: source.scopeKey,
      },
    },
    { id, scopeType: st, scopeKey, mode: m },
  );
  record.id = id;
  record.revision = 1;
  record.createdAt = now;
  record.updatedAt = now;
  store.themesById[id] = record;
  if (activate) setActivePointerRaw(store, st, scopeKey, m, id);

  const saved = await saveStore(store);
  return { store: saved, entry: saved.themesById[id] };
}

/** Clone a theme into a new record in the same scope+mode, without activating. */
export async function duplicateTheme(themeId, newName = null) {
  const store = await loadStore();
  const source = store.themesById[themeId];
  if (!source) throw new Error('That theme no longer exists.');
  const now = Date.now();
  const id = newThemeId();
  const record = normalizeThemeRecord(
    { ...deepClone(source), id, name: newName || `${source.name} copy`, revision: 1, createdAt: now, updatedAt: now },
    { id },
  );
  record.id = id;
  store.themesById[id] = record;
  const saved = await saveStore(store);
  return { store: saved, entry: saved.themesById[id] };
}

/** Soft-delete: snapshot into trash, clear pointers, remove the record. */
export async function softDeleteTheme(themeId) {
  const store = await loadStore();
  const theme = store.themesById[themeId];
  if (!theme) return store;
  pushTrash(store, theme, 'deleted');
  dropPointersFor(store, themeId);
  delete store.themesById[themeId];
  return saveStore(store);
}

/** Restore a trashed/snapshot record. Never overwrites a newer theme record. */
export async function restoreFromTrash(snapshotId, options = {}) {
  const { activate = false } = options;
  const store = await loadStore();
  const idx = (store.trash || []).findIndex((s) => s && s.snapshotId === snapshotId);
  if (idx < 0) throw new Error('That snapshot is no longer in the trash.');

  const snapshot = store.trash[idx];
  const theme = deepClone(snapshot.theme) || {};
  let id = theme.id && !store.themesById[theme.id] ? theme.id : newThemeId();
  const record = normalizeThemeRecord(
    { ...theme, id, updatedAt: Date.now(), revision: (Number(theme.revision) || 1) + 1 },
    { id },
  );
  record.id = id;
  store.themesById[id] = record;
  store.trash.splice(idx, 1);
  if (activate && record.scopeKey) {
    setActivePointerRaw(store, record.scopeType, record.scopeKey, record.mode, id);
  }
  const saved = await saveStore(store);
  return { store: saved, entry: saved.themesById[id] };
}

export async function emptyTrash() {
  const store = await loadStore();
  store.trash = [];
  return saveStore(store);
}

// ---------------------------------------------------------------------------
// Drafts — protect in-progress edits from a closed panel or a Chrome restart
// ---------------------------------------------------------------------------

export async function saveDraft(hostname, mode, draftPayload = {}) {
  const key = draftKey(hostname, mode);
  if (!key) return null;
  const store = await loadStore();
  const existing = store.drafts[key] || null;
  const draft = {
    url: String(draftPayload.url || existing?.url || ''),
    hostname: String(hostname || '').toLowerCase(),
    mode: normalizeMode(mode),
    baseThemeId: draftPayload.baseThemeId ?? existing?.baseThemeId ?? null,
    name: String(draftPayload.name || existing?.name || ''),
    engineTokens: { ...asObject(draftPayload.engineTokens) },
    manualOverrides: draftPayload.manualOverrides
      ? { ...asObject(draftPayload.manualOverrides) }
      : { ...asObject(existing?.manualOverrides) },
    fineTuneLayers: Array.isArray(draftPayload.fineTuneLayers)
      ? deepClone(draftPayload.fineTuneLayers)
      : existing?.fineTuneLayers || [],
    links: draftPayload.links ? deepClone(draftPayload.links) : existing?.links || {},
    locked: Array.isArray(draftPayload.locked) ? [...draftPayload.locked] : existing?.locked || [],
    elementRules: draftPayload.elementRules
      ? deepClone(draftPayload.elementRules)
      : existing?.elementRules || {},
    elementCss:
      typeof draftPayload.elementCss === 'string'
        ? draftPayload.elementCss
        : existing?.elementCss || '',
    updatedAt: Date.now(),
  };
  store.drafts[key] = draft;

  const entries = Object.entries(store.drafts).sort(
    (a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0),
  );
  if (entries.length > MAX_DRAFT_ENTRIES) {
    store.drafts = Object.fromEntries(entries.slice(0, MAX_DRAFT_ENTRIES));
  }
  const saved = await saveStore(store);
  return saved.drafts[key] || null;
}

export async function getDraft(hostname, mode) {
  const key = draftKey(hostname, mode);
  if (!key) return null;
  const store = await loadStore();
  return store.drafts[key] || null;
}

export async function clearDraft(hostname, mode) {
  const key = draftKey(hostname, mode);
  if (!key) return null;
  const store = await loadStore();
  if (!store.drafts[key]) return store;
  delete store.drafts[key];
  return saveStore(store);
}

// ---------------------------------------------------------------------------
// Library grouping
// ---------------------------------------------------------------------------

function domainKeyForScope(scopeType, scopeKey) {
  if (scopeType === 'global') return 'global';
  if (scopeType === 'domain') return scopeKey;
  const slash = scopeKey.indexOf('/');
  const host = slash === -1 ? scopeKey : scopeKey.slice(0, slash);
  return registrableDomain(host) || host;
}

/**
 * Group every saved theme by domain, with strictly separate `light`/`dark`
 * buckets and the active pointer(s) resolved for each record.
 */
export function listThemesGroupedByDomain(store, query = '') {
  const q = String(query || '').trim().toLowerCase();
  const themes = store && store.themesById ? Object.values(store.themesById) : [];
  const groups = new Map();

  const pointerFor = (scopeType, scopeKey, mode) => {
    const active = (store && store.activeByScope) || {};
    if (scopeType === 'global') return active.global ? active.global[mode] || null : null;
    const slot = active[scopeType] && active[scopeType][scopeKey];
    return slot ? slot[mode] || null : null;
  };

  for (const theme of themes) {
    if (!theme || !theme.scopeKey) continue;
    const domainKey = domainKeyForScope(theme.scopeType, theme.scopeKey);
    if (!domainKey) continue;
    if (!groups.has(domainKey)) {
      groups.set(domainKey, {
        domainKey,
        label: domainKey === 'global' ? 'Global themes' : domainKey,
        scopes: [],
        lightThemes: [],
        darkThemes: [],
        activeLightIds: [],
        activeDarkIds: [],
        totalCount: 0,
        updatedAt: 0,
      });
    }
    const group = groups.get(domainKey);
    const mode = normalizeMode(theme.mode);
    const isActive = pointerFor(theme.scopeType, theme.scopeKey, mode) === theme.id;
    const item = { ...theme, isActive };
    if (mode === 'light') {
      group.lightThemes.push(item);
      if (isActive) group.activeLightIds.push(theme.id);
    } else {
      group.darkThemes.push(item);
      if (isActive) group.activeDarkIds.push(theme.id);
    }
    const scopeSig = `${theme.scopeType}:${theme.scopeKey}`;
    if (!group.scopes.some((s) => s.sig === scopeSig)) {
      group.scopes.push({ sig: scopeSig, scopeType: theme.scopeType, scopeKey: theme.scopeKey });
    }
    group.totalCount += 1;
    group.updatedAt = Math.max(group.updatedAt, Number(theme.updatedAt) || 0);
  }

  const list = [...groups.values()];
  for (const group of list) {
    const byName = (a, b) => String(a.name).localeCompare(String(b.name));
    group.lightThemes.sort(byName);
    group.darkThemes.sort(byName);
    group.scopes.sort((a, b) => a.sig.localeCompare(b.sig));
  }

  const filtered = !q
    ? list
    : list.filter((group) => {
        if (group.domainKey.toLowerCase().includes(q)) return true;
        if (group.label.toLowerCase().includes(q)) return true;
        return [...group.lightThemes, ...group.darkThemes].some((t) => {
          const hay = `${t.name} ${t.scopeKey} ${t.mode} ${t.scopeType}`.toLowerCase();
          return hay.includes(q);
        });
      });

  filtered.sort((a, b) => {
    if (a.domainKey === 'global') return 1;
    if (b.domainKey === 'global') return -1;
    return a.domainKey.localeCompare(b.domainKey);
  });
  return filtered;
}

// ---------------------------------------------------------------------------
// Backup / Restore
// ---------------------------------------------------------------------------

/**
 * Portable v2 JSON: every theme with its full tokens, selectors, bindings,
 * Fine-Tune layers and provenance, plus active pointers and site metadata.
 */
export async function exportStoreJson() {
  const store = await loadStore();
  return JSON.stringify(
    {
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      themesById: store.themesById,
      activeByScope: store.activeByScope,
      siteMeta: store.siteMeta,
      pausedHosts: store.pausedHosts,
      enginePrefs: store.enginePrefs,
    },
    null,
    2,
  );
}

function themeSignature(theme) {
  return JSON.stringify({
    name: theme.name,
    scopeType: theme.scopeType,
    scopeKey: theme.scopeKey,
    mode: theme.mode,
    engineTokens: theme.engineTokens,
    manualOverrides: theme.manualOverrides,
    fineTuneLayers: theme.fineTuneLayers,
    elementRules: theme.elementRules || {},
  });
}

function importV2Theme(store, rawTheme, counters) {
  const incoming = normalizeThemeRecord(rawTheme, {});
  if (!incoming.scopeKey) return;
  const existing = store.themesById[incoming.id];
  if (existing) {
    if (JSON.stringify(existing) === JSON.stringify(incoming)) {
      counters.preservedLocal += 1;
      return;
    }
    // Re-importing the same backup must not stack duplicates: if an identical
    // copy already sits under another id, treat it as already imported.
    const sig = themeSignature(incoming);
    const alreadyImported = Object.values(store.themesById).some(
      (t) => t.id !== incoming.id && (t.importedFrom === incoming.id || themeSignature(t) === sig),
    );
    if (alreadyImported) {
      counters.preservedLocal += 1;
      return;
    }
    // Same id, different content: keep both. Local work is snapshotted, and the
    // incoming copy gets a fresh id so nothing is lost in either direction.
    pushTrash(store, existing, 'before-import');
    const id = newThemeId();
    const copy = normalizeThemeRecord(
      {
        ...incoming,
        id,
        name: `${incoming.name} (Imported)`,
        importedFrom: incoming.id,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      { id },
    );
    store.themesById[id] = copy;
    counters.addedThemes += 1;
    counters.renamedIds += 1;
    return;
  }
  store.themesById[incoming.id] = incoming;
  counters.addedThemes += 1;
}

function importV1Theme(store, rawTheme, counters) {
  const mode = normalizeMode(rawTheme.mode);
  const scopeType = normalizeScopeType(rawTheme.scopeType || 'global');
  const scopeKey =
    scopeType === 'global' ? 'global' : String(rawTheme.scopeKey || '').trim();
  let id = typeof rawTheme.id === 'string' && rawTheme.id ? rawTheme.id : newThemeId();
  if (store.themesById[id]) {
    pushTrash(store, store.themesById[id], 'before-import');
    id = newThemeId();
    counters.renamedIds += 1;
  }
  if (!scopeKey) return;
  store.themesById[id] = normalizeThemeRecord(
    { ...rawTheme, id, scopeType, scopeKey, mode, name: rawTheme.name || 'Imported theme' },
    { id, scopeType, scopeKey, mode },
  );
  counters.addedThemes += 1;
}

function mergeImportedActivePointers(store, incomingActive) {
  const active = asObject(incomingActive);
  const fill = (scopeType, scopeKey, mode, id) => {
    if (!id || !store.themesById[id]) return false;
    const current =
      scopeType === 'global'
        ? store.activeByScope.global?.[mode]
        : store.activeByScope[scopeType]?.[scopeKey]?.[mode];
    // Preserve local active picks: only fill an empty slot.
    if (current) return false;
    setActivePointerRaw(store, scopeType, scopeKey, mode, id);
    return true;
  };
  let filled = 0;
  for (const mode of MODES) {
    if (fill('global', 'global', mode, asObject(active.global)[mode])) filled += 1;
  }
  for (const scopeType of ['path', 'subdomain', 'domain']) {
    for (const [scopeKey, modes] of Object.entries(asObject(active[scopeType]))) {
      for (const mode of MODES) {
        if (fill(scopeType, scopeKey, mode, asObject(modes)[mode])) filled += 1;
      }
    }
  }
  return filled;
}

/**
 * Accepts v2 backups, legacy v1 backups and single-theme JSON. Local themes are
 * never destroyed: conflicts keep both copies and snapshot the local one.
 */
export async function importStoreJson(rawJsonText) {
  let parsed;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    throw new Error('Invalid JSON syntax.');
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('Backup JSON must be an object.');

  const store = await loadStore();
  const counters = { addedThemes: 0, preservedLocal: 0, renamedIds: 0, mergedSites: 0 };
  let activeFilled = 0;

  if (parsed.themesById && typeof parsed.themesById === 'object') {
    for (const theme of Object.values(parsed.themesById)) importV2Theme(store, theme, counters);
    activeFilled = mergeImportedActivePointers(store, parsed.activeByScope);
  } else if (parsed.themes && typeof parsed.themes === 'object') {
    // Legacy v1 backup: flatten its single-slot maps into records.
    const byScope = asObject(parsed.themes.byScope);
    for (const scopeType of ['path', 'subdomain', 'domain']) {
      for (const [scopeKey, modesObj] of Object.entries(asObject(byScope[scopeType]))) {
        for (const mode of MODES) {
          const entry = asObject(modesObj)[mode];
          if (entry && typeof entry === 'object') {
            importV1Theme(store, { ...entry, scopeType, scopeKey, mode }, counters);
          }
        }
      }
    }
    for (const mode of MODES) {
      const entry = asObject(parsed.themes.global)[mode];
      if (entry && typeof entry === 'object') {
        importV1Theme(store, { ...entry, scopeType: 'global', scopeKey: 'global', mode }, counters);
      }
    }
    for (const item of Array.isArray(parsed.vault) ? parsed.vault : []) {
      if (item && typeof item === 'object') importV1Theme(store, item, counters);
    }
  } else if (parsed.engineTokens || parsed.tokens || parsed.siteTokens) {
    // Single theme JSON. Place it where it says it belongs; otherwise global.
    const single = {
      ...parsed,
      scopeType: parsed.scopeType || 'global',
      scopeKey: parsed.scopeKey || 'global',
      mode: normalizeMode(parsed.mode),
      name: parsed.name || 'Imported theme',
    };
    importV1Theme(store, single, counters);
  } else {
    throw new Error('Backup JSON must contain "themesById", "themes", or theme tokens.');
  }

  if (parsed.siteMeta && typeof parsed.siteMeta === 'object') {
    for (const [siteKey, meta] of Object.entries(parsed.siteMeta)) {
      if (!meta || typeof meta !== 'object') continue;
      const existing = getSiteMeta(store, siteKey);
      store.siteMeta[siteKey] = siteMetaPayload({
        nicknames: { ...existing.nicknames, ...asObject(meta.nicknames) },
        categories: { ...existing.categories, ...asObject(meta.categories) },
        customCategories: [...new Set([...existing.customCategories, ...(Array.isArray(meta.customCategories) ? meta.customCategories : [])])],
        pins: { ...existing.pins, ...asObject(meta.pins) },
        links: { ...existing.links, ...asObject(meta.links) },
        locked: [...new Set([...existing.locked, ...(Array.isArray(meta.locked) ? meta.locked : [])])],
        manualOverrides: { ...existing.manualOverrides, ...asObject(meta.manualOverrides) },
      });
      counters.mergedSites += 1;
    }
  }

  if (Array.isArray(parsed.pausedHosts)) {
    store.pausedHosts = [...new Set([...(store.pausedHosts || []), ...parsed.pausedHosts.map((h) => String(h).toLowerCase())])];
  }

  const saved = await saveStore(store);
  return {
    store: saved,
    addedThemes: counters.addedThemes,
    preservedLocal: counters.preservedLocal,
    renamedIds: counters.renamedIds,
    mergedSites: counters.mergedSites,
    activeFilled,
    // Legacy UI reads `importedCount`; keep it meaningful for both shapes.
    importedCount: counters.addedThemes,
  };
}

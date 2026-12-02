/**
 * @file shared-studio.js
 * Responsibility: Unified studio controller shared by Side Panel (`sidepanel.html`)
 * and Full Editor Tab (`editor.html`). Drives all 13 Custom Theme Builder engine
 * capabilities, the Universal Website Bridge (`auto-mapper` + `theme-projector`),
 * `chrome.storage.local` persistence, live 60fps `requestAnimationFrame` streaming
 * to the target website tab, Hover Inspector toggle, 4-scope saving, extrapolation,
 * and JSON export/import.
 *
 * Public contract:
 * - Exports `initStudio({ surface: 'sidepanel' | 'editor', targetTabId?: number })`.
 * - Invariant: All engine theme writes go through `applyMany` / `applyToken` so
 *   links, border cohesion, locks, WCAG contrast guardrail, and 50-step deduped
 *   undo/redo stay on one authoritative seam.
 * - Invariant: Zero `localStorage`, zero `alert()`, zero inline event handlers.
 *
 * Design notes:
 * - Decouples engine state from host chrome so the studio never leaks theme
 *   tokens onto its own UI panels.
 * - Syncs open studio surfaces via `UI_STUDIO_STATE_SYNC` when Popup, Side Panel,
 *   or Editor Tab modify the active tab.
 */

import { MSG } from '../shared/protocol.js';
import { parseUrlParts, buildScopeKey, describeScope } from '../shared/scopes.js';
import { parseAnyColor, formatOklchAs, serializeTokenColor } from '../shared/color-formats.js';
import {
  loadStore,
  saveStore,
  getSiteMeta,
  updateSiteMeta,
  siteMetaKeyForUrl,
  saveThemeToScope,
  deleteThemeFromScope,
  extrapolateThemeToScope,
  setHostPaused,
  exportStoreJson,
  importStoreJson,
  createEmptySiteMeta,
} from '../shared/storage.js';
import { TOKENS, TOKEN_MAP, TOKEN_GROUPS, COUPLED_TOKENS, PRESETS } from '../engine/presets.js';
import {
  clamp,
  oklchToCss,
  oklchToHex,
  hexToOklch,
  parseOklch,
  isGamutClipped,
  getContrastRatio,
  generateAdvancedPalette,
  maxSrgbChroma,
} from '../engine/color-math.js';
import {
  HARMONIES,
  RANDOMIZE_PARAMS,
  RANDOMIZE_DEFAULTS,
  SLIDER_SPEC,
  normalizeGeneratorParams,
  randomParamValue,
  generateSmartTokenColor,
  generateCohesiveTheme,
  generateCreativeTheme,
  buildMutatedCreativeTheme,
  buildCreativeAnyColorAnywhere,
  pickFreshPastelHue,
  buildModeSeed,
  sanitizeShuffleBounds,
} from '../engine/generator.js';
import { TUNER_DEFAULTS, TUNER_FX_KEYS, TUNER_IDS, computeTunerProposal } from '../engine/tuner.js';
import {
  linkModeFor,
  resolveTheme,
  contrastDeficit,
  enforceThemeContrast,
  autonomousValueFor,
  shuffleWithinTheme,
} from '../engine/resolver.js';
import { ALL_DEFAULT_CATEGORIES, classifyAllSiteTokens } from '../bridge/auto-mapper.js';
import { projectThemeToSite, projectColorsOnly, evaluateThemeCoverage } from '../bridge/theme-projector.js';
import {
  esc,
  renderScopesViews,
  renderSiteTokensMarkup,
  renderCanonicalTokensMarkup,
  renderLibraryMarkup,
} from './studio-views.js';

export function initStudio(config = {}) {
  const $ = (id) => document.getElementById(id);

  const state = {
    surface: config.surface || 'sidepanel',
    targetTabId: config.targetTabId ?? null,
    tabUrl: '',
    hostname: '',
    siteKey: '',
    siteMode: 'dark',
    paused: false,
    inspectorOn: false,

    // Scanned website tokens (unlimited N)
    scannedTokens: [],
    classifiedTokens: [],
    siteTokens: {},
    selectors: {},
    // Structural bindings from the projector: hardcoded selector -> `--ntb-*`
    // rewiring for pages that never declare CSS color variables.
    bindings: [],
    // Structural cache. Classification, selector map and bindings are rebuilt
    // only when a scan or a siteMeta edit can change them; slider drags reuse
    // the cache and stream colours only.
    structureDirty: true,
    structureVersion: 0,
    sentStructureVersion: -1,
    classifiedSiteMode: null,
    siteSearch: '',
    siteCategoryFilter: 'ALL',
    collapsedSiteGroups: new Set(),
    // Site-token rows whose secondary controls drawer is open. Kept on state so
    // a re-render (lock, format cycle, rename) preserves what the user opened.
    expandedSiteTokens: new Set(),
    tokenRackView: 'site', // 'site' | 'engine'
    diagnostics: { scannedCount: 0, injectedCount: 0, stubbornCount: 0, verifiedChangedCount: 0 },
    readoutFormat: 'oklch', // 'oklch' | 'hex' | 'rgb' | 'hsl'

    // Canonical 17-role engine state
    themeState: { ...PRESETS[0].tokens },
    lockedTokens: new Set(),
    tokenLinks: {},
    preLinkValues: {},
    cohesionSig: null,
    activeTokenKey: '--primary-fill',
    editorTargetType: 'canonical', // 'canonical' | 'site'
    activeSiteTokenKey: null,
    editorColor: { l: 0.6, c: 0.18, h: 350, a: 1 },

    // Generator / Shuffler / Tuner state
    harmony: 'monochromatic',
    spread: 30,
    mode: 'dark',
    paletteParams: { hue: 340, chroma: 0.15, lift: 0.05, gamma: 1, gain: 0.95, temperature: -10 },
    shuffleBounds: { minHue: 0, maxHue: 360, minChroma: 0, maxChroma: 0.3, minLight: 0.05, maxLight: 0.98 },
    shuffleMode: 'full',
    pastelTone: 'dark',
    lastPastelHue: null,
    creativeRules: { splitHues: true, vividSurfaces: true, splitPolarity: false, wildStatus: false },
    creativeContrast: 3,
    isPlaying: false,
    playTimer: null,
    playSpeed: 5,
    contrastOn: true,
    sortMode: 'default',
    exportFormat: 'css',
    livePreview: true,
    randomizeSelection: { ...RANDOMIZE_DEFAULTS },
    tunerBase: null,
    tunerScopes: new Set(['surface', 'text', 'action', 'border', 'accent', 'status']),

    // History (50-step deduped)
    history: [],
    historyIndex: -1,

    // Persistent store & per-site metadata
    store: null,
    siteMeta: createEmptySiteMeta(),
    coverage: { perfect: true, missingTokens: [] },
    extrapolateSourceTheme: null,
    pendingNewCatTokenKey: null,

    // GenUX held rack swatches
    genuxHeld: Object.create(null),
    genuxLastSeed: '#63231f',
  };

  let resettingTuner = false;
  let suppressTunerStatus = false;
  let wheelDiscKey = '';
  let lastModalTrigger = null;
  let liveStreamRaf = 0;
  // Two independent slots: the newest colour map and the pending structural
  // payload. Keeping them apart means a 60fps drag can never overwrite a
  // structural send that has not left yet (and vice versa).
  let pendingColors = null;
  let pendingCommit = null;
  let pendingStructure = null;
  let storeSaveTimer = null;
  let commitRenderTimer = null;
  const dirtyPanels = new Set();

  function showNotice(msg, tone = 'info') {
    const bar = $('cs-notice');
    if (!bar) return;
    if (!msg) {
      bar.hidden = true;
      bar.textContent = '';
      return;
    }
    bar.hidden = false;
    bar.dataset.tone = tone;
    bar.textContent = msg;
  }

  function shuffleStatus(msg) {
    const el = $('sh-status');
    if (el && el.textContent !== msg) el.textContent = msg;
  }

  function themeObject() {
    const out = {};
    TOKENS.forEach((t) => {
      out[t.key] = state.themeState[t.key] || PRESETS[0].tokens[t.key];
    });
    return out;
  }

  function activeContrastFloor(override) {
    if (override != null) return override;
    if (!state.contrastOn) return 0;
    if (state.shuffleMode === 'creative') return Number(state.creativeContrast ?? 3);
    return 4.5;
  }

  function currentGeneratorParams() {
    return normalizeGeneratorParams({
      hue: state.paletteParams.hue,
      chroma: state.paletteParams.chroma,
      harmony: state.harmony,
      spread: state.spread,
      lift: state.paletteParams.lift,
      gain: state.paletteParams.gain,
      gamma: state.paletteParams.gamma,
      temperature: state.paletteParams.temperature,
      // Generator tone is a free choice; `siteMode` no longer overrides it.
      mode: state.mode === 'light' ? 'light' : state.mode === 'dark' ? 'dark' : state.siteMode || 'dark',
    });
  }

  function adoptGeneratorParams(params) {
    const p = normalizeGeneratorParams(params);
    Object.assign(state.paletteParams, {
      hue: p.hue,
      chroma: p.chroma,
      lift: p.lift,
      gain: p.gain,
      gamma: p.gamma,
      temperature: p.temperature,
    });
    state.harmony = p.harmony;
    state.spread = p.spread;
    state.mode = p.mode;
    return p;
  }

  function resolverCtx(preserveBorders = false) {
    return {
      lockedTokens: state.lockedTokens,
      tokenLinks: state.tokenLinks,
      shuffleMode: state.shuffleMode,
      creativeRules: state.creativeRules,
      cohesionSig: state.cohesionSig,
      currentParams: currentGeneratorParams(),
      preserveBorders: preserveBorders || state.shuffleMode === 'creative',
    };
  }

  function cloneLinks(src = state.tokenLinks) {
    return JSON.parse(JSON.stringify(src || {}));
  }

  function setLockedFrom(list) {
    state.lockedTokens = new Set((Array.isArray(list) ? list : []).filter((k) => TOKEN_MAP[k]));
  }

  function defaultEditableToken() {
    const editable = (k) => !!TOKEN_MAP[k] && !state.lockedTokens.has(k) && linkModeFor(state.tokenLinks, k) === 'auto';
    if (editable('--accent-marker')) return '--accent-marker';
    if (editable('--primary-fill')) return '--primary-fill';
    const first = TOKENS.find((t) => editable(t.key));
    return first ? first.key : TOKENS[0].key;
  }

  // ---- Live Website Tab Bridge ----
  /** Invalidate the structural cache (scan, mode flip, or a siteMeta edit). */
  function markStructureDirty() {
    state.structureDirty = true;
  }

  /** Adopt a full projection (from a scan/rescan) as the new structural cache. */
  function adoptProjection(projected) {
    state.classifiedTokens = projected.classifiedTokens || [];
    state.siteTokens = projected.siteTokens || {};
    state.selectors = projected.selectors || {};
    state.bindings = projected.bindings || [];
    state.structureDirty = false;
    state.classifiedSiteMode = state.siteMode;
    state.structureVersion += 1;
  }

  /**
   * Two-tier projection + streaming.
   *
   * Structural tier: classification of every site token plus the selector map
   * and the ~900 hardcoded-declaration bindings. Rebuilt only after a scan, a
   * site mode flip, or a siteMeta edit.
   *
   * Value tier: just the `{ tokenKey: cssValue }` map. This is the only work a
   * slider frame does, and the only thing sent over `chrome.tabs.sendMessage`.
   */
  function projectAndStreamToTab(isLiveDraft = true, opts = {}) {
    const final = opts.final === true;
    const engine = themeObject();
    const structural =
      state.structureDirty ||
      !state.classifiedTokens.length ||
      state.classifiedSiteMode !== state.siteMode;

    if (structural) {
      const projected = projectThemeToSite(engine, state.scannedTokens, state.siteMode, state.siteMeta, {
        existingSiteTokens: state.siteTokens,
      });
      adoptProjection(projected);
    } else {
      state.siteTokens = projectColorsOnly(
        engine,
        state.classifiedTokens,
        state.siteMode,
        state.siteMeta,
        state.siteTokens,
      );
    }

    if (state.targetTabId == null) return;

    pendingColors = { siteTokens: state.siteTokens, isLiveDraft };
    // A commit frame (drag end, shuffle, undo, link edit) carries the small
    // non-structural half — engine palette, links, locks — so the tab's draft
    // never goes stale. It still never carries selectors or bindings.
    if (final) {
      pendingCommit = {
        engineTokens: engine,
        links: cloneLinks(),
        locked: [...state.lockedTokens],
        mode: state.siteMode,
        siteMeta: state.siteMeta,
      };
    }
    if (structural || state.sentStructureVersion !== state.structureVersion) {
      pendingStructure = {
        selectors: state.selectors,
        bindings: state.bindings,
      };
      state.sentStructureVersion = state.structureVersion;
    }

    if (liveStreamRaf) return;
    liveStreamRaf = requestAnimationFrame(() => {
      liveStreamRaf = 0;
      if (!pendingColors || state.targetTabId == null) return;
      const colors = pendingColors;
      const commit = pendingCommit;
      const structure = pendingStructure;
      pendingColors = null;
      pendingCommit = null;
      pendingStructure = null;
      // Drag frames carry values only: no engine palette, links, selectors,
      // bindings or siteMeta. Everything else is sent on commit/structure.
      const payload = {
        type: MSG.APPLY_LIVE_THEME,
        siteTokens: colors.siteTokens,
        isLiveDraft: colors.isLiveDraft,
      };
      if (commit) Object.assign(payload, commit);
      if (structure) Object.assign(payload, structure);
      if (!commit && !structure) payload.isDragFrame = true;
      chrome.tabs
        .sendMessage(state.targetTabId, payload)
        .then((resp) => {
          if ((commit || structure) && resp && resp.diagnostics) {
            state.diagnostics = resp.diagnostics;
            renderHeaderStatus();
          }
        })
        .catch(() => {});
    });
  }

  function schedulePersistPrefs() {
    clearTimeout(storeSaveTimer);
    storeSaveTimer = setTimeout(async () => {
      if (!state.store) return;
      state.store.enginePrefs = {
        ...state.store.enginePrefs,
        harmony: state.harmony,
        spread: state.spread,
        paletteParams: { ...state.paletteParams },
        shuffleMode: state.shuffleMode,
        pastelTone: state.pastelTone,
        creativeRules: { ...state.creativeRules },
        creativeContrast: state.creativeContrast,
        contrastOn: state.contrastOn,
        playSpeed: state.playSpeed,
        shuffleBounds: { ...state.shuffleBounds },
        randomizeSelection: { ...state.randomizeSelection },
        readoutFormat: state.readoutFormat,
      };
      await saveStore(state.store);
    }, 250);
  }

  async function saveCurrentSiteMeta() {
    if (!state.siteKey) return;
    state.siteMeta = await updateSiteMeta(state.siteKey, state.siteMeta);
    // Any persisted siteMeta change (category, pin, nickname, link, lock) can
    // change how tokens are classified, so the structural cache is invalid.
    markStructureDirty();
  }

  // ---- Single Write Seam ----
  function applyToken(key, value, record = true, writeStorage = true) {
    if (!TOKEN_MAP[key] || typeof value !== 'string' || state.lockedTokens.has(key)) return;
    state.tunerBase = null;
    resetTunerSliders();
    delete state.preLinkValues[key];
    const preserveBorders = state.shuffleMode === 'creative';
    const res1 = resolveTheme({ ...themeObject(), [key]: value }, resolverCtx(preserveBorders));
    state.cohesionSig = res1.cohesionSig;
    let next = res1.theme;
    const floor = activeContrastFloor();
    if (floor > 0) {
      const enforced = enforceThemeContrast(next, floor, resolverCtx(preserveBorders));
      const res2 = resolveTheme(enforced, resolverCtx(preserveBorders));
      state.cohesionSig = res2.cohesionSig;
      next = res2.theme;
    }
    Object.entries(next).forEach(([k, v]) => {
      state.themeState[k] = v;
    });
    projectAndStreamToTab(true, { final: record });
    if (record) pushHistory();
    if (writeStorage) schedulePersistPrefs();
    // Drag frames (record === false) must not rebuild three large lists.
    if (record) {
      renderTokens();
      renderSiteTokens();
      renderScopes();
    } else {
      renderDragFrame();
    }
  }

  function applyMany(next, record = true, options = {}) {
    const {
      writeStorage = true,
      render = true,
      protectLocked = false,
      resetTunerBase = true,
      preserveBorders = false,
      minContrast = null,
    } = options;

    Object.keys(next).forEach((k) => {
      delete state.preLinkValues[k];
    });
    if (resetTunerBase) {
      state.tunerBase = null;
      resetTunerSliders();
    }

    const keepBorders = preserveBorders || state.shuffleMode === 'creative';
    const res1 = resolveTheme(next, resolverCtx(keepBorders));
    state.cohesionSig = res1.cohesionSig;
    let final = res1.theme;

    const floor = activeContrastFloor(minContrast);
    if (floor > 0) {
      final = enforceThemeContrast(final, floor, resolverCtx(keepBorders));
    }
    if (protectLocked) {
      final = { ...final };
      TOKENS.forEach((t) => {
        if (state.lockedTokens.has(t.key) && t.key in next) final[t.key] = next[t.key];
      });
    }
    const res2 = resolveTheme(final, resolverCtx(keepBorders));
    state.cohesionSig = res2.cohesionSig;
    final = res2.theme;

    Object.entries(final).forEach(([k, v]) => {
      state.themeState[k] = v;
    });

    projectAndStreamToTab(true, { final: record });
    if (record) pushHistory();
    if (writeStorage) schedulePersistPrefs();
    if (render === 'fast') renderDragFrame();
    else if (render) renderAll();
  }

  // ---- 50-Step Deduped History ----
  function pushHistory() {
    const snap = {
      theme: { ...state.themeState },
      links: cloneLinks(),
      locked: [...state.lockedTokens],
      siteManual: { ...(state.siteMeta.manualOverrides || {}) },
    };
    if (state.historyIndex >= 0 && JSON.stringify(state.history[state.historyIndex]) === JSON.stringify(snap)) {
      return;
    }
    state.history = state.history.slice(0, state.historyIndex + 1);
    state.history.push(snap);
    if (state.history.length > 50) state.history.shift();
    state.historyIndex = state.history.length - 1;
    syncHistoryButtons();
  }

  function jumpHistory(index) {
    if (index < 0 || index >= state.history.length) return;
    state.tunerBase = null;
    resetTunerSliders();
    state.historyIndex = index;
    const snap = state.history[index];
    state.themeState = { ...snap.theme };
    state.tokenLinks = cloneLinks(snap.links);
    setLockedFrom(snap.locked || []);
    state.siteMeta.manualOverrides = { ...(snap.siteManual || {}) };
    saveCurrentSiteMeta();
    projectAndStreamToTab(true, { final: true });
    syncHistoryButtons();
    schedulePersistPrefs();
    renderAll();
  }

  function syncHistoryButtons() {
    const u = $('sh-undo');
    const r = $('sh-redo');
    if (u) {
      u.disabled = state.historyIndex <= 0;
      u.title = u.disabled ? 'No earlier snapshot' : 'Undo the last theme write';
    }
    if (r) {
      r.disabled = state.historyIndex >= state.history.length - 1;
      r.title = r.disabled ? 'No later snapshot' : 'Redo the undone theme write';
    }
  }

  // ---- Link Map Actions ----
  function linkBaseTheme() {
    const base = { ...themeObject() };
    Object.keys(state.preLinkValues).forEach((k) => {
      if (linkModeFor(state.tokenLinks, k) === 'auto' && state.preLinkValues[k] != null) {
        base[k] = state.preLinkValues[k];
      }
    });
    return base;
  }

  function commitLinkState() {
    const preserveBorders = state.shuffleMode === 'creative';
    const res1 = resolveTheme(linkBaseTheme(), resolverCtx(preserveBorders));
    state.cohesionSig = res1.cohesionSig;
    let next = res1.theme;
    const floor = activeContrastFloor();
    if (floor > 0) {
      const enforced = enforceThemeContrast(next, floor, resolverCtx(preserveBorders));
      const res2 = resolveTheme(enforced, resolverCtx(preserveBorders));
      state.cohesionSig = res2.cohesionSig;
      next = res2.theme;
    }
    Object.entries(next).forEach(([k, v]) => {
      state.themeState[k] = v;
    });
    projectAndStreamToTab(true, { final: true });
    state.tunerBase = null;
    resetTunerSliders();
    pushHistory();
    schedulePersistPrefs();
    renderAll();
  }

  function setTokenLink(key, value) {
    if (!TOKEN_MAP[key] || state.lockedTokens.has(key)) return;
    const wasAuto = linkModeFor(state.tokenLinks, key) === 'auto';
    let nextLink = null;
    if (value === 'none' || value === 'transparent') nextLink = { mode: value, source: null };
    else if (value.startsWith('link:') && TOKEN_MAP[value.slice(5)] && value.slice(5) !== key) {
      nextLink = { mode: 'link', source: value.slice(5) };
    }
    if (nextLink) {
      if (wasAuto) state.preLinkValues[key] = state.themeState[key];
      state.tokenLinks[key] = nextLink;
    } else {
      delete state.tokenLinks[key];
      if (state.preLinkValues[key] == null) {
        state.preLinkValues[key] = autonomousValueFor(key, themeObject(), currentGeneratorParams());
      }
    }
    commitLinkState();
    if (!nextLink) delete state.preLinkValues[key];
  }

  function clearAllLinks() {
    Object.keys(state.tokenLinks).forEach((k) => {
      if (!state.lockedTokens.has(k)) delete state.tokenLinks[k];
    });
    state.preLinkValues = {};
    commitLinkState();
  }

  // ---- Color Wheel & Editor ----
  const WHEEL_CHROMA_MAX = SLIDER_SPEC['ed-c'].max;

  function maxChromaAt(l, h) {
    let c = WHEEL_CHROMA_MAX;
    while (c > 0 && isGamutClipped(l, c, h)) c = Math.max(0, Math.round((c - 0.004) * 1000) / 1000);
    return c;
  }

  function wheelGeometry() {
    const wheel = $('ed-wheel');
    const rect = wheel.getBoundingClientRect();
    const layoutW = wheel.offsetWidth || rect.width;
    const scale = layoutW ? rect.width / layoutW : 1;
    const cs = getComputedStyle(wheel);
    const bl = parseFloat(cs.borderLeftWidth) || 0;
    const bt = parseFloat(cs.borderTopWidth) || 0;
    return {
      originX: rect.left + bl * scale,
      originY: rect.top + bt * scale,
      scale,
      radius: (wheel.clientWidth || layoutW) / 2,
    };
  }

  function paintWheelDisc() {
    const wheel = $('ed-wheel');
    const canvas = $('ed-wheel-canvas');
    if (!wheel || !canvas || !wheel.clientWidth) return;
    const size = Math.max(1, Math.round(wheel.clientWidth));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const key = size + '|' + state.editorColor.l.toFixed(3) + '|' + dpr;
    if (key === wheelDiscKey) return;
    wheelDiscKey = key;
    const px = Math.round(size * dpr);
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(px, px);
    const R = size / 2;
    const L = state.editorColor.l;
    const ceiling = new Float32Array(361);
    for (let h = 0; h <= 360; h++) ceiling[h] = maxChromaAt(L, h);
    for (let y = 0; y < px; y++) {
      const cy = (y + 0.5) / dpr - R;
      for (let x = 0; x < px; x++) {
        const cx = (x + 0.5) / dpr - R;
        const i = (y * px + x) * 4;
        const d = Math.hypot(cx, cy);
        if (d > R) {
          img.data[i + 3] = 0;
          continue;
        }
        let h = (Math.atan2(cy, cx) * 180) / Math.PI;
        if (h < 0) h += 360;
        const c = Math.min(1, d / R) * ceiling[Math.round(h) % 360];
        const rgb = parseAnyColor(oklchToCss(L, c, h));
        // Use fast direct sRGB conversion via oklchToHex/parse or oklchToRgb
        const hex = oklchToHex(L, c, h);
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        img.data[i] = r;
        img.data[i + 1] = g;
        img.data[i + 2] = b;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    ctx.lineWidth = 1;
    [1 / 3, 2 / 3].forEach((f) => {
      ctx.beginPath();
      ctx.arc(R, R, R * f, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,.22)';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(R, R, R * f, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,.20)';
      ctx.stroke();
    });
  }

  function updateWheelThumb() {
    const dot = $('ed-wheel-dot');
    const wheel = $('ed-wheel');
    if (!dot || !wheel || !wheel.clientWidth) return;
    const g = wheelGeometry();
    const { l, c, h } = state.editorColor;
    const ceiling = maxChromaAt(l, h);
    const r = g.radius * (ceiling > 0 ? clamp(c / ceiling, 0, 1) : 0);
    const a = (h * Math.PI) / 180;
    dot.style.left = g.radius + r * Math.cos(a) + 'px';
    dot.style.top = g.radius + r * Math.sin(a) + 'px';
    dot.style.background = oklchToCss(l, c, h);
  }

  function setSliderOutput(id, value) {
    const out = $(id + '-val');
    const spec = SLIDER_SPEC[id];
    if (out && spec) out.textContent = spec.format(value);
  }

  function updateReadout() {
    const { l, c, h, a = 1 } = state.editorColor;
    const css = formatOklchAs({ l, c, h, a }, 'oklch');
    const hex = oklchToHex(l, c, h);
    if ($('ed-swatch')) $('ed-swatch').style.background = css;
    if ($('ed-hex')) $('ed-hex').value = hex;
    if ($('ed-oklch')) $('ed-oklch').textContent = formatOklchAs({ l, c, h, a }, state.readoutFormat);

    const clipped = isGamutClipped(l, c, h);
    const badge = $('ed-gamut');
    if (badge) {
      badge.textContent = clipped ? 'GAMUT CLIP' : 'IN GAMUT';
      badge.className = 'ntb-badge' + (clipped ? ' is-clip' : '');
      badge.dataset.tone = clipped ? 'wip' : 'ready';
    }
    const ratio = getContrastRatio(oklchToCss(l, c, h), '#ffffff');
    const cb = $('ed-contrast');
    if (cb) {
      cb.textContent = `AA vs white ${ratio.toFixed(1)}:1`;
      cb.className = 'ntb-badge ' + (ratio >= 4.5 ? 'is-pass' : 'is-clip');
      cb.dataset.tone = ratio >= 4.5 ? 'ready' : 'wip';
    }

    const targetName = $('ed-target-name');
    const targetKey = $('ed-target-key');
    if (state.editorTargetType === 'site' && state.activeSiteTokenKey) {
      const nick = state.siteMeta.nicknames[state.activeSiteTokenKey];
      if (targetName) targetName.textContent = nick || 'Site variable';
      if (targetKey) targetKey.textContent = state.activeSiteTokenKey;
    } else {
      const key = state.activeTokenKey;
      if (targetName) targetName.textContent = key && TOKEN_MAP[key] ? TOKEN_MAP[key].label : 'No token selected';
      if (targetKey) targetKey.textContent = key || '\u2014';
    }

    document.querySelectorAll('#ed-format-tabs [data-fmt]').forEach((btn) => {
      const on = btn.dataset.fmt === state.readoutFormat;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });

    paintWheelDisc();
    updateWheelThumb();

    const wheel = $('ed-wheel');
    if (wheel) {
      const now = Math.min(359, Math.max(0, Math.round(h)));
      wheel.setAttribute('aria-valuenow', String(now));
      wheel.setAttribute('aria-valuetext', `Hue ${now} degrees, chroma ${Number(c).toFixed(3)}`);
    }

    const wrap = $('ed-l') && $('ed-l').closest('.lg-slider');
    const track = wrap && wrap.querySelector('.lg-slider-track');
    if (track) {
      const mid = oklchToHex(0.55, Math.min(c, 0.2), h);
      track.style.background = `linear-gradient(90deg, #000 0%, ${mid} 50%, #fff 100%)`;
    }
  }

  function renderEditor() {
    const { l, c, h, a = 1 } = state.editorColor;
    if ($('ed-l')) $('ed-l').value = l;
    if ($('ed-c')) $('ed-c').value = c;
    if ($('ed-h')) $('ed-h').value = h;
    if ($('ed-a')) $('ed-a').value = a;
    setSliderOutput('ed-l', l);
    setSliderOutput('ed-c', c);
    setSliderOutput('ed-h', h);
    if ($('ed-a-val')) $('ed-a-val').textContent = Math.round(a * 100) + '%';
    updateReadout();
    const shades = $('ed-shades');
    if (shades) {
      shades.innerHTML = Array.from({ length: 20 }, (_, i) => {
        const t = i / 19;
        const sl = clamp(0.98 - t * 0.92, 0, 1);
        return `<div style="background:${oklchToCss(sl, c, h)}"></div>`;
      }).join('');
    }
  }

  function setEditor(patch) {
    state.editorColor = { ...state.editorColor, ...patch };
    state.editorColor.l = clamp(state.editorColor.l, 0, 1);
    state.editorColor.c = clamp(state.editorColor.c, 0, 0.4);
    state.editorColor.h = clamp(state.editorColor.h, 0, 360);
    state.editorColor.a = clamp(state.editorColor.a != null ? state.editorColor.a : 1, 0, 1);
    renderEditor();
  }

  function liveTokenEdit(record) {
    if (state.editorTargetType === 'site' && state.activeSiteTokenKey) {
      const key = state.activeSiteTokenKey;
      if ((state.siteMeta.locked || []).includes(key)) return false;
      const tok = state.classifiedTokens.find((t) => t.key === key);
      const serialized = serializeTokenColor(state.editorColor, tok ? tok.formatKind : 'color', tok ? tok.rawValue : '');
      state.siteMeta.manualOverrides[key] = serialized;
      projectAndStreamToTab(true, { final: record });
      if (record) renderSiteTokens();
      else renderDragFrame();
      if (record) {
        pushHistory();
        saveCurrentSiteMeta();
      }
      return true;
    }
    if (!state.activeTokenKey || state.lockedTokens.has(state.activeTokenKey)) return false;
    const { l, c, h } = state.editorColor;
    applyToken(state.activeTokenKey, oklchToCss(l, c, h), record, record);
    return true;
  }

  function selectCanonicalToken(key) {
    state.editorTargetType = 'canonical';
    state.activeTokenKey = key;
    state.activeSiteTokenKey = null;
    const ok = parseOklch(state.themeState[key]) || hexToOklch(state.themeState[key]);
    if (ok) {
      state.editorColor = { ...ok, a: 1 };
      renderEditor();
    }
    renderTokens();
    renderSiteTokens();
  }

  function selectSiteToken(key) {
    const tok = state.classifiedTokens.find((t) => t.key === key);
    if (!tok) return;
    state.editorTargetType = 'site';
    state.activeSiteTokenKey = key;
    const currentVal = state.siteTokens[key] || tok.computedValue || tok.rawValue;
    const parsed = parseAnyColor(currentVal) || tok.originalOklch || { l: 0.5, c: 0.1, h: 0, a: 1 };
    state.editorColor = { ...parsed };
    renderEditor();
    renderTokens();
    renderSiteTokens();
    // Switch to Editor tab automatically so user can immediately edit
    activateToolTab('editor');
  }

  // ---- Generator & GenUX ----
  function renderGenerator() {
    const p = state.paletteParams;
    const colors = generateAdvancedPalette(p);
    const pal = $('gen-palette');
    if (pal) {
      pal.innerHTML = colors.map((c, i) => `<div data-index="${i}" style="background:${c}" title="${c}"></div>`).join('');
    }
    ['h', 'c', 'spread', 'lift', 'gamma', 'gain', 'temp'].forEach((k) => {
      const id = 'gen-' + k;
      const el = $(id);
      if (!el) return;
      const val = k === 'spread' ? state.spread : p[SLIDER_SPEC[id].param];
      el.value = val;
      setSliderOutput(id, val);
    });
    if ($('genux-h')) {
      $('genux-h').value = p.hue;
      if ($('genux-h-val')) $('genux-h-val').textContent = String(Math.round(p.hue));
    }
    if ($('genux-c')) {
      $('genux-c').value = p.chroma;
      if ($('genux-c-val')) $('genux-c-val').textContent = Number(p.chroma).toFixed(3);
    }

    document.querySelectorAll('#gen-harmonies .ntb-chip').forEach((b) => {
      const on = b.dataset.harmony === state.harmony;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#gen-mode .ntb-chip').forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#genux-tone [data-tone]').forEach((b) => {
      const on = b.dataset.tone === state.mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    buildGenuxRack(colors);
  }

  function buildGenuxRack(colors) {
    const host = $('genux-swatch-rack');
    if (!host || !colors.length) return;
    if (host.childElementCount !== colors.length) {
      host.innerHTML = colors
        .map(
          (_, i) => `<div class="ntb-genux-row" data-genux-row="${i}">
          <button type="button" class="ntb-genux-chip lg-glass" data-genux-act="edit" data-index="${i}"></button>
          <span class="ntb-genux-info"><code class="ntb-genux-hex"></code><span class="ntb-genux-aa"></span></span>
          <span class="ntb-genux-acts">
            <button type="button" class="ntb-genux-icon lg-glass" data-genux-act="hex" title="Copy hex">HEX</button>
            <button type="button" class="ntb-genux-icon lg-glass" data-genux-act="oklch" title="Copy OKLCH">OKL</button>
            <button type="button" class="ntb-genux-icon lg-glass" data-genux-act="base" title="Use as base">BASE</button>
            <button type="button" class="ntb-genux-icon lg-glass" data-genux-act="hold" aria-pressed="false" title="Hold colour">HOLD</button>
          </span>
        </div>`,
        )
        .join('');
    }
    const appBg = state.themeState['--app-bg'] || 'oklch(0.14 0.005 60)';
    let pass = 0;
    colors.forEach((rawColor, i) => {
      const row = host.querySelector(`[data-genux-row="${i}"]`);
      if (!row) return;
      const color = Object.prototype.hasOwnProperty.call(state.genuxHeld, i) ? state.genuxHeld[i] : rawColor;
      row.dataset.color = color;
      const ok = parseOklch(color);
      const hex = ok ? oklchToHex(ok.l, ok.c, ok.h) : color;
      const ratio = getContrastRatio(color, appBg);
      const chip = row.querySelector('[data-genux-act="edit"]');
      chip.style.background = color;
      row.querySelector('.ntb-genux-hex').textContent = hex;
      const aa = row.querySelector('.ntb-genux-aa');
      if (Number.isFinite(ratio)) {
        if (ratio >= 4.5) pass += 1;
        aa.textContent = `${ratio.toFixed(1)}:1 ${ratio >= 4.5 ? 'AA' : 'low'}`;
        aa.dataset.tone = ratio >= 4.5 ? 'ready' : 'wip';
      }
      const on = Object.prototype.hasOwnProperty.call(state.genuxHeld, i);
      const hold = row.querySelector('[data-genux-act="hold"]');
      hold.setAttribute('aria-pressed', String(on));
      hold.classList.toggle('is-active', on);
      row.classList.toggle('is-held', on);
    });
    const summary = $('genux-contrast-summary');
    if (summary) summary.textContent = `${pass}/${colors.length} steps AA on App Background`;
  }

  function paletteToTheme() {
    // No siteMode override here: the selected Dark/Light generator tone is what
    // gets generated, then projected onto the site semantically by the
    // projector (so a dark palette on a light page still maps background to
    // `--app-bg` and ink to `--text-primary`).
    const params = currentGeneratorParams();
    const generated = generateCohesiveTheme(params);
    const next = { ...themeObject() };
    TOKENS.forEach((t) => {
      if (!state.lockedTokens.has(t.key)) next[t.key] = generated[t.key];
    });
    return next;
  }

  function generateTheme() {
    applyMany(paletteToTheme(), true, { protectLocked: true });
  }

  function randomizeGeneratorParams() {
    const next = currentGeneratorParams();
    RANDOMIZE_PARAMS.forEach(({ key }) => {
      if (state.randomizeSelection[key] !== false) {
        const val = randomParamValue(key, null);
        if (val !== null) next[key] = val;
      }
    });
    // "Randomize mode" may flip the generator tone freely; it is not pinned to
    // the site's own mode.
    return adoptGeneratorParams(next);
  }

  function randomizeAndApply() {
    randomizeGeneratorParams();
    renderGenerator();
    generateTheme();
  }

  function onParamInput() {
    if (state.livePreview) {
      applyMany(paletteToTheme(), false, { writeStorage: false, protectLocked: true, render: 'fast' });
    } else {
      renderGenerator();
    }
  }

  function onParamCommit() {
    if (state.livePreview) {
      // Finalise: drag frames send colours only, so the committed palette
      // (engine tokens) needs one small commit frame to reach the tab's draft.
      projectAndStreamToTab(true, { final: true });
      pushHistory();
      schedulePersistPrefs();
    }
  }

  // ---- Shuffler & Creative & Tuner ----
  const MODE_HELP = {
    full: 'Full theme: cohesive family. Hue and accent relationship move on every shuffle.',
    pastel: 'Pastel: gamut-balanced soft palettes with tinted ink text and crisp elevation.',
    rich: 'Rich: saturated family. Deeper surfaces and stronger accents.',
    creative: 'Creative sandbox: choose which rules to break and readability floor.',
  };

  function syncCreativePanelUI() {
    const pWrap = $('sh-pastel-tone-wrap');
    if (pWrap) pWrap.hidden = state.shuffleMode !== 'pastel';
    document.querySelectorAll('#sh-pastel-tone [data-pastel-tone]').forEach((btn) => {
      const on = btn.dataset.pastelTone === state.pastelTone;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });

    const panel = $('sh-creative-panel');
    if (panel) panel.hidden = state.shuffleMode !== 'creative';
    document.querySelectorAll('#sh-creative-rules [data-creative-rule]').forEach((btn) => {
      const on = !!(state.creativeRules && state.creativeRules[btn.dataset.creativeRule]);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#sh-creative-contrast [data-creative-contrast]').forEach((btn) => {
      const on = Number(state.creativeContrast) === Number(btn.dataset.creativeContrast);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  function applyCohesiveSeed(seed, record, writeStorage) {
    const grid = adoptGeneratorParams(seed);
    // The generator tone is the user's creative choice: designing a Dark theme
    // for a light site (or a Light Pastel palette for a dark one) is fully
    // supported. `state.siteMode` only gates storage and auto-matching.
    const effective = { ...seed, ...grid, mode: grid.mode };
    if (effective.pastel) {
      effective.pastelTone = state.pastelTone || effective.pastelTone;
      state.lastPastelHue = effective.hue;
    }
    const generated = effective.creative === true ? generateCreativeTheme(effective) : generateCohesiveTheme(effective);
    const next = {};
    TOKENS.forEach((t) => {
      if (!state.lockedTokens.has(t.key)) next[t.key] = generated[t.key];
    });
    applyMany({ ...themeObject(), ...next }, record, {
      protectLocked: true,
      writeStorage: writeStorage !== false,
      preserveBorders: effective.creative === true,
    });
    // No-history paths (pastel-tone chips, autoplay) still finalise the palette
    // in the tab with one small commit frame.
    if (!record) projectAndStreamToTab(true, { final: true });
    renderGenerator();
  }

  function shuffleByMode() {
    const mode = state.shuffleMode || 'full';
    const label = mode === 'pastel' ? 'Pastel' : mode === 'rich' ? 'Rich' : mode === 'creative' ? 'Creative' : 'Full theme';
    if (mode === 'full') {
      randomizeAndApply();
    } else {
      const seed = buildModeSeed(mode, currentGeneratorParams(), {
        pastelTone: state.pastelTone,
        lastPastelHue: state.lastPastelHue,
        creativeRules: state.creativeRules,
        siteMode: state.siteMode,
      });
      applyCohesiveSeed(seed, true, true);
    }
    shuffleStatus(`${label} shuffled.`);
  }

  function shuffleWithin() {
    const { next, degraded } = shuffleWithinTheme(
      themeObject(),
      state.lockedTokens,
      state.tokenLinks,
      activeContrastFloor(),
    );
    if (!next) {
      shuffleStatus('No rearrangement available; colours unchanged.');
      return;
    }
    applyMany(next, true, {
      protectLocked: true,
      preserveBorders: true,
      ...(degraded ? { minContrast: 0 } : {}),
    });
    shuffleStatus(
      degraded
        ? 'Shuffled current palette (locked token limits contrast).'
        : 'Shuffled within theme using only the current palette.',
    );
  }

  function smartShuffle() {
    const b = state.shuffleBounds;
    const mode = state.siteMode || 'dark';
    const next = themeObject();
    TOKENS.forEach((t) => {
      if (!state.lockedTokens.has(t.key)) next[t.key] = generateSmartTokenColor(t.key, b, true, mode);
    });
    applyMany(next, true, { protectLocked: true });
  }

  function autoplayStep() {
    const mode = state.shuffleMode || 'full';
    if (mode === 'full') {
      randomizeGeneratorParams();
      renderGenerator();
      applyCohesiveSeed(currentGeneratorParams(), false, false);
    } else {
      const seed = buildModeSeed(mode, currentGeneratorParams(), {
        pastelTone: state.pastelTone,
        lastPastelHue: state.lastPastelHue,
        creativeRules: state.creativeRules,
        siteMode: state.siteMode,
      });
      applyCohesiveSeed(seed, false, false);
    }
  }

  function toggleAutoplay() {
    state.isPlaying = !state.isPlaying;
    const btn = $('sh-play');
    if (btn) {
      btn.setAttribute('aria-pressed', String(state.isPlaying));
      btn.textContent = state.isPlaying ? 'Autoplay: on' : 'Autoplay: off';
    }
    if (state.isPlaying) {
      state.playTimer = setInterval(autoplayStep, clamp(state.playSpeed, 1, 10) * 1000);
      shuffleStatus(`Autoplay on (${state.playSpeed}s interval, no history churn).`);
    } else {
      clearInterval(state.playTimer);
      state.playTimer = null;
      shuffleStatus('Autoplay off.');
    }
  }

  function resetTunerSliders() {
    resettingTuner = true;
    TUNER_IDS.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.value = String(TUNER_DEFAULTS[id]);
      setSliderOutput(id, TUNER_DEFAULTS[id]);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    resettingTuner = false;
  }

  function readTunerValues() {
    const out = {};
    TUNER_IDS.forEach((id) => {
      const el = $(id);
      out[id] = el ? parseFloat(el.value) : TUNER_DEFAULTS[id];
    });
    return out;
  }

  function previewTuner() {
    const base = state.tunerBase || themeObject();
    const next = computeTunerProposal(base, readTunerValues(), state.lockedTokens, state.tunerScopes);
    // 'fast' = drag tier: colour-only projection + in-place readouts.
    applyMany(next, false, { writeStorage: false, protectLocked: true, resetTunerBase: false, render: 'fast' });
  }

  function commitTuner() {
    previewTuner();
    // Finalise: send the committed palette so the tab's draft matches the UI.
    projectAndStreamToTab(true, { final: true });
    pushHistory();
    schedulePersistPrefs();
  }

  // ---- Rendering ----
  function renderTokens() {
    const list = $('ntb-token-list');
    const pillsHost = $('ntb-group-locks');
    if (!list) return;
    const { rowsHtml, groupPillsHtml } = renderCanonicalTokensMarkup(state);
    list.innerHTML = rowsHtml;
    if (pillsHost) pillsHost.innerHTML = groupPillsHtml;
  }

  function renderSiteTokens() {
    const host = $('cs-site-token-list');
    if (!host) return;
    const filterHost = $('cs-site-cats');
    if (filterHost) {
      const custom = state.siteMeta.customCategories || [];
      const cats = ['ALL', ...ALL_DEFAULT_CATEGORIES, ...custom.filter((c) => !ALL_DEFAULT_CATEGORIES.includes(c))];
      filterHost.innerHTML = cats
        .map((c) => {
          const count =
            c === 'ALL'
              ? state.classifiedTokens.length
              : state.classifiedTokens.filter((t) => t.category === c).length;
          if (c !== 'ALL' && count === 0) return '';
          const on = state.siteCategoryFilter === c;
          return `<button type="button" class="ntb-chip ${on ? 'is-active' : ''}" data-site-cat="${esc(c)}" aria-pressed="${on}">${c === 'ALL' ? 'All' : esc(c)} (${count})</button>`;
        })
        .join('');
    }
    host.innerHTML = renderSiteTokensMarkup(state.classifiedTokens, state.siteTokens, state.siteMeta, {
      searchQuery: state.siteSearch,
      categoryFilter: state.siteCategoryFilter,
      activeSiteTokenKey: state.editorTargetType === 'site' ? state.activeSiteTokenKey : null,
      readoutFormat: state.readoutFormat,
      collapsedGroups: state.collapsedSiteGroups,
      expandedTokens: state.expandedSiteTokens,
    });
  }

  function renderLibrary() {
    const host = $('ntb-library-list');
    if (!host) return;
    const q = $('tk-search') ? $('tk-search').value : '';
    host.innerHTML = renderLibraryMarkup(state.store, PRESETS, q, state.siteMode);
  }

  function renderScopes() {
    renderScopesViews($, state);
  }

  function renderLinkEditor() {
    const list = $('link-editor-list');
    if (!list) return;
    const linkOptions = (key) => {
      const modes = [
        ['auto', 'Auto'],
        ['none', 'None'],
        ['transparent', 'Transparent'],
      ]
        .map(([v, label]) => `<option value="${v}">${label}</option>`)
        .join('');
      const targets = TOKENS.filter((t) => t.key !== key)
        .map((t) => `<option value="link:${t.key}">${esc(t.label)}</option>`)
        .join('');
      return modes + '<optgroup label="Follow canonical role">' + targets + '</optgroup>';
    };

    if (list.dataset.built !== '1') {
      const rows = [];
      TOKEN_GROUPS.forEach((group) => {
        rows.push(`<li class="ntb-link-group" aria-hidden="true">${esc(group)}</li>`);
        TOKENS.filter((t) => t.group === group).forEach((t) => {
          const id = 'link-follow-' + t.key.replace(/^--/, '');
          rows.push(`<li class="ntb-link-row" data-link-row="${t.key}">
            <span class="ntb-link-swatch" aria-hidden="true"></span>
            <span class="ntb-link-name"><strong>${esc(t.label)}</strong><code>${esc(t.key)}</code></span>
            <label class="ntb-link-follows" for="${id}">Follows</label>
            <select id="${id}" class="ntb-link-select" data-link-edit="${t.key}">${linkOptions(t.key)}</select>
          </li>`);
        });
      });
      list.innerHTML = rows.join('');
      list.dataset.built = '1';
    }

    TOKENS.forEach((t) => {
      const row = list.querySelector(`[data-link-row="${t.key}"]`);
      if (!row) return;
      const sel = row.querySelector('select');
      const link = state.tokenLinks[t.key];
      const val = link && link.mode === 'link' ? 'link:' + link.source : linkModeFor(state.tokenLinks, t.key);
      if (sel.value !== val) sel.value = val;
      const locked = state.lockedTokens.has(t.key);
      sel.disabled = locked;
      row.querySelector('.ntb-link-swatch').style.background = state.themeState[t.key] || '#333';
      row.classList.toggle('is-active', state.activeTokenKey === t.key);
    });
  }

  function renderHeaderStatus() {
    if ($('cs-site-host')) $('cs-site-host').textContent = state.hostname || 'No active webpage';
    if ($('cs-mode-badge')) {
      $('cs-mode-badge').textContent = state.siteMode === 'light' ? 'Light mode' : 'Dark mode';
      $('cs-mode-badge').dataset.mode = state.siteMode;
    }
    if ($('cs-token-count')) {
      const total = state.scannedTokens.length;
      const inj = state.diagnostics?.injectedCount || Object.keys(state.siteTokens || {}).length;
      const stub = state.diagnostics?.stubbornCount || 0;
      const ver = state.diagnostics?.verifiedChangedCount || 0;
      const countEl = $('cs-token-count');
      if (total > 0 && inj > 0) {
        // Compact pill: the full breakdown stays in the tooltip.
        countEl.textContent = `${inj}/${total}`;
        countEl.title = `Applied ${inj} of ${total} scanned · Forced cascade: ${stub} · Verified DOM: ${ver}`;
      } else {
        countEl.textContent = `${total} tokens`;
        countEl.title = `Scanned ${total} CSS color tokens`;
      }
    }
    const pauseBtn = $('cs-pause-btn');
    if (pauseBtn) {
      pauseBtn.textContent = state.paused ? 'Paused' : 'Live ON';
      pauseBtn.setAttribute('aria-pressed', String(!state.paused));
      pauseBtn.classList.toggle('is-active', !state.paused);
    }
    const inspBtn = $('cs-inspect-btn');
    if (inspBtn) {
      inspBtn.setAttribute('aria-pressed', String(state.inspectorOn));
      inspBtn.classList.toggle('is-active', state.inspectorOn);
      inspBtn.textContent = state.inspectorOn ? 'Inspecting (Esc)' : 'Inspect';
    }
    const covBanner = $('cs-coverage-banner');
    if (covBanner) {
      if (state.coverage && !state.coverage.perfect && state.coverage.missingTokens.length > 0) {
        covBanner.hidden = false;
        const cntEl = $('cs-coverage-count');
        if (cntEl) cntEl.textContent = String(state.coverage.missingTokens.length);
      } else {
        covBanner.hidden = true;
      }
    }
  }

  function renderRandomizeSelector() {
    const grid = $('gen-randomize-list');
    if (!grid) return;
    grid.innerHTML = RANDOMIZE_PARAMS.map(
      (p) =>
        `<label class="ntb-check" for="rand-${p.key}"><input type="checkbox" id="rand-${p.key}" data-randomize="${p.key}"${state.randomizeSelection[p.key] !== false ? ' checked' : ''}> ${esc(p.label)}</label>`,
    ).join('');
  }

  /**
   * Panel → renderer map. Panels that own large lists (site rack, scopes SVG,
   * library) are the expensive ones, so they are rendered only while visible.
   */
  const PANEL_RENDERS = {
    editor: () => renderEditor(),
    generator: () => renderGenerator(),
    shuffler: () => {}, // every Shuffler readout is lightweight
    tokens: () => {
      renderTokens();
      renderSiteTokens();
    },
    scopes: () => renderScopes(),
    library: () => renderLibrary(),
  };

  function panelIsActive(name) {
    const panel = document.querySelector(`.ntb-panel[data-panel="${name}"]`);
    return !panel || panel.classList.contains('is-active');
  }

  /** Render one panel now if visible, otherwise mark it dirty for lazy render. */
  function renderPanel(name, force = false) {
    if (!force && !panelIsActive(name)) {
      dirtyPanels.add(name);
      return;
    }
    dirtyPanels.delete(name);
    const fn = PANEL_RENDERS[name];
    if (fn) fn();
  }

  /**
   * Drag tier. Touches only pixels that already exist: no `innerHTML` write to
   * `#cs-site-token-list`, `#ntb-token-list`, `#ntb-library-list`,
   * `#link-editor-list` or `#sc-matrix`, so 600-row racks stop thrashing the DOM
   * (and the glass enhancer's MutationObserver) on every slider frame.
   */
  function renderDragFrame() {
    if (state.editorTargetType === 'site' && state.activeSiteTokenKey) {
      const key = state.activeSiteTokenKey;
      const swatch = document.querySelector(`#cs-site-token-list .cs-st-swatch[data-key="${key}"]`);
      if (swatch && state.siteTokens[key]) swatch.style.background = state.siteTokens[key];
    }
    // Everything structural is refreshed once the drag settles.
    dirtyPanels.add('tokens');
    dirtyPanels.add('scopes');
    dirtyPanels.add('library');
    scheduleCommitRender();
  }

  /** Debounced 150ms full render after the last drag frame. */
  function scheduleCommitRender() {
    clearTimeout(commitRenderTimer);
    commitRenderTimer = setTimeout(() => {
      commitRenderTimer = null;
      renderAll();
    }, 150);
  }

  function renderAll() {
    renderHeaderStatus();
    Object.keys(PANEL_RENDERS).forEach((name) => renderPanel(name));
    renderLinkEditor();
    syncHistoryButtons();
    syncCreativePanelUI();
    const help = $('sh-mode-help');
    if (help) help.textContent = MODE_HELP[state.shuffleMode] || MODE_HELP.full;
  }

  // ---- Modals ----
  function openModal(name) {
    const m = document.querySelector(`.ntb-modal[data-modal="${name}"]`);
    if (!m) return;
    lastModalTrigger = document.activeElement;
    m.hidden = false;
    const f = m.querySelector('[data-autofocus], input, select, textarea, button:not([disabled])');
    if (f) f.focus();
  }

  function closeModals() {
    document.querySelectorAll('.ntb-modal').forEach((m) => {
      m.hidden = true;
    });
    if (lastModalTrigger && document.contains(lastModalTrigger)) {
      try {
        lastModalTrigger.focus();
      } catch (_) {}
    }
    lastModalTrigger = null;
  }

  function activateToolTab(tabName) {
    document.querySelectorAll('.ntb-tab').forEach((t) => {
      const on = t.dataset.tab === tabName;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
      if (on) t.setAttribute('data-selected', '');
      else t.removeAttribute('data-selected');
    });
    document.querySelectorAll('.ntb-panel').forEach((p) => {
      p.classList.toggle('is-active', p.dataset.panel === tabName);
    });
    // Lazy render: panels skipped during a drag are built when first shown.
    if (dirtyPanels.has(tabName)) renderPanel(tabName, true);
    // Sync Liquid Glass tab lens if present
    const bar = document.querySelector('[data-bar="tools"]');
    if (bar) bar.dispatchEvent(new Event('change'));
  }

  // ---- Tab State Hydration ----
  async function connectToTab(tabId) {
    state.targetTabId = tabId;
    if (tabId == null) {
      showNotice('Open an HTTP/HTTPS webpage tab to scan and theme it live.', 'warn');
      return;
    }
    try {
      const resp = await chrome.tabs.sendMessage(tabId, { type: MSG.GET_TAB_STATE });
      if (!resp || !resp.ok || !resp.tabState) throw new Error('No response from page');
      await hydrateFromTabState(resp.tabState);
      showNotice('');
    } catch {
      showNotice('Cannot access this tab (reload the page or switch to an HTTP/HTTPS tab).', 'warn');
    }
  }

  async function hydrateFromTabState(tabState) {
    state.store = await loadStore();
    state.tabUrl = tabState.url || '';
    state.hostname = tabState.hostname || '';
    state.siteKey = siteMetaKeyForUrl(state.tabUrl);
    state.siteMode = tabState.siteMode === 'light' ? 'light' : 'dark';
    state.paused = Boolean(tabState.paused);
    state.scannedTokens = Array.isArray(tabState.tokens) ? tabState.tokens : [];
    state.diagnostics = tabState.diagnostics || { scannedCount: state.scannedTokens.length, injectedCount: 0, stubbornCount: 0, verifiedChangedCount: 0 };
    state.siteMeta = getSiteMeta(state.store, state.siteKey);

    // Load preferences
    const prefs = state.store.enginePrefs || {};
    state.harmony = prefs.harmony || 'monochromatic';
    state.spread = prefs.spread ?? 30;
    if (prefs.paletteParams) Object.assign(state.paletteParams, prefs.paletteParams);
    state.shuffleMode = prefs.shuffleMode || 'full';
    // Pastel tone defaults to the site's mode but stays freely switchable.
    state.pastelTone = ['light', 'dark', 'mix'].includes(prefs.pastelTone) ? prefs.pastelTone : state.siteMode;
    if (prefs.creativeRules) Object.assign(state.creativeRules, prefs.creativeRules);
    if (prefs.creativeContrast != null) state.creativeContrast = prefs.creativeContrast;
    if (typeof prefs.contrastOn === 'boolean') state.contrastOn = prefs.contrastOn;
    if (prefs.playSpeed != null) state.playSpeed = prefs.playSpeed;
    if (prefs.shuffleBounds) state.shuffleBounds = sanitizeShuffleBounds(prefs.shuffleBounds);
    if (prefs.randomizeSelection) state.randomizeSelection = { ...RANDOMIZE_DEFAULTS, ...prefs.randomizeSelection };
    state.readoutFormat = prefs.readoutFormat || 'oklch';
    state.mode = state.siteMode;

    // Load active liveDraft or saved theme for this mode
    const draft = tabState.liveDraft;
    if (draft && draft.engineTokens && Object.keys(draft.engineTokens).length > 0 && draft.mode === state.siteMode) {
      state.themeState = { ...draft.engineTokens };
      state.tokenLinks = cloneLinks(draft.links || {});
      setLockedFrom(draft.locked || []);
      state.coverage = draft.coverage || { perfect: true, missingTokens: [] };
    } else {
      const modePreset = PRESETS.find((p) => p.mode === state.siteMode) || PRESETS[0];
      state.themeState = { ...modePreset.tokens };
      state.tokenLinks = {};
      setLockedFrom([]);
      state.coverage = { perfect: true, missingTokens: [] };
    }

    // Fresh scan: rebuild the structural cache once, not per slider frame.
    adoptProjection(
      projectThemeToSite(themeObject(), state.scannedTokens, state.siteMode, state.siteMeta, {
        existingSiteTokens: (draft && draft.siteTokens) || {},
      }),
    );

    // Big site racks: keep only the two groups users reach for first (Surfaces
    // and Text) open so the list is scannable, and let search/toggles reveal the
    // rest. Small sites stay fully expanded.
    if (state.classifiedTokens.length > 25) {
      state.collapsedSiteGroups = new Set(
        ALL_DEFAULT_CATEGORIES.filter((c) => c !== 'Surfaces' && c !== 'Text'),
      );
    } else {
      state.collapsedSiteGroups = new Set();
    }

    state.activeTokenKey = defaultEditableToken();
    const lockedSiteSet = new Set(state.siteMeta.locked || []);
    const firstSiteTok =
      state.classifiedTokens.find((t) => !lockedSiteSet.has(t.key) && t.category === 'Surfaces') ||
      state.classifiedTokens.find((t) => !lockedSiteSet.has(t.key));
    if (firstSiteTok) {
      state.editorTargetType = 'site';
      state.activeSiteTokenKey = firstSiteTok.key;
      const currentVal = state.siteTokens[firstSiteTok.key] || firstSiteTok.computedValue || firstSiteTok.rawValue;
      const parsed = parseAnyColor(currentVal) || firstSiteTok.originalOklch;
      if (parsed) state.editorColor = { ...parsed };
    } else {
      state.editorTargetType = 'canonical';
      state.activeSiteTokenKey = null;
      const ok = parseOklch(state.themeState[state.activeTokenKey]);
      if (ok) state.editorColor = { ...ok, a: 1 };
    }

    state.history = [
      {
        theme: { ...state.themeState },
        links: cloneLinks(),
        locked: [...state.lockedTokens],
        siteManual: { ...(state.siteMeta.manualOverrides || {}) },
      },
    ];
    state.historyIndex = 0;

    syncControlsFromState();
    renderAll();
  }

  function syncControlsFromState() {
    Object.entries(SLIDER_SPEC).forEach(([id, spec]) => {
      const el = $(id);
      if (!el) return;
      el.min = String(spec.min);
      el.max = String(spec.max);
      el.step = String(spec.step);
    });
    document.querySelectorAll('[data-sl-wrap]').forEach((wrap) => {
      const thumb = wrap.querySelector('.lg-slider-thumb');
      if (thumb && !thumb.querySelector('.lg-thumb-face')) {
        const face = document.createElement('span');
        face.className = 'lg-thumb-face';
        thumb.appendChild(face);
      }
    });
    if ($('sh-contrast')) $('sh-contrast').checked = state.contrastOn;
    if ($('sh-speed')) $('sh-speed').value = String(state.playSpeed);
    document.querySelectorAll('#sh-mode [data-shuffle-mode]').forEach((c) => {
      const on = c.dataset.shuffleMode === state.shuffleMode;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-pressed', String(on));
    });
    const boundIds = {
      minHue: 'sh-minh',
      maxHue: 'sh-maxh',
      minChroma: 'sh-minc',
      maxChroma: 'sh-maxc',
      minLight: 'sh-minl',
      maxLight: 'sh-maxl',
    };
    Object.entries(boundIds).forEach(([k, id]) => {
      if ($(id)) $(id).value = String(state.shuffleBounds[k]);
    });
    renderRandomizeSelector();
  }

  // ---- Wire Events ----
  function wireEvents() {
    // Top bar actions
    $('cs-rescan-btn')?.addEventListener('click', async () => {
      if (state.targetTabId == null) return;
      const resp = await chrome.tabs.sendMessage(state.targetTabId, { type: MSG.RESCAN_TOKENS }).catch(() => null);
      if (resp && resp.ok && resp.tabState) await hydrateFromTabState(resp.tabState);
    });

    $('cs-pause-btn')?.addEventListener('click', async () => {
      if (!state.hostname || state.targetTabId == null) return;
      const nextPaused = !state.paused;
      await setHostPaused(state.hostname, nextPaused);
      await chrome.tabs.sendMessage(state.targetTabId, { type: MSG.SET_SITE_PAUSED, paused: nextPaused }).catch(() => {});
      state.paused = nextPaused;
      renderHeaderStatus();
    });

    $('cs-inspect-btn')?.addEventListener('click', async () => {
      if (state.targetTabId == null) return;
      const resp = await chrome.tabs
        .sendMessage(state.targetTabId, { type: MSG.TOGGLE_INSPECTOR, siteMeta: state.siteMeta })
        .catch(() => null);
      if (resp && resp.ok) {
        state.inspectorOn = Boolean(resp.enabled);
        renderHeaderStatus();
      }
    });

    $('cs-open-full-btn')?.addEventListener('click', () => {
      if (state.targetTabId == null) return;
      chrome.tabs.create({ url: chrome.runtime.getURL(`src/ui/editor.html?tabId=${state.targetTabId}`) });
    });

    $('cs-focus-tab-btn')?.addEventListener('click', async () => {
      if (state.targetTabId == null) return;
      try {
        await chrome.tabs.update(state.targetTabId, { active: true });
      } catch (_) {}
    });

    $('cs-show-missing-btn')?.addEventListener('click', () => {
      state.siteCategoryFilter = 'Uncategorized';
      activateToolTab('tokens');
      renderSiteTokens();
    });

    // Disclosures
    const wireDisclosure = (btnId, targetId) => {
      const btn = $(btnId);
      const target = $(targetId);
      if (!btn || !target) return;
      // Native <details> accordion: the browser owns the open state, so the
      // legacy `hidden` toggle below would fight it. Just mirror the state.
      const details = btn.closest('details');
      if (details) {
        const sync = () => btn.setAttribute('aria-expanded', String(details.open));
        details.addEventListener('toggle', sync);
        sync();
        return;
      }
      btn.addEventListener('click', () => {
        const open = target.hidden;
        target.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        const caret = btn.querySelector('.ntb-disclosure-caret');
        if (caret) caret.textContent = open ? '\u25be' : '\u25b8';
      });
    };
    wireDisclosure('ed-advanced-btn', 'ed-advanced');
    wireDisclosure('gen-advanced-btn', 'gen-advanced');
    wireDisclosure('sh-advanced-btn', 'sh-advanced');

    // Main tab bars
    document.querySelectorAll('.ntb-tab').forEach((tab) => {
      tab.addEventListener('click', () => activateToolTab(tab.dataset.tab));
    });
    document.querySelectorAll('.ntb-scope-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.ntb-scope-tab').forEach((t) => t.classList.toggle('is-active', t === tab));
        document.querySelectorAll('.ntb-scope-view').forEach((v) => v.classList.toggle('is-active', v.dataset.scopeView === tab.dataset.scope));
      });
    });

    // Scope filters & tooltips
    ['sc-show-bg', 'sc-show-accent', 'sc-show-text'].forEach((id) => $(id)?.addEventListener('change', renderScopes));
    const hideTip = () => {
      if ($('sc-tooltip')) $('sc-tooltip').hidden = true;
    };
    const showTip = (el) => {
      const tip = $('sc-tooltip');
      if (!tip || !el) return;
      const d = el.dataset;
      const sw = tip.querySelector('.sc-tip-swatch');
      sw.style.background = d.tipSwatch || 'var(--fill-3)';
      sw.hidden = !d.tipSwatch;
      tip.querySelector('.sc-tip-title').textContent = d.tipTitle || '';
      let pairs = [];
      try {
        pairs = JSON.parse(d.tipGrid || '[]');
      } catch (_) {}
      tip.querySelector('.sc-tip-grid').innerHTML = pairs.map((p) => `<dt>${esc(p[0])}</dt><dd>${esc(p[1])}</dd>`).join('');
      const v = tip.querySelector('.sc-tip-verdict');
      v.textContent = d.tipVerdict || '';
      v.hidden = !d.tipVerdict;
      const a = tip.querySelector('.sc-tip-advice');
      a.textContent = d.tipAdvice || '';
      a.hidden = !d.tipAdvice;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      tip.style.left = clamp(r.left + r.width / 2 - t.width / 2, 8, Math.max(8, window.innerWidth - t.width - 8)) + 'px';
      let top = r.top - t.height - 10;
      if (top < 8) top = r.bottom + 10;
      tip.style.top = clamp(top, 8, Math.max(8, window.innerHeight - t.height - 8)) + 'px';
    };
    ['sc-vectorscope', 'sc-scatter', 'sc-matrix', 'sc-staircase'].forEach((id) => {
      const host = $(id);
      if (!host) return;
      host.addEventListener('pointerover', (e) => {
        const mark = e.target.closest?.('[data-tip-title]');
        if (mark) showTip(mark);
      });
      host.addEventListener('pointerout', () => hideTip());
      host.addEventListener('focusin', (e) => {
        const mark = e.target.closest?.('[data-tip-title]');
        if (mark) showTip(mark);
      });
      host.addEventListener('focusout', () => hideTip());
    });

    // Editor format switcher & sliders & wheel
    document.querySelectorAll('#ed-format-tabs [data-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.readoutFormat = btn.dataset.fmt;
        schedulePersistPrefs();
        updateReadout();
        renderSiteTokens();
      });
    });

    ['l', 'c', 'h', 'a'].forEach((k) => {
      const el = $('ed-' + k);
      if (!el) return;
      el.addEventListener('input', (e) => {
        setEditor({ [k]: parseFloat(e.target.value) });
        liveTokenEdit(false);
      });
      el.addEventListener('change', () => liveTokenEdit(true));
    });

    $('ed-hex')?.addEventListener('change', (e) => {
      const ok = parseAnyColor(e.target.value.trim());
      if (!ok) {
        renderEditor();
        if ($('ed-edit-status')) $('ed-edit-status').textContent = 'Unrecognised colour. Last valid value kept.';
        return;
      }
      setEditor(ok);
      liveTokenEdit(true);
    });

    $('ed-hex-copy')?.addEventListener('click', () => {
      const txt = $('ed-oklch')?.textContent || $('ed-hex')?.value || '';
      navigator.clipboard?.writeText(txt).catch(() => {});
      const btn = $('ed-hex-copy');
      btn.textContent = 'Copied';
      btn.classList.add('is-copied');
      setTimeout(() => {
        btn.textContent = 'Copy';
        btn.classList.remove('is-copied');
      }, 1400);
    });

    const wheel = $('ed-wheel');
    if (wheel) {
      let dragging = false;
      const pointToColor = (e) => {
        const g = wheelGeometry();
        const x = (e.clientX - g.originX) / g.scale - g.radius;
        const y = (e.clientY - g.originY) / g.scale - g.radius;
        let h = (Math.atan2(y, x) * 180) / Math.PI;
        if (h < 0) h += 360;
        const c = clamp(Math.hypot(x, y) / g.radius, 0, 1) * maxChromaAt(state.editorColor.l, h);
        setEditor({ h, c });
        liveTokenEdit(false);
      };
      const endDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        wheel.classList.remove('is-dragging');
        if (e && wheel.hasPointerCapture?.(e.pointerId)) {
          try {
            wheel.releasePointerCapture(e.pointerId);
          } catch (_) {}
        }
        liveTokenEdit(true);
      };
      wheel.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        dragging = true;
        wheel.classList.add('is-dragging');
        wheel.focus({ preventScroll: true });
        try {
          wheel.setPointerCapture(e.pointerId);
        } catch (_) {}
        pointToColor(e);
        e.preventDefault();
      });
      wheel.addEventListener('pointermove', (e) => {
        if (dragging) pointToColor(e);
      });
      wheel.addEventListener('pointerup', endDrag);
      wheel.addEventListener('pointercancel', endDrag);
      wheel.addEventListener('lostpointercapture', endDrag);
      wheel.addEventListener('keydown', (e) => {
        const { c, h } = state.editorColor;
        const big = e.shiftKey;
        let patch;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') patch = { h: h + (big ? 10 : 1) };
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') patch = { h: h - (big ? 10 : 1) };
        else if (e.key === 'PageUp') patch = { c: c + (big ? 0.05 : 0.01) };
        else if (e.key === 'PageDown') patch = { c: c - (big ? 0.05 : 0.01) };
        else if (e.key === 'Home') patch = { h: 0 };
        else if (e.key === 'End') patch = { h: 359 };
        else return;
        e.preventDefault();
        setEditor(patch);
        liveTokenEdit(true);
      });
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => {
          paintWheelDisc();
          updateWheelThumb();
        }).observe(wheel);
      }
    }

    $('ed-apply')?.addEventListener('click', () => {
      liveTokenEdit(true);
      if ($('ed-edit-status')) {
        $('ed-edit-status').textContent = 'Applied live.';
        setTimeout(() => {
          if ($('ed-edit-status')) $('ed-edit-status').textContent = '';
        }, 1500);
      }
    });

    // Generator & GenUX
    document.querySelectorAll('#gen-harmonies .ntb-chip').forEach((b) =>
      b.addEventListener('click', () => {
        state.harmony = b.dataset.harmony;
        onParamInput();
        onParamCommit();
      }),
    );
    // Generator Dark/Light chips. Strict light/dark separation applies to
    // STORAGE (a theme saved for a site's light mode never auto-applies in dark)
    // — never to generation. The user may design a dark palette for a light
    // site or vice versa.
    document.querySelectorAll('#gen-mode .ntb-chip').forEach((b) =>
      b.addEventListener('click', () => {
        state.mode = b.dataset.mode === 'light' ? 'light' : 'dark';
        renderGenerator();
        onParamInput();
        onParamCommit();
      }),
    );
    document.querySelectorAll('#genux-tone [data-tone]').forEach((b) =>
      b.addEventListener('click', () => {
        state.mode = b.dataset.tone === 'light' ? 'light' : 'dark';
        renderGenerator();
        onParamInput();
        onParamCommit();
      }),
    );

    ['h', 'c', 'spread', 'lift', 'gamma', 'gain', 'temp'].forEach((k) => {
      const id = 'gen-' + k;
      const el = $(id);
      if (!el) return;
      el.addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        if (k === 'spread') state.spread = v;
        else state.paletteParams[SLIDER_SPEC[id].param] = v;
        onParamInput();
      });
      el.addEventListener('change', onParamCommit);
    });

    ['h', 'c'].forEach((k) => {
      const quick = $('genux-' + k);
      if (!quick) return;
      quick.addEventListener('input', () => {
        const v = parseFloat(quick.value);
        state.paletteParams[k === 'h' ? 'hue' : 'chroma'] = v;
        onParamInput();
      });
      quick.addEventListener('change', onParamCommit);
    });

    $('genux-set')?.addEventListener('click', () => {
      const raw = $('genux-hex')?.value.trim();
      const ok = parseAnyColor(raw);
      if (!ok) {
        if ($('genux-entry-status')) $('genux-entry-status').textContent = 'Invalid colour. Use #RRGGBB or oklch(L C H).';
        return;
      }
      state.genuxLastSeed = raw;
      state.paletteParams.hue = Math.round(ok.h) % 360;
      state.paletteParams.chroma = clamp(Math.round(ok.c * 1000) / 1000, 0, 0.4);
      if ($('genux-color')) $('genux-color').value = oklchToHex(ok.l, ok.c, ok.h);
      onParamInput();
      onParamCommit();
    });
    $('genux-color')?.addEventListener('change', () => {
      if ($('genux-hex')) $('genux-hex').value = $('genux-color').value;
      $('genux-set')?.click();
    });

    $('genux-swatch-rack')?.addEventListener('click', (e) => {
      const btn = e.target.closest?.('[data-genux-act]');
      if (!btn) return;
      const row = btn.closest('[data-genux-row]');
      const i = Number(row?.dataset.genuxRow);
      const color = row?.dataset.color;
      if (btn.dataset.genuxAct === 'edit' && color) {
        const ok = parseOklch(color);
        if (ok) {
          setEditor(ok);
          activateToolTab('editor');
        }
      } else if (btn.dataset.genuxAct === 'hex' && color) {
        const ok = parseOklch(color);
        if (ok) navigator.clipboard?.writeText(oklchToHex(ok.l, ok.c, ok.h)).catch(() => {});
      } else if (btn.dataset.genuxAct === 'oklch' && color) {
        navigator.clipboard?.writeText(color).catch(() => {});
      } else if (btn.dataset.genuxAct === 'base' && color) {
        const ok = parseOklch(color);
        if (ok) {
          state.paletteParams.hue = Math.round(ok.h) % 360;
          state.paletteParams.chroma = clamp(Math.round(ok.c * 1000) / 1000, 0, 0.4);
          onParamInput();
          onParamCommit();
        }
      } else if (btn.dataset.genuxAct === 'hold' && color) {
        if (Object.prototype.hasOwnProperty.call(state.genuxHeld, i)) delete state.genuxHeld[i];
        else state.genuxHeld[i] = color;
        renderGenerator();
      }
    });

    $('gen-options-btn')?.addEventListener('click', () => {
      const panel = $('gen-options-panel');
      if (!panel) return;
      const open = panel.hidden;
      panel.hidden = !open;
      $('gen-options-btn').setAttribute('aria-expanded', String(open));
      $('gen-options-btn').dataset.open = open ? 'true' : 'false';
    });

    $('gen-randomize-list')?.addEventListener('change', (e) => {
      const key = e.target?.dataset?.randomize;
      if (!key) return;
      state.randomizeSelection[key] = e.target.checked;
      schedulePersistPrefs();
    });
    $('gen-randomize-all')?.addEventListener('click', () => {
      RANDOMIZE_PARAMS.forEach((p) => {
        state.randomizeSelection[p.key] = true;
      });
      renderRandomizeSelector();
      schedulePersistPrefs();
    });
    $('gen-randomize-none')?.addEventListener('click', () => {
      RANDOMIZE_PARAMS.forEach((p) => {
        state.randomizeSelection[p.key] = false;
      });
      renderRandomizeSelector();
      schedulePersistPrefs();
    });

    $('gen-generate')?.addEventListener('click', generateTheme);
    $('gen-random')?.addEventListener('click', randomizeAndApply);
    $('gen-apply')?.addEventListener('click', () => applyMany(paletteToTheme(), true, { protectLocked: true }));
    $('gen-live')?.addEventListener('click', () => {
      state.livePreview = !state.livePreview;
      const btn = $('gen-live');
      btn.setAttribute('aria-pressed', String(state.livePreview));
      btn.textContent = state.livePreview ? 'Live: on' : 'Live: off';
      if (state.livePreview) applyMany(paletteToTheme(), false, { writeStorage: false, protectLocked: true, render: 'fast' });
      else {
        projectAndStreamToTab(true, { final: true });
        pushHistory();
        schedulePersistPrefs();
      }
    });
    $('gen-export')?.addEventListener('click', () => {
      if ($('palette-output')) {
        $('palette-output').textContent = JSON.stringify(generateAdvancedPalette(state.paletteParams), null, 2);
      }
      openModal('palette');
    });

    // Shuffler & Creative & Tuner
    $('sh-undo')?.addEventListener('click', () => {
      jumpHistory(state.historyIndex - 1);
      shuffleStatus('Undo applied.');
    });
    $('sh-redo')?.addEventListener('click', () => {
      jumpHistory(state.historyIndex + 1);
      shuffleStatus('Redo applied.');
    });
    $('sh-smart')?.addEventListener('click', shuffleByMode);
    $('sh-within')?.addEventListener('click', shuffleWithin);
    $('sh-play')?.addEventListener('click', toggleAutoplay);
    $('sh-speed')?.addEventListener('change', (e) => {
      state.playSpeed = clamp(parseInt(e.target.value, 10) || 5, 1, 10);
      e.target.value = String(state.playSpeed);
      if (state.isPlaying) {
        clearInterval(state.playTimer);
        state.playTimer = setInterval(autoplayStep, state.playSpeed * 1000);
      }
      schedulePersistPrefs();
    });
    $('sh-contrast')?.addEventListener('change', (e) => {
      state.contrastOn = e.target.checked;
      schedulePersistPrefs();
    });

    document.querySelectorAll('#sh-mode [data-shuffle-mode]').forEach((chip) =>
      chip.addEventListener('click', () => {
        state.shuffleMode = chip.dataset.shuffleMode;
        document.querySelectorAll('#sh-mode [data-shuffle-mode]').forEach((c) => {
          const on = c === chip;
          c.classList.toggle('is-active', on);
          c.setAttribute('aria-pressed', String(on));
        });
        syncCreativePanelUI();
        if ($('sh-mode-help')) $('sh-mode-help').textContent = MODE_HELP[state.shuffleMode] || MODE_HELP.full;
        schedulePersistPrefs();
      }),
    );

    // Pastel tone chips (Light Pastel / Dark Pastel / Mix) are free choices and
    // re-shuffle immediately so the tone switch is visible on the live page.
    document.querySelectorAll('#sh-pastel-tone [data-pastel-tone]').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.pastelTone = ['light', 'dark', 'mix'].includes(btn.dataset.pastelTone)
          ? btn.dataset.pastelTone
          : 'dark';
        syncCreativePanelUI();
        schedulePersistPrefs();
        if (state.shuffleMode === 'pastel') {
          const seed = buildModeSeed('pastel', currentGeneratorParams(), {
            pastelTone: state.pastelTone,
            lastPastelHue: state.lastPastelHue,
            creativeRules: state.creativeRules,
            siteMode: state.siteMode,
          });
          applyCohesiveSeed(seed, false, true);
        }
      }),
    );

    document.querySelectorAll('#sh-creative-rules [data-creative-rule]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const key = btn.dataset.creativeRule;
        state.creativeRules[key] = !state.creativeRules[key];
        syncCreativePanelUI();
        schedulePersistPrefs();
      }),
    );
    document.querySelectorAll('#sh-creative-contrast [data-creative-contrast]').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.creativeContrast = Number(btn.dataset.creativeContrast);
        syncCreativePanelUI();
        schedulePersistPrefs();
      }),
    );
    $('sh-creative-mutate')?.addEventListener('click', () => {
      const res = buildMutatedCreativeTheme(themeObject(), state.lockedTokens, state.creativeRules);
      if (!res.next) {
        shuffleStatus('All tokens locked — unlock a layer to mutate.');
        return;
      }
      applyMany(res.next, true, { protectLocked: true, preserveBorders: true });
      shuffleStatus(`Mutated ${res.count} unlocked tokens.`);
    });
    $('sh-creative-anywhere')?.addEventListener('click', () => {
      const next = buildCreativeAnyColorAnywhere(themeObject(), state.lockedTokens, state.creativeRules);
      if (!next) {
        shuffleStatus('All tokens locked.');
        return;
      }
      applyMany(next, true, { protectLocked: true, preserveBorders: true });
      shuffleStatus('Any color anywhere applied.');
    });

    // Global Tuner + 8 FX
    let tunerCommitTimer = null;
    let tunerPointerTarget = null;
    const finishTuner = () => {
      clearTimeout(tunerCommitTimer);
      tunerCommitTimer = null;
      commitTuner();
      if (!suppressTunerStatus) shuffleStatus('Tuner applied.');
    };
    TUNER_IDS.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('pointerdown', () => {
        tunerPointerTarget = el;
      });
      el.addEventListener('pointercancel', () => {
        if (tunerPointerTarget === el) tunerPointerTarget = null;
      });
      el.addEventListener('pointerup', () =>
        setTimeout(() => {
          if (tunerPointerTarget === el) tunerPointerTarget = null;
        }, 0),
      );
      el.addEventListener('input', (e) => {
        if (resettingTuner) return;
        clearTimeout(tunerCommitTimer);
        if (!state.tunerBase) state.tunerBase = themeObject();
        previewTuner();
        setSliderOutput(id, Number(e.target.value));
      });
      el.addEventListener('change', () => {
        if (resettingTuner) return;
        clearTimeout(tunerCommitTimer);
        const isPtr = tunerPointerTarget === el;
        tunerPointerTarget = null;
        if (isPtr) finishTuner();
        else tunerCommitTimer = setTimeout(finishTuner, 300);
      });
    });

    document.querySelectorAll('#sh-scopes .ntb-chip').forEach((b) => {
      const sc = b.dataset.scope;
      b.addEventListener('click', () => {
        if (state.tunerScopes.has(sc)) state.tunerScopes.delete(sc);
        else state.tunerScopes.add(sc);
        state.tunerBase = themeObject();
        const on = state.tunerScopes.has(sc);
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });

    $('sh-tune')?.addEventListener('click', finishTuner);
    $('sh-tune-reset')?.addEventListener('click', () => {
      const base = state.tunerBase || themeObject();
      state.tunerBase = null;
      resetTunerSliders();
      suppressTunerStatus = true;
      applyMany(base, true, { protectLocked: true });
      shuffleStatus('Tuner reset.');
      setTimeout(() => {
        suppressTunerStatus = false;
      }, 600);
    });

    [
      ['minh', 'minHue'],
      ['maxh', 'maxHue'],
      ['minc', 'minChroma'],
      ['maxc', 'maxChroma'],
      ['minl', 'minLight'],
      ['maxl', 'maxLight'],
    ].forEach(([id, key]) => {
      $('sh-' + id)?.addEventListener('change', (e) => {
        state.shuffleBounds = sanitizeShuffleBounds({ ...state.shuffleBounds, [key]: e.target.value });
        schedulePersistPrefs();
      });
    });

    $('sh-free')?.addEventListener('click', () => {
      smartShuffle();
      shuffleStatus('Free shuffle applied.');
    });
    $('sh-pastel')?.addEventListener('click', () => {
      document.querySelector('#sh-mode [data-shuffle-mode="pastel"]')?.click();
      shuffleByMode();
    });

    // Canonical 17-role rack delegated handlers
    $('ntb-token-list')?.addEventListener('click', (e) => {
      const selBtn = e.target.closest?.('[data-select]');
      if (selBtn) {
        selectCanonicalToken(selBtn.dataset.select);
        return;
      }
      const lockBtn = e.target.closest?.('[data-lock]');
      if (lockBtn) {
        const k = lockBtn.dataset.lock;
        if (state.lockedTokens.has(k)) state.lockedTokens.delete(k);
        else state.lockedTokens.add(k);
        pushHistory();
        renderTokens();
        renderLinkEditor();
        return;
      }
      const gHead = e.target.closest?.('[data-lock-group-head]');
      if (gHead) {
        const group = gHead.dataset.lockGroupHead;
        const keys = TOKENS.filter((t) => t.group === group).map((t) => t.key);
        const all = keys.every((k) => state.lockedTokens.has(k));
        keys.forEach((k) => (all ? state.lockedTokens.delete(k) : state.lockedTokens.add(k)));
        pushHistory();
        renderTokens();
        renderLinkEditor();
      }
    });
    $('ntb-token-list')?.addEventListener('change', (e) => {
      const sel = e.target.closest?.('[data-link]');
      if (sel) setTokenLink(sel.dataset.link, sel.value);
    });
    $('ntb-group-locks')?.addEventListener('click', (e) => {
      const btn = e.target.closest?.('[data-lock-group]');
      if (!btn) return;
      const group = btn.dataset.lockGroup;
      const keys = TOKENS.filter((t) => t.group === group).map((t) => t.key);
      const all = keys.every((k) => state.lockedTokens.has(k));
      keys.forEach((k) => (all ? state.lockedTokens.delete(k) : state.lockedTokens.add(k)));
      pushHistory();
      renderTokens();
      renderLinkEditor();
    });

    $('tk-lockall')?.addEventListener('click', () => {
      TOKENS.forEach((t) => state.lockedTokens.add(t.key));
      pushHistory();
      renderTokens();
      renderLinkEditor();
    });
    $('tk-unlockall')?.addEventListener('click', () => {
      state.lockedTokens.clear();
      pushHistory();
      renderTokens();
      renderLinkEditor();
    });
    $('tk-sort')?.addEventListener('click', () => {
      state.sortMode = state.sortMode === 'default' ? 'focus' : 'default';
      $('tk-sort').textContent = 'Sort: ' + state.sortMode;
      renderTokens();
    });
    $('tk-links-btn')?.addEventListener('click', () => {
      const btn = $('tk-links-btn');
      const on = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(on));
      btn.textContent = on ? 'Links: on' : 'Links: off';
      $('ntb-token-list')?.classList.toggle('hide-links', !on);
      if ($('ntb-link-hint')) $('ntb-link-hint').hidden = !on;
    });

    // Site N-token rack delegated handlers
    document.querySelectorAll('#cs-rack-view-toggle [data-rack-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tokenRackView = btn.dataset.rackView;
        document.querySelectorAll('#cs-rack-view-toggle [data-rack-view]').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', String(on));
        });
        if ($('cs-site-rack-pane')) $('cs-site-rack-pane').hidden = state.tokenRackView !== 'site';
        if ($('cs-engine-rack-pane')) $('cs-engine-rack-pane').hidden = state.tokenRackView !== 'engine';
      });
    });

    $('cs-site-search')?.addEventListener('input', (e) => {
      state.siteSearch = e.target.value;
      renderSiteTokens();
    });
    $('cs-site-cats')?.addEventListener('click', (e) => {
      const chip = e.target.closest?.('[data-site-cat]');
      if (!chip) return;
      state.siteCategoryFilter = chip.dataset.siteCat;
      renderSiteTokens();
    });
    $('cs-site-token-list')?.addEventListener('click', async (e) => {
      // Expand/collapse a compact token row's controls drawer.
      const expandBtn = e.target.closest?.('[data-expand-token]');
      if (expandBtn) {
        e.preventDefault();
        const key = expandBtn.dataset.expandToken;
        if (state.expandedSiteTokens.has(key)) state.expandedSiteTokens.delete(key);
        else state.expandedSiteTokens.add(key);
        renderSiteTokens();
        return;
      }
      const toggleBtn = e.target.closest?.('[data-st-toggle-group]');
      if (toggleBtn) {
        const cat = toggleBtn.dataset.stToggleGroup;
        if (state.collapsedSiteGroups.has(cat)) state.collapsedSiteGroups.delete(cat);
        else state.collapsedSiteGroups.add(cat);
        renderSiteTokens();
        return;
      }
      const groupLockBtn = e.target.closest?.('[data-st-group-lock]');
      if (groupLockBtn) {
        const cat = groupLockBtn.dataset.stGroupLock;
        const keys = state.classifiedTokens.filter((t) => t.category === cat).map((t) => t.key);
        const set = new Set(state.siteMeta.locked || []);
        const allLocked = keys.length > 0 && keys.every((k) => set.has(k));
        keys.forEach((k) => (allLocked ? set.delete(k) : set.add(k)));
        state.siteMeta.locked = [...set];
        await saveCurrentSiteMeta();
        renderSiteTokens();
        return;
      }
      const actEl = e.target.closest?.('[data-st-act]');
      if (!actEl) return;
      const act = actEl.dataset.stAct;
      const key = actEl.dataset.key;
      if (act === 'edit') {
        selectSiteToken(key);
      } else if (act === 'cycle-fmt') {
        const order = ['oklch', 'hex', 'rgb', 'hsl'];
        state.readoutFormat = order[(order.indexOf(state.readoutFormat) + 1) % order.length];
        schedulePersistPrefs();
        updateReadout();
        renderSiteTokens();
      } else if (act === 'reset-manual') {
        delete state.siteMeta.manualOverrides[key];
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true, { final: true });
        pushHistory();
        renderSiteTokens();
      } else if (act === 'lock') {
        const set = new Set(state.siteMeta.locked || []);
        if (set.has(key)) set.delete(key);
        else set.add(key);
        state.siteMeta.locked = [...set];
        await saveCurrentSiteMeta();
        renderSiteTokens();
      } else if (act === 'map' && state.targetTabId != null) {
        const resp = await chrome.tabs
          .sendMessage(state.targetTabId, { type: MSG.HIGHLIGHT_TOKEN_USAGE, tokenKey: key })
          .catch(() => null);
        if (resp && resp.ok) {
          showNotice(`Highlighted ${resp.count} element${resp.count === 1 ? '' : 's'} using ${key}.`);
        }
      }
    });
    $('cs-site-token-list')?.addEventListener('change', async (e) => {
      const nickInput = e.target.closest?.('[data-st-nick]');
      if (nickInput) {
        const key = nickInput.dataset.stNick;
        const val = nickInput.value.trim();
        if (val) state.siteMeta.nicknames[key] = val;
        else delete state.siteMeta.nicknames[key];
        await saveCurrentSiteMeta();
        return;
      }
      const catSel = e.target.closest?.('[data-st-cat]');
      if (catSel) {
        const key = catSel.dataset.stCat;
        if (catSel.value === '__NEW_CATEGORY__') {
          state.pendingNewCatTokenKey = key;
          if ($('new-cat-name')) $('new-cat-name').value = '';
          openModal('new-category');
          return;
        }
        state.siteMeta.categories[key] = catSel.value;
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true);
        renderSiteTokens();
        return;
      }
      const pinSel = e.target.closest?.('[data-st-pin]');
      if (pinSel) {
        const key = pinSel.dataset.stPin;
        if (pinSel.value) state.siteMeta.pins[key] = pinSel.value;
        else delete state.siteMeta.pins[key];
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true);
        renderSiteTokens();
        return;
      }
      const linkSel = e.target.closest?.('[data-st-link]');
      if (linkSel) {
        const key = linkSel.dataset.stLink;
        const val = linkSel.value;
        if (val === 'auto') delete state.siteMeta.links[key];
        else if (val === 'none' || val === 'transparent') state.siteMeta.links[key] = { mode: val, source: null };
        else if (val.startsWith('link:')) state.siteMeta.links[key] = { mode: 'link', source: val.slice(5) };
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true);
        renderSiteTokens();
      }
    });

    $('new-cat-confirm')?.addEventListener('click', async () => {
      const name = ($('new-cat-name')?.value || '').trim();
      const key = state.pendingNewCatTokenKey;
      state.pendingNewCatTokenKey = null;
      if (name && key) {
        if (!state.siteMeta.customCategories.includes(name)) state.siteMeta.customCategories.push(name);
        state.siteMeta.categories[key] = name;
        await saveCurrentSiteMeta();
        projectAndStreamToTab(true);
      }
      closeModals();
      renderSiteTokens();
    });

    // Link map dialog
    $('preview-links-btn')?.addEventListener('click', () => {
      renderLinkEditor();
      openModal('links');
    });
    $('link-editor-list')?.addEventListener('change', (e) => {
      const sel = e.target.closest?.('[data-link-edit]');
      if (!sel) return;
      setTokenLink(sel.dataset.linkEdit, sel.value);
      state.activeTokenKey = sel.dataset.linkEdit;
      renderLinkEditor();
    });
    $('link-clear')?.addEventListener('click', () => {
      clearAllLinks();
      renderLinkEditor();
    });

    // Save Modal (4 scopes + strict light/dark)
    const openSaveModal = () => {
      const parts = parseUrlParts(state.tabUrl);
      if ($('save-name')) $('save-name').value = `${state.hostname || 'Site'} ${state.siteMode}`;
      if ($('save-mode-badge')) $('save-mode-badge').textContent = state.siteMode.toUpperCase();
      if ($('save-path-input')) $('save-path-input').value = parts.valid ? parts.pathname : '/';
      if ($('save-scope')) $('save-scope').value = parts.valid ? 'domain' : 'global';
      if ($('save-path-wrap')) $('save-path-wrap').hidden = $('save-scope')?.value !== 'path';
      openModal('save');
    };
    $('tk-save')?.addEventListener('click', openSaveModal);
    $('tk-save-header')?.addEventListener('click', openSaveModal);
    $('save-scope')?.addEventListener('change', (e) => {
      if ($('save-path-wrap')) $('save-path-wrap').hidden = e.target.value !== 'path';
    });
    $('save-confirm')?.addEventListener('click', async () => {
      const scopeType = $('save-scope')?.value || 'domain';
      const customPath = $('save-path-input')?.value || '/';
      const name = ($('save-name')?.value || 'Custom theme').trim();
      const scopeKey = buildScopeKey(scopeType, state.tabUrl || 'https://example.com', customPath);
      if (!scopeKey) {
        showNotice('Invalid scope for current URL. Choose Global or open a webpage.', 'warn');
        closeModals();
        return;
      }
      const { store, entry } = await saveThemeToScope(scopeType, scopeKey, state.siteMode, {
        name,
        // The site's own mode at save time. The theme keeps its generated tone
        // (`engineTokens`), while storage stays keyed to `state.siteMode` so it
        // auto-applies exactly when the visitor returns to the site in that mode.
        targetSiteMode: state.siteMode,
        engineTokens: themeObject(),
        siteTokens: state.siteTokens,
        selectors: state.selectors,
        bindings: state.bindings,
        links: cloneLinks(),
        locked: [...state.lockedTokens],
      });
      state.store = store;
      if (state.targetTabId != null) {
        chrome.tabs
          .sendMessage(state.targetTabId, {
            type: MSG.APPLY_LIVE_THEME,
            engineTokens: entry.engineTokens,
            siteTokens: entry.siteTokens,
            selectors: entry.selectors,
            bindings: entry.bindings || [],
            links: entry.links,
            locked: entry.locked,
            mode: entry.mode,
            appliedThemeId: entry.id,
            appliedThemeName: entry.name,
            scopeType: entry.scopeType,
            scopeKey: entry.scopeKey,
            isLiveDraft: false,
            siteMeta: state.siteMeta,
          })
          .catch(() => {});
      }
      renderLibrary();
      closeModals();
      showNotice(`Saved "${entry.name}" (${describeScope(scopeType, scopeKey)}, ${entry.mode}).`);
    });

    // Extrapolate Modal
    $('extrap-confirm')?.addEventListener('click', async () => {
      const src = state.extrapolateSourceTheme || {
        name: `${state.hostname || 'Shared'} ${state.siteMode}`,
        mode: state.siteMode,
        engineTokens: themeObject(),
        links: cloneLinks(),
        locked: [...state.lockedTokens],
      };
      const scopeType = $('extrap-scope')?.value || 'domain';
      const targetHost = ($('extrap-target')?.value || '').trim();
      const customPath = $('extrap-path')?.value || '/';
      try {
        const { store, entry } = await extrapolateThemeToScope(src, scopeType, targetHost, customPath);
        state.store = store;
        renderLibrary();
        closeModals();
        showNotice(`Copied "${entry.name}" independently to ${describeScope(scopeType, entry.scopeKey)}.`);
      } catch (err) {
        showNotice(err.message, 'warn');
      }
    });

    // Library clicks (Saved Scopes / Vault / Presets / Reuse / Delete)
    $('tk-search')?.addEventListener('input', renderLibrary);
    $('ntb-library-list')?.addEventListener('click', async (e) => {
      const extrapBtn = e.target.closest?.('[data-extrap-id]');
      if (extrapBtn) {
        const { scopeType, scopeKey, mode } = extrapBtn.dataset;
        const entry =
          scopeType === 'global'
            ? state.store?.themes?.global?.[mode]
            : state.store?.themes?.byScope?.[scopeType]?.[scopeKey]?.[mode];
        if (entry) {
          state.extrapolateSourceTheme = entry;
          if ($('extrap-target')) $('extrap-target').value = '';
          openModal('extrapolate');
        }
        return;
      }

      const delBtn = e.target.closest?.('[data-del]');
      if (delBtn) {
        const { scopeType, scopeKey, mode, del } = delBtn.dataset;
        if (scopeType) {
          state.store = await deleteThemeFromScope(scopeType, scopeKey, mode);
        } else {
          state.store.vault = (state.store.vault || []).filter((v) => v.id !== del);
          await saveStore(state.store);
        }
        renderLibrary();
        return;
      }

      const loadBtn = e.target.closest?.('[data-load], [data-scope-type]');
      if (!loadBtn) return;
      let themeObj = null;
      if (loadBtn.dataset.scopeType) {
        const { scopeType, scopeKey, mode } = loadBtn.dataset;
        themeObj =
          scopeType === 'global'
            ? state.store?.themes?.global?.[mode]
            : state.store?.themes?.byScope?.[scopeType]?.[scopeKey]?.[mode];
      } else {
        const id = loadBtn.dataset.load;
        themeObj = [...PRESETS, ...(state.store?.vault || [])].find((x) => x.id === id);
      }
      if (!themeObj) return;

      // Strict Light/Dark separation guard
      if (themeObj.mode && themeObj.mode !== state.siteMode) {
        showNotice(
          `Cannot apply a ${themeObj.mode} theme onto a ${state.siteMode} site. Switch the site's theme mode first.`,
          'warn',
        );
        return;
      }

      state.tokenLinks = themeObj.links ? cloneLinks(themeObj.links) : {};
      setLockedFrom(themeObj.locked || []);
      const nextEngine = themeObj.engineTokens || themeObj.tokens || {};
      state.coverage = evaluateThemeCoverage(themeObj, state.classifiedTokens);
      applyMany({ ...themeObject(), ...nextEngine }, true, { protectLocked: true });
      if (!state.coverage.perfect) {
        showNotice('Theme applied, but not perfectly — check Uncategorized tokens for manual colors.', 'warn');
      } else {
        showNotice(`Applied "${themeObj.name}".`);
      }
    });

    // Export / Import / Backup / Restore
    const renderExportModal = async () => {
      if (!$('export-output')) return;
      if (state.exportFormat === 'full-json') {
        $('export-output').textContent = await exportStoreJson();
      } else if (state.exportFormat === 'css') {
        const entries = Object.entries(state.siteTokens);
        $('export-output').textContent =
          ':root {\n' + entries.map(([k, v]) => `  ${k}: ${v} !important;`).join('\n') + '\n}';
      } else {
        $('export-output').textContent = JSON.stringify(
          { name: state.hostname || 'Theme', mode: state.siteMode, engineTokens: themeObject(), siteTokens: state.siteTokens },
          null,
          2,
        );
      }
    };
    $('tk-export')?.addEventListener('click', () => {
      renderExportModal();
      openModal('export');
    });
    document.querySelectorAll('#export-formats .ntb-chip').forEach((b) =>
      b.addEventListener('click', () => {
        state.exportFormat = b.dataset.format;
        document.querySelectorAll('#export-formats .ntb-chip').forEach((x) => {
          x.classList.toggle('is-active', x === b);
          x.setAttribute('aria-pressed', String(x === b));
        });
        renderExportModal();
      }),
    );
    $('export-copy')?.addEventListener('click', () => {
      navigator.clipboard?.writeText($('export-output')?.textContent || '').catch(() => {});
    });
    $('tk-backup')?.addEventListener('click', async () => {
      const json = await exportStoreJson();
      const blob = new Blob([json], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `chroma-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('tk-restore')?.addEventListener('click', () => openModal('restore'));
    $('restore-confirm')?.addEventListener('click', async () => {
      const status = $('restore-status');
      try {
        const res = await importStoreJson($('restore-text')?.value || '');
        state.store = res.store;
        renderLibrary();
        closeModals();
        showNotice(`Imported backup (${res.importedCount} items merged).`);
      } catch (err) {
        if (status) status.textContent = err.message;
      }
    });
    $('restore-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const txt = await file.text();
      if ($('restore-text')) $('restore-text').value = txt;
    });

    $('tk-import')?.addEventListener('click', () => openModal('import'));
    $('import-confirm')?.addEventListener('click', () => {
      const raw = $('import-text')?.value || '';
      const fmt = $('import-format')?.value || 'json';
      const status = $('import-status');
      let tokens = null;
      if (fmt === 'css') {
        tokens = {};
        const re = /(--[\w-]+)\s*:\s*([^;}]+)/g;
        let m;
        while ((m = re.exec(raw)) !== null) if (TOKEN_MAP[m[1]]) tokens[m[1]] = m[2].trim();
      } else {
        try {
          const parsed = JSON.parse(raw);
          const src = parsed.engineTokens || parsed.tokens || parsed;
          tokens = {};
          TOKENS.forEach((t) => {
            if (typeof src[t.key] === 'string') tokens[t.key] = src[t.key];
          });
          if (parsed.links) state.tokenLinks = cloneLinks(parsed.links);
          if (Array.isArray(parsed.locked)) setLockedFrom(parsed.locked);
        } catch (_) {}
      }
      if (!tokens || !Object.keys(tokens).length) {
        if (status) status.textContent = 'No recognised theme tokens found.';
        return;
      }
      applyMany({ ...themeObject(), ...tokens }, true, { protectLocked: true });
      closeModals();
    });

    // Modal close
    document.querySelectorAll('.ntb-modal-cancel').forEach((b) => b.addEventListener('click', closeModals));
    document.querySelectorAll('.ntb-modal').forEach((m) =>
      m.addEventListener('click', (e) => {
        if (e.target === m) closeModals();
      }),
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideTip();
        closeModals();
      }
    });

    // Listen to content script updates (SPA navigation, mode toggle, Inspector pick)
    chrome.runtime.onMessage.addListener((message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === MSG.INSPECTOR_TOKEN_PICKED && message.tokenKey) {
        selectSiteToken(message.tokenKey);
        showNotice(`Inspector selected ${message.tokenKey} (${message.usageCount} elements highlighted).`);
      } else if (message.type === MSG.INSPECTOR_CLOSED) {
        state.inspectorOn = false;
        renderHeaderStatus();
      } else if (message.type === MSG.TAB_TOKENS_UPDATED && message.tabState && message.tabState.url) {
        // Merge updated tokens smoothly
        state.scannedTokens = message.tabState.tokens || state.scannedTokens;
        state.siteMode = message.tabState.siteMode || state.siteMode;
        if (message.tabState.diagnostics) state.diagnostics = message.tabState.diagnostics;
        adoptProjection(
          projectThemeToSite(themeObject(), state.scannedTokens, state.siteMode, state.siteMeta, {
            existingSiteTokens: state.siteTokens,
          }),
        );
        renderHeaderStatus();
        renderPanel('tokens');
      } else if (message.type === MSG.TAB_MODE_CHANGED && message.tabState) {
        hydrateFromTabState(message.tabState);
      }
    });

    // In Side Panel, automatically follow active tab switches
    if (state.surface === 'sidepanel' && chrome.tabs?.onActivated) {
      chrome.tabs.onActivated.addListener(({ tabId }) => {
        connectToTab(tabId);
      });
      chrome.tabs.onUpdated.addListener((tabId, info) => {
        if (tabId === state.targetTabId && info.status === 'complete') {
          connectToTab(tabId);
        }
      });
    }
  }

  wireEvents();
  connectToTab(state.targetTabId);
}

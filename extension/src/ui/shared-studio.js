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
 *   links, border cohesion, locks, the WCAG contrast guardrail and the snapshot
 *   undo/redo timeline (`history-store.js`) stay on one authoritative seam.
 * - Invariant: Undo/Redo restores frozen snapshots VERBATIM (painted site tokens
 *   included) and never re-projects, so a Pastel theme comes back byte-identical.
 * - Invariant: Zero `localStorage`, zero `alert()`, zero inline event handlers.
 *
 * Design notes:
 * - Decouples engine state from host chrome so the studio never leaks theme
 *   tokens onto its own UI panels.
 * - Syncs open studio surfaces via `UI_STUDIO_STATE_SYNC` when Popup, Side Panel,
 *   or Editor Tab modify the active tab.
 */

import { MSG } from '../shared/protocol.js';
import { parseUrlParts, buildScopeKey, describeScope, resolveThemeForUrl } from '../shared/scopes.js';
import { parseAnyColor, formatOklchAs, serializeTokenColor } from '../shared/color-formats.js';
import {
  loadStore,
  saveStore,
  getSiteMeta,
  updateSiteMeta,
  siteMetaKeyForUrl,
  saveNewTheme,
  updateExistingTheme,
  setActiveThemeForScope,
  adaptThemeToScope,
  duplicateTheme,
  softDeleteTheme,
  restoreFromTrash,
  emptyTrash,
  saveDraft,
  getDraft,
  clearDraft,
  setHostPaused,
  exportStoreJson,
  importStoreJson,
  createEmptySiteMeta,
  listThemesGroupedByDomain,
} from '../shared/storage.js';
import { TOKENS, TOKEN_MAP, TOKEN_GROUPS, COUPLED_TOKENS, PRESETS } from '../engine/presets.js';
import {
  clamp,
  oklchToCss,
  oklchToHex,
  hexToOklch,
  parseOklch,
  normaliseHue,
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
import { ADJUST_DEFAULTS, applyUnifiedAdjustments } from '../engine/color-adjust.js';
import {
  ELEMENT_GROUPS,
  ELEMENT_GROUP_MAP,
  buildElementRulesCss,
  cloneElementRules,
  elementValueHex,
  hexToElementValue,
  makeCustomElementRule,
  resetUnlockedElementRules,
  shuffleElementRuleValues,
} from '../engine/element-rules.js';
import { syncGlassSlider, initSliderControls } from './slider-controls.js';
import { createHistoryStore } from './history-store.js';
import {
  linkModeFor,
  resolveTheme,
  contrastDeficit,
  enforceThemeContrast,
  autonomousValueFor,
  shuffleWithinTheme,
} from '../engine/resolver.js';
import { ALL_DEFAULT_CATEGORIES, classifyAllSiteTokens } from '../bridge/auto-mapper.js';
import { projectThemeToSite, evaluateThemeCoverage, buildFineTuneTokenMeta } from '../bridge/theme-projector.js';
import { harmonizeEngineTextLinkContrast } from '../engine/contrast-harmony.js';
import {
  FT_MASK_DEFAULTS,
  FT_OFFSET_DEFAULTS,
  FT_HUE_PRESETS,
  FT_NEUTRAL_PRESETS,
  applyFineTuneLayers,
  clusterSiteColors,
  createFineTuneBuffer,
  createLayerFromPickedOklch,
  describeFineTuneLayer,
  effectiveHueSpan,
  hueArcSpan,
  isIdentityLayer,
  prepareFineTuneBase,
  previewHueBandCss,
  previewNeutralBandCss,
} from '../engine/fine-tune.js';
import {
  esc,
  renderScopesViews,
  renderSiteTokensMarkup,
  renderCanonicalTokensMarkup,
  renderLibraryMarkup,
  renderFineTuneLayersMarkup,
  renderFineTuneClustersMarkup,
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
    paintedPairs: [],
    classifiedTokens: [],
    siteTokens: {},
    // Colour picks made by hand on individual site variables while tuning. They
    // are an EDIT SESSION property: saved into the theme record and the draft,
    // discarded by Shuffle/Generate, and never written to `siteMeta` (per-site
    // metadata outlives every theme and every shuffle).
    manualEdits: {},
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
    // false: painted colours only (census primacy). true: every scanned token.
    showAllSiteTokens: false,

    // Selective Fine-Tune adjustment layers (non-destructive, applied last by
    // the projector). Empty means "site colours are exactly the projection".
    fineTuneLayers: [],
    activeFineTuneId: null,
    // The PRE-Fine-Tune projection. A Fine-Tune drag re-runs only the layer stack
    // over this map, so it never re-projects the theme or re-classifies tokens.
    baseSiteTokens: {},
    fineTuneStatsByLayer: {},
    ftKindDraft: 'hue',
    tokenRackView: 'site', // 'site' | 'engine'
    diagnostics: { scannedCount: 0, injectedCount: 0, stubbornCount: 0, verifiedChangedCount: 0 },
    readoutFormat: 'oklch', // 'oklch' | 'hex' | 'rgb' | 'hsl'

    // Semantic element layer: id -> { id, label, selector, props, locked,
    // active, values }. Empty means the element sheet is empty (zero CSS).
    elementRules: {},
    elementCounts: {}, // id -> live match count on the page
    elementPickId: null, // whose swatch the colour input is editing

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

    // Generator / Shuffler state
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
    // "All Colors" tuning context: the frozen pre-tune theme (so a drag can never
    // compound), the category scopes it is restricted to, and the active target.
    adjustBase: null,
    adjustScopes: new Set(['surface', 'text', 'action', 'border', 'accent', 'status']),
    ftTarget: 'all',

    // Snapshot undo/redo lives in `history-store.js` (the module-level
    // `history` instance below). Only the URL identity of the timeline is kept
    // on state, so a re-render, a panel refocus or a mode ping never wipes it.
    historyIdentity: null,

    // Persistent store & per-site metadata
    store: null,
    siteMeta: createEmptySiteMeta(),
    coverage: { perfect: true, missingTokens: [] },
    extrapolateSourceTheme: null,
    pendingNewCatTokenKey: null,
    // Schema v2 editing context: which saved theme is loaded (null = unsaved).
    editingThemeId: null,
    editingThemeName: null,
    isDirty: false,
    hydrating: false,
    draftCandidate: null,
    // Library view state (filter pills + collapsed domain cards). Long Light /
    // Dark sections start as a short preview so 20 themes stay scannable.
    libraryFilter: 'all',
    collapsedLibraryDomains: new Set(),
    expandedLibrarySections: new Set(),
    expandedLibraryRows: new Set(),
    libraryCollapseInit: false,

    // GenUX held rack swatches
    genuxHeld: Object.create(null),
    genuxLastSeed: '#63231f',
  };

  let wheelDiscKey = '';
  let lastModalTrigger = null;
  let liveStreamRaf = 0;
  let fineTuneStreamRaf = 0;
  // Parsed Fine-Tune inputs, keyed by the projected colour map they came from.
  // Identity keying is exact: the projector hands back a brand-new object on
  // every projection, so a stale parse can never be reused.
  const fineTuneParseCache = new WeakMap();
  const fineTuneClusterCache = new WeakMap();
  // Reused output object for drag frames: invalidated whenever the pre-tune
  // projection changes, so a frame patches ~N keys instead of copying all N.
  let fineTuneBuffer = null;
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

  /**
   * Chrome keeps an already-open side panel / editor tab alive across an
   * extension reload or update. Its `chrome.*` bindings are then dead and every
   * call rejects with "Extension context invalidated" — which used to surface as
   * a stream of uncaught promise errors after every click. Recognising it lets
   * the panel say what to do instead.
   */
  function isDeadContext(err) {
    return /Extension context invalidated|message port closed|Receiving end does not exist/i.test(
      String((err && err.message) || err || ''),
    );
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

  function cloneFineTuneLayers(src = state.fineTuneLayers) {
    return JSON.parse(JSON.stringify(Array.isArray(src) ? src : []));
  }

  // ---- Semantic Element Layer (p, h1–h6, a, code, button + custom selectors) ----
  //
  // The token sheet cannot express "only headings" or "only paragraphs": on real
  // sites p/h1/li/div routinely share ONE custom property, so locking or
  // shuffling that variable moves all of them. Each semantic group owns
  // `--ntb-el-<group>-<prop>` variables in its own late sheet (see
  // engine/element-rules.js), so a lock or solo-shuffle repaints exactly those
  // elements and never touches the rest of the page.

  /** The rendered element sheet for the current rules ('' when idle). */
  function elementCssText(rules = state.elementRules) {
    return buildElementRulesCss(rules);
  }

  /** Push ONLY the element sheet to the page: no tokens, no structure. */
  function streamElementRules() {
    if (state.targetTabId == null) return;
    chrome.tabs
      .sendMessage(state.targetTabId, {
        type: MSG.APPLY_ELEMENT_RULES,
        elementRules: cloneElementRules(state.elementRules),
        elementCss: elementCssText(),
      })
      .catch(() => {});
  }

  function elementRule(id) {
    return state.elementRules[id] || null;
  }

  function elementLabel(id) {
    const rule = elementRule(id);
    if (rule && rule.label) return rule.label;
    const group = ELEMENT_GROUP_MAP[id];
    return group ? `${group.label} (${group.badge})` : id;
  }

  /** The page background an element colour must stay readable against. */
  function elementPageBg() {
    return (
      state.themeState['--app-bg'] ||
      state.siteTokens['--app-bg'] ||
      state.themeState['--surface-1'] ||
      'oklch(0.16 0.01 260)'
    );
  }

  function elementSwatchCss(rule) {
    if (!rule || !rule.values) return '';
    return rule.values.color || rule.values['background-color'] || rule.values['border-color'] || '';
  }

  function convertSampledColors(sampled) {
    const out = {};
    Object.entries(sampled || {}).forEach(([prop, raw]) => {
      const ok = parseAnyColor(raw);
      if (ok) out[prop] = oklchToCss(ok.l, ok.c, ok.h);
    });
    return Object.keys(out).length ? out : null;
  }

  async function sampleElementColors(selector, props) {
    if (!selector || state.targetTabId == null) return null;
    const resp = await chrome.tabs
      .sendMessage(state.targetTabId, {
        type: MSG.SAMPLE_ELEMENT_COLORS,
        selector,
        props,
      })
      .catch(() => null);
    return resp && resp.ok ? resp.colors : null;
  }

  /**
   * The one write seam for element rules: store, paint, draft, history, render.
   * Solo-element edits never run the projector, so they cannot disturb tokens.
   */
  function applyElementRuleChange(id, patch, opts = {}) {
    const base = elementRule(id);
    state.elementRules = {
      ...state.elementRules,
      [id]: { ...(base || { id }), ...patch, id },
    };
    streamElementRules();
    renderElements();
    scheduleDraftSave();
    if (opts.label) pushHistory(opts.label);
  }

  /** Lock: freeze the colour the element is painted with RIGHT NOW. */
  async function lockElementGroup(id) {
    const rule = elementRule(id);
    const group = ELEMENT_GROUP_MAP[id];
    const selector = (rule && rule.selector) || (group && group.sampleSelector) || '';
    const props = (rule && rule.props) || (group && group.props) || ['color'];
    let values = rule && rule.values && Object.keys(rule.values).length ? { ...rule.values } : null;
    if (!values) {
      // No override yet: sample the live page so "Lock Links" freezes exactly
      // the blue on screen. Falls back to a readable roll if nothing is visible.
      const sampled = await sampleElementColors(selector, props);
      values =
        convertSampledColors(sampled) ||
        shuffleElementRuleValues(id, {
          pageBgCss: elementPageBg(),
          mode: state.shuffleMode,
          contrastOn: state.contrastOn,
          props,
        });
    }
    applyElementRuleChange(
      id,
      { locked: true, active: true, values },
      { label: `Locked ${elementLabel(id)}` },
    );
    shuffleStatus(`${elementLabel(id)} locked — it survives every full-page shuffle.`);
  }

  function unlockElementGroup(id) {
    applyElementRuleChange(id, { locked: false }, { label: `Unlocked ${elementLabel(id)}` });
    shuffleStatus(`${elementLabel(id)} unlocked — it will follow the next full-page shuffle.`);
  }

  /** Solo shuffle: roll one readable colour for this element group only. */
  function shuffleElementGroup(id) {
    const rule = elementRule(id);
    const group = ELEMENT_GROUP_MAP[id];
    const props = (rule && rule.props) || (group && group.props) || ['color'];
    const values = shuffleElementRuleValues(id, {
      pageBgCss: elementPageBg(),
      mode: state.shuffleMode,
      contrastOn: state.contrastOn,
      props,
    });
    applyElementRuleChange(id, { active: true, values }, { label: `Shuffled ${elementLabel(id)}` });
    shuffleStatus(
      `Shuffled ${elementLabel(id)} only.${rule && rule.locked ? '' : ' Lock it to keep it across full shuffles.'}`,
    );
  }

  function resetElementGroup(id) {
    const rule = elementRule(id);
    if (!rule) return;
    const next = { ...state.elementRules };
    if (rule.custom) delete next[id];
    else next[id] = { ...rule, active: false, values: {} };
    state.elementRules = next;
    streamElementRules();
    renderElements();
    scheduleDraftSave();
    pushHistory(`Reset ${elementLabel(id)}`);
  }

  /** Hand-picked colour. `commit` is false while the native picker is dragged. */
  function setElementColor(id, hex, commit = true) {
    const value = hexToElementValue(hex);
    if (!value) return;
    const rule = elementRule(id);
    const group = ELEMENT_GROUP_MAP[id];
    const props = (rule && rule.props) || (group && group.props) || ['color'];
    const prop = props.includes('color') ? 'color' : props[0];
    const values = { ...((rule && rule.values) || {}), [prop]: value };
    applyElementRuleChange(
      id,
      { active: true, values },
      commit ? { label: `Edited ${elementLabel(id)}` } : {},
    );
  }

  function addCustomElementRule() {
    const input = $('el-sel-input');
    const kindEl = $('el-sel-kind');
    const rule = makeCustomElementRule(input ? input.value : '', kindEl ? kindEl.value : 'text');
    if (!rule) {
      showNotice('That selector is not safe. Try something like .infobox or article header.', 'warn');
      return;
    }
    if (state.elementRules[rule.id]) {
      showNotice('That selector is already in the list.');
      return;
    }
    state.elementRules = { ...state.elementRules, [rule.id]: rule };
    if (input) input.value = '';
    streamElementRules();
    renderElements();
    scheduleDraftSave();
    pushHistory(`Added selector ${rule.selector}`);
    refreshElementCounts();
  }

  /** Live match counts, so every row shows how much it actually touches. */
  async function refreshElementCounts() {
    if (state.targetTabId == null) return;
    const selectors = {};
    ELEMENT_GROUPS.forEach((g) => {
      selectors[g.id] = g.sampleSelector;
    });
    Object.values(state.elementRules).forEach((r) => {
      if (r && r.custom && r.selector) selectors[r.id] = r.selector;
    });
    const resp = await chrome.tabs
      .sendMessage(state.targetTabId, { type: MSG.ELEMENT_MATCH_COUNTS, selectors })
      .catch(() => null);
    if (resp && resp.ok && resp.counts) {
      state.elementCounts = resp.counts;
      renderElements();
    }
  }

  function elementRows() {
    const builtins = ELEMENT_GROUPS.map((g) => {
      const rule = elementRule(g.id);
      return {
        id: g.id,
        label: g.label,
        badge: g.badge,
        title: g.description,
        active: Boolean(rule && rule.active),
        locked: Boolean(rule && rule.locked),
        swatch: elementSwatchCss(rule),
        count: state.elementCounts[g.id],
      };
    });
    const customs = Object.values(state.elementRules)
      .filter((r) => r && r.custom)
      .map((r) => ({
        id: r.id,
        label: r.label,
        badge: 'sel',
        title: r.selector,
        active: Boolean(r.active),
        locked: Boolean(r.locked),
        swatch: elementSwatchCss(r),
        count: state.elementCounts[r.id],
      }));
    return [...builtins, ...customs];
  }

  function renderElements() {
    const host = $('el-list');
    if (!host) return;
    const rows = elementRows();
    host.innerHTML = rows
      .map((row) => {
        const count = Number.isFinite(row.count) ? `${row.count}` : '—';
        return `<li class="cs-el-row${row.active ? ' is-active' : ''}${
          row.locked ? ' is-locked' : ''
        }" role="listitem">
  <button type="button" class="cs-el-swatch" data-el-color="${esc(row.id)}" title="Pick a colour for ${esc(
          row.label,
        )}" aria-label="Pick a colour for ${esc(row.label)}" style="${
          row.swatch ? `background:${esc(row.swatch)}` : ''
        }"></button>
  <span class="cs-el-name">${esc(row.label)}<span class="cs-el-badge ntb-mono">${esc(
          row.badge,
        )}</span></span>
  <span class="cs-el-count ntb-mono" title="Matching elements on this page">${count}</span>
  <span class="cs-el-actions">
  <button type="button" class="cs-el-act" data-el-shuffle="${esc(row.id)}" title="Shuffle only ${esc(
          row.label,
        )}" aria-label="Shuffle only ${esc(row.label)}">↻</button>
  <button type="button" class="cs-el-act${row.locked ? ' is-on' : ''}" data-el-lock="${
          row.id
        }" aria-pressed="${row.locked}" title="${
          row.locked ? 'Unlock' : 'Lock'
        } ${esc(row.label)} across full-page shuffles" aria-label="Lock ${esc(row.label)}">${
          row.locked ? '🔒' : '🔓'
        }</button>
  <button type="button" class="cs-el-act" data-el-reset="${esc(row.id)}" title="Reset ${esc(
          row.label,
        )}" aria-label="Reset ${esc(row.label)}"${
          row.active ? '' : ' hidden'
        }>×</button>
  </span>
</li>`;
      })
      .join('');
    const badge = $('el-count');
    if (badge) badge.textContent = String(rows.filter((r) => r.active).length);
  }

  /** Switch between Fine-Tune and Elements inside the Fine-Tune surface. */
  function selectRefinePane(name) {
    const target = name === 'elements' ? 'elements' : 'finetune';
    document.querySelectorAll('[data-refine-pane]').forEach((pane) => {
      pane.hidden = pane.dataset.refinePane !== target;
    });
    document.querySelectorAll('[data-refine-pill]').forEach((btn) => {
      const on = btn.dataset.refinePill === target;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    });
    if (target === 'elements') {
      renderElements();
      refreshElementCounts();
    }
  }

  /**
   * Open the platform colour picker for one element group. A native input keeps
   * live dragging at 60fps and needs no bespoke wheel UI.
   */
  function openElementPicker(id) {
    const input = $('el-color');
    if (!input) return;
    state.elementPickId = id;
    input.value = elementValueHex(elementSwatchCss(elementRule(id))) || '#808080';
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
        return;
      } catch (_) {
        // Fall through to a click for browsers that refuse a programmatic picker.
      }
    }
    input.click();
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
    state.baseSiteTokens = projected.baseSiteTokens || state.siteTokens;
    state.fineTuneStatsByLayer = projected.fineTuneStatsByLayer || {};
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
  /**
   * The site metadata the projector sees: per-site classification (categories,
   * pins, links, locks) plus THIS session's colour picks. Keeping the picks off
   * `state.siteMeta` is what stops one edit from outliving every theme.
   */
  function projectionMeta() {
    return { ...state.siteMeta, manualOverrides: { ...state.manualEdits } };
  }

  function projectAndStreamToTab(isLiveDraft = true, opts = {}) {
    const final = opts.final === true;
    const engine = themeObject();
    const structural =
      state.structureDirty ||
      !state.classifiedTokens.length ||
      state.classifiedSiteMode !== state.siteMode;

    if (structural) {
      const projected = projectThemeToSite(engine, state.scannedTokens, state.siteMode, projectionMeta(), {
        existingSiteTokens: state.siteTokens,
        fineTuneLayers: state.fineTuneLayers,
        contrastFloor: activeContrastFloor(),
        paintedPairs: state.paintedPairs,
        shuffleMode: state.shuffleMode || 'full',
      });
      adoptProjection(projected);
    } else {
      // Value tier: reuse the cached classification and skip selector/binding
      // rebuilds. Still runs the whole pipeline (not just a colour map) because
      // the Fine-Tune pass needs the pre-tune base it returns.
      const projected = projectThemeToSite(engine, null, state.siteMode, projectionMeta(), {
        classifiedTokens: state.classifiedTokens,
        existingSiteTokens: state.siteTokens,
        skipStructure: true,
        fineTuneLayers: state.fineTuneLayers,
        contrastFloor: activeContrastFloor(),
        paintedPairs: state.paintedPairs,
        shuffleMode: state.shuffleMode || 'full',
      });
      state.siteTokens = projected.siteTokens || {};
      state.baseSiteTokens = projected.baseSiteTokens || state.siteTokens;
      state.fineTuneStatsByLayer = projected.fineTuneStatsByLayer || {};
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
        siteMeta: projectionMeta(),
        // Element locks ride along on commit frames only: they are independent
        // of tokens, and a drag frame must stay values-only.
        elementRules: cloneElementRules(state.elementRules),
        elementCss: elementCssText(),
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
      // Re-read before writing: engine preferences must never save a stale copy
      // of the theme store over a theme that was saved in the meantime.
      const fresh = await loadStore();
      fresh.enginePrefs = {
        ...fresh.enginePrefs,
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
      state.store = await saveStore(fresh);
    }, 250);
  }

  /**
   * Persist per-site classification (categories, pins, nicknames, links, locks).
   *
   * `invalidateStructure` is on by default because a real edit can change how
   * tokens are classified. A history restore only changes WHICH theme is
   * painted, never how the site is classified, so it passes `false`: dirtying
   * the cache there forced a structural re-projection on the next gesture, and
   * that re-derivation is exactly what drifted a restored theme.
   */
  async function saveCurrentSiteMeta({ invalidateStructure = true } = {}) {
    if (!state.siteKey) return;
    // Colour picks are deliberately excluded: they belong to the theme being
    // edited, not to the site. `manualOverrides: {}` also clears picks left
    // behind by an older build (they were adopted into the session on hydrate).
    state.siteMeta = await updateSiteMeta(state.siteKey, {
      ...state.siteMeta,
      manualOverrides: {},
    });
    // Any persisted siteMeta change (category, pin, nickname, link, lock) can
    // change how tokens are classified, so the structural cache is invalid.
    if (invalidateStructure) markStructureDirty();
  }

  // ---- Single Write Seam ----
  function applyToken(key, value, record = true, writeStorage = true) {
    if (!TOKEN_MAP[key] || typeof value !== 'string' || state.lockedTokens.has(key)) return;
    // Autoplay previews live without churn; the frame about to be replaced is
    // captured first, so a roll the user liked is never lost.
    if (record) protectAutoplayRoll();
    resetAdjustBase();
    delete state.preLinkValues[key];
    const preserveBorders = state.shuffleMode === 'creative';
    const res1 = resolveTheme({ ...themeObject(), [key]: value }, resolverCtx(preserveBorders));
    state.cohesionSig = res1.cohesionSig;
    let next = res1.theme;
    const floor = record ? activeContrastFloor() : 0;
    if (floor > 0) {
      const enforced = enforceThemeContrast(next, floor, resolverCtx(preserveBorders));
      const harmonized = harmonizeEngineTextLinkContrast(enforced, {
        lockedTokens: state.lockedTokens,
        minFloor: floor,
        mode: state.shuffleMode || 'full',
      });
      const res2 = resolveTheme(harmonized, resolverCtx(preserveBorders));
      state.cohesionSig = res2.cohesionSig;
      next = res2.theme;
    }
    Object.entries(next).forEach(([k, v]) => {
      state.themeState[k] = v;
    });
    projectAndStreamToTab(true, { final: record });
    if (record) pushHistory(`Edited ${key}`);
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
      resetAdjustContext = true,
      preserveBorders = false,
      minContrast = null,
      resetFineTune = false,
      historyLabel = 'Theme change',
    } = options;

    if (record) protectAutoplayRoll();

    // A fresh Shuffle or Generate builds a new theme, so the previous theme's
    // selective fixes must not leak onto it. Wiping here (before the projection)
    // means Undo restores the old theme AND its layer stack in one step.
    if (resetFineTune && state.fineTuneLayers.length) {
      state.fineTuneLayers = [];
      state.activeFineTuneId = null;
    }
    // Hand-made colour picks are selective edits too: a fresh Shuffle or
    // Generate must paint the new theme, not the previous session's picks.
    if (resetFineTune) state.manualEdits = {};
    // A full-page Shuffle/Generate repaints everything EXCEPT locked element
    // groups; solo-shuffled-but-unlocked groups reset so no stale override sits
    // on top of the fresh palette.
    if (resetFineTune) {
      const { rules, changed } = resetUnlockedElementRules(state.elementRules);
      if (changed) {
        state.elementRules = rules;
        streamElementRules();
      }
    }
    // A fresh Shuffle / Generate builds a NEW theme. Dropping the editing
    // context means Save can only offer `Save as New`, so a shuffle can never be
    // written over the theme it was derived from.
    if (resetFineTune) {
      state.editingThemeId = null;
      state.editingThemeName = null;
      // Keep the Generator anchored to the freshly shuffled theme so dragging a
      // gen-* slider can never snap the page back to a stale unrelated seed.
      const anchor = parseAnyColor(state.themeState['--primary-fill'] || '');
      if (anchor) {
        state.paletteParams.hue = Math.round(anchor.h) % 360;
        state.paletteParams.chroma = clamp(Math.round(anchor.c * 1000) / 1000, 0, 0.4);
      }
    }

    Object.keys(next).forEach((k) => {
      delete state.preLinkValues[k];
    });
    if (resetAdjustContext) resetAdjustBase();

    const keepBorders = preserveBorders || state.shuffleMode === 'creative';
    const res1 = resolveTheme(next, resolverCtx(keepBorders));
    state.cohesionSig = res1.cohesionSig;
    let final = res1.theme;

    const floor = activeContrastFloor(minContrast);
    if (floor > 0) {
      final = enforceThemeContrast(final, floor, resolverCtx(keepBorders));
      final = harmonizeEngineTextLinkContrast(final, {
        lockedTokens: state.lockedTokens,
        minFloor: floor,
        mode: state.shuffleMode || 'full',
      });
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
    if (record) pushHistory(historyLabel);
    if (writeStorage) schedulePersistPrefs();
    if (render === 'fast') renderDragFrame();
    else if (render) renderAll();
  }

  // ---- Snapshot History (Visual Undo / Redo) ----
  //
  // ONE authority for Undo, Redo and the Visual History strip: the pure engine
  // in `history-store.js` owns the timeline. This file only knows how to CAPTURE
  // the whole visual truth and how to RESTORE a snapshot verbatim.
  //
  // The old implementation stored `{theme, links, locked, siteManual, fineTune}`
  // and replayed it through `projectAndStreamToTab()`, so Undo re-ran border
  // cohesion, the contrast guardrail and the projector. That is what made an
  // undone Pastel theme come back with shifted lightness/chroma. Snapshots now
  // carry the painted site tokens themselves and are streamed untouched.

  /** The complete visual state currently painted on the live website. */
  function captureFullSnapshot() {
    return {
      engineTokens: themeObject(),
      baseSiteTokens: { ...(state.baseSiteTokens || {}) },
      siteTokens: { ...(state.siteTokens || {}) },
      fineTuneLayers: cloneFineTuneLayers(),
      activeFineTuneId: state.activeFineTuneId || null,
      manualOverrides: { ...(state.manualEdits || {}) },
      // The semantic element layer is part of the painted pixels, so it is part
      // of the snapshot: Undo must reverse a Link lock or a solo Paragraph
      // shuffle byte-for-byte, exactly like a token edit.
      elementRules: cloneElementRules(state.elementRules),
      links: cloneLinks(),
      locked: [...state.lockedTokens],
      siteLinks: { ...((state.siteMeta && state.siteMeta.links) || {}) },
      siteLocked: [...((state.siteMeta && state.siteMeta.locked) || [])],
      // Control settings travel too, so the generator chips and sliders match
      // the theme the user is looking at after an undo.
      controls: {
        harmony: state.harmony,
        spread: state.spread,
        paletteParams: { ...state.paletteParams },
        mode: state.mode,
        shuffleMode: state.shuffleMode,
        pastelTone: state.pastelTone,
        creativeRules: { ...state.creativeRules },
        creativeContrast: state.creativeContrast,
        contrastOn: state.contrastOn,
        ftTarget: state.ftTarget,
      },
    };
  }

  /**
   * VERBATIM restore: state first, then the frozen token map straight to the
   * page. Nothing here regenerates a colour, re-projects, or re-runs a cohesion
   * / contrast pass, so the theme comes back pixel-identical.
   */
  function restoreFullSnapshot(snap, entry) {
    const c = snap.controls || {};
    state.themeState = { ...(snap.engineTokens || state.themeState) };
    state.baseSiteTokens = { ...(snap.baseSiteTokens || {}) };
    state.siteTokens = { ...(snap.siteTokens || {}) };
    state.fineTuneLayers = cloneFineTuneLayers(snap.fineTuneLayers || []);
    state.activeFineTuneId = state.fineTuneLayers.some((l) => l.id === snap.activeFineTuneId)
      ? snap.activeFineTuneId
      : state.fineTuneLayers[0]
        ? state.fineTuneLayers[0].id
        : null;
    state.manualEdits = { ...(snap.manualOverrides || {}) };
    state.elementRules = cloneElementRules(snap.elementRules || {});
    state.tokenLinks = cloneLinks(snap.links || {});
    setLockedFrom(snap.locked || []);
    state.siteMeta = {
      ...state.siteMeta,
      manualOverrides: {},
      links: { ...(snap.siteLinks || {}) },
      locked: [...(snap.siteLocked || [])],
    };

    if (c.harmony != null) state.harmony = c.harmony;
    if (c.spread != null) state.spread = c.spread;
    if (c.paletteParams) Object.assign(state.paletteParams, c.paletteParams);
    if (c.mode) state.mode = c.mode;
    if (c.shuffleMode) state.shuffleMode = c.shuffleMode;
    if (c.pastelTone) state.pastelTone = c.pastelTone;
    if (c.creativeRules) Object.assign(state.creativeRules, c.creativeRules);
    if (c.creativeContrast != null) state.creativeContrast = c.creativeContrast;
    if (typeof c.contrastOn === 'boolean') state.contrastOn = c.contrastOn;
    if (c.ftTarget) state.ftTarget = c.ftTarget;

    // A gesture must never compound across an undo: the restored theme is the
    // new base for the next drag, and no warm buffers may survive the jump.
    state.adjustBase = null;
    state.cohesionSig = null;
    fineTuneBuffer = null;
    // Link scratch values belong to the link edit in flight, not to a theme. A
    // stale entry would be folded back into an `auto` token by linkBaseTheme()
    // on the next link edit, so it must not survive the jump.
    state.preLinkValues = {};

    // A drag frame queued in the next animation frame would repaint the theme
    // we just left, so the verbatim snapshot must win the race.
    if (liveStreamRaf) cancelAnimationFrame(liveStreamRaf);
    if (fineTuneStreamRaf) cancelAnimationFrame(fineTuneStreamRaf);
    liveStreamRaf = 0;
    fineTuneStreamRaf = 0;
    pendingColors = null;
    pendingCommit = null;
    pendingStructure = null;

    if (state.targetTabId != null) {
      state.sentStructureVersion = state.structureVersion;
      chrome.tabs
        .sendMessage(state.targetTabId, {
          type: MSG.APPLY_LIVE_THEME,
          engineTokens: { ...state.themeState },
          siteTokens: { ...state.siteTokens },
          selectors: { ...state.selectors },
          bindings: state.bindings,
          links: cloneLinks(),
          locked: [...state.lockedTokens],
          mode: state.siteMode,
          coverage: state.coverage,
          isLiveDraft: true,
          siteMeta: projectionMeta(),
          elementRules: cloneElementRules(state.elementRules),
          elementCss: elementCssText(),
        })
        .catch(() => {});
    }

    // The committed theme now IS the base, so the shared sliders return to
    // neutral instead of showing values that no longer describe anything.
    writeAdjustControls(ADJUST_DEFAULTS);
    syncControlsFromState();
    renderAll();
    // Persist the restored per-site links/locks WITHOUT invalidating the
    // structural cache: the site is unchanged, so the next drag must reuse the
    // cached selectors/bindings and the value-only projection path. Marking it
    // dirty here made the first gesture after an Undo re-project structurally
    // and drift away from the pixels just restored.
    saveCurrentSiteMeta({ invalidateStructure: false });
    scheduleDraftSave();
    state.isDirty = true;
    shuffleStatus(
      `Restored: ${entry.label} (${history.getMeta().index + 1}/${history.getMeta().length})`,
    );
  }

  const history = createHistoryStore({
    maxEntries: 60,
    onChange: () => {
      syncHistoryButtons();
      const pop = $('sh-history-pop');
      if (pop && !pop.hidden) renderHistoryPopover();
    },
  });

  /**
   * Autoplay previews live without churning the stack, so the frame that is
   * about to be replaced must be committed BEFORE the next mutation. This is
   * what keeps "the theme I stopped on" undoable forever.
   */
  function protectAutoplayRoll() {
    if (!state.isPlaying) return;
    history.commit(captureFullSnapshot(), 'Autoplay pick');
  }

  /** Commit the current painted state under a human-readable label. */
  function pushHistory(label) {
    if (history.isRestoring()) return false;
    const committed = history.commit(captureFullSnapshot(), label || 'Theme change');
    // Every committed edit is auto-drafted, so closing the panel, refreshing or
    // restarting Chrome can never lose a long session.
    state.isDirty = true;
    scheduleDraftSave();
    return committed;
  }

  function jumpHistory(index) {
    return history.jumpTo(index, restoreFullSnapshot);
  }

  function undoTheme() {
    if (!history.canUndo()) return;
    history.undo(restoreFullSnapshot);
  }

  function redoTheme() {
    if (!history.canRedo()) return;
    history.redo(restoreFullSnapshot);
  }

  function syncHistoryButtons() {
    const meta = history.getMeta();
    const u = $('sh-undo');
    const r = $('sh-redo');
    if (u) {
      u.disabled = !meta.canUndo;
      u.title = meta.canUndo ? `Undo: ${meta.prevLabel} (Ctrl+Z)` : 'Nothing to undo yet';
    }
    if (r) {
      r.disabled = !meta.canRedo;
      r.title = meta.canRedo ? `Redo: ${meta.nextLabel} (Ctrl+Shift+Z)` : 'Nothing to redo';
    }
    const pill = $('sh-history');
    const pop = $('sh-history-pop');
    if (pill) {
      pill.textContent = `History (${meta.length})`;
      pill.disabled = meta.length === 0;
      if (pop) pill.setAttribute('aria-expanded', String(!pop.hidden));
    }
  }

  function timeAgo(ts) {
    const secs = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 1000));
    if (secs < 5) return 'just now';
    if (secs < 60) return `${secs}s ago`;
    const mins = Math.round(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    return `${Math.round(mins / 60)}h ago`;
  }

  /** Newest-first snapshot rows with 4-swatch previews. */
  function renderHistoryPopover() {
    const host = $('sh-history-list');
    if (!host) return;
    const items = history.getMeta().items.slice().reverse();
    host.innerHTML = items
      .map(
        (item) => `<li><button type="button" class="cs-history-row${
          item.isCurrent ? ' is-current' : ''
        }" data-history-index="${item.index}" aria-current="${item.isCurrent}"><span class="cs-history-swatches" aria-hidden="true">${item.swatches
          .map((c) => `<i style="background:${esc(c)}"></i>`)
          .join('')}</span><span class="cs-history-label">${esc(
          item.label,
        )}</span><span class="cs-history-time">${esc(timeAgo(item.timestamp))}</span></button></li>`,
      )
      .join('');
  }

  function toggleHistoryPopover(force) {
    const pop = $('sh-history-pop');
    if (!pop) return;
    const open = force != null ? force : pop.hidden;
    pop.hidden = !open;
    if (open) renderHistoryPopover();
    const pill = $('sh-history');
    if (pill) pill.setAttribute('aria-expanded', String(open));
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
      const harmonized = harmonizeEngineTextLinkContrast(enforced, {
        lockedTokens: state.lockedTokens,
        minFloor: floor,
        mode: state.shuffleMode || 'full',
      });
      const res2 = resolveTheme(harmonized, resolverCtx(preserveBorders));
      state.cohesionSig = res2.cohesionSig;
      next = res2.theme;
    }
    Object.entries(next).forEach(([k, v]) => {
      state.themeState[k] = v;
    });
    projectAndStreamToTab(true, { final: true });
    resetAdjustBase();
    pushHistory('Edited token links');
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
      // Session + theme only. Writing this into `siteMeta` is what made one pick
      // survive every saved theme and every global shuffle.
      state.manualEdits[key] = serialized;
      if (state.siteMeta.manualOverrides) delete state.siteMeta.manualOverrides[key];
      projectAndStreamToTab(true, { final: record });
      if (record) renderSiteTokens();
      else renderDragFrame();
      if (record) {
        pushHistory(`Edited ${key}`);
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
    // Preview the same mode-constrained seed that Generate/Apply will use.
    const colors = generateAdvancedPalette(generatorSeedForMode(p));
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

  // Deterministic seed for the Generate/Apply/Live path: the sliders are the
  // source of truth and the selected Shuffler mode (Full/Pastel/Rich/Creative)
  // only adds that mode's constraints. Unlike shuffles, nothing is randomised.
  function generatorSeedForMode(params) {
    const mode = state.shuffleMode || 'full';
    if (mode === 'pastel') {
      const tone = ['light', 'dark'].includes(state.pastelTone) ? state.pastelTone : params.mode;
      return {
        ...params,
        pastel: true,
        pastelTone: state.pastelTone,
        mode: tone,
        pastelTextStyle: 'accent',
        pastelTextShift: 155,
        pastelTextRatio: 0.8,
        lift: 0.02,
        gain: 0.99,
        gamma: 1,
      };
    }
    if (mode === 'rich') {
      return { ...params, accentChromaRange: [0.15, 0.22], chroma: clamp(params.chroma, 0.15, 0.22) };
    }
    if (mode === 'creative') {
      return { ...params, creative: true, creativeRules: { ...(state.creativeRules || {}) } };
    }
    return params;
  }

  function paletteToTheme() {
    // No siteMode override here: the selected Dark/Light generator tone is what
    // gets generated, then projected onto the site semantically by the
    // projector (so a dark palette on a light page still maps background to
    // `--app-bg` and ink to `--text-primary`).
    const seed = generatorSeedForMode(currentGeneratorParams());
    const generated = seed.creative === true ? generateCreativeTheme(seed) : generateCohesiveTheme(seed);
    const next = { ...themeObject() };
    TOKENS.forEach((t) => {
      if (!state.lockedTokens.has(t.key)) next[t.key] = generated[t.key];
    });
    return next;
  }

  function generateTheme(label = 'Generated theme') {
    applyMany(paletteToTheme(), true, {
      protectLocked: true,
      resetFineTune: true,
      historyLabel: label,
    });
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

  function randomizeAndApply(label = 'Shuffle') {
    randomizeGeneratorParams();
    renderGenerator();
    generateTheme(label);
  }

  function onParamInput() {
    if (state.livePreview) {
      applyMany(paletteToTheme(), false, { writeStorage: false, protectLocked: true, render: 'fast' });
    } else {
      renderGenerator();
      if ($('genux-entry-status')) $('genux-entry-status').textContent = 'Live preview off — click Generate to apply';
    }
  }

  function onParamCommit() {
    if (state.livePreview) {
      // Finalise: drag frames send colours only, so the committed palette
      // (engine tokens) needs one small commit frame to reach the tab's draft.
      projectAndStreamToTab(true, { final: true });
      pushHistory('Generator settings');
      schedulePersistPrefs();
    }
  }

  // ---- Shuffler & Creative ----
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

  function applyCohesiveSeed(seed, record, writeStorage, historyLabel = 'Shuffled theme') {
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
      // Only recorded shuffles start a new theme; autoplay ticks leave the
      // user's selective fixes alone.
      resetFineTune: Boolean(record),
      historyLabel,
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
      randomizeAndApply(label);
    } else {
      const seed = buildModeSeed(mode, currentGeneratorParams(), {
        pastelTone: state.pastelTone,
        lastPastelHue: state.lastPastelHue,
        creativeRules: state.creativeRules,
        siteMode: state.siteMode,
      });
      applyCohesiveSeed(seed, true, true, `${label} shuffle`);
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
      resetFineTune: true,
      historyLabel: 'Shuffled within theme',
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
    applyMany(next, true, {
      protectLocked: true,
      resetFineTune: true,
      historyLabel: 'Free shuffle',
    });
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
      // Autoplay ticks preview live without pushing snapshots. Stopping is the
      // moment the roll becomes a keeper, so commit it as a real history step.
      pushHistory('Autoplay pick');
      shuffleStatus('Autoplay off.');
    }
  }

  // ---- Unified adjustment engine (Fine-Tune -> "All Colors") ----
  /**
   * The ONE control table behind whole-theme tuning AND selective layers.
   *
   * The same DOM sliders serve both targets: with `All Colors` active they feed
   * `applyUnifiedAdjustments()` over the frozen pre-tune theme; with Hue Range /
   * Neutrals / Picked Color active they write the active layer's offsets. One
   * table means the two paths can never drift apart, and there is exactly one
   * place a slider value can come from.
   */
  const ADJUST_SLIDER_SPEC = {
    'adj-hue': { key: 'hueShift', fmt: (v) => `${v > 0 ? '+' : ''}${Math.round(v)}\u00b0` },
    'adj-chroma': { key: 'chromaGain', fmt: (v) => `${v.toFixed(2)}\u00d7` },
    'adj-light': { key: 'lightShift', fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}` },
    'adj-contrast': { key: 'contrast', fmt: (v) => v.toFixed(2) },
    'adj-separation': { key: 'separation', fmt: (v) => v.toFixed(2) },
    'adj-dehaze': { key: 'dehaze', fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}` },
    'adj-vibrance': { key: 'vibrance', fmt: (v) => v.toFixed(2) },
    'adj-warmth': { key: 'warmth', fmt: (v) => `${v > 0 ? '+' : ''}${Math.round(v)}\u00b0` },
    'adj-tint-hue': { key: 'tintHue', fmt: (v) => `${Math.round(v)}\u00b0` },
    'adj-tint-chroma': { key: 'tintChroma', fmt: (v) => v.toFixed(3) },
    'adj-lift': { key: 'lift', fmt: (v) => v.toFixed(3) },
    'adj-gain': { key: 'gain', fmt: (v) => v.toFixed(3) },
    'adj-gamma': { key: 'gamma', fmt: (v) => v.toFixed(2) },
  };
  const ADJUST_IDS = Object.keys(ADJUST_SLIDER_SPEC);

  function isAllColorsTarget() {
    return state.ftTarget === 'all';
  }

  /** Every adjustment parameter, read from the shared sliders. */
  function readAdjustParams() {
    const params = { ...ADJUST_DEFAULTS };
    ADJUST_IDS.forEach((id) => {
      const el = $(id);
      if (!el) return;
      const v = parseFloat(el.value);
      if (Number.isFinite(v)) params[ADJUST_SLIDER_SPEC[id].key] = v;
    });
    return params;
  }

  /** Repaint the shared sliders (fill, thumb, readout, modified dot). */
  function paintAdjustControls() {
    ADJUST_IDS.forEach((id) => {
      const el = $(id);
      if (!el) return;
      const spec = ADJUST_SLIDER_SPEC[id];
      const v = parseFloat(el.value);
      if (!Number.isFinite(v)) return;
      syncGlassSlider(el, ADJUST_DEFAULTS[spec.key], spec.fmt);
    });
  }

  /** Write a full parameter set into the shared sliders (target switches). */
  function writeAdjustControls(params) {
    ADJUST_IDS.forEach((id) => {
      const el = $(id);
      if (!el) return;
      const v = params[ADJUST_SLIDER_SPEC[id].key];
      if (Number.isFinite(v)) el.value = String(v);
    });
    paintAdjustControls();
  }

  /** Drop the frozen base so the next gesture starts from the live theme. */
  function resetAdjustBase() {
    state.adjustBase = null;
  }

  /**
   * One whole-theme pass. The base theme is frozen on the first frame of a
   * gesture, so dragging a slider back and forth is always pure — it can never
   * compound on itself — and the commit is a single undo step.
   */
  function applyAllColorsAdjust() {
    if (!state.adjustBase) state.adjustBase = { ...state.themeState };
    const tuned = applyUnifiedAdjustments(state.adjustBase, readAdjustParams(), null, {
      allowedTypes: [...state.adjustScopes],
    });
    paintAdjustControls();
    // 'fast' = drag tier: colour-only projection + in-place readouts, no list rebuild.
    applyMany({ ...state.adjustBase, ...tuned }, false, {
      writeStorage: false,
      protectLocked: true,
      resetAdjustContext: false,
      render: 'fast',
    });
  }

  function commitAdjust(sliderKey) {
    projectAndStreamToTab(true, { final: true });
    pushHistory(sliderKey ? `Adjusted ${sliderKey}` : 'Adjusted colours');
    schedulePersistPrefs();
  }

  function paintAdjustScopeChips() {
    document.querySelectorAll('#ft-all-scopes [data-adj-scope]').forEach((btn) => {
      const on = state.adjustScopes.has(btn.dataset.adjScope);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  /** Enter the whole-theme target: neutral sliders, scopes visible, masks hidden. */
  function enterAllColorsTarget() {
    state.ftTarget = 'all';
    state.adjustBase = { ...state.themeState };
    writeAdjustControls(ADJUST_DEFAULTS);
    syncFineTuneModeUI('all');
    paintAdjustScopeChips();
    paintFineTuneWindows();
    renderFineTuneLayerList();
  }

  /**
   * Tinting grays is a primary action on the Neutrals band, so the tint pair is
   * promoted out of the collapsed drawer there and returned to it afterwards.
   */
  function syncTintPromotion(kind) {
    const group = $('ft-tint-group');
    const promoted = $('ft-tint-promoted');
    const slot = $('ft-polish-tint-slot');
    if (!group || !promoted || !slot) return;
    const host = kind === 'neutral' ? promoted : slot;
    if (group.parentElement !== host) host.appendChild(group);
    promoted.hidden = kind !== 'neutral';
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
    host.innerHTML = renderSiteTokensMarkup(state.classifiedTokens, state.siteTokens, projectionMeta(), {
      searchQuery: state.siteSearch,
      categoryFilter: state.siteCategoryFilter,
      activeSiteTokenKey: state.editorTargetType === 'site' ? state.activeSiteTokenKey : null,
      readoutFormat: state.readoutFormat,
      collapsedGroups: state.collapsedSiteGroups,
      expandedTokens: state.expandedSiteTokens,
      showAll: state.showAllSiteTokens,
    });
  }

  function renderLibrary() {
    const host = $('ntb-library-list');
    if (!host) return;
    const q = $('tk-search') ? $('tk-search').value : '';
    const currentDomain = state.tabUrl ? siteMetaKeyForUrl(state.tabUrl) : '';
    // Only the site you are on starts open once the library spans several
    // domains; everything else is one click away under its caret.
    if (!state.libraryCollapseInit) {
      state.libraryCollapseInit = true;
      const groups = listThemesGroupedByDomain(state.store);
      state.collapsedLibraryDomains =
        groups.length > 2
          ? new Set(groups.map((g) => g.domainKey).filter((k) => k !== currentDomain))
          : new Set();
    }
    host.innerHTML = renderLibraryMarkup(state.store, PRESETS, {
      query: q,
      activeSiteMode: state.siteMode,
      currentDomain,
      filter: state.libraryFilter,
      collapsed: state.collapsedLibraryDomains,
      expandedSections: state.expandedLibrarySections,
      expandedRows: state.expandedLibraryRows,
      trash: state.libraryFilter === 'trash',
    });
    const count = $('lib-trash-count');
    if (count) count.textContent = `(${(state.store && state.store.trash ? state.store.trash.length : 0)})`;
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

  // ---- Selective Fine-Tune (adjustment layers) ----
  /**
   * Orchestration only: all colour math lives in `engine/fine-tune.js`, and the
   * projection stays owned by `theme-projector.js`. The rule that matters here is
   * that a Fine-Tune drag never re-projects, re-classifies, rebuilds a token list
   * or refreshes a selector sheet: it re-runs the layer stack over the cached
   * pre-tune map and streams values only.
   */

  const FT_SLIDER_SPEC = {
    ...ADJUST_SLIDER_SPEC,
    // The arc is stored as start/end, so these two carry a start and a SPAN and
    // are applied explicitly rather than through `path` (see read/write below).
    'ft-hue-center': { derived: 'hueStart', fmt: (v) => `${Math.round(v)}\u00b0` },
    'ft-hue-spread': { derived: 'hueSpan', fmt: (v) => `${Math.round(v)}\u00b0` },
    'ft-l-min': { path: ['mask', 'lMin'], fmt: (v) => v.toFixed(2) },
    'ft-l-max': { path: ['mask', 'lMax'], fmt: (v) => v.toFixed(2) },
    'ft-l-feather': { path: ['mask', 'lFeather'], fmt: (v) => v.toFixed(2) },
    'ft-tolerance': { path: ['mask', 'tolerance'], fmt: (v) => v.toFixed(2) },
  };

  function activeFineTuneLayer() {
    if (!state.activeFineTuneId) return null;
    return state.fineTuneLayers.find((l) => l && l.id === state.activeFineTuneId) || null;
  }

  function currentFineTuneKind() {
    const layer = activeFineTuneLayer();
    return layer ? layer.kind : state.ftKindDraft;
  }

  /** Parse the pre-tune projection once per projected colour map. */
  function fineTunePreparedBase() {
    const base = state.baseSiteTokens;
    if (!base) return [];
    let prepared = fineTuneParseCache.get(base);
    if (!prepared) {
      prepared = prepareFineTuneBase(base, buildFineTuneTokenMeta(state.classifiedTokens));
      fineTuneParseCache.set(base, prepared);
    }
    return prepared;
  }

  function fineTuneClusters() {
    const base = state.baseSiteTokens;
    if (!base) return [];
    let clusters = fineTuneClusterCache.get(base);
    if (!clusters) {
      clusters = clusterSiteColors(base, 18);
      fineTuneClusterCache.set(base, clusters);
    }
    return clusters;
  }

  /** Re-run ONLY the layer stack over the cached pre-Fine-Tune projection. */
  function computeFineTunedColors() {
    if (!state.baseSiteTokens || !Object.keys(state.baseSiteTokens).length) {
      state.baseSiteTokens = { ...(state.siteTokens || {}) };
    }
    const base = state.baseSiteTokens || {};
    if (state.baseSiteTokens && (!fineTuneBuffer || fineTuneBuffer.base !== base)) {
      fineTuneBuffer = createFineTuneBuffer(base);
    }
    const res = applyFineTuneLayers(base, state.fineTuneLayers, {
      prepared: fineTunePreparedBase(),
      lockedKeys: state.siteMeta.locked,
      buffer: state.baseSiteTokens ? fineTuneBuffer : null,
    });
    state.fineTuneStatsByLayer = res.matchStatsByLayer;
    return res.siteTokens;
  }

  /** Values-only frame, exactly like every other 60fps path in this file. */
  function sendFineTuneFrame() {
    if (state.targetTabId == null || fineTuneStreamRaf) return;
    fineTuneStreamRaf = requestAnimationFrame(() => {
      fineTuneStreamRaf = 0;
      chrome.tabs
        .sendMessage(state.targetTabId, {
          type: MSG.APPLY_LIVE_THEME,
          siteTokens: state.siteTokens,
          isLiveDraft: true,
          isDragFrame: true,
        })
        .catch(() => {});
    });
  }

  function streamFineTuneFrame() {
    state.siteTokens = computeFineTunedColors();
    renderFineTuneMatch();
    sendFineTuneFrame();
  }

  /** One deferred commit per gesture: history + storage + a small final frame. */
  function commitFineTuneEdit() {
    if (!state.fineTuneLayers.length) return;
    projectAndStreamToTab(true, { final: true });
    const layer = activeFineTuneLayer();
    pushHistory(layer ? `Fine-Tune: ${describeFineTuneLayer(layer)}` : 'Fine-Tune edit');
    schedulePersistPrefs();
    renderFineTuneLayerList();
  }

  /** Read every control into a layer-shaped model (all three masks at once). */
  function readFineTuneControls() {
    const existing = activeFineTuneLayer();
    const model = {
      kind: currentFineTuneKind(),
      // Seed from the layer's own mask so fields with no slider (feathers,
      // allHues, the color mask) survive every read instead of resetting.
      mask: { ...FT_MASK_DEFAULTS, ...((existing && existing.mask) || {}) },
      offsets: { ...FT_OFFSET_DEFAULTS },
    };
    Object.keys(FT_SLIDER_SPEC).forEach((id) => {
      const spec = FT_SLIDER_SPEC[id];
      const el = $(id);
      if (!el) return;
      const v = parseFloat(el.value);
      if (!Number.isFinite(v)) return;
      // Mask sliders carry their field under `path`; the five shared `adj-*`
      // primaries carry their offset under `key`. Both land on the layer, so the
      // same controls tune a selective target and the whole theme.
      if (spec.path) model[spec.path[0]][spec.path[1]] = v;
      else if (spec.key) model.offsets[spec.key] = v;
    });
    // Rebuild the arc from (start, span): the two range controls are the only
    // place the UI keeps it, so a drag, a preset and a typed value all agree.
    const startEl = $('ft-hue-center');
    const spanEl = $('ft-hue-spread');
    const start = parseFloat(startEl ? startEl.value : NaN);
    const span = parseFloat(spanEl ? spanEl.value : NaN);
    if (Number.isFinite(start)) model.mask.hueStart = normaliseHue(start);
    const spanV = Number.isFinite(span) ? clamp(span, 0, 360) : effectiveHueSpan(model.mask);
    model.mask.hueEnd = normaliseHue(model.mask.hueStart + spanV);
    model.mask.allHues = spanV >= 360;
    return model;
  }

  /**
   * Repaint a glass slider after a PROGRAMMATIC value set.
   *
   * The vendor enhancer repaints on the input's own `input` event, which never
   * fires when code assigns `.value`, so one `--lg-progress` write is needed.
   * `syncGlassSlider` is the one implementation of that (it is also the only
   * thing that knows how the vendor positions fill and thumb); this alias exists
   * because the hue/neutral painters still call it by its old name.
   */
  function syncLgSlider(el) {
    syncGlassSlider(el);
  }

  /** Push a model into the controls, including the two hidden selection modes. */
  function writeFineTuneControls(model) {
    Object.keys(FT_SLIDER_SPEC).forEach((id) => {
      const el = $(id);
      if (!el) return;
      const { path, key, fmt } = FT_SLIDER_SPEC[id];
      const prop = path ? path[1] : key;
      if (!prop) return;
      const isMask = path ? path[0] === 'mask' : false;
      const source = isMask ? model.mask : model.offsets;
      const fallback = isMask ? FT_MASK_DEFAULTS[prop] : FT_OFFSET_DEFAULTS[prop];
      const raw = source ? source[prop] : undefined;
      const v = Number.isFinite(raw) ? raw : fallback;
      if (Number(el.value) !== Number(v)) el.value = String(v);
      // One painter for both halves: fill, thumb, readout and modified dot.
      syncGlassSlider(el, fallback, fmt);
    });
    const span = effectiveHueSpan(model.mask);
    const startEl = $('ft-hue-center');
    if (startEl) {
      const startDeg = Math.round(normaliseHue(model.mask.hueStart));
      if (Number(startEl.value) !== startDeg) startEl.value = String(startDeg);
      syncLgSlider(startEl);
      const so = $('ft-hue-center-val');
      if (so) so.textContent = `${startDeg}\u00b0`;
    }
    const spanEl = $('ft-hue-spread');
    if (spanEl) {
      const spanDeg = Math.round(span);
      if (Number(spanEl.value) !== spanDeg) spanEl.value = String(spanDeg);
      syncLgSlider(spanEl);
      const out = $('ft-hue-spread-val');
      if (out) out.textContent = `${spanDeg}\u00b0`;
    }
  }

  /** Create the layer the sliders are editing, the first time one is needed. */
  function ensureFineTuneLayer() {
    const existing = activeFineTuneLayer();
    if (existing) return existing;
    const model = readFineTuneControls();
    const layer = {
      id: 'ft-' + Math.random().toString(36).slice(2, 8),
      enabled: true,
      kind: model.kind,
      mask: { ...FT_MASK_DEFAULTS, ...model.mask },
      offsets: { ...FT_OFFSET_DEFAULTS, ...model.offsets },
      label: '',
    };
    layer.label = describeFineTuneLayer(layer);
    state.fineTuneLayers.push(layer);
    state.activeFineTuneId = layer.id;
    return layer;
  }

  function syncFineTuneLayerFromControls() {
    const layer = ensureFineTuneLayer();
    const model = readFineTuneControls();
    layer.kind = model.kind;
    layer.mask = model.mask;
    layer.offsets = model.offsets;
    layer.label = describeFineTuneLayer(layer);
    renderFineTuneLayerList();
  }

  function applyFineTuneControl(id) {
    const el = $(id);
    if (!el) return;
    const spec = FT_SLIDER_SPEC[id];
    const v = parseFloat(el.value);
    if (spec && Number.isFinite(v) && spec.fmt) {
      const out = $(id + '-val');
      if (out) out.textContent = spec.fmt(v);
    }
    const defaultValue = spec && spec.key ? FT_OFFSET_DEFAULTS[spec.key] : undefined;
    syncGlassSlider(el, defaultValue, spec ? spec.fmt : null);
    // Sync the layer FIRST: the painter reads the mask the sliders just changed.
    syncFineTuneLayerFromControls();
    paintFineTuneWindows();
    streamFineTuneFrame();
  }

  /**
   * Write an explicit hue arc (from a bar drag or preset) into the active layer,
   * then repaint the bar and stream one values-only frame.
   */
  function applyFineTuneHueArc(patch) {
    const layer = ensureFineTuneLayer();
    const mask = { ...FT_MASK_DEFAULTS, ...layer.mask, ...patch };
    mask.hueStart = normaliseHue(mask.hueStart);
    mask.hueEnd = normaliseHue(mask.hueEnd);
    layer.mask = mask;
    layer.label = describeFineTuneLayer(layer);
    writeFineTuneControls({ kind: layer.kind, mask, offsets: layer.offsets });
    paintFineTuneWindows();
    renderFineTuneLayerList();
    streamFineTuneFrame();
  }

  /** The neutral band equivalent of `applyFineTuneHueArc`. */
  function applyFineTuneNeutral(patch) {
    const layer = ensureFineTuneLayer();
    const mask = { ...FT_MASK_DEFAULTS, ...layer.mask, ...patch };
    mask.lMin = clamp(mask.lMin, 0, 1);
    mask.lMax = clamp(mask.lMax, 0, 1);
    layer.mask = mask;
    layer.label = describeFineTuneLayer(layer);
    writeFineTuneControls({ kind: layer.kind, mask, offsets: layer.offsets });
    paintFineTuneWindows();
    renderFineTuneLayerList();
    streamFineTuneFrame();
  }

  /**
   * Paint one arc of a 0-360 bar as at most two runs.
   * A range such as 345deg -> 15deg is two runs, never one 330deg band, so the
   * wrap-around reads correctly at both edges.
   */
  function paintArcSegment(a, b, fromDeg, lenDeg) {
    if (!a) return;
    const start = normaliseHue(fromDeg);
    const span = clamp(lenDeg, 0, 360);
    const first = Math.min(span, 360 - start);
    a.hidden = span <= 0.01;
    a.style.left = `${(start / 360) * 100}%`;
    a.style.width = `${(first / 360) * 100}%`;
    if (!b) return;
    const rest = span - first;
    b.hidden = rest <= 0.01;
    if (rest > 0.01) {
      b.style.left = '0%';
      b.style.width = `${(rest / 360) * 100}%`;
    }
  }

  const FT_HANDLES = () => document.querySelectorAll('#ft-spectrum [data-ft-handle]');
  const FT_NHANDLES = () => document.querySelectorAll('#ft-neutral-bar [data-ft-nhandle]');

  function placeAt(el, fraction) {
    if (!el) return;
    el.style.left = `${clamp(fraction, 0, 1) * 100}%`;
  }

  /** Everything the hue + neutral bars show, derived from the active mask. */
  function paintFineTuneWindows() {
    const layer = activeFineTuneLayer();
    const mask = { ...FT_MASK_DEFAULTS, ...((layer && layer.mask) || {}) };
    const start = normaliseHue(mask.hueStart);
    const span = effectiveHueSpan(mask);
    const end = normaliseHue(start + span);
    const fl = clamp(Number(mask.featherLeft) || 0, 0, 60);
    const fr = clamp(Number(mask.featherRight) || 0, 0, 60);
    const full = span >= 360;

    paintArcSegment($('ft-feather-left'), $('ft-feather-left-b'), start - fl, fl);
    paintArcSegment($('ft-spectrum-window'), $('ft-spectrum-window-b'), start, span);
    paintArcSegment($('ft-feather-right'), $('ft-feather-right-b'), end, fr);

    // The old centre pin is superseded by the arc handles; keep the node (ids are
    // part of the shipped contract) but never show it.
    const pin = $('ft-spectrum-pin');
    if (pin) pin.hidden = true;

    // A feather handle at 0deg would sit exactly under the core edge handle and
    // be unreachable, so it keeps a minimum grab separation. Dragging it away
    // from the edge is what gives it a width.
    const MIN_GRAB = 7;
    FT_HANDLES().forEach((el) => {
      const mode = el.dataset.ftHandle;
      if (mode === 'fl') placeAt(el, (start - Math.max(fl, MIN_GRAB)) / 360);
      else if (mode === 'start') placeAt(el, start / 360);
      else if (mode === 'end') placeAt(el, end / 360);
      else if (mode === 'fr') placeAt(el, (end + Math.max(fr, MIN_GRAB)) / 360);
      else if (mode === 'move') {
        el.style.left = `${(start / 360) * 100}%`;
        el.style.width = `${(span / 360) * 100}%`;
        el.hidden = full;
      }
      if (mode === 'start') el.setAttribute('aria-valuenow', String(Math.round(start)));
      else if (mode === 'end') el.setAttribute('aria-valuenow', String(Math.round(end)));
      else if (mode === 'fl') el.setAttribute('aria-valuenow', String(Math.round(fl)));
      else if (mode === 'fr') el.setAttribute('aria-valuenow', String(Math.round(fr)));
    });

    const readout = $('ft-hue-readout');
    if (readout) {
      readout.textContent = full
        ? `All hues \u00b7 Feather ${Math.round(fl)}\u00b0 / ${Math.round(fr)}\u00b0`
        : `Range ${Math.round(start)}\u00b0 \u2192 ${Math.round(end)}\u00b0 (${Math.round(
            span,
          )}\u00b0 span) \u00b7 Feather ${Math.round(fl)}\u00b0 / ${Math.round(fr)}\u00b0`;
    }

    // The output spectrum: the same wheel AFTER this layer's offsets, so
    // "Reds -> Teals" is visible before the page repaints.
    const out = $('ft-spectrum-out');
    if (out) out.style.background = previewHueBandCss(layer || {}, { steps: 40 });

    // ---- neutral ramp ----
    const lo = Math.min(Number(mask.lMin) || 0, Number(mask.lMax) || 0);
    const hi = Math.max(Number(mask.lMin) || 0, Number(mask.lMax) || 0);
    const lf = clamp(Number(mask.lFeather) || 0, 0, 0.3);
    const nWin = $('ft-neutral-window');
    if (nWin) {
      nWin.style.left = `${lo * 100}%`;
      nWin.style.width = `${(hi - lo) * 100}%`;
    }
    FT_NHANDLES().forEach((el) => {
      const mode = el.dataset.ftNhandle;
      if (mode === 'min') placeAt(el, lo);
      else if (mode === 'max') placeAt(el, hi);
      else if (mode === 'feather') placeAt(el, Math.min(1, hi + Math.max(lf, 0.03)));
      else if (mode === 'move') {
        el.style.left = `${lo * 100}%`;
        el.style.width = `${(hi - lo) * 100}%`;
      }
    });
    const nReadout = $('ft-neutral-readout');
    if (nReadout) {
      nReadout.textContent = `L ${lo.toFixed(2)} \u2192 ${hi.toFixed(2)} \u00b7 Feather ${lf.toFixed(2)}`;
    }
    const nOut = $('ft-neutral-out');
    if (nOut) nOut.style.background = previewNeutralBandCss(layer || {});
  }

  function syncFineTuneModeUI(kind) {
    document.querySelectorAll('#ft-kind [data-ft-kind]').forEach((btn) => {
      const on = btn.dataset.ftKind === kind;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    const blocks = { hue: $('ft-mask-hue'), neutral: $('ft-mask-neutral'), color: $('ft-mask-color') };
    Object.entries(blocks).forEach(([name, el]) => {
      if (el) el.hidden = name !== kind;
    });
    const scopes = $('ft-all-scopes');
    if (scopes) scopes.hidden = kind !== 'all';
    syncTintPromotion(kind);
  }

  function renderFineTuneMatch() {
    const host = $('ft-match-preview');
    if (!host) return;
    const layer = activeFineTuneLayer();
    const stats = isAllColorsTarget() || !layer ? null : state.fineTuneStatsByLayer[layer.id];
    // Nothing matched means nothing on screen: the old placeholder strip was
    // permanent furniture sitting between the sliders and the polish drawer.
    if (!stats) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    host.hidden = false;
    const swatches = stats.samples
      .slice(0, 8)
      .map(
        (s) =>
          `<span class="cs-ft-pair" title="${esc(s.key)}"><i style="background:${esc(
            s.beforeCss,
          )}"></i><i style="background:${esc(s.afterCss)}"></i></span>`,
      )
      .join('');
    host.innerHTML = `<strong>Matched ${stats.count} token${stats.count === 1 ? '' : 's'}</strong><span class="cs-ft-pairs">${swatches}</span>`;
  }

  function renderFineTuneClusters() {
    const host = $('ft-clusters');
    if (!host) return;
    host.innerHTML = renderFineTuneClustersMarkup(fineTuneClusters());
  }

  function renderFineTuneLayerList() {
    const host = $('ft-layers-list');
    if (!host) return;
    const count = state.fineTuneLayers.length;
    const badge = $('ft-layers-count');
    if (badge) badge.textContent = String(count);
    // No layers, no section: the list only earns its space once there is one.
    const wrap = $('ft-layers');
    if (wrap) wrap.hidden = count === 0;
    host.innerHTML = renderFineTuneLayersMarkup(
      state.fineTuneLayers,
      state.activeFineTuneId,
      state.fineTuneStatsByLayer,
    );
  }

  function renderFineTune() {
    if (!$('ft-kind')) return;
    const layer = activeFineTuneLayer();
    const model = layer || {
      kind: state.ftKindDraft,
      mask: { ...FT_MASK_DEFAULTS },
      offsets: { ...FT_OFFSET_DEFAULTS },
    };
    const all = isAllColorsTarget();
    syncFineTuneModeUI(all ? 'all' : model.kind);
    if (all) paintAdjustControls();
    else writeFineTuneControls(model);
    paintFineTuneWindows();
    renderFineTuneClusters();
    renderFineTuneMatch();
    renderFineTuneLayerList();
    const swatch = $('ft-picked-swatch');
    if (swatch) {
      swatch.style.background =
        model.kind === 'color'
          ? oklchToCss(model.mask.targetL, model.mask.targetC, model.mask.targetH)
          : model.kind === 'neutral'
            ? oklchToCss((model.mask.lMin + model.mask.lMax) / 2, 0, 0)
            : oklchToCss(
                0.62,
                0.16,
                normaliseHue(model.mask.hueStart + effectiveHueSpan(model.mask) / 2),
              );
    }
    const pickedLabel = $('ft-picked-label');
    if (pickedLabel) pickedLabel.textContent = describeFineTuneLayer(model);
  }

  /**
   * Grow a new layer from a picked colour (eyedropper, element swatch, cluster).
   * The new layer adds no offsets yet, so nothing repaints: it only selects the
   * family and shows how many tokens live in it.
   */
  function addFineTuneFromPicked(ok, hex, role) {
    if (!ok) return;
    const layer = createLayerFromPickedOklch(ok);
    state.fineTuneLayers.push(layer);
    state.activeFineTuneId = layer.id;
    state.ftKindDraft = layer.kind;
    // Picking a colour is a selective edit: the sliders must now drive this
    // layer, not the whole theme.
    state.ftTarget = layer.kind;
    writeAdjustControls({ ...ADJUST_DEFAULTS, ...layer.offsets });
    activateToolTab('finetune');
    state.siteTokens = computeFineTunedColors();
    renderFineTune();
    if (!isIdentityLayer(layer)) sendFineTuneFrame();
    pushHistory(`Fine-Tune: ${layer.label}`);
    schedulePersistPrefs();
    showNotice(`Fine-Tune targeting ${layer.label}${role ? ` (${role})` : ''}${hex ? ` \u00b7 ${hex}` : ''}.`);
  }

  /**
   * Start the PIXEL eyedropper.
   *
   * The viewport image has to be captured in the background (a content script
   * cannot call `captureVisibleTab`), then mounted in the page as a magnified
   * loupe. This path never enables the Element Inspector: pixel sampling and DOM
   * inspection are two different tools, and conflating them is what made the old
   * button fall back to "Inspecting (Esc)".
   */
  async function startPixelEyedropper() {
    if (state.targetTabId == null) {
      showNotice('Open a webpage in this tab first, then sample a pixel.', 'warn');
      return;
    }
    const captured = await chrome.runtime
      .sendMessage({ type: MSG.CAPTURE_VIEWPORT_PIXEL_SOURCE, tabId: state.targetTabId })
      .catch(() => null);
    if (!captured || !captured.ok || !captured.dataUrl) {
      showNotice(
        'Chrome will not let an extension capture this page. Try a normal http(s) page.',
        'warn',
      );
      return;
    }
    // A page that was already open before this version has no eyedropper script.
    const payload = { type: MSG.START_EYEDROPPER, dataUrl: captured.dataUrl };
    let resp = await chrome.tabs.sendMessage(state.targetTabId, payload).catch(() => null);
    if (!resp || !resp.ok) {
      const injected = await chrome.scripting
        .executeScript({ target: { tabId: state.targetTabId }, files: ['src/content/eyedropper.js'] })
        .catch(() => null);
      if (!injected) {
        showNotice('Reload this page once so the pixel sampler can attach.', 'warn');
        return;
      }
      resp = await chrome.tabs.sendMessage(state.targetTabId, payload).catch(() => null);
    }
    if (resp && resp.ok) {
      // Keep the two tools exclusive: the inspector would swallow every click.
      if (state.inspectorOn) {
        await chrome.tabs
          .sendMessage(state.targetTabId, { type: MSG.TOGGLE_INSPECTOR, enabled: false })
          .catch(() => {});
        state.inspectorOn = false;
        renderHeaderStatus();
      }
      showNotice('Click any pixel to sample it \u00b7 Esc cancels.');
    } else {
      showNotice('The pixel sampler could not start on this page.', 'warn');
    }
  }

  function wireFineTune() {
    document.querySelectorAll('#ft-kind [data-ft-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.ftKind;
        if (kind === 'all') {
          if (!isAllColorsTarget()) enterAllColorsTarget();
          return;
        }
        if (kind !== 'hue' && kind !== 'neutral' && kind !== 'color') return;
        state.ftKindDraft = kind;
        state.ftTarget = kind;
        const layer = activeFineTuneLayer();
        if (layer) layer.kind = kind;
        // Always hand the primaries back to THIS target: an existing layer shows
        // its own offsets, and a fresh selection starts from neutral instead of
        // inheriting the whole-theme tune that happened to be on screen.
        writeAdjustControls({ ...ADJUST_DEFAULTS, ...(layer ? layer.offsets : {}) });
        if (layer) syncFineTuneLayerFromControls();
        writeFineTuneControls(readFineTuneControls());
        renderFineTune();
        if (layer) {
          streamFineTuneFrame();
          commitFineTuneEdit();
        }
      });
    });

    // One handler set for both targets: the shared adj-* sliders tune the whole
    // theme while `All Colors` is active, and the active layer's offsets otherwise.
    Object.keys(FT_SLIDER_SPEC).forEach((id) => {
      const el = $(id);
      if (!el) return;
      const shared = !!ADJUST_SLIDER_SPEC[id];
      // Restoring a snapshot writes slider values too; the guard keeps that UI
      // sync from being mistaken for a user gesture and truncating the Redo
      // branch.
      el.addEventListener('input', () => {
        if (history.isRestoring()) return;
        if (shared && isAllColorsTarget()) applyAllColorsAdjust();
        else applyFineTuneControl(id);
      });
      el.addEventListener('change', () => {
        if (history.isRestoring()) return;
        if (shared && isAllColorsTarget()) commitAdjust(ADJUST_SLIDER_SPEC[id].key);
        else commitFineTuneEdit();
      });
    });

    document.querySelectorAll('#ft-all-scopes [data-adj-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const scope = btn.dataset.adjScope;
        if (!scope) return;
        if (state.adjustScopes.has(scope)) state.adjustScopes.delete(scope);
        else state.adjustScopes.add(scope);
        paintAdjustScopeChips();
        if (!isAllColorsTarget() || !state.adjustBase) return;
        applyAllColorsAdjust();
        commitAdjust('scopes');
      });
    });

    // Every Liquid Glass slider in the studio gets a modified dot and a
    // double-click reset, including the generator and editor surfaces.
    initSliderControls(document);

    // ---- Photoshop-style hue bar: four handles plus a draggable core band ----
    // Dragging only rewrites the arc, so a gesture still costs one values-only
    // frame: no re-projection, no list rebuild, no reclassification.
    const spectrum = $('ft-spectrum');
    if (spectrum) {
      const degAt = (clientX) => {
        const r = spectrum.getBoundingClientRect();
        if (!r.width) return 0;
        return ((((clientX - r.left) / r.width) * 360) % 360 + 360) % 360;
      };
      const readArc = () => {
        const layer = activeFineTuneLayer();
        const mask = { ...FT_MASK_DEFAULTS, ...((layer && layer.mask) || {}) };
        const start = normaliseHue(mask.hueStart);
        const span = effectiveHueSpan(mask);
        return {
          start,
          span,
          end: normaliseHue(start + span),
          fl: clamp(Number(mask.featherLeft) || 0, 0, 60),
          fr: clamp(Number(mask.featherRight) || 0, 0, 60),
        };
      };
      let drag = null;
      const applyDrag = (deg) => {
        if (!drag) return;
        if (drag.mode === 'move') {
          // Signed shortest delta, so sliding past 360deg keeps going instead of
          // snapping back to the left edge.
          const delta = ((deg - drag.lastDeg + 540) % 360) - 180;
          drag.start = normaliseHue(drag.start + delta);
          drag.lastDeg = deg;
          applyFineTuneHueArc({
            hueStart: drag.start,
            hueEnd: normaliseHue(drag.start + drag.span),
            allHues: false,
          });
          return;
        }
        if (drag.mode === 'start') {
          drag.start = Math.round(deg) % 360;
          applyFineTuneHueArc({ hueStart: drag.start, hueEnd: drag.end, allHues: false });
        } else if (drag.mode === 'end') {
          drag.end = Math.round(deg) % 360;
          applyFineTuneHueArc({ hueStart: drag.start, hueEnd: drag.end, allHues: false });
        } else if (drag.mode === 'fl') {
          // The left wing reaches counter-clockwise from `start`.
          drag.fl = clamp(Math.round(hueArcSpan(deg, drag.start)), 0, 60);
          applyFineTuneHueArc({ featherLeft: drag.fl });
        } else if (drag.mode === 'fr') {
          drag.fr = clamp(Math.round(hueArcSpan(drag.end, deg)), 0, 60);
          applyFineTuneHueArc({ featherRight: drag.fr });
        }
      };
      spectrum.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const hit = e.target.closest?.('[data-ft-handle]');
        const arc = readArc();
        const deg = degAt(e.clientX);
        let mode = hit ? hit.dataset.ftHandle : '';
        if (!mode) mode = hueArcSpan(arc.start, deg) <= arc.span ? 'move' : 'jump';
        drag = { mode, start: arc.start, end: arc.end, span: arc.span, fl: arc.fl, fr: arc.fr, lastDeg: deg };
        try {
          spectrum.setPointerCapture(e.pointerId);
        } catch (_) {}
        if (mode === 'jump') {
          // Clicking empty spectrum recentres the window on that hue, keeping
          // the span the user already dialled in.
          drag.start = normaliseHue(deg - arc.span / 2);
          drag.end = normaliseHue(drag.start + arc.span);
          drag.mode = 'move';
          applyFineTuneHueArc({ hueStart: drag.start, hueEnd: drag.end, allHues: false });
        }
        e.preventDefault();
      });
      spectrum.addEventListener('pointermove', (e) => {
        if (drag) applyDrag(degAt(e.clientX));
      });
      const stopDrag = () => {
        if (!drag) return;
        drag = null;
        commitFineTuneEdit();
      };
      spectrum.addEventListener('pointerup', stopDrag);
      spectrum.addEventListener('pointercancel', stopDrag);
      spectrum.addEventListener('lostpointercapture', stopDrag);

      const nudge = (mode, dir) => {
        const arc = readArc();
        if (mode === 'start') {
          applyFineTuneHueArc({ hueStart: normaliseHue(arc.start + dir), hueEnd: arc.end, allHues: false });
        } else if (mode === 'end') {
          applyFineTuneHueArc({ hueStart: arc.start, hueEnd: normaliseHue(arc.end + dir), allHues: false });
        } else if (mode === 'fl') {
          applyFineTuneHueArc({ featherLeft: clamp(arc.fl + dir, 0, 60) });
        } else if (mode === 'fr') {
          applyFineTuneHueArc({ featherRight: clamp(arc.fr + dir, 0, 60) });
        } else {
          applyFineTuneHueArc({
            hueStart: normaliseHue(arc.start + dir),
            hueEnd: normaliseHue(arc.end + dir),
            allHues: false,
          });
        }
        commitFineTuneEdit();
      };
      FT_HANDLES().forEach((handleEl) => {
        handleEl.addEventListener('keydown', (e) => {
          const step = e.shiftKey ? 10 : 1;
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nudge(handleEl.dataset.ftHandle, step);
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nudge(handleEl.dataset.ftHandle, -step);
          else return;
          e.preventDefault();
        });
      });
      spectrum.addEventListener('keydown', (e) => {
        // The bar itself keeps keyboard support for moving the whole window.
        if (e.target !== spectrum) return;
        const step = e.shiftKey ? 10 : 1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nudge('move', step);
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nudge('move', -step);
        else return;
        e.preventDefault();
      });
    }

    // ---- neutral ramp: min / max / move / feather handles ----
    const neutralBar = $('ft-neutral-bar');
    if (neutralBar) {
      const tAt = (clientX) => {
        const r = neutralBar.getBoundingClientRect();
        return r.width ? clamp((clientX - r.left) / r.width, 0, 1) : 0;
      };
      const readBand = () => {
        const layer = activeFineTuneLayer();
        const mask = { ...FT_MASK_DEFAULTS, ...((layer && layer.mask) || {}) };
        const lo = Math.min(Number(mask.lMin) || 0, Number(mask.lMax) || 0);
        const hi = Math.max(Number(mask.lMin) || 0, Number(mask.lMax) || 0);
        return { lo, hi, feather: clamp(Number(mask.lFeather) || 0, 0, 0.3) };
      };
      let band = null;
      const applyBand = (t) => {
        if (!band) return;
        if (band.mode === 'move') {
          const d = t - band.lastT;
          band.lo = clamp(band.lo + d, 0, 1 - band.span);
          band.hi = band.lo + band.span;
          band.lastT = t;
        } else if (band.mode === 'min') {
          band.lo = clamp(t, 0, band.hi - 0.01);
        } else if (band.mode === 'max') {
          band.hi = clamp(t, band.lo + 0.01, 1);
        } else if (band.mode === 'feather') {
          band.feather = clamp(t - band.hi, 0, 0.3);
        }
        applyFineTuneNeutral({ lMin: band.lo, lMax: band.hi, lFeather: band.feather });
      };
      neutralBar.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const hit = e.target.closest?.('[data-ft-nhandle]');
        const r = readBand();
        const t = tAt(e.clientX);
        const mode = hit
          ? hit.dataset.ftNhandle
          : t >= r.lo && t <= r.hi
            ? 'move'
            : t < r.lo
              ? 'min'
              : 'max';
        band = { mode, lo: r.lo, hi: r.hi, span: Math.max(0.01, r.hi - r.lo), feather: r.feather, lastT: t };
        try {
          neutralBar.setPointerCapture(e.pointerId);
        } catch (_) {}
        applyBand(t);
        e.preventDefault();
      });
      neutralBar.addEventListener('pointermove', (e) => {
        if (band) applyBand(tAt(e.clientX));
      });
      const stopBand = () => {
        if (!band) return;
        band = null;
        commitFineTuneEdit();
      };
      neutralBar.addEventListener('pointerup', stopBand);
      neutralBar.addEventListener('pointercancel', stopBand);
      neutralBar.addEventListener('lostpointercapture', stopBand);
      FT_NHANDLES().forEach((handleEl) => {
        handleEl.addEventListener('keydown', (e) => {
          const step = (e.shiftKey ? 10 : 1) / 100;
          const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? step : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -step : 0;
          if (!dir) return;
          e.preventDefault();
          const r = readBand();
          const mode = handleEl.dataset.ftNhandle;
          if (mode === 'min') applyFineTuneNeutral({ lMin: clamp(r.lo + dir, 0, r.hi - 0.01), lMax: r.hi });
          else if (mode === 'max') applyFineTuneNeutral({ lMin: r.lo, lMax: clamp(r.hi + dir, r.lo + 0.01, 1) });
          else if (mode === 'feather') applyFineTuneNeutral({ lFeather: clamp(r.feather + dir, 0.01, 0.3) });
          else applyFineTuneNeutral({ lMin: clamp(r.lo + dir, 0, 1 - (r.hi - r.lo)), lMax: clamp(r.hi + dir, r.hi - r.lo, 1) });
          commitFineTuneEdit();
        });
      });
    }

    document.querySelectorAll('#ft-hue-presets [data-ft-hue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset =
          FT_HUE_PRESETS.find((p) => p.id === btn.dataset.ftHue) ||
          FT_HUE_PRESETS.find((p) => p.hue != null && Math.abs(p.hue - Number(btn.dataset.ftHue)) < 0.5);
        if (!preset) return;
        applyFineTuneHueArc({
          hueStart: preset.start,
          hueEnd: preset.end,
          allHues: Boolean(preset.allHues),
        });
        commitFineTuneEdit();
      });
    });

    document.querySelectorAll('#ft-neutral-presets [data-ft-neutral]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = FT_NEUTRAL_PRESETS.find((p) => p.id === btn.dataset.ftNeutral);
        if (!preset) return;
        applyFineTuneNeutral({ lMin: preset.lMin, lMax: preset.lMax });
        commitFineTuneEdit();
      });
    });

    $('ft-clusters')?.addEventListener('click', (e) => {
      const chip = e.target.closest?.('[data-ft-cluster]');
      if (!chip) return;
      const ok = { l: Number(chip.dataset.l), c: Number(chip.dataset.c), h: Number(chip.dataset.h) };
      if (!Number.isFinite(ok.l) || !Number.isFinite(ok.c) || !Number.isFinite(ok.h)) return;
      addFineTuneFromPicked(ok, chip.dataset.hex, 'cluster');
    });

    $('ft-layers-list')?.addEventListener('click', (e) => {
      const toggle = e.target.closest?.('[data-ft-toggle]');
      if (toggle) {
        const layer = state.fineTuneLayers.find((l) => l.id === toggle.dataset.ftToggle);
        if (!layer) return;
        layer.enabled = layer.enabled === false;
        streamFineTuneFrame();
        commitFineTuneEdit();
        return;
      }
      const del = e.target.closest?.('[data-ft-del]');
      if (del) {
        const id = del.dataset.ftDel;
        state.fineTuneLayers = state.fineTuneLayers.filter((l) => l.id !== id);
        if (state.activeFineTuneId === id) {
          state.activeFineTuneId = state.fineTuneLayers[0] ? state.fineTuneLayers[0].id : null;
        }
        streamFineTuneFrame();
        commitFineTuneEdit();
        renderFineTune();
        return;
      }
      const pick = e.target.closest?.('[data-ft-layer]');
      if (pick) {
        state.activeFineTuneId = pick.dataset.ftLayer;
        // Selecting a layer means editing THAT layer, so the shared sliders
        // leave whole-theme mode and show the layer's own offsets.
        const layer = activeFineTuneLayer();
        if (layer) {
          state.ftTarget = layer.kind;
          state.ftKindDraft = layer.kind;
          writeAdjustControls({ ...ADJUST_DEFAULTS, ...layer.offsets });
        }
        renderFineTune();
      }
    });

    $('ft-add')?.addEventListener('click', () => {
      // Commit what is on screen, then start a clean layer so a second fix
      // ("darken the light grays") gets its own row instead of overwriting the
      // first one ("make the links teal").
      state.activeFineTuneId = null;
      state.ftKindDraft = 'hue';
      state.ftTarget = 'hue';
      writeAdjustControls(ADJUST_DEFAULTS);
      renderFineTune();
      const layersWrap = $('ft-layers');
      if (layersWrap) layersWrap.open = true;
      showNotice('New adjustment layer ready \u2014 pick a range or eyedrop a colour.');
    });

    $('ft-reset-layer')?.addEventListener('click', () => {
      const layer = activeFineTuneLayer();
      if (!layer) return;
      // Keeps the selection, drops every offset: the range stays highlighted so
      // the layer can be re-tuned without re-picking it.
      layer.offsets = { ...FT_OFFSET_DEFAULTS };
      layer.label = describeFineTuneLayer(layer);
      writeAdjustControls(ADJUST_DEFAULTS);
      streamFineTuneFrame();
      commitFineTuneEdit();
      renderFineTune();
    });

    $('ft-eyedropper')?.addEventListener('click', () => startPixelEyedropper());

    $('ft-pick-el')?.addEventListener('click', async () => {
      if (state.targetTabId == null) return;
      const resp = await chrome.tabs
        .sendMessage(state.targetTabId, { type: MSG.TOGGLE_INSPECTOR, enabled: true, siteMeta: state.siteMeta })
        .catch(() => null);
      if (resp && resp.ok) {
        state.inspectorOn = true;
        renderHeaderStatus();
        showNotice('Hover an element, then click its Background / Text / Border swatch.');
      } else {
        showNotice('Cannot reach this tab. Reload the page and try again.', 'warn');
      }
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
      // "Inspecting (Esc)" overflowed its pill at 320px; the tooltip carries the
      // hint and the active dot carries the state.
      inspBtn.textContent = state.inspectorOn ? 'Stop' : 'Inspect';
      inspBtn.title = state.inspectorOn ? 'Stop inspecting \u00b7 Esc' : 'Inspect an element';
      inspBtn.classList.toggle('is-live', state.inspectorOn);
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
    finetune: () => {
      renderFineTune();
      renderElements();
    },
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
    } catch (err) {
      showNotice(
        isDeadContext(err)
          ? 'Chroma Studio was reloaded. Close and reopen this panel to reconnect.'
          : 'Cannot access this tab (reload the page or switch to an HTTP/HTTPS tab).',
        'warn',
      );
    }
  }

  async function hydrateFromTabState(tabState) {
    state.hydrating = true;
    state.store = await loadStore();
    state.tabUrl = tabState.url || '';
    state.hostname = tabState.hostname || '';
    state.siteKey = siteMetaKeyForUrl(state.tabUrl);
    state.siteMode = tabState.siteMode === 'light' ? 'light' : 'dark';
    state.paused = Boolean(tabState.paused);
    state.scannedTokens = Array.isArray(tabState.tokens) ? tabState.tokens : [];
    state.paintedPairs = Array.isArray(tabState.paintedPairs) ? tabState.paintedPairs : [];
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

    // Restore the saved theme's Fine-Tune stack. Reconnecting to a tab that is
    // already painted would otherwise re-project with an empty stack and
    // silently drop the user's selective fixes.
    const savedForFineTune = resolveThemeForUrl(state.store, state.tabUrl, state.siteMode);
    state.fineTuneLayers =
      savedForFineTune && savedForFineTune.theme && Array.isArray(savedForFineTune.theme.fineTuneLayers)
        ? cloneFineTuneLayers(savedForFineTune.theme.fineTuneLayers)
        : [];
    // The studio now knows which saved theme it is editing, so Save can offer an
    // explicit `Update "<Name>"` next to `Save as New Theme`.
    state.editingThemeId = savedForFineTune && savedForFineTune.theme ? savedForFineTune.theme.id : null;
    state.editingThemeName = savedForFineTune && savedForFineTune.theme ? savedForFineTune.theme.name : null;
    state.isDirty = false;
    state.activeFineTuneId = state.fineTuneLayers[0] ? state.fineTuneLayers[0].id : null;

    // Colour picks travel with the theme. Picks an older build stored on the
    // site itself are adopted once into this session and then cleared, so they
    // can no longer override every future theme on this site.
    const legacyPicks = { ...(state.siteMeta.manualOverrides || {}) };
    // A page that is already painted carries the live session's picks; a fresh
    // page carries the saved theme's. Either way the picks are session/theme
    // data, so a panel reconnect neither loses them nor lets them outlive a
    // Shuffle (which sends an explicitly empty map on its commit frame).
    const livePicks =
      (tabState.liveDraft && tabState.liveDraft.siteMeta && tabState.liveDraft.siteMeta.manualOverrides) || {};
    state.manualEdits = {
      ...legacyPicks,
      ...((savedForFineTune && savedForFineTune.theme && savedForFineTune.theme.manualOverrides) || {}),
      ...livePicks,
    };
    if (Object.keys(legacyPicks).length) {
      state.siteMeta = { ...state.siteMeta, manualOverrides: {} };
      updateSiteMeta(state.siteKey, { manualOverrides: {} }).catch(() => {});
    }

    // The painted page carries the live session's element layer; a fresh page
    // carries the saved theme's. Either way it belongs to the theme, not the site.
    state.elementRules = cloneElementRules(
      (tabState.liveDraft && tabState.liveDraft.elementRules) ||
        (savedForFineTune && savedForFineTune.theme && savedForFineTune.theme.elementRules) ||
        {},
    );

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
      projectThemeToSite(themeObject(), state.scannedTokens, state.siteMode, projectionMeta(), {
        existingSiteTokens: (draft && draft.siteTokens) || {},
        fineTuneLayers: state.fineTuneLayers,
        contrastFloor: activeContrastFloor(),
        paintedPairs: state.paintedPairs,
        shuffleMode: state.shuffleMode || 'full',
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

    // A timeline belongs to one document. Reconnecting to the SAME page (mode
    // ping, inspector pick, panel refocus) keeps the user's history; a new tab
    // or URL starts a fresh one with the painted page as Snapshot #0.
    const historyIdentity = `${state.tabUrl}::${state.siteKey}`;
    if (state.historyIdentity !== historyIdentity) {
      state.historyIdentity = historyIdentity;
      history.reset(captureFullSnapshot(), 'Initial page state');
    } else {
      // Same document: record the re-synced state only if it actually differs.
      history.commit(captureFullSnapshot(), 'Page re-synced');
    }

    syncControlsFromState();
    renderAll();
    refreshElementCounts();
    state.hydrating = false;
    await checkForDraft();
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

  // ---- Schema v2: editing context, drafts, saved-theme application ----
  let draftTimer = 0;

  /**
   * Auto-save in-progress work per (hostname, mode) ~1s after the last committed
   * edit, so closing the panel, refreshing or restarting Chrome never loses it.
   */
  function scheduleDraftSave() {
    if (state.hydrating || !state.hostname || state.targetTabId == null) return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(async () => {
      draftTimer = 0;
      if (state.hydrating || !state.hostname) return;
      try {
        await saveDraft(state.hostname, state.siteMode, {
          url: state.tabUrl,
          baseThemeId: state.editingThemeId,
          name: state.editingThemeName || '',
          engineTokens: themeObject(),
          manualOverrides: { ...state.manualEdits },
          fineTuneLayers: cloneFineTuneLayers(),
          links: cloneLinks(),
          locked: [...state.lockedTokens],
          elementRules: cloneElementRules(state.elementRules),
          elementCss: elementCssText(),
        });
      } catch (_) {}
    }, 1000);
  }

  /** Offer recovery when a draft is newer than the theme saved for this scope. */
  async function checkForDraft() {
    const banner = $('draft-banner');
    if (!banner) return;
    if (!state.hostname) {
      banner.hidden = true;
      return;
    }
    let draft = null;
    try {
      draft = await getDraft(state.hostname, state.siteMode);
    } catch (_) {
      draft = null;
    }
    const saved = resolveThemeForUrl(state.store, state.tabUrl, state.siteMode);
    const savedUpdated = (saved && saved.theme && Number(saved.theme.updatedAt)) || 0;
    const hasTokens = draft && draft.engineTokens && Object.keys(draft.engineTokens).length > 0;
    if (!hasTokens || Number(draft.updatedAt) <= savedUpdated) {
      state.draftCandidate = null;
      banner.hidden = true;
      return;
    }
    state.draftCandidate = draft;
    const text = $('draft-banner-text');
    if (text) {
      const mins = Math.max(1, Math.round((Date.now() - Number(draft.updatedAt)) / 60000));
      text.textContent = `Unsaved draft found (saved ${mins}m ago)`;
    }
    banner.hidden = false;
  }

  /** Everything a ThemeRecord needs from the live studio, deep-cloned. */
  function collectThemePayload() {
    return {
      engineTokens: themeObject(),
      siteTokens: { ...state.siteTokens },
      manualOverrides: { ...state.manualEdits },
      selectors: { ...state.selectors },
      bindings: state.bindings,
      links: cloneLinks(),
      locked: [...state.lockedTokens],
      fineTuneLayers: cloneFineTuneLayers(),
      elementRules: cloneElementRules(state.elementRules),
      // Cached render of the element layer so document_start can paint it with
      // the rest of the theme (zero-FOUC reload).
      elementCss: elementCssText(),
      targetSiteMode: state.siteMode,
    };
  }

  /**
   * `collectThemePayload()` narrowed to what a scope can own. A Global theme is
   * projected from the 17 canonical roles onto whatever site it lands on, so the
   * page's concrete variables and hand-picked tokens must never travel with it.
   */
  function themePayloadForScope(scopeType) {
    const payload = collectThemePayload();
    if (scopeType !== 'global') return payload;
    // Built-in element groups (p, h1–h6, a…) are page-agnostic; a user's custom
    // selectors are written against THIS site's DOM, so they stay behind.
    const builtinOnly = {};
    Object.entries(payload.elementRules || {}).forEach(([id, rule]) => {
      if (ELEMENT_GROUP_MAP[id]) builtinOnly[id] = rule;
    });
    return {
      ...payload,
      siteTokens: {},
      selectors: {},
      bindings: [],
      manualOverrides: {},
      elementRules: builtinOnly,
      // Re-render the cached sheet from the stripped rules, or the theme would
      // carry a stylesheet still containing this site's custom selectors.
      elementCss: buildElementRulesCss(builtinOnly),
    };
  }

  /** Load a saved theme into the studio and paint it live. */
  async function applySavedTheme(theme, opts = {}) {
    if (!theme) return;
    state.editingThemeId = theme.id;
    state.editingThemeName = theme.name;
    state.isDirty = false;
    // A saved theme is a new starting point: the old base must never be reused.
    resetAdjustBase();
    writeAdjustControls(ADJUST_DEFAULTS);
    state.themeState = { ...(theme.engineTokens || theme.tokens || state.themeState) };
    state.tokenLinks = cloneLinks(theme.links || {});
    setLockedFrom(theme.locked || []);
    state.fineTuneLayers = cloneFineTuneLayers(theme.fineTuneLayers || []);
    // The theme's own picks replace the previous session's, so loading theme B
    // can never keep a colour hand-picked while theme A was open.
    state.manualEdits = { ...(theme.manualOverrides || {}) };
    // Locked Links / custom Headings are part of the theme, not of the site.
    state.elementRules = cloneElementRules(theme.elementRules || {});
    state.activeFineTuneId = state.fineTuneLayers[0] ? state.fineTuneLayers[0].id : null;
    state.coverage = evaluateThemeCoverage(theme, state.classifiedTokens);
    markStructureDirty();
    adoptProjection(
      projectThemeToSite(themeObject(), state.scannedTokens, state.siteMode, projectionMeta(), {
        existingSiteTokens: {},
        fineTuneLayers: state.fineTuneLayers,
        contrastFloor: activeContrastFloor(),
        paintedPairs: state.paintedPairs,
        shuffleMode: state.shuffleMode || 'full',
      }),
    );
    if (state.targetTabId != null) {
      chrome.tabs
        .sendMessage(state.targetTabId, {
          type: MSG.APPLY_LIVE_THEME,
          engineTokens: themeObject(),
          siteTokens: state.siteTokens,
          selectors: state.selectors,
          bindings: state.bindings,
          links: state.tokenLinks,
          locked: [...state.lockedTokens],
          mode: theme.mode || state.siteMode,
          appliedThemeId: theme.id,
          appliedThemeName: theme.name,
          scopeType: theme.scopeType,
          scopeKey: theme.scopeKey,
          isLiveDraft: false,
          siteMeta: projectionMeta(),
          elementRules: cloneElementRules(state.elementRules),
          elementCss: elementCssText(),
        })
        .catch(() => {});
    }
    if (opts.pushUndo) pushHistory(`Loaded theme: ${theme.name}`);
    renderAll();
  }

  /** Point the active pointer at a saved theme (never touching other themes). */
  async function useSavedTheme(themeId) {
    const theme = state.store && state.store.themesById ? state.store.themesById[themeId] : null;
    if (!theme) return;
    state.store = await setActiveThemeForScope(theme.scopeType, theme.scopeKey, theme.mode, themeId);
    if (theme.mode === state.siteMode) {
      await applySavedTheme(theme);
      showNotice(`"${theme.name}" is now active. Your other themes are untouched.`);
    } else {
      if (state.targetTabId != null) {
        chrome.tabs.sendMessage(state.targetTabId, { type: MSG.RELOAD_SAVED_THEME }).catch(() => {});
      }
      showNotice(`"${theme.name}" is now active for ${theme.mode} mode on ${describeScope(theme.scopeType, theme.scopeKey)}.`);
    }
    renderLibrary();
  }

  async function editSavedTheme(themeId) {
    const theme = state.store && state.store.themesById ? state.store.themesById[themeId] : null;
    if (!theme) return;
    if (theme.mode !== state.siteMode) {
      showNotice(
        `"${theme.name}" is a ${theme.mode} theme. Switch the site to ${theme.mode} mode to edit it live.`,
        'warn',
      );
      return;
    }
    await applySavedTheme(theme, { pushUndo: true });
    showNotice(`Editing "${theme.name}". Save as new, or update this theme.`);
    activateToolTab('tokens');
  }

  function loadPresetIntoStudio(presetId) {
    const preset = [...PRESETS, ...((state.store && state.store.vault) || [])].find((p) => p.id === presetId);
    if (!preset) return;
    if (preset.mode && preset.mode !== state.siteMode) {
      showNotice(`That preset is built for ${preset.mode} mode; the site is in ${state.siteMode}.`, 'warn');
      return;
    }
    state.editingThemeId = null;
    state.editingThemeName = null;
    resetAdjustBase();
    writeAdjustControls(ADJUST_DEFAULTS);
    state.tokenLinks = cloneLinks(preset.links || {});
    setLockedFrom(preset.locked || []);
    state.fineTuneLayers = cloneFineTuneLayers(preset.fineTuneLayers || []);
    // A preset ships its own selective fixes; the previous session's picks must
    // not follow them onto the fresh palette. Presets carry no element layer, so
    // stale element overrides are dropped with it.
    state.manualEdits = {};
    state.elementRules = {};
    state.activeFineTuneId = state.fineTuneLayers[0] ? state.fineTuneLayers[0].id : null;
    applyMany({ ...themeObject(), ...(preset.engineTokens || preset.tokens || {}) }, true, {
      protectLocked: true,
      historyLabel: `Loaded preset: ${preset.name}`,
    });
    showNotice(`Loaded preset "${preset.name}".`);
  }

  /** Adapt modal: copy a saved theme onto another scope without overwriting. */
  function openAdaptModal(theme) {
    if (!theme) return;
    state.extrapolateSourceTheme = theme;
    if ($('extrap-source')) {
      $('extrap-source').textContent = `Source: ${theme.name} · ${describeScope(theme.scopeType, theme.scopeKey)} · ${
        theme.mode === 'light' ? 'Light' : 'Dark'
      }`;
    }
    if ($('extrap-target')) $('extrap-target').value = '';
    if ($('extrap-scope')) $('extrap-scope').value = 'domain';
    if ($('extrap-path')) $('extrap-path').value = '/';
    if ($('extrap-mode')) $('extrap-mode').value = theme.mode || state.siteMode;
    if ($('extrap-name')) $('extrap-name').value = '';
    if ($('extrap-activate')) $('extrap-activate').checked = true;
    const dl = $('extrap-domains');
    if (dl) {
      const domains = new Set();
      if (state.hostname) domains.add(state.hostname);
      Object.values(state.store && state.store.themesById ? state.store.themesById : {}).forEach((t) => {
        const host = String(t.scopeKey || '').split('/')[0];
        if (host) domains.add(host);
      });
      dl.innerHTML = [...domains].map((d) => `<option value="${esc(d)}"></option>`).join('');
    }
    openModal('extrapolate');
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

    $('gen-generate')?.addEventListener('click', () => generateTheme());
    $('gen-random')?.addEventListener('click', () => randomizeAndApply());
    $('gen-apply')?.addEventListener('click', () =>
      applyMany(paletteToTheme(), true, {
        protectLocked: true,
        resetFineTune: true,
        historyLabel: 'Applied generator palette',
      }),
    );
    $('gen-live')?.addEventListener('click', () => {
      state.livePreview = !state.livePreview;
      const btn = $('gen-live');
      btn.setAttribute('aria-pressed', String(state.livePreview));
      btn.textContent = state.livePreview ? 'Live: on' : 'Live: off';
      if (state.livePreview) applyMany(paletteToTheme(), false, { writeStorage: false, protectLocked: true, render: 'fast' });
      else {
        projectAndStreamToTab(true, { final: true });
        pushHistory('Generator settings');
        schedulePersistPrefs();
      }
    });
    $('gen-export')?.addEventListener('click', () => {
      if ($('palette-output')) {
        $('palette-output').textContent = JSON.stringify(generateAdvancedPalette(state.paletteParams), null, 2);
      }
      openModal('palette');
    });

    // Shuffler & Creative
    // The restore itself writes "Restored: <label> (i/n)", so these handlers
    // only drive the timeline and never clobber that status.
    $('sh-undo')?.addEventListener('click', () => undoTheme());
    $('sh-redo')?.addEventListener('click', () => redoTheme());
    // Visual History: one click to spot (and jump back to) the theme you loved.
    $('sh-history')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleHistoryPopover();
    });
    $('sh-history-list')?.addEventListener('click', (e) => {
      const row = e.target.closest?.('[data-history-index]');
      if (!row) return;
      jumpHistory(Number(row.dataset.historyIndex));
      toggleHistoryPopover(false);
    });
    document.addEventListener('click', (e) => {
      const pop = $('sh-history-pop');
      if (!pop || pop.hidden) return;
      if (pop.contains(e.target) || (e.target.closest && e.target.closest('#sh-history'))) return;
      toggleHistoryPopover(false);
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
        renderGenerator();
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
      applyMany(res.next, true, {
        protectLocked: true,
        preserveBorders: true,
        historyLabel: 'Mutated colours',
      });
      shuffleStatus(`Mutated ${res.count} unlocked tokens.`);
    });
    $('sh-creative-anywhere')?.addEventListener('click', () => {
      const next = buildCreativeAnyColorAnywhere(themeObject(), state.lockedTokens, state.creativeRules);
      if (!next) {
        shuffleStatus('All tokens locked.');
        return;
      }
      applyMany(next, true, {
        protectLocked: true,
        preserveBorders: true,
        historyLabel: 'Any colour anywhere',
      });
      shuffleStatus('Any color anywhere applied.');
    });

    [
      ['minh', 'minHue'],
      ['maxh', 'maxHue'],
      ['minc', 'minChroma'],
      ['maxc', 'maxChroma'],
      ['minl', 'minLight'],
      ['maxl', 'maxLight'],
    ].forEach(([id, key]) => {
      const el = $('sh-' + id);
      if (!el) return;
      const update = (e) => {
        state.shuffleBounds = sanitizeShuffleBounds({ ...state.shuffleBounds, [key]: e.target.value });
        schedulePersistPrefs();
      };
      el.addEventListener('input', update);
      el.addEventListener('change', update);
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
        pushHistory('Toggled a palette lock');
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
        pushHistory('Toggled a palette group lock');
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
      pushHistory('Toggled a palette group lock');
      renderTokens();
      renderLinkEditor();
    });

    $('tk-lockall')?.addEventListener('click', () => {
      TOKENS.forEach((t) => state.lockedTokens.add(t.key));
      pushHistory('Locked all palette roles');
      renderTokens();
      renderLinkEditor();
    });
    $('tk-unlockall')?.addEventListener('click', () => {
      state.lockedTokens.clear();
      pushHistory('Unlocked all palette roles');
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
    $('cs-site-token-list')?.addEventListener('click', (e) => {
      const primacyBtn = e.target.closest?.('[data-site-show-all]');
      if (primacyBtn) {
        state.showAllSiteTokens = primacyBtn.dataset.siteShowAll === '1';
        renderSiteTokens();
        return;
      }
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
        delete state.manualEdits[key];
        if (state.siteMeta.manualOverrides) delete state.siteMeta.manualOverrides[key];
        projectAndStreamToTab(true, { final: true });
        pushHistory(`Reset ${key}`);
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

    // ---- Save Modal: zero-overwrite (Save as New) with explicit Update ----
    function currentSaveScope() {
      const scopeType = $('save-scope')?.value || 'domain';
      const customPath = $('save-path-input')?.value || '/';
      const scopeKey =
        scopeType === 'global' ? 'global' : buildScopeKey(scopeType, state.tabUrl || 'https://example.com', customPath);
      return { scopeType, customPath, scopeKey };
    }

    function updateSaveHint() {
      const { scopeType, scopeKey } = currentSaveScope();
      if ($('save-path-wrap')) $('save-path-wrap').hidden = scopeType !== 'path';
      const mode = $('save-mode-section')?.value === 'light' ? 'light' : 'dark';
      if ($('save-mode-badge')) $('save-mode-badge').textContent = mode.toUpperCase();
      const editing = state.editingThemeId ? state.store?.themesById?.[state.editingThemeId] : null;
      if ($('save-update')) {
        $('save-update').hidden = !editing;
        $('save-update').textContent = editing ? `Update "${editing.name}"` : 'Update theme';
        $('save-update').title = 'Saves over this theme and snapshots the previous version into Trash';
      }
      const hint = $('save-hint');
      if (hint) {
        hint.textContent = scopeKey
          ? `Files under ${describeScope(scopeType, scopeKey)} · ${mode} section. ${
              editing
                ? 'Save as New keeps it; Update replaces it and backs up the old version in Trash.'
                : 'Save creates a new theme — existing themes are never touched.'
            }`
          : 'Open an HTTP/HTTPS page (or choose Global) to save this theme.';
      }
    }

    const openSaveModal = () => {
      const parts = parseUrlParts(state.tabUrl);
      const editing = state.editingThemeId ? state.store?.themesById?.[state.editingThemeId] : null;
      if ($('save-name')) $('save-name').value = editing ? editing.name : `${state.hostname || 'Site'} ${state.siteMode}`;
      if ($('save-scope')) $('save-scope').value = editing ? editing.scopeType : parts.valid ? 'domain' : 'global';
      if ($('save-path-input')) {
        const savedPath =
          editing && editing.scopeType === 'path'
            ? editing.scopeKey.replace(/^[^/]+/, '') || '/'
            : parts.valid
              ? parts.pathname
              : '/';
        $('save-path-input').value = savedPath;
      }
      if ($('save-mode-section')) $('save-mode-section').value = editing ? editing.mode : state.siteMode;
      if ($('save-set-active')) $('save-set-active').checked = true;
      updateSaveHint();
      openModal('save');
    };
    $('tk-save')?.addEventListener('click', openSaveModal);
    $('tk-save-header')?.addEventListener('click', openSaveModal);
    $('save-scope')?.addEventListener('change', updateSaveHint);
    $('save-path-input')?.addEventListener('input', updateSaveHint);
    $('save-mode-section')?.addEventListener('change', updateSaveHint);

    async function finishThemeSave(entry, verb) {
      state.store = await loadStore();
      state.editingThemeId = entry.id;
      state.editingThemeName = entry.name;
      state.isDirty = false;
      await clearDraft(state.hostname, state.siteMode).catch(() => {});
      if ($('draft-banner')) $('draft-banner').hidden = true;
      state.draftCandidate = null;
      if (entry.mode === state.siteMode) {
        await applySavedTheme(entry);
      } else {
        renderLibrary();
      }
      closeModals();
      showNotice(
        `${verb} "${entry.name}" in ${describeScope(entry.scopeType, entry.scopeKey)} · ${entry.mode}. Your other themes are untouched.`,
      );
    }

    $('save-confirm')?.addEventListener('click', async () => {
      const { scopeType, scopeKey } = currentSaveScope();
      const mode = $('save-mode-section')?.value === 'light' ? 'light' : 'dark';
      const name = ($('save-name')?.value || '').trim() || `${state.hostname || 'Site'} ${mode}`;
      if (!scopeKey) {
        showNotice('Invalid scope for the current URL. Choose Global or open a webpage.', 'warn');
        return;
      }
      try {
        const { entry } = await saveNewTheme(
          scopeType,
          scopeKey,
          mode,
          { name, ...themePayloadForScope(scopeType) },
          { activate: $('save-set-active')?.checked !== false },
        );
        await finishThemeSave(entry, 'Saved new theme');
      } catch (err) {
        showNotice(err.message, 'warn');
      }
    });

    $('save-update')?.addEventListener('click', async () => {
      if (!state.editingThemeId) return;
      const { scopeType, scopeKey } = currentSaveScope();
      const mode = $('save-mode-section')?.value === 'light' ? 'light' : 'dark';
      const name = ($('save-name')?.value || '').trim() || state.editingThemeName || 'Custom theme';
      if (!scopeKey) {
        showNotice('Invalid scope for the current URL. Choose Global or open a webpage.', 'warn');
        return;
      }
      try {
        const { entry } = await updateExistingTheme(
          state.editingThemeId,
          { name, scopeType, scopeKey, mode, ...themePayloadForScope(scopeType) },
          { activate: $('save-set-active')?.checked !== false },
        );
        await finishThemeSave(entry, 'Updated');
      } catch (err) {
        showNotice(err.message, 'warn');
      }
    });

    // ---- Adapt modal: independent copy on another site, nothing overwritten ----
    $('extrap-confirm')?.addEventListener('click', async () => {
      const src = state.extrapolateSourceTheme;
      if (!src) {
        showNotice('Pick a saved theme to adapt first.', 'warn');
        closeModals();
        return;
      }
      const scopeType = $('extrap-scope')?.value || 'domain';
      const targetHost = ($('extrap-target')?.value || '').trim();
      const customPath = $('extrap-path')?.value || '/';
      const mode = $('extrap-mode')?.value === 'light' ? 'light' : 'dark';
      const customName = ($('extrap-name')?.value || '').trim() || null;
      try {
        const { entry } = await adaptThemeToScope(src, scopeType, targetHost, customPath, {
          activate: $('extrap-activate')?.checked !== false,
          customName,
          mode,
        });
        state.store = await loadStore();
        renderLibrary();
        closeModals();
        if (state.targetTabId != null) {
          chrome.tabs.sendMessage(state.targetTabId, { type: MSG.RELOAD_SAVED_THEME }).catch(() => {});
        }
        showNotice(`Adapted "${entry.name}" to ${describeScope(scopeType, entry.scopeKey)} · ${mode}. Existing themes there were kept.`);
      } catch (err) {
        showNotice(err.message, 'warn');
      }
    });

    // ---- Library: filter pills, domain cards, theme actions, trash ----
    $('tk-search')?.addEventListener('input', renderLibrary);
    $('lib-mode-pills')?.addEventListener('click', (e) => {
      const btn = e.target.closest?.('[data-lib-filter]');
      if (!btn) return;
      state.libraryFilter = btn.dataset.libFilter;
      document.querySelectorAll('#lib-mode-pills [data-lib-filter]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      renderLibrary();
    });

    $('ntb-library-list')?.addEventListener('click', async (e) => {
      // Per-row action drawer: toggled in place so the list never re-renders
      // (and never jumps) just to reveal three more buttons.
      const moreBtn = e.target.closest?.('[data-lib-more]');
      if (moreBtn) {
        const id = moreBtn.dataset.libMore;
        const open = moreBtn.getAttribute('aria-expanded') !== 'true';
        moreBtn.setAttribute('aria-expanded', String(open));
        const row = moreBtn.closest('.cs-lib-theme');
        if (row) {
          row.classList.toggle('is-tools-open', open);
          const tools = row.querySelector('.cs-lib-tools');
          if (tools) tools.hidden = !open;
        }
        if (open) state.expandedLibraryRows.add(id);
        else state.expandedLibraryRows.delete(id);
        return;
      }

      // Show all / Show less for a long Light or Dark section.
      const showMoreBtn = e.target.closest?.('[data-lib-show-more]');
      if (showMoreBtn) {
        const key = showMoreBtn.dataset.libShowMore;
        if (state.expandedLibrarySections.has(key)) state.expandedLibrarySections.delete(key);
        else state.expandedLibrarySections.add(key);
        renderLibrary();
        $('ntb-library-list')
          ?.querySelector(`[data-lib-show-more="${key}"]`)
          ?.scrollIntoView({ block: 'nearest' });
        return;
      }

      const toggle = e.target.closest?.('[data-lib-toggle-domain]');
      if (toggle) {
        const key = toggle.dataset.libToggleDomain;
        if (state.collapsedLibraryDomains.has(key)) state.collapsedLibraryDomains.delete(key);
        else state.collapsedLibraryDomains.add(key);
        renderLibrary();
        return;
      }

      if (e.target.closest?.('[data-lib-empty-trash]')) {
        state.store = await emptyTrash();
        renderLibrary();
        showNotice('Trash emptied.');
        return;
      }

      const restoreBtn = e.target.closest?.('[data-lib-restore]');
      if (restoreBtn) {
        try {
          const { store, entry } = await restoreFromTrash(restoreBtn.dataset.libRestore);
          state.store = store;
          renderLibrary();
          showNotice(`Restored "${entry.name}" to ${describeScope(entry.scopeType, entry.scopeKey)}.`);
        } catch (err) {
          showNotice(err.message, 'warn');
        }
        return;
      }

      const presetBtn = e.target.closest?.('[data-lib-load-preset]');
      if (presetBtn) {
        loadPresetIntoStudio(presetBtn.dataset.libLoadPreset);
        return;
      }

      const useBtn = e.target.closest?.('[data-lib-use]');
      if (useBtn) {
        await useSavedTheme(useBtn.dataset.libUse);
        return;
      }

      const offBtn = e.target.closest?.('[data-lib-off]');
      if (offBtn) {
        state.store = await setActiveThemeForScope(
          offBtn.dataset.scopeType,
          offBtn.dataset.scopeKey,
          offBtn.dataset.mode,
          null,
        );
        renderLibrary();
        if (state.targetTabId != null) {
          chrome.tabs.sendMessage(state.targetTabId, { type: MSG.RELOAD_SAVED_THEME }).catch(() => {});
        }
        showNotice('Switched off for those pages. Saved themes are untouched.');
        return;
      }

      const editBtn = e.target.closest?.('[data-lib-edit]');
      if (editBtn) {
        await editSavedTheme(editBtn.dataset.libEdit);
        return;
      }

      const adaptBtn = e.target.closest?.('[data-lib-adapt]');
      if (adaptBtn) {
        const theme = state.store?.themesById?.[adaptBtn.dataset.libAdapt];
        openAdaptModal(theme);
        return;
      }

      const dupBtn = e.target.closest?.('[data-lib-dup]');
      if (dupBtn) {
        try {
          const { store, entry } = await duplicateTheme(dupBtn.dataset.libDup);
          state.store = store;
          renderLibrary();
          showNotice(`Duplicated as "${entry.name}".`);
        } catch (err) {
          showNotice(err.message, 'warn');
        }
        return;
      }

      const delBtn = e.target.closest?.('[data-lib-del]');
      if (delBtn) {
        const victim = state.store?.themesById?.[delBtn.dataset.libDel];
        state.store = await softDeleteTheme(delBtn.dataset.libDel);
        state.expandedLibraryRows.delete(delBtn.dataset.libDel);
        if (state.editingThemeId === delBtn.dataset.libDel) {
          state.editingThemeId = null;
          state.editingThemeName = null;
        }
        renderLibrary();
        if (state.targetTabId != null) {
          chrome.tabs.sendMessage(state.targetTabId, { type: MSG.RELOAD_SAVED_THEME }).catch(() => {});
        }
        showNotice(`Moved "${victim ? victim.name : 'theme'}" to Trash. Restore it anytime from the Trash pill.`);
        return;
      }
    });

    // ---- Semantic element layer ----
    document.querySelectorAll('[data-refine-pill]').forEach((btn) => {
      btn.addEventListener('click', () => selectRefinePane(btn.dataset.refinePill));
    });
    $('el-list')?.addEventListener('click', async (e) => {
      const shuffleBtn = e.target.closest?.('[data-el-shuffle]');
      if (shuffleBtn) {
        shuffleElementGroup(shuffleBtn.dataset.elShuffle);
        return;
      }
      const lockBtn = e.target.closest?.('[data-el-lock]');
      if (lockBtn) {
        const id = lockBtn.dataset.elLock;
        const rule = elementRule(id);
        if (rule && rule.locked) unlockElementGroup(id);
        else await lockElementGroup(id);
        return;
      }
      const resetBtn = e.target.closest?.('[data-el-reset]');
      if (resetBtn) {
        resetElementGroup(resetBtn.dataset.elReset);
        return;
      }
      const swatchBtn = e.target.closest?.('[data-el-color]');
      if (swatchBtn) openElementPicker(swatchBtn.dataset.elColor);
    });
    $('el-add')?.addEventListener('click', () => addCustomElementRule());
    $('el-sel-input')?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      addCustomElementRule();
    });
    const elColor = $('el-color');
    if (elColor) {
      elColor.addEventListener('input', () => {
        if (state.elementPickId) setElementColor(state.elementPickId, elColor.value, false);
      });
      elColor.addEventListener('change', () => {
        if (state.elementPickId) setElementColor(state.elementPickId, elColor.value, true);
      });
    }

    // ---- Draft recovery banner ----
    $('draft-restore')?.addEventListener('click', async () => {
      const draft = state.draftCandidate;
      if (!draft) return;
      const base = draft.baseThemeId ? state.store?.themesById?.[draft.baseThemeId] : null;
      state.themeState = { ...(draft.engineTokens || state.themeState) };
      state.tokenLinks = cloneLinks(draft.links || {});
      setLockedFrom(draft.locked || []);
      state.manualEdits = { ...(draft.manualOverrides || {}) };
      state.fineTuneLayers = cloneFineTuneLayers(draft.fineTuneLayers || []);
      state.elementRules = cloneElementRules(draft.elementRules || {});
      streamElementRules();
      state.activeFineTuneId = state.fineTuneLayers[0] ? state.fineTuneLayers[0].id : null;
      state.editingThemeId = draft.baseThemeId || null;
      state.editingThemeName = base ? base.name : null;
      if ($('draft-banner')) $('draft-banner').hidden = true;
      state.draftCandidate = null;
      applyMany({ ...themeObject(), ...(draft.engineTokens || {}) }, true, {
        protectLocked: false,
        historyLabel: 'Restored draft',
      });
      showNotice('Draft restored. Save it to keep it.');
    });
    $('draft-discard')?.addEventListener('click', async () => {
      await clearDraft(state.hostname, state.siteMode).catch(() => {});
      if ($('draft-banner')) $('draft-banner').hidden = true;
      state.draftCandidate = null;
      showNotice('Draft discarded.');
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
        showNotice(`Imported ${res.addedThemes} theme(s)${res.preservedLocal ? `, ${res.preservedLocal} already present` : ''}${res.renamedIds ? `, ${res.renamedIds} kept alongside a local copy` : ''}. Nothing local was overwritten.`);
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
      applyMany({ ...themeObject(), ...tokens }, true, {
        protectLocked: true,
        historyLabel: 'Imported tokens',
      });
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
      // Undo / Redo everywhere except while typing in a field.
      const el = e.target;
      const typing =
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable);
      const key = String(e.key || '').toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !typing && (key === 'z' || key === 'y')) {
        e.preventDefault();
        if (key === 'y' || e.shiftKey) redoTheme();
        else undoTheme();
        return;
      }
      if (e.key === 'Escape') {
        hideTip();
        closeModals();
        toggleHistoryPopover(false);
      }
    });

    wireFineTune();

    // Listen to content script updates (SPA navigation, mode toggle, Inspector pick)
    chrome.runtime.onMessage.addListener((message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === MSG.EYEDROPPER_COLOR_PICKED && message.hex) {
        // A real screen pixel from the loupe: no variable chain involved at all.
        addFineTuneFromPicked(message.oklch || hexToOklch(message.hex), message.hex, 'eyedropper');
      } else if (message.type === MSG.INSPECTOR_COLOR_PICKED && message.hex) {
        // A rendered Background / Text / Border swatch: the inspector bypasses
        // the variable chain and hands us the colour the user actually sees.
        addFineTuneFromPicked(hexToOklch(message.hex), message.hex, message.role);
      } else if (message.type === MSG.INSPECTOR_TOKEN_PICKED && message.tokenKey) {
        selectSiteToken(message.tokenKey);
        showNotice(`Inspector selected ${message.tokenKey} (${message.usageCount} elements highlighted).`);
      } else if (message.type === MSG.INSPECTOR_CLOSED) {
        state.inspectorOn = false;
        renderHeaderStatus();
      } else if (message.type === MSG.TAB_TOKENS_UPDATED && message.tabState && message.tabState.url) {
        // Merge updated tokens smoothly
        state.scannedTokens = message.tabState.tokens || state.scannedTokens;
        state.paintedPairs = message.tabState.paintedPairs || state.paintedPairs;
        state.siteMode = message.tabState.siteMode || state.siteMode;
        if (message.tabState.diagnostics) state.diagnostics = message.tabState.diagnostics;
        adoptProjection(
          projectThemeToSite(themeObject(), state.scannedTokens, state.siteMode, state.siteMeta, {
            existingSiteTokens: state.siteTokens,
            fineTuneLayers: state.fineTuneLayers,
            contrastFloor: activeContrastFloor(),
        paintedPairs: state.paintedPairs,
            shuffleMode: state.shuffleMode || 'full',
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

  // One clear message instead of one uncaught rejection per click after a reload.
  window.addEventListener('unhandledrejection', (event) => {
    if (!isDeadContext(event.reason)) return;
    event.preventDefault();
    showNotice('Chroma Studio was reloaded or updated. Close and reopen this panel to reconnect.', 'warn');
  });

  wireEvents();
  connectToTab(state.targetTabId);
}

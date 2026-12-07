/**
 * @file content-main.js
 * Responsibility: Content script coordinator bridging `injector.js`,
 * `scanner.js`, `inspector.js`, SPA/stylesheet/mode observers, badge updates,
 * and all UI <-> Tab runtime messages.
 *
 * Public contract:
 * - Responds to `UI_GET_TAB_STATE`, `UI_RESCAN_TOKENS`, `UI_APPLY_LIVE_THEME`,
 *   `UI_CLEAR_LIVE_THEME`, `UI_SET_SITE_PAUSED`, `UI_TOGGLE_INSPECTOR`,
 *   `UI_HIGHLIGHT_TOKEN_USAGE`, `UI_CLEAR_HIGHLIGHTS`, `UI_RELOAD_SAVED_THEME`.
 * - Broadcasts `CS_TAB_TOKENS_UPDATED`, `CS_TAB_MODE_CHANGED`.
 *
 * Design notes:
 * - Merges newly discovered SPA tokens on route/stylesheet changes without
 *   clobbering unsaved live draft edits in the active tab session.
 * - Avoids monkey-patching `history.pushState` in the isolated world (which
 *   cannot intercept page-world `pushState` calls); instead pairs `popstate`/
 *   `hashchange` with lightweight URL checks inside the existing DOM/head
 *   observer.
 */

(function () {
  'use strict';

  if (window.__ChromaContentMain) return;
  window.__ChromaContentMain = true;

  const injector = window.__ChromaInjector;
  const scanner = window.__ChromaScanner;
  const inspector = window.__ChromaInspector;

  const MSG = {
    UPDATE_BADGE: 'CS_UPDATE_BADGE',
    PROJECT_SAVED_THEME: 'CS_PROJECT_SAVED_THEME',
    GET_TAB_STATE: 'UI_GET_TAB_STATE',
    RESCAN_TOKENS: 'UI_RESCAN_TOKENS',
    APPLY_LIVE_THEME: 'UI_APPLY_LIVE_THEME',
    CLEAR_LIVE_THEME: 'UI_CLEAR_LIVE_THEME',
    SET_SITE_PAUSED: 'UI_SET_SITE_PAUSED',
    TOGGLE_INSPECTOR: 'UI_TOGGLE_INSPECTOR',
    HIGHLIGHT_TOKEN_USAGE: 'UI_HIGHLIGHT_TOKEN_USAGE',
    CLEAR_HIGHLIGHTS: 'UI_CLEAR_HIGHLIGHTS',
    RELOAD_SAVED_THEME: 'UI_RELOAD_SAVED_THEME',
    TAB_TOKENS_UPDATED: 'CS_TAB_TOKENS_UPDATED',
    TAB_MODE_CHANGED: 'CS_TAB_MODE_CHANGED',
    APPLY_ELEMENT_RULES: 'UI_APPLY_ELEMENT_RULES',
    SAMPLE_ELEMENT_COLORS: 'UI_SAMPLE_ELEMENT_COLORS',
    ELEMENT_MATCH_COUNTS: 'UI_ELEMENT_MATCH_COUNTS',
  };

  /**
   * Sample what a semantic element group looks like on screen RIGHT NOW, so
   * "Lock Links" freezes the exact colour the user is admiring. Skips hidden
   * nodes (mobile-only nav, collapsed menus) and transparent values.
   */
  function sampleLiveElementGroupColors(selector, props) {
    let el = null;
    try {
      const candidates = document.querySelectorAll(selector);
      for (let i = 0; i < Math.min(candidates.length, 40); i += 1) {
        const node = candidates[i];
        const rect = node.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          el = node;
          break;
        }
      }
    } catch (_) {
      return null;
    }
    if (!el) return null;
    const cs = getComputedStyle(el);
    const sampled = {};
    for (const prop of Array.isArray(props) ? props : ['color']) {
      const raw = cs.getPropertyValue(prop);
      if (raw && raw !== 'rgba(0, 0, 0, 0)' && raw !== 'transparent') sampled[prop] = raw.trim();
    }
    return Object.keys(sampled).length ? sampled : null;
  }

  /** Count matches per selector, tolerating invalid custom selectors. */
  function countElementMatches(selectors) {
    const counts = {};
    for (const [id, selector] of Object.entries(selectors || {})) {
      try {
        counts[id] = document.querySelectorAll(selector).length;
      } catch (_) {
        counts[id] = -1;
      }
    }
    return counts;
  }

  let state = {
    url: location.href,
    hostname: location.hostname.toLowerCase(),
    siteMode: 'dark',
    tokens: [],
    tokenMap: new Map(),
    scannedSheets: 0,
    externalSheets: 0,
    shadowRootCount: 0,
    paused: false,
    liveDraft: null, // { engineTokens, siteTokens, selectors, links, locked, appliedThemeName, scopeType, scopeKey, isLiveDraft, coverage }
  };

  // ---- Extension-context guard --------------------------------------------
  //
  // Reloading/updating the unpacked extension invalidates this document's script
  // world: `chrome.runtime.id` is gone and `chrome.runtime.sendMessage` throws
  // SYNCHRONOUSLY, so observers keep firing into a dead context. Every entry
  // point checks liveness and a stale script tears itself down once.
  function isContextAlive() {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  let rescanTimer = null;
  let modeTimer = null;
  let headObserver = null;
  let modeObserver = null;
  let bodyModeObserver = null;
  let announcedTeardown = false;

  /** Disconnect every observer and drop every pending timer. */
  function teardownStaleContentScript() {
    [headObserver, modeObserver, bodyModeObserver].forEach((obs) => {
      try {
        if (obs) obs.disconnect();
      } catch (_) {}
    });
    headObserver = null;
    modeObserver = null;
    bodyModeObserver = null;
    if (rescanTimer) {
      clearTimeout(rescanTimer);
      rescanTimer = null;
    }
    if (modeTimer) {
      clearTimeout(modeTimer);
      modeTimer = null;
    }
    if (!announcedTeardown) {
      announcedTeardown = true;
      // One quiet note, then silence: no timers, no observers, no exceptions.
      console.info('[Chroma Studio] Extension was reloaded - this tab has stopped theming. Reload the page to re-theme it.');
    }
  }

  function sendRuntimeSafe(msg) {
    if (!isContextAlive()) {
      teardownStaleContentScript();
      return Promise.resolve(null);
    }
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      // Synchronous "Extension context invalidated" (no promise to catch).
      teardownStaleContentScript();
      return Promise.resolve(null);
    }
  }

  function updateBadge() {
    const active = Boolean(
      !state.paused &&
        ((state.liveDraft && Object.keys(state.liveDraft.siteTokens || {}).length > 0) ||
          Object.keys(injector.getActiveState().siteTokens || {}).length > 0),
    );
    sendRuntimeSafe({
      type: MSG.UPDATE_BADGE,
      tokenCount: state.tokens.length,
      active,
      paused: state.paused,
    });
  }

  async function syncSavedThemeWithMode(forceReproject = false) {
    const res = await injector.recheckSavedTheme(state.siteMode);
    if (!res) {
      updateBadge();
      return;
    }
    state.paused = Boolean(res.paused);
    if (state.paused) {
      updateBadge();
      return;
    }
    const injState = injector.getActiveState();
    const meta = injState.meta;
    if (meta && (meta.needsProjection || forceReproject) && state.tokens.length > 0) {
      const projResp = await sendRuntimeSafe({
        type: MSG.PROJECT_SAVED_THEME,
        url: location.href,
        mode: state.siteMode,
        tokens: state.tokens,
        paintedPairs: state.paintedPairs || [],
      });
      if (projResp && projResp.ok && projResp.resolved) {
        const r = projResp.resolved;
        injector.applyOverrides(
          r.siteTokens,
          r.selectors,
          {
            ...meta,
            needsProjection: false,
            coverage: r.coverage,
          },
          r.bindings || [],
          // Reload path: the theme's pre-rendered element sheet paints with the
          // first projected frame instead of waiting for the studio to open.
          typeof r.theme.elementCss === 'string' ? r.theme.elementCss : '',
        );
        state.liveDraft = {
          engineTokens: r.theme.engineTokens || {},
          siteTokens: r.siteTokens,
          elementRules: r.theme.elementRules || {},
          elementCss: r.theme.elementCss || '',
          selectors: r.selectors,
          bindings: r.bindings || [],
          links: r.theme.links || {},
          locked: r.theme.locked || [],
          appliedThemeId: r.theme.id,
          appliedThemeName: r.theme.name,
          scopeType: r.scopeType,
          scopeKey: r.scopeKey,
          mode: state.siteMode,
          isLiveDraft: false,
          coverage: r.coverage,
        };
      }
    } else if (res.resolved && res.resolved.theme) {
      const r = res.resolved;
      state.liveDraft = {
        engineTokens: r.theme.engineTokens || {},
        siteTokens: r.theme.siteTokens || {},
        elementRules: r.theme.elementRules || {},
        elementCss: r.theme.elementCss || '',
        selectors: r.theme.selectors || {},
        bindings: r.theme.bindings || [],
        links: r.theme.links || {},
        locked: r.theme.locked || [],
        appliedThemeId: r.theme.id,
        appliedThemeName: r.theme.name,
        scopeType: r.scopeType,
        scopeKey: r.scopeKey,
        mode: state.siteMode,
        isLiveDraft: false,
      };
    } else if (!state.liveDraft || !state.liveDraft.isLiveDraft) {
      state.liveDraft = null;
    }
    updateBadge();
  }

  function mergeScannedTokens(nextTokens) {
    const merged = new Map();
    for (const prev of state.tokens) merged.set(prev.key, prev);
    for (const tok of nextTokens) merged.set(tok.key, tok);
    state.tokens = [...merged.values()];
    state.tokenMap = merged;
  }

  let scanning = false;
  async function runScan(replaceAll = true) {
    if (!isContextAlive()) {
      teardownStaleContentScript();
      return getSerializableState();
    }
    if (scanning) return getSerializableState();
    scanning = true;
    try {
      const res = await scanner.scanPageTokens();
      // Painted (ink, surface) pairs for the per-element contrast floor. Measured
      // on the original page; a few ms, bounded by the scanner's census limits.
      state.paintedPairs = scanner.collectPaintedPairs().pairs;
      const prevMode = state.siteMode;
      state.url = location.href;
      state.hostname = location.hostname.toLowerCase();
      state.siteMode = res.siteMode;
      state.scannedSheets = res.scannedSheets;
      state.externalSheets = res.externalSheets;
      state.shadowRootCount = res.shadowRootCount;

      if (replaceAll) {
        state.tokens = res.tokens;
        state.tokenMap = new Map(res.tokens.map((t) => [t.key, t]));
      } else {
        mergeScannedTokens(res.tokens);
      }

      if (!state.liveDraft || !state.liveDraft.isLiveDraft || prevMode !== state.siteMode) {
        await syncSavedThemeWithMode(true);
      } else {
        updateBadge();
      }

      if (inspector) {
        inspector.updateContext({
          tokens: state.tokens,
          currentValues: (state.liveDraft && state.liveDraft.siteTokens) || {},
        });
      }

      sendRuntimeSafe({
        type: MSG.TAB_TOKENS_UPDATED,
        tabState: getSerializableState(),
      });
    } finally {
      scanning = false;
    }
    return getSerializableState();
  }

  function getDiagnostics() {
    const injDiag = injector.getDiagnostics ? injector.getDiagnostics() : {};
    return {
      scannedCount: state.tokens.length,
      injectedCount: injDiag.totalInjected || 0,
      stubbornCount: injDiag.stubbornCount || 0,
      verifiedChangedCount: injDiag.verifiedChangedCount || 0,
    };
  }

  window.__ChromaContentDiagnostics = getDiagnostics;

  function getSerializableState() {
    const inj = injector.getActiveState();
    return {
      url: location.href,
      hostname: location.hostname.toLowerCase(),
      siteMode: state.siteMode,
      tokens: state.tokens,
      paintedPairs: state.paintedPairs || [],
      scannedSheets: state.scannedSheets,
      externalSheets: state.externalSheets,
      shadowRootCount: state.shadowRootCount,
      paused: state.paused,
      activeMeta: inj.meta,
      liveDraft: state.liveDraft,
      diagnostics: getDiagnostics(),
    };
  }

  // ---- SPA, Stylesheet, and Mode-switch Observers ----
  function scheduleRescan(replaceAll = false) {
    if (!isContextAlive()) {
      teardownStaleContentScript();
      return;
    }
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => {
      if (!isContextAlive()) {
        teardownStaleContentScript();
        return;
      }
      runScan(replaceAll);
    }, 350);
  }

  function scheduleModeCheck() {
    if (!isContextAlive()) {
      teardownStaleContentScript();
      return;
    }
    clearTimeout(modeTimer);
    modeTimer = setTimeout(async () => {
      if (!isContextAlive()) {
        teardownStaleContentScript();
        return;
      }
      const nextMode = scanner.detectSiteMode();
      if (nextMode !== state.siteMode) {
        state.siteMode = nextMode;
        // Never drop an unsaved live draft: inline `style`/class churn on
        // html/body used to reset the user's in-progress edits mid-session.
        if (!(state.liveDraft && state.liveDraft.isLiveDraft)) {
          state.liveDraft = null;
          await syncSavedThemeWithMode(true);
        } else {
          updateBadge();
        }
        sendRuntimeSafe({
          type: MSG.TAB_MODE_CHANGED,
          siteMode: state.siteMode,
          tabState: getSerializableState(),
        });
      }
    }, 160);
  }

  function startObservers() {
    window.addEventListener('popstate', () => scheduleRescan(false));
    window.addEventListener('hashchange', () => scheduleRescan(false));

    if (document.head) {
      headObserver = new MutationObserver((records) => {
        if (!isContextAlive()) {
          teardownStaleContentScript();
          return;
        }
        let sawStylesheet = false;
        for (const r of records) {
          for (const node of r.addedNodes) {
            if (node.nodeType !== 1) continue;
            // Both of our own sheets are ignored. The bindings sheet is a
            // <style> we insert into <head> ourselves, so not ignoring it made
            // every injection look like a page stylesheet change and rescan.
            if (
              node.id === 'chroma-studio-override' ||
              node.id === 'chroma-studio-bindings' ||
              node.id === 'chroma-studio-element-rules'
            ) {
              continue;
            }
            if (node.tagName === 'STYLE' || (node.tagName === 'LINK' && node.rel === 'stylesheet')) {
              sawStylesheet = true;
            }
          }
        }
        if (location.href !== state.url) {
          state.url = location.href;
          scheduleRescan(false);
        } else if (sawStylesheet) {
          scheduleRescan(false);
        }
      });
      headObserver.observe(document.head, { childList: true, subtree: false });
    }

    const attrTarget = document.documentElement;
    if (attrTarget) {
      modeObserver = new MutationObserver(() => {
        if (!isContextAlive()) {
          teardownStaleContentScript();
          return;
        }
        if (location.href !== state.url) {
          state.url = location.href;
          scheduleRescan(false);
        }
        scheduleModeCheck();
      });
      modeObserver.observe(attrTarget, {
        attributes: true,
        // `style` is deliberately absent: sites that rewrite inline styles on
        // <html>/<body> (YouTube, app shells) fired this constantly, causing
        // style-disable flicker and mode re-checks.
        attributeFilter: ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'dark'],
      });
    }
    if (document.body) {
      bodyModeObserver = new MutationObserver(() => {
        if (!isContextAlive()) {
          teardownStaleContentScript();
          return;
        }
        scheduleModeCheck();
      });
      bodyModeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'dark'],
      });
    }
  }

  // ---- Runtime Message Listener ----
  // Registration itself can throw when this script is injected into a world that
  // is already orphaned (extension reloaded mid-injection).
  try {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === MSG.GET_TAB_STATE) {
      if (state.tokens.length === 0 && !scanning) {
        runScan(true).then((s) => sendResponse({ ok: true, tabState: s }));
        return true;
      }
      sendResponse({ ok: true, tabState: getSerializableState() });
      return false;
    }

    if (message.type === MSG.RESCAN_TOKENS) {
      runScan(true).then((s) => sendResponse({ ok: true, tabState: s }));
      return true;
    }

    if (message.type === MSG.APPLY_LIVE_THEME) {
      const {
        engineTokens,
        siteTokens,
        selectors,
        bindings,
        links,
        locked,
        mode,
        appliedThemeId,
        appliedThemeName,
        scopeType,
        scopeKey,
        isLiveDraft = true,
        coverage,
        siteMeta,
        elementCss,
        elementRules,
        isDragFrame = false,
      } = message;

      state.paused = false;
      injector.setPausedFlag(false);
      const prev = state.liveDraft;
      // Drag frames omit identity fields; carry the previous ones forward so the
      // applied theme's name/scope never blink out mid-drag.
      const meta = {
        appliedThemeId: appliedThemeId || (prev && prev.appliedThemeId) || null,
        appliedThemeName:
          appliedThemeName || (prev && prev.appliedThemeName) || (isLiveDraft ? 'Unsaved draft' : 'Custom theme'),
        scopeType: scopeType || (prev && prev.scopeType) || null,
        scopeKey: scopeKey || (prev && prev.scopeKey) || null,
        mode: mode || state.siteMode,
        isLiveDraft: Boolean(isLiveDraft),
        engineTokens: engineTokens || (prev && prev.engineTokens) || {},
        coverage: coverage || null,
      };
      // A drag frame carries values only: `selectors`/`bindings` are undefined,
      // which `injector.js` reads as "structure unchanged" (no sheet rebuild).
      // `elementCss` is likewise undefined on drag frames = element layer unchanged.
      injector.applyOverrides(siteTokens || {}, selectors, meta, bindings, elementCss);
      // No synchronous stubborn-token verification here. It is a full
      // `getComputedStyle` sweep; `injector.js` now runs it once per new token
      // set, debounced 400ms, instead of on every drag frame (and twice).
      state.liveDraft = {
        engineTokens: meta.engineTokens,
        siteTokens: siteTokens || {},
        selectors: selectors || (prev && prev.selectors) || {},
        bindings: Array.isArray(bindings) ? bindings : (prev && prev.bindings) || [],
        links: links || (prev && prev.links) || {},
        locked: locked || (prev && prev.locked) || [],
        // Which site variables the user hand-picked, so the studio can rebuild
        // the exact session after a panel reconnect instead of guessing.
        siteMeta: siteMeta || (prev && prev.siteMeta) || null,
        // The semantic element layer travels with the session so a panel
        // reconnect (or a mode ping) can rebuild the Elements list exactly.
        elementRules: elementRules || (prev && prev.elementRules) || {},
        elementCss:
          typeof elementCss === 'string'
            ? elementCss
            : injector.getActiveState().elementCss || (prev && prev.elementCss) || '',
        ...meta,
      };
      if (inspector && !isDragFrame) {
        inspector.updateContext({
          tokens: state.tokens,
          siteMeta: siteMeta || undefined,
          currentValues: siteTokens || {},
        });
      }
      // Badge updates cross the extension boundary; doing that per slider frame
      // was pure overhead. Commit frames (and the first apply) still do it.
      if (!isDragFrame) updateBadge();
      sendResponse({ ok: true, diagnostics: getDiagnostics() });
      return false;
    }

    if (message.type === MSG.APPLY_ELEMENT_RULES) {
      // Tiny, self-contained update: one string in, one sheet out. It never
      // touches tokens, selectors or bindings, so a lock/shuffle repaints only
      // the element layer.
      injector.applyElementCss(message.elementCss || '');
      state.liveDraft = {
        ...(state.liveDraft || {}),
        elementRules: message.elementRules || {},
        elementCss: message.elementCss || '',
      };
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.SAMPLE_ELEMENT_COLORS) {
      sendResponse({ ok: true, colors: sampleLiveElementGroupColors(message.selector, message.props) });
      return false;
    }

    if (message.type === MSG.ELEMENT_MATCH_COUNTS) {
      sendResponse({ ok: true, counts: countElementMatches(message.selectors) });
      return false;
    }

    if (message.type === MSG.CLEAR_LIVE_THEME) {
      state.liveDraft = null;
      injector.clearOverrides();
      updateBadge();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.SET_SITE_PAUSED) {
      state.paused = Boolean(message.paused);
      injector.setPausedFlag(state.paused);
      if (state.paused) {
        injector.clearOverrides(true);
        updateBadge();
        sendResponse({ ok: true, paused: true });
        return false;
      }
      if (state.liveDraft && state.liveDraft.siteTokens) {
        injector.applyOverrides(
          state.liveDraft.siteTokens,
          state.liveDraft.selectors,
          state.liveDraft,
          state.liveDraft.bindings || [],
          state.liveDraft.elementCss,
        );
        updateBadge();
        sendResponse({ ok: true, paused: false });
        return false;
      }
      syncSavedThemeWithMode(true).then(() => sendResponse({ ok: true, paused: false }));
      return true;
    }

    if (message.type === MSG.RELOAD_SAVED_THEME) {
      state.liveDraft = null;
      syncSavedThemeWithMode(true).then(() => sendResponse({ ok: true, tabState: getSerializableState() }));
      return true;
    }

    if (message.type === MSG.TOGGLE_INSPECTOR) {
      const next = message.enabled != null ? Boolean(message.enabled) : !inspector.isEnabled();
      if (next) {
        inspector.enable({
          tokens: state.tokens,
          siteMeta: message.siteMeta || { nicknames: {}, categories: {}, links: {} },
          currentValues: (state.liveDraft && state.liveDraft.siteTokens) || {},
        });
      } else {
        inspector.disable();
      }
      sendResponse({ ok: true, enabled: inspector.isEnabled() });
      return false;
    }

    if (message.type === MSG.HIGHLIGHT_TOKEN_USAGE) {
      inspector.updateContext({
        tokens: state.tokens,
        currentValues: (state.liveDraft && state.liveDraft.siteTokens) || {},
      });
      const count = inspector.highlightTokenUsage(message.tokenKey);
      sendResponse({ ok: true, count });
      return false;
    }

    if (message.type === MSG.CLEAR_HIGHLIGHTS) {
      inspector.clearUsageHighlights();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
  } catch (_) {
    teardownStaleContentScript();
  }

  // Initial scan on document_idle
  if (isContextAlive()) {
    startObservers();
    runScan(true);
  } else {
    teardownStaleContentScript();
  }
})();

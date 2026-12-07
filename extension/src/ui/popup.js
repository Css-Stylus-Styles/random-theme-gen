/**
 * @file popup.js
 * Responsibility: Lightweight popup controller for quick shuffle, mode-matched
 * preset switching, inspector toggle, pause toggle, and synchronous Side Panel
 * opening (preserving Chrome's user gesture with a pre-cached windowId).
 */

import { MSG } from '../shared/protocol.js';
import {
  loadStore,
  saveStore,
  getSiteMeta,
  siteMetaKeyForUrl,
  setHostPaused,
  setActiveThemeForScope,
} from '../shared/storage.js';
import { resolveThemeForUrl, listSavedThemesForUrl, describeScope } from '../shared/scopes.js';
import { TOKENS, PRESETS } from '../engine/presets.js';
import {
  normalizeGeneratorParams,
  randomParamValue,
  generateCohesiveTheme,
  generateCreativeTheme,
  buildModeSeed,
  RANDOMIZE_PARAMS,
} from '../engine/generator.js';
import { enforceThemeContrast, resolveTheme } from '../engine/resolver.js';
import { harmonizeEngineTextLinkContrast } from '../engine/contrast-harmony.js';
import { projectThemeToSite } from '../bridge/theme-projector.js';
import { esc } from './studio-views.js';

const $ = (id) => document.getElementById(id);

let cachedTabId = null;
let cachedWindowId = null;
let tabState = null;
let store = null;
let siteMeta = null;
let shuffleMode = 'full';
let currentEngineTokens = { ...PRESETS[0].tokens };

function showNotice(msg, tone = 'info') {
  const el = $('pop-notice');
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.dataset.tone = tone;
  el.textContent = msg;
}

function renderSwatches() {
  const host = $('pop-swatches');
  if (!host) return;
  host.innerHTML = TOKENS.map((t) => `<i style="background:${esc(currentEngineTokens[t.key] || '#222')}" title="${esc(t.label)}"></i>`).join('');
}

function renderHeader() {
  if (!tabState) return;
  $('pop-host').textContent = tabState.hostname || 'Unsupported page';
  const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
  $('pop-mode').textContent = mode === 'light' ? 'Light' : 'Dark';
  $('pop-mode').dataset.mode = mode;
  $('pop-count').textContent = `${(tabState.tokens || []).length} tokens`;
  const pauseBtn = $('pop-pause');
  pauseBtn.textContent = tabState.paused ? 'Paused' : 'Live ON';
  pauseBtn.classList.toggle('is-active', !tabState.paused);
  pauseBtn.setAttribute('aria-pressed', String(!tabState.paused));
}

// Saved themes shown per mode before a "Show all" toggle appears. With 15-20
// themes on one site the popup must stay a short, scannable list, not a scroll
// through every row.
const POPUP_PREVIEW_LIMIT = 5;
const expandedModes = new Set();

/** Active theme first, then most recently saved, then A-Z. */
const byActiveThenRecent = (a, b) =>
  Number(Boolean(b.isActive)) - Number(Boolean(a.isActive)) ||
  (Number(b.theme.updatedAt) || 0) - (Number(a.theme.updatedAt) || 0) ||
  String(a.theme.name).localeCompare(String(b.theme.name));

/**
 * ALL saved themes for this site, split strictly into Dark and Light sections,
 * with the active one flagged and pinned first. Switching between two themes on
 * the same site is one click straight from the toolbar, and no theme is ever
 * replaced by another.
 */
function renderSavedThemes() {
  const host = $('pop-presets');
  if (!host || !tabState) return;
  const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
  const saved = listSavedThemesForUrl(store, tabState.url);
  const parts = [];

  const rowHtml = (it, m) => {
    const tk = it.theme.engineTokens || {};
    return `<div class="ntb-theme${it.isActive ? ' is-active' : ''}${m !== mode ? ' is-mode-mismatch' : ''}">
      <div class="ntb-theme-swatches">
        <i style="background:${esc(tk['--app-bg'] || '#000')}"></i>
        <i style="background:${esc(tk['--surface-1'] || '#000')}"></i>
        <i style="background:${esc(tk['--primary-fill'] || '#000')}"></i>
      </div>
      <button type="button" class="ntb-theme-main" data-use-theme="${esc(it.theme.id)}" title="${it.isActive ? 'Active on this site' : 'Make this the active theme'}">
        <span class="cs-theme-name">${esc(it.theme.name)}</span>
        <span class="cs-scope-tag">${esc(describeScope(it.scopeType, it.scopeKey))}</span>
      </button>
      ${it.isActive ? '<span class="cs-lib-active">Active</span>' : ''}
    </div>`;
  };

  for (const m of ['dark', 'light']) {
    const items = (saved[m] || []).slice().sort(byActiveThenRecent);
    if (!items.length) continue;
    const expanded = expandedModes.has(m) || items.length <= POPUP_PREVIEW_LIMIT;
    const shown = expanded ? items : items.slice(0, POPUP_PREVIEW_LIMIT);
    parts.push(
      `<div class="ntb-category">Saved \u00b7 ${m === 'dark' ? 'Dark' : 'Light'} <span class="cs-pop-count">${items.length}</span></div>`,
    );
    parts.push(shown.map((it) => rowHtml(it, m)).join(''));
    if (items.length > POPUP_PREVIEW_LIMIT) {
      parts.push(
        `<button type="button" class="cs-pop-showmore" data-pop-more="${m}" aria-expanded="${expanded}">${
          expanded ? 'Show less' : `Show all ${items.length}`
        }</button>`,
      );
    }
  }

  const presets = PRESETS.filter((p) => !p.mode || p.mode === mode);
  if (presets.length) {
    parts.push(
      `<details class="cs-pop-more">
        <summary>Built-in presets \u00b7 ${mode === 'light' ? 'Light' : 'Dark'} <span class="cs-pop-count">${presets.length}</span></summary>
        ${presets
          .map((p) => {
            const tk = p.engineTokens || p.tokens || {};
            return `<div class="ntb-theme">
              <div class="ntb-theme-swatches">
                <i style="background:${esc(tk['--app-bg'] || '#000')}"></i>
                <i style="background:${esc(tk['--surface-1'] || '#000')}"></i>
                <i style="background:${esc(tk['--primary-fill'] || '#000')}"></i>
              </div>
              <button type="button" class="ntb-theme-main" data-preset-id="${esc(p.id)}">
                <span class="cs-theme-name">${esc(p.name)}</span>
              </button>
            </div>`;
          })
          .join('')}
      </details>`,
    );
  }

  host.innerHTML = parts.length ? parts.join('') : '<p class="cs-lib-empty">No themes saved for this site yet.</p>';
}

async function applyEngineTokensToTab(nextEngineTokens, isLiveDraft = true) {
  if (cachedTabId == null || !tabState) return;
  const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
  currentEngineTokens = nextEngineTokens;
  renderSwatches();

  const projected = projectThemeToSite(currentEngineTokens, tabState.tokens || [], mode, siteMeta, {
    contrastFloor: shuffleMode === 'creative' ? 3 : 4.5,
    paintedPairs: tabState.paintedPairs || [],
    shuffleMode,
  });
  await chrome.tabs
    .sendMessage(cachedTabId, {
      type: MSG.APPLY_LIVE_THEME,
      engineTokens: currentEngineTokens,
      siteTokens: projected.siteTokens,
      selectors: projected.selectors,
      bindings: projected.bindings || [],
      links: {},
      locked: [],
      mode,
      isLiveDraft,
      siteMeta,
    })
    .catch(() => {});
}

function runQuickShuffle() {
  if (!tabState) return;
  const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
  let seed = normalizeGeneratorParams({ mode });
  if (shuffleMode === 'full') {
    RANDOMIZE_PARAMS.forEach(({ key }) => {
      const val = randomParamValue(key, key === 'mode' ? mode : null);
      if (val !== null) seed[key] = val;
    });
    seed.mode = mode;
  } else {
    seed = buildModeSeed(shuffleMode, seed, { pastelTone: mode, siteMode: mode });
  }
  const generated = seed.creative ? generateCreativeTheme(seed) : generateCohesiveTheme(seed);
  // The popup has no lock/link editor: always hand the resolver an explicit, empty
  // context so `lockedTokens.has()` can never run against `undefined`.
  const quickCtx = { lockedTokens: new Set(), tokenLinks: {}, currentParams: seed, preserveBorders: Boolean(seed.creative) };
  const res = resolveTheme(generated, quickCtx);
  const enforced = enforceThemeContrast(res.theme, seed.creative ? 3 : 4.5, quickCtx);
  const harmonized = harmonizeEngineTextLinkContrast(enforced, {
    lockedTokens: new Set(),
    minFloor: seed.creative ? 3 : 4.5,
    mode: shuffleMode || 'full',
  });
  applyEngineTokensToTab(harmonized, true);
  $('pop-status').textContent = `Shuffled (${shuffleMode} · ${mode})`;
}

async function initPopup() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      cachedTabId = tab.id;
      cachedWindowId = tab.windowId;
    }
  } catch (_) {}

  store = await loadStore();
  shuffleMode = store?.enginePrefs?.shuffleMode || 'full';
  document.querySelectorAll('#pop-shuffle-modes [data-mode]').forEach((b) => {
    const on = b.dataset.mode === shuffleMode;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', String(on));
  });

  if (cachedTabId != null) {
    try {
      const resp = await chrome.tabs.sendMessage(cachedTabId, { type: MSG.GET_TAB_STATE });
      if (resp && resp.ok && resp.tabState) {
        tabState = resp.tabState;
        siteMeta = getSiteMeta(store, siteMetaKeyForUrl(tabState.url));
        const mode = tabState.siteMode === 'light' ? 'light' : 'dark';
        if (tabState.liveDraft?.engineTokens && tabState.liveDraft.mode === mode) {
          currentEngineTokens = { ...tabState.liveDraft.engineTokens };
        } else {
          const saved = resolveThemeForUrl(store, tabState.url, mode);
          if (saved?.theme?.engineTokens) currentEngineTokens = { ...saved.theme.engineTokens };
          else currentEngineTokens = { ...(PRESETS.find((p) => p.mode === mode) || PRESETS[0]).tokens };
        }
        renderHeader();
        renderSwatches();
        renderSavedThemes();
      } else {
        throw new Error('No state');
      }
    } catch {
      showNotice('Open an HTTP/HTTPS webpage to theme it live.', 'warn');
      $('pop-host').textContent = 'Unavailable on this tab';
    }
  }

  // Synchronous Side Panel open using pre-cached windowId
  $('pop-open-sidepanel')?.addEventListener('click', () => {
    if (chrome.sidePanel?.open && cachedWindowId != null) {
      chrome.sidePanel.open({ windowId: cachedWindowId }).then(() => window.close()).catch(() => {});
    }
  });

  $('pop-open-editor')?.addEventListener('click', () => {
    const q = cachedTabId != null ? `?tabId=${cachedTabId}` : '';
    chrome.tabs.create({ url: chrome.runtime.getURL(`src/ui/editor.html${q}`) });
    window.close();
  });

  $('pop-pause')?.addEventListener('click', async () => {
    if (!tabState || cachedTabId == null) return;
    const nextPaused = !tabState.paused;
    await setHostPaused(tabState.hostname, nextPaused);
    await chrome.tabs.sendMessage(cachedTabId, { type: MSG.SET_SITE_PAUSED, paused: nextPaused }).catch(() => {});
    tabState.paused = nextPaused;
    renderHeader();
  });

  $('pop-inspect')?.addEventListener('click', async () => {
    if (cachedTabId == null) return;
    const resp = await chrome.tabs
      .sendMessage(cachedTabId, { type: MSG.TOGGLE_INSPECTOR, siteMeta })
      .catch(() => null);
    if (resp && resp.ok) {
      $('pop-inspect').classList.toggle('is-active', Boolean(resp.enabled));
      if (resp.enabled) window.close();
    }
  });

  document.querySelectorAll('#pop-shuffle-modes [data-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      shuffleMode = btn.dataset.mode;
      document.querySelectorAll('#pop-shuffle-modes [data-mode]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      if (store) {
        store.enginePrefs.shuffleMode = shuffleMode;
        await saveStore(store);
      }
    });
  });

  $('pop-shuffle-btn')?.addEventListener('click', runQuickShuffle);

  $('pop-reset-btn')?.addEventListener('click', async () => {
    if (cachedTabId == null) return;
    await chrome.tabs.sendMessage(cachedTabId, { type: MSG.CLEAR_LIVE_THEME }).catch(() => {});
    await chrome.tabs.sendMessage(cachedTabId, { type: MSG.RELOAD_SAVED_THEME }).catch(() => {});
    $('pop-status').textContent = 'Reverted to saved/original.';
  });

  $('pop-presets')?.addEventListener('click', async (e) => {
    const moreBtn = e.target.closest?.('[data-pop-more]');
    if (moreBtn) {
      const m = moreBtn.dataset.popMore;
      if (expandedModes.has(m)) expandedModes.delete(m);
      else expandedModes.add(m);
      renderSavedThemes();
      return;
    }

    const useBtn = e.target.closest?.('[data-use-theme]');
    if (useBtn) {
      const theme = store?.themesById?.[useBtn.dataset.useTheme];
      if (!theme) return;
      // Only the active pointer moves; every other saved theme stays intact.
      store = await setActiveThemeForScope(theme.scopeType, theme.scopeKey, theme.mode, theme.id);
      if (cachedTabId != null) {
        await chrome.tabs.sendMessage(cachedTabId, { type: MSG.RELOAD_SAVED_THEME }).catch(() => {});
      }
      const siteMode = tabState.siteMode === 'light' ? 'light' : 'dark';
      if (theme.mode === siteMode && theme.engineTokens) {
        currentEngineTokens = { ...theme.engineTokens };
        renderSwatches();
      }
      renderSavedThemes();
      $('pop-status').textContent = `"${theme.name}" is now active.`;
      return;
    }

    const btn = e.target.closest?.('[data-preset-id]');
    if (!btn) return;
    const p = PRESETS.find((x) => x.id === btn.dataset.presetId);
    if (!p) return;
    applyEngineTokensToTab({ ...(p.engineTokens || p.tokens) }, true);
    $('pop-status').textContent = `Applied "${p.name}".`;
  });
}

/**
 * Chrome keeps already-open extension pages alive across an extension reload or
 * update. Their `chrome.*` APIs are then dead and every call rejects with
 * "Extension context invalidated". Catching it here turns a silently
 * half-rendered popup (and an uncaught promise rejection) into a clear message
 * telling the user to reopen the popup.
 */
function isDeadContext(err) {
  return /Extension context invalidated|message port closed|Receiving end does not exist/i.test(
    String((err && err.message) || err || ''),
  );
}

async function boot() {
  try {
    await initPopup();
  } catch (err) {
    const host = $('pop-host');
    if (host) host.textContent = isDeadContext(err) ? 'Reload required' : 'Unavailable';
    showNotice(
      isDeadContext(err)
        ? 'Chroma Studio was reloaded or updated. Close this popup and open it again.'
        : `Popup could not start: ${(err && err.message) || err}`,
      'warn',
    );
  }
}

boot();

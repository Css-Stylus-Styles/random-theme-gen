/**
 * @file service-worker.js
 * Responsibility: Stateless Manifest V3 background service worker handling
 * CORS-free cross-origin stylesheet fetching (cached in `chrome.storage.session`),
 * toolbar badge updates, and active-tab metadata queries.
 *
 * Public contract:
 * - Listens to `chrome.runtime.onMessage` for `MSG.FETCH_CSS`,
 *   `MSG.UPDATE_BADGE`, and `MSG.GET_ACTIVE_TAB_INFO`.
 * - Invariant: Keeps zero durable state in ephemeral worker memory; all caching
 *   uses `chrome.storage.session` and all user themes use `chrome.storage.local`.
 *
 * Design notes:
 * - Content scripts cannot read `sheet.cssRules` on cross-origin CDN
 *   stylesheets (YouTube, GitHub, Reddit). Fetching via the extension worker
 *   with `host_permissions: ["<all_urls>"]` bypasses page CORS cleanly.
 * - Stylesheets larger than 250KB are returned to the caller without storing in
 *   `chrome.storage.session` to stay comfortably within Chrome's session quota.
 */

import { MSG, createOkResponse, createErrorResponse } from '../shared/protocol.js';
import { loadStore, getSiteMeta, siteMetaKeyForUrl } from '../shared/storage.js';
import { resolveThemeForUrl } from '../shared/scopes.js';
import { projectThemeToSite, evaluateThemeCoverage } from '../bridge/theme-projector.js';

const SESSION_CACHE_PREFIX = 'css_cache_v1:';
const MAX_CACHED_CSS_BYTES = 250 * 1024;
const FETCH_TIMEOUT_MS = 8000;

async function fetchCssWithCache(urls) {
  const unique = [...new Set((urls || []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)))];
  const texts = {};
  if (!unique.length) return texts;

  const cacheKeys = unique.map((u) => SESSION_CACHE_PREFIX + u);
  let cached = {};
  try {
    cached = await chrome.storage.session.get(cacheKeys);
  } catch {
    cached = {};
  }

  const misses = [];
  for (const url of unique) {
    const val = cached[SESSION_CACHE_PREFIX + url];
    if (typeof val === 'string') {
      texts[url] = val;
    } else {
      misses.push(url);
    }
  }

  if (!misses.length) return texts;

  const toCache = {};
  await Promise.all(
    misses.map(async (url) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(url, { credentials: 'omit', signal: ctrl.signal });
        if (!res.ok) return;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct && !ct.includes('css') && !ct.includes('text/plain') && !ct.includes('octet-stream')) {
          return;
        }
        const cssText = await res.text();
        texts[url] = cssText;
        if (cssText.length <= MAX_CACHED_CSS_BYTES) {
          toCache[SESSION_CACHE_PREFIX + url] = cssText;
        }
      } catch {
        // Ignore unreachable CDN resources gracefully
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  if (Object.keys(toCache).length > 0) {
    try {
      await chrome.storage.session.set(toCache);
    } catch {
      // Session quota full — still return fetched CSS text to caller
    }
  }

  return texts;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === MSG.FETCH_CSS) {
    fetchCssWithCache(message.urls)
      .then((texts) => sendResponse(createOkResponse({ texts })))
      .catch((err) => sendResponse(createErrorResponse(err)));
    return true;
  }

  if (message.type === MSG.UPDATE_BADGE) {
    const tabId = message.tabId ?? sender?.tab?.id;
    if (tabId == null) {
      sendResponse(createOkResponse());
      return false;
    }
    const count = Number(message.tokenCount || 0);
    const active = Boolean(message.active);
    const paused = Boolean(message.paused);
    const text = paused ? 'OFF' : count > 0 ? (count > 999 ? '999+' : String(count)) : '';
    const color = paused ? '#52525b' : active ? '#0071e3' : '#3f3f46';
    Promise.all([
      chrome.action.setBadgeText({ tabId, text }).catch(() => {}),
      chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {}),
    ]).then(() => sendResponse(createOkResponse()));
    return true;
  }

  if (message.type === MSG.PROJECT_SAVED_THEME) {
    Promise.all([loadStore()])
      .then(([store]) => {
        const resolved = resolveThemeForUrl(store, message.url, message.mode);
        if (!resolved || !resolved.theme) {
          sendResponse(createOkResponse({ resolved: null }));
          return;
        }
        const metaKey = siteMetaKeyForUrl(message.url);
        const siteMeta = getSiteMeta(store, metaKey);
        const projected = projectThemeToSite(
          resolved.theme.engineTokens || {},
          message.tokens || [],
          message.mode,
          siteMeta,
          {
            existingSiteTokens: resolved.theme.siteTokens || {},
            // Re-apply the saved Fine-Tune stack so selective-colour fixes
            // survive a reload and a domain extrapolation, with zero FOUC.
            fineTuneLayers: resolved.theme.fineTuneLayers || [],
            paintedPairs: message.paintedPairs || [],
          },
        );
        const coverage = evaluateThemeCoverage(resolved.theme, projected.classifiedTokens);
        sendResponse(
          createOkResponse({
            resolved: {
              ...resolved,
              siteTokens: projected.siteTokens,
              selectors: projected.selectors,
              bindings: projected.bindings || [],
              coverage,
            },
          }),
        );
      })
      .catch((err) => sendResponse(createErrorResponse(err)));
    return true;
  }

  if (message.type === MSG.CAPTURE_VIEWPORT_PIXEL_SOURCE) {
    // The side panel / editor is an extension page, so `sender.tab` is absent and
    // the UI names the tab it is driving. captureVisibleTab can only run in the
    // background, which is why the pixels arrive in the page as a PNG data URL
    // instead of being read there.
    const tabId = message.tabId ?? sender?.tab?.id;
    if (tabId == null) {
      sendResponse(createErrorResponse('No active tab to capture.'));
      return false;
    }
    chrome.tabs
      .get(tabId)
      .then((tab) =>
        chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }).then((dataUrl) => ({ dataUrl })),
      )
      .then(({ dataUrl }) => sendResponse(createOkResponse({ dataUrl })))
      .catch((err) => sendResponse(createErrorResponse(err)));
    return true;
  }

  if (message.type === MSG.GET_ACTIVE_TAB_INFO) {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => sendResponse(createOkResponse({ tab: tabs[0] || null })))
      .catch((err) => sendResponse(createErrorResponse(err)));
    return true;
  }

  return false;
});

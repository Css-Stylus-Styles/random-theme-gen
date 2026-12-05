/**
 * @file protocol.js
 * Responsibility: Single source of truth for all Chrome runtime/tab message
 * types and payload contracts across background, content scripts, and UI pages.
 *
 * Public contract:
 * - Exports frozen `MSG` enum and `createErrorResponse` / `createOkResponse`.
 * - Every cross-context message uses `{ type: MSG.*, ...payload }`.
 *
 * Design notes:
 * - Content scripts cannot import ES modules directly without exposing files via
 *   web_accessible_resources, so content scripts mirror these exact string
 *   literals and reference this file in their headers as the canonical spec.
 */

export const MSG = Object.freeze({
  // Content <-> Background
  FETCH_CSS: 'CS_FETCH_CSS',
  UPDATE_BADGE: 'CS_UPDATE_BADGE',
  PROJECT_SAVED_THEME: 'CS_PROJECT_SAVED_THEME',

  // UI -> Content (via chrome.tabs.sendMessage)
  GET_TAB_STATE: 'UI_GET_TAB_STATE',
  RESCAN_TOKENS: 'UI_RESCAN_TOKENS',
  APPLY_LIVE_THEME: 'UI_APPLY_LIVE_THEME',
  CLEAR_LIVE_THEME: 'UI_CLEAR_LIVE_THEME',
  SET_SITE_PAUSED: 'UI_SET_SITE_PAUSED',
  TOGGLE_INSPECTOR: 'UI_TOGGLE_INSPECTOR',
  HIGHLIGHT_TOKEN_USAGE: 'UI_HIGHLIGHT_TOKEN_USAGE',
  CLEAR_HIGHLIGHTS: 'UI_CLEAR_HIGHLIGHTS',
  RELOAD_SAVED_THEME: 'UI_RELOAD_SAVED_THEME',

  // Content -> UI / Background (broadcasts)
  TAB_TOKENS_UPDATED: 'CS_TAB_TOKENS_UPDATED',
  TAB_MODE_CHANGED: 'CS_TAB_MODE_CHANGED',
  INSPECTOR_TOKEN_PICKED: 'CS_INSPECTOR_TOKEN_PICKED',
  // A rendered Background / Text / Border swatch was clicked in the inspector HUD.
  // Feeds the Fine-Tune tab a colour family, bypassing the variable chain entirely.
  INSPECTOR_COLOR_PICKED: 'CS_INSPECTOR_COLOR_PICKED',
  INSPECTOR_CLOSED: 'CS_INSPECTOR_CLOSED',

  // UI <-> UI sync (when Popup, Side Panel, and Editor Tab are open together)
  STUDIO_STATE_SYNC: 'UI_STUDIO_STATE_SYNC',
  FOCUS_TOKEN_IN_STUDIO: 'UI_FOCUS_TOKEN_IN_STUDIO',

  // UI -> Background
  GET_ACTIVE_TAB_INFO: 'UI_GET_ACTIVE_TAB_INFO',
  // Capture the target tab's viewport as a PNG data URL so the eyedropper can
  // read real pixels (chrome.tabs.captureVisibleTab needs the background context).
  CAPTURE_VIEWPORT_PIXEL_SOURCE: 'UI_CAPTURE_VIEWPORT_PIXEL_SOURCE',

  // UI -> Content: mount the pixel-loupe eyedropper with the captured image.
  START_EYEDROPPER: 'UI_START_EYEDROPPER',
  CANCEL_EYEDROPPER: 'UI_CANCEL_EYEDROPPER',
  // Content -> UI: a pixel was sampled (or the loupe was dismissed).
  EYEDROPPER_COLOR_PICKED: 'CS_EYEDROPPER_COLOR_PICKED',
  EYEDROPPER_CLOSED: 'CS_EYEDROPPER_CLOSED',
});

export function createOkResponse(data = {}) {
  return { ok: true, ...data };
}

export function createErrorResponse(error) {
  return { ok: false, error: error instanceof Error ? error.message : String(error || 'Unknown error') };
}

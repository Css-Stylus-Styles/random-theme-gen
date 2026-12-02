/**
 * @file sidepanel.js
 * Responsibility: Entry point for the Chrome Side Panel studio surface.
 */

import { initStudio } from './shared-studio.js';

async function boot() {
  let targetTabId = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id != null) targetTabId = tab.id;
  } catch (_) {}
  initStudio({ surface: 'sidepanel', targetTabId });
}

boot();

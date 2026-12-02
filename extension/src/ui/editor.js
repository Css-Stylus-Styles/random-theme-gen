/**
 * @file editor.js
 * Responsibility: Entry point for the 3-column Full Editor Tab (`editor.html`).
 */

import { initStudio } from './shared-studio.js';
import { initLayoutResizer } from './layout-resizer.js';

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const rawTabId = params.get('tabId');
  let targetTabId = rawTabId != null && /^\d+$/.test(rawTabId) ? parseInt(rawTabId, 10) : null;

  if (targetTabId == null) {
    try {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const webTab = tabs.find((t) => t.url && /^https?:/.test(t.url)) || tabs[0];
      if (webTab && webTab.id != null) targetTabId = webTab.id;
    } catch (_) {}
  }

  // Wire right-column switcher (Engine Roles vs Library)
  document.querySelectorAll('.cs-right-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.rightTab;
      document.querySelectorAll('.cs-right-tab').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
      document.querySelectorAll('.cs-right-pane').forEach((p) => {
        p.classList.toggle('is-active', p.dataset.rightPane === target);
      });
    });
  });

  initLayoutResizer(document.querySelector('.ntb-root'));
  initStudio({ surface: 'editor', targetTabId });
}

boot();

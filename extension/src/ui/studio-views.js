/**
 * @file studio-views.js
 * Responsibility: Stateless HTML rendering helpers for the dynamic `N`-token
 * website rack, canonical 17-role engine rack, Scopes diagnostics (Vectorscope,
 * L/C scatter, WCAG contrast matrix, surface staircase), Link Map dialog, and
 * Saved Scopes / Vault Library.
 *
 * Public contract:
 * - Exports `esc`, `renderScopesViews`, `renderSiteTokenCards`,
 *   `renderCanonicalTokenRows`, `renderLibraryList`, `renderLinkDialogList`.
 * - Pure DOM-string / event-delegation friendly helpers; zero direct chrome
 *   storage or tab calls.
 *
 * Design notes:
 * - Site token lists can contain 500+ tokens; rendering uses compact markup
 *   with category/search filtering so Side Panel and Editor Tab stay 60fps.
 */

import { TOKENS, TOKEN_MAP, TOKEN_GROUPS } from '../engine/presets.js';
import { clamp, parseOklch, hexToOklch, isGamutClipped, getContrastRatio } from '../engine/color-math.js';
import { parseAnyColor, formatOklchAs } from '../shared/color-formats.js';
import { ALL_DEFAULT_CATEGORIES } from '../bridge/auto-mapper.js';
import { describeScope } from '../shared/scopes.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const shortForeground = (label) => label.replace(/^(Text|Action)\s+/, '') || label;

export function renderScopesViews($, state) {
  const showBg = $('sc-show-bg')?.checked ?? true;
  const showText = $('sc-show-text')?.checked ?? false;
  const showAccent = $('sc-show-accent')?.checked ?? true;

  const visibleToken = (token) => {
    if (token.type === 'surface' && !showBg) return false;
    if (token.type === 'text' && !showText) return false;
    if ((token.type === 'accent' || token.type === 'status') && !showAccent) return false;
    return true;
  };

  const all = TOKENS.map((t) => {
    const value = state.themeState[t.key];
    const ok = parseOklch(value) || (value && value.startsWith('#') ? hexToOklch(value) : null);
    return ok ? { ...t, ...ok, css: value } : null;
  }).filter(Boolean);

  const tokens = all.filter(visibleToken);
  const size = 300;
  const center = size / 2;
  const radius = size / 2 - 20;
  const svg = $('sc-vectorscope');
  if (svg) {
    let markup = `<circle cx="${center}" cy="${center}" r="${radius}" fill="#101012" stroke="#3f3f46"/>`;
    [0.25, 0.5, 0.75].forEach((f) => {
      markup += `<circle cx="${center}" cy="${center}" r="${radius * f}" fill="none" stroke="#3f3f46" stroke-dasharray="4 4"/>`;
    });
    markup += `<line x1="${center}" y1="20" x2="${center}" y2="${size - 20}" stroke="#3f3f46"/><line x1="20" y1="${center}" x2="${size - 20}" y2="${center}" stroke="#3f3f46"/>`;
    [
      ['R', 0],
      ['Y', 60],
      ['G', 120],
      ['B', 240],
    ].forEach(([name, h]) => {
      const a = (h * Math.PI) / 180;
      const gx = center + (radius + 11) * Math.cos(a);
      const gy = center + (radius + 11) * Math.sin(a);
      markup += `<text class="ntb-vs-axis" x="${gx.toFixed(1)}" y="${gy.toFixed(1)}">${name}</text>`;
    });
    tokens.forEach((t) => {
      const r = Math.min(t.c / 0.35, 1) * radius;
      const x = center + r * Math.cos((t.h * Math.PI) / 180);
      const y = center + r * Math.sin((t.h * Math.PI) / 180);
      const clipped = isGamutClipped(t.l, t.c, t.h);
      const grid = [
        ['Lightness L', (t.l * 100).toFixed(1) + '%'],
        ['Chroma C', t.c.toFixed(3)],
        ['Hue H', Math.round(t.h) + '\u00b0'],
      ];
      markup += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="${t.css}" stroke="white" stroke-opacity=".2" tabindex="0" role="button" aria-label="${esc(t.label)}: hue ${Math.round(t.h)} degrees, chroma ${t.c.toFixed(3)}" data-tip-title="${esc(t.label)}" data-tip-swatch="${esc(t.css)}" data-tip-grid="${esc(JSON.stringify(grid))}" data-tip-verdict="${clipped ? 'Outside the display gamut — clipped.' : 'Inside the display gamut.'}"><title>${esc(t.label)}</title></circle>`;
    });
    svg.innerHTML = markup;
  }

  const scatter = $('sc-scatter');
  if (scatter) {
    scatter.innerHTML = tokens
      .map((t) => {
        const x = clamp(t.c / 0.4, 0, 1) * 100;
        const y = clamp(1 - t.l, 0, 1) * 100;
        const clipped = isGamutClipped(t.l, t.c, t.h);
        const cls = 'ntb-scatter-point' + (t.type === 'text' ? ' is-text' : '') + (clipped ? ' is-clip' : '');
        const grid = [
          ['Lightness L', (t.l * 100).toFixed(1) + '%'],
          ['Chroma C', t.c.toFixed(3)],
          ['Hue H', Math.round(t.h) + '\u00b0'],
        ];
        return `<button type="button" class="${cls}" style="left:${x}%;top:${y}%;background:${t.css}" aria-label="${esc(t.label)}" data-tip-title="${esc(t.label)}" data-tip-swatch="${esc(t.css)}" data-tip-grid="${esc(JSON.stringify(grid))}" data-tip-verdict="${clipped ? 'Gamut clipped.' : 'Within sRGB gamut.'}" data-tip-advice="Radius is chroma, height is lightness."></button>`;
      })
      .join('');
  }

  const matrix = $('sc-matrix');
  if (matrix) {
    const backgrounds = all.filter((t) => t.type === 'surface' || t.key.includes('fill'));
    const foregrounds = all.filter((t) => t.type === 'text' || t.key.includes('content'));
    const headerTip = (t) =>
      esc(JSON.stringify([['Token', t.key], ['Lightness L', t.l.toFixed(3)], ['Chroma C', t.c.toFixed(3)]]));
    let table = `<thead><tr><th scope="col" class="ntb-matrix-corner">BG / FG</th>${foregrounds
      .map(
        (f) =>
          `<th scope="col" tabindex="0" data-tip-title="${esc(f.label)}" data-tip-swatch="${esc(f.css)}" data-tip-grid="${headerTip(f)}"><span class="ntb-matrix-swatch" style="background:${f.css}"></span>${esc(shortForeground(f.label))}</th>`,
      )
      .join('')}</tr></thead><tbody>`;
    backgrounds.forEach((bg) => {
      table += `<tr><th scope="row" tabindex="0" data-tip-title="${esc(bg.label)}" data-tip-swatch="${esc(bg.css)}" data-tip-grid="${headerTip(bg)}"><span class="ntb-matrix-swatch" style="background:${bg.css}"></span>${esc(bg.label)}</th>`;
      foregrounds.forEach((fg) => {
        const ratio = getContrastRatio(bg.css, fg.css);
        const gradeKey = ratio >= 7 ? 'aaa' : ratio >= 4.5 ? 'aa' : 'fail';
        const gradeWord = gradeKey === 'aaa' ? 'AAA' : gradeKey === 'aa' ? 'AA' : 'Fail';
        const verdict =
          gradeKey === 'aaa'
            ? 'Passes AAA — strongest grade.'
            : gradeKey === 'aa'
              ? 'Passes AA for body text.'
              : 'Fails AA — below 4.5:1.';
        const advice =
          gradeKey === 'fail'
            ? 'Darken text or lighten surface until >= 4.5:1.'
            : gradeKey === 'aa'
              ? 'Fine for body text; 7:1 earns AAA.'
              : 'Great for small or dense text.';
        const grid = [
          ['Contrast ratio', ratio.toFixed(2) + ':1'],
          ['Background', bg.label],
          ['Text colour', fg.label],
        ];
        table += `<td><button type="button" class="ntb-matrix-cell is-${gradeKey}" aria-label="${esc(bg.label)} with ${esc(shortForeground(fg.label))}: ${gradeWord}" data-tip-title="${esc(bg.label)} + ${esc(shortForeground(fg.label))}" data-tip-swatch="${esc(fg.css)}" data-tip-grid="${esc(JSON.stringify(grid))}" data-tip-verdict="${esc(verdict)}" data-tip-advice="${esc(advice)}">${gradeWord}</button></td>`;
      });
      table += '</tr>';
    });
    matrix.innerHTML = table + '</tbody>';
  }

  const staircase = $('sc-staircase');
  if (staircase) {
    const surfaces = all.filter((t) => t.type === 'surface').sort((a, b) => b.l - a.l);
    staircase.innerHTML = surfaces
      .map((s, i) => {
        const grid = [
          ['Lightness L', s.l.toFixed(3)],
          ['Token', s.label],
        ];
        return `<button type="button" class="ntb-stair-step" style="height:${clamp(s.l, 0.05, 1) * 100}%;background:${s.css}" aria-label="Step ${i + 1}: ${esc(s.label)}" data-tip-title="Step ${i + 1} — ${esc(s.label)}" data-tip-swatch="${esc(s.css)}" data-tip-grid="${esc(JSON.stringify(grid))}" data-tip-verdict="Lightness L ${s.l.toFixed(3)}"><span>${i + 1}</span></button>`;
      })
      .join('');
  }
}

export function renderSiteTokensMarkup(classifiedTokens, siteTokens, siteMeta, options = {}) {
  const {
    searchQuery = '',
    categoryFilter = 'ALL',
    activeSiteTokenKey = null,
    readoutFormat = 'oklch',
    collapsedGroups = new Set(),
    // Keys whose compact row has its secondary controls drawer open.
    expandedTokens = new Set(),
  } = options;

  const q = searchQuery.trim().toLowerCase();
  const customCats = (siteMeta && siteMeta.customCategories) || [];
  const allCats = [...ALL_DEFAULT_CATEGORIES, ...customCats.filter((c) => !ALL_DEFAULT_CATEGORIES.includes(c))];
  const lockedSet = new Set((siteMeta && siteMeta.locked) || []);
  const pins = (siteMeta && siteMeta.pins) || {};
  const links = (siteMeta && siteMeta.links) || {};
  const manual = (siteMeta && siteMeta.manualOverrides) || {};

  const filtered = (classifiedTokens || []).filter((t) => {
    if (categoryFilter !== 'ALL' && t.category !== categoryFilter) return false;
    if (!q) return true;
    return (
      t.key.toLowerCase().includes(q) ||
      (t.nickname || '').toLowerCase().includes(q) ||
      t.category.toLowerCase().includes(q) ||
      (t.usedOn || []).some((u) => u.includes(q))
    );
  });

  if (!classifiedTokens || classifiedTokens.length === 0) {
    return `<div class="cs-empty-notice">
      <strong>No colours found on this page.</strong>
      <p>The page may still be loading, or it renders its colours inside a closed Shadow DOM. Rescan the tab, or open the page itself in a normal tab.</p>
    </div>`;
  }

  if (!filtered.length) {
    return `<div class="cs-empty-notice"><p>No tokens match your current filter or search.</p></div>`;
  }

  const roleOptions = (selectedPin) =>
    `<option value="">Auto (${esc(selectedPin || 'cat')})</option>` +
    TOKENS.map((rt) => `<option value="${esc(rt.key)}"${selectedPin === rt.key ? ' selected' : ''}>Pin: ${esc(rt.label)}</option>`).join('');

  const categoryOptions = (selectedCat) =>
    allCats.map((c) => `<option value="${esc(c)}"${selectedCat === c ? ' selected' : ''}>${esc(c)}</option>`).join('') +
    `<option value="__NEW_CATEGORY__">+ New category...</option>`;

  const linkTargetList = (classifiedTokens || []).slice(0, 120);
  const siteLinkOptions = (key, linkInfo) => {
    const val =
      linkInfo && linkInfo.mode === 'link' && linkInfo.source
        ? 'link:' + linkInfo.source
        : linkInfo && linkInfo.mode
          ? linkInfo.mode
          : 'auto';
    let html = [
      ['auto', 'Link: Auto'],
      ['none', 'None'],
      ['transparent', 'Transparent'],
    ]
      .map(([v, label]) => `<option value="${v}"${val === v ? ' selected' : ''}>${label}</option>`)
      .join('');
    html += linkTargetList
      .filter((other) => other.key !== key)
      .map((other) => {
        const label = other.nickname ? `${other.nickname} (${other.key})` : other.key;
        return `<option value="link:${esc(other.key)}"${val === 'link:' + other.key ? ' selected' : ''}>→ ${esc(label)}</option>`;
      })
      .join('');
    return html;
  };

  // Group filtered tokens by category
  const byCat = new Map();
  for (const cat of allCats) byCat.set(cat, []);
  for (const t of filtered) {
    const cat = t.category || 'Uncategorized';
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat).push(t);
  }

  const forceExpand = Boolean(q || categoryFilter !== 'ALL');
  const sections = [];

  for (const [cat, items] of byCat.entries()) {
    if (!items.length) continue;
    const isCollapsed = !forceExpand && collapsedGroups.has(cat);
    const lockedCount = items.filter((t) => lockedSet.has(t.key)).length;
    const allLocked = lockedCount === items.length;
    const someLocked = lockedCount > 0 && lockedCount < items.length;
    const lockLabel = allLocked ? 'Locked' : someLocked ? `${lockedCount}/${items.length}` : 'Lock';

    const cardsHtml = isCollapsed
      ? ''
      : items
          .map((t) => {
            const val = siteTokens[t.key] || t.computedValue || t.rawValue;
            const ok = parseAnyColor(val) || t.originalOklch;
            const formattedVal = ok ? formatOklchAs(ok, readoutFormat) : val;
            const swatchBg =
              t.formatKind === 'rgb-channels'
                ? `rgb(${val})`
                : t.formatKind === 'hsl-channels'
                  ? `hsl(${val})`
                  : val;
            const isLocked = lockedSet.has(t.key);
            const isActive = activeSiteTokenKey === t.key;
            const isManual = Boolean(manual[t.key]);
            const pin = pins[t.key] || '';
            const linkInfo = links[t.key];
            const linkBadge =
              linkInfo && linkInfo.mode === 'link'
                ? `Linked → ${linkInfo.source}`
                : linkInfo && linkInfo.mode !== 'auto'
                  ? linkInfo.mode
                  : t.aliasTarget
                    ? `var → ${t.aliasTarget}`
                    : '';
            const alphaBadge =
              t.originalOklch && t.originalOklch.a < 0.999 ? `α ${Math.round(t.originalOklch.a * 100)}%` : '';
            // Origin badge: an authored CSS variable, a hardcoded stylesheet
            // colour, or a browser/plain-HTML default.
            const sourceBadge = t.sourceType === 'hardcoded' ? 'CSS' : t.sourceType === 'base-html' ? 'HTML' : 'VAR';
            const sourceTitle =
              t.sourceType === 'hardcoded'
                ? `Hardcoded colour captured from ${(t.bindings || []).length} declaration(s)`
                : t.sourceType === 'base-html'
                  ? 'Browser default / inherited plain-HTML colour'
                  : 'Authored CSS custom property';
            const bindingsBadge =
              t.bindings && t.bindings.length ? `${t.bindings.length} rule${t.bindings.length === 1 ? '' : 's'}` : '';

            // Compact one-line row by default; the heavier controls live in a
            // drawer that only exists while this key is expanded.
            const isExpanded = expandedTokens.has(t.key);
            const displayName = t.nickname || t.key;
            return `<div class="cs-site-token ${isActive ? 'is-active' : ''} ${isLocked ? 'is-locked' : ''} ${isExpanded ? 'is-expanded' : ''}" data-site-token="${esc(t.key)}">
              <div class="cs-st-row">
                <button type="button" class="cs-st-swatch" data-st-act="edit" data-key="${esc(t.key)}" style="background:${esc(swatchBg)}" title="Edit ${esc(t.key)} in Colour Editor" aria-label="Edit ${esc(t.key)}"></button>
                <button type="button" class="cs-st-name" data-st-act="edit" data-key="${esc(t.key)}" title="${esc(t.key)}">
                  <span class="cs-st-name-text">${esc(displayName)}</span>
                </button>
                <span class="cs-st-val" data-st-act="cycle-fmt" title="Click to switch OKLCH / HEX / RGB / HSL">${esc(formattedVal)}</span>
                ${isManual ? `<span class="ntb-badge" data-tone="ready">manual</span>` : ''}
                <button type="button" class="ntb-token-lock" data-st-act="lock" data-key="${esc(t.key)}" aria-pressed="${isLocked}">${isLocked ? 'ON' : 'OFF'}</button>
                <button type="button" class="cs-st-expand" data-expand-token="${esc(t.key)}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Hide' : 'Show'} details for ${esc(t.key)}" title="Details">${isExpanded ? '\u25be' : '\u25b8'}</button>
              </div>
              ${isExpanded ? `<div class="cs-st-drawer">
                <input type="text" class="cs-st-nick" data-st-nick="${esc(t.key)}" value="${esc(t.nickname || '')}" placeholder="Add nickname..." aria-label="Nickname for ${esc(t.key)}">
                <code class="cs-st-var" title="${esc(t.key)}">${esc(t.key)}</code>
                <div class="cs-st-controls">
                  <select class="cs-st-select" data-st-cat="${esc(t.key)}" aria-label="Category for ${esc(t.key)}">${categoryOptions(t.category)}</select>
                  <select class="cs-st-select" data-st-pin="${esc(t.key)}" aria-label="Role pin for ${esc(t.key)}">${roleOptions(pin)}</select>
                  <select class="cs-st-select" data-st-link="${esc(t.key)}" aria-label="Link ${esc(t.key)}">${siteLinkOptions(t.key, linkInfo)}</select>
                </div>
                <div class="cs-st-badges">
                  <span class="ntb-badge" data-source="${esc(t.sourceType || 'var')}" title="${esc(sourceTitle)}">${esc(sourceBadge)}</span>
                  ${bindingsBadge ? `<span class="ntb-badge">${esc(bindingsBadge)}</span>` : ''}
                  ${t.formatKind !== 'color' ? `<span class="ntb-badge">${esc(t.formatKind)}</span>` : ''}
                  ${alphaBadge ? `<span class="ntb-badge">${esc(alphaBadge)}</span>` : ''}
                  ${linkBadge ? `<span class="ntb-badge">${esc(linkBadge)}</span>` : ''}
                </div>
                <div class="cs-st-actions">
                  <button type="button" class="ntb-ctl cs-st-map" data-st-act="map" data-key="${esc(t.key)}" title="Highlight all elements using this token on the page">Highlight on page</button>
                  ${isManual ? `<button type="button" class="ntb-ctl" data-st-act="reset-manual" data-key="${esc(t.key)}" title="Drop the manual override and return to the scanned colour">Reset manual</button>` : ''}
                </div>
              </div>` : ''}
            </div>`;
          })
          .join('');

    sections.push(`<section class="cs-st-group" data-st-group="${esc(cat)}">
      <div class="cs-st-group-head">
        <button type="button" class="cs-st-group-toggle" data-st-toggle-group="${esc(cat)}" aria-expanded="${!isCollapsed}">
          <span class="cs-st-caret">${isCollapsed ? '▸' : '▾'}</span>
          <span>${esc(cat)}</span>
          <span class="cs-st-group-count">(${items.length})</span>
        </button>
        <button type="button" class="ntb-group-lock-btn${allLocked ? ' is-locked' : someLocked ? ' is-partial' : ''}" data-st-group-lock="${esc(cat)}" aria-pressed="${allLocked ? 'true' : someLocked ? 'mixed' : 'false'}">${lockLabel}</button>
      </div>
      ${isCollapsed ? '' : `<div class="cs-st-group-body">${cardsHtml}</div>`}
    </section>`);
  }

  return sections.join('');
}

export function renderCanonicalTokensMarkup(state) {
  const linkModeFor = (k) => (state.tokenLinks[k] && state.tokenLinks[k].mode ? state.tokenLinks[k].mode : 'auto');
  const tokens = [...TOKENS];
  if (state.sortMode === 'focus') {
    tokens.sort((a, b) => (state.lockedTokens.has(a.key) ? 1 : 0) - (state.lockedTokens.has(b.key) ? 1 : 0));
  }

  const groupStats = (group) => {
    const keys = TOKENS.filter((t) => t.group === group).map((t) => t.key);
    const lockedCount = keys.filter((k) => state.lockedTokens.has(k)).length;
    return {
      keys,
      total: keys.length,
      lockedCount,
      all: lockedCount === keys.length,
      some: lockedCount > 0 && lockedCount < keys.length,
    };
  };

  const linkOptions = (key) => {
    const link = state.tokenLinks[key];
    const value = link && link.mode === 'link' ? 'link:' + link.source : linkModeFor(key);
    let html = [
      ['auto', 'Auto'],
      ['none', 'None'],
      ['transparent', 'Transparent'],
    ]
      .map(([v, label]) => `<option value="${v}"${value === v ? ' selected' : ''}>${label}</option>`)
      .join('');
    html += TOKENS.filter((t) => t.key !== key)
      .map((t) => `<option value="link:${t.key}"${value === 'link:' + t.key ? ' selected' : ''}>Link: ${esc(t.label)}</option>`)
      .join('');
    return html;
  };

  const rows = [];
  let lastGroup = null;
  tokens.forEach((t) => {
    if (state.sortMode === 'default' && t.group && t.group !== lastGroup) {
      const gst = groupStats(t.group);
      const gLabel = gst.all ? 'Locked' : gst.some ? `${gst.lockedCount}/${gst.total}` : 'Lock';
      rows.push(
        `<li class="ntb-token-group"><span>${esc(t.group)}</span><button type="button" class="ntb-group-lock-btn${gst.all ? ' is-locked' : gst.some ? ' is-partial' : ''}" data-lock-group-head="${esc(t.group)}" aria-pressed="${gst.all ? 'true' : gst.some ? 'mixed' : 'false'}">${gLabel}</button></li>`,
      );
      lastGroup = t.group;
    }
    const value = state.themeState[t.key] || '';
    const locked = state.lockedTokens.has(t.key);
    const active = state.activeTokenKey === t.key && state.editorTargetType === 'canonical';
    const link = state.tokenLinks[t.key];
    const mode = linkModeFor(t.key);
    const parts = [];
    let cls = '';
    if (mode === 'link' && link && link.source) {
      parts.push('\u2192 ' + (TOKEN_MAP[link.source] ? TOKEN_MAP[link.source].label : link.source));
      cls = 'is-linked';
    } else if (mode === 'none') {
      parts.push('none');
      cls = 'is-none';
    } else if (mode === 'transparent') {
      parts.push('transparent');
      cls = 'is-transparent';
    }
    if (locked) {
      parts.push('locked');
      if (!cls) cls = 'is-locked';
    }
    rows.push(`<li class="ntb-token ${active ? 'is-active' : ''} ${locked ? 'is-locked' : ''}" data-key="${t.key}">
      <div class="ntb-token-swatch" draggable="true" data-color="${esc(value)}" style="background:${esc(value)}"></div>
      <button type="button" class="ntb-token-main" data-select="${t.key}"${active ? ' aria-current="true"' : ''}><span class="ntb-token-label">${esc(t.label)}</span><span class="ntb-token-key">${t.key}</span></button>
      <select class="ntb-token-link" data-link="${t.key}" aria-label="Source for ${esc(t.label)}">${linkOptions(t.key)}</select>
      <span class="ntb-token-state ${cls}">${esc(parts.join(' \u00b7 '))}</span>
      <button type="button" class="ntb-token-lock" data-lock="${t.key}" aria-label="${locked ? 'Unlock' : 'Lock'} ${esc(t.label)}">${locked ? 'ON' : 'OFF'}</button>
    </li>`);
  });

  const groupPills = TOKEN_GROUPS.map((group) => {
    const st = groupStats(group);
    const cls = 'ntb-group-pill' + (st.all ? ' is-locked' : st.some ? ' is-partial' : '');
    const badge = st.all ? ' ON' : st.some ? ` ${st.lockedCount}/${st.total}` : '';
    return `<button type="button" class="${cls}" data-lock-group="${esc(group)}" aria-pressed="${st.all ? 'true' : st.some ? 'mixed' : 'false'}">${esc(group)}<span class="ntb-group-pill-count">${badge}</span></button>`;
  }).join('');

  return { rowsHtml: rows.join(''), groupPillsHtml: groupPills };
}

export function renderLibraryMarkup(store, presets, searchQuery, activeSiteMode) {
  const q = (searchQuery || '').toLowerCase();
  const savedItems = [];

  const byScope = (store && store.themes && store.themes.byScope) || {};
  for (const scopeType of ['path', 'subdomain', 'domain']) {
    const map = byScope[scopeType] || {};
    for (const [scopeKey, modesObj] of Object.entries(map)) {
      for (const mode of ['dark', 'light']) {
        const entry = modesObj && modesObj[mode];
        if (entry) {
          savedItems.push({
            ...entry,
            scopeType,
            scopeKey,
            mode,
            section: mode === 'dark' ? 'Saved · Dark' : 'Saved · Light',
            isSavedScope: true,
          });
        }
      }
    }
  }
  const gMap = (store && store.themes && store.themes.global) || {};
  for (const mode of ['dark', 'light']) {
    if (gMap[mode]) {
      savedItems.push({
        ...gMap[mode],
        scopeType: 'global',
        scopeKey: 'global',
        mode,
        section: mode === 'dark' ? 'Saved · Dark' : 'Saved · Light',
        isSavedScope: true,
      });
    }
  }

  const vaultItems = ((store && store.vault) || []).map((t) => ({
    ...t,
    section: `Vault · ${t.mode === 'light' ? 'Light' : 'Dark'}`,
  }));
  const presetItems = (presets || []).map((t) => ({
    ...t,
    section: `Presets · ${t.mode === 'light' ? 'Light' : 'Dark'}`,
  }));

  const all = [...savedItems, ...vaultItems, ...presetItems].filter((t) => {
    if (!q) return true;
    const hay = `${t.name || ''} ${t.section || ''} ${t.scopeKey || ''} ${t.mode || ''}`.toLowerCase();
    return hay.includes(q);
  });

  const cats = {};
  all.forEach((t) => {
    const c = t.section || 'Uncategorized';
    (cats[c] = cats[c] || []).push(t);
  });

  if (!all.length) return `<div class="cs-lib-empty">No matching themes found.</div>`;

  return Object.keys(cats)
    .map(
      (cat) =>
        `<div class="ntb-category">${esc(cat)}</div>` +
        cats[cat]
          .map((t) => {
            const tokens = t.engineTokens || t.tokens || {};
            const mismatch = activeSiteMode && t.mode && t.mode !== activeSiteMode;
            const scopeTag = t.isSavedScope ? `<span class="cs-scope-tag">${esc(describeScope(t.scopeType, t.scopeKey))}</span>` : '';
            const extraAttr = t.isSavedScope
              ? `data-scope-type="${esc(t.scopeType)}" data-scope-key="${esc(t.scopeKey)}" data-mode="${esc(t.mode)}"`
              : `data-load="${esc(t.id)}"`;
            return `<div class="ntb-theme ${mismatch ? 'is-mode-mismatch' : ''}">
              <div class="ntb-theme-swatches">
                <i style="background:${esc(tokens['--app-bg'] || '#000')}"></i>
                <i style="background:${esc(tokens['--surface-1'] || '#000')}"></i>
                <i style="background:${esc(tokens['--primary-fill'] || '#000')}"></i>
              </div>
              <button type="button" class="ntb-theme-main" ${extraAttr} title="${mismatch ? `Built for ${t.mode} mode (site is ${activeSiteMode})` : 'Apply theme'}">
                <span class="cs-theme-name">${esc(t.name)}</span>
                ${scopeTag}
              </button>
              ${t.isSavedScope ? `<button type="button" class="ntb-ctl cs-extrap-btn" data-extrap-id="${esc(t.id)}" ${extraAttr} title="Extrapolate to another domain">Reuse</button>` : ''}
              ${
                t.isPreset
                  ? ''
                  : `<button type="button" class="ntb-theme-del" data-del="${esc(t.id)}" ${extraAttr} aria-label="Delete ${esc(t.name)}">×</button>`
              }
            </div>`;
          })
          .join(''),
    )
    .join('');
}

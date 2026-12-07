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
import { listThemesGroupedByDomain } from '../shared/storage.js';
import { describeFineTuneOffsets } from '../engine/fine-tune.js';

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
    // false (default): show only colours that paint or carry text, one row per
    // shared colour. true: every scanned token.
    showAll = false,
  } = options;

  const q = searchQuery.trim().toLowerCase();
  // Primacy filter. Tokens the census found unpainted are hidden, and alias
  // followers (`sameColorAs`) collapse into their leader. Searching lifts it.
  const primacy = !showAll && !q;
  const isPrimary = (t) =>
    !primacy || ((t.paintArea === undefined || t.paintArea > 0 || t.inkHits > 0) && !t.sameColorAs);
  const totalTokens = (classifiedTokens || []).length;
  const hiddenByPrimacy = totalTokens - (classifiedTokens || []).filter(isPrimary).length;
  const primacyNote = showAll
    ? `<p class="cs-primacy-note" style="font-size:12px;margin:4px 0 8px">All ${totalTokens} scanned colours shown. <button type="button" class="ntb-chip" data-site-show-all="0">Painted only</button></p>`
    : primacy && hiddenByPrimacy > 0
      ? `<p class="cs-primacy-note" style="font-size:12px;margin:4px 0 8px">Painted colours only, one row per shared colour: ${totalTokens - hiddenByPrimacy} of ${totalTokens} shown. <button type="button" class="ntb-chip" data-site-show-all="1">Show all ${totalTokens}</button></p>`
      : '';
  const customCats = (siteMeta && siteMeta.customCategories) || [];
  const allCats = [...ALL_DEFAULT_CATEGORIES, ...customCats.filter((c) => !ALL_DEFAULT_CATEGORIES.includes(c))];
  const lockedSet = new Set((siteMeta && siteMeta.locked) || []);
  const pins = (siteMeta && siteMeta.pins) || {};
  const links = (siteMeta && siteMeta.links) || {};
  const manual = (siteMeta && siteMeta.manualOverrides) || {};

  const filtered = (classifiedTokens || []).filter((t) => {
    if (!isPrimary(t)) return false;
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
    return `${primacyNote}<div class="cs-empty-notice"><p>No tokens match your current filter or search.</p></div>`;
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

  return primacyNote + sections.join('');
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

/**
 * Domain-first Library: every saved theme grouped under its domain, with strict
 * Light and Dark sections. Each row carries Use / Off / Edit / Adapt / Dup /
 * Delete, so switching between two themes on the same site is one click and an
 * older theme is never implicitly replaced by a save.
 */
const LIBRARY_PREVIEW_LIMIT = 4;

/** Active theme first, then most recently touched, then A–Z. */
const byActiveThenRecent = (a, b) =>
  Number(Boolean(b.isActive)) - Number(Boolean(a.isActive)) ||
  (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0) ||
  String(a.name).localeCompare(String(b.name));

export function renderLibraryMarkup(store, presets, options = {}) {
  const {
    query = '',
    activeSiteMode = 'dark',
    currentDomain = '',
    filter = 'all',
    collapsed = new Set(),
    expandedSections = new Set(),
    expandedRows = new Set(),
    trash = false,
  } = options;

  if (trash) return renderTrashMarkup(store);

  const q = String(query || '').toLowerCase();
  const groups = listThemesGroupedByDomain(store, query).map((g) => ({ ...g }));
  // The current website is pinned to the top; the rest stay alphabetical with
  // `Global themes` last (the grouping helper already orders them that way).
  if (currentDomain) {
    const idx = groups.findIndex((g) => g.domainKey === currentDomain);
    if (idx > 0) groups.unshift(...groups.splice(idx, 1));
  }

  const showLight = filter !== 'dark';
  const showDark = filter !== 'light';

  const visibleGroups = groups.filter((g) => {
    if (filter === 'all') return true;
    return filter === 'light' ? g.lightThemes.length > 0 : g.darkThemes.length > 0;
  });

  const presetItems = (presets || []).filter(
    (p) => !q || `${p.name || ''} preset ${p.mode || ''}`.toLowerCase().includes(q),
  );

  if (!visibleGroups.length && !presetItems.length) {
    return `<div class="cs-lib-empty">No matching themes. Clear the search, or save a theme first.</div>`;
  }

  const scopeChip = (theme) =>
    theme.scopeType === 'domain'
      ? 'Whole domain'
      : theme.scopeType === 'subdomain'
        ? 'Subdomain'
        : theme.scopeType === 'path'
          ? 'Path'
          : 'Global';

  // One primary action stays on the row; the rest live behind a ⋯ toggle so a
  // site with 20 themes reads as a list instead of a wall of buttons.
  const renderRow = (theme) => {
    const tokens = theme.engineTokens || {};
    const mismatch = activeSiteMode && theme.mode && theme.mode !== activeSiteMode;
    const title = mismatch
      ? `Saved for ${theme.mode} mode (the site is ${activeSiteMode})`
      : theme.isActive
        ? 'This theme is active'
        : 'Make this the active theme';
    const adapted =
      theme.adaptedFrom && theme.adaptedFrom.themeName
        ? `<span class="cs-lib-tag" title="Adapted from ${esc(theme.adaptedFrom.themeName)}">Adapted</span>`
        : '';
    const toolsOpen = expandedRows.has(theme.id);
    return `<div class="cs-lib-theme${theme.isActive ? ' is-active' : ''}${mismatch ? ' is-mode-mismatch' : ''}${toolsOpen ? ' is-tools-open' : ''}" data-theme-id="${esc(theme.id)}">
      <div class="cs-lib-row">
        <span class="cs-lib-strip" aria-hidden="true">
          <i style="background:${esc(tokens['--app-bg'] || '#101012')}"></i>
          <i style="background:${esc(tokens['--surface-1'] || '#1c1c1f')}"></i>
          <i style="background:${esc(tokens['--primary-fill'] || '#0071e3')}"></i>
        </span>
        <span class="cs-lib-theme-body">
          <span class="cs-lib-theme-name">${esc(theme.name)}${theme.isActive ? ' <span class="cs-lib-active">Active</span>' : ''}</span>
          <span class="cs-lib-theme-meta">${esc(scopeChip(theme))}${theme.revision > 1 ? ` \u00b7 rev ${theme.revision}` : ''}${theme.fineTuneLayers && theme.fineTuneLayers.length ? ` \u00b7 ${theme.fineTuneLayers.length} adjust` : ''}</span>
        </span>
        ${adapted}
        <span class="cs-lib-actions">
          ${
            theme.isActive
              ? `<button type="button" class="ntb-ctl cs-lib-btn is-on" data-lib-off="1" data-scope-type="${esc(theme.scopeType)}" data-scope-key="${esc(theme.scopeKey)}" data-mode="${esc(theme.mode)}" title="Turn this theme off for these pages without deleting it">Off</button>`
              : `<button type="button" class="ntb-ctl cs-lib-btn" data-lib-use="${esc(theme.id)}" title="${esc(title)}">Use</button>`
          }
          <button type="button" class="ntb-ctl cs-lib-btn cs-lib-more" data-lib-more="${esc(theme.id)}" aria-expanded="${toolsOpen}" aria-label="${toolsOpen ? 'Hide' : 'Show'} actions for ${esc(theme.name)}" title="More actions">\u22ef</button>
        </span>
      </div>
      <div class="cs-lib-tools"${toolsOpen ? '' : ' hidden'}>
        <button type="button" class="ntb-ctl cs-lib-btn" data-lib-edit="${esc(theme.id)}" title="Load this theme into the studio">Edit</button>
        <button type="button" class="ntb-ctl cs-lib-btn" data-lib-adapt="${esc(theme.id)}" title="Copy this theme onto another domain without overwriting anything there">Adapt</button>
        <button type="button" class="ntb-ctl cs-lib-btn" data-lib-dup="${esc(theme.id)}" title="Duplicate in the same scope">Duplicate</button>
        <button type="button" class="ntb-ctl cs-lib-btn cs-lib-del" data-lib-del="${esc(theme.id)}" title="Move to Trash; restore it from the Trash pill">Move to Trash</button>
      </div>
    </div>`;
  };

  const renderSection = (group, mode) => {
    const all = (mode === 'light' ? group.lightThemes : group.darkThemes).slice().sort(byActiveThenRecent);
    if (!all.length) return '';
    const sectionKey = `${group.domainKey}::${mode}`;
    // A search always shows every hit; otherwise long sections start as a short
    // preview with the active theme pinned to the top.
    const expanded = Boolean(q) || expandedSections.has(sectionKey) || all.length <= LIBRARY_PREVIEW_LIMIT;
    const shown = expanded ? all : all.slice(0, LIBRARY_PREVIEW_LIMIT);
    const hiddenCount = all.length - shown.length;
    const toggle =
      all.length > LIBRARY_PREVIEW_LIMIT
        ? `<button type="button" class="cs-lib-showmore" data-lib-show-more="${esc(sectionKey)}" aria-expanded="${expanded}">${
            hiddenCount > 0 ? `Show all ${all.length}` : 'Show less'
          }</button>`
        : '';
    return `<section class="cs-lib-section" data-lib-section="${mode}">
      <h4 class="cs-lib-section-head">
        <span class="cs-lib-section-icon" aria-hidden="true">${mode === 'light' ? '\u2600' : '\u263e'}</span>
        <span>${mode === 'light' ? 'Light Mode' : 'Dark Mode'}</span>
        <span class="cs-lib-section-count">${shown.length}${hiddenCount > 0 ? `/${all.length}` : ''}</span>
      </h4>
      <div class="cs-lib-themes">${shown.map(renderRow).join('')}</div>
      ${toggle}
    </section>`;
  };

  const groupCards = visibleGroups
    .map((group) => {
      const isCurrent = Boolean(currentDomain) && group.domainKey === currentDomain;
      // A search opens every matching domain, so hits are never hidden behind a
      // collapsed caret.
      const isCollapsed = !q && collapsed.has(group.domainKey);
      // The mode the site is in right now leads; the other follows.
      const leadMode = activeSiteMode === 'light' ? 'light' : 'dark';
      const sectionFor = (m) =>
        (m === 'light' ? showLight : showDark) ? renderSection(group, m) : '';
      const body = sectionFor(leadMode) + sectionFor(leadMode === 'light' ? 'dark' : 'light');
      // A collapsed card still says which theme is applied, so 20 domains never
      // hide the one answer that matters.
      const activeNames = [...(group.activeDarkIds || []), ...(group.activeLightIds || [])]
        .map((id) => (store && store.themesById ? store.themesById[id] : null))
        .filter(Boolean)
        .map((t) => t.name);
      const activeTag = activeNames.length
        ? `<span class="cs-lib-on" title="Active on this domain">\u25cf ${esc(activeNames[0])}${
            activeNames.length > 1 ? ` +${activeNames.length - 1}` : ''
          }</span>`
        : '';
      return `<div class="cs-lib-group${isCurrent ? ' is-current' : ''}" data-lib-domain="${esc(group.domainKey)}">
        <button type="button" class="cs-lib-group-head" data-lib-toggle-domain="${esc(group.domainKey)}" aria-expanded="${!isCollapsed}">
          <span class="cs-lib-caret" aria-hidden="true">${isCollapsed ? '\u25b8' : '\u25be'}</span>
          <span class="cs-lib-group-lines">
            <span class="cs-lib-group-title">
              <span class="cs-lib-domain">${esc(group.label)}</span>
              ${isCurrent ? '<span class="cs-lib-current">Current site</span>' : ''}
            </span>
            <span class="cs-lib-group-meta">
              ${activeTag}
              <span class="cs-lib-counts">${group.lightThemes.length} Light \u00b7 ${group.darkThemes.length} Dark</span>
            </span>
          </span>
        </button>
        ${isCollapsed ? '' : `<div class="cs-lib-group-body">${body}</div>`}
      </div>`;
    })
    .join('');

  const presetsCard = presetItems.length
    ? `<details class="cs-lib-presets">
        <summary class="cs-lib-group-head">
          <span class="cs-lib-caret" aria-hidden="true">\u25be</span>
          <span class="cs-lib-domain">Built-in Presets</span>
          <span class="cs-lib-counts">${presetItems.length}</span>
        </summary>
        <div class="cs-lib-presets-body">
          ${presetItems
            .map((p) => {
              const tk = p.engineTokens || p.tokens || {};
              return `<div class="cs-lib-theme">
                <span class="cs-lib-strip" aria-hidden="true">
                  <i style="background:${esc(tk['--app-bg'] || '#101012')}"></i>
                  <i style="background:${esc(tk['--surface-1'] || '#1c1c1f')}"></i>
                  <i style="background:${esc(tk['--primary-fill'] || '#0071e3')}"></i>
                </span>
                <span class="cs-lib-theme-body">
                  <span class="cs-lib-theme-name">${esc(p.name)}</span>
                  <span class="cs-lib-theme-meta">Preset \u00b7 ${esc(p.mode === 'light' ? 'Light' : 'Dark')}</span>
                </span>
                <span class="cs-lib-actions">
                  <button type="button" class="ntb-ctl cs-lib-btn" data-lib-load-preset="${esc(p.id)}">Load</button>
                </span>
              </div>`;
            })
            .join('')}
        </div>
      </details>`
    : '';

  return `${groupCards}${presetsCard}`;
}

/** Trash & snapshots: 1-click Restore, plus Empty Trash. */
export function renderTrashMarkup(store) {
  const items = Array.isArray(store && store.trash) ? store.trash : [];
  if (!items.length) {
    return `<div class="cs-lib-empty">Trash is empty. Deleted themes and pre-update snapshots appear here, ready to restore.</div>`;
  }
  const reasonLabel = {
    deleted: 'Deleted',
    'before-overwrite': 'Before update',
    'before-import': 'Before import',
  };
  return `<div class="cs-lib-trash-head">
      <span class="cs-lib-counts">${items.length} saved version${items.length === 1 ? '' : 's'}</span>
      <button type="button" class="ntb-ctl" data-lib-empty-trash="1">Empty Trash</button>
    </div>
    <div class="cs-lib-trash">
      ${items
        .map((snap) => {
          const theme = snap.theme || {};
          const tokens = theme.engineTokens || {};
          const when = new Date(Number(snap.trashedAt) || Date.now()).toLocaleString();
          return `<div class="cs-lib-theme cs-lib-trash-item">
            <span class="cs-lib-strip" aria-hidden="true">
              <i style="background:${esc(tokens['--app-bg'] || '#101012')}"></i>
              <i style="background:${esc(tokens['--surface-1'] || '#1c1c1f')}"></i>
              <i style="background:${esc(tokens['--primary-fill'] || '#0071e3')}"></i>
            </span>
            <span class="cs-lib-theme-body">
              <span class="cs-lib-theme-name">${esc(theme.name || 'Untitled theme')}</span>
              <span class="cs-lib-theme-meta">${esc(describeScope(theme.scopeType, theme.scopeKey))} \u00b7 ${esc(theme.mode === 'light' ? 'Light' : 'Dark')} \u00b7 ${esc(when)}</span>
            </span>
            <span class="cs-lib-tag">${esc(reasonLabel[snap.reason] || 'Snapshot')}</span>
            <span class="cs-lib-actions">
              <button type="button" class="ntb-ctl cs-lib-btn" data-lib-restore="${esc(snap.snapshotId)}" title="Restore this version as a theme">Restore</button>
            </span>
          </div>`;
        })
        .join('')}
    </div>`;
}

/**
 * The stacked Fine-Tune adjustment layers, newest last. Each row is three sibling
 * buttons (enable, select, delete) rather than nested buttons so the markup stays
 * valid HTML and every control is independently focusable.
 */
export function renderFineTuneLayersMarkup(layers, activeId, stats) {
  const list = Array.isArray(layers) ? layers : [];
  if (!list.length) {
    return `<p class="cs-ft-empty">No adjustments yet. Eyedrop a colour or pick a range, then move a slider.</p>`;
  }
  return list
    .map((layer, i) => {
      const on = layer.id === activeId;
      const off = layer.enabled === false;
      const count = (stats && stats[layer.id] && stats[layer.id].count) || 0;
      const name = layer.label || `Layer ${i + 1}`;
      return `<div class="cs-ft-layer${on ? ' is-active' : ''}${off ? ' is-off' : ''}" role="listitem">
        <button type="button" class="cs-ft-layer-toggle" data-ft-toggle="${esc(layer.id)}" aria-pressed="${!off}" title="${off ? 'Enable' : 'Disable'} this adjustment">${off ? 'Off' : 'On'}</button>
        <button type="button" class="cs-ft-layer-main" data-ft-layer="${esc(layer.id)}" aria-current="${on ? 'true' : 'false'}">
          <span class="cs-ft-layer-name">${esc(name)}</span>
          <span class="cs-ft-layer-meta">${esc(describeFineTuneOffsets(layer))}${count ? ` \u00b7 ${count} token${count === 1 ? '' : 's'}` : ''}</span>
        </button>
        <button type="button" class="cs-ft-layer-del" data-ft-del="${esc(layer.id)}" aria-label="Delete ${esc(name)}">\u00d7</button>
      </div>`;
    })
    .join('');
}

/**
 * Cluster chips: neutrals dark -> light, then the hue wheel. The OKLCH numbers ride
 * on data attributes so a click needs no lookup table.
 */
export function renderFineTuneClustersMarkup(clusters) {
  const list = Array.isArray(clusters) ? clusters : [];
  if (!list.length) {
    return `<p class="cs-ft-empty">No painted colours yet \u2014 rescan the page first.</p>`;
  }
  return list
    .map(
      (c) =>
        `<button type="button" class="cs-ft-cluster${c.isNeutral ? ' is-neutral' : ''}" data-ft-cluster="${esc(
          c.id,
        )}" data-hex="${esc(c.hex)}" data-l="${c.oklch.l}" data-c="${c.oklch.c}" data-h="${c.oklch.h}" title="${esc(
          c.hex,
        )} \u00b7 ${c.count} token${c.count === 1 ? '' : 's'}"><i style="background:${esc(c.css)}"></i><span>${c.count}</span></button>`,
    )
    .join('');
}

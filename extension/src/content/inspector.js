/**
 * @file inspector.js
 * Responsibility: Isolated Shadow DOM Hover Inspector overlay and Token Usage
 * Map highlighter. Allows hovering over any page element to see its styling
 * CSS color custom properties, clicking to lock & highlight every element on
 * the page sharing a token, and focusing that token in the Studio UI.
 *
 * Public contract:
 * - Exposes `window.__ChromaInspector`:
 *   - `enable(context)` / `disable()` / `isEnabled()`
 *   - `updateContext({ tokens, siteMeta, currentValues })`
 *   - `highlightTokenUsage(tokenKey)` -> number (count of highlighted elements)
 *   - `clearUsageHighlights()`
 *
 * Design notes:
 * - Resolves authored CSS variables *and* synthesized page tokens (hardcoded
 *   stylesheet colours, browser/plain-HTML defaults) through their captured
 *   `bindings`, so hovering works identically on a plain HTML blog.
 * - All overlay UI lives inside a closed/open Shadow Root on `#chroma-inspector-host`
 *   with `pointer-events: none` on the hover box and `pointer-events: auto` only
 *   on the interactive locked HUD card, preventing interference with `elementFromPoint`.
 * - Usage map highlighting renders lightweight fixed overlay boxes via one SVG/div
 *   layer inside `#chroma-inspector-host` rather than mutating page element classes
 *   or inline styles.
 */

(function () {
  'use strict';

  if (window.__ChromaInspector) return;

  const HOST_ID = 'chroma-inspector-host';
  const MSG_PICKED = 'INSPECTOR_TOKEN_PICKED';
  const MSG_COLOR_PICKED = 'CS_INSPECTOR_COLOR_PICKED';
  const MSG_CLOSED = 'INSPECTOR_CLOSED';

  const COLOR_PROPS = [
    'color',
    'background',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'outline-color',
    'fill',
    'stroke',
    'caret-color',
    'accent-color',
    'text-decoration-color',
    'box-shadow',
  ];

  let active = false;
  let locked = false;
  let lockedElement = null;
  let selectedTokenKey = null;
  let selectedColorHex = null;
  let hostEl = null;
  let shadowRoot = null;
  let hoverBoxEl = null;
  let usageLayerEl = null;
  let hudEl = null;

  let ctx = {
    tokens: [],
    tokenMap: new Map(),
    siteMeta: { nicknames: {}, categories: {}, links: {} },
    currentValues: {},
  };

  function ensureHost() {
    if (hostEl && hostEl.isConnected && shadowRoot) return;
    hostEl = document.getElementById(HOST_ID);
    if (!hostEl) {
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      hostEl.setAttribute('data-chroma-inspector', 'true');
      hostEl.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;pointer-events:none;margin:0;padding:0;';
      (document.documentElement || document.body).appendChild(hostEl);
    }
    shadowRoot = hostEl.shadowRoot || hostEl.attachShadow({ mode: 'open' });
    shadowRoot.innerHTML = `
      <style>
        :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
        .hover-box {
          position: fixed; pointer-events: none; box-sizing: border-box;
          border: 2px solid #0a84ff; border-radius: 4px;
          background: rgba(10, 132, 255, 0.10);
          box-shadow: 0 0 0 1px rgba(255,255,255,0.4);
          transition: top 50ms ease, left 50ms ease, width 50ms ease, height 50ms ease;
          display: none;
        }
        .usage-layer { position: fixed; inset: 0; pointer-events: none; }
        .usage-box {
          position: fixed; box-sizing: border-box; pointer-events: none;
          border: 1.5px dashed #ff375f; border-radius: 3px;
          background: rgba(255, 55, 95, 0.12);
        }
        .hud {
          position: fixed; pointer-events: none; width: 300px; max-width: calc(100vw - 24px);
          background: rgba(28, 28, 31, 0.92);
          backdrop-filter: blur(18px) saturate(1.6);
          -webkit-backdrop-filter: blur(18px) saturate(1.6);
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 14px; padding: 10px 12px;
          color: #f5f5f7; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
          font-size: 12px; line-height: 1.4; display: none;
        }
        .hud.is-locked { pointer-events: auto; border-color: rgba(10, 132, 255, 0.65); }
        .hud-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
        .hud-el { font-family: ui-monospace, Menlo, monospace; font-size: 11px; color: #2997ff; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .hud-badge { font-size: 10px; padding: 2px 7px; border-radius: 999px; background: rgba(255, 55, 95, 0.22); color: #ff8099; border: 1px solid rgba(255, 55, 95, 0.45); white-space: nowrap; }
        .hud-hint { font-size: 10px; color: #97979d; margin-bottom: 6px; }
        .hud-colors { display: flex; gap: 6px; margin-bottom: 8px; }
        .color-chip {
          flex: 1 1 0; min-width: 0; display: flex; align-items: center; gap: 5px;
          padding: 5px 6px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.14);
          background: rgba(255,255,255,0.06); color: #f5f5f7; font: inherit; font-size: 10px;
          cursor: pointer; text-align: left;
        }
        .color-chip:hover { background: rgba(255,255,255,0.14); }
        .color-chip.is-selected { border-color: #0a84ff; background: rgba(10, 132, 255, 0.22); }
        .color-chip i { width: 14px; height: 14px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.25); flex: 0 0 auto; }
        .color-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .hud-list { display: flex; flex-direction: column; gap: 5px; max-height: 220px; overflow-y: auto; }
        .hud-row {
          display: flex; align-items: center; gap: 8px; width: 100%;
          padding: 6px 7px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);
          background: rgba(255,255,255,0.05); color: #f5f5f7; text-align: left; cursor: pointer;
          font: inherit;
        }
        .hud-row:hover { background: rgba(255,255,255,0.11); }
        .hud-row.is-selected { border-color: #0a84ff; background: rgba(10, 132, 255, 0.18); }
        .swatch { width: 18px; height: 18px; border-radius: 5px; border: 1px solid rgba(255,255,255,0.22); flex: 0 0 auto; }
        .meta { flex: 1; min-width: 0; }
        .name { font-size: 11px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .sub { font-family: ui-monospace, Menlo, monospace; font-size: 10px; color: #b0b0b5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .cat { font-size: 9px; padding: 1px 6px; border-radius: 999px; background: rgba(255,255,255,0.09); color: #d4d4d8; flex: 0 0 auto; }
        .hud-actions { display: flex; gap: 6px; margin-top: 8px; }
        .hud-btn {
          flex: 1; padding: 5px 8px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.14);
          background: rgba(255,255,255,0.08); color: #f5f5f7; font-size: 11px; font-weight: 600; cursor: pointer;
        }
        .hud-btn:hover { background: rgba(255,255,255,0.16); }
        .hud-btn.primary { background: #0071e3; border-color: #0071e3; }
        .empty { font-size: 11px; color: #97979d; padding: 4px 0; }
      </style>
      <div class="usage-layer"></div>
      <div class="hover-box"></div>
      <div class="hud" role="dialog" aria-label="Token inspector"></div>
    `;
    usageLayerEl = shadowRoot.querySelector('.usage-layer');
    hoverBoxEl = shadowRoot.querySelector('.hover-box');
    hudEl = shadowRoot.querySelector('.hud');
  }

  function extractVarRefs(val) {
    const out = [];
    const re = /var\(\s*(--[\w-]+)/g;
    let m;
    while ((m = re.exec(val)) !== null) out.push(m[1]);
    return out;
  }

  function elementTokens(el) {
    if (!el || el.nodeType !== 1) return [];
    const found = new Map(); // varKey -> Set(props)

    const addRef = (key, prop) => {
      if (!ctx.tokenMap.has(key)) return;
      if (!found.has(key)) found.set(key, new Set());
      found.get(key).add(prop);
    };

    // 1. Inline styles on element
    if (el.style) {
      for (const prop of COLOR_PROPS) {
        const val = el.style.getPropertyValue(prop);
        if (val && val.includes('var(--')) {
          extractVarRefs(val).forEach((k) => addRef(k, prop));
        }
      }
    }

    // 2. Same-origin matched CSS rules
    const sheets = Array.from(document.styleSheets || []);
    for (const sheet of sheets) {
      if (sheet.ownerNode && (sheet.ownerNode.id === 'chroma-studio-override' || sheet.ownerNode.id === 'chroma-studio-bindings')) continue;
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        continue;
      }
      if (!rules) continue;
      scanRulesForElement(rules, el, addRef);
    }

    // 2b. Synthesized page tokens whose captured declaration matches this element.
    // This is what makes the inspector work on pages with zero CSS variables.
    if (ctx.tokens.length > 0) {
      for (const tok of ctx.tokens) {
        if (!tok.bindings || !tok.bindings.length) continue;
        for (const b of tok.bindings) {
          if (!b || !b.selector) continue;
          let matched = false;
          try {
            matched = el.matches(b.selector);
          } catch (_) {
            matched = false;
          }
          if (matched) {
            addRef(tok.key, b.property || 'color');
            break;
          }
        }
      }
    }

    // 3. Fallback: match element's computed colors against scanned tokens' `usedOn`
    if (found.size === 0 && ctx.tokens.length > 0) {
      const cs = getComputedStyle(el);
      const elSamples = [
        ['background-color', cs.backgroundColor],
        ['color', cs.color],
        ['border-top-color', cs.borderTopColor],
        ['fill', cs.fill],
        ['stroke', cs.stroke],
      ];
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;visibility:hidden;';
      (document.body || document.documentElement).appendChild(probe);
      try {
        const rootCs = getComputedStyle(document.documentElement);
        for (const [prop, painted] of elSamples) {
          if (!painted || painted === 'none' || painted === 'rgba(0, 0, 0, 0)') continue;
          for (const tok of ctx.tokens) {
            if (found.size >= 8) break;
            const liveVal = ctx.currentValues[tok.key] || rootCs.getPropertyValue(tok.key).trim();
            if (!liveVal) continue;
            probe.style.color = '';
            probe.style.color =
              tok.formatKind === 'rgb-channels'
                ? `rgb(${liveVal})`
                : tok.formatKind === 'hsl-channels'
                  ? `hsl(${liveVal})`
                  : liveVal;
            if (probe.style.color && getComputedStyle(probe).color === painted) {
              addRef(tok.key, prop);
            }
          }
        }
      } finally {
        probe.remove();
      }
    }

    return [...found.entries()].map(([key, props]) => ({
      token: ctx.tokenMap.get(key),
      props: [...props],
    }));
  }

  function scanRulesForElement(rules, el, addRef) {
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (r.type === 1 && r.style && r.selectorText) {
        const cleanSel = r.selectorText.replace(/::[\w-]+/g, '').trim();
        if (!cleanSel) continue;
        let matched = false;
        try {
          matched = el.matches(cleanSel);
        } catch (_) {
          matched = false;
        }
        if (!matched) continue;
        for (const prop of COLOR_PROPS) {
          const val = r.style.getPropertyValue(prop);
          if (val && val.includes('var(--')) {
            extractVarRefs(val).forEach((k) => addRef(k, prop));
          }
        }
      } else if (r.cssRules) {
        scanRulesForElement(r.cssRules, el, addRef);
      }
    }
  }

  function findElementsUsingToken(tokenKey) {
    const matchedEls = new Set();
    const tok = ctx.tokenMap.get(tokenKey);
    const matchingSelectors = new Set();

    // Collect selectors whose rules reference `var(--tokenKey)`
    const walk = (rules) => {
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (r.type === 1 && r.style && r.selectorText) {
          for (let j = 0; j < r.style.length; j++) {
            const p = r.style[j];
            const v = r.style.getPropertyValue(p);
            if (v && v.includes(tokenKey)) {
              r.selectorText.split(',').forEach((s) => {
                const c = s.replace(/::[\w-]+/g, '').trim();
                if (c && !c.includes(':hover')) matchingSelectors.add(c);
              });
              break;
            }
          }
        } else if (r.cssRules) {
          walk(r.cssRules);
        }
      }
    };

    for (const sheet of Array.from(document.styleSheets || [])) {
      if (sheet.ownerNode && (sheet.ownerNode.id === 'chroma-studio-override' || sheet.ownerNode.id === 'chroma-studio-bindings')) continue;
      try {
        if (sheet.cssRules) walk(sheet.cssRules);
      } catch (_) {}
    }

    if (tok && Array.isArray(tok.selectors)) {
      tok.selectors.forEach((s) => {
        if (s && s !== ':root' && s !== 'html' && !s.includes('::')) matchingSelectors.add(s);
      });
    }
    // Synthesized tokens know the exact declarations they came from.
    if (tok && Array.isArray(tok.bindings)) {
      tok.bindings.forEach((b) => {
        if (b && b.selector && !b.selector.includes('::')) matchingSelectors.add(b.selector);
      });
    }

    for (const sel of matchingSelectors) {
      if (matchedEls.size >= 400) break;
      try {
        const nodes = document.querySelectorAll(sel);
        for (let i = 0; i < nodes.length && matchedEls.size < 400; i++) {
          if (nodes[i].id !== HOST_ID) matchedEls.add(nodes[i]);
        }
      } catch (_) {}
    }

    // Also include elements with inline var() usage
    try {
      const inlineMatches = document.querySelectorAll(`[style*="${tokenKey}"]`);
      for (let i = 0; i < inlineMatches.length && matchedEls.size < 400; i++) {
        matchedEls.add(inlineMatches[i]);
      }
    } catch (_) {}

    return [...matchedEls];
  }

  function highlightTokenUsage(tokenKey) {
    ensureHost();
    clearUsageHighlights();
    selectedTokenKey = tokenKey;
    const nodes = findElementsUsingToken(tokenKey);
    const frag = document.createDocumentFragment();
    let visibleCount = 0;
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      visibleCount++;
      if (visibleCount <= 250) {
        const box = document.createElement('div');
        box.className = 'usage-box';
        box.style.left = r.left + 'px';
        box.style.top = r.top + 'px';
        box.style.width = r.width + 'px';
        box.style.height = r.height + 'px';
        frag.appendChild(box);
      }
    }
    usageLayerEl.appendChild(frag);
    return nodes.length;
  }

  function clearUsageHighlights() {
    if (usageLayerEl) usageLayerEl.innerHTML = '';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function formatElementLabel(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (el.classList && el.classList.length) s += '.' + [...el.classList].slice(0, 2).join('.');
    return s;
  }

  /** `rgb()`/`rgba()` -> `#rrggbb`, or null when the value is not an opaque-ish colour. */
  function toHexColor(css) {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+%?))?\s*\)$/i.exec(
      String(css || '').trim(),
    );
    if (!m) return null;
    const hex2 = (v) =>
      Math.max(0, Math.min(255, Math.round(parseFloat(v))))
        .toString(16)
        .padStart(2, '0');
    return '#' + hex2(m[1]) + hex2(m[2]) + hex2(m[3]);
  }

  /**
   * The element's ACTUAL rendered colours, straight from `getComputedStyle`.
   * This is the escape hatch that works on pages where the painted colour comes
   * from a nested `var()` chain, an inherited style, or a hardcoded rule the
   * scanner classified but the variable graph cannot trace.
   */
  function computedColorChips(el) {
    const cs = getComputedStyle(el);
    const out = [];
    const add = (role, label, value, visible) => {
      if (!visible) return;
      const raw = String(value || '').trim();
      if (!raw || raw === 'none' || /^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(raw)) return;
      const hex = toHexColor(raw);
      if (!hex) return;
      if (out.some((c) => c.hex === hex)) return;
      out.push({ role, label, hex, css: raw });
    };
    add('background', 'Background', cs.backgroundColor, true);
    add('text', 'Text', cs.color, true);
    const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs['border' + s + 'Width']) > 0);
    add('border', 'Border', cs.borderTopColor, hasBorder);
    return out;
  }

  function renderHud(el, items, clientX, clientY, usageCount = null) {
    ensureHost();
    const r = el.getBoundingClientRect();
    hoverBoxEl.style.display = 'block';
    hoverBoxEl.style.left = r.left + 'px';
    hoverBoxEl.style.top = r.top + 'px';
    hoverBoxEl.style.width = r.width + 'px';
    hoverBoxEl.style.height = r.height + 'px';

    hudEl.classList.toggle('is-locked', locked);
    const badgeHtml =
      usageCount != null ? `<span class="hud-badge">Used on ${usageCount} element${usageCount === 1 ? '' : 's'}</span>` : '';

    const rowsHtml = items.length
      ? items
          .map(({ token, props }) => {
            const nick = (ctx.siteMeta.nicknames && ctx.siteMeta.nicknames[token.key]) || '';
            const cat = (ctx.siteMeta.categories && ctx.siteMeta.categories[token.key]) || token.category || 'Token';
            const liveVal = ctx.currentValues[token.key] || token.computedValue || token.rawValue;
            const swatchBg =
              token.formatKind === 'rgb-channels'
                ? `rgb(${liveVal})`
                : token.formatKind === 'hsl-channels'
                  ? `hsl(${liveVal})`
                  : liveVal;
            const isSel = selectedTokenKey === token.key;
            return `<button type="button" class="hud-row ${isSel ? 'is-selected' : ''}" data-pick-token="${escapeHtml(token.key)}">
              <span class="swatch" style="background:${escapeHtml(swatchBg)}"></span>
              <span class="meta">
                <div class="name">${escapeHtml(nick || token.key)}</div>
                <div class="sub">${escapeHtml(token.key)} · ${escapeHtml(props.join(', '))}</div>
              </span>
              <span class="cat">${escapeHtml(cat)}</span>
            </button>`;
          })
          .join('')
      : `<div class="empty">No themed colour could be matched to this element.</div>`;

    const actionsHtml = locked
      ? `<div class="hud-actions">
          <button type="button" class="hud-btn" data-hud-act="unlock">Resume hover</button>
          <button type="button" class="hud-btn primary" data-hud-act="exit">Done (Esc)</button>
        </div>`
      : '';

    const colors = computedColorChips(el);
    const colorsHtml = colors.length
      ? `<div class="hud-colors">${colors
          .map(
            (c) =>
              `<button type="button" class="color-chip${
                selectedColorHex === c.hex ? ' is-selected' : ''
              }" data-pick-color="${c.hex}" data-color-role="${c.role}" title="${escapeHtml(
                `${c.role}: ${c.css}`,
              )}"><i style="background:${c.css}"></i><span>${c.label}</span></button>`,
          )
          .join('')}</div>`
      : '';

    hudEl.innerHTML = `
      <div class="hud-head">
        <span class="hud-el">${escapeHtml(formatElementLabel(el))}</span>
        ${badgeHtml}
      </div>
      <div class="hud-hint">${
        locked
          ? 'Click a colour to Fine-Tune it, or a token row to edit that variable'
          : 'Click element to lock · Esc to exit'
      }</div>
      ${colorsHtml}
      <div class="hud-list">${rowsHtml}</div>
      ${actionsHtml}
    `;
    hudEl.style.display = 'block';

    // Position HUD smartly within viewport
    const hw = hudEl.offsetWidth || 300;
    const hh = hudEl.offsetHeight || 160;
    let left = (clientX != null ? clientX : r.right) + 14;
    let top = (clientY != null ? clientY : r.top) + 14;
    if (left + hw > window.innerWidth - 12) left = Math.max(12, (clientX != null ? clientX : r.left) - hw - 14);
    if (top + hh > window.innerHeight - 12) top = Math.max(12, window.innerHeight - hh - 12);
    hudEl.style.left = left + 'px';
    hudEl.style.top = top + 'px';
  }

  function pickToken(tokenKey, el, items, clientX, clientY) {
    selectedTokenKey = tokenKey;
    selectedColorHex = null;
    const count = highlightTokenUsage(tokenKey);
    renderHud(el, items, clientX, clientY, count);
    try {
      chrome.runtime.sendMessage({
        type: MSG_PICKED,
        tokenKey,
        usageCount: count,
      });
    } catch (_) {}
  }

  /**
   * Hand the studio a rendered colour (not a variable). The studio converts it to
   * OKLCH and opens Fine-Tune pre-targeted at that colour family.
   */
  function pickColor(hex, role, el, clientX, clientY) {
    selectedColorHex = hex;
    selectedTokenKey = null;
    try {
      chrome.runtime.sendMessage({ type: MSG_COLOR_PICKED, hex, role: role || 'color' });
    } catch (_) {}
    if (el) renderHud(el, elementTokens(el), clientX, clientY, null);
  }

  function onMouseMove(e) {
    if (!active || locked) return;
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target.id === HOST_ID || target.closest?.('#' + HOST_ID)) return;
    const items = elementTokens(target);
    renderHud(target, items, e.clientX, e.clientY, null);
  }

  function onClick(e) {
    if (!active) return;
    // Allow clicks inside locked HUD buttons/rows
    if (hostEl && e.composedPath().includes(hudEl)) {
      const btn = e
        .composedPath()
        .find((n) => n && n.dataset && (n.dataset.pickToken || n.dataset.hudAct || n.dataset.pickColor));
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        if (btn.dataset.pickColor) {
          pickColor(btn.dataset.pickColor, btn.dataset.colorRole, lockedElement, e.clientX, e.clientY);
          return;
        }
        if (btn.dataset.hudAct === 'unlock') {
          locked = false;
          lockedElement = null;
          selectedTokenKey = null;
          clearUsageHighlights();
          hudEl.classList.remove('is-locked');
          return;
        }
        if (btn.dataset.hudAct === 'exit') {
          disable();
          return;
        }
        if (btn.dataset.pickToken && lockedElement) {
          const items = elementTokens(lockedElement);
          pickToken(btn.dataset.pickToken, lockedElement, items, e.clientX, e.clientY);
        }
      }
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target.id === HOST_ID) return;
    locked = true;
    lockedElement = target;
    const items = elementTokens(target);
    if (items.length > 0) {
      pickToken(items[0].token.key, target, items, e.clientX, e.clientY);
    } else {
      clearUsageHighlights();
      renderHud(target, items, e.clientX, e.clientY, 0);
    }
  }

  function onKeyDown(e) {
    if (active && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      disable();
    }
  }

  function updateContext(nextCtx) {
    if (nextCtx.tokens) {
      ctx.tokens = nextCtx.tokens;
      ctx.tokenMap = new Map(nextCtx.tokens.map((t) => [t.key, t]));
    }
    if (nextCtx.siteMeta) ctx.siteMeta = nextCtx.siteMeta;
    if (nextCtx.currentValues) ctx.currentValues = nextCtx.currentValues;
  }

  function enable(nextCtx = {}) {
    updateContext(nextCtx);
    ensureHost();
    if (!active) {
      active = true;
      locked = false;
      lockedElement = null;
      document.addEventListener('mousemove', onMouseMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKeyDown, true);
    }
    return true;
  }

  function disable() {
    if (!active) return false;
    active = false;
    locked = false;
    lockedElement = null;
    selectedTokenKey = null;
    selectedColorHex = null;
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    clearUsageHighlights();
    if (hoverBoxEl) hoverBoxEl.style.display = 'none';
    if (hudEl) hudEl.style.display = 'none';
    try {
      chrome.runtime.sendMessage({ type: MSG_CLOSED });
    } catch (_) {}
    return false;
  }

  window.__ChromaInspector = {
    enable,
    disable,
    isEnabled: () => active,
    updateContext,
    highlightTokenUsage,
    clearUsageHighlights,
  };
})();

#!/usr/bin/env node
/**
 * @file audit-scan-coverage.mjs
 * Scan-coverage audit for one live page. Read-only: no theme is applied.
 *
 * Runs the REAL scanner.js in the page's main world, then walks every visible
 * painted element and asks which scanner output accounts for its colour:
 *   - "real":    a CSS custom property whose resolved colour equals the painted one
 *   - "binding": a synthesized (hardcoded) binding whose selector matches the element
 * Anything else is "uncovered". Results are aggregated by landmark / tag / colour
 * and weighted by on-screen area, so large surfaces are separated from decoration.
 *
 * Usage: node extension/test/audit-scan-coverage.mjs <url>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browse, parseResult, execute, executeRaw } from './qa-browser.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '..');

// Runs inside the page. Returns a compact, aggregated JSON-serialisable object.
async function auditDriver() {
  const sc = window.__ChromaScanner;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;visibility:hidden;';
  document.body.appendChild(probe);
  const parseRgb = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
    return { r: Math.round(p[0]), g: Math.round(p[1]), b: Math.round(p[2]), a: p.length > 3 ? p[3] : 1 };
  };
  const toRgb = (css) => {
    if (!css) return null;
    probe.style.color = '';
    probe.style.color = css;
    if (!probe.style.color) return null;
    return parseRgb(getComputedStyle(probe).color);
  };
  const key = (c) => c.r + ',' + c.g + ',' + c.b;

  const t0 = performance.now();
  const res = await sc.scanPageTokens();
  const scanMs = Math.round(performance.now() - t0);
  // Cost of the painted-colour census alone (same walk as scanner rankByPaint, measured standalone).
  const tc = performance.now();
  let censusN = 0;
  for (const el of document.body.getElementsByTagName('*')) {
    if (censusN++ >= 2500) break;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const cs = getComputedStyle(el);
    cs.backgroundColor; cs.color; cs.visibility; cs.display;
  }
  const censusMs = Math.round(performance.now() - tc);
  const tokens = res.tokens;
  const realVars = tokens.filter((t) => !t.sourceType);
  const synth = tokens.filter((t) => t.sourceType);
  const bindings = [];
  for (const t of synth) {
    for (const b of t.bindings || []) bindings.push({ tok: t.key, sel: b.selector, prop: b.property, weak: !!b.weak });
  }
  const realColors = new Set();
  for (const t of realVars) {
    const c = toRgb(t.computedValue || t.rawValue);
    if (c && c.a > 0.02) realColors.add(key(c));
  }

  const selOk = new Map();
  const bindingHit = (el, prop) => {
    for (const b of bindings) {
      if (b.prop !== prop) continue;
      let ok = selOk.get(b.sel);
      if (ok === undefined) {
        try { el.matches(b.sel); ok = true; } catch (e) { ok = false; }
        selOk.set(b.sel, ok);
      }
      if (ok && el.matches(b.sel)) return b;
    }
    return null;
  };
  // Colour is inherited when the element and its ancestors up to a bound one share the same
  // computed value and no element in between redeclares it. Inherited text is themed by the
  // bound ancestor's binding, so it is covered by that binding rather than uncovered.
  const inheritedBinding = (el, prop) => {
    let cur = el, val = getComputedStyle(el)[prop];
    for (let depth = 0; depth < 8 && cur.parentElement; depth++) {
      const p = cur.parentElement;
      if (getComputedStyle(p)[prop] !== val) return null;
      if (bindingHit(p, prop)) return p;
      cur = p;
    }
    return null;
  };
  const landmarkOf = (el) => {
    const n = el.closest('header,nav,main,aside,footer,dialog,[role=dialog],[role=menu],[role=listbox],[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=main],[role=toolbar],[role=tablist],[role=search],[role=form]');
    if (!n) return 'none';
    return n.getAttribute('role') || n.tagName.toLowerCase();
  };

  const vw = window.innerWidth, vh = window.innerHeight;
  const agg = {};
  const add = (kind, el, lm, rgb, alpha, state, area) => {
    const k = [kind, lm, el.tagName.toLowerCase(), rgb, alpha, state].join('|');
    const a = agg[k] || (agg[k] = { kind, landmark: lm, tag: el.tagName.toLowerCase(), rgb, alpha, state, n: 0, area: 0 });
    a.n++;
    a.area += area;
  };
  const all = document.querySelectorAll('body *');
  let walked = 0;
  for (const el of all) {
    if (el.closest('#chroma-inspector-host')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    if (r.bottom < 0 || r.top > vh * 2 || r.right < 0 || r.left > vw) continue;
    walked++;
    const area = Math.round(r.width * r.height);
    const lm = landmarkOf(el);
    const bg = parseRgb(cs.backgroundColor);
    if (bg && bg.a > 0.02) {
      const k = key(bg);
      const state = bindingHit(el, 'background-color') ? 'binding' : realColors.has(k) ? 'real' : 'uncovered';
      add('bg', el, lm, k, +bg.a.toFixed(2), state, area);
    }
    const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (ownText) {
      const fg = parseRgb(cs.color);
      if (fg && fg.a > 0.02) {
        const k = key(fg);
        const state = bindingHit(el, 'color') || inheritedBinding(el, 'color') ? 'binding' : realColors.has(k) ? 'real' : 'uncovered';
        add('text', el, lm, k, +fg.a.toFixed(2), state, area);
      }
    }
  }
  // Token economy: how many scanned variables a user could meaningfully act on.
  const PAINT = /(^|-)(background|color|border|outline|fill|stroke|box-shadow|text-decoration|caret|column-rule|accent-color|shadow)/;
  const paintedRgb = new Map();
  for (const g of Object.values(agg)) paintedRgb.set(g.rgb, (paintedRgb.get(g.rgb) || 0) + g.area);
  const distinct = new Set();
  const tokenEcon = { realTotal: realVars.length, distinctRgb: 0, paintUsed: 0, declaredOnly: 0, paintedExact: 0, paintedExactDistinct: 0, paintedAreaByExact: 0 };
  const paintedSeen = new Set();
  for (const t of realVars) {
    const c = toRgb(t.computedValue || t.rawValue);
    const k = c && c.a > 0.02 ? key(c) : null;
    if (k) distinct.add(k);
    const used = (t.usedOn || []).some((p) => PAINT.test(p));
    if (used) tokenEcon.paintUsed++; else tokenEcon.declaredOnly++;
    if (k && paintedRgb.has(k)) {
      tokenEcon.paintedExact++;
      if (!paintedSeen.has(k)) { paintedSeen.add(k); tokenEcon.paintedExactDistinct++; tokenEcon.paintedAreaByExact += paintedRgb.get(k); }
    }
  }
  tokenEcon.distinctRgb = distinct.size;
  // Ranking check: how many tokens are painted/inked, and whether the head of the list is the painted set.
  const active = realVars.filter((t) => (t.paintArea || 0) > 0 || (t.inkHits || 0) > 0);
  const head = realVars.slice(0, 30);
  tokenEcon.scanMs = scanMs;
  tokenEcon.censusMs = censusMs;
  tokenEcon.activeTokens = active.length;
  tokenEcon.activeColorGroups = active.filter((t) => !t.sameColorAs).length;
  tokenEcon.headPainted = head.filter((t) => (t.paintArea || 0) > 0 || (t.inkHits || 0) > 0).length;
  tokenEcon.headOf = head.length;
  tokenEcon.topKeys = head.slice(0, 8).map((t) => [t.key, t.paintArea || 0, t.inkHits || 0]);
  probe.remove();
  return {
    tokenEcon,
    stats: {
      url: location.href,
      siteMode: res.siteMode,
      realVarTokens: realVars.length,
      synthTokens: synth.length,
      bindings: bindings.length,
      scannedSheets: res.scannedSheets,
      externalSheets: res.externalSheets,
      shadowRoots: res.shadowRootCount,
      elementsWalked: walked,
      viewport: [vw, vh],
    },
    groups: Object.values(agg),
  };
}

function inPageAudit(tab) {
  const src = fs.readFileSync(path.join(EXT, 'src/content/scanner.js'), 'utf8');
  executeRaw(tab, 'await page.evaluate(() => {\n' + src + '\n})', { timeout: 120000 });
  return execute(tab, 'return await page.evaluate(() => {\nreturn (' + auditDriver.toString() + ')();\n})', { timeout: 240000 });
}

function summarize({ stats, groups, tokenEcon }) {
  const totalArea = groups.reduce((s, g) => s + g.area, 0) || 1;
  const share = (pred) => groups.filter(pred).reduce((s, g) => s + g.area, 0) / totalArea;
  const byState = { real: share((g) => g.state === 'real'), binding: share((g) => g.state === 'binding'), uncovered: share((g) => g.state === 'uncovered') };
  const byKind = {};
  for (const kind of ['bg', 'text']) {
    const sub = groups.filter((g) => g.kind === kind);
    const tot = sub.reduce((s, g) => s + g.area, 0) || 1;
    byKind[kind] = { area: tot, uncoveredShare: sub.filter((g) => g.state === 'uncovered').reduce((s, g) => s + g.area, 0) / tot };
  }
  const byLandmark = {};
  for (const g of groups) {
    const k = g.landmark;
    byLandmark[k] = byLandmark[k] || { area: 0, uncoveredArea: 0 };
    byLandmark[k].area += g.area;
    if (g.state === 'uncovered') byLandmark[k].uncoveredArea += g.area;
  }
  const topUncovered = groups
    .filter((g) => g.state === 'uncovered')
    .sort((a, b) => b.area - a.area)
    .slice(0, 20)
    .map((g) => ({ kind: g.kind, landmark: g.landmark, tag: g.tag, rgb: g.rgb, alpha: g.alpha, n: g.n, areaShare: +(g.area / totalArea).toFixed(4) }));
  return { stats, tokenEcon, areaShare: byState, byKind, byLandmark, topUncovered, groups: groups.length };
}

const url = process.argv[2];
if (!url) {
  console.error('usage: node extension/test/audit-scan-coverage.mjs <url>');
  process.exit(2);
}
const tab = parseResult(browse(['navigate', url])).tab;
try {
  execute(tab, 'await page.waitForLoadState("load"); await page.waitForTimeout(1500); return await page.evaluate(() => JSON.stringify({ok: true}))');
  const data = inPageAudit(tab);
  console.log(JSON.stringify(summarize(data), null, 1));
} finally {
  try { browse(['tabs', 'close', '--tab', String(tab)]); } catch {}
}

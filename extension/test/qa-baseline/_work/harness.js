
// ---------------- QA HARNESS ----------------
const __cv = document.createElement('canvas'); __cv.width = 1; __cv.height = 1;
const __ctx = __cv.getContext('2d', { willReadFrequently: true });
function rgbaOf(css) {
  if (css == null) return null;
  const s = String(css).trim();
  if (!s || s === 'none' || s === 'transparent' || s === 'currentcolor') return null;
  try { __ctx.clearRect(0, 0, 1, 1); __ctx.fillStyle = '#000'; __ctx.fillStyle = s; __ctx.fillRect(0, 0, 1, 1); var d = __ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; } catch (e) { return null; }
}
function lum(rgb) {
  const f = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
function ratio(a, b) { const l1 = lum(a), l2 = lum(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + 0.05) / (lo + 0.05); }
function rgbKey(rgb) { return rgb ? rgb[0] + ',' + rgb[1] + ',' + rgb[2] : ''; }
function isVisible(el) {
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.25) return false;
  const r = el.getBoundingClientRect();
  return r.width >= 2 && r.height >= 2;
}
function textOf(el) { return (el.innerText || el.textContent || '').trim(); }
function shortSel(el) {
  let s = el.tagName.toLowerCase();
  if (el.id) s += '#' + el.id;
  const cls = (el.getAttribute('class') || '').trim().split(/\s+/).slice(0, 2).filter(Boolean);
  if (cls.length) s += '.' + cls.join('.');
  return s.slice(0, 90);
}
function effBg(el) {
  let node = el;
  const stack = [];
  while (node && node !== document.documentElement) {
    const rgb = rgbaOf(getComputedStyle(node).backgroundColor);
    if (rgb && rgb[3] > 0.02) { stack.push(rgb); if (rgb[3] >= 0.99) break; }
    node = node.parentElement;
  }
  if (!stack.length || stack[stack.length - 1][3] < 0.99) {
    const cbody = rgbaOf(getComputedStyle(document.body).backgroundColor);
    const chtml = rgbaOf(getComputedStyle(document.documentElement).backgroundColor);
    const base = (cbody && cbody[3] >= 0.99) ? cbody : (chtml && chtml[3] >= 0.99 ? chtml : [255,255,255,1]);
    stack.push(base);
  }
  let out = stack.pop();
  while (stack.length) {
    const top = stack.pop();
    const a = top[3];
    out = [Math.round(top[0]*a + out[0]*(1-a)), Math.round(top[1]*a + out[1]*(1-a)), Math.round(top[2]*a + out[2]*(1-a)), 1];
  }
  return out;
}
async function qaRun(opts) {
  opts = opts || {};
  const t0 = performance.now();
  const scan = await scanner.scanPageTokens();
  const siteMode = scan.siteMode;
  const preset = PRESETS.filter((p) => p.mode === siteMode)[0] || PRESETS[0];
  const engine = preset.tokens;
  const proj = projectThemeToSite(engine, scan.tokens, siteMode, null, {});
  const docCss = buildCssText(proj.siteTokens, proj.selectors, null).docCss;
  const bindCss = buildBindingsCss(proj.bindings);
  const elCss = buildElementRulesCss(opts.elementRules || {});
  const scanMs = performance.now() - t0;

  const sampleEls = [].slice.call(document.querySelectorAll('body *'), 0, 5000);
  const before = new Map();
  for (const el of sampleEls) {
    const cs = getComputedStyle(el);
    before.set(el, { bg: cs.backgroundColor, color: cs.color, border: cs.borderTopColor });
  }

  function mount(id, kind, css) {
    let s = document.getElementById(id);
    if (!s) { s = document.createElement('style'); s.id = id; s.setAttribute('data-chroma-studio', kind); document.head.appendChild(s); }
    s.textContent = css;
    return s;
  }
  mount('chroma-studio-bindings', 'bindings', bindCss);
  mount('chroma-studio-override', 'override', docCss);
  mount('chroma-studio-element-rules', 'element-rules', elCss);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  const themed = new Map();
  for (const [k, v] of Object.entries(proj.siteTokens)) {
    const rgba = rgbaOf(v);
    if (rgba) themed.set(rgbKey(rgba), [k, v]);
  }

  const uncolored = new Map();
  const unchanged = new Map();
  for (const el of sampleEls) {
    if (!isVisible(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (/^(img|video|canvas|iframe|svg|object|embed|picture|input|select|textarea|option|progress|meter)$/.test(tag)) continue;
    const cs = getComputedStyle(el);
    const bg = rgbaOf(cs.backgroundColor);
    if (!bg || bg[3] < 0.95) continue;
    const key = rgbKey(bg);
    const b = before.get(el);
    const origKey = b ? rgbKey(rgbaOf(b.bg) || [0,0,0,0]) : '';
    if (themed.has(key)) {
      if (origKey === key && key !== '0,0,0,0') unchanged.set(key, (unchanged.get(key) || 0) + 1);
      continue;
    }
    if (origKey === key) continue;
    let entry = uncolored.get(key);
    if (!entry) { entry = { rgb: key, orig: origKey, count: 0, samples: [] }; uncolored.set(key, entry); }
    entry.count += 1;
    if (entry.samples.length < 6) entry.samples.push(shortSel(el)); entry.bind = entry.bind || bindingFor(el, 'background-color');
  }

  function bindingFor(el, prop) {
    const hits = [];
    for (const b of proj.bindings) {
      if (b.property !== prop) continue;
      try { if (el.matches(b.selector)) hits.push(b.tokenKey + (b.weak ? '(weak)' : '')); } catch (e) {}
    }
    return hits.slice(0, 3).join(' | ');
  }
  const textSel = 'p, li, a[href], h1, h2, h3, h4, h5, h6';
  const failures = [];
  const checked = { count: 0 };
  for (const el of [].slice.call(document.querySelectorAll(textSel), 0, 3000)) {
    if (!isVisible(el)) continue;
    if (!textOf(el)) continue;
    const cs = getComputedStyle(el);
    const fg = rgbaOf(cs.color);
    if (!fg) continue;
    const bg = effBg(el);
    checked.count += 1;
    const r = ratio(fg.slice(0, 3), bg.slice(0, 3));
    if (r < 4.5) {
      failures.push({ tag: el.tagName.toLowerCase(), font: Math.round(parseFloat(cs.fontSize)), bold: parseInt(cs.fontWeight, 10) >= 600, fg: rgbKey(fg), bg: rgbKey(bg), ratio: Math.round(r * 100) / 100, sel: shortSel(el), text: textOf(el).slice(0, 42), colorBind: bindingFor(el, 'color'), bgBind: bindingFor(el, 'background-color') });
    }
  }

  const cat = {};
  let unchangedTokens = 0;
  const surfaceList = [];
  for (const tok of proj.classifiedTokens || []) {
    cat[tok.category] = (cat[tok.category] || 0) + 1;
    const v = proj.siteTokens[tok.key];
    if (!v) continue;
    if (tok.rawValue) {
      const orig = rgbaOf(tok.rawValue);
      const now = rgbaOf(v);
      if (orig && now && rgbKey(orig) === rgbKey(now)) unchangedTokens += 1;
    }
    if (tok.category === 'Surfaces' || tok.category === 'Actions' || tok.category === 'Borders') {
      surfaceList.push({ key: tok.key, cat: tok.category, val: v, origHex: tok.rawValue, bindings: (tok.bindings || []).length });
    }
  }

  const palette = {};
  for (const [k, v] of Object.entries(proj.siteTokens)) {
    const rgba = rgbaOf(v);
    if (!rgba) continue;
    if (rgba[3] < 0.99) continue;
    const kk = rgbKey(rgba);
    if (!palette[kk]) palette[kk] = [];
    if (palette[kk].length < 4) palette[kk].push(k);
  }
  const distinctOpaque = Object.keys(palette).length;

  return {
    siteMode, preset: preset.id, url: location.href,
    scanMs: Math.round(scanMs),
    tokens: scan.tokens.length, virtualTokens: scan.virtualTokenCount, bindings: proj.bindings.length,
    styleNodes: document.querySelectorAll('style[data-chroma-studio]').length,
    bodyBgComputed: getComputedStyle(document.body).backgroundColor,
    htmlBgComputed: getComputedStyle(document.documentElement).backgroundColor,
    categoryCounts: cat,
    distinctOpaqueThemedColors: distinctOpaque,
    unchangedTokens,
    uncolored: [].concat(...Array.from(uncolored.values()).sort((a, b) => b.count - a.count).slice(0, 18)),
    uncoloredDistinct: uncolored.size,
    unchangedOpaque: [].concat(...Array.from(unchanged.entries()).slice(0, 8).map(([k, n]) => ({ rgb: k, count: n }))),
    checkedText: checked.count,
    contrastFailures: failures.sort((a, b) => a.ratio - b.ratio).slice(0, 40),
    contrastFailureCount: failures.length,
    surfaceTokens: surfaceList.slice(0, 60),
    paletteTop: Object.entries(palette).sort((a, b) => b[1].length - a[1].length).slice(0, 12),
  };
}
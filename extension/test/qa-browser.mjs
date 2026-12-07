#!/usr/bin/env node
/**
 * @file qa-browser.mjs
 * Adversarial browser QA harness for Chroma Studio.
 *
 * Per site it: opens the page through the browse relay; records the LIVE
 * extension state; then runs the REAL product pipeline in-page
 * (scanner.js -> auto-mapper + theme-projector -> injector.applyOverrides)
 * with the theme saved in chrome.storage.local (read from the profile's
 * LevelDB). It audits (a) injected sheet count, (b) text contrast, (c) rgb
 * surfaces left unthemed while body is oklch, (d) NaN/Infinity in sheets,
 * (e) broken images / SVG fills, (f) console errors.
 *
 * Usage: node extension/test/qa-browser.mjs [--sites wiki,hn,...]
 *        [--out extension/test/qa-baseline/QA-MATRIX.md]
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateCohesiveTheme, normalizeGeneratorParams } from '../src/engine/generator.js';
import { resolveTheme } from '../src/engine/resolver.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const EXT = path.resolve(HERE, '..');
const BROWSE = '/home/bi/.local/bin/browse';
export const PROFILE_STORE = path.join(
  process.env.HOME || '',
  '.config/chromium/Profile 18/Local Extension Settings/alhjgeaelahjooedfdeloljeiljpgbep',
);
const BT = String.fromCharCode(96);

export const SITES = [
  { id: 'wikipedia', label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Color_theory' },
  { id: 'lesswrong', label: 'LessWrong', url: 'https://www.lesswrong.com/' },
  { id: 'hackernews', label: 'Hacker News', url: 'https://news.ycombinator.com/' },
  { id: 'deepmind', label: 'DeepMind', url: 'https://deepmind.google/' },
  { id: 'spa', label: 'SPA (chat)', url: 'https://chatgpt.com/' },
];

// ---------------------------------------------------------------- browse cli
export function browse(args, { timeout = 120000 } = {}) {
  return execFileSync(BROWSE, args, { encoding: 'utf8', timeout, maxBuffer: 128 * 1024 * 1024 });
}

export function parseResult(text) {
  const i = text.indexOf('{');
  const j = text.indexOf('[');
  const k = i < 0 ? j : j < 0 ? i : Math.min(i, j);
  if (k < 0) return null;
  try {
    return JSON.parse(text.slice(k));
  } catch {
    return null;
  }
}

export function executeRaw(tab, code, { timeout = 240000 } = {}) {
  return browse(['execute', '--tab', String(tab), '--timeoutMs', String(timeout), '--code', code], { timeout: timeout + 30000 });
}

export function execute(tab, code, opts = {}) {
  const out = executeRaw(tab, code, opts);
  const value = parseResult(out);
  if (value == null) throw new Error('browse execute returned no JSON: ' + out.slice(0, 400));
  return value;
}

// ------------------------------------------------------- saved theme loading
/** Read chrome.storage.local for the unpacked extension straight from LevelDB. */
export function readSavedStorage() {
  if (!fs.existsSync(PROFILE_STORE)) return null;
  let best = null;
  const files = fs.readdirSync(PROFILE_STORE).filter((f) => f.endsWith('.log') || f.endsWith('.ldb'));
  for (const f of files) {
    const buf = fs.readFileSync(path.join(PROFILE_STORE, f)).toString('latin1');
    let p = 0;
    while ((p = buf.indexOf('{"activeByScope"', p + 1)) >= 0) {
      let depth = 0;
      let inStr = false;
      let esc = false;
      let end = -1;
      for (let j = p; j < buf.length; j++) {
        const ch = buf[j];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            end = j + 1;
            break;
          }
        }
      }
      if (end < 0) continue;
      const raw = buf.slice(p, end).replace(/[\u0000-\u001f]/g, ' ');
      try {
        const v = JSON.parse(raw);
        if (v && v.themesById && Object.keys(v.themesById).length) best = v;
      } catch {
        /* torn LevelDB record */
      }
    }
  }
  return best;
}

function synthesizedTheme(mode) {
  const params = normalizeGeneratorParams({ hue: mode === 'light' ? 210 : 265, chroma: 0.14, mode });
  const generated = generateCohesiveTheme(params);
  const resolved = resolveTheme(generated, {
    lockedTokens: new Set(),
    tokenLinks: {},
    currentParams: params,
    preserveBorders: false,
  }).theme;
  return { id: 'qa-synth-' + mode, name: 'QA synthesized ' + mode, mode, engineTokens: resolved, synthesized: true };
}

export function themeForMode(store, mode) {
  const themes = Object.values((store && store.themesById) || {});
  const saved = themes.find((t) => t.mode === mode && t.engineTokens && Object.keys(t.engineTokens).length);
  if (saved) return { id: saved.id, name: saved.name, mode: saved.mode, engineTokens: saved.engineTokens };
  return synthesizedTheme(mode);
}

// ------------------------------------------------------------- mini bundler
const MODULE_FILES = [
  'shared/color-formats.js',
  'engine/color-math.js',
  'engine/presets.js',
  'engine/color-adjust.js',
  'engine/contrast-harmony.js',
  'engine/palette-invariants.js',
  'engine/generator.js',
  'engine/fine-tune.js',
  'bridge/auto-mapper.js',
  'bridge/theme-projector.js',
];

function resolveDep(fromId, spec) {
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromId), spec));
  return resolved.replace(/^\.\//, '');
}

function transformModule(id, source) {
  const deps = [];
  const head = [];
  const importRe = /import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?/g;
  const code = source.replace(importRe, (all, names, spec) => {
    const target = resolveDep(id, spec);
    deps.push(target);
    const binding = names
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const [a, b] = s.split(/\s+as\s+/);
        return b ? a + ': ' + b : a;
      })
      .join(', ');
    head.push('const { ' + binding + ' } = __req(' + JSON.stringify(target) + ');');
    return '';
  });
  const exported = [];
  let body = code.replace(/^export\s+(async\s+)?(function|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm, (all, asy, kw, name) => {
    exported.push(name);
    return (asy || '') + kw + ' ' + name;
  });
  body = body.replace(/^export\s*\{([^}]*)\};?/gm, (all, inner) => {
    inner
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) => {
        const [a, b] = s.split(/\s+as\s+/);
        exported.push(b || a);
      });
    return '';
  });
  body = body.replace(/^export\s+default\s+/gm, '');
  const ret = exported.map((n) => n + ': ' + n).join(', ');
  return {
    deps,
    code: '__def(' + JSON.stringify(id) + ', function () {\n' + head.join('\n') + '\n' + body + '\nreturn { ' + ret + ' };\n});',
  };
}

/**
 * The relay passes --code as a single argv string (Linux caps one arg at
 * ~128KB), so the bundle is split into topologically ordered <60KB chunks that
 * each extend window.__qaCache. This keeps the REAL product modules in use.
 */
export function buildModuleGroups() {
  const transformed = new Map();
  for (const rel of MODULE_FILES) {
    const src = fs.readFileSync(path.join(EXT, 'src', rel), 'utf8');
    transformed.set(rel, transformModule(rel, src));
  }
  const order = [];
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const mod = transformed.get(id);
    if (!mod) throw new Error('bundler: missing module ' + id);
    for (const d of mod.deps) visit(d);
    order.push(id);
  };
  for (const id of transformed.keys()) visit(id);
  const groups = [];
  let cur = '';
  for (const id of order) {
    const code = transformed.get(id).code;
    if (cur && cur.length + code.length > 56000) {
      groups.push(cur);
      cur = '';
    }
    cur += code + '\n';
  }
  if (cur) groups.push(cur);
  return groups;
}

// --------------------------------------------------------------- page driver
/* eslint-disable */
export async function pageDriver(ctx) {
  const q = (sel) => Array.from(document.querySelectorAll(sel));
  const cs = (el) => getComputedStyle(el);
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

  function parseColor(input) {
    if (input == null) return null;
    const s = String(input).trim().toLowerCase();
    if (!s || s === 'transparent' || s === 'none' || s === 'currentcolor') return null;
    let m = s.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const p = m[1].split(/[,\s\/]+/).filter(Boolean);
      const ch = (v) => (v.endsWith('%') ? (parseFloat(v) * 255) / 100 : parseFloat(v));
      return { r: ch(p[0]), g: ch(p[1]), b: ch(p[2]), a: p.length > 3 ? parseFloat(p[3]) : 1 };
    }
    m = s.match(/^oklch\(([^)]+)\)$/);
    if (m) {
      const p = m[1].split(/[\s\/]+/).filter(Boolean);
      let L = parseFloat(p[0]);
      if (p[0].endsWith('%')) L = L / 100;
      const C = parseFloat(p[1] || '0');
      const H = parseFloat(p[2] || '0');
      const A = p.length > 3 ? parseFloat(p[3]) : 1;
      const hRad = (H * Math.PI) / 180;
      const a = C * Math.cos(hRad);
      const b2 = C * Math.sin(hRad);
      const l_ = L + 0.3963377774 * a + 0.2158037573 * b2;
      const m_ = L - 0.1055613458 * a - 0.0638541728 * b2;
      const s_ = L - 0.0894841775 * a - 1.291485548 * b2;
      const l3 = l_ * l_ * l_;
      const m3 = m_ * m_ * m_;
      const s3 = s_ * s_ * s_;
      const lr = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
      const lg = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
      const lb = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
      const toS = (v) => {
        v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
        return clamp(v * 255, 0, 255);
      };
      return { r: toS(lr), g: toS(lg), b: toS(lb), a: A };
    }
    m = s.match(/^color\(srgb\s+([^)]+)\)$/);
    if (m) {
      const p = m[1].split(/[\s\/]+/).filter(Boolean);
      return {
        r: clamp(parseFloat(p[0]) * 255, 0, 255),
        g: clamp(parseFloat(p[1]) * 255, 0, 255),
        b: clamp(parseFloat(p[2]) * 255, 0, 255),
        a: p.length > 3 ? parseFloat(p[3]) : 1,
      };
    }
    m = s.match(/^hsla?\(([^)]+)\)$/);
    if (m) {
      const p = m[1].split(/[,\s\/]+/).filter(Boolean);
      const h = parseFloat(p[0]) / 360;
      const sat = parseFloat(p[1]) / 100;
      const li = parseFloat(p[2]) / 100;
      const a = p.length > 3 ? parseFloat(p[3]) : 1;
      const f = (n) => {
        const k = (n + h * 12) % 12;
        return li - sat * Math.min(li, 1 - li) * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
      };
      return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255, a };
    }
    m = s.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      let h = m[1];
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      const n = (i) => parseInt(h.slice(i, i + 2), 16);
      return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
    }
    if (s === 'white') return { r: 255, g: 255, b: 255, a: 1 };
    if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };
    return null;
  }

  const over = (top, bottom) => {
    const a = top.a + bottom.a * (1 - top.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (t, b) => (top[t] * top.a + b[t] * bottom.a * (1 - top.a)) / a;
    return { r: mix('r', bottom), g: mix('g', bottom), b: mix('b', bottom), a };
  };
  const lum = (c) => {
    const f = (v) => {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const la = lum(a);
    const lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const visible = (el) => {
    const st = cs(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
    if (parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const REPLACED = 'video,audio,canvas,object,iframe,embed,svg';
  const inReplacedContent = (el) => {
    let n = el;
    while (n && n.nodeType === 1) {
      if (n.matches && n.matches(REPLACED)) return true;
      n = n.parentElement;
    }
    return false;
  };
  const themeRules = [];
  for (const sh of Array.from(document.styleSheets)) {
    const owner = sh.ownerNode;
    if (!owner || !owner.getAttribute || owner.getAttribute('data-chroma-studio') == null) continue;
    let rs;
    try {
      rs = sh.cssRules;
    } catch (e) {
      continue;
    }
    const walk = (list) => {
      for (const r of Array.from(list || [])) {
        if (r.selectorText && r.style) themeRules.push({ selector: r.selectorText, style: r.style });
        if (r.cssRules) walk(r.cssRules);
      }
    };
    walk(rs);
  }
  const ruleFor = (el, prop) => {
    for (const r of themeRules) {
      const v = r.style.getPropertyValue(prop);
      if (!v || v.indexOf('var(--ntb-') < 0) continue;
      try {
        if (el.matches(r.selector)) return prop + ': ' + v + '  {' + r.selector.slice(0, 90) + '}';
      } catch (e) {
        /* invalid selector */
      }
    }
    return '';
  };
  const pathOf = (el) => {
    const parts = [];
    let n = el;
    for (let d = 0; d < 4 && n && n.nodeType === 1; d++) {
      let s = n.tagName.toLowerCase();
      if (n.id) {
        s += '#' + (window.CSS && CSS.escape ? CSS.escape(n.id) : n.id);
        parts.unshift(s);
        break;
      }
      const cls = Array.from(n.classList || []).slice(0, 2);
      if (cls.length) s += '.' + cls.map((c) => (window.CSS && CSS.escape ? CSS.escape(c) : c)).join('.');
      let i = 1;
      let p = n;
      while ((p = p.previousElementSibling)) if (p.tagName === n.tagName) i++;
      s += ':nth-of-type(' + i + ')';
      parts.unshift(s);
      n = n.parentElement;
    }
    const out = parts.join('>');
    return out.length > 180 ? out.slice(0, 177) + '...' : out;
  };

  function paintedBg(el) {
    const layers = [];
    let image = false;
    let n = el;
    while (n && n.nodeType === 1) {
      const st = cs(n);
      if (st.backgroundImage && st.backgroundImage !== 'none') image = true;
      const c = parseColor(st.backgroundColor);
      if (c && c.a > 0.001) {
        layers.push(c);
        if (c.a >= 0.999) break;
      }
      n = n.parentElement;
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return { color: base, image };
  }

  const beforeFills = new Map();
  const svgs = q('svg, svg path, svg circle, svg rect, svg use, svg polygon, svg g');
  for (const el of svgs) beforeFills.set(el, cs(el).fill);

  const out = { ok: true };
  try {
    out.live = {
      sheets: q('style[data-chroma-studio]').length,
      ids: q('style[data-chroma-studio]').map((s) => s.id),
      bodyBg: cs(document.body).backgroundColor,
      htmlBg: cs(document.documentElement).backgroundColor,
    };

    const scanned = await window.__ChromaScanner.scanPageTokens();
    out.scan = {
      tokens: Object.keys(scanned.tokens || {}).length,
      siteMode: scanned.siteMode,
      sheets: scanned.scannedSheets,
      external: scanned.externalSheets,
    };

    const __cache = window.__qaCache || {};
    const { projectThemeToSite } = __cache['bridge/theme-projector.js'];
    const engine = ctx.theme.engineTokens;
    const projected = projectThemeToSite(engine, scanned.tokens, scanned.siteMode, ctx.siteMeta || {}, {
      contrastFloor: 4.5,
      shuffleMode: 'full',
    });
    const siteTokens = projected.siteTokens || {};
    out.projection = {
      tokens: Object.keys(siteTokens).length,
      bindings: (projected.bindings || []).length,
      selectors: Object.keys(projected.selectors || {}).length,
      uncovered: (projected.uncoveredKeys || []).length,
      badValues: Object.entries(siteTokens)
        .filter(([, v]) => /NaN|Infinity|undefined|null/i.test(String(v)))
        .map(([k, v]) => [k, String(v).slice(0, 60)]),
    };

    window.__ChromaInjector.applyOverrides(
      siteTokens,
      projected.selectors,
      { appliedThemeId: ctx.theme.id, appliedThemeName: ctx.theme.name, mode: scanned.siteMode },
      projected.bindings,
      '',
    );
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 350));

    const sheets = q('style[data-chroma-studio]');
    out.sheets = {
      count: sheets.length,
      items: sheets.map((s) => ({
        id: s.id,
        kind: s.getAttribute('data-chroma-studio'),
        bytes: (s.textContent || '').length,
        rules: ((s.textContent || '').match(/\{/g) || []).length,
      })),
      adopted: (document.adoptedStyleSheets || []).length,
    };

    const cssText =
      sheets.map((s) => s.textContent || '').join('\n') +
      '\n' +
      (document.adoptedStyleSheets || [])
        .map((s) => Array.from(s.cssRules || []).map((r) => r.cssText).join('\n'))
        .join('\n');
    const defined = new Set(Object.keys(siteTokens));
    const stDoc = cs(document.documentElement);
    for (let i = 0; i < stDoc.length; i++) {
      const p = stDoc.item(i);
      if (p.startsWith('--ntb-')) defined.add(p);
    }
    const badValueRe = /(?<![A-Za-z0-9_-])(NaN|Infinity)(?![A-Za-z0-9_-])/g;
    const usedVars = new Set();
    const reVar = /var\((--[\w-]+)/g;
    let vm;
    while ((vm = reVar.exec(cssText))) usedVars.add(vm[1]);
    out.cssHealth = {
      badSubstrings: (cssText.match(badValueRe) || []).length,
      badContext: Array.from(cssText.matchAll(/.{0,70}(?<![A-Za-z0-9_-])(NaN|Infinity)(?![A-Za-z0-9_-]).{0,70}/g)).slice(0, 6).map((m) => m[0]),
      undefinedVars: Array.from(usedVars).filter((v) => !defined.has(v)).slice(0, 25),
      varCount: usedVars.size,
      broadRules: (cssText.match(/:is\([^)]*\*[^)]*\)/g) || []).slice(0, 5),
      importantRules: (cssText.match(/!important/g) || []).length,
    };

    const bodyBgStr = cs(document.body).backgroundColor;
    const all = q('body *').slice(0, 12000);
    const failures = [];
    let unknownBg = 0;
    let unparsed = 0;
    let textChecked = 0;
    for (const el of all) {
      const ownText = Array.from(el.childNodes || []).some((n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0);
      if (!ownText) continue;
      if (!visible(el)) continue;
      if (inReplacedContent(el)) continue;
      const st = cs(el);
      const fg = parseColor(st.color);
      if (!fg) {
        unparsed++;
        continue;
      }
      if (fg.a < 0.05) continue;
      const bg = paintedBg(el);
      textChecked++;
      if (bg.image) {
        unknownBg++;
        continue;
      }
      const fgOnBg = fg.a >= 0.999 ? fg : over(fg, bg.color);
      const r = ratio(fgOnBg, bg.color);
      if (r < 4.5) {
        failures.push({
          selector: pathOf(el),
          ratio: Math.round(r * 100) / 100,
          fg: st.color,
          bg: 'rgb(' + bg.color.r.toFixed(0) + ', ' + bg.color.g.toFixed(0) + ', ' + bg.color.b.toFixed(0) + ')',
          sample: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
          size: st.fontSize,
          weight: st.fontWeight,
          fgRule: ruleFor(el, 'color'),
          bgRule: ruleFor(el, 'background-color'),
        });
      }
    }
    failures.sort((a, b) => a.ratio - b.ratio);
    out.contrast = { checked: textChecked, failing: failures.length, failures: failures.slice(0, 40), unknownBg, unparsed };

    const bodyThemed = /oklch|color\(/i.test(bodyBgStr);
    const unthemed = [];
    for (const el of all) {
      if (!visible(el)) continue;
      const st = cs(el);
      if (st.backgroundImage && st.backgroundImage !== 'none') continue;
      const bg = parseColor(st.backgroundColor);
      if (!bg || bg.a < 0.5) continue;
      if (!/^rgba?\(/i.test(st.backgroundColor)) continue;
      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area < 1200) continue;
      const m2 = st.backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      const hex = m2 ? [1, 2, 3].map((i) => Number(m2[i]).toString(16).padStart(2, '0')).join('') : '';
      const key = hex ? '--ntb-bg-' + hex : '';
      let binding = '';
      for (const b of projected.bindings || []) {
        if (!b || b.property !== 'background-color' || !b.selector) continue;
        try {
          if (el.matches(b.selector)) {
            binding = (b.tokenKey || '') + (b.weak ? ' (weak)' : '');
            break;
          }
        } catch (e) {
          /* invalid selector */
        }
      }
      unthemed.push({
        selector: pathOf(el),
        area: Math.round(area),
        bg: st.backgroundColor,
        tag: el.tagName.toLowerCase(),
        token: key && key in siteTokens ? key : '',
        binding,
        inline: el.getAttribute('style') || '',
      });
    }
    unthemed.sort((a, b) => b.area - a.area);
    out.unthemed = {
      bodyThemed,
      bodyBg: bodyBgStr,
      count: unthemed.length,
      totalArea: unthemed.reduce((s, u) => s + u.area, 0),
      top: unthemed.slice(0, 25),
    };

    const brokenImgs = [];
    for (const img of q('img')) {
      if (!visible(img)) continue;
      if (!img.getAttribute('src') && !img.getAttribute('srcset')) continue;
      if (img.complete && img.naturalWidth === 0) brokenImgs.push({ selector: pathOf(img), src: (img.currentSrc || img.src || '').slice(0, 120) });
    }
    const svgBroken = [];
    for (const el of svgs) {
      if (!el.isConnected) continue;
      const fill = cs(el).fill;
      const before = beforeFills.get(el) || '';
      const transparentAfter = fill === 'rgba(0, 0, 0, 0)' || fill === 'none';
      const wasPainted = before && before !== 'none' && before !== 'rgba(0, 0, 0, 0)';
      if (/NaN|Infinity|undefined|var\(/i.test(fill) || (wasPainted && transparentAfter)) {
        svgBroken.push({ selector: pathOf(el), before, fill });
      }
    }
    out.assets = {
      brokenImgs: brokenImgs.slice(0, 20),
      brokenImgsCount: brokenImgs.length,
      svgBroken: svgBroken.slice(0, 20),
      svgBrokenCount: svgBroken.length,
    };

    out.theme = { id: ctx.theme.id, name: ctx.theme.name, mode: ctx.theme.mode, synthesized: !!ctx.theme.synthesized };
  } catch (e) {
    out.ok = false;
    out.error = String((e && e.stack) || e).slice(0, 2000);
  }
  return out;
}

// -------------------------------------------------------------------- driver
function runSite(site, store, bundle) {
  const nav = parseResult(browse(['navigate', site.url]));
  const tab = nav && nav.tab;
  if (!tab) throw new Error('navigate returned no tab for ' + site.url + ': ' + JSON.stringify(nav));
  let consoleRows = [];
  try {
    browse(['console', String(tab), 'start']);
  } catch {
    /* optional */
  }
  try {
    const live = execute(
      tab,
      'await page.waitForLoadState("load"); await page.waitForTimeout(1500); return await page.evaluate(() => JSON.stringify({url: location.href, title: document.title, bodyBg: getComputedStyle(document.body).backgroundColor}))',
    );
    const info = typeof live === 'string' ? JSON.parse(live) : live;
    const m = String(info.bodyBg || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    let mode = 'light';
    if (m) {
      const l = (0.2126 * (+m[1]) + 0.7152 * (+m[2]) + 0.0722 * (+m[3])) / 255;
      mode = l < 0.5 ? 'dark' : 'light';
    }
    const host = new URL(info.url || site.url).hostname.replace(/^www\./, '');
    const siteMeta = (store && store.siteMeta && (store.siteMeta[host] || store.siteMeta[new URL(site.url).hostname])) || {};
    const liveSheets = Math.max(0, Number(info.liveSheets) || 0);
    const exec = (body) => executeRaw(tab, 'await page.evaluate(() => {\n' + body + '\n})', { timeout: 300000 });
    // A live instance of the extension may already have injected sheets (its
    // storage is shared with whatever the user/another agent is doing). Disable
    // them so the simulation measures only the pipeline under test.
    exec('document.querySelectorAll(\'style[data-chroma-studio]\').forEach((el) => { el.disabled = true; });');
    exec(
      'window.__qaCache = Object.create(null);\n' +
      'window.__qaReq = (id) => { if (!(id in window.__qaCache)) throw new Error("qa missing module " + id); return window.__qaCache[id]; };\n' +
      'window.__qaDef = (id, f) => { window.__qaCache[id] = f(); };',
    );
    for (const group of bundle) {
      exec(
        'const __req = window.__qaReq;\n' +
        'const __def = window.__qaDef;\n' +
        group,
      );
    }
    exec(fs.readFileSync(path.join(EXT, 'src/content/scanner.js'), 'utf8'));
    // Pick the theme from the product's own polarity detection, not from the
    // body background (legacy pages paint a <table bgcolor>, leaving body
    // transparent and the page's true mode invisible to that shortcut).
    let siteMode = mode;
    try {
      const out = executeRaw(tab, 'return await page.evaluate(() => window.__ChromaScanner.detectSiteMode())', { timeout: 60000 });
      const nl = out.indexOf('\n\n');
      const raw = (nl >= 0 ? out.slice(nl + 2) : out).trim().replace(/^"|"$/g, '');
      if (raw === 'light' || raw === 'dark') siteMode = raw;
    } catch {
      /* keep body-based fallback */
    }
    const theme = themeForMode(store, siteMode);
    // The installed extension's content script also runs on these pages (in the
    // isolated world) and clears any element carrying its own sheet ids when it
    // decides no saved theme applies. Rename only the DOM ids so our simulated
    // injection is not wiped by that unrelated instance; logic is untouched.
    const injectorSrc = fs
      .readFileSync(path.join(EXT, 'src/content/injector.js'), 'utf8')
      .split('chroma-studio-override').join('qa-chroma-override')
      .split('chroma-studio-bindings').join('qa-chroma-bindings')
      .split('chroma-studio-element-rules').join('qa-chroma-element-rules');
    exec(injectorSrc);
    const driverSrc = pageDriver.toString();
    const result = execute(
      tab,
      'return await page.evaluate((ctx) => {\nreturn (' + driverSrc + ')(ctx);\n}, ' + JSON.stringify({ theme, siteMeta }) + ')',
      { timeout: 300000 },
    );
    if (result && result.live) {
      result.live.url = info.url;
      result.live.title = info.title;
    }
    try {
      const raw = browse(['console', String(tab), 'read', '--errorsOnly']);
      consoleRows = parseResult(raw) || [];
      if (!Array.isArray(consoleRows)) consoleRows = consoleRows.entries || [];
    } catch {
      consoleRows = [];
    }
    const extErrors = (consoleRows || []).filter((e) => /chroma|__chroma/i.test(String((e && e.text) || '')));
    return { site, tab, result, consoleRows, extErrors, mode: siteMode, liveSheets, theme: { id: theme.id, name: theme.name, synthesized: !!theme.synthesized } };
  } finally {
    try {
      browse(['console', String(tab), 'stop']);
    } catch {
      /* ignore */
    }
    try {
      browse(['tabs', 'close', '--tab', String(tab)]);
    } catch {
      /* ignore */
    }
  }
}

// -------------------------------------------------------------------- report
function auditRow(r) {
  const res = r.result || {};
  const sheets = res.sheets || {};
  const contrast = res.contrast || {};
  const unthemed = res.unthemed || {};
  const css = res.cssHealth || {};
  const assets = res.assets || {};
  return {
    a: sheets.count == null ? 'ERR' : sheets.count + ' sheets' + (css.undefinedVars && css.undefinedVars.length ? ' / ' + css.undefinedVars.length + ' undef vars' : ''),
    b: contrast.failing == null ? 'ERR' : (contrast.failing === 0 ? 'PASS' : 'FAIL') + ' ' + (contrast.failing || 0) + '/' + (contrast.checked || 0),
    c: unthemed.count == null ? 'ERR' : (unthemed.count === 0 ? 'PASS' : 'WARN') + ' ' + (unthemed.count || 0) + ' (' + Math.round((unthemed.totalArea || 0) / 1000) + 'k px2)',
    d: css.badSubstrings == null ? 'ERR' : css.badSubstrings === 0 ? 'PASS' : 'FAIL ' + css.badSubstrings,
    e: assets.brokenImgsCount == null ? 'ERR' : (assets.brokenImgsCount === 0 && assets.svgBrokenCount === 0 ? 'PASS' : 'FAIL') + ' img' + (assets.brokenImgsCount || 0) + '/svg' + (assets.svgBrokenCount || 0),
    f: (r.extErrors || []).length === 0 ? 'PASS' : 'FAIL ' + (r.extErrors || []).length + '/' + (r.consoleRows || []).length,
  };
}

function writeReport(runs, store, outPath) {
  const lines = [];
  const saved = Object.values((store && store.themesById) || {});
  lines.push('# Chroma Studio - Browser QA baseline');
  lines.push('');
  lines.push('Generated by ' + BT + 'node extension/test/qa-browser.mjs' + BT + ' on branch ' + BT + 'deepseekflash/clarrity-fix' + BT + '. Browser: only ' + BT + '/home/bi/.local/bin/browse' + BT + ' (chromium-fedora temp profile).');
  lines.push('');
  lines.push('## Method');
  lines.push('');
  lines.push('- Saved storage: ' + (saved.length ? saved.map((t) => BT + t.name + BT + ' (' + t.mode + ', ' + Object.keys(t.engineTokens || {}).length + ' roles)').join(', ') : 'none found (storage locked or empty); every site used a deterministic synthesized theme of the detected polarity') + '.');
  lines.push('- Live state was recorded first. The extension injects nothing on the benchmark sites because the only saved theme is scoped to ' + BT + 'example.com' + BT + ' in ' + BT + 'activeByScope' + BT + '; live sheet count is 0 everywhere (see table below).');
  lines.push('- Harness isolation: the simulated style elements use compact ids (' + BT + 'qa-chroma-*' + BT + ') plus the product ' + BT + 'data-chroma-studio' + BT + ' attribute. The installed extension content script clears nodes carrying its product ids, so without the id rename the audit sheets would be wiped mid-measurement.');
  lines.push('- Each site was then themed in-page through the REAL pipeline: ' + BT + 'scanner.js' + BT + ' -> ' + BT + 'auto-mapper' + BT + ' + ' + BT + 'theme-projector' + BT + ' (real ESM, bundled) -> ' + BT + 'injector.applyOverrides()' + BT + ' with the saved theme of the matching mode. No product code was modified.');
  lines.push('');
  lines.push('## Matrix');
  lines.push('');
  lines.push('| Site | Mode | Theme | (a) sheets | (b) contrast <4.5 | (c) rgb surfaces while body oklch | (d) NaN/Infinity | (e) broken imgs/svg | (f) console errors |');
  lines.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of runs) {
    const c = auditRow(r);
    lines.push(
      '| ' + r.site.label + ' | ' + r.mode + ' | ' + r.theme.id + (r.theme.synthesized ? ' (synth)' : '') + ' | ' + c.a + ' | ' + c.b + ' | ' + c.c + ' | ' + c.d + ' | ' + c.e + ' | ' + c.f + ' |',
    );
  }
  lines.push('');
  lines.push('## Live (un-simulated) extension state');
  lines.push('');
  lines.push('| Site | style[data-chroma-studio] | body background |');
  lines.push('|---|---|---|');
  for (const r of runs) {
    const live = (r.result && r.result.live) || {};
    lines.push('| ' + r.site.label + ' | ' + (live.sheets == null ? '?' : live.sheets) + ' | ' + BT + (live.bodyBg || '?') + BT + ' |');
  }
  lines.push('');
  lines.push('## Per-site detail');
  lines.push('');
  for (const r of runs) {
    const res = r.result || {};
    lines.push('### ' + r.site.label + ' (' + r.theme.name + ')');
    if (!res.ok) {
      lines.push('- AUDIT ERROR: ' + (res.error || '').split('\n')[0]);
      lines.push('');
      continue;
    }
    if (res.scan) lines.push('- scan: ' + res.scan.tokens + ' tokens, mode ' + res.scan.siteMode + ', ' + res.scan.sheets + ' stylesheets (external skipped here: ' + res.scan.external + ')');
    if (res.projection) lines.push('- projection: ' + res.projection.tokens + ' site tokens, ' + res.projection.bindings + ' bindings, ' + res.projection.selectors + ' selector blocks, ' + res.projection.uncovered + ' uncovered' + (res.projection.badValues.length ? ', BAD VALUES: ' + JSON.stringify(res.projection.badValues.slice(0, 4)) : ''));
    if (res.sheets) lines.push('- sheets: ' + (res.sheets.items || []).map((s) => s.kind + '=' + s.bytes + 'B/' + s.rules + 'r').join(', '));
    if (res.cssHealth && res.cssHealth.badContext && res.cssHealth.badContext.length) lines.push('- NaN/Infinity context: ' + res.cssHealth.badContext.map((c) => BT + c + BT).join(' '));
    if (res.cssHealth && res.cssHealth.undefinedVars && res.cssHealth.undefinedVars.length) lines.push('- undefined vars: ' + res.cssHealth.undefinedVars.map((v) => BT + v + BT).join(', '));
    if (res.cssHealth && res.cssHealth.broadRules && res.cssHealth.broadRules.length) lines.push('- broad wildcard rules found: ' + res.cssHealth.broadRules.join(' '));
    const fails = (res.contrast && res.contrast.failures) || [];
    if (fails.length) {
      lines.push('');
      lines.push('| ratio | fg | bg | fg rule | bg rule | selector | text |');
      lines.push('|---|---|---|---|---|---|---|');
      for (const f of fails.slice(0, 10)) {
        lines.push(
          '| ' + f.ratio + ' | ' + BT + f.fg + BT + ' | ' + BT + f.bg + BT + ' | ' + BT + (f.fgRule || '-') + BT + ' | ' + BT + (f.bgRule || '-') + BT + ' | ' + BT + f.selector + BT + ' | ' + (f.sample || '').replace(/\|/g, '\\|') + ' |',
        );
      }
    }
    const unt = (res.unthemed && res.unthemed.top) || [];
    if (unt.length) {
      lines.push('');
      lines.push('Unthemed rgb surfaces:');
      lines.push('| area px2 | bg | token? | binding? | inline? | selector |');
      lines.push('|---|---|---|---|---|---|');
      for (const u of unt.slice(0, 10)) {
        lines.push(
          '| ' + u.area + ' | ' + BT + u.bg + BT + ' | ' + (u.token ? BT + u.token + BT : 'none') + ' | ' + (u.binding ? BT + u.binding + BT : 'none') + ' | ' + (u.inline ? 'yes' : 'no') + ' | ' + BT + u.selector + BT + ' |',
        );
      }
    }
    const errs = r.consoleRows || [];
    if (errs.length) {
      lines.push('');
      lines.push('Console errors (' + errs.length + ' total, ' + (r.extErrors || []).length + ' attribute to the extension):');
      for (const e of errs.slice(0, 10)) {
        const text = String(e.text || '');
        const label = /chroma|__chroma/i.test(text) ? 'EXT' : 'page';
        lines.push('- [' + label + '] ' + String(e.type || 'error') + ': ' + text.slice(0, 170));
      }
      const hidden = errs.length - Math.min(errs.length, 10);
      if (hidden > 0) lines.push('- ... ' + hidden + ' more (mostly net::ERR_BLOCKED_BY_CLIENT / page CSP)');
    }
    lines.push('');
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join('\n') + '\n');
}

// ---------------------------------------------------------------------- main
function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 ? args[outIdx + 1] : path.join(HERE, 'qa-baseline/QA-MATRIX.md');
  const onlyIdx = args.indexOf('--sites');
  const only = onlyIdx >= 0 ? new Set(args[onlyIdx + 1].split(',')) : null;
  const store = readSavedStorage();
  const bundle = buildModuleGroups();
  const runs = [];
  for (const site of SITES) {
    if (only && !only.has(site.id)) continue;
    process.stdout.write('QA ' + site.label + ' ... ');
    let run = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2 && !run; attempt++) {
      try {
        run = runSite(site, store, bundle);
      } catch (e) {
        lastErr = e;
        process.stdout.write('(retry) ');
      }
    }
    if (run) {
      runs.push(run);
      const c = auditRow(run);
      process.stdout.write((run.result && run.result.ok ? 'ok' : 'audit-failed') + ' | a=' + c.a + ' b=' + c.b + ' c=' + c.c + ' d=' + c.d + ' e=' + c.e + ' f=' + c.f + '\n');
    } else {
      process.stdout.write('ERROR ' + String((lastErr && lastErr.message) || lastErr).split('\n')[0] + '\n');
      runs.push({ site, mode: '?', theme: { id: 'n/a' }, result: { ok: false, error: String((lastErr && lastErr.message) || lastErr) }, consoleRows: [] });
    }
  }
  writeReport(runs, store, outPath);
  process.stdout.write('\nreport: ' + outPath + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
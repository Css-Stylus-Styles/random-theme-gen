/**
 * verify-parity.mjs - spec-driven checks for Reading Contrast Parity.
 * Assertions come from the SPEC, not from current output. The only tolerance is
 * ±0.05 contrast ratio. Run: node extension/test/verify-parity.mjs (exit 1 on FAIL).
 */
import { harmonizeSiteReadingContrast, harmonizeEngineTextLinkContrast, compositedContrast } from '../src/engine/contrast-harmony.js';
import { getContrastRatio, parseOklch, gamutSafeCss } from '../src/engine/color-math.js';
import { projectThemeToSite } from '../src/bridge/theme-projector.js';
import { generateCohesiveTheme, generateCreativeTheme, buildModeSeed, normalizeGeneratorParams } from '../src/engine/generator.js';
import { resolveTheme } from '../src/engine/resolver.js';

const TOL = 0.05;
const MAX = 21;
const FUZZ_SEED = 20240611;
const ROLLS_PER_MODE = 50;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
  return !!ok;
}
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : String(x));
const ratio = (bg, css) => getContrastRatio(bg, css);
const hasNaN = (v) => typeof v === 'string' && /NaN|Infinity/.test(v);
const anyNaN = (obj) => Object.values(obj).some(hasNaN);
const sameMap = (a, b) => {
  const ka = Object.keys(a || {});
  return ka.length === Object.keys(b || {}).length && ka.every((k) => a[k] === b[k]);
};

// Spec band: [lo*R, hi*R], each bound clamped to [F, 21], then ±TOL on the check.
const bandOf = (R, F, [lo, hi]) => ({
  lo: Math.min(MAX, Math.max(F, lo * R)),
  hi: Math.min(MAX, Math.max(F, hi * R)),
});
const inBand = (r, b) => r >= b.lo - TOL && r <= b.hi + TOL;
const showBand = (b) => `[${f2(b.lo)},${f2(b.hi)}]`;
const LINK_F = (mode) => (mode === 'pastel' ? [0.85, 1.12] : [0.80, 1.15]);
const BODY_F = [0.90, 1.10];
const VISITED_F = [0.74, 1.00];

function tierCheck(label, css, bg, R, F, factors) {
  const r = ratio(bg, css);
  const b = bandOf(R, F, factors);
  return check(`${label} in band ${showBand(b)}`, inBand(r, b), `ratio ${f2(r)}, R ${f2(R)}`);
}

// Hue must be preserved within 2 degrees unless the chroma was gamut-reduced.
function hueAudit(label, before, after) {
  const b = parseOklch(before);
  const a = parseOklch(after);
  if (!b || !a) return check(`${label} parseable after harmonize`, false, `${before} -> ${after}`);
  if (a.c < b.c - 0.002) {
    console.log(`      note: ${label} gamut-clipped (C ${b.c} -> ${a.c}); hue check skipped`);
    return true;
  }
  const dh = Math.abs(((a.h - b.h + 540) % 360) - 180);
  return check(`${label} hue within 2deg`, dh <= 2, `dh ${dh.toFixed(2)}`);
}

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const tok = (key, o = {}) => ({ key, category: 'Text', usedOn: ['color'], bindings: [], formatKind: 'color', ...o });
const bind = (selector, property = 'color') => [{ property, selector }];

const WIKI = { name: 'wiki-pastel-light', bg: 'oklch(0.97 0.012 85)', text: 'oklch(0.22 0.01 250)', link: 'oklch(0.55 0.28 300)', visited: 'oklch(0.50 0.22 320)', mode: 'pastel', floor: 4.5 };
const RICH = { name: 'rich-dark', bg: 'oklch(0.18 0.03 265)', text: 'oklch(0.92 0.02 90)', link: 'oklch(0.80 0.15 240)', visited: 'oklch(0.68 0.14 290)', mode: 'full', floor: 4.5 };

const coreSite = (f) => ({ '--ntb-base-bg': f.bg, '--ntb-base-text': f.text, '--ntb-base-link': f.link, '--visited-link': f.visited });
const coreTokens = () => [
  tok('--ntb-base-text', { bindings: bind('p') }),
  tok('--ntb-base-link', { category: 'Accent', bindings: bind('a') }),
  tok('--visited-link', { category: 'Accent', bindings: bind('a:visited') }),
];

// Reusable link case: bg + body text + one link token.
function runLink({ bg, text, link, mode = 'full', floor = 4.5 }) {
  const site = { '--ntb-base-bg': bg, '--ntb-base-text': text, '--ntb-base-link': link };
  const toks = [tok('--ntb-base-text', { bindings: bind('p') }), tok('--ntb-base-link', { category: 'Accent', bindings: bind('a') })];
  const out = harmonizeSiteReadingContrast(site, toks, {}, { minFloor: floor, mode });
  return { site, out, R: ratio(bg, text) };
}

// Closest-ratio oklch (gamut-safe, as painted) for a target contrast against bg.
function cssAtRatio(bg, c, h, target) {
  let best = null;
  for (let i = 0; i <= 2000; i++) {
    const css = gamutSafeCss(i / 2000, c, h);
    const d = Math.abs(ratio(bg, css) - target);
    if (!best || d < best.d) best = { css, d };
  }
  return best.css;
}

function groupFixtures() {
  console.log('\n== Tier bands on fixtures ==');
  for (const f of [WIKI, RICH]) {
    const site = coreSite(f);
    const out = harmonizeSiteReadingContrast(site, coreTokens(), {}, { minFloor: f.floor, mode: f.mode });
    const R = ratio(f.bg, f.text);
    const b = (src, k) => f2(ratio(f.bg, src[k]));
    console.log(`  ${f.name} R=${f2(R)} | link ${b(site, '--ntb-base-link')} -> ${b(out, '--ntb-base-link')} | visited ${b(site, '--visited-link')} -> ${b(out, '--visited-link')} | body ${f2(ratio(f.bg, site['--ntb-base-text']))} -> ${b(out, '--ntb-base-text')}`);
    tierCheck(`${f.name} body (Tier 1)`, out['--ntb-base-text'], f.bg, R, f.floor, BODY_F);
    tierCheck(`${f.name} link (Tier 2)`, out['--ntb-base-link'], f.bg, R, f.floor, LINK_F(f.mode));
    tierCheck(`${f.name} visited (Tier 3)`, out['--visited-link'], f.bg, R, f.floor, VISITED_F);
    for (const k of ['--ntb-base-link', '--visited-link']) {
      if (out[k] !== site[k]) hueAudit(`${f.name} ${k}`, site[k], out[k]);
    }
    check(`${f.name} no NaN/Infinity in output`, !anyNaN(out));
  }
}

function groupStress() {
  console.log('\n== Gamut stress and two-sided cases ==');
  const stress = [
    ['gamut yellow link', { bg: 'oklch(0.98 0.005 90)', text: 'oklch(0.2 0.01 90)', link: 'oklch(0.9 0.22 105)' }],
    ['gamut deep-blue link', { bg: 'oklch(0.12 0.02 265)', text: 'oklch(0.95 0.01 265)', link: 'oklch(0.25 0.2 265)' }],
  ];
  for (const [name, c] of stress) {
    const { site, out, R } = runLink(c);
    const css = out['--ntb-base-link'];
    const a = parseOklch(css);
    const b = parseOklch(site['--ntb-base-link']);
    tierCheck(name, css, c.bg, R, 4.5, LINK_F('full'));
    check(`${name} no NaN`, !hasNaN(css));
    const dh = a && b ? Math.abs(((a.h - b.h + 540) % 360) - 180) : NaN;
    check(`${name} hue within 2deg (required even if clipped)`, dh <= 2, `dh ${f2(dh)}`);
    check(`${name} chroma > 0.05`, !!(a && a.c > 0.05), `C ${a ? a.c : 'n/a'}`);
  }

  const light = { bg: 'oklch(0.97 0.012 85)' };
  const washed = cssAtRatio(light.bg, 0.03, 300, 1.25);
  check('fixture: washed link ratio ~1.25', Math.abs(ratio(light.bg, washed) - 1.25) <= TOL, `ratio ${f2(ratio(light.bg, washed))}`);
  const wr = runLink({ bg: light.bg, text: WIKI.text, link: washed, mode: 'full' });
  tierCheck('two-sided: washed link lifted', wr.out['--ntb-base-link'], light.bg, wr.R, 4.5, LINK_F('full'));

  const glaringText = cssAtRatio(light.bg, 0.01, 250, 6);
  const neon = cssAtRatio(light.bg, 0.25, 140, 15.5);
  check('fixture: body ~6 and neon ~15.5', Math.abs(ratio(light.bg, glaringText) - 6) <= TOL && Math.abs(ratio(light.bg, neon) - 15.5) <= TOL,
    `text ${f2(ratio(light.bg, glaringText))} neon ${f2(ratio(light.bg, neon))}`);
  const gr = runLink({ bg: light.bg, text: glaringText, link: neon, mode: 'full' });
  tierCheck('two-sided: glaring neon tamed', gr.out['--ntb-base-link'], light.bg, gr.R, 4.5, LINK_F('full'));
}

function groupProtection() {
  console.log('\n== Button safety, non-peers, precedence ==');
  const f = WIKI;
  const extraSite = {
    '--ntb-muted': 'oklch(0.45 0.02 250)',
    '--text-secondary': 'oklch(0.5 0.02 250)',
    '--ntb-heading': 'oklch(0.3 0.05 260)',
    '--ntb-btn-fill': 'oklch(0.6 0.2 250)',
    '--ntb-btn-text': 'oklch(0.97 0 0)',
    '--ntb-link-cta': 'oklch(0.7 0.1 250)',
    '--ntb-link-role': 'oklch(0.7 0.1 150)',
    '--ntb-dual': 'oklch(0.7 0.15 150)',
    '--ntb-border-link': 'oklch(0.9 0.01 85)',
    '--ntb-link-alpha': 'oklch(0.7 0.2 300 / 0.2)',
    '--ntb-link-ctl': f.link,
  };
  const extraToks = [
    tok('--ntb-muted'),
    tok('--text-secondary'),
    tok('--ntb-heading', { bindings: bind('h2') }),
    tok('--ntb-btn-fill', { category: 'Actions', usedOn: ['background-color'], bindings: bind('.btn', 'background-color') }),
    tok('--ntb-btn-text', { category: 'Actions', bindings: bind('.btn') }),
    tok('--ntb-link-cta', { category: 'Accent', bindings: bind('a.btn') }),
    tok('--ntb-link-role', { category: 'Accent', bindings: bind('a[role=button]') }),
    tok('--ntb-dual', { category: 'Accent', usedOn: ['color', 'background-color'], bindings: [{ property: 'color', selector: 'a' }, { property: 'background-color', selector: 'a' }] }),
    tok('--ntb-border-link', { category: 'Borders', usedOn: ['border-color'] }),
    tok('--ntb-link-alpha', { category: 'Accent', bindings: bind('a') }),
    tok('--ntb-link-ctl', { category: 'Accent', bindings: bind('a') }),
  ];
  const site = { ...coreSite(f), ...extraSite };
  const out = harmonizeSiteReadingContrast(site, [...coreTokens(), ...extraToks], {}, { minFloor: f.floor, mode: f.mode });
  check('control --ntb-link-ctl changed (non-vacuous)', out['--ntb-link-ctl'] !== site['--ntb-link-ctl']);
  for (const k of Object.keys(extraSite).filter((k) => k !== '--ntb-link-ctl')) {
    // Translucent links are solved on their COMPOSITED colour (a1b60c1), so an
    // unreadable translucent non-peer is lifted on its own merits. The non-peer
    // contract for those is: the painted result reads, and it is not the control.
    if (/\/\s*0?\.\d+\)|\/\s*0?\.\d+\s*\)/.test(site[k])) {
      const r = compositedContrast(out[k], f.bg);
      check(`protected/non-peer translucent ${k} reads on its surface`, Number.isFinite(r) && r >= 4.5 - 0.005, `${site[k]} -> ${out[k]} (${r})`);
    } else {
      check(`protected/non-peer ${k} unchanged`, out[k] === site[k], `${site[k]} -> ${out[k]}`);
    }
  }

  const locked = harmonizeSiteReadingContrast(coreSite(f), coreTokens(), {}, { lockedKeys: new Set(['--visited-link']), minFloor: 4.5, mode: 'pastel' });
  check('locked --visited-link byte-identical', locked['--visited-link'] === f.visited);
  check('control --ntb-base-link changed under lock (non-vacuous)', locked['--ntb-base-link'] !== f.link);
  const man = harmonizeSiteReadingContrast(coreSite(f), coreTokens(), {}, { manualOverrides: { '--ntb-base-link': f.link }, minFloor: 4.5, mode: 'pastel' });
  check('manualOverride --ntb-base-link byte-identical', man['--ntb-base-link'] === f.link);
  check('control --visited-link changed under manual override', man['--visited-link'] !== f.visited);

  const raw = harmonizeSiteReadingContrast(coreSite(f), coreTokens(), {}, { minFloor: 0, mode: 'full' });
  check('creative raw: harmonizeSite minFloor 0 identical', sameMap(raw, coreSite(f)));
  const engine = resolveTheme(generateCohesiveTheme(normalizeGeneratorParams({ hue: 200, chroma: 0.15, mode: 'dark' })), { lockedTokens: new Set(), tokenLinks: {}, currentParams: {}, preserveBorders: false }).theme;
  check('creative raw: harmonizeEngine minFloor 0 returns same theme', harmonizeEngineTextLinkContrast(engine, { minFloor: 0, mode: 'creative' }) === engine);
}

function groupProjector() {
  console.log('\n== projectThemeToSite contrastFloor 0 ==');
  const engine = resolveTheme(generateCohesiveTheme(normalizeGeneratorParams({ hue: 200, chroma: 0.15, mode: 'light' })), { lockedTokens: new Set(), tokenLinks: {}, currentParams: {}, preserveBorders: false }).theme;
  const scanned = [
    { key: '--ntb-base-bg', value: WIKI.bg, originalOklch: parseOklch(WIKI.bg), usedOn: ['background-color'], bindings: bind('body', 'background-color'), formatKind: 'color', virtualCategory: 'Surfaces' },
    { key: '--ntb-base-text', value: WIKI.text, originalOklch: parseOklch(WIKI.text), usedOn: ['color'], bindings: bind('p'), formatKind: 'color', virtualCategory: 'Text' },
    { key: '--ntb-base-link', value: WIKI.link, originalOklch: parseOklch(WIKI.link), usedOn: ['color'], bindings: bind('a'), formatKind: 'color', virtualCategory: 'Accent' },
    { key: '--ntb-btn-fill', value: 'oklch(0.6 0.2 250)', originalOklch: parseOklch('oklch(0.6 0.2 250)'), usedOn: ['background-color'], bindings: bind('.btn', 'background-color'), formatKind: 'color', virtualCategory: 'Actions' },
  ];
  const opts = { shuffleMode: 'pastel' };
  const off1 = projectThemeToSite(engine, scanned, 'light', null, { ...opts, contrastFloor: 0 });
  const off2 = projectThemeToSite(engine, scanned, 'light', null, { ...opts, contrastFloor: 0 });
  const on = projectThemeToSite(engine, scanned, 'light', null, { ...opts, contrastFloor: 4.5 });
  const offMap = off1.siteTokens || {};
  check('projector floor 0 deterministic', sameMap(offMap, off2.siteTokens || {}));
  check('projector floor 0 has no NaN/Infinity', !anyNaN(offMap));
  check('projector parity only touches link/body keys (btn fill unchanged vs floor 0)', (on.siteTokens || {})['--ntb-btn-fill'] === offMap['--ntb-btn-fill'], `${offMap['--ntb-btn-fill']} vs ${(on.siteTokens || {})['--ntb-btn-fill']}`);
  check('projector floor 4.5 has no NaN/Infinity', !anyNaN(on.siteTokens || {}));
}

function groupFuzz() {
  console.log(`\n== Fuzz (seed ${FUZZ_SEED}, ${ROLLS_PER_MODE} rolls per mode) ==`);
  const rng = mulberry32(FUZZ_SEED);
  const realRandom = Math.random;
  Math.random = rng; // buildModeSeed/generator use Math.random; seed it for reproducibility
  const s = { rolls: 0, checked: 0, oob: 0, nan: 0, minR: Infinity, maxR: -Infinity, details: [] };
  try {
    for (const m of ['full', 'pastel', 'rich', 'creative', 'seed']) {
      const F = m === 'creative' ? 3 : 4.5;
      for (let i = 0; i < ROLLS_PER_MODE; i++) {
        s.rolls++;
        const mode = rng() < 0.5 ? 'light' : 'dark';
        const base = normalizeGeneratorParams({ mode, hue: rng() * 360, chroma: rng() * 0.35 });
        const seed = m === 'full' || m === 'seed' ? base : buildModeSeed(m, base, { siteMode: null, pastelTone: mode });
        const generated = seed.creative ? generateCreativeTheme(seed) : generateCohesiveTheme(seed);
        const res = resolveTheme(generated, { lockedTokens: new Set(), tokenLinks: {}, currentParams: seed, preserveBorders: Boolean(seed.creative) });
        const out = harmonizeEngineTextLinkContrast(res.theme, { minFloor: F, mode: m });
        if (anyNaN(out)) s.nan++;
        const bg = out['--surface-1'];
        const text = out['--text-primary'];
        const marker = out['--accent-marker'];
        if (!bg || !text || !marker) continue;
        s.checked++;
        const R = ratio(bg, text);
        const r = ratio(bg, marker);
        const band = bandOf(R, F, LINK_F(m));
        s.minR = Math.min(s.minR, r / R);
        s.maxR = Math.max(s.maxR, r / R);
        if (!inBand(r, band)) {
          s.oob++;
          if (s.details.length < 5) s.details.push(`${m}#${i} ratio ${f2(r)} band ${showBand(band)} R ${f2(R)} marker ${marker}`);
        }
      }
    }
  } finally {
    Math.random = realRandom;
  }
  console.log(`  rolls=${s.rolls} checked=${s.checked} outOfBand=${s.oob} link/text ratio min=${f2(s.minR)} max=${f2(s.maxR)}`);
  s.details.forEach((d) => console.log(`      out-of-band: ${d}`));
  check(`fuzz: at least 200 rolls (${s.rolls})`, s.rolls >= 200);
  check('fuzz: no NaN/Infinity in any output', s.nan === 0, `nan rolls ${s.nan}`);
  check('fuzz: accent-marker in band for all checked rolls', s.oob === 0, `out-of-band ${s.oob}/${s.checked}`);
}

function groupTiming() {
  console.log('\n== Timing (not pass/fail) ==');
  const f = WIKI;
  const site = coreSite(f);
  const toks = coreTokens();
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) harmonizeSiteReadingContrast(site, toks, {}, { minFloor: f.floor, mode: f.mode });
  const mean = (performance.now() - t0) / 200;
  console.log(`  harmonizeSiteReadingContrast: 200 calls, mean ${mean.toFixed(3)} ms/call`);
}

function group(name, fn) {
  try {
    fn();
  } catch (e) {
    check(`${name} threw`, false, String(e && e.message ? e.message : e));
  }
}

group('fixtures', groupFixtures);
group('stress', groupStress);
group('protection', groupProtection);
group('projector', groupProjector);
group('fuzz', groupFuzz);
group('timing', groupTiming);

const failed = results.filter((r) => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} checks passed, ${failed.length} failed`);
if (failed.length) {
  console.log('FAILURES (verbatim):');
  for (const r of failed) console.log(`  - ${r.name}${r.detail ? ` :: ${r.detail}` : ''}`);
}
process.exitCode = failed.length ? 1 : 0;

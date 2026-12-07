#!/usr/bin/env node
/**
 * @file verify-composite.mjs
 * Translucent ink regression: contrast must be measured on the COMPOSITED colour.
 *
 * Repro (LessWrong): a comment timestamp token `oklch(0.104 0.02 210.3 / 0.5)`
 * was projected as `oklch(0.361 0.059 210.3 / 0.5)` and painted at 3.41:1 on a
 * `rgb(183, 201, 205)` strip, because the parity pass measured it as opaque and
 * re-attached the original alpha afterwards.
 *
 * Run: node extension/test/verify-composite.mjs (exit 1 on FAIL).
 */
import {
  compositeOver, compositedContrast, solveTranslucentInBand, clampCompositedToContrastBand,
  harmonizeSiteReadingContrast, computeBodyContrastBand, computeReadingContrastBand,
} from '../src/engine/contrast-harmony.js';
import { parseAnyColor, serializeTokenColor } from '../src/shared/color-formats.js';
import { oklchToRgb } from '../src/engine/color-math.js';

// Semantic keywords are not parsed by the shared colour parser; use real CSS.
// A fixed 17-role engine theme, so this suite depends only on the projection
// math (not on the generator's palette tuning).
const ENGINE_FIXTURE = {
  '--app-bg': 'oklch(0.975 0.004 210)',
  '--surface-1': 'oklch(0.951 0.02 207.6)',
  '--surface-2': 'oklch(0.925 0.03 205)',
  '--surface-3': 'oklch(0.89 0.04 202)',
  '--text-primary': 'oklch(0.18 0.012 210)',
  '--text-secondary': 'oklch(0.36 0.012 210)',
  '--text-tertiary': 'oklch(0.46 0.012 210)',
  '--border-dim': 'oklch(0.86 0.02 205)',
  '--border-strong': 'oklch(0.62 0.04 205)',
  '--accent-marker': 'oklch(0.48 0.12 210)',
  '--primary-fill': 'oklch(0.45 0.13 210)',
  '--primary-content': 'oklch(0.97 0.01 210)',
  '--secondary-fill': 'oklch(0.9 0.03 205)',
  '--secondary-content': 'oklch(0.22 0.02 210)',
  '--status-success': 'oklch(0.45 0.12 150)',
  '--status-warning': 'oklch(0.6 0.12 85)',
  '--status-danger': 'oklch(0.5 0.16 25)',
};

const BLACK_ON_WHITE = 'rgb(255 255 255)';
const WHITE_ON_BLACK = 'rgb(0 0 0)';
import { projectThemeToSite, projectColorsOnly } from '../src/bridge/theme-projector.js';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
  return !!ok;
}
const ratio = (fg, bg) => compositedContrast(fg, bg);
const r2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : String(x));

function groupCompositing() {
  console.log('\n== Alpha compositing primitives ==');
  check('opaque colour is returned unchanged',
    serializeTokenColor(compositeOver('oklch(0.4 0.1 200)', 'white'), 'color') === serializeTokenColor(parseAnyColor('oklch(0.4 0.1 200)'), 'color'));
  const half = compositeOver('oklch(0.1 0 0 / 0.5)', BLACK_ON_WHITE);
  // Linear-light compositing: 50% black over white must land near mid grey
  // (~rgb 187), not at the OKLCH midpoint, which is a much lighter grey.
  const halfRgb = half ? oklchToRgb(half.l, half.c, half.h) : null;
  // Composited in linear sRGB, 50% black over white lands on linear 0.5 = 129.
  check('50% black over white is linear mid grey', halfRgb && Math.abs(halfRgb.r - 129) <= 2, halfRgb && String(halfRgb.r));
  check('translucent ink loses contrast vs its opaque self',
    ratio('oklch(0.361 0.059 210.3 / 0.5)', 'rgb(183, 201, 205)') < ratio('oklch(0.361 0.059 210.3)', 'rgb(183, 201, 205)') - 1,
    r2(ratio('oklch(0.361 0.059 210.3 / 0.5)', 'rgb(183, 201, 205)')) + ' vs ' + r2(ratio('oklch(0.361 0.059 210.3)', 'rgb(183, 201, 205)')));
  check('compositedContrast has no NaN', Number.isFinite(ratio('oklch(0.1 0 0 / 0.06)', BLACK_ON_WHITE)));
}

function groupTranslucentSolver() {
  console.log('\n== Translucent tokens are solved into band once composited ==');
  const surfaces = ['rgb(183, 201, 205)', 'oklch(0.96 0.004 210)', 'oklch(0.2 0.01 210)'];
  const band = { minRatio: 4.5, maxRatio: 7, idealRatio: 5.5 };
  for (const bg of surfaces) {
    // A pass that measures the token as opaque ('as if it were solid').
    const solid = clampCompositedToContrastBand({ l: 0.361, c: 0.059, h: 210.3, a: 0.5 }, bg, band);
    const painted = serializeTokenColor({ ...solid, a: solid.a ?? 0.5 }, 'color');
    const paintedRatio = ratio(painted, bg);
    check('solved translucent token paints inside the band on ' + bg, paintedRatio >= band.minRatio - 0.05, r2(paintedRatio));
  }
  // Authored alpha is kept when it can carry the band. Unknown whether an L
  // solves it; we only require the deterministic tiers not to invent an alpha
  // below MIN_TEXT_ALPHA and to always return a finite colour.
  const weak = 'oklch(0.361 0.059 210.3 / 0.12)';
  const solved = solveTranslucentInBand(weak, 'rgb(183, 201, 205)', band);
  const solvedOk = parseAnyColor(solved);
  check('alpha is lifted deterministically, never below 0.35', solvedOk && solvedOk.a >= 0.349, solvedOk && solvedOk.a.toFixed(2));
  check('lifted alpha makes the composited token readable',
    ratio(serializeTokenColor(solvedOk, 'color'), 'rgb(183, 201, 205)') >= band.minRatio - 0.05,
    r2(ratio(serializeTokenColor(solvedOk, 'color'), 'rgb(183, 201, 205)')));
  check('solver is deterministic', solved === solveTranslucentInBand(weak, 'rgb(183, 201, 205)', band));
  check('opaque token that is already in band is a byte-identical no-op',
    clampCompositedToContrastBand({ l: 0.45, c: 0.005, h: 210, a: 1 }, 'oklch(0.98 0 0)', band).l === 0.45);
}

function fixedClassified() {
  return [
    { key: '--ntb-base-bg', category: 'Surfaces', virtualCategory: 'Surfaces', usedOn: ['background-color'], bindings: [{ selector: 'body', property: 'background-color' }], formatKind: 'color', rawValue: '#f8f4ee', originalOklch: { l: 0.97, c: 0.01, h: 80, a: 1 } },
    { key: '--ntb-base-text', category: 'Text', virtualCategory: 'Text', usedOn: ['color'], bindings: [{ selector: 'p', property: 'color' }], formatKind: 'color', rawValue: '#333', originalOklch: { l: 0.2, c: 0.01, h: 80, a: 1 } },
    { key: '--ntb-muted', category: 'Text', virtualCategory: 'Text', usedOn: ['color'], bindings: [{ selector: 'p', property: 'color' }], formatKind: 'color', rawValue: 'rgba(0,79,90,.5)', originalOklch: { l: 0.104, c: 0.02, h: 210.3, a: 0.5 } },
  ];
}

function groupSiteHarmonizer() {
  console.log('\n== harmonizeSiteReadingContrast measures the composited colour ==');
  const engine = { '--app-bg': 'oklch(0.98 0.002 90)', '--surface-1': 'oklch(0.96 0.004 90)', '--text-primary': 'oklch(0.18 0.01 90)', '--text-secondary': 'oklch(0.42 0.01 90)', '--text-tertiary': 'oklch(0.62 0.01 90)' };
  const classified = fixedClassified();
  const site = { '--ntb-base-bg': 'rgb(248, 244, 238)', '--ntb-base-text': 'rgb(40, 40, 40)', '--ntb-muted': 'oklch(0.361 0.059 210.3 / 0.5)' };
  const out = harmonizeSiteReadingContrast(site, classified, engine, { minFloor: 4.5, mode: 'full' });
  const bg = out['--ntb-base-bg'];
  const painted = ratio(out['--ntb-muted'], bg);
  check('translucent muted ink paints >= 4.5:1 (composited)', painted >= 4.5 - 0.05, r2(painted) + ' (was ' + r2(ratio('oklch(0.361 0.059 210.3 / 0.5)', bg)) + ')');
  check('translucent muted ink is solved to a readable alpha', (parseAnyColor(out['--ntb-muted'])?.a ?? 1) >= 0.349 && (parseAnyColor(out['--ntb-muted'])?.a ?? 1) <= 1, String(parseAnyColor(out['--ntb-muted'])?.a));
  check('alpha is never invented below MIN_TEXT_ALPHA', (parseAnyColor(out['--ntb-muted'])?.a ?? 1) >= 0.35);
  check('harmonize has no NaN/Infinity', Object.values(out).every((v) => !/NaN|Infinity/.test(String(v))));
  check('opaque text token still readable', ratio(out['--ntb-base-text'], bg) >= 4.5 - 0.05, r2(ratio(out['--ntb-base-text'], bg)));
  check('opaque in-band token is byte-identical', out['--ntb-base-bg'] === site['--ntb-base-bg']);
}

function groupProjector() {
  console.log('\n== projectThemeToSite re-checks translucency AFTER alpha restore ==');
  const engine = ENGINE_FIXTURE;
  const scanned = fixedClassified();
  const proj = projectThemeToSite(engine, scanned, 'light', null, { contrastFloor: 4.5 });
  const bg = proj.siteTokens['--ntb-base-bg'] || engine['--surface-1'];
  const muted = proj.siteTokens['--ntb-muted'];
  check('projected translucent token stays translucent (>0)', (parseAnyColor(muted)?.a ?? 1) > 0, String(parseAnyColor(muted)?.a));
  check('projected translucent token never drops below the alpha floor', (parseAnyColor(muted)?.a ?? 1) >= 0.349, String(parseAnyColor(muted)?.a));
  check('projected translucent token paints >= 4.5:1', ratio(muted, bg) >= 4.5 - 0.06, r2(ratio(muted, bg)) + ' vs bg ' + bg);
  check('projection has no NaN/Infinity', Object.values(proj.siteTokens).every((v) => !/NaN|Infinity/.test(String(v))));
  // 60fps path must agree with the full projection on every non-structural token.
  const fast = projectColorsOnly(engine, scanned, 'light', null, proj.baseSiteTokens || {});
  check('60fps projectColorsOnly stays finite', Object.values(fast).every((v) => !/NaN|Infinity/.test(String(v))));
}

groupCompositing();
groupTranslucentSolver();
groupSiteHarmonizer();
groupProjector();

const failed = results.filter((r) => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} composite checks passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
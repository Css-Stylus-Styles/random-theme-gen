#!/usr/bin/env node
/**
 * @file verify-pairs.mjs
 * Offline checks for solvePairContrast() in src/engine/contrast-harmony.js.
 * Each fixture is a (text, surface) pair that the browser census would report.
 * Every result is re-measured independently with getContrastRatio, so a solver
 * that lies about its ratio fails here. No browser needed.
 *
 * Run: node extension/test/verify-pairs.mjs (exit 1 on FAIL).
 */
import { solvePairContrast, enforcePairFloors } from '../src/engine/contrast-harmony.js';
import { getContrastRatio, gamutSafeCss, rgbToOklch } from '../src/engine/color-math.js';
import { parseAnyColor } from '../src/shared/color-formats.js';

let failed = 0;
let total = 0;
function check(name, ok, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
}

const ok2 = (o) => gamutSafeCss(o.l, o.c, o.h);
const measured = (ink, surface) => getContrastRatio(ok2(surface), ok2(ink));
const rgb = (hex) => rgbToOklch(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));

// name, text hex, surface hex, required ratio, expected outcome
const fixtures = [
  ['black on white already passes', '#000000', '#ffffff', 4.5, 'none'],
  ['grey text on white needs darkening', '#999999', '#ffffff', 4.5, 'ink'],
  ['light text on pale card needs darkening', '#dddddd', '#f4f4f4', 4.5, 'ink'],
  ['white text on mid blue button', '#ffffff', '#3b82f6', 4.5, 'ink'],
  ['dark text on dark card needs lightening', '#222222', '#1a1a1a', 4.5, 'ink'],
  ['mid grey on mid grey, 21:1 impossible', '#777777', '#777777', 21, 'unsolved'],
];

for (const [name, textHex, surfHex, required, expect] of fixtures) {
  const ink = rgb(textHex);
  const surface = rgb(surfHex);
  const res = solvePairContrast({ ink, surface, required });
  const remeasured = measured(res.ink, res.surface);

  check(`${name}: outcome ${expect}`, res.moved === expect, `got ${res.moved}`);
  if (expect === 'unsolved') {
    check(`${name}: reported as not ok`, res.ok === false);
    check(`${name}: does not claim a pass`, remeasured < required, `ratio ${remeasured.toFixed(2)}`);
  } else {
    check(`${name}: meets ${required}:1`, remeasured >= required - 0.01, `ratio ${remeasured.toFixed(2)}`);
    check(`${name}: solver ratio matches independent measure`, Math.abs(res.ratio - remeasured) < 0.05, `${res.ratio.toFixed(2)} vs ${remeasured.toFixed(2)}`);
  }
  if (expect === 'ink') {
    check(`${name}: surface untouched`, res.surface.l === surface.l);
    check(`${name}: ink hue kept`, Math.abs(res.ink.h - ink.h) < 1e-6 || ink.c < 0.005, `${ink.h.toFixed(1)} -> ${res.ink.h.toFixed(1)}`);
  }
  if (expect === 'none') {
    check(`${name}: ink returned unchanged`, res.ink.l === ink.l);
  }
}

// The surface is only moved when the ink alone cannot succeed: black and white
// both top out near 4.6:1 on mid grey, so a 7:1 target forces a surface move.
{
  const ink = rgb('#333333');
  const surface = rgb('#777777');
  const res = solvePairContrast({ ink, surface, required: 7 });
  check('surface branch used when ink alone cannot reach 7:1', res.moved === 'surface', `got ${res.moved}`);
  check('surface branch keeps the ink unchanged', res.ink.l === ink.l);
  check('surface-moved result meets target', measured(res.ink, res.surface) >= 6.99, `ratio ${measured(res.ink, res.surface).toFixed(2)}`);
}

// Target of 1 or less is a no-op.
{
  const res = solvePairContrast({ ink: rgb('#777777'), surface: rgb('#777777'), required: 1 });
  check('required <= 1 is a no-op', res.moved === 'none' && res.ok === true);
}

// enforcePairFloors: the ink of a failing measured pair moves, the surface does not.
{
  const ink = '--ink-grey';
  const surfaceKey = '--surface-white';
  const toks = { [ink]: '#7a7a7a', [surfaceKey]: '#ffffff' };
  const classified = [
    { key: ink, category: 'Text', usedOn: ['body'], formatKind: 'color', rawValue: '#7a7a7a' },
    { key: surfaceKey, category: 'Surfaces', usedOn: ['body'], formatKind: 'color', rawValue: '#ffffff' },
  ];
  const scanned = [
    { key: ink, rawValue: '#7a7a7a', computedValue: 'rgb(122, 122, 122)' },
    { key: surfaceKey, rawValue: '#ffffff', computedValue: 'rgb(255, 255, 255)' },
  ];
  const pairs = [{ tag: 'P', role: 'body', ink: '122,122,122', bg: '255,255,255', ratio: 4.28, fontPx: 16, fontWeight: 400, image: false }];
  const { siteTokens, report } = enforcePairFloors(toks, classified, scanned, pairs);
  const after = parseAnyColor(siteTokens[ink]);
  check('pair floor moves the ink', report.fixed === 1, JSON.stringify(report));
  check('pair floor leaves the surface untouched', siteTokens[surfaceKey] === '#ffffff');
  check('pair floor result meets 4.5:1', measured(after, rgb('#ffffff')) >= 4.49, `ratio ${measured(after, rgb('#ffffff')).toFixed(2)}`);
  check('pair floor reports zero remaining', report.remaining === 0);
}

// enforcePairFloors: a locked ink is never touched; the failure is reported as unsolved.
{
  const ink = '--ink-grey';
  const toks = { [ink]: '#7a7a7a', '--surface-white': '#ffffff' };
  const classified = [
    { key: ink, category: 'Text', usedOn: ['body'], formatKind: 'color', rawValue: '#7a7a7a' },
    { key: '--surface-white', category: 'Surfaces', usedOn: ['body'], formatKind: 'color', rawValue: '#ffffff' },
  ];
  const scanned = [
    { key: ink, rawValue: '#7a7a7a', computedValue: 'rgb(122, 122, 122)' },
    { key: '--surface-white', rawValue: '#ffffff', computedValue: 'rgb(255, 255, 255)' },
  ];
  const pairs = [{ tag: 'P', role: 'body', ink: '122,122,122', bg: '255,255,255', ratio: 4.28, fontPx: 16, fontWeight: 400, image: false }];
  const { siteTokens, report } = enforcePairFloors(toks, classified, scanned, pairs, { lockedKeys: new Set([ink]) });
  check('locked ink is not moved', siteTokens[ink] === '#7a7a7a');
  check('locked ink is reported unsolved', report.unsolved === 1 && report.fixed === 0, JSON.stringify(report));
}

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);

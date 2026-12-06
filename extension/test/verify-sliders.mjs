/**
 * @file verify-sliders.mjs
 * Zero-dependency Node check for the pure slider math: no NaN/undefined in
 * any output, Fine-Tune layer composition, and accent classification parity.
 * Run: node extension/test/verify-sliders.mjs
 */

import assert from 'node:assert/strict';
import { applyFineTuneLayers, defaultFineTuneLayer } from '../src/engine/fine-tune.js';
import {
  ADJUST_DEFAULTS,
  adjustSingleOklch,
  applyUnifiedAdjustments,
  isAccentLikeToken,
  safeOklchOutput,
} from '../src/engine/color-adjust.js';

const base = {
  '--bg': 'oklch(0.16 0.015 260)',
  '--card': 'oklch(0.22 0.02 260)',
  '--text': 'oklch(0.90 0.01 260)',
  '--link': 'oklch(0.68 0.16 240)',
  '--btn-primary': 'oklch(0.58 0.19 250)',
  '--border': 'oklch(0.32 0.015 260)',
  '--warn': 'oklch(0.75 0.15 85)',
};

const meta = new Map([
  ['--bg', { category: 'Surfaces' }],
  ['--card', { category: 'Surfaces' }],
  ['--text', { category: 'Text' }],
  ['--link', { category: 'Accent' }],
  ['--btn-primary', { category: 'Actions' }],
  ['--border', { category: 'Borders' }],
  ['--warn', { category: 'Status' }],
]);

const noNaN = (tokens, label) => {
  for (const [k, v] of Object.entries(tokens)) {
    assert.ok(typeof v === 'string' && !/NaN|undefined|Infinity/.test(v), `${label}: bad CSS for ${k}: ${v}`);
  }
};

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('hue layer: blues move, warn and neutrals untouched, no NaN', () => {
  const layer = defaultFineTuneLayer('hue', { hueStart: 210, hueEnd: 270, featherLeft: 12, featherRight: 12 }, {
    hueShift: 35, chromaGain: 1.2, contrast: 1.4, separation: 1.6, vibrance: 0.35, warmth: 10,
  });
  const { siteTokens } = applyFineTuneLayers(base, [layer]);
  noNaN(siteTokens, 'hue layer');
  assert.notEqual(siteTokens['--link'], base['--link']);
  assert.notEqual(siteTokens['--btn-primary'], base['--btn-primary']);
  assert.equal(siteTokens['--warn'], base['--warn']);
});

check('neutral layer with tint: dark neutrals move, light text untouched, no NaN', () => {
  const layer = defaultFineTuneLayer('neutral', { lMin: 0, lMax: 0.4, lFeather: 0.05, maxChroma: 0.045 }, {
    lightShift: 0.03, contrast: 1.3, separation: 1.5, tintHue: 220, tintChroma: 0.06,
  });
  const { siteTokens } = applyFineTuneLayers(base, [layer]);
  noNaN(siteTokens, 'neutral layer');
  assert.notEqual(siteTokens['--bg'], base['--bg']);
  assert.equal(siteTokens['--text'], base['--text']);
});

check('stacked hue + neutral layers compose, no NaN', () => {
  const hue = defaultFineTuneLayer('hue', { hueStart: 210, hueEnd: 270 }, { hueShift: 35, contrast: 1.4 });
  const neutral = defaultFineTuneLayer('neutral', { lMin: 0, lMax: 0.4 }, { separation: 1.5, tintChroma: 0.06 });
  const { siteTokens } = applyFineTuneLayers(base, [hue, neutral]);
  noNaN(siteTokens, 'stacked layers');
  assert.notEqual(siteTokens['--link'], base['--link']);
  assert.notEqual(siteTokens['--bg'], base['--bg']);
});

check('disabled layer is a no-op', () => {
  const layer = { ...defaultFineTuneLayer('hue', { hueStart: 210, hueEnd: 270 }, { hueShift: 90 }), enabled: false };
  const { siteTokens } = applyFineTuneLayers(base, [layer]);
  assert.deepEqual(siteTokens, base);
});

check('All Colors unified adjustments: no NaN, identity params keep tokens', () => {
  const tuned = applyUnifiedAdjustments(base, { contrast: 1.35, separation: 1.5, dehaze: 0.25 }, meta);
  noNaN(tuned, 'All Colors');
  const identity = applyUnifiedAdjustments(base, { ...ADJUST_DEFAULTS }, meta);
  for (const k of Object.keys(base)) {
    assert.ok(identity[k], `identity dropped ${k}`);
  }
});

check('accent classification: Actions/Accent/Status are accent, Surfaces/Text are not', () => {
  const ok = { l: 0.58, c: 0.19, h: 250 };
  assert.equal(isAccentLikeToken('--btn-primary', ok, meta), true);
  assert.equal(isAccentLikeToken('--link', ok, meta), true);
  assert.equal(isAccentLikeToken('--warn', ok, meta), true);
  assert.equal(isAccentLikeToken('--bg', { l: 0.16, c: 0.015, h: 260 }, meta), false);
  assert.equal(isAccentLikeToken('--text', { l: 0.9, c: 0.01, h: 260 }, meta), false);
});

check('malformed or missing input is sanitised, never NaN', () => {
  const out = adjustSingleOklch({ l: 0.5, c: 0.12, h: 200, a: 1 }, '--link', { contrast: NaN, separation: 1.6 }, {}, meta);
  assert.ok(Number.isFinite(out.l) && Number.isFinite(out.c) && Number.isFinite(out.h));
  const safe = safeOklchOutput({ l: NaN, c: undefined, h: 'x' }, { l: 0.4, c: 0.05, h: 30, a: 1 });
  assert.deepEqual(safe, { l: 0.4, c: 0.05, h: 30, a: 1 });
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${err.message.split('\n')[0]}`);
  }
}
console.log(failed ? `\n${failed} of ${checks.length} checks FAILED` : `\nALL ${checks.length} SLIDER MATH CHECKS PASSED (0 NaN)`);
process.exitCode = failed ? 1 : 0;

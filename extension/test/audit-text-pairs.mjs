#!/usr/bin/env node
/**
 * @file audit-text-pairs.mjs
 * Read-only contrast audit of the PAINTED text pairs on one live page.
 *
 * Runs the real scanner's collectPaintedPairs() in the page, then scores every
 * distinct (ink, effective surface, size, weight) pair with the pure role rules in
 * src/engine/roles.js. Reports how much on-screen text fails its WCAG target, by
 * role. No theme is applied and no stylesheet is touched.
 *
 * Usage: node extension/test/audit-text-pairs.mjs <url>
 * Output: JSON on stdout only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browse, parseResult, execute, executeRaw } from './qa-browser.mjs';
import { inkRoleOf, scorePair } from '../src/engine/roles.js';
import { solvePairContrast } from '../src/engine/contrast-harmony.js';
import { rgbToOklch } from '../src/engine/color-math.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '..');

// Runs in the page: scanner census, plus its own timing of the same walk.
function pageDriver() {
  const sc = window.__ChromaScanner;
  const t0 = performance.now();
  const census = sc.collectPaintedPairs();
  const censusMs = Math.round(performance.now() - t0);
  return JSON.stringify({ census, censusMs, title: document.title });
}

function summarize(data) {
  const { census } = data;
  let totalArea = 0;
  let failArea = 0;
  const byRole = {};
  const worst = [];
  const solved = { none: 0, ink: 0, surface: 0, unsolved: 0 };
  const toOklch = (key) => {
    const [r, g, b] = key.split(',').map(Number);
    return rgbToOklch(r, g, b);
  };
  for (const g of census.pairs) {
    const role = inkRoleOf({ tag: g.tag, role: g.role, isLink: g.isLink, isControl: g.isControl });
    const score = scorePair(g.ratio, role, { fontPx: g.fontPx, fontWeight: g.fontWeight });
    totalArea += g.area;
    byRole[role] = byRole[role] || { area: 0, failArea: 0, groups: 0, failGroups: 0 };
    byRole[role].area += g.area;
    byRole[role].groups++;
    if (!score.pass) {
      failArea += g.area;
      byRole[role].failArea += g.area;
      byRole[role].failGroups++;
      const res = solvePairContrast({ ink: toOklch(g.ink), surface: toOklch(g.bg), required: score.required });
      solved[res.moved]++;
      worst.push({ role, tag: g.tag, ink: g.ink, bg: g.bg, ratio: g.ratio, required: score.required, fontPx: g.fontPx, fontWeight: g.fontWeight, image: g.image, count: g.count, solver: res.moved, solvedRatio: +res.ratio.toFixed(2) });
    }
  }
  for (const r of Object.values(byRole)) r.failShare = r.area ? +(r.failArea / r.area).toFixed(3) : 0;
  worst.sort((a, b) => b.count - a.count);
  return {
    censusMs: data.censusMs,
    scanned: census.scanned,
    sampledRuns: census.sampled,
    distinctPairs: census.groups,
    truncated: census.truncated,
    failingAreaShare: totalArea ? +(failArea / totalArea).toFixed(3) : 0,
    solverOutcomes: solved,
    byRole,
    worst: worst.slice(0, 15),
  };
}

const url = process.argv[2];
if (!url) {
  console.error('usage: node extension/test/audit-text-pairs.mjs <url>');
  process.exit(2);
}
const tab = parseResult(browse(['navigate', url])).tab;
try {
  execute(tab, 'await page.waitForLoadState("load"); await page.waitForTimeout(1500); return await page.evaluate(() => JSON.stringify({ok: true}))');
  const src = fs.readFileSync(path.join(EXT, 'src/content/scanner.js'), 'utf8');
  executeRaw(tab, 'await page.evaluate(() => {\n' + src + '\n})', { timeout: 120000 });
  const raw = execute(tab, 'return await page.evaluate(() => {\nreturn (' + pageDriver.toString() + ')();\n})', { timeout: 120000 });
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  console.log(JSON.stringify(summarize(data), null, 1));
} finally {
  try { browse(['tabs', 'close', '--tab', String(tab)]); } catch {}
}

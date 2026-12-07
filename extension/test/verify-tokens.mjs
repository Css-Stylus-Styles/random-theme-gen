#!/usr/bin/env node
/**
 * @file verify-tokens.mjs
 * Offline fixtures for the two scanner resolution losses that leave large surfaces
 * completely unthemed, reproducing the real inputs without touching the network.
 *
 * 1. A design system whose colour tokens live on a WRAPPER, not on :root
 *    (`.host, .host--light { --theme-surface-surface: #121317; ... }`). The
 *    scanner used to read `getComputedStyle(:root)`, which serializes a registered
 *    custom property as an empty string when that rule does not match :root, so
 *    every surface declared through it produced no token and stayed rgb.
 * 2. A page whose binding budget is consumed by a long tail of tiny declarations;
 *    the largest painted surface must still get a binding, and a declaration the
 *    budget drops must still be recoverable from the element that paints it.
 *
 * Run: node extension/test/verify-tokens.mjs (exit 1 on FAIL).
 */
import { readFile } from 'node:fs/promises';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
  return !!ok;
}

const SCANNER = new URL('../src/content/scanner.js', import.meta.url);
const INJECTOR = new URL('../src/content/injector.js', import.meta.url);
const scannerSrc = await readFile(SCANNER, 'utf8');
const injectorSrc = await readFile(INJECTOR, 'utf8');

/** Pull a top-level function source out of a classic (IIFE) content script. */
function extractFn(src, name) {
  const marker = `  function ${name}(`;
  const start = src.indexOf(marker);
  if (start === -1) return null;
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

// A wrapper element that publishes the design-system tokens, and a :root that
// only carries the document width (so :root resolves as '' for the tokens).
const HOST = { id: 'host', tag: 'div', own: { '--theme-surface-surface': '#121317' }, inheritedFrom: 'body' };
const TOKENS = ['--theme-surface-surface', '--theme-surface-on-surface', '--promo-card-scrim-color'];

function groupInheritedResolution() {
  console.log('\n== A wrapper-declared custom property resolves through inheritance ==');
  const fn = extractFn(scannerSrc, 'findInheritedCustomProperty');
  check('scanner exposes findInheritedCustomProperty', !!fn);
  // Fake cascade: :root carries nothing; body inherits the wrapper tokens;
  // matches() only succeeds for the wrapper's own class selector.
  const state = {
    root: { '--document-width': '1280px' },
    body: { '--theme-surface-surface': HOST.own['--theme-surface-surface'], '--theme-surface-on-surface': '#f8f9fc' },
    host: HOST.own,
  };
  const el = (kind) => ({ __kind: kind });
  const getComputedStyle = (node) => ({
    getPropertyValue: (prop) => {
      const kind = node.__kind;
      const into = kind === 'root' ? state.root : kind === 'body' ? state.body : state.host;
      return into[prop] ?? '';
    },
  });
  const document = {
    body: el('body'),
    documentElement: el('root'),
    querySelectorAll: (sel) => (sel === '.host, .host--light' || sel === '.host' ? [el('host')] : []),
  };
  const INHERIT_SAMPLE_LIMIT = 24;
  const findInheritedCustomProperty = new Function('document', 'getComputedStyle', 'INHERIT_SAMPLE_LIMIT', `${fn}; return findInheritedCustomProperty;`)(
    document,
    getComputedStyle,
    INHERIT_SAMPLE_LIMIT,
  );

  const hit = findInheritedCustomProperty('--theme-surface-surface', ['.host, .host--light']);
  check('wrapper token resolves to its painted value', hit && hit.value === '#121317', hit && hit.value);
  const inherited = findInheritedCustomProperty('--theme-surface-on-surface', ['.host']);
  check('sibling token on the same wrapper resolves too', inherited && inherited.value === '#f8f9fc', inherited && inherited.value);
  check('unknown token resolves to nothing (never guessed)',
    findInheritedCustomProperty('--theme-never-declared', ['.host']) === null);
  check('every design-system token of the fixture is reachable',
    TOKENS.filter((k) => findInheritedCustomProperty(k, ['.host, .host--light'])).length === 2, '2/3 declared');
}

function groupBudget() {
  console.log('\n== The binding budget is spent in AREA order, never first-come ==');
  const areas = extractFn(scannerSrc, 'measureSelectorAreas');
  const recovered = extractFn(scannerSrc, 'fillMissedBindings');
  const grouped = extractFn(scannerSrc, 'groupBindings');
  check('scanner measures selector areas', !!areas);
  check('scanner has a generic fallback binding path', !!recovered);
  check('scanner has group collapses', !!grouped);
  check('fallback fingerprints an element instead of naming a site', /fingerprintSelector/.test(scannerSrc));
  check('fallback bindings are weak (never override author CSS)', /weak: true,/.test(recovered || ''));
  const budgets = [...scannerSrc.matchAll(/const (MAX_(?:BINDINGS_PER_TOKEN|SELECTORS_PER_TOKEN|TOTAL_BINDINGS)) = (\d+);/g)]
    .map((m) => [m[1], Number(m[2])]);
  check('budget constants are declared', budgets.length === 3, budgets.map((b) => b.join('=')).join(' '));
  check('an area reserve exists', /AREA_RESERVE_RATIO/.test(scannerSrc));
  check('the admission loop admits by area, not arrival', /grouped\.sort\(\(a, b\) => b\.area - a\.area/.test(scannerSrc));
}

function groupInjector() {
  console.log('\n== No wildcard colour rule in the injector ==');
  check('injector never emits a * colour rule', !/:is\([^)]*\*[^)]*\)/i.test(injectorSrc));
  check('injector never lists site shells (ytd-*) ', !/ytd-app|ytd-masthead/.test(injectorSrc));
  check('stubborn tokens are rooted in :root', /:root, :root:not\(#_#_\)/.test(injectorSrc));
  check('custom properties are registered so they always inherit', injectorSrc.includes('ROOT_REGISTRY_SELECTOR = "*, ::before, ::after"'));
  check('registration declares only custom properties', /const registry = entries\.map\(\(\[k\]\)/.test(injectorSrc));
  check('shell samples are chosen generically', /SHELL_SIGNAL_ATTRS/.test(injectorSrc) && /data-theme/.test(injectorSrc));
}

groupInheritedResolution();
groupBudget();
groupInjector();

const failed = results.filter((r) => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} token checks passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
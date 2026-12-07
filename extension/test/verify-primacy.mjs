// Primacy filter in the site-token list: unpainted tokens and alias followers
// are hidden by default; searching or "show all" lifts the filter.
import { renderSiteTokensMarkup } from '../src/ui/studio-views.js';

let pass = 0;
let fail = 0;
const check = (name, ok) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
};

const tok = (key, paintArea, inkHits, extra = {}) => ({
  key,
  category: 'Surfaces',
  nickname: '',
  rawValue: '#fff',
  computedValue: '#fff',
  originalOklch: { l: 1, c: 0, h: 0, a: 1 },
  formatKind: 'hex',
  sourceType: 'css',
  bindings: [],
  usedOn: [],
  paintArea,
  inkHits,
  ...extra,
});

const tokens = [
  tok('--painted-a', 900, 0),
  tok('--alias-of-a', 900, 0, { sameColorAs: '--painted-a' }),
  tok('--ink-only', 0, 4),
  tok('--unused', 0, 0),
  tok('--legacy', undefined, undefined),
];
const siteTokens = {};
const meta = { customCategories: [], locked: [], pins: {}, links: {}, manualOverrides: {} };
const render = (opts = {}) => renderSiteTokensMarkup(tokens, siteTokens, meta, opts);
const has = (html, key) => html.includes(`data-site-token="${key}"`);

const def = render();
check('painted token shown by default', has(def, '--painted-a'));
check('ink-only token shown by default', has(def, '--ink-only'));
check('unpainted token hidden by default', !has(def, '--unused'));
check('alias follower hidden by default', !has(def, '--alias-of-a'));
check('token without census fields stays visible', has(def, '--legacy'));
check('default note offers show-all', def.includes('data-site-show-all="1"'));

const searched = render({ searchQuery: 'unused' });
check('search lifts primacy filter', has(searched, '--unused'));

const all = render({ showAll: true });
check('show all includes unpainted', has(all, '--unused'));
check('show all includes alias follower', has(all, '--alias-of-a'));
check('show all offers painted-only toggle', all.includes('data-site-show-all="0"'));

console.log(`\nSUMMARY: ${pass}/${pass + fail} primacy checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

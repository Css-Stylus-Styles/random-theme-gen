import { harmonizeSiteReadingContrast, isInlineLinkToken, isBodyTextToken } from '../src/engine/contrast-harmony.js';
import { getContrastRatio } from '../src/engine/color-math.js';
const cases = {
  'wiki-pastel-light': { bg:'oklch(0.97 0.012 85)', text:'oklch(0.22 0.01 250)', link:'oklch(0.55 0.28 300)', visited:'oklch(0.50 0.22 320)', p:'oklch(0.30 0.05 200)', mode:'pastel' },
  'rich-dark':        { bg:'oklch(0.18 0.03 265)', text:'oklch(0.92 0.02 90)', link:'oklch(0.80 0.15 240)', visited:'oklch(0.68 0.14 290)', p:'oklch(0.85 0.06 150)', mode:'full' },
  'sat-yellow-light': { bg:'oklch(0.98 0.005 90)', text:'oklch(0.2 0.01 90)', link:'oklch(0.9 0.22 105)', visited:'oklch(0.85 0.2 100)', p:'oklch(0.25 0.02 90)', mode:'full' },
  'deep-blue-dark':   { bg:'oklch(0.12 0.02 265)', text:'oklch(0.95 0.01 265)', link:'oklch(0.25 0.2 265)', visited:'oklch(0.22 0.2 295)', p:'oklch(0.9 0.02 265)', mode:'full' },
};
for (const [name,c] of Object.entries(cases)) {
  const toks = [
    { key:'--ntb-base-text', category:'Text', usedOn:['color'], bindings:[], formatKind:'color' },
    { key:'--link', virtualRole:'link', category:'Accent', usedOn:['color'], bindings:[], formatKind:'color' },
    { key:'--visited-link', category:'Accent', usedOn:['color'], bindings:[], formatKind:'color' },
    { key:'--body-p', category:'Text', usedOn:['color'], bindings:[{property:'color',selector:'p'}], formatKind:'color' },
  ];
  const site = { '--ntb-base-bg': c.bg, '--ntb-base-text': c.text, '--link': c.link, '--visited-link': c.visited, '--body-p': c.p };
  const out = harmonizeSiteReadingContrast(site, toks, {}, { minFloor: 4.5, mode: c.mode });
  const r = (v) => getContrastRatio(c.bg, v).toFixed(2);
  console.log(name, 'text', r(c.text), 'link', r(site['--link']), '->', r(out['--link']), out['--link'], 'visited', r(site['--visited-link']), '->', r(out['--visited-link']), 'body', r(site['--body-p']), '->', r(out['--body-p']));
}

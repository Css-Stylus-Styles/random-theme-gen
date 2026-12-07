import { generateCohesiveTheme, generateCreativeTheme, buildModeSeed } from '../src/engine/generator.js';
import { resolveTheme } from '../src/engine/resolver.js';
import { harmonizeEngineTextLinkContrast } from '../src/engine/contrast-harmony.js';
import { getContrastRatio } from '../src/engine/color-math.js';
let n=0, bad=0, minR=99, maxR=0, worst=null;
for (const mode of ['pastel','rich','creative']) for (let i=0;i<100;i++) {
  const base = { hue: Math.random()*360, chroma: Math.random()*0.35, mode: Math.random()<0.5?'light':'dark' };
  const seed = buildModeSeed(mode, base, { pastelTone: Math.random()<0.5?'light':'dark', siteMode: null }) || { ...base, ...(mode==='full'?{}:{}) };
  const theme = seed.creative ? generateCreativeTheme(seed) : generateCohesiveTheme(seed);
  const res = resolveTheme(theme, { lockedTokens:new Set(), tokenLinks:{}, currentParams:seed, preserveBorders: !!seed.creative });
  const out = harmonizeEngineTextLinkContrast(res.theme, { minFloor:4.5, mode: mode==='pastel'?'pastel':'full' });
  const bg = out['--surface-1'], txt = out['--text-primary'], link = out['--accent-marker'];
  if (!bg || !txt || !link) continue;
  n++;
  const tr = getContrastRatio(bg, txt), lr = getContrastRatio(bg, link);
  const band = mode==='pastel'?[0.85,1.12]:[0.80,1.15];
  const ok = lr >= Math.min(band[0]*tr, 21)-0.05 && lr <= Math.min(band[1]*tr,21)+0.05;
  if (!ok) { bad++; if (!worst) worst = {mode, tr:tr.toFixed(2), lr:lr.toFixed(2), bg, link}; }
  minR=Math.min(minR,lr/tr); maxR=Math.max(maxR,lr/tr);
}
console.log({n, bad, ratioRange:[minR.toFixed(3),maxR.toFixed(3)], worst});

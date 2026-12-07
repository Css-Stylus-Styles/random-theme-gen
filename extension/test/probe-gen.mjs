import { generateCohesiveTheme, generateCreativeTheme, buildModeSeed } from '../src/engine/generator.js';
import { resolveTheme } from '../src/engine/resolver.js';
const seed = buildModeSeed('pastel', { hue: 200, chroma: 0.12, mode: 'light' }, { pastelTone: 'light', siteMode: 'light' });
const t = generateCohesiveTheme(seed);
console.log(Object.keys(t).join(' '));
console.log(t['--surface-1'], t['--text-primary'], t['--accent-marker'], t['--link'] || '', t['--primary-fill']);

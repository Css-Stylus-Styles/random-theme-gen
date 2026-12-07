import { clampCompositedToContrastBand, solveTranslucentInBand, compositeOver } from '../src/engine/contrast-harmony.js';
import { parseAnyColor, serializeTokenColor } from '../src/shared/color-formats.js';
const band={minRatio:4.5,maxRatio:7,idealRatio:5.5};
const bg='rgb(183, 201, 205)';
const out = clampCompositedToContrastBand({l:0.361,c:0.059,h:210.3,a:0.5}, bg, band);
console.log('clamp', JSON.stringify(out));
const out2 = solveTranslucentInBand('oklch(0.361 0.059 210.3 / 0.5)', bg, band);
console.log('solve', JSON.stringify(out2));
console.log('orig', JSON.stringify(parseAnyColor('oklch(0.361 0.059 210.3 / 0.5)')));
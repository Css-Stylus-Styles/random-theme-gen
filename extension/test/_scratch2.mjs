
import fs from 'node:fs';
let src = fs.readFileSync('/home/bi/Code/archive/random-theme-gen/extension/src/engine/generator.js','utf8');
const s0 = src.indexOf('function buildInkLadder');
const e = src.indexOf('export function generateToneLadderTheme');
const body = src.slice(s0, e);
fs.writeFileSync('extension/test/_dbg_tmp.mjs', 'import { getContrastRatio, gamutSafeCss, maxSrgbChroma, parseOklch } from "../src/engine/color-math.js";\nconst clamp=(v,a,b)=>Math.min(Math.max(v,a),b);\nfunction fitChroma(l,h,want){return clamp(Math.min(want,maxSrgbChroma(l,h)*0.92),0,0.4);}\n' + body + '\nexport function DBG(seedL,hue,c,surfaces,spec,tone){ return buildInkLadder(seedL,hue,c,surfaces,spec,tone,surfaces[0]); }\n');

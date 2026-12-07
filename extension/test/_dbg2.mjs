import { getContrastRatio, gamutSafeCss, maxSrgbChroma, parseOklch } from "../src/engine/color-math.js";
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
function fitChroma(l, h, want) {
  const w = Math.max(0, Number.isFinite(want) ? want : 0);
  return clamp(Math.min(w, maxSrgbChroma(l, h) * 0.92), 0, w);
}
export function solveDebug(bg, seedL, hue, target, chroma) {
  const towardBg = seedL > 0.5 ? 1 : -1;
  const log = [];
  for (let d = 0; d <= 900; d += 1) {
    for (const sgn of [-towardBg, towardBg]) {
      const l = Math.round((seedL + sgn * d * 0.001) * 1000) / 1000;
      if (l < 0 || l > 1) continue;
      const css = gamutSafeCss(l, fitChroma(l, hue, chroma), hue);
      const r = getContrastRatio(bg, css);
      if (d < 3) log.push([d, sgn, l, css, r]);
      if (r >= target) return log;
    }
  }
  return log;
}

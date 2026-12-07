import { getContrastRatio, gamutSafeCss, maxSrgbChroma, parseOklch } from "../src/engine/color-math.js";
const clamp=(v,a,b)=>Math.min(Math.max(v,a),b);
function fitChroma(l,h,want){return clamp(Math.min(want,maxSrgbChroma(l,h)*0.92),0,0.4);}
function buildInkLadder(seedL, hue, maxChroma, surfaces, spec, tone, bgCss) {
  const bg = bgCss || surfaces[0];
  const steps = spec.textSteps;
  // Tertiary must still clear the reading floor on the LEAST favourable surface,
  // and every tier must sit a fixed factor below the one above it.
  const worst = clamp(Math.min(...surfaces.map((s) => getContrastRatio(bg, s))), 1, 1.6);
  const rt = Math.max(spec.readingFloor * worst, 3.2);
  // The achievable primary ceiling shrinks with the surface contrast: on a flat
  // light page black only reaches ~15:1, so the ideal 8:1 x 1.8 x 1.18 ladder is
  // capped to (ceiling - headroom) while every tier keeps its floor.
  const ceiling = getContrastRatio(bg, gamutSafeCss(seedL > 0.5 ? 1 : 0, 0, hue));
  const cap = Math.max(spec.textPrimaryFloor, ceiling * 0.8);
  const rp = Math.min(Math.max(spec.textPrimaryFloor, rt * steps['primary-secondary'] * steps['secondary-tertiary']), cap);
  const rs = Math.max(spec.readingFloor, rp / steps['primary-secondary']);
  const rtOut = Math.max(spec.readingFloor * worst, rs / steps['secondary-tertiary']);
  const towardBg = seedL > 0.5 ? 1 : -1; // the seed side that lowers contrast
  const solve = (target, chroma) => {
    // Never stop early: when the near direction runs past [0,1] the far one must
    // still be explored (a high-L seed on a light page must not stay clamped).
    for (let d = 0; d <= 900; d += 1) {
      for (const sgn of [-towardBg, towardBg]) {
        const l = Math.round((seedL + sgn * d * 0.001) * 1000) / 1000;
        if (l < 0 || l > 1) continue;
        const css = gamutSafeCss(l, fitChroma(l, hue, chroma), hue);
        if (d>=894) console.log("try", d, sgn, l, css, getContrastRatio(bg, css), target); if (getContrastRatio(bg, css) >= target) return css;
      }
    }
    return gamutSafeCss(seedL > 0.5 ? 1 : 0, 0, hue);
  };
  const neutralC = Math.min(maxChroma, tone === 'dark' ? 0.008 : 0.012);
  const candidates = [
    [solve(rp, maxChroma), solve(rs, maxChroma * 0.92), solve(rtOut, maxChroma * 0.84)],
    [solve(rp, neutralC), solve(rs, neutralC), solve(rtOut, neutralC)],
    [solve(rp, 0.0025), solve(rs, 0.0025), solve(rtOut, 0.0025)],
    [solve(rp, 0), solve(rs, 0), solve(rtOut, 0)],
  ];
  const strongest = (set) => Math.max(...set.map((css) => getContrastRatio(bg, css)));
  for (const set of candidates) {
    if (strongest(set) <= rp * 1.8) return set;
  }
  return candidates[candidates.length - 1];
}

/**
 * Tone-aware ladder shared by FULL and RICH. The absolute tables below are the
 * spec (palette-invariants)’s minimum deltas at their canonical spacing; the
 * seed shifts every rung, the anchors move the black/white ends, and dark/light
 * are the same table read from opposite ends of the tone axis.
 */

export function DBG(seedL,hue,c,surfaces,spec,tone){ return buildInkLadder(seedL,hue,c,surfaces,spec,tone,surfaces[0]); }

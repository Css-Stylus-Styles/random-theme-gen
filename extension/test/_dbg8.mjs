import { getContrastRatio, gamutSafeCss, maxSrgbChroma, parseOklch } from "../src/engine/color-math.js";
const clamp=(v,a,b)=>Math.min(Math.max(v,a),b);
function fitChroma(l,h,want){const w=Math.max(0,Number.isFinite(want)?want:0);return clamp(Math.min(w,maxSrgbChroma(l,h)*0.92),0,w);}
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
  const solve = (target, chroma) => {
    // Finite 2-unit search from the seed over the whole OKLCH range. The nearer
    // side wins; when its endpoint is fully searched (up to exactly 1 unit away)
    // we are guaranteed to reach the far endpoint, so no direction is cut short.
    const fits = (l) => {
      const css = gamutSafeCss(l, fitChroma(l, hue, chroma), hue);
      return surfaces.every((s) => getContrastRatio(s, css) >= target) ? css : null;
    };
    const limit = Math.ceil(Math.abs(1 - seedL) * 1000) + 1000;
    for (let i = 1; i <= limit; i += 1) {
      for (const l of [seedL + i / 1000, seedL - i / 1000]) {
        if (l < 0 || l > 1) continue;
        const __q = Math.round(l * 1000) / 1000; const hit = fits(__q); if (!hit && i < 3 && (globalThis.__k=(globalThis.__k||0)+1) < 9) console.log("MISS", i, l, __q, target, surfaces.map(s=>getContrastRatio(s, gamutSafeCss(__q, fitChroma(__q, hue, chroma), hue))));
        if (hit) return hit;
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

export { buildInkLadder };

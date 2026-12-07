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
  /**
   * Every quantized L whose ink clears `target` on ALL surfaces, in the order
   * they would be painted: the candidate nearest the seed first (so the palette
   * keeps its intended tint), then further away. Tiers pick from this list by
   * RATIO, which is what the ladder contract is about - never by raw L.
   */
  const candidatesAt = (target, chroma) => {
    const out = [];
    const dir = seedL > 0.5 ? -1 : 1; // away from the background first
    for (let i = 0; i <= 1000; i += 1) {
      for (const l of [seedL + dir * (i / 1000), seedL - dir * (i / 1000)]) {
        const q = Math.round(l * 1000) / 1000;
        if (q < 0 || q > 1) continue;
        const css = gamutSafeCss(q, fitChroma(q, hue, chroma), hue);
        if (surfaces.every((s) => getContrastRatio(s, css) >= target)) out.push({ l: q, css });
      }
      if (out.length >= 900) break;
    }
    return out;
  };
  /** Pick the first candidate whose worst-surface ratio is >= target. */
  const solve = (target, chroma) => {
    const list = candidatesAt(target, chroma);
    if (list.length) {
      return list.reduce((a, b) =>
        Math.min(...surfaces.map((s) => getContrastRatio(s, a.css))) >= Math.min(...surfaces.map((s) => getContrastRatio(s, b.css))) ? a : b,
      ).css;
    }
    return gamutSafeCss(seedL > 0.5 ? 1 : 0, 0, hue);
  };
  // Tiers must be DISTINCT and ordered: each lower tier is forced a real L step
  // past the one above it, so a high-contrast seed cannot collapse the ladder
  // into one role. `minStep` is the L distance the tier pair must span.
  const dirToInk = seedL > 0.5 ? -1 : 1; // ink built away from the background
  const minStep = spec.textMinStepL || 0.022;
  const pushPast = (css, prevCss, k) => {
    const cur = parseOklch(css);
    const prev = parseOklch(prevCss);
    if (!cur || !prev) return css;
    const need = prev.l + dirToInk * minStep * k;
    const l = dirToInk > 0 ? Math.max(cur.l, need) : Math.min(cur.l, need);
    return gamutSafeCss(clamp(l, 0, 1), cur.c, cur.h);
  };
  const ladderAt = (c1, c2, c3) => {
    const tp = solve(rp, c1);
    const ts = pushPast(solve(rs, c2), tp, 1);
    const tt = pushPast(solve(rtOut, c3), ts, 1);
    return [tp, ts, tt];
  };
  const neutralC = Math.min(maxChroma, tone === 'dark' ? 0.008 : 0.012);
  const candidates = [
    ladderAt(maxChroma, maxChroma * 0.92, maxChroma * 0.84),
    ladderAt(neutralC, neutralC, neutralC),
    ladderAt(0.0025, 0.0025, 0.0025),
    ladderAt(0, 0, 0),
  ];
  // Accept the first candidate whose PRIMARY tier does not overshoot: the ladder
  // must land near its target on every surface, not pinned at the extreme.
  console.log("rp", rp, "rs", rs, "rtOut", rtOut, "ceiling", ceiling.toFixed(2), JSON.stringify(candidates)); const primaryRatio = (set) => Math.max(...surfaces.map((s) => getContrastRatio(s, set[0])));
  for (const set of candidates) {
    if (primaryRatio(set) <= rp * 1.25) return set;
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

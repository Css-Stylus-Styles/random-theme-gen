/**
 * @file color-math.js
 * Responsibility: Full OKLCH / sRGB color math, gamut clipping & reduction,
 * WCAG 2.x contrast calculations, harmony hue computation, and 10-step ramp
 * palette generation.
 *
 * Public contract:
 * - Preserves every mathematical function from `custom-theme-builder.js`:
 *   `oklchToRgb`, `rgbToOklch`, `hexToOklch`, `roundedOklch`, `oklchToCss`,
 *   `oklchToHex`, `rgbToHex`, `hexToRgb`, `linearRgb`, `isGamutClipped`,
 *   `parseOklch`, `parseColor`, `srgbLuminance`, `getContrastRatio`,
 *   `normaliseHue`, `maxSrgbChroma`, `pastelHueLightnessBoost`, `gamutSafeCss`,
 *   `safeInterpolate`, `generateAdvancedPalette`, `generateHarmonies`, `randomInRange`.
 *
 * Design notes:
 * - `gamutSafeCss` quantizes to the CSS 0.001 / 0.1-degree grid BEFORE
 *   gamut reduction so the serialized string is guaranteed sRGB-safe when painted.
 */

export const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

export function normaliseHue(h) {
  return ((h % 360) + 360) % 360;
}

export function srgbTransfer(v) {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export function srgbTransferInv(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function oklchToRgb(l, c, h) {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.2914855480 * b;
  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;
  const r = clamp(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3, 0, 1);
  const g = clamp(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3, 0, 1);
  const bl = clamp(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3, 0, 1);
  return {
    r: Math.round(srgbTransfer(r) * 255),
    g: Math.round(srgbTransfer(g) * 255),
    b: Math.round(srgbTransfer(bl) * 255),
  };
}

export function roundedOklch(l, c, h) {
  return {
    l: clamp(Math.round(l * 1000) / 1000, 0, 1),
    c: clamp(Math.round(c * 1000) / 1000, 0, 0.4),
    h: normaliseHue(Math.round(h * 10) / 10),
  };
}

export function oklchToCss(l, c, h) {
  const q = roundedOklch(l, c, h);
  return `oklch(${q.l} ${q.c} ${q.h})`;
}

export function rgbToHex(r, g, b) {
  return (
    '#' +
    [r, g, b]
      .map((x) => {
        const s = clamp(Math.round(x), 0, 255).toString(16);
        return s.length === 1 ? '0' + s : s;
      })
      .join('')
  );
}

export function oklchToHex(l, c, h) {
  const { r, g, b } = oklchToRgb(l, c, h);
  return rgbToHex(r, g, b);
}

export function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
  if (m) return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
  const s = /^#?([a-f\d])([a-f\d])([a-f\d])$/i.exec(hex || '');
  if (s) return { r: parseInt(s[1] + s[1], 16), g: parseInt(s[2] + s[2], 16), b: parseInt(s[3] + s[3], 16) };
  return { r: 0, g: 0, b: 0 };
}

export function rgbToOklch(r, g, b) {
  const lr = srgbTransferInv(r / 255);
  const lg = srgbTransferInv(g / 255);
  const lb = srgbTransferInv(b / 255);
  const l_ = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m_ = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s_ = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l3 = Math.cbrt(l_);
  const m3 = Math.cbrt(m_);
  const s3 = Math.cbrt(s_);
  const L = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3;
  const a = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3;
  const bb = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3;
  let h = (Math.atan2(bb, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c: Math.sqrt(a * a + bb * bb), h };
}

export function hexToOklch(hex) {
  const { r, g, b } = hexToRgb(hex);
  return rgbToOklch(r, g, b);
}

export function linearRgb(l, c, h) {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.2914855480 * b;
  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3,
  ];
}

export function isGamutClipped(l, c, h) {
  return linearRgb(l, c, h).some((v) => v < -0.001 || v > 1.001);
}

export function parseOklch(str) {
  if (typeof str !== 'string' || !str.startsWith('oklch')) return null;
  const m = str.match(/oklch\(([-+\d.]+)\s+([-+\d.]+)\s+([-+\d.]+)(?:\s*\/\s*([-+\d.%]+))?\)/);
  if (!m) return null;
  const l = parseFloat(m[1]);
  const c = parseFloat(m[2]);
  const h = parseFloat(m[3]);
  if ([l, c, h].some((v) => !Number.isFinite(v))) return null;
  return { l, c, h };
}

export function parseColor(str) {
  if (typeof str !== 'string') return { r: 0, g: 0, b: 0 };
  if (str.startsWith('#')) return hexToRgb(str);
  const ok = parseOklch(str);
  return ok ? oklchToRgb(ok.l, ok.c, ok.h) : { r: 0, g: 0, b: 0 };
}

export function srgbLuminance({ r, g, b }) {
  const f = (v) => {
    const vn = v / 255;
    return vn <= 0.03928 ? vn / 12.92 : Math.pow((vn + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function getContrastRatio(a, b) {
  const l1 = srgbLuminance(parseColor(a));
  const l2 = srgbLuminance(parseColor(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function safeInterpolate(t, min, max, gamma) {
  return min + (max - min) * Math.pow(t, 1 / gamma);
}

export function maxSrgbChroma(l, h) {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (isGamutClipped(l, mid, h)) hi = mid;
    else lo = mid;
  }
  return lo;
}

export function pastelHueLightnessBoost(h) {
  const d = Math.abs((((h - 95) + 540) % 360) - 180);
  if (d >= 40) return 0;
  return 0.055 * Math.cos((d / 40) * (Math.PI / 2));
}

export function gamutSafeCss(l, c, h) {
  const q = roundedOklch(l, c, h);
  let ql = q.l;
  let qc = q.c;
  const qh = q.h;
  while (qc > 0 && isGamutClipped(ql, qc, qh)) {
    qc = Math.max(0, Math.round((qc - 0.001) * 1000) / 1000);
  }
  return oklchToCss(ql, qc, qh);
}

export function generateAdvancedPalette(p) {
  const out = [];
  const minL = Math.max(0.01, p.lift);
  const maxL = Math.min(0.99, p.gain);
  for (let i = 0; i < 10; i++) {
    const t = i / 9;
    const l = safeInterpolate(1 - t, minL, maxL, p.gamma);
    let h = p.hue;
    if (p.temperature !== 0) h += (p.temperature / 100) * 15 * ((l - 0.5) * 2);
    const factor = Math.max(0.2, 1 - Math.pow((l - 0.6) * 1.5, 2));
    out.push(gamutSafeCss(l, p.chroma * factor, h));
  }
  return out;
}

export function generateHarmonies(baseHue, type, spread = 30) {
  const mod = (h) => (h + 360) % 360;
  switch (type) {
    case 'analogous':
      return [mod(baseHue - spread), mod(baseHue + spread)];
    case 'complementary':
      return [mod(baseHue + 180)];
    case 'split-complementary':
      return [mod(baseHue + 180 - spread), mod(baseHue + 180 + spread)];
    case 'triadic':
      return [mod(baseHue + 120), mod(baseHue + 240)];
    case 'tetradic':
      return [mod(baseHue + spread), mod(baseHue + 180), mod(baseHue + 180 + spread)];
    default:
      return [];
  }
}

export function randomInRange(a, b) {
  return a + Math.random() * (b - a);
}

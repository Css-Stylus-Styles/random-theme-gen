/**
 * @file color-formats.js
 * Responsibility: Lossless conversion between OKLCH, HEX, RGB, and HSL plus
 * raw channel serialization (`rgb-channels` / `hsl-channels`) with alpha preservation.
 *
 * Public contract:
 * - Exports `parseAnyColor`, `formatOklchAs`, `rgbToHsl`, `hslToRgb`,
 *   `serializeTokenColor`, `clamp01`, and `normalizeHue`.
 * - Alpha `a` is preserved in `[0, 1]` whenever present and < 1.
 *
 * Design notes:
 * - Uses the exact Björn Ottosson OKLab/OKLCH matrices from the core engine so
 *   1-click UI conversions never drift from engine math.
 * - Preserves comma vs. space channel delimiters on raw channel tokens
 *   (e.g. `24, 24, 27` vs `24 24 27`) so `rgba(var(--x), .5)` and
 *   `rgb(var(--x) / .5)` both remain syntactically valid CSS.
 */

export const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
export const clamp01 = (v) => clamp(v, 0, 1);
export const normalizeHue = (h) => ((h % 360) + 360) % 360;

function srgbTransfer(v) {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}
function srgbTransferInv(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function oklchToRgbObj(l, c, h, a = 1) {
  const rad = (normalizeHue(h) * Math.PI) / 180;
  const okA = c * Math.cos(rad);
  const okB = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * okA + 0.2158037573 * okB;
  const m_ = l - 0.1055613458 * okA - 0.0638541728 * okB;
  const s_ = l - 0.0894841775 * okA - 1.2914855480 * okB;
  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;
  const lr = clamp01(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3);
  const lg = clamp01(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3);
  const lb = clamp01(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3);
  return {
    r: Math.round(srgbTransfer(lr) * 255),
    g: Math.round(srgbTransfer(lg) * 255),
    b: Math.round(srgbTransfer(lb) * 255),
    a: clamp01(Number.isFinite(a) ? a : 1),
  };
}

export function rgbToOklchObj(r, g, b, a = 1) {
  const lr = srgbTransferInv(r / 255);
  const lg = srgbTransferInv(g / 255);
  const lb = srgbTransferInv(b / 255);
  const l_ = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m_ = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s_ = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l3 = Math.cbrt(l_);
  const m3 = Math.cbrt(m_);
  const s3 = Math.cbrt(s_);
  const l = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3;
  const okA = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3;
  const okB = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3;
  let h = (Math.atan2(okB, okA) * 180) / Math.PI;
  if (h < 0) h += 360;
  return {
    l: clamp01(l),
    c: Math.max(0, Math.sqrt(okA * okA + okB * okB)),
    h,
    a: clamp01(Number.isFinite(a) ? a : 1),
  };
}

export function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
  }
  return {
    h: Math.round(normalizeHue(h)),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export function hslToRgb(h, s, l) {
  const hn = normalizeHue(h) / 360;
  const sn = clamp01(s / 100);
  const ln = clamp01(l / 100);
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return { r: v, g: v, b: v };
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return {
    r: Math.round(hue2rgb(hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(hn) * 255),
    b: Math.round(hue2rgb(hn - 1 / 3) * 255),
  };
}

function parseAlphaToken(raw) {
  if (raw == null || raw === '') return 1;
  const s = String(raw).trim();
  if (s.endsWith('%')) return clamp01(parseFloat(s) / 100);
  return clamp01(parseFloat(s));
}

/**
 * Parse any CSS color string (oklch, hex, rgb/rgba, hsl/hsla, color(srgb ...))
 * into `{ l, c, h, a }` or null.
 */
export function parseAnyColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (!s) return null;
  if (s === 'transparent') return { l: 0, c: 0, h: 0, a: 0 };

  // oklch(L C H [/ A]) where L can be 0..1 or 0%..100%
  if (s.startsWith('oklch(')) {
    const inner = s.slice(6, -1).trim();
    const [coordsPart, alphaPart] = inner.split('/');
    const parts = coordsPart.trim().split(/\s+/);
    if (parts.length >= 3) {
      let l = parseFloat(parts[0]);
      if (parts[0].endsWith('%')) l /= 100;
      const c = parseFloat(parts[1]);
      let h = parseFloat(parts[2]);
      if (parts[2].endsWith('rad')) h = (h * 180) / Math.PI;
      if (parts[2].endsWith('turn')) h *= 360;
      const a = alphaPart != null ? parseAlphaToken(alphaPart) : 1;
      if ([l, c, h, a].every(Number.isFinite)) {
        return { l: clamp01(l), c: Math.max(0, c), h: normalizeHue(h), a };
      }
    }
  }

  // #RGB, #RGBA, #RRGGBB, #RRGGBBAA
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (/^[a-f\d]{3,4}$/i.test(hex)) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      return rgbToOklchObj(r, g, b, a);
    }
    if (/^[a-f\d]{6}([a-f\d]{2})?$/i.test(hex)) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return rgbToOklchObj(r, g, b, a);
    }
  }

  // rgb(...) / rgba(...)
  const rgbMatch = /^rgba?\((.+)\)$/i.exec(s);
  if (rgbMatch) {
    const inner = rgbMatch[1].trim();
    const [main, slashAlpha] = inner.split('/');
    const nums = main.trim().split(/[\s,]+/).filter(Boolean);
    if (nums.length >= 3) {
      const to255 = (tok) => (tok.endsWith('%') ? (parseFloat(tok) / 100) * 255 : parseFloat(tok));
      const r = clamp(Math.round(to255(nums[0])), 0, 255);
      const g = clamp(Math.round(to255(nums[1])), 0, 255);
      const b = clamp(Math.round(to255(nums[2])), 0, 255);
      const a = slashAlpha != null ? parseAlphaToken(slashAlpha) : nums[3] != null ? parseAlphaToken(nums[3]) : 1;
      if ([r, g, b, a].every(Number.isFinite)) return rgbToOklchObj(r, g, b, a);
    }
  }

  // hsl(...) / hsla(...)
  const hslMatch = /^hsla?\((.+)\)$/i.exec(s);
  if (hslMatch) {
    const inner = hslMatch[1].trim();
    const [main, slashAlpha] = inner.split('/');
    const nums = main.trim().split(/[\s,]+/).filter(Boolean);
    if (nums.length >= 3) {
      const h = parseFloat(nums[0]);
      const sat = parseFloat(nums[1]);
      const lit = parseFloat(nums[2]);
      const a = slashAlpha != null ? parseAlphaToken(slashAlpha) : nums[3] != null ? parseAlphaToken(nums[3]) : 1;
      if ([h, sat, lit, a].every(Number.isFinite)) {
        const { r, g, b } = hslToRgb(h, sat, lit);
        return rgbToOklchObj(r, g, b, a);
      }
    }
  }

  // color(srgb r g b [/ a])
  const srgbMatch = /^color\(\s*srgb\s+([^)]+)\)$/i.exec(s);
  if (srgbMatch) {
    const [main, slashAlpha] = srgbMatch[1].trim().split('/');
    const nums = main.trim().split(/\s+/);
    if (nums.length >= 3) {
      const r = clamp(Math.round(parseFloat(nums[0]) * 255), 0, 255);
      const g = clamp(Math.round(parseFloat(nums[1]) * 255), 0, 255);
      const b = clamp(Math.round(parseFloat(nums[2]) * 255), 0, 255);
      const a = slashAlpha != null ? parseAlphaToken(slashAlpha) : 1;
      if ([r, g, b, a].every(Number.isFinite)) return rgbToOklchObj(r, g, b, a);
    }
  }

  return null;
}

export function roundAlpha(a) {
  return Math.round(clamp01(a) * 1000) / 1000;
}

/**
 * Format an OKLCH object `{ l, c, h, a? }` into `oklch` | `hex` | `rgb` | `hsl`.
 */
export function formatOklchAs(ok, format = 'oklch') {
  if (!ok) return '';
  const a = ok.a != null ? roundAlpha(ok.a) : 1;
  const hasAlpha = a < 0.999;

  if (format === 'oklch') {
    const l = Math.round(clamp01(ok.l) * 1000) / 1000;
    const c = Math.round(clamp(ok.c, 0, 0.4) * 1000) / 1000;
    const h = Math.round(normalizeHue(ok.h) * 10) / 10;
    const hNorm = h >= 360 ? 0 : h;
    return hasAlpha ? `oklch(${l} ${c} ${hNorm} / ${a})` : `oklch(${l} ${c} ${hNorm})`;
  }

  const { r, g, b } = oklchToRgbObj(ok.l, ok.c, ok.h, a);
  if (format === 'hex') {
    const hex2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    const base = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    return hasAlpha ? base + hex2(Math.round(a * 255)) : base;
  }
  if (format === 'rgb') {
    return hasAlpha ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`;
  }
  if (format === 'hsl') {
    const hsl = rgbToHsl(r, g, b);
    return hasAlpha
      ? `hsla(${hsl.h}, ${hsl.s}%, ${hsl.l}%, ${a})`
      : `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`;
  }
  return formatOklchAs(ok, 'oklch');
}

/**
 * Serialize an OKLCH color back into the website token's native formatKind:
 * - 'color' -> CSS `oklch(L C H [/ a])`
 * - 'rgb-channels' -> `"R, G, B"` or `"R G B"` matching rawValue delimiter
 * - 'hsl-channels' -> `"H, S%, L%"` or `"H S% L%"` matching rawValue delimiter
 */
export function serializeTokenColor(ok, formatKind = 'color', rawValueHint = '') {
  if (typeof ok === 'string') {
    if (ok === 'transparent' || ok === 'none') {
      if (formatKind === 'rgb-channels') return '0, 0, 0';
      if (formatKind === 'hsl-channels') return '0 0% 0%';
      return 'transparent';
    }
    const parsed = parseAnyColor(ok);
    if (!parsed) return ok;
    ok = parsed;
  }
  const hasComma = String(rawValueHint || '').includes(',');
  if (formatKind === 'rgb-channels') {
    const { r, g, b } = oklchToRgbObj(ok.l, ok.c, ok.h, ok.a);
    return hasComma ? `${r}, ${g}, ${b}` : `${r} ${g} ${b}`;
  }
  if (formatKind === 'hsl-channels') {
    const { r, g, b } = oklchToRgbObj(ok.l, ok.c, ok.h, ok.a);
    const { h, s, l } = rgbToHsl(r, g, b);
    return hasComma ? `${h}, ${s}%, ${l}%` : `${h} ${s}% ${l}%`;
  }
  return formatOklchAs(ok, 'oklch');
}

(async () => {
// ==== engine/color-math.js ====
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

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

function normaliseHue(h) {
  return ((h % 360) + 360) % 360;
}

function srgbTransfer(v) {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function srgbTransferInv(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function oklchToRgb(l, c, h) {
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

function roundedOklch(l, c, h) {
  return {
    l: clamp(Math.round(l * 1000) / 1000, 0, 1),
    c: clamp(Math.round(c * 1000) / 1000, 0, 0.4),
    h: normaliseHue(Math.round(h * 10) / 10),
  };
}

function oklchToCss(l, c, h) {
  const q = roundedOklch(l, c, h);
  return `oklch(${q.l} ${q.c} ${q.h})`;
}

function rgbToHex(r, g, b) {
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

function oklchToHex(l, c, h) {
  const { r, g, b } = oklchToRgb(l, c, h);
  return rgbToHex(r, g, b);
}

function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
  if (m) return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
  const s = /^#?([a-f\d])([a-f\d])([a-f\d])$/i.exec(hex || '');
  if (s) return { r: parseInt(s[1] + s[1], 16), g: parseInt(s[2] + s[2], 16), b: parseInt(s[3] + s[3], 16) };
  return { r: 0, g: 0, b: 0 };
}

function rgbToOklch(r, g, b) {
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

function hexToOklch(hex) {
  const { r, g, b } = hexToRgb(hex);
  return rgbToOklch(r, g, b);
}

function linearRgb(l, c, h) {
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

function isGamutClipped(l, c, h) {
  return linearRgb(l, c, h).some((v) => v < -0.001 || v > 1.001);
}

function parseOklch(str) {
  if (typeof str !== 'string' || !str.startsWith('oklch')) return null;
  const m = str.match(/oklch\(([-+\d.]+)\s+([-+\d.]+)\s+([-+\d.]+)(?:\s*\/\s*([-+\d.%]+))?\)/);
  if (!m) return null;
  const l = parseFloat(m[1]);
  const c = parseFloat(m[2]);
  const h = parseFloat(m[3]);
  if ([l, c, h].some((v) => !Number.isFinite(v))) return null;
  return { l, c, h };
}

function parseColor(str) {
  if (typeof str !== 'string') return { r: 0, g: 0, b: 0 };
  if (str.startsWith('#')) return hexToRgb(str);
  const ok = parseOklch(str);
  return ok ? oklchToRgb(ok.l, ok.c, ok.h) : { r: 0, g: 0, b: 0 };
}

function srgbLuminance({ r, g, b }) {
  const f = (v) => {
    const vn = v / 255;
    return vn <= 0.03928 ? vn / 12.92 : Math.pow((vn + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function getContrastRatio(a, b) {
  const l1 = srgbLuminance(parseColor(a));
  const l2 = srgbLuminance(parseColor(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function safeInterpolate(t, min, max, gamma) {
  return min + (max - min) * Math.pow(t, 1 / gamma);
}

function maxSrgbChroma(l, h) {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (isGamutClipped(l, mid, h)) hi = mid;
    else lo = mid;
  }
  return lo;
}

function pastelHueLightnessBoost(h) {
  const d = Math.abs((((h - 95) + 540) % 360) - 180);
  if (d >= 40) return 0;
  return 0.055 * Math.cos((d / 40) * (Math.PI / 2));
}

function gamutSafeCss(l, c, h) {
  const q = roundedOklch(l, c, h);
  let ql = q.l;
  let qc = q.c;
  const qh = q.h;
  while (qc > 0 && isGamutClipped(ql, qc, qh)) {
    qc = Math.max(0, Math.round((qc - 0.001) * 1000) / 1000);
  }
  return oklchToCss(ql, qc, qh);
}

function generateAdvancedPalette(p) {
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

function generateHarmonies(baseHue, type, spread = 30) {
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

function randomInRange(a, b) {
  return a + Math.random() * (b - a);
}

// ==== engine/presets.js ====
/**
 * @file presets.js
 * Responsibility: Canonical 17-role engine token definitions, groupings,
 * coupled pairs, WCAG contrast pairs, and built-in presets (tagged with strict
 * `light` or `dark` mode).
 *
 * Public contract:
 * - Exports `TOKENS`, `TOKEN_MAP`, `BORDER_KEYS`, `TOKEN_GROUPS`,
 *   `COUPLED_TOKENS`, `CONTRAST_PAIRS`, `TUNER_ACCENT_TYPES`, `PRESETS`.
 * - Invariant: Preserves all 17 canonical slots from `custom-theme-builder.js`
 *   without modification.
 *
 * Design notes:
 * - Each preset includes `mode: 'light' | 'dark'` so strict Light/Dark
 *   separation can filter or guard against cross-mode application.
 */

const TOKENS = [
  { key: '--app-bg', label: 'App Background', type: 'surface', group: 'Surfaces' },
  { key: '--surface-1', label: 'Surface 1 (Card)', type: 'surface', group: 'Surfaces' },
  { key: '--surface-2', label: 'Surface 2 (Inner)', type: 'surface', group: 'Surfaces' },
  { key: '--surface-3', label: 'Surface 3 (Modal)', type: 'surface', group: 'Surfaces' },
  { key: '--text-primary', label: 'Text Main', type: 'text', group: 'Text' },
  { key: '--text-secondary', label: 'Text Muted', type: 'text', group: 'Text' },
  { key: '--text-tertiary', label: 'Text Subtle', type: 'text', group: 'Text' },
  { key: '--primary-fill', label: 'Action Primary', type: 'action', group: 'Actions' },
  { key: '--primary-content', label: 'Action Text', type: 'text', group: 'Actions' },
  { key: '--secondary-fill', label: 'Action Secondary', type: 'action', group: 'Actions' },
  { key: '--secondary-content', label: 'Action Sec. Text', type: 'text', group: 'Actions' },
  { key: '--border-dim', label: 'Border Dim', type: 'border', group: 'Borders' },
  { key: '--border-strong', label: 'Border Strong', type: 'border', group: 'Borders' },
  { key: '--accent-marker', label: 'Accent Marker', type: 'accent', group: 'Accent' },
  { key: '--status-success', label: 'Success', type: 'status', group: 'Status' },
  { key: '--status-warning', label: 'Warning', type: 'status', group: 'Status' },
  { key: '--status-danger', label: 'Danger', type: 'status', group: 'Status' },
];

const TOKEN_MAP = Object.fromEntries(TOKENS.map((t) => [t.key, t]));
const BORDER_KEYS = TOKENS.filter((t) => t.type === 'border').map((t) => t.key);
const TOKEN_GROUPS = [...new Set(TOKENS.map((t) => t.group))];
const COUPLED_TOKENS = {
  '--primary-fill': '--accent-marker',
  '--accent-marker': '--primary-fill',
};
const TUNER_ACCENT_TYPES = new Set(['action', 'accent', 'status']);

const CONTRAST_PAIRS = [
  ['--app-bg', '--text-primary'],
  ['--app-bg', '--text-secondary'],
  ['--surface-1', '--text-primary'],
  ['--surface-1', '--text-secondary'],
  ['--primary-fill', '--primary-content'],
  ['--secondary-fill', '--secondary-content'],
];

const PRESETS = [
  {
    id: 'preset-default-dark',
    name: 'Default Dark',
    category: 'Presets',
    mode: 'dark',
    isPreset: true,
    date: 1,
    tokens: {
      '--app-bg': 'oklch(0.14 0.005 60)',
      '--surface-1': 'oklch(0.20 0.005 60)',
      '--surface-2': 'oklch(0.24 0.005 60)',
      '--surface-3': 'oklch(0.28 0.005 60)',
      '--text-primary': 'oklch(0.92 0.01 80)',
      '--text-secondary': 'oklch(0.65 0.01 80)',
      '--text-tertiary': 'oklch(0.45 0.01 80)',
      '--primary-fill': 'oklch(0.60 0.18 350)',
      '--primary-content': 'oklch(0.99 0.00 0)',
      '--secondary-fill': 'oklch(0.26 0.01 60)',
      '--secondary-content': 'oklch(0.85 0.01 80)',
      '--border-dim': 'oklch(0.30 0.005 60)',
      '--border-strong': 'oklch(0.45 0.005 60)',
      '--accent-marker': 'oklch(0.60 0.18 350)',
      '--status-success': 'oklch(0.65 0.15 140)',
      '--status-warning': 'oklch(0.75 0.15 85)',
      '--status-danger': 'oklch(0.60 0.20 25)',
    },
  },
  {
    id: 'preset-midnight',
    name: 'Midnight Purple',
    category: 'Presets',
    mode: 'dark',
    isPreset: true,
    date: 2,
    tokens: {
      '--app-bg': 'oklch(0.12 0.03 280)',
      '--surface-1': 'oklch(0.18 0.04 280)',
      '--surface-2': 'oklch(0.22 0.05 280)',
      '--surface-3': 'oklch(0.26 0.06 280)',
      '--text-primary': 'oklch(0.92 0.02 280)',
      '--text-secondary': 'oklch(0.70 0.04 280)',
      '--text-tertiary': 'oklch(0.50 0.05 280)',
      '--primary-fill': 'oklch(0.65 0.25 300)',
      '--primary-content': 'oklch(0.98 0 0)',
      '--secondary-fill': 'oklch(0.30 0.1 280)',
      '--secondary-content': 'oklch(0.85 0.05 280)',
      '--border-dim': 'oklch(0.30 0.05 280)',
      '--border-strong': 'oklch(0.50 0.1 280)',
      '--accent-marker': 'oklch(0.65 0.25 300)',
      '--status-success': 'oklch(0.7 0.15 150)',
      '--status-warning': 'oklch(0.8 0.15 80)',
      '--status-danger': 'oklch(0.65 0.2 20)',
    },
  },
  {
    id: 'preset-sakura-cream',
    name: 'Sakura Cream (Pastel)',
    category: 'Presets',
    mode: 'light',
    isPreset: true,
    date: 3,
    tokens: {
      '--app-bg': 'oklch(0.945 0.024 352)',
      '--surface-1': 'oklch(0.980 0.010 352)',
      '--surface-2': 'oklch(0.912 0.030 352)',
      '--surface-3': 'oklch(0.992 0.006 352)',
      '--text-primary': 'oklch(0.230 0.030 352)',
      '--text-secondary': 'oklch(0.440 0.034 352)',
      '--text-tertiary': 'oklch(0.560 0.026 352)',
      '--primary-fill': 'oklch(0.805 0.098 352)',
      '--primary-content': 'oklch(0.220 0.042 352)',
      '--secondary-fill': 'oklch(0.892 0.044 25)',
      '--secondary-content': 'oklch(0.250 0.038 25)',
      '--border-dim': 'oklch(0.858 0.028 352)',
      '--border-strong': 'oklch(0.758 0.038 352)',
      '--accent-marker': 'oklch(0.805 0.098 352)',
      '--status-success': 'oklch(0.650 0.118 148)',
      '--status-warning': 'oklch(0.720 0.118 72)',
      '--status-danger': 'oklch(0.630 0.118 22)',
    },
  },
  {
    id: 'preset-matcha-mist',
    name: 'Matcha Mist (Pastel)',
    category: 'Presets',
    mode: 'light',
    isPreset: true,
    date: 4,
    tokens: {
      '--app-bg': 'oklch(0.946 0.024 148)',
      '--surface-1': 'oklch(0.980 0.010 148)',
      '--surface-2': 'oklch(0.914 0.029 148)',
      '--surface-3': 'oklch(0.992 0.006 148)',
      '--text-primary': 'oklch(0.230 0.028 148)',
      '--text-secondary': 'oklch(0.440 0.032 148)',
      '--text-tertiary': 'oklch(0.560 0.024 148)',
      '--primary-fill': 'oklch(0.810 0.102 152)',
      '--primary-content': 'oklch(0.220 0.040 152)',
      '--secondary-fill': 'oklch(0.895 0.042 88)',
      '--secondary-content': 'oklch(0.250 0.036 88)',
      '--border-dim': 'oklch(0.858 0.028 148)',
      '--border-strong': 'oklch(0.758 0.036 148)',
      '--accent-marker': 'oklch(0.810 0.102 152)',
      '--status-success': 'oklch(0.650 0.118 148)',
      '--status-warning': 'oklch(0.720 0.118 72)',
      '--status-danger': 'oklch(0.630 0.118 22)',
    },
  },
  {
    id: 'preset-velvet-macchiato',
    name: 'Velvet Macchiato (Dark Pastel)',
    category: 'Presets',
    mode: 'dark',
    isPreset: true,
    date: 5,
    tokens: {
      '--app-bg': 'oklch(0.175 0.022 285)',
      '--surface-1': 'oklch(0.225 0.026 285)',
      '--surface-2': 'oklch(0.270 0.030 285)',
      '--surface-3': 'oklch(0.315 0.032 285)',
      '--text-primary': 'oklch(0.925 0.018 285)',
      '--text-secondary': 'oklch(0.745 0.024 285)',
      '--text-tertiary': 'oklch(0.565 0.022 285)',
      '--primary-fill': 'oklch(0.805 0.095 318)',
      '--primary-content': 'oklch(0.190 0.032 318)',
      '--secondary-fill': 'oklch(0.305 0.040 250)',
      '--secondary-content': 'oklch(0.895 0.024 250)',
      '--border-dim': 'oklch(0.335 0.026 285)',
      '--border-strong': 'oklch(0.465 0.034 285)',
      '--accent-marker': 'oklch(0.805 0.095 318)',
      '--status-success': 'oklch(0.780 0.110 148)',
      '--status-warning': 'oklch(0.820 0.110 78)',
      '--status-danger': 'oklch(0.750 0.110 22)',
    },
  },
];

// ==== shared/color-formats.js ====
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

const clampFmt = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const clamp01 = (v) => clampFmt(v, 0, 1);
const normalizeHue = (h) => ((h % 360) + 360) % 360;

function srgbTransferFmt(v) {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}
function srgbTransferInvFmt(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function oklchToRgbObj(l, c, h, a = 1) {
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
    r: Math.round(srgbTransferFmt(lr) * 255),
    g: Math.round(srgbTransferFmt(lg) * 255),
    b: Math.round(srgbTransferFmt(lb) * 255),
    a: clamp01(Number.isFinite(a) ? a : 1),
  };
}

function rgbToOklchObj(r, g, b, a = 1) {
  const lr = srgbTransferInvFmt(r / 255);
  const lg = srgbTransferInvFmt(g / 255);
  const lb = srgbTransferInvFmt(b / 255);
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

function rgbToHsl(r, g, b) {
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

function hslToRgb(h, s, l) {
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
function parseAnyColor(str) {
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
      const r = clampFmt(Math.round(to255(nums[0])), 0, 255);
      const g = clampFmt(Math.round(to255(nums[1])), 0, 255);
      const b = clampFmt(Math.round(to255(nums[2])), 0, 255);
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
      const r = clampFmt(Math.round(parseFloat(nums[0]) * 255), 0, 255);
      const g = clampFmt(Math.round(parseFloat(nums[1]) * 255), 0, 255);
      const b = clampFmt(Math.round(parseFloat(nums[2]) * 255), 0, 255);
      const a = slashAlpha != null ? parseAlphaToken(slashAlpha) : 1;
      if ([r, g, b, a].every(Number.isFinite)) return rgbToOklchObj(r, g, b, a);
    }
  }

  return null;
}

function roundAlpha(a) {
  return Math.round(clamp01(a) * 1000) / 1000;
}

/**
 * Format an OKLCH object `{ l, c, h, a? }` into `oklch` | `hex` | `rgb` | `hsl`.
 */
function formatOklchAs(ok, format = 'oklch') {
  if (!ok) return '';
  const a = ok.a != null ? roundAlpha(ok.a) : 1;
  const hasAlpha = a < 0.999;

  if (format === 'oklch') {
    const l = Math.round(clamp01(ok.l) * 1000) / 1000;
    const c = Math.round(clampFmt(ok.c, 0, 0.4) * 1000) / 1000;
    const h = Math.round(normalizeHue(ok.h) * 10) / 10;
    const hNorm = h >= 360 ? 0 : h;
    return hasAlpha ? `oklch(${l} ${c} ${hNorm} / ${a})` : `oklch(${l} ${c} ${hNorm})`;
  }

  const { r, g, b } = oklchToRgbObj(ok.l, ok.c, ok.h, a);
  if (format === 'hex') {
    const hex2 = (n) => clampFmt(Math.round(n), 0, 255).toString(16).padStart(2, '0');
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
function serializeTokenColor(ok, formatKind = 'color', rawValueHint = '') {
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

// ==== engine/color-adjust.js ====
/**
 * @file color-adjust.js
 * Responsibility: the ONE authoritative OKLCH adjustment pipeline, shared by
 * whole-theme tuning (Fine-Tune → "All Colors") and selective Fine-Tune layers.
 * Works identically on the 17 canonical engine tokens AND on unlimited real
 * website tokens (authored CSS vars, hardcoded colours, virtual `--ntb-*` roles).
 *
 * Public contract:
 * - Exports `ADJUST_DEFAULTS`, `isAccentLikeToken`, `computePaletteStats`,
 *   `adjustSingleOklch`, `adjustOklchWithRole`, `applyUnifiedAdjustments`,
 *   `tokenCategoryOf`.
 *
 * Invariants:
 * - Always pure: every transform starts from a frozen base, so dragging back and
 *   forth can never compound or drift.
 * - Adaptive pivots: Contrast and Separation derive their midpoint from the real
 *   lightness spread of the input palette, so dark themes never crush to #000 and
 *   light themes never blow out to #fff.
 * - Gamut-safe and alpha-preserving: serialization goes through `gamutSafeCss`,
 *   and the returned object always carries the input alpha.
 *
 * Why the previous maths failed, and what replaced it:
 * - Separation used `TOKEN_MAP[key]`, which only knows the 17 engine roles. Real
 *   site tokens (`--yt-spec-*`, `--ntb-*`) fell through as "not an accent", so
 *   everything was desaturated. It now classifies by canonical role, then by
 *   scanned-token category, then by perceptual chroma, AND it pulls tonal layers
 *   (card vs page) apart as well as accent-vs-neutral chroma.
 * - Contrast pivoted around a hardcoded L = 0.60, crushing dark themes and blowing
 *   out light ones. It now pivots on the palette's own midpoint.
 * - Dehaze was inverted: higher values added haze. Positive now removes milky fog
 *   (micro-contrast + a small chroma lift); negative deliberately softens.
 */



/** Neutral values for every control. A control at its default changes nothing. */
const ADJUST_DEFAULTS = Object.freeze({
  // Primary five (always visible in the studio).
  hueShift: 0, // -180 .. +180 deg
  chromaGain: 1, // 0 .. 2x
  lightShift: 0, // -0.5 .. +0.5
  contrast: 1, // 0.5 .. 1.8 (adaptive S-spread)
  separation: 1, // 0.4 .. 2.0 (tonal layers + accent chroma apart)

  // Collapsed "More Polish" accordion.
  dehaze: 0, // -0.6 matte/hazy .. +0.6 crisp/de-hazed
  vibrance: 0, // -0.5 .. +1.0 (boosts muted colours more than vivid ones)
  warmth: 0, // -30 .. +30 deg (hue temperature nudge)
  tintHue: 220, // 0 .. 360 (colourise hue, especially pure grays)
  tintChroma: 0, // 0 .. 0.25 (colourise strength)
  lift: 0, // 0 .. 0.20 (black point floor)
  gain: 1, // 0.80 .. 1.0 (white point ceiling)
  gamma: 1, // 0.50 .. 2.0 (midtone curve)
});

/** Token type ('surface' | 'text' | ...) for an engine key or a scanned token. */
function tokenCategoryOf(key, metaMap) {
  const canon = TOKEN_MAP[key];
  if (canon) return canon.type;
  const meta = metaMap && (metaMap instanceof Map ? metaMap.get(key) : metaMap[key]);
  const cat = String((meta && meta.category) || '').toLowerCase();
  if (cat === 'surfaces') return 'surface';
  if (cat === 'actions') return 'action';
  if (cat === 'borders') return 'border';
  if (cat === 'text' || cat === 'accent' || cat === 'status') return cat;
  return cat || 'surface';
}

/**
 * Accent/action/status colour vs neutral surface/text/border.
 * Works for the 17 canonical roles and for any of the 600+ scanned site tokens.
 */
function isAccentLikeToken(key, ok, metaMap) {
  // 1. Canonical 17-role engine map.
  const canon = TOKEN_MAP[key];
  if (canon) return TUNER_ACCENT_TYPES.has(canon.type);

  // 2. Scanned-token classification metadata (auto-mapper or a user category).
  const meta = metaMap && (metaMap instanceof Map ? metaMap.get(key) : metaMap[key]);
  if (meta && meta.category) {
    const cat = String(meta.category).toLowerCase();
    if (cat === 'actions' || cat === 'accent' || cat === 'status') return true;
    if (cat === 'surfaces' || cat === 'text' || cat === 'borders') return false;
  }

  // 3. Perceptual fallback: anything noticeably chromatic behaves as an accent.
  return Boolean(ok) && ok.c >= 0.055;
}

/**
 * Adaptive lightness statistics across a palette.
 * - `overallPivotL`: midpoint between the darkest and lightest token, clamped to
 *   [0.32, 0.68] so contrast always has headroom in both directions.
 * - `surfaceMeanL`: mean lightness of neutral surfaces, which Separation pivots
 *   tonal layers on (cards pull away from the page without crushing).
 * - `textMeanL`: mean lightness of text tokens.
 */
function computePaletteStats(parsedEntries, metaMap) {
  let minL = 1;
  let maxL = 0;
  let surfSum = 0;
  let surfCount = 0;
  let textSum = 0;
  let textCount = 0;

  for (const entry of parsedEntries || []) {
    const ok = entry && entry.ok;
    if (!ok) continue;
    if (ok.l < minL) minL = ok.l;
    if (ok.l > maxL) maxL = ok.l;

    // Callers may hand over a resolved role (the 600-token drag loop already
    // knows whether a site token is an accent), otherwise resolve from the key.
    const type =
      entry.isAccent === true
        ? 'action'
        : entry.type || tokenCategoryOf(entry.key, metaMap);
    if (type === 'surface') {
      surfSum += ok.l;
      surfCount++;
    } else if (type === 'text') {
      textSum += ok.l;
      textCount++;
    }
  }

  const overallPivotL = minL < maxL ? clamp((minL + maxL) * 0.5, 0.32, 0.68) : 0.5;
  const surfaceMeanL = surfCount > 0 ? surfSum / surfCount : overallPivotL;
  const textMeanL = textCount > 0 ? textSum / textCount : overallPivotL;

  return { overallPivotL, surfaceMeanL, textMeanL, minL, maxL };
}

/**
 * Lightness is spread in logit space, not linearly.
 *
 * A linear S-curve has to clip at 0 and 1: a dark theme whose text sits at 0.92
 * gets a midpoint near 0.57, so raising contrast drives its 0.14 background below
 * zero (black crush, cards merging into the page) and a light theme's 0.99 card
 * above one (white blowout). Spreading `logit(L)` and mapping back is monotonic,
 * exact at amount = 1, approaches but never reaches 0 or 1, and keeps the tonal
 * ladder (background < card < raised) in order — so contrast widens the gaps it
 * should widen instead of flattening dark surfaces together.
 */
const LOGIT_EPS = 0.004;

function logit(l) {
  const x = clamp(l, LOGIT_EPS, 1 - LOGIT_EPS);
  return Math.log(x / (1 - x));
}

function logistic(z) {
  if (z > 14) return 1 - 1e-5;
  if (z < -14) return 1e-5;
  return 1 / (1 + Math.exp(-z));
}

/** Monotone, clip-free contrast spread around an adaptive pivot (1 = identity). */
function applyAdaptiveContrast(l, pivot, amount) {
  if (amount === 1) return l;
  const center = logit(pivot);
  return clamp(logistic(center + (logit(l) - center) * amount), 0, 1);
}

/**
 * Transform one OKLCH colour with an explicit accent/neutral role.
 *
 * Split out from `adjustSingleOklch` so the 600-token drag loop can pass the
 * projector's own classification instead of re-resolving a key map per frame.
 */
function adjustOklchWithRole(ok, isAccent, params = {}, stats = null) {
  const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
  const hueShift = clamp(num(params.hueShift, 0), -180, 180);
  const chromaGain = clamp(num(params.chromaGain, 1), 0, 2);
  const lightShift = clamp(num(params.lightShift, 0), -0.5, 0.5);
  const contrast = clamp(num(params.contrast, 1), 0.5, 1.8);
  const separation = clamp(num(params.separation, 1), 0.4, 2);
  const dehaze = clamp(num(params.dehaze, 0), -0.6, 0.6);
  const vibrance = clamp(num(params.vibrance, 0), -0.5, 1);
  const warmth = clamp(num(params.warmth, 0), -30, 30);
  const tintHue = normaliseHue(num(params.tintHue, 220));
  const tintChroma = clamp(num(params.tintChroma, 0), 0, 0.25);
  const lift = clamp(num(params.lift, 0), 0, 0.2);
  const gain = clamp(num(params.gain, 1), 0.8, 1);
  const gamma = clamp(num(params.gamma, 1), 0.5, 2);

  const pivotL = Number.isFinite(stats?.overallPivotL) ? stats.overallPivotL : 0.5;
  const surfMeanL = Number.isFinite(stats?.surfaceMeanL) ? stats.surfaceMeanL : pivotL;

  let l = clamp(ok.l + lightShift, 0, 1);
  let c = clamp(ok.c * chromaGain, 0, 0.4);
  let h = normaliseHue(ok.h + hueShift);

  // 1. Separation: two axes. Tonal layers spread around the surface mean so flat
  //    UI gains depth; chroma goes up on accents and down on neutrals.
  if (separation !== 1) {
    const tonalPivot = isAccent ? pivotL : surfMeanL;
    const tonalSpread = 1 + (separation - 1) * 0.9;
    l = clamp(tonalPivot + (l - tonalPivot) * tonalSpread, 0.015, 0.985);

    const chromaFactor = Math.pow(separation, 0.7);
    c = isAccent ? clamp(c * chromaFactor, 0, 0.4) : clamp(c / chromaFactor, 0, 0.4);
  }

  // 2. Adaptive contrast around the palette's real midpoint.
  if (contrast !== 1) l = applyAdaptiveContrast(l, pivotL, contrast);

  // 3. Dehaze: positive clears milky fog, negative softens to a matte finish.
  if (dehaze !== 0) {
    if (dehaze > 0) {
      l = applyAdaptiveContrast(l, pivotL, 1 + dehaze * 0.45);
      c = clamp(c * (1 + dehaze * 0.35), 0, 0.4);
    } else {
      const haze = -dehaze;
      c = clamp(c * (1 - haze * 0.75), 0, 0.4);
      l = clamp(pivotL + (l - pivotL) * (1 - haze * 0.45), 0, 1);
    }
  }

  // 4. Vibrance protects colours that are already vivid.
  if (vibrance !== 0) {
    const head = 1 - c / 0.4;
    c = clamp(c + vibrance * 0.18 * head * head, 0, 0.4);
  }

  // 5. Tint: blend in Cartesian a/b, so a pure gray (C = 0) adopts the tint hue
  //    smoothly instead of rotating a meaningless hue angle.
  if (tintChroma > 0.0005) {
    const r1 = (h * Math.PI) / 180;
    const r2 = (tintHue * Math.PI) / 180;
    const a = c * Math.cos(r1) + tintChroma * Math.cos(r2);
    const b = c * Math.sin(r1) + tintChroma * Math.sin(r2);
    c = clamp(Math.hypot(a, b), 0, 0.4);
    h = normaliseHue((Math.atan2(b, a) * 180) / Math.PI);
  }

  // 6. Black point / white point / gamma remap.
  if (lift !== 0 || gain !== 1 || gamma !== 1) {
    l = clamp(lift + (gain - lift) * Math.pow(clamp(l, 0, 1), 1 / gamma), 0, 1);
  }

  // 7. Warmth.
  if (warmth !== 0) h = normaliseHue(h + warmth * 0.75);

  const out = { l, c, h, a: ok.a != null ? ok.a : 1 };
  return safeOklchOutput(out, ok);
}

/**
 * Guarantee an OKLCH object has finite, clamped numbers; fall back to input
 * so a math edge case can NEVER emit invalid CSS or revert the live page.
 */
function safeOklchOutput(candidate, fallback) {
  const fb = fallback || { l: 0.5, c: 0, h: 0, a: 1 };
  const l = Number.isFinite(candidate?.l) ? clamp(candidate.l, 0, 1) : clamp(fb.l ?? 0.5, 0, 1);
  const c = Number.isFinite(candidate?.c) ? clamp(candidate.c, 0, 0.4) : clamp(fb.c ?? 0, 0, 0.4);
  const h = Number.isFinite(candidate?.h) ? normaliseHue(candidate.h) : normaliseHue(fb.h ?? 0);
  const a = Number.isFinite(candidate?.a) ? clamp(candidate.a, 0, 1) : clamp(fb.a ?? 1, 0, 1);
  return { l, c, h, a };
}

/** Transform one colour, resolving its role from an engine key or token meta. */
function adjustSingleOklch(ok, key, params = {}, stats = null, metaMap = null) {
  return adjustOklchWithRole(ok, isAccentLikeToken(key, ok, metaMap), params, stats);
}

/**
 * Alpha as authored (`oklch(… / 40%)`, `oklch(… / 0.4)`). `parseOklch` only
 * returns L/C/H, and theme tokens can be translucent (overlays, scrims).
 */
function alphaOf(str) {
  const m = /\/\s*([-+\d.]+)(%?)\s*\)/.exec(str);
  if (!m) return 1;
  const v = parseFloat(m[1]);
  if (!Number.isFinite(v)) return 1;
  return clamp(m[2] === '%' ? v / 100 : v, 0, 1);
}

/** Parse a theme/token map into `[{ key, val, ok }]` (unparseable values kept). */
function parsePaletteEntries(themeObj) {
  return Object.entries(themeObj || {}).map(([key, val]) => {
    let ok = null;
    if (typeof val === 'string') {
      ok = parseOklch(val) || (val.startsWith('#') ? hexToOklch(val) : null);
      if (ok && val.startsWith('oklch')) ok.a = alphaOf(val);
    }
    return { key, val, ok };
  });
}

/**
 * Whole-theme tuning.
 *
 * `options.allowedTypes` restricts the pass to a set of token types (the
 * Surfaces / Text / Actions / Borders / Accent / Status scope chips); tokens
 * outside the set are simply absent from the result so the caller can merge.
 */
function applyUnifiedAdjustments(themeObj, params, metaMap = null, options = {}) {
  const allowed = options.allowedTypes ? new Set(options.allowedTypes) : null;
  const entries = parsePaletteEntries(themeObj);
  const stats = computePaletteStats(entries, metaMap);
  const out = {};
  for (const { key, val, ok } of entries) {
    if (!ok) {
      out[key] = val;
      continue;
    }
    if (allowed && !allowed.has(tokenCategoryOf(key, metaMap))) continue;
    const next = adjustSingleOklch(ok, key, params, stats, metaMap);
    const css = gamutSafeCss(next.l, next.c, next.h);
    // `gamutSafeCss` has no alpha channel; theme tokens can (rgb(... / 50%)).
    out[key] =
      next.a != null && next.a < 0.999
        ? css.replace(/\)$/, ` / ${Math.round(next.a * 1000) / 1000})`)
        : css;
  }
  return out;
}

// ==== engine/fine-tune.js ====
/**
 * @file fine-tune.js
 * Responsibility: Selective-colour "adjustment layer" engine. Applies an ordered
 * stack of non-destructive OKLCH offsets to a *subset* of already-projected site
 * tokens, selects that subset by hue range, neutral lightness band, or picked
 * colour family, and condenses hundreds of painted colours into a small palette
 * of clickable clusters.
 *
 * Public contract:
 * - Exports `FT_OFFSET_DEFAULTS`, `FT_MASK_DEFAULTS`, `FT_HUE_PRESETS`,
 *   `FT_NEUTRAL_PRESETS`, `hueDistance`, `maskFalloff`, `computeMaskWeight`,
 *   `resolveLayerMask`, `resolveLayerOffsets`, `hueArcSpan`, `effectiveHueSpan`,
 *   `defaultFineTuneLayer`, `createLayerFromPickedOklch`, `hueFamilyName`,
 *   `describeFineTuneLayer`, `describeFineTuneOffsets`, `isIdentityLayer`,
 *   `inferFormatKind`, `prepareFineTuneBase`, `createFineTuneBuffer`,
 *   `applyFineTuneLayers`, `previewHueBandCss`, `previewNeutralBandCss`,
 *   `clusterSiteColors`.
 * - Zero DOM, zero `chrome.*`, zero I/O. Every export is a pure function of its
 *   arguments (layer ids are opaque random strings, nothing else is stateful).
 *
 * Invariants:
 * - A layer's mask is always evaluated against the colour *entering* that layer,
 *   never against its own output. Dragging `hueShift` to +120° therefore cannot
 *   drop the tokens it just matched and snap them back (the "drag snap-back" bug).
 * - Stacked layers compound: layer N sees layer N-1's composite, exactly like
 *   stacked Photoshop adjustment layers.
 * - Output keeps the token's original alpha and native serialization
 *   (`oklch` / `rgb-channels` / `hsl-channels`) so Tailwind and Bootstrap pages
 *   whose tokens are raw channel triples stay valid CSS.
 * - Cost is O(tokens x enabled layers) over pre-parsed numbers. `prepareFineTuneBase`
 *   is the only parser and callers cache its result per projected colour map, so a
 *   drag never parses, never re-projects and never touches the DOM.
 *   Measured on a 1.0GHz i5-1035G1, 600 tokens, warmed, buffered frame:
 *   1 layer 0.46ms, 2 layers 1.19ms, 4 layers 1.70ms (unbuffered: 10.6ms, dominated
 *   by the 600-key map copy). Buffers are the reason a drag is affordable at all.
 */




const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);

/**
 * Identity offsets. Anything equal to these leaves a colour visually untouched.
 * Deliberately the SAME table as whole-theme tuning: a Fine-Tune layer and an
 * "All Colors" pass must never disagree about what "contrast 1.2" means.
 */
const FT_OFFSET_DEFAULTS = ADJUST_DEFAULTS;

/**
 * Mask geometry defaults. Every layer carries all three sub-masks at once so
 * switching selection mode (`kind`) never loses the other modes' settings.
 */
const FT_MASK_DEFAULTS = Object.freeze({
  // kind === 'hue' — an explicit circular arc, Photoshop-style. `hueStart` and
  // `hueEnd` are the CORE edges; `featherLeft`/`featherRight` are independent
  // soft wings that extend OUTSIDE them, so a range can be tight on one side and
  // soft on the other. Start > end simply means the arc wraps through 0deg.
  hueStart: 345,
  hueEnd: 15,
  featherLeft: 12,
  featherRight: 12,
  // When true a zero-width arc means "all hues" instead of a hairline selection.
  allHues: false,
  // Legacy centre/spread mirror, kept in sync by `resolveLayerMask` so older
  // saved layers (and any caller still reading them) keep working unchanged.
  hueCenter: 0,
  hueSpread: 15,
  hueFeather: 12,
  minChroma: 0.03,
  // kind === 'neutral'
  lMin: 0,
  lMax: 0.35,
  lFeather: 0.06,
  maxChroma: 0.045,
  // kind === 'color'
  targetL: 0.5,
  targetC: 0.15,
  targetH: 240,
  tolerance: 0.14,
  feather: 0.05,
});

const FT_HUE_PRESETS = Object.freeze([
  { id: 'all', hue: null, label: 'All', start: 0, end: 0, allHues: true },
  { id: 'reds', hue: 0, label: 'Reds', start: 345, end: 15 },
  { id: 'oranges', hue: 40, label: 'Oranges', start: 25, end: 55 },
  { id: 'yellows', hue: 75, label: 'Yellows', start: 58, end: 92 },
  { id: 'greens', hue: 125, label: 'Greens', start: 95, end: 155 },
  { id: 'cyans', hue: 185, label: 'Cyans', start: 165, end: 205 },
  { id: 'blues', hue: 235, label: 'Blues', start: 215, end: 255 },
  { id: 'purples', hue: 285, label: 'Purples', start: 265, end: 305 },
  { id: 'pinks', hue: 335, label: 'Pinks', start: 320, end: 350 },
]);

const FT_NEUTRAL_PRESETS = Object.freeze([
  { id: 'darks', label: 'Darks', lMin: 0, lMax: 0.3 },
  { id: 'mids', label: 'Mid-grays', lMin: 0.3, lMax: 0.7 },
  { id: 'lights', label: 'Lights', lMin: 0.7, lMax: 1 },
  { id: 'all', label: 'All neutrals', lMin: 0, lMax: 1 },
]);

const HUE_FAMILIES = Object.freeze([
  [15, 'Reds'],
  [45, 'Oranges'],
  [75, 'Yellows'],
  [150, 'Greens'],
  [195, 'Cyans'],
  [255, 'Blues'],
  [300, 'Purples'],
  [345, 'Pinks'],
]);

/** Shortest circular distance between two hues, in degrees (0..180). */
function hueDistance(a, b) {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}

/**
 * Smooth window: 1 inside `core`, 0 beyond `core + feather`, cosine in between
 * so mask edges never band and hover/active variants fade instead of popping.
 */
function maskFalloff(dist, core, feather) {
  if (dist <= core) return 1;
  if (!(feather > 0) || dist >= core + feather) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * (dist - core)) / feather));
}

/** Human-readable hue family for a hue angle (used in auto-generated labels). */
function hueFamilyName(h) {
  const hh = normaliseHue(h);
  for (let i = 0; i < HUE_FAMILIES.length; i++) {
    if (hh < HUE_FAMILIES[i][0]) return HUE_FAMILIES[i][1];
  }
  return 'Reds';
}

/**
 * Mask weight in [0, 1] for one colour and one layer.
 *
 * `hue`      — circular window around `hueCenter`, gated by `minChroma` so a gray
 *              page background can never shift while you edit the reds.
 * `neutral`  — band between `lMin`/`lMax`, gated by a chroma ceiling so saturated
 *              accents are never mistaken for grays.
 * `color`    — perceptual radius in OKLab Cartesian space (L, a, b) so
 *              "the same colour but lighter/darker" stays inside the family.
 */
/**
 * Clockwise span of a circular arc, in degrees (0..359). `start === end` is 0,
 * which callers read as "a hairline" unless `allHues` says otherwise.
 */
function hueArcSpan(start, end) {
  const s = normaliseHue(num(start, 0));
  const e = normaliseHue(num(end, 0));
  return (((e - s) % 360) + 360) % 360;
}

/** The span a mask actually selects, honouring `allHues` for a zero-width arc. */
function effectiveHueSpan(mask) {
  // `allHues` is an explicit user choice ("All" preset / full-span slider), so it
  // wins over any leftover arc endpoints instead of being silently ignored.
  if (mask && mask.allHues) return 360;
  const span = hueArcSpan(mask && mask.hueStart, mask && mask.hueEnd);
  return span > 0 ? span : 4;
}

/**
 * Merge a layer's partial mask with the defaults. Call ONCE per layer.
 *
 * Layers saved before explicit arcs existed carry only `hueCenter`/`hueSpread`;
 * they are converted to the identical window here, so a saved theme keeps
 * selecting exactly the hues it selected when it was made.
 */
function resolveLayerMask(layer) {
  const raw = (layer && layer.mask) || {};
  const merged = { ...FT_MASK_DEFAULTS, ...raw };
  const hasArc = Number.isFinite(raw.hueStart) && Number.isFinite(raw.hueEnd);
  if (hasArc) {
    merged.hueStart = normaliseHue(raw.hueStart);
    merged.hueEnd = normaliseHue(raw.hueEnd);
    merged.featherLeft = clamp(num(raw.featherLeft, merged.featherLeft), 0, 60);
    merged.featherRight = clamp(num(raw.featherRight, merged.featherRight), 0, 60);
  } else if (Number.isFinite(raw.hueCenter) || Number.isFinite(raw.hueSpread)) {
    const centre = normaliseHue(num(raw.hueCenter, 0));
    const half = clamp(num(raw.hueSpread, 15), 0, 180);
    const feather = clamp(num(raw.hueFeather, 12), 0, 60);
    merged.hueStart = normaliseHue(centre - half);
    merged.hueEnd = normaliseHue(centre + half);
    merged.featherLeft = feather;
    merged.featherRight = feather;
    merged.allHues = half * 2 >= 360;
  }
  // Mirror the arc back into the legacy centre/spread fields so labels, the
  // picked-swatch preview and any older call site stay correct.
  const span = effectiveHueSpan(merged);
  merged.hueSpread = span / 2;
  merged.hueCenter = normaliseHue(merged.hueStart + span / 2);
  merged.hueFeather = Math.max(merged.featherLeft, merged.featherRight);
  return merged;
}

/**
 * Merge a layer's partial offsets with the identity defaults AND apply every
 * clamp `applyThemeOffsets()` applies. Doing it once per layer means the
 * per-token hot path reads plain numbers instead of re-checking 13 ranges 600
 * times a frame.
 */
function resolveLayerOffsets(layer) {
  const raw = { ...FT_OFFSET_DEFAULTS, ...((layer && layer.offsets) || {}) };
  const n = (v, fallback) => (Number.isFinite(v) ? v : fallback);
  return {
    hueShift: clamp(n(raw.hueShift, 0), -180, 180),
    chromaGain: clamp(n(raw.chromaGain, 1), 0, 2),
    lightShift: clamp(n(raw.lightShift, 0), -0.5, 0.5),
    tintHue: normaliseHue(n(raw.tintHue, 220)),
    tintChroma: clamp(n(raw.tintChroma, 0), 0, 0.25),
    contrast: clamp(n(raw.contrast, 1), 0.5, 1.8),
    separation: clamp(n(raw.separation, 1), 0.4, 2),
    // Bipolar: negative mattes/softens, positive de-hazes and adds clarity.
    dehaze: clamp(n(raw.dehaze, 0), -0.6, 0.6),
    vibrance: clamp(n(raw.vibrance, 0), -0.5, 1),
    warmth: clamp(n(raw.warmth, 0), -30, 30),
    lift: clamp(n(raw.lift, 0), 0, 0.2),
    gain: clamp(n(raw.gain, 1), 0.8, 1),
    gamma: clamp(n(raw.gamma, 1), 0.5, 2),
  };
}

function computeMaskWeight(ok, layer) {
  if (!ok || !layer) return 0;
  return makeMaskWeigher(layer.kind, resolveLayerMask(layer))(ok);
}

/**
 * Resolve one layer into the shape the per-token loop and the preview strips both
 * want: clamped offsets, a loaded mask, the tint direction as a vector, and a
 * mask-weight closure. Pure and allocation-light; called once per layer/frame.
 */
function prepareLayer(layer) {
  const kind = layer.kind === 'neutral' || layer.kind === 'color' ? layer.kind : 'hue';
  const mask = resolveLayerMask(layer);
  const offsets = resolveLayerOffsets(layer);
  return {
    id: layer.id,
    kind,
    mask,
    offsets,
    weigher: makeMaskWeigher(kind, mask),
  };
}

/**
 * Build a `(oklch) => weight` closure with the mask geometry hoisted into locals.
 *
 * One closure per layer per frame (so four closures, not 2,400 property loads and
 * kind comparisons). All three branches keep identical mathematics to
 * `computeMaskWeight`; only the ordering is cheapest-check-first.
 */
function makeMaskWeigher(kind, mask) {
  if (kind === 'neutral') {
    const lMin = mask.lMin;
    const lMax = mask.lMax;
    const lFeather = mask.lFeather;
    const maxChroma = mask.maxChroma;
    return (ok) => {
      // Cheap reject first: a saturated token can never be a neutral.
      if (ok.c > maxChroma + 0.02) return 0;
      const lDist = ok.l < lMin ? lMin - ok.l : ok.l > lMax ? ok.l - lMax : 0;
      return maskFalloff(lDist, 0, lFeather) * maskFalloff(ok.c, maxChroma, 0.02);
    };
  }

  if (kind === 'color') {
    const targetL = mask.targetL;
    const tolerance = mask.tolerance;
    const feather = mask.feather;
    const reach = tolerance + feather;
    const tRad = (mask.targetH * Math.PI) / 180;
    const tA = mask.targetC * Math.cos(tRad);
    const tB = mask.targetC * Math.sin(tRad);
    return (ok) => {
      if (!(reach > 0)) return 0;
      // The lightness term is a lower bound on the OKLab radius.
      if (Math.abs(ok.l - targetL) * 0.85 > reach) return 0;
      const rad = (ok.h * Math.PI) / 180;
      const a = ok.c * Math.cos(rad);
      const b = ok.c * Math.sin(rad);
      // 0.85 / 2.2 weights: a lightness step of 0.1 should feel roughly as
      // different as a chroma step of ~0.04, matching how the eye groups
      // "the same colour in another shade" on a real page.
const scanner = (function () {

  'use strict';

  

  const MSG_FETCH_CSS = 'CS_FETCH_CSS';
  const OVERRIDE_STYLE_ID = 'chroma-studio-override';
  const BINDINGS_STYLE_ID = 'chroma-studio-bindings';
  const ELEMENT_STYLE_ID = 'chroma-studio-element-rules';
  const INSPECTOR_HOST_ID = 'chroma-inspector-host';

  // Safety valves so a giant design system can never freeze the page or blow up
  // the message/storage payload. Real-world pages need far fewer than these.
  const MAX_VIRTUAL_TOKENS = 200;
  const MAX_HARDCODED_VALUES = 400;
  const MAX_BINDINGS_PER_TOKEN = 64;
  const MAX_SELECTORS_PER_TOKEN = 40;
  // Keeps the message/storage payload bounded on very large design systems.
  const MAX_TOTAL_BINDINGS = 900;

  // ---- Color math (local copy for classic content-script isolation) ----
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const srgbInv = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

  function rgbToOklch(r, g, b, a = 1) {
    const lr = srgbInv(r / 255);
    const lg = srgbInv(g / 255);
    const lb = srgbInv(b / 255);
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
      l: Math.round(clamp(l, 0, 1) * 10000) / 10000,
      c: Math.round(Math.max(0, Math.sqrt(okA * okA + okB * okB)) * 10000) / 10000,
      h: Math.round(h * 10) / 10,
      a: Math.round(clamp(a, 0, 1) * 1000) / 1000,
    };
  }

  function parseComputedCssColor(str) {
    if (!str || typeof str !== 'string') return null;
    const s = str.trim();
    const rgbMatch = /^rgba?\((.+)\)$/i.exec(s);
    if (rgbMatch) {
      const [main, slash] = rgbMatch[1].split('/');
      const nums = main.trim().split(/[\s,]+/).filter(Boolean);
      if (nums.length >= 3) {
        const r = parseFloat(nums[0]);
        const g = parseFloat(nums[1]);
        const b = parseFloat(nums[2]);
        const aRaw = slash != null ? slash.trim() : nums[3];
        const a = aRaw != null ? (aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw)) : 1;
        if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
      }
    }
    const srgbMatch = /^color\(\s*srgb\s+([^)]+)\)$/i.exec(s);
    if (srgbMatch) {
      const [main, slash] = srgbMatch[1].split('/');
      const nums = main.trim().split(/\s+/);
      if (nums.length >= 3) {
        const r = clamp(parseFloat(nums[0]) * 255, 0, 255);
        const g = clamp(parseFloat(nums[1]) * 255, 0, 255);
        const b = clamp(parseFloat(nums[2]) * 255, 0, 255);
        const a = slash != null ? parseFloat(slash) : 1;
        if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
      }
    }
    return null;
  }

  function srgbLuminance({ r, g, b }) {
    const f = (v) => {
      const n = v / 255;
      return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }

  function detectSiteMode() {
    const styleEls = [OVERRIDE_STYLE_ID, BINDINGS_STYLE_ID]
      .map((id) => document.getElementById(id))
      .filter(Boolean);
    const prevDisabled = styleEls.map((el) => el.disabled);
    styleEls.forEach((el) => {
      el.disabled = true;
    });

    try {
      const targets = [document.body, document.documentElement].filter(Boolean);
      for (const el of targets) {
        const cs = getComputedStyle(el);
        const bg = parseComputedCssColor(cs.backgroundColor);
        if (bg && bg.a > 0.15) {
          return srgbLuminance(bg) >= 0.35 ? 'light' : 'dark';
        }
      }
      // Fallback: inspect text color luminance (dark text -> light page, light text -> dark page)
      if (document.body) {
        const fg = parseComputedCssColor(getComputedStyle(document.body).color);
        if (fg && fg.a > 0.2) {
          return srgbLuminance(fg) >= 0.45 ? 'dark' : 'light';
        }
      }
      // Fallback: explicit HTML theme attributes & color-scheme
      const html = document.documentElement;
      if (html) {
        if (html.hasAttribute('dark')) return 'dark';
        const attr = (
          html.getAttribute('data-color-mode') ||
          html.getAttribute('data-theme') ||
          html.getAttribute('data-bs-theme') ||
          ''
        ).toLowerCase();
        if (attr === 'dark' || attr === 'night') return 'dark';
        if (attr === 'light' || attr === 'day') return 'light';
        const csScheme = (getComputedStyle(html).colorScheme || '').toLowerCase();
        if (csScheme === 'dark') return 'dark';
        if (csScheme === 'light') return 'light';
      }
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } finally {
      styleEls.forEach((el, i) => {
        el.disabled = prevDisabled[i];
      });
    }
  }

  // ---- Fault-tolerant CSS parser for cross-origin text & inline styles ----
  function stripCssComments(css) {
    let out = '';
    let i = 0;
    const n = css.length;
    while (i < n) {
      const ch = css[i];
      if (ch === '"' || ch === "'") {
        const q = ch;
        out += ch;
        i++;
        while (i < n) {
          out += css[i];
          if (css[i] === '\\' && i + 1 < n) {
            out += css[i + 1];
            i += 2;
            continue;
          }
          if (css[i] === q) {
            i++;
            break;
          }
          i++;
        }
      } else if (ch === '/' && css[i + 1] === '*') {
        i += 2;
        while (i < n && !(css[i] === '*' && css[i + 1] === '/')) i++;
        i += 2;
      } else {
        out += ch;
        i++;
      }
    }
    return out;
  }

  function splitDeclarations(blockBody) {
    const decls = [];
    let cur = '';
    let depth = 0;
    let quote = null;
    for (let i = 0; i < blockBody.length; i++) {
      const ch = blockBody[i];
      if (quote) {
        cur += ch;
        if (ch === '\\' && i + 1 < blockBody.length) {
          cur += blockBody[i + 1];
          i++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')' && depth > 0) depth--;
      if (ch === ';' && depth === 0) {
        if (cur.trim()) decls.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) decls.push(cur.trim());
    return decls;
  }

  function extractVarRefs(val) {
    const refs = [];
    const re = /var\(\s*(--[\w-]+)/g;
    let m;
    while ((m = re.exec(val)) !== null) refs.push(m[1]);
    return refs;
  }

  function parseCssTextIntoMap(cssText, candidates, usageMap, hardcoded = null) {
    const clean = stripCssComments(cssText);
    const n = clean.length;
    let i = 0;
    const stack = []; // { header: string, isAt: boolean, skip: boolean, declBuf: string }

    const flushDecls = (selector, body, atStack) => {
      if (!body || !selector) return;
      const decls = splitDeclarations(body);
      for (const d of decls) {
        const colon = d.indexOf(':');
        if (colon === -1) continue;
        const prop = d.slice(0, colon).trim();
        const val = d.slice(colon + 1).trim();
        if (!prop || !val) continue;
        if (prop.startsWith('--')) {
          recordCandidate(candidates, prop, val, selector);
        } else if (val.includes('var(--')) {
          const refs = extractVarRefs(val);
          for (const ref of refs) {
            if (!usageMap.has(ref)) usageMap.set(ref, new Set());
            usageMap.get(ref).add(prop.toLowerCase());
          }
        } else {
          recordHardcoded(hardcoded, selector, prop, val, atStack);
        }
      }
    };

    let buf = '';
    let quote = null;
    while (i < n) {
      const ch = clean[i];
      if (quote) {
        buf += ch;
        if (ch === '\\' && i + 1 < n) {
          buf += clean[i + 1];
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        buf += ch;
        i++;
        continue;
      }
      if (ch === '{') {
        const header = buf.trim();
        buf = '';
        const isAt = header.startsWith('@');
        const skip = /^@(keyframes|-webkit-keyframes|font-face|page|property)\b/i.test(header);
        stack.push({ header, isAt, skip, declBuf: '' });
      } else if (ch === '}') {
        const frame = stack.pop();
        const body = (frame ? frame.declBuf : '') + buf;
        buf = '';
        if (frame && !frame.skip && !frame.isAt) {
          // Find effective selector (if CSS nesting is used, combine parent non-@ selectors)
          const outerSel = stack
            .filter((s) => !s.isAt && s.header)
            .map((s) => s.header)
            .join(' ');
          const effectiveSel = outerSel ? `${outerSel} ${frame.header}` : frame.header;
          const atStack = stack
            .filter((s) => s.isAt && !s.skip && s.header)
            .map((s) => atRuleFromHeader(s.header))
            .filter(Boolean);
          flushDecls(effectiveSel, body, atStack);
        }
      } else if (ch === ';' && stack.length > 0) {
        const top = stack[stack.length - 1];
        if (!top.skip && !top.isAt) {
          top.declBuf += buf + ';';
        }
        buf = '';
      } else {
        buf += ch;
      }
      i++;
    }
  }

  function recordCandidate(candidates, key, rawValue, selector) {
    if (!key || !key.startsWith('--')) return;
    if (!candidates.has(key)) {
      candidates.set(key, {
        key,
        rawValues: [],
        selectors: new Set(),
      });
    }
    const entry = candidates.get(key);
    if (rawValue && !entry.rawValues.includes(rawValue)) entry.rawValues.push(rawValue);
    if (selector) {
      // Split comma-separated selectors cleanly, keeping reasonable length
      selector.split(',').forEach((s) => {
        const trimmed = s.trim();
        if (trimmed && trimmed.length <= 240) entry.selectors.add(trimmed);
      });
    }
  }

  /**
   * Walk a live CSSRuleList. `hardcoded` is `null` inside Shadow DOM roots,
   * because a shadow-tree selector re-emitted into the document sheet would match
   * the wrong elements (or nothing at all).
   */
  function walkCssRuleList(rules, candidates, usageMap, hardcoded = null, atStack = []) {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (r.type === 1 && r.style) {
        // CSSStyleRule
        const sel = r.selectorText || ':root';
        const st = r.style;
        for (let j = 0; j < st.length; j++) {
          const prop = st[j];
          const val = st.getPropertyValue(prop).trim();
          if (!val) continue;
          if (prop.startsWith('--')) {
            recordCandidate(candidates, prop, val, sel);
          } else if (val.includes('var(--')) {
            for (const ref of extractVarRefs(val)) {
              if (!usageMap.has(ref)) usageMap.set(ref, new Set());
              usageMap.get(ref).add(prop.toLowerCase());
            }
          } else {
            recordHardcoded(hardcoded, sel, prop, val, atStack);
          }
        }
      } else if (r.cssRules) {
        // @media, @supports, @layer, @container, etc.
        const at = atRuleForRule(r);
        walkCssRuleList(r.cssRules, candidates, usageMap, hardcoded, at ? [...atStack, at] : atStack);
      }
    }
  }

  // ---- Color filtering & format detection ----
  const RE_VAR_REF = /^var\(\s*(--[\w-]+)(?:\s*,[\s\S]+)?\)$/;
  const RE_RGB_CHANNELS = /^\s*(\d{1,3}(?:\.\d+)?)\s*(?:,|\s)\s*(\d{1,3}(?:\.\d+)?)\s*(?:,|\s)\s*(\d{1,3}(?:\.\d+)?)(?:\s*\/\s*[\d.%]+)?\s*$/;
  const RE_HSL_CHANNELS = /^\s*(-?\d+(?:\.\d+)?(?:deg|rad|turn)?)\s*(?:,|\s)\s*(\d+(?:\.\d+)?)%\s*(?:,|\s)\s*(\d+(?:\.\d+)?)%(?:\s*\/\s*[\d.%]+)?\s*$/;
  const RE_DISQUALIFY = /(gradient\(|url\(|px\b|rem\b|em\b|vh\b|vw\b|vmin\b|vmax\b|ch\b|ex\b|ms\b|\d+s\b|calc\(|clamp\(|min\(|max\(|cubic-bezier|steps\(|^\s*["']|^\s*\d+(\.\d+)?\s*$)/i;

  function detectFormatKind(rawValue, usedOn) {
    const v = String(rawValue || '').trim();
    if (!v) return null;
    if (/^(none|inherit|initial|unset|revert|revert-layer|auto|normal|currentcolor)$/i.test(v)) return null;

    const varMatch = RE_VAR_REF.exec(v);
    if (varMatch) return { formatKind: 'var-ref', aliasTarget: varMatch[1] };

    // Reject multi-part values like box-shadows ("0 2px 4px rgba(...)") or borders ("1px solid #000")
    if (RE_DISQUALIFY.test(v)) return null;

    const hslMatch = RE_HSL_CHANNELS.exec(v);
    if (hslMatch) {
      const sat = parseFloat(hslMatch[2]);
      const lit = parseFloat(hslMatch[3]);
      if (sat >= 0 && sat <= 100 && lit >= 0 && lit <= 100) {
        return { formatKind: 'hsl-channels', aliasTarget: null };
      }
    }

    const rgbMatch = RE_RGB_CHANNELS.exec(v);
    if (rgbMatch) {
      const r = parseFloat(rgbMatch[1]);
      const g = parseFloat(rgbMatch[2]);
      const b = parseFloat(rgbMatch[3]);
      const nonColorProps = ['padding', 'margin', 'gap', 'grid', 'flex', 'z-index', 'font-weight', 'line-height', 'scale', 'aspect'];
      const usedNonColor = (usedOn || []).length > 0 && (usedOn || []).every((p) => nonColorProps.some((nc) => p.includes(nc)));
      if (!usedNonColor && r <= 255 && g <= 255 && b <= 255) {
        return { formatKind: 'rgb-channels', aliasTarget: null };
      }
      return null;
    }

    // Standard color expression (must not have whitespace outside parentheses unless simple color-mix / light-dark)
    if (
      v.startsWith('#') ||
      /^(rgb|rgba|hsl|hsla|oklch|oklab|lch|lab|hwb|color|color-mix|light-dark)\(/i.test(v) ||
      /^[a-z]{3,24}$/i.test(v)
    ) {
      return { formatKind: 'color', aliasTarget: null };
    }

    // Also allow CSS var() wrapped expressions like `rgb(var(--x))` or `rgba(var(--x), 0.5)`?
    // Those reference another variable; if a token is itself `rgba(var(--base), 0.2)`,
    // probe it as `'color'`!
    if (/^(rgb|rgba|hsl|hsla|oklch|color-mix|light-dark)\(/i.test(v)) {
      return { formatKind: 'color', aliasTarget: null };
    }

    return null;
  }

  // ---- Virtual page tokens (hardcoded CSS colors + browser/HTML defaults) ----

  /** Map an at-rule block header (`@media (min-width: 40em)`) to a nestable prelude. */
  function atRuleFromHeader(header) {
    const h = String(header || '').trim();
    if (/^@(media|supports|container)\b/i.test(h)) return h.replace(/;\s*$/, '');
    return null;
  }

  /** Same, for a live CSSRule (`CSSMediaRule` etc.) instance. */
  function atRuleForRule(r) {
    if (!r) return null;
    const name = r.constructor ? r.constructor.name : '';
    const condition = typeof r.conditionText === 'string' ? r.conditionText.trim() : '';
    if (!condition) return null;
    if (name === 'CSSMediaRule') return `@media ${condition}`;
    if (name === 'CSSSupportsRule') return `@supports ${condition}`;
    if (name === 'CSSContainerRule') return `@container ${condition}`;
    return null;
  }

  const LONGHAND_COLOR_PROPS = new Set([
    'color',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'border-block-color',
    'border-inline-color',
    'outline-color',
    'fill',
    'stroke',
    'caret-color',
    'text-decoration-color',
    '-webkit-text-fill-color',
    'accent-color',
  ]);

  // Shorthands are mapped to their color longhand so injection can never widen a
  // border or add a background image: only the colour component is re-pointed.
  const SHORTHAND_COLOR_PROPS = {
    background: 'background-color',
    border: 'border-color',
    'border-top': 'border-top-color',
    'border-right': 'border-right-color',
    'border-bottom': 'border-bottom-color',
    'border-left': 'border-left-color',
    'border-block': 'border-block-color',
    'border-inline': 'border-inline-color',
    outline: 'outline-color',
  };

  const RE_COLOR_START = /^(#[0-9a-f]{3,8}$|#[0-9a-f]{3,8}\b)/i;
  const RE_COLOR_FUNCTION = /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
  const RE_NAMED_COLOR = /^[a-z]{3,24}$/i;
  const RE_SKIP_COLOR_VALUE = /^(none|inherit|initial|unset|revert|revert-layer|auto|currentcolor|transparent)$/i;
  const RE_FETCHY_VALUE = /(gradient\(|url\(|image-set\(|var\()/i;

  // Selector cues: a hardcoded `#fff` used on `pre` is a well, on `a` is a link.
  const RE_SEL_CONTROL = /(^|[\s,>+~(])(button|input|textarea|select|option|fieldset)\b/i;
  const RE_SEL_WELL = /(^|[\s,>+~(])(pre|code|kbd|samp|tt|blockquote|thead|th)\b|(^|[.#:[=~|"'\s-])(code|pre|well|terminal|monospace|quote|kbd)/i;
  const RE_SEL_LINK = /(^|[\s,>+~(])a(?=[\s,.:#[>+~]|$)|:(link|visited|any-link)\b|(^|[.#:[=~|"'\s-])(link|anchor|href)/i;
  const RE_SEL_MUTED = /(^|[\s,>+~(])(small|figcaption|time|caption|sub|sup)\b|(^|[.#:[=~|"'\s-])(muted|secondary|subtle|tertiary|dim|disabled|placeholder|hint)/i;
  const RE_SEL_MEDIA = /(^|[\s,>+~(])(img|picture|video|canvas|iframe|svg|object|embed)\b/i;

  const BUCKET_CATEGORY = {
    bg: 'Surfaces',
    well: 'Surfaces',
    text: 'Text',
    muted: 'Text',
    link: 'Accent',
    border: 'Borders',
    accent: 'Accent',
    'control-bg': 'Actions',
    'control-text': 'Actions',
  };

  function normalizeColorProperty(prop) {
    const p = String(prop || '').toLowerCase();
    if (LONGHAND_COLOR_PROPS.has(p)) return p;
    return SHORTHAND_COLOR_PROPS[p] || null;
  }

  function bucketForBinding(property, selector) {
    const p = String(property || '').toLowerCase();
    const sel = String(selector || '');
    if (p.startsWith('border') || p === 'outline-color' || p === 'stroke' || p === 'accent-color') return 'border';
    if (p === 'fill') return 'accent';
    if (p === 'color' || p === 'caret-color' || p === 'text-decoration-color' || p === '-webkit-text-fill-color') {
      if (RE_SEL_LINK.test(sel)) return 'link';
      if (RE_SEL_CONTROL.test(sel)) return 'control-text';
      if (RE_SEL_MUTED.test(sel)) return 'muted';
      return 'text';
    }
    if (p.startsWith('background')) {
      if (RE_SEL_WELL.test(sel)) return 'well';
      if (RE_SEL_CONTROL.test(sel)) return 'control-bg';
      return 'bg';
    }
    return 'bg';
  }

  function familyOfProperty(property) {
    const p = String(property || '').toLowerCase();
    if (p.startsWith('border') || p === 'outline-color' || p === 'stroke') return 'border';
    if (p === 'color' || p === 'caret-color' || p === 'text-decoration-color' || p === '-webkit-text-fill-color') {
      return 'text';
    }
    return 'bg';
  }

  const BORDER_SIDE_PROPS = ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'];

  /**
   * A `border: 1px solid #e1e4e8` declaration expands into four longhands in the
   * CSSOM. When one token owns all four sides on the same selector, collapse them
   * back into a single `border-color` rule so border-heavy sites stay inside the
   * binding budget instead of spending 4 rules per declaration.
   */
  function collapseBorderSides(bindings) {
    if (!Array.isArray(bindings) || bindings.length < 4) return bindings || [];
    const sideSet = new Set(BORDER_SIDE_PROPS);
    const keyOf = (b) => b.selector + '||' + (b.at || []).join(' ');
    const sidesByGroup = new Map();
    for (const b of bindings) {
      if (!sideSet.has(b.property)) continue;
      const g = keyOf(b);
      if (!sidesByGroup.has(g)) sidesByGroup.set(g, new Set());
      sidesByGroup.get(g).add(b.property);
    }
    const emitted = new Set();
    const out = [];
    for (const b of bindings) {
      if (!sideSet.has(b.property)) {
        out.push(b);
        continue;
      }
      const g = keyOf(b);
      if (emitted.has(g)) continue;
      emitted.add(g);
      const sides = sidesByGroup.get(g);
      if (sides && sides.size === BORDER_SIDE_PROPS.length) {
        out.push({ selector: b.selector, property: 'border-color', at: b.at });
      } else {
        for (const bb of bindings) {
          if (sideSet.has(bb.property) && keyOf(bb) === g) out.push(bb);
        }
      }
    }
    return out;
  }

  const hex2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');

  function serializeRgba(rgba) {
    const r = clamp(rgba.r, 0, 255);
    const g = clamp(rgba.g, 0, 255);
    const b = clamp(rgba.b, 0, 255);
    const a = rgba.a == null ? 1 : clamp(rgba.a, 0, 1);
    if (a >= 0.999) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`;
  }

  function virtualTokenKey(bucket, rgba) {
    const a = rgba.a == null ? 1 : clamp(rgba.a, 0, 1);
    const suffix = a < 0.999 ? `-a${Math.max(1, Math.round(a * 100))}` : '';
    return `--ntb-${bucket}-${hex2(rgba.r)}${hex2(rgba.g)}${hex2(rgba.b)}${suffix}`;
  }

  function colorKeyOf(ok) {
    if (!ok) return '';
    const a = ok.a == null ? 1 : ok.a;
    return `${ok.l.toFixed(3)}_${ok.c.toFixed(3)}_${ok.h.toFixed(0)}_${a.toFixed(2)}`;
  }

  /**
   * Record one hardcoded color declaration for Pass B. Values that reference other
   * variables, images, gradients or multi-part shorthands are rejected here so the
   * CSS never has to be second-guessed at injection time.
   */
  function recordHardcoded(hardcoded, selector, prop, rawValue, atStack, opts) {
    if (!hardcoded) return;
    const longhand = normalizeColorProperty(prop);
    if (!longhand) return;
    const value = String(rawValue || '').trim();
    if (!value || RE_SKIP_COLOR_VALUE.test(value) || RE_FETCHY_VALUE.test(value)) return;
    if (String(selector || '').length > 400) return;
    const isShorthand = String(prop).toLowerCase() !== longhand;
    if (isShorthand && !RE_COLOR_START.test(value) && !RE_COLOR_FUNCTION.test(value) && !RE_NAMED_COLOR.test(value)) {
      return;
    }
    const key = value.toLowerCase().replace(/\s+/g, ' ');
    let entry = hardcoded.get(key);
    if (!entry) {
      if (hardcoded.size >= MAX_HARDCODED_VALUES) return;
      entry = { rawValue: value, binds: [] };
      hardcoded.set(key, entry);
    }
    if (entry.binds.length >= 96) return;
    const at = Array.isArray(atStack) ? atStack.filter(Boolean) : [];
    const atKey = at.join(' ');
    for (const b of entry.binds) {
      if (b.selector === selector && b.property === longhand && b.at.join(' ') === atKey) return;
    }
    const bind = { selector, property: longhand, at };
    // Weak bindings mirror a presentational hint: they must beat the hint but
    // lose to the site's own author CSS, exactly like the hint itself would.
    if (opts && opts.weak) bind.weak = true;
    entry.binds.push(bind);
  }

  // Active baseline roles. Each is only registered when the page genuinely paints
  // it from a browser default or an uncovered inherited value.
  const BASE_HTML_ROLES = [
    { role: 'bg', category: 'Surfaces', property: 'background-color', samples: ['html', 'body'], bind: ['html', 'body'] },
    {
      role: 'surface',
      category: 'Surfaces',
      property: 'background-color',
      samples: ['article', 'main', 'aside', 'header', 'footer', 'nav', 'section'],
      bind: ['article', 'main', 'aside', 'header', 'footer', 'nav', 'section'],
    },
    {
      role: 'surface-well',
      category: 'Surfaces',
      property: 'background-color',
      samples: ['pre', 'code', 'kbd', 'blockquote', 'thead'],
      bind: ['pre', 'code', 'kbd', 'samp', 'blockquote', 'thead'],
    },
    {
      role: 'text',
      category: 'Text',
      property: 'color',
      samples: ['body', 'p', 'li', 'ol', 'ul', 'td', 'dd'],
      bind: ['html', 'body', 'p', 'li', 'ol', 'ul', 'dd', 'dt', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
    },
    { role: 'text-muted', category: 'Text', property: 'color', samples: ['small', 'figcaption', 'time', 'caption'], bind: ['small', 'figcaption', 'time', 'caption'] },
    { role: 'link', category: 'Accent', property: 'color', samples: ['a'], bind: ['a', 'a:link', 'a:visited'] },
    {
      role: 'border',
      category: 'Borders',
      property: 'border-color',
      samples: ['hr', 'table', 'th', 'td', 'blockquote', 'pre', 'input', 'textarea', 'select'],
      bind: ['hr', 'table', 'th', 'td', 'blockquote', 'pre', 'input', 'textarea', 'select'],
    },
    { role: 'control-bg', category: 'Actions', property: 'background-color', samples: ['button', 'input', 'textarea', 'select'], bind: ['button', 'input', 'textarea', 'select'] },
    { role: 'control-text', category: 'Actions', property: 'color', samples: ['button', 'input', 'textarea', 'select'], bind: ['button', 'input', 'textarea', 'select'] },
  ];

  /**
   * A page can leave both `html` and `body` transparent, letting the browser's
   * canvas show through. That canvas is a surface the user actually sees, so it is
   * synthesized from the detected polarity — unless an image or gradient sits on
   * `html`/`body`, in which case painting an opaque colour would hide it.
   */
  function canvasFallbackColor(siteMode) {
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const bi = getComputedStyle(el).backgroundImage;
      if (bi && bi !== 'none') return null;
    }
    return siteMode === 'light' ? { r: 255, g: 255, b: 255, a: 1 } : { r: 18, g: 18, b: 18, a: 1 };
  }

  /**
   * Pass C: derive `--ntb-base-*` tokens for colors a stylesheet never declared.
   * We only register a role when a sampled element's painted colour is neither one
   * of the already-captured token colours nor covered by a captured selector, so a
   * CSS-variable site gains zero redundant tokens.
   */
  function collectBaseHtmlTokens(coveredColorKeys, coverageSources, siteMode) {
    const out = [];
    const covered = (el, property) => {
      const fam = familyOfProperty(property);
      for (let i = 0; i < coverageSources.length; i++) {
        const src = coverageSources[i];
        if (src.family !== fam) continue;
        try {
          if (el.matches(src.selector)) return true;
        } catch (_) {}
      }
      return false;
    };
    const sample = (sel) => {
      try {
        return Array.prototype.slice.call(document.querySelectorAll(sel), 0, 6);
      } catch (_) {
        return [];
      }
    };

    for (const spec of BASE_HTML_ROLES) {
      let chosen = null;
      let anyUncovered = false;
      for (const sel of spec.samples) {
        for (const el of sample(sel)) {
          const cs = getComputedStyle(el);
          const raw =
            spec.property === 'border-color' ? cs.borderTopColor : spec.property === 'color' ? cs.color : cs.backgroundColor;
          const rgba = parseComputedCssColor(raw);
          if (!rgba || rgba.a <= 0.05) continue;
          if (spec.property === 'border-color' && (parseFloat(cs.borderTopWidth) || 0) <= 0) continue;
          if (!chosen) chosen = rgba;
          if (coveredColorKeys.has(colorKeyOf(rgbToOklch(rgba.r, rgba.g, rgba.b, rgba.a)))) continue;
          if (covered(el, spec.property)) continue;
          anyUncovered = true;
        }
        if (anyUncovered) break;
      }
      if (!anyUncovered && spec.role === 'bg') {
        const canvas = canvasFallbackColor(siteMode);
        if (canvas) {
          chosen = canvas;
          anyUncovered = true;
        }
      }
      if (!anyUncovered || !chosen) continue;
      out.push({
        key: `--ntb-base-${spec.role}`,
        rawValue: serializeRgba(chosen),
        computedValue: serializeRgba(chosen),
        formatKind: 'color',
        aliasTarget: null,
        originalOklch: rgbToOklch(chosen.r, chosen.g, chosen.b, chosen.a),
        selectors: spec.bind.slice(),
        usedOn: [spec.property],
        sourceType: 'base-html',
        virtualCategory: spec.category,
        bindings: spec.bind.map((selector) => ({ selector, property: spec.property, at: [] })),
      });
    }
    return out;
  }

  function findSampleElementForSelectors(selectors) {
    const rootEl = document.documentElement;
    for (const sel of selectors) {
      if (!sel || sel === ':root' || sel === 'html' || sel === 'body') continue;
      if (sel.includes(':hover') || sel.includes(':focus') || sel.includes('::')) continue;
      try {
        const el = document.querySelector(sel);
        if (el) return el;
      } catch (_) {}
    }
    return document.body || rootEl;
  }

  function collectAllShadowRoots(startNode, out = []) {
    if (!startNode || !startNode.querySelectorAll) return out;
    if (startNode.shadowRoot && startNode.id !== INSPECTOR_HOST_ID) {
      out.push(startNode.shadowRoot);
      collectAllShadowRoots(startNode.shadowRoot, out);
    }
    const els = startNode.querySelectorAll('*');
    for (let i = 0; i < els.length; i++) {
      if (els[i].id === INSPECTOR_HOST_ID) continue;
      const sr = els[i].shadowRoot;
      if (sr) {
        out.push(sr);
        collectAllShadowRoots(sr, out);
      }
    }
    return out;
  }

  async function scanPageTokens() {
    const candidates = new Map();
    const usageMap = new Map();
    const hardcoded = new Map(); // unique hardcoded color value -> declaring bindings
    const externalUrls = [];
    let sameOriginCount = 0;

    // 1. Walk document.styleSheets & document.adoptedStyleSheets
    const sheets = Array.from(document.styleSheets || []);
    for (const sheet of sheets) {
      if (sheet.ownerNode && (sheet.ownerNode.id === OVERRIDE_STYLE_ID || sheet.ownerNode.id === BINDINGS_STYLE_ID)) continue;
      try {
        const rules = sheet.cssRules;
        walkCssRuleList(rules, candidates, usageMap, hardcoded);
        sameOriginCount++;
      } catch (_) {
        if (sheet.href && /^https?:\/\//i.test(sheet.href)) {
          externalUrls.push(sheet.href);
        }
      }
    }
    for (const sheet of Array.from(document.adoptedStyleSheets || [])) {
      try {
        walkCssRuleList(sheet.cssRules, candidates, usageMap, hardcoded);
        sameOriginCount++;
      } catch (_) {}
    }

    // 2. Walk open Shadow DOM <style> and adoptedStyleSheets
    const shadowRoots = collectAllShadowRoots(document.documentElement);
    for (const sr of shadowRoots) {
      const srSheets = Array.from(sr.styleSheets || []);
      for (const sheet of srSheets) {
        try {
          // Shadow-tree selectors are scoped to that root: capturing their
          // hardcoded colours would emit rules that match light-DOM elements.
          walkCssRuleList(sheet.cssRules, candidates, usageMap, null);
          sameOriginCount++;
        } catch (_) {
          if (sheet.href && /^https?:\/\//i.test(sheet.href)) externalUrls.push(sheet.href);
        }
      }
      const adopted = Array.from(sr.adoptedStyleSheets || []);
      for (const sheet of adopted) {
        try {
          // Skip our own shared override sheet
          if (sheet.cssRules && sheet.cssRules.length === 1 && sheet.cssRules[0].selectorText === ':host, :root') {
            continue;
          }
          walkCssRuleList(sheet.cssRules, candidates, usageMap, null);
        } catch (_) {}
      }
    }

    // 3. Scan inline styles containing custom properties
    if (document.documentElement) {
      const inlineNodes = [document.documentElement, ...(document.querySelectorAll('[style*="--"]') || [])];
      for (const el of inlineNodes) {
        if (!el || el.id === INSPECTOR_HOST_ID) continue;
        const st = el.style;
        if (!st) continue;
        for (let i = 0; i < st.length; i++) {
          const prop = st[i];
          if (prop.startsWith('--')) {
            recordCandidate(candidates, prop, st.getPropertyValue(prop).trim(), el.tagName.toLowerCase());
          }
        }
      }
    }

    // 4. Fetch cross-origin CDN CSS via background service worker
    let externalTexts = {};
    if (externalUrls.length > 0 && chrome?.runtime?.sendMessage) {
      try {
        const resp = await chrome.runtime.sendMessage({ type: MSG_FETCH_CSS, urls: externalUrls });
        if (resp && resp.ok && resp.texts) externalTexts = resp.texts;
      } catch (_) {}
    }
    for (const cssText of Object.values(externalTexts)) {
      if (typeof cssText === 'string' && cssText.length > 0) {
        parseCssTextIntoMap(cssText, candidates, usageMap, hardcoded);
      }
    }

    // 5. Probe live computed values using one reusable offscreen probe element.
    // Temporarily disable #chroma-studio-override synchronously so we measure
    // the website's true original colors with zero paint flicker.
    // Both of our own sheets must be off while we measure, otherwise Pass B/C
    // would sample our themed colours as if they were the site's originals.
    const ownSheets = [OVERRIDE_STYLE_ID, BINDINGS_STYLE_ID, ELEMENT_STYLE_ID]
      .map((id) => document.getElementById(id))
      .filter(Boolean);
    const prevDisabled = ownSheets.map((el) => el.disabled);
    ownSheets.forEach((el) => {
      el.disabled = true;
    });

    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;pointer-events:none;visibility:hidden;contain:strict;';

    const tokens = [];
    let siteMode = 'dark';
    try {
      const mount = document.body || document.documentElement;
      if (mount) mount.appendChild(probe);

      siteMode = detectSiteMode();
      const rootEl = document.documentElement;
      const rootComputed = rootEl ? getComputedStyle(rootEl) : null;
      const rootColorScheme = rootComputed ? rootComputed.colorScheme : '';

      for (const entry of candidates.values()) {
        const key = entry.key;
        const selectors = [...entry.selectors];
        const usedOn = usageMap.has(key) ? [...usageMap.get(key)] : [];
        const rawValue = entry.rawValues[0] || '';

        const fmtInfo = detectFormatKind(rawValue, usedOn);
        if (!fmtInfo) continue;

        // Read computed property value from :root or matching selector element
        let targetEl = rootEl;
        let computedVal = rootComputed ? rootComputed.getPropertyValue(key).trim() : '';
        if (!computedVal && selectors.length) {
          targetEl = findSampleElementForSelectors(selectors);
          if (targetEl) computedVal = getComputedStyle(targetEl).getPropertyValue(key).trim();
        }
        const valueToTest = computedVal || rawValue;
        const targetScheme = targetEl && targetEl !== rootEl ? getComputedStyle(targetEl).colorScheme : rootColorScheme;

        let testCss = valueToTest;
        let resolvedFormatKind = fmtInfo.formatKind;
        if (fmtInfo.formatKind === 'rgb-channels') {
          testCss = `rgb(${valueToTest})`;
        } else if (fmtInfo.formatKind === 'hsl-channels') {
          testCss = `hsl(${valueToTest})`;
        } else if (fmtInfo.formatKind === 'var-ref') {
          // If computedVal already expanded the var(), detect if it expanded to rgb/hsl channels
          const innerFmt = computedVal ? detectFormatKind(computedVal, usedOn) : null;
          if (innerFmt && innerFmt.formatKind === 'rgb-channels') testCss = `rgb(${computedVal})`;
          else if (innerFmt && innerFmt.formatKind === 'hsl-channels') testCss = `hsl(${computedVal})`;
          else testCss = computedVal || rawValue;
        }

        probe.style.colorScheme = targetScheme || '';
        probe.style.color = '';
        probe.style.color = testCss;

        // If CSS parser rejected testCss (e.g. non-color string), probe.style.color remains ''
        if (!probe.style.color) continue;

        const painted = getComputedStyle(probe).color;
        const rgba = parseComputedCssColor(painted);
        if (!rgba) continue;

        const originalOklch = rgbToOklch(rgba.r, rgba.g, rgba.b, rgba.a);
        tokens.push({
          key,
          rawValue,
          computedValue: valueToTest,
          formatKind: resolvedFormatKind,
          aliasTarget: fmtInfo.aliasTarget || null,
          originalOklch,
          selectors,
          usedOn,
        });
      }

      // ---- Pass B0: HTML presentational background attributes ----
      // Legacy table layouts paint surfaces with the HTML `bgcolor` attribute
      // instead of a CSS declaration. Without this pass those elements are
      // invisible to the classifier and keep their original colour forever
      // (e.g. a page background table that stays beige while everything else
      // themes). Attribute selectors keep the fix generic: no per-site
      // selectors, one binding per distinct declared value, and the value
      // flows through the exact same synthesized-token path as a CSS
      // `background-color` declaration.
      if (hardcoded.size < MAX_HARDCODED_VALUES) {
        const bgAttrEls = document.querySelectorAll('[bgcolor]');
        for (let i = 0; i < bgAttrEls.length && i < 800; i++) {
          const el = bgAttrEls[i];
          const raw = el.getAttribute('bgcolor');
          if (!raw) continue;
          const tag = (el.tagName || '').toLowerCase();
          if (!tag) continue;
          const escaped = raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          // Legacy markup often omits the '#'. The CSS probe would reject the
          // bare form, so normalise it for parsing while the selector keeps the
          // literal attribute value (attribute matching is a string match).
          const probeValue = /^[0-9a-fA-F]{3,8}$/.test(raw) ? '#' + raw.toLowerCase() : raw;
          recordHardcoded(hardcoded, tag + '[bgcolor="' + escaped + '"]', 'background-color', probeValue, [], { weak: true });
        }
      }

      // ---- Pass B: hardcoded stylesheet colours -> synthesized `--ntb-*` tokens ----
      // One probe per *unique* declaration value, then every declaring selector
      // becomes a binding on the token for that (role bucket + colour) pair.
      const virtualByKey = new Map();
      const virtualTokens = [];
      const coveredColorKeys = new Set();
      for (const t of tokens) {
        if (t.originalOklch) coveredColorKeys.add(colorKeyOf(t.originalOklch));
      }

      let totalBindings = 0;
      for (const entry of hardcoded.values()) {
        probe.style.colorScheme = rootColorScheme || '';
        probe.style.color = '';
        probe.style.color = entry.rawValue;
        // The CSS parser rejects non-colour values (`1px solid red`, `url(...)`),
        // leaving `style.color` empty: those are skipped, never guessed.
        if (!probe.style.color) continue;
        const painted = getComputedStyle(probe).color;
        const rgba = parseComputedCssColor(painted);
        if (!rgba || rgba.a <= 0.02) continue;
        const oklch = rgbToOklch(rgba.r, rgba.g, rgba.b, rgba.a);

        for (const bind of entry.binds) {
          const bucket = bucketForBinding(bind.property, bind.selector);
          // Images, videos, canvases and iframes keep their own pixels untouched.
          if (
            (bucket === 'bg' || bucket === 'well' || bucket === 'control-bg') &&
            RE_SEL_MEDIA.test(bind.selector)
          ) {
            continue;
          }
          const key = virtualTokenKey(bucket, rgba);
          let tok = virtualByKey.get(key);
          if (!tok) {
            if (virtualTokens.length >= MAX_VIRTUAL_TOKENS) continue;
            tok = {
              key,
              rawValue: serializeRgba(rgba),
              computedValue: serializeRgba(rgba),
              formatKind: 'color',
              aliasTarget: null,
              originalOklch: oklch,
              selectors: [],
              usedOn: [],
              sourceType: 'hardcoded',
              virtualCategory: BUCKET_CATEGORY[bucket] || 'Surfaces',
              bindings: [],
            };
            virtualByKey.set(key, tok);
            virtualTokens.push(tok);
            coveredColorKeys.add(colorKeyOf(oklch));
          }
          if (tok.usedOn.indexOf(bind.property) === -1) tok.usedOn.push(bind.property);
          if (tok.selectors.indexOf(bind.selector) === -1 && tok.selectors.length < MAX_SELECTORS_PER_TOKEN) {
            tok.selectors.push(bind.selector);
          }
          if (tok.bindings.length < MAX_BINDINGS_PER_TOKEN && totalBindings < MAX_TOTAL_BINDINGS) {
            tok.bindings.push({ selector: bind.selector, property: bind.property, at: bind.at, weak: bind.weak === true });
            totalBindings += 1;
          }
        }
      }

      for (const tok of virtualTokens) {
        tok.bindings = collapseBorderSides(tok.bindings);
      }

      // ---- Pass C: browser defaults / plain-HTML colours -> `--ntb-base-*` ----
      if (virtualTokens.length < MAX_VIRTUAL_TOKENS) {
        const coverageSources = [];
        const pushCoverage = (selector, property) => {
          if (coverageSources.length >= 700) return;
          if (!selector || selector.length > 200 || selector.indexOf('::') !== -1) return;
          coverageSources.push({ family: familyOfProperty(property), selector });
        };
        for (const t of tokens) {
          const prop = (t.usedOn || [])[0];
          for (const sel of t.selectors || []) pushCoverage(sel, prop);
        }
        for (const t of virtualTokens) {
          for (const b of t.bindings) pushCoverage(b.selector, b.property);
        }
        for (const tok of collectBaseHtmlTokens(coveredColorKeys, coverageSources, siteMode)) {
          if (virtualTokens.length >= MAX_VIRTUAL_TOKENS) break;
          if (virtualByKey.has(tok.key)) continue;
          virtualByKey.set(tok.key, tok);
          virtualTokens.push(tok);
          coveredColorKeys.add(colorKeyOf(tok.originalOklch));
        }
      }

      tokens.push(...virtualTokens);
    } finally {
      if (probe.parentNode) probe.parentNode.removeChild(probe);
      ownSheets.forEach((el, i) => {
        el.disabled = prevDisabled[i];
      });
    }

    return {
      tokens,
      siteMode,
      scannedSheets: sameOriginCount,
      externalSheets: Object.keys(externalTexts).length,
      shadowRootCount: shadowRoots.length,
      virtualTokenCount: tokens.filter((t) => t.sourceType).length,
      bindingCount: tokens.reduce((n, t) => n + (t.bindings ? t.bindings.length : 0), 0),
    };
  }

  
return { scanPageTokens, detectSiteMode };
})();
  const SAFE_BINDING_PROPS = new Set([
    'color',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'border-block-color',
    'border-inline-color',
    'outline-color',
    'fill',
    'stroke',
    'caret-color',
    'text-decoration-color',
    '-webkit-text-fill-color',
    'accent-color',
  ]);
  function sanitizeCssKey(key) {
    return /^--[\w-]+$/.test(key) ? key : null;
  }

  function sanitizeCssVal(val) {
    if (typeof val !== 'string') return '';
    // Prevent breaking out of declaration block
    return val.replace(/[;{}]/g, '').trim();
  }

  function sanitizeBindingProp(prop) {
    const p = String(prop || '').toLowerCase().trim();
    return SAFE_BINDING_PROPS.has(p) ? p : null;
  }

  /** Keep only at-rule preludes that are safe to nest verbatim. */
  function sanitizeAtRules(at) {
    if (!Array.isArray(at)) return [];
    return at
      .filter((a) => typeof a === 'string' && /^@(media|supports|container)\b[^{};]*$/.test(a.trim()))
      .map((a) => a.trim());
  }

  function wrapAtRules(ruleCss, at) {
    const list = sanitizeAtRules(at);
    let out = ruleCss;
    for (let i = list.length - 1; i >= 0; i--) out = `${list[i]} { ${out} }`;
    return out;
  }

  function boostSelector(sel) {
    const s = String(sel || '').trim();
    if (!s || s.includes('::')) return null;
    // Strip pseudo-classes like :hover only? No, keep them, just wrap safely in :is(...):not(#_#_)
    if (s === ':root' || s === 'html' || s === 'body') return `${s}:not(#_#_)`;
    return `:is(${s}):not(#_#_)`;
  }

  function buildCssText(siteTokens, selectors, stubbornKeys = null) {
    const entries = Object.entries(siteTokens || {})
      .map(([k, v]) => [sanitizeCssKey(k), sanitizeCssVal(v)])
      .filter(([k, v]) => k && v);

    if (!entries.length) return { docCss: '', shadowCss: '' };

    const decls = entries.map(([k, v]) => `  ${k}: ${v} !important;`).join('\n');
    let docCss = `:root, html, body, :root:not(#_#_), html:not(#_#_), body:not(#_#_) {\n${decls}\n}`;

    if (selectors && typeof selectors === 'object') {
      const byDeclBlock = new Map();
      for (const [sel, keys] of Object.entries(selectors)) {
        if (!sel || !Array.isArray(keys) || !keys.length) continue;
        const boosted = boostSelector(sel);
        if (!boosted) continue;
        const subEntries = keys
          .map((k) => [sanitizeCssKey(k), sanitizeCssVal(siteTokens[k])])
          .filter(([k, v]) => k && v);
        if (!subEntries.length) continue;
        const block = subEntries.map(([k, v]) => `  ${k}: ${v} !important;`).join('\n');
        if (!byDeclBlock.has(block)) byDeclBlock.set(block, []);
        byDeclBlock.get(block).push(boosted);
      }
      for (const [block, sels] of byDeclBlock.entries()) {
        docCss += `\n${sels.join(', ')} {\n${block}\n}`;
      }
    }

    if (stubbornKeys && stubbornKeys.size > 0) {
      const stubbornDecls = [];
      for (const k of stubbornKeys) {
        const sk = sanitizeCssKey(k);
        const sv = sanitizeCssVal(siteTokens[k]);
        if (sk && sv) stubbornDecls.push(`  ${sk}: ${sv} !important;`);
      }
      if (stubbornDecls.length > 0) {
        docCss += `\n:is(html, body, ytd-app, ytd-masthead, #app, #root, main, [dark], [light], [data-theme], *):not(#_#_) {\n${stubbornDecls.join('\n')}\n}`;
      }
    }

    const shadowCss = `:host, :root, :host(:not(#_#_)), :root:not(#_#_) {\n${decls}\n}`;
    return { docCss, shadowCss };
  }

  /**
   * Build the structural bindings sheet once per scan. Every rule points a real
   * page selector at a synthesized `--ntb-*` token, so the live value sheet can
   * re-theme hundreds of hardcoded declarations with a single string update.
   */
  function buildBindingsCss(bindings) {
    const list = Array.isArray(bindings) ? bindings : [];
    if (!list.length) return '';
    const seen = new Set();
    const rules = [];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b || typeof b !== 'object') continue;
      const tokenKey = sanitizeCssKey(b.tokenKey);
      const prop = sanitizeBindingProp(b.property);
      if (!tokenKey || !prop) continue;
      const rawSel = String(b.selector || '').trim();
      if (!rawSel || rawSel.length > 400 || rawSel.includes('::')) continue;
      // The at-rule context is part of the identity: `p { color }` for the base
      // rule and `@media (max-width: 600px) { p { color } }` are different rules
      // and both must survive, or responsive styling silently collapses.
      const atKey = sanitizeAtRules(b.at).join(' ');
      const dedupe = rawSel + '|' + prop + '|' + atKey;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      // Weak bindings stand in for a presentational hint: they must beat the
      // hint (specificity 0) but lose to the site's own author CSS and to our
      // strong bindings, so no `:not(#_#_)` boost and no `!important` here.
      const weak = b.weak === true;
      const sel = weak ? rawSel : boostSelector(rawSel);
      if (!sel) continue;
      const important = weak ? '' : ' !important';
      rules.push(wrapAtRules(`${sel} { ${prop}: var(${tokenKey})${important}; }`, b.at));
    }
    return rules.join('\n');
  }

// ---------------- QA HARNESS ----------------
const __cv = document.createElement('canvas'); __cv.width = 1; __cv.height = 1;
const __ctx = __cv.getContext('2d', { willReadFrequently: true });
function rgbaOf(css) {
  if (css == null) return null;
  const s = String(css).trim();
  if (!s || s === 'none' || s === 'transparent' || s === 'currentcolor') return null;
  try { __ctx.clearRect(0, 0, 1, 1); __ctx.fillStyle = '#000'; __ctx.fillStyle = s; __ctx.fillRect(0, 0, 1, 1); var d = __ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; } catch (e) { return null; }
}
function lum(rgb) {
  const f = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
function ratio(a, b) { const l1 = lum(a), l2 = lum(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + 0.05) / (lo + 0.05); }
function rgbKey(rgb) { return rgb ? rgb[0] + ',' + rgb[1] + ',' + rgb[2] : ''; }
function isVisible(el) {
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.25) return false;
  const r = el.getBoundingClientRect();
  return r.width >= 2 && r.height >= 2;
}
function textOf(el) { return (el.innerText || el.textContent || '').trim(); }
function shortSel(el) {
  let s = el.tagName.toLowerCase();
  if (el.id) s += '#' + el.id;
  const cls = (el.getAttribute('class') || '').trim().split(/\s+/).slice(0, 2).filter(Boolean);
  if (cls.length) s += '.' + cls.join('.');
  return s.slice(0, 90);
}
function effBg(el) {
  let node = el;
  const stack = [];
  while (node && node !== document.documentElement) {
    const rgb = rgbaOf(getComputedStyle(node).backgroundColor);
    if (rgb && rgb[3] > 0.02) { stack.push(rgb); if (rgb[3] >= 0.99) break; }
    node = node.parentElement;
  }
  if (!stack.length || stack[stack.length - 1][3] < 0.99) {
    const cbody = rgbaOf(getComputedStyle(document.body).backgroundColor);
    const chtml = rgbaOf(getComputedStyle(document.documentElement).backgroundColor);
    const base = (cbody && cbody[3] >= 0.99) ? cbody : (chtml && chtml[3] >= 0.99 ? chtml : [255,255,255,1]);
    stack.push(base);
  }
  let out = stack.pop();
  while (stack.length) {
    const top = stack.pop();
    const a = top[3];
    out = [Math.round(top[0]*a + out[0]*(1-a)), Math.round(top[1]*a + out[1]*(1-a)), Math.round(top[2]*a + out[2]*(1-a)), 1];
  }
  return out;
}
async function qaRun(opts) {
  opts = opts || {};
  const t0 = performance.now();
  const scan = await scanner.scanPageTokens();
  const siteMode = scan.siteMode;
  const preset = PRESETS.filter((p) => p.mode === siteMode)[0] || PRESETS[0];
  const engine = preset.tokens;
  const proj = projectThemeToSite(engine, scan.tokens, siteMode, null, {});
  const docCss = buildCssText(proj.siteTokens, proj.selectors, null).docCss;
  const bindCss = buildBindingsCss(proj.bindings);
  const elCss = buildElementRulesCss(opts.elementRules || {});
  const scanMs = performance.now() - t0;

  const sampleEls = [].slice.call(document.querySelectorAll('body *'), 0, 5000);
  const before = new Map();
  for (const el of sampleEls) {
    const cs = getComputedStyle(el);
    before.set(el, { bg: cs.backgroundColor, color: cs.color, border: cs.borderTopColor });
  }

  function mount(id, kind, css) {
    let s = document.getElementById(id);
    if (!s) { s = document.createElement('style'); s.id = id; s.setAttribute('data-chroma-studio', kind); document.head.appendChild(s); }
    s.textContent = css;
    return s;
  }
  mount('chroma-studio-bindings', 'bindings', bindCss);
  mount('chroma-studio-override', 'override', docCss);
  mount('chroma-studio-element-rules', 'element-rules', elCss);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  const themed = new Map();
  for (const [k, v] of Object.entries(proj.siteTokens)) {
    const rgba = rgbaOf(v);
    if (rgba) themed.set(rgbKey(rgba), [k, v]);
  }

  const uncolored = new Map();
  const unchanged = new Map();
  for (const el of sampleEls) {
    if (!isVisible(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (/^(img|video|canvas|iframe|svg|object|embed|picture|input|select|textarea|option|progress|meter)$/.test(tag)) continue;
    const cs = getComputedStyle(el);
    const bg = rgbaOf(cs.backgroundColor);
    if (!bg || bg[3] < 0.95) continue;
    const key = rgbKey(bg);
    const b = before.get(el);
    const origKey = b ? rgbKey(rgbaOf(b.bg) || [0,0,0,0]) : '';
    if (themed.has(key)) {
      if (origKey === key && key !== '0,0,0,0') unchanged.set(key, (unchanged.get(key) || 0) + 1);
      continue;
    }
    if (origKey === key) continue;
    let entry = uncolored.get(key);
    if (!entry) { entry = { rgb: key, orig: origKey, count: 0, samples: [] }; uncolored.set(key, entry); }
    entry.count += 1;
    if (entry.samples.length < 6) entry.samples.push(shortSel(el));
  }

  const textSel = 'p, li, a[href], h1, h2, h3, h4, h5, h6';
  const failures = [];
  const checked = { count: 0 };
  for (const el of [].slice.call(document.querySelectorAll(textSel), 0, 3000)) {
    if (!isVisible(el)) continue;
    if (!textOf(el)) continue;
    const cs = getComputedStyle(el);
    const fg = rgbaOf(cs.color);
    if (!fg) continue;
    const bg = effBg(el);
    checked.count += 1;
    const r = ratio(fg.slice(0, 3), bg.slice(0, 3));
    if (r < 4.5) {
      failures.push({ tag: el.tagName.toLowerCase(), font: Math.round(parseFloat(cs.fontSize)), bold: parseInt(cs.fontWeight, 10) >= 600, fg: rgbKey(fg), bg: rgbKey(bg), ratio: Math.round(r * 100) / 100, sel: shortSel(el), text: textOf(el).slice(0, 42) });
    }
  }

  const cat = {};
  let unchangedTokens = 0;
  const surfaceList = [];
  for (const tok of proj.classifiedTokens || []) {
    cat[tok.category] = (cat[tok.category] || 0) + 1;
    const v = proj.siteTokens[tok.key];
    if (!v) continue;
    if (tok.rawValue) {
      const orig = rgbaOf(tok.rawValue);
      const now = rgbaOf(v);
      if (orig && now && rgbKey(orig) === rgbKey(now)) unchangedTokens += 1;
    }
    if (tok.category === 'Surfaces' || tok.category === 'Actions' || tok.category === 'Borders') {
      surfaceList.push({ key: tok.key, cat: tok.category, val: v, origHex: tok.rawValue, bindings: (tok.bindings || []).length });
    }
  }

  const palette = {};
  for (const [k, v] of Object.entries(proj.siteTokens)) {
    const rgba = rgbaOf(v);
    if (!rgba) continue;
    if (rgba[3] < 0.99) continue;
    const kk = rgbKey(rgba);
    if (!palette[kk]) palette[kk] = [];
    if (palette[kk].length < 4) palette[kk].push(k);
  }
  const distinctOpaque = Object.keys(palette).length;

  return {
    siteMode, preset: preset.id, url: location.href,
    scanMs: Math.round(scanMs),
    tokens: scan.tokens.length, virtualTokens: scan.virtualTokenCount, bindings: proj.bindings.length,
    styleNodes: document.querySelectorAll('style[data-chroma-studio]').length,
    bodyBgComputed: getComputedStyle(document.body).backgroundColor,
    htmlBgComputed: getComputedStyle(document.documentElement).backgroundColor,
    categoryCounts: cat,
    distinctOpaqueThemedColors: distinctOpaque,
    unchangedTokens,
    uncolored: [].concat(...Array.from(uncolored.values()).sort((a, b) => b.count - a.count).slice(0, 18)),
    uncoloredDistinct: uncolored.size,
    unchangedOpaque: [].concat(...Array.from(unchanged.entries()).slice(0, 8).map(([k, n]) => ({ rgb: k, count: n }))),
    checkedText: checked.count,
    contrastFailures: failures.sort((a, b) => a.ratio - b.ratio).slice(0, 40),
    contrastFailureCount: failures.length,
    surfaceTokens: surfaceList.slice(0, 60),
    paletteTop: Object.entries(palette).sort((a, b) => b[1].length - a[1].length).slice(0, 12),
  };
}
return JSON.stringify(await qaRun(window.__QA_OPTS || {}));
})()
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
      const dist = Math.hypot((ok.l - targetL) * 0.85, (a - tA) * 2.2, (b - tB) * 2.2);
      return maskFalloff(dist, tolerance, feather);
    };
  }

  // Hue arc: the CORE is everything from `start` clockwise to `end`; the gap
  // behind it is covered by two independent wings, `featherLeft` (just before
  // `start`) and `featherRight` (just after `end`). Both are measured as the
  // distance you would travel along the wheel, never by subtraction, so a range
  // that wraps through 0deg behaves exactly like one that does not.
  const start = mask.hueStart;
  const span = effectiveHueSpan(mask);
  const fullCircle = span >= 360;
  const featherLeft = mask.featherLeft;
  const featherRight = mask.featherRight;
  const gate = mask.minChroma;
  const gateFloor = gate > 0 ? gate * 0.4 : 0;
  return (ok) => {
    // The chroma gate is checked BEFORE the hue distance: most tokens on a real
    // page are neutrals, and skipping the trig for them is the biggest win here.
    if (ok.c <= gateFloor) return 0;
    let hWeight = 1;
    if (!fullCircle) {
      const dStart = (((ok.h - start) % 360) + 360) % 360;
      if (dStart <= span) {
        hWeight = 1;
      } else {
        const beyondEnd = dStart - span;
        const beforeStart = 360 - dStart;
        const wRight = featherRight > 0 ? maskFalloff(beyondEnd, 0, featherRight) : 0;
        const wLeft = featherLeft > 0 ? maskFalloff(beforeStart, 0, featherLeft) : 0;
        hWeight = wRight > wLeft ? wRight : wLeft;
      }
      if (hWeight <= 0) return 0;
    }
    if (!(gate > 0) || ok.c >= gate) return hWeight;
    // Soft chroma gate: full strength at `minChroma`, nothing at 40% of it,
    // linear between so a near-gray tinted surface fades in instead of flickering.
    return hWeight * ((ok.c - gateFloor) / (gate * 0.6));
  };
}

/**
 * Apply one layer's offsets to a single OKLCH colour.
 *
 * Delegates to `color-adjust.js` — the one pipeline shared with whole-theme
 * tuning — so adaptive contrast pivots, two-axis separation and honest dehaze
 * behave identically here and in "All Colors". It runs per token instead of per
 * theme because a string round-trip per token would blow the frame budget, and
 * it takes the projector's accent classification rather than re-resolving keys.
 */
function transformOklch(ok, o, stats, isAccent) {
  return safeOklchOutput(adjustOklchWithRole(ok, Boolean(isAccent), o, stats), ok);
}

/**
 * Reduce chroma until the colour fits sRGB, using scalars only.
 *
 * `color-math.js` has `maxSrgbChroma`, but that recomputes `cos`/`sin` and
 * allocates a 3-array on all 12 binary-search steps, which dominated a 600-token
 * drag. Here the hue direction is resolved once and the search works on numbers,
 * so a clipped token costs ~1 trig call instead of 12 plus 12 allocations.
 */
function fitChromaToGamut(l, c, h) {
  if (!(c > 0)) return 0;
  const rad = (h * Math.PI) / 180;
  const ca = Math.cos(rad);
  const cb = Math.sin(rad);
  const inGamut = (chroma) => {
    const a = chroma * ca;
    const b = chroma * cb;
    const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = l - 0.0894841775 * a - 1.2914855480 * b;
    const l3 = l_ * l_ * l_;
    const m3 = m_ * m_ * m_;
    const s3 = s_ * s_ * s_;
    const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
    const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
    const bl = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3;
    return r >= -0.001 && r <= 1.001 && g >= -0.001 && g <= 1.001 && bl >= -0.001 && bl <= 1.001;
  };
  if (inGamut(c)) return c;
  let lo = 0;
  let hi = c;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) * 0.5;
    if (inGamut(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Brand-new layer with every mask/offset at its default. */
function defaultFineTuneLayer(kind = 'hue', maskOverrides = null, offsetsOverrides = null) {
  const layer = {
    id: 'ft-' + Math.random().toString(36).slice(2, 8),
    label: '',
    enabled: true,
    kind: kind === 'neutral' || kind === 'color' ? kind : 'hue',
    mask: { ...FT_MASK_DEFAULTS, ...(maskOverrides || {}) },
    offsets: { ...FT_OFFSET_DEFAULTS, ...(offsetsOverrides || {}) },
  };
  layer.label = describeFineTuneLayer(layer);
  return layer;
}

/**
 * Turn a picked colour (eyedropper, element swatch, cluster chip) into a layer
 * whose mask already selects that colour's family.
 * - Near-gray  -> `neutral` band around its lightness.
 * - Chromatic  -> `hue` window of +/-15deg (catches hover/active variants).
 * - `kind: 'color'` opts into an exact perceptual match instead.
 */
function createLayerFromPickedOklch(ok, options = {}) {
  const src = ok || { l: 0.5, c: 0, h: 0, a: 1 };
  if (options.kind === 'color') {
    return defaultFineTuneLayer('color', {
      targetL: clamp(num(src.l, 0.5), 0, 1),
      targetC: clamp(num(src.c, 0), 0, 0.4),
      targetH: Math.round(normaliseHue(num(src.h, 0))),
    });
  }
  if (src.c <= 0.04) {
    return defaultFineTuneLayer('neutral', {
      lMin: clamp(src.l - 0.1, 0, 1),
      lMax: clamp(src.l + 0.1, 0, 1),
    });
  }
  const centre = normaliseHue(src.h);
  return defaultFineTuneLayer('hue', {
    hueStart: normaliseHue(centre - 15),
    hueEnd: normaliseHue(centre + 15),
    featherLeft: 12,
    featherRight: 12,
    allHues: false,
    hueCenter: Math.round(centre) % 360,
    hueSpread: 15,
  });
}

function describeFineTuneLayer(layer) {
  if (!layer) return 'Adjustment';
  const mask = { ...FT_MASK_DEFAULTS, ...(layer.mask || {}) };
  if (layer.kind === 'neutral') {
    const band = mask.lMax <= 0.4 ? 'Darks' : mask.lMin >= 0.55 ? 'Lights' : 'Mid-grays';
    return `${band} (L ${Number(mask.lMin).toFixed(2)}-${Number(mask.lMax).toFixed(2)})`;
  }
  if (layer.kind === 'color') {
    return `Picked ${oklchToHex(mask.targetL, mask.targetC, mask.targetH)}`;
  }
  if (effectiveHueSpan(mask) >= 360) return 'All hues';
  const centre = normaliseHue(mask.hueStart + effectiveHueSpan(mask) / 2);
  return `${hueFamilyName(centre)} (${Math.round(normaliseHue(mask.hueStart))}\u00b0-${Math.round(
    normaliseHue(mask.hueEnd),
  )}\u00b0)`;
}

/** One-line summary of what a layer actually changes, for the layer list. */
function describeFineTuneOffsets(layer) {
  const o = (layer && layer.offsets) || {};
  const signed = (v, digits) => `${v > 0 ? '+' : ''}${Number(v).toFixed(digits)}`;
  const parts = [];
  if (Math.abs(num(o.hueShift, 0)) > 0.4) parts.push(`Hue ${signed(Math.round(o.hueShift), 0)}\u00b0`);
  if (Math.abs(num(o.chromaGain, 1) - 1) > 0.005) parts.push(`C ${Number(o.chromaGain).toFixed(2)}\u00d7`);
  if (Math.abs(num(o.lightShift, 0)) > 0.002) parts.push(`L ${signed(o.lightShift, 2)}`);
  if (num(o.tintChroma, 0) > 0.002) parts.push(`Tint ${Math.round(num(o.tintChroma, 0) * 100)}%`);
  const fxKeys = ['contrast', 'separation', 'dehaze', 'vibrance', 'warmth', 'lift', 'gain', 'gamma'];
  const touched = fxKeys.filter((k) => Math.abs(num(o[k], FT_OFFSET_DEFAULTS[k]) - FT_OFFSET_DEFAULTS[k]) > 1e-6);
  if (touched.length) parts.push(`+${touched.length} FX`);
  return parts.length ? parts.join(' \u00b7 ') : 'No change yet';
}

/** True when a layer's offsets are all identity (i.e. it cannot repaint anything). */
function isIdentityLayer(layer) {
  if (!layer || !layer.offsets) return true;
  return Object.keys(FT_OFFSET_DEFAULTS).every((k) => {
    const v = layer.offsets[k];
    return v == null || Math.abs(Number(v) - FT_OFFSET_DEFAULTS[k]) < 1e-6;
  });
}

const RGB_CHANNELS_RE = /^\d{1,3}([, ]\s*\d{1,3}){2}$/;
const HSL_CHANNELS_RE = /^\d{1,3}(?:deg)?[, ]\s*\d{1,3}%[, ]\s*\d{1,3}%$/;

/** Best-effort format detection when a caller has no classified token metadata. */
function inferFormatKind(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return 'color';
  if (RGB_CHANNELS_RE.test(s)) return 'rgb-channels';
  if (HSL_CHANNELS_RE.test(s)) return 'hsl-channels';
  return 'color';
}

/**
 * Parse a projected `{ tokenKey: cssValue }` map once into the flat structure the
 * per-frame transform needs. Callers cache the result per colour-map identity.
 *
 * `tokenMeta[key]` = `{ formatKind, rawValue, isAccent }` from the bridge; it is
 * optional and only used to keep raw-channel tokens serializing natively.
 */
function prepareFineTuneBase(baseSiteTokens, tokenMeta = null) {
  const out = [];
  for (const [key, value] of Object.entries(baseSiteTokens || {})) {
    const ok = parseAnyColor(value);
    if (!ok) continue;
    const meta = tokenMeta && tokenMeta[key] ? tokenMeta[key] : null;
    out.push({
      key,
      ok,
      formatKind: (meta && meta.formatKind) || inferFormatKind(value),
      rawValue: (meta && meta.rawValue) || '',
      isAccent: Boolean(meta && meta.isAccent),
    });
  }
  // Non-enumerable back-reference: lets `applyFineTuneLayers` refuse a cached
  // parse that belongs to a different colour map instead of silently producing
  // values for keys the caller never asked about.
  Object.defineProperty(out, 'base', { value: baseSiteTokens || null, enumerable: false });
  return out;
}

/**
 * Pre-allocated output buffer for drag frames.
 *
 * Copying a 600-key colour map costs ~1.7ms on its own, which is most of the
 * frame budget. A buffer copies once, then each frame restores only the keys the
 * previous frame wrote and patches the new ones, so a drag touches ~N keys
 * instead of re-copying the map.
 *
 * The caller owns the buffer and MUST invalidate it (`base` identity) whenever the
 * pre-tune projection changes.
 */
function createFineTuneBuffer(baseSiteTokens) {
  const base = baseSiteTokens || {};
  return { base, out: { ...base }, touched: [] };
}

/**
 * Apply an ordered layer stack over a projected colour map.
 *
 * Returns `{ siteTokens, matchStatsByLayer }` where each layer's stats hold
 * `{ count, samples: [{ key, beforeCss, afterCss }] }` (up to 16 pairs) so the UI
 * can show "Matched 24 tokens" with before/after swatches without a second pass.
 *
 * Pass `options.buffer` (from `createFineTuneBuffer`) on the 60fps path; the
 * returned `siteTokens` is then the buffer's stable object, mutated in place.
 */
function applyFineTuneLayers(baseSiteTokens, layers, options = {}) {
  const source = baseSiteTokens || {};
  const active = (Array.isArray(layers) ? layers : []).filter((l) => l && l.enabled !== false);
  const matchStatsByLayer = {};
  const buffer = options.buffer && options.buffer.base === source ? options.buffer : null;
  const cached = options.prepared;
  const entries =
    Array.isArray(cached) && (!cached.base || cached.base === source)
      ? cached
      : prepareFineTuneBase(source, options.tokenMeta);

  // Undo the previous frame's writes before anything else, so the buffer always
  // starts from the current pre-tune colours (a layer may have been deleted or
  // disabled since the last frame). `touched` holds indices into the parsed
  // entries, which are stable for as long as the buffer's base is.
  const restoreBuffer = () => {
    if (!buffer) return;
    const touched = buffer.touched;
    for (let i = 0; i < touched.length; i++) {
      const entry = entries[touched[i]];
      if (entry) buffer.out[entry.key] = source[entry.key];
    }
    touched.length = 0;
  };

  if (!active.length) {
    restoreBuffer();
    return { siteTokens: buffer ? buffer.out : source, matchStatsByLayer };
  }

  const locked =
    options.lockedKeys instanceof Set
      ? options.lockedKeys
      : new Set(Array.isArray(options.lockedKeys) ? options.lockedKeys : []);
  // Palette statistics for the adaptive contrast/separation pivots. Computed
  // once per pass from the PRE-tune colours, so every layer in the stack agrees
  // on the midpoint and a drag can never make the pivot chase itself.
  const paletteStats = computePaletteStats(entries);
  // Resolve each layer's defaults ONCE; the per-token loop must not allocate.
  const stack = active.map(prepareLayer);
  const out = buffer ? buffer.out : { ...source };
  const prevTouched = buffer ? buffer.touched : null;
  // Composite per token, indexed by position in `entries`: an array lookup is
  // cheaper than hashing 600 string keys twenty-four hundred times a frame.
  const running = new Array(entries.length);
  const lockedCount = locked.size;

  for (let li = 0; li < stack.length; li++) {
    const layer = stack[li];
    const matchStats = { count: 0, samples: [] };
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (lockedCount !== 0 && locked.has(entry.key)) continue;
      const current = running[i] || entry.ok;
      const w = layer.weigher(current);
      if (w <= 0.001) continue;

      const target = transformOklch(current, layer.offsets, paletteStats, entry.isAccent);
      const l = clamp(current.l + (target.l - current.l) * w, 0, 1);
      // Shortest-arc blend so a +170deg shift on a 20deg colour does not sweep
      // the wrong way round the wheel at partial weight.
      const arc = ((((target.h - current.h) % 360) + 540) % 360) - 180;
      const h = normaliseHue(current.h + arc * w);
      const rawC = current.c + (target.c - current.c) * w;
      const c = clamp(fitChromaToGamut(l, rawC, h), 0, 0.4);
      const next = { l, c, h, a: current.a != null ? current.a : 1 };

      running[i] = next;
      matchStats.count += 1;
      // Only the handful of preview pairs pay for a string here; every other
      // token is serialized once, after the whole stack has settled.
      if (matchStats.samples.length < 16) {
        matchStats.samples.push({
          key: entry.key,
          // "Before" is deliberately the PRE-tune colour: that is what the user
          // is comparing against, not an intermediate layer's output.
          beforeCss: source[entry.key] != null ? source[entry.key] : out[entry.key],
          afterCss: serializeTokenColor(next, entry.formatKind, entry.rawValue),
        });
      }
    }
    matchStatsByLayer[layer.id] = matchStats;
  }

  // Single write pass: one serialization and one property write per touched
  // token, however many layers touched it.
  const touchedNext = buffer ? [] : null;
  for (let i = 0; i < entries.length; i++) {
    const final = running[i];
    if (!final) continue;
    const entry = entries[i];
    const safeFinal = safeOklchOutput(final, entry.ok);
    out[entry.key] = serializeTokenColor(safeFinal, entry.formatKind, entry.rawValue);
    if (touchedNext) touchedNext.push(i);
  }
  if (buffer) {
    // Tokens the current stack no longer touches fall back to their pre-tune
    // colour, so disabling or deleting a layer shows up on the very next frame.
    for (let i = 0; i < prevTouched.length; i++) {
      const idx = prevTouched[i];
      if (running[idx]) continue;
      const entry = entries[idx];
      if (entry) out[entry.key] = source[entry.key];
    }
    buffer.touched = touchedNext;
  }

  return { siteTokens: out, matchStatsByLayer };
}

/**
 * One layer applied to a single colour, weight-blended exactly like the drag
 * loop. Deliberately NOT used on the hot path (the loop keeps its own inlined
 * copy); this is for the preview strips, which touch a few dozen samples.
 */
function sampleLayerColor(ok, prep) {
  const w = prep.weigher(ok);
  if (w <= 0.001) return ok;
  const target = transformOklch(ok, prep.offsets, null, false);
  const l = clamp(ok.l + (target.l - ok.l) * w, 0, 1);
  const arc = ((((target.h - ok.h) % 360) + 540) % 360) - 180;
  const h = normaliseHue(ok.h + arc * w);
  const c = clamp(fitChromaToGamut(l, ok.c + (target.c - ok.c) * w, h), 0, 0.4);
  return { l, c, h, a: ok.a == null ? 1 : ok.a };
}

function bandStops(count, sample) {
  const stops = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const out = sample(t);
    stops.push(`${oklchToCss(out.l, out.c, out.h)} ${(t * 100).toFixed(2)}%`);
  }
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

/**
 * The OUTPUT spectrum: the 0-360 hue wheel after this layer's offsets, applied
 * only where the mask selects. Painting this next to the input spectrum is what
 * makes "Reds -> Teals" visible before the page even repaints.
 */
function previewHueBandCss(layer, options = {}) {
  const prep = prepareLayer(layer || {});
  const steps = clamp(Math.round(num(options.steps, 36)), 8, 72);
  const l = clamp(num(options.l, 0.62), 0, 1);
  const c = clamp(num(options.c, 0.16), 0, 0.4);
  return bandStops(steps, (t) => sampleLayerColor({ l, c, h: t * 360, a: 1 }, prep));
}

/** The same idea for the neutral ramp: black -> white after the layer's offsets. */
function previewNeutralBandCss(layer, options = {}) {
  const prep = prepareLayer(layer || {});
  const steps = clamp(Math.round(num(options.steps, 20)), 4, 40);
  return bandStops(steps, (t) => sampleLayerColor({ l: t, c: 0.004, h: 0, a: 1 }, prep));
}

/**
 * Condense a whole page's painted colours into at most `maxClusters` chips.
 *
 * Two-stage: quantize into fast perceptual buckets (6 neutral lightness steps +
 * 12 hue sectors x 3 lightness bands), then greedily merge the closest pair until
 * the strip fits. Bucket count is capped at 6 + 36, so the O(n^2) merge scan never
 * exceeds ~900 comparisons no matter how many tokens the page has.
 *
 * Sorted neutrals dark -> light first, then chromatics around the hue wheel, so
 * the strip reads like a lighting ramp followed by a colour wheel.
 */
function clusterSiteColors(siteTokens, maxClusters = 18) {
  const buckets = new Map();
  for (const [key, value] of Object.entries(siteTokens || {})) {
    const ok = parseAnyColor(value);
    if (!ok || ok.a < 0.05) continue;
    const isNeutral = ok.c <= 0.045;
    const bucketId = isNeutral
      ? 'n' + clamp(Math.round(ok.l * 5), 0, 5)
      : 'c' + Math.floor(normaliseHue(ok.h) / 30) + '-' + clamp(Math.floor(ok.l * 3), 0, 2);
    const rad = (ok.h * Math.PI) / 180;
    let bucket = buckets.get(bucketId);
    if (!bucket) {
      bucket = { isNeutral, l: 0, a: 0, b: 0, count: 0, keys: [] };
      buckets.set(bucketId, bucket);
    }
    bucket.l += ok.l;
    bucket.a += ok.c * Math.cos(rad);
    bucket.b += ok.c * Math.sin(rad);
    bucket.count += 1;
    if (bucket.keys.length < 8) bucket.keys.push(key);
  }

  const list = [...buckets.values()].map((b) => ({
    isNeutral: b.isNeutral,
    l: b.l / b.count,
    a: b.a / b.count,
    b: b.b / b.count,
    count: b.count,
    keys: b.keys,
  }));

  while (list.length > Math.max(1, maxClusters)) {
    let bi = 0;
    let bj = 1;
    let best = Infinity;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const d = Math.hypot(
          (list[i].l - list[j].l) * 0.85,
          (list[i].a - list[j].a) * 2.2,
          (list[i].b - list[j].b) * 2.2,
        );
        if (d < best) {
          best = d;
          bi = i;
          bj = j;
        }
      }
    }
    const A = list[bi];
    const B = list[bj];
    const total = A.count + B.count;
    list[bi] = {
      isNeutral: A.isNeutral || B.isNeutral,
      l: (A.l * A.count + B.l * B.count) / total,
      a: (A.a * A.count + B.a * B.count) / total,
      b: (A.b * A.count + B.b * B.count) / total,
      count: total,
      keys: [...new Set([...A.keys, ...B.keys])].slice(0, 8),
    };
    list.splice(bj, 1);
  }

  const clusters = list.map((b) => {
    const c = Math.hypot(b.a, b.b);
    const h = c > 1e-4 ? normaliseHue((Math.atan2(b.b, b.a) * 180) / Math.PI) : 0;
    const l = clamp(b.l, 0, 1);
    return {
      id: `${b.isNeutral ? 'n' : 'c'}${Math.round(l * 100)}-${Math.round(h)}`,
      css: oklchToCss(l, c, h),
      hex: oklchToHex(l, c, h),
      oklch: { l, c, h },
      count: b.count,
      isNeutral: b.isNeutral,
      sampleKeys: b.keys,
    };
  });

  clusters.sort((x, y) => {
    if (x.isNeutral !== y.isNeutral) return x.isNeutral ? -1 : 1;
    if (x.isNeutral) return x.oklch.l - y.oklch.l;
    return x.oklch.h - y.oklch.h || y.oklch.l - x.oklch.l;
  });
  return clusters;
}

// ==== engine/contrast-harmony.js ====
/**
 * @file contrast-harmony.js
 * Responsibility: Enforces Reading Contrast Parity across all body-text and
 * inline-link roles (`p`, `li`, `ol`, `ul`, body copy, and `a` links) so
 * different hues share a balanced, cohesive contrast ratio against the page
 * background across Full, Pastel, Rich, and Creative modes.
 *
 * Bands (R = contrast of reading text against the reading background, F = floor):
 * - Body text:    [0.90R, 1.10R]
 * - Inline links: [0.80R, 1.15R] (pastel: [0.85R, 1.12R])
 * - Visited:      [0.74R, 1.00R]
 * Every band is clamped to [F, 21].
 *
 * Public contract:
 * - Exports `solveOklchForContrast`, `solveOklchInBand`, `harmonizeEngineTextLinkContrast`,
 *   `harmonizeSiteReadingContrast`, `isInlineLinkToken`, `isBodyTextToken`,
 *   `isSurfaceProtectedToken`, `computeReadingContrastBand`,
 *   `computeBodyContrastBand`, `computeVisitedContrastBand`, `clampOklchToContrastBand`.
 *
 * Invariants:
 * - Locks ALWAYS win: locked and manually overridden token keys are never modified.
 * - Hue is strictly preserved. A colour already inside its band is returned untouched (no-op).
 * - Chroma is only reduced where the sRGB gamut forces it at the lightness that
 *   reaches the band (minimum chroma loss).
 * - Button text and fills are never harmonized: tokens used as a background
 *   fill, or bound to button-like selectors, are protected (dual-use safe).
 * - Respects `minFloor <= 0` (Creative "Off/Raw" mode) as a clean no-op.
 */



const MAX_RATIO = 21;
const SAMPLE_COUNT = 64;
const CHROMA_TIE = 0.005;
const BAND_EPSILON = 0.005;

/**
 * Solve for an OKLCH colour whose contrast against `bgCss` lies inside `band`.
 * Hue is fixed. Candidate lightnesses are sampled across the full range, then
 * refined to the crossings of the band edges and the ideal ratio. Among in-band
 * candidates the one keeping the most chroma wins; ties go to the candidate
 * nearest `idealRatio`. If the band is unreachable at this hue, the candidate
 * nearest the band is returned.
 */
function solveOklchInBand(fgOklch, bgCss, band, { preferSide = null } = {}) {
  const bgOk = parseOklch(bgCss) || parseAnyColor(bgCss);
  if (!fgOklch || !bgOk || !band) return fgOklch;
  const { minRatio, maxRatio } = band;
  if (!Number.isFinite(minRatio) || !Number.isFinite(maxRatio)) return fgOklch;
  const ideal = Number.isFinite(band.idealRatio) ? band.idealRatio : (minRatio + maxRatio) * 0.5;

  const h = normaliseHue(fgOklch.h || 0);
  const origC = clamp(fgOklch.c || 0, 0, 0.37);
  const a = fgOklch.a != null ? clamp(fgOklch.a, 0, 1) : 1;

  const evalAt = (l) => {
    const c = Math.min(origC, maxSrgbChroma(l, h));
    const ratio = getContrastRatio(bgCss, gamutSafeCss(l, c, h));
    return { l, c, ratio, side: l >= bgOk.l ? 'lighter' : 'darker' };
  };

  const candidates = [];
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    candidates.push(evalAt(0.01 + (0.98 * i) / SAMPLE_COUNT));
  }

  // Refine: bisect every adjacent pair whose ratio straddles a band threshold.
  const thresholds = [minRatio, ideal, maxRatio];
  const samples = candidates.slice();
  for (let i = 0; i < samples.length - 1; i++) {
    const p = samples[i];
    const q = samples[i + 1];
    for (const t of thresholds) {
      if ((p.ratio < t) === (q.ratio < t)) continue;
      let lo = p;
      let hi = q;
      for (let step = 0; step < 14; step++) {
        const mid = evalAt((lo.l + hi.l) * 0.5);
        if ((mid.ratio < t) === (lo.ratio < t)) lo = mid;
        else hi = mid;
      }
      candidates.push(lo, hi);
    }
  }

  const inBand = candidates.filter((k) => k.ratio >= minRatio - BAND_EPSILON && k.ratio <= maxRatio + BAND_EPSILON);
  let pool = inBand;
  if (preferSide && inBand.some((k) => k.side === preferSide)) {
    pool = inBand.filter((k) => k.side === preferSide);
  }

  let chosen;
  if (pool.length) {
    const bestC = Math.max(...pool.map((k) => k.c));
    const nearMax = pool.filter((k) => k.c >= bestC - CHROMA_TIE);
    chosen = nearMax.reduce((p, k) => (Math.abs(k.ratio - ideal) < Math.abs(p.ratio - ideal) ? k : p));
  } else {
    const distance = (k) => (k.ratio < minRatio ? minRatio - k.ratio : k.ratio - maxRatio);
    chosen = candidates.reduce((p, k) => {
      const dk = distance(k);
      const dp = distance(p);
      if (dk < dp - 1e-9) return k;
      if (Math.abs(dk - dp) <= 1e-9 && k.c > p.c) return k;
      return p;
    });
  }

  // Return exactly the 3-decimal, gamut-safe value that was measured, so the
  // serialized token has the same contrast as the solver's sample.
  const safe = parseOklch(gamutSafeCss(chosen.l, chosen.c, h));
  return {
    l: safe ? safe.l : clamp(chosen.l, 0, 1),
    c: safe ? safe.c : clamp(chosen.c, 0, 0.37),
    h,
    a,
  };
}

/**
 * Solve for a single target contrast ratio (a narrow band around `targetRatio`).
 */
function solveOklchForContrast(fgOklch, bgCss, targetRatio, { preferSide = null } = {}) {
  if (!Number.isFinite(targetRatio) || targetRatio <= 1) return fgOklch;
  return solveOklchInBand(
    fgOklch,
    bgCss,
    { minRatio: targetRatio * 0.995, maxRatio: targetRatio * 1.005, idealRatio: targetRatio },
    { preferSide },
  );
}

function clampOklchToContrastBand(fgOklch, bgCss, band) {
  if (!fgOklch || !bgCss || !band) return fgOklch;
  const currentCss = gamutSafeCss(fgOklch.l, fgOklch.c, fgOklch.h);
  const currentRatio = getContrastRatio(bgCss, currentCss);
  if (currentRatio >= band.minRatio && currentRatio <= band.maxRatio) {
    return fgOklch;
  }
  return solveOklchInBand(fgOklch, bgCss, band);
}

function buildBand(referenceRatio, floor, lowFactor, highFactor, idealFactor) {
  const minRatio = clamp(Math.max(floor, referenceRatio * lowFactor), 1, MAX_RATIO);
  const maxRatio = clamp(Math.max(minRatio + 0.3, referenceRatio * highFactor), 1, MAX_RATIO);
  const idealRatio = clamp(referenceRatio * idealFactor, minRatio, maxRatio);
  return { minRatio, maxRatio, idealRatio };
}

function normaliseFloor(minFloor) {
  return Math.max(1, Number(minFloor) || 4.5);
}

function computeReadingContrastBand(textRatio, minFloor = 4.5, mode = 'full') {
  const isPastel = mode === 'pastel';
  return buildBand(
    textRatio,
    normaliseFloor(minFloor),
    isPastel ? 0.85 : 0.80,
    isPastel ? 1.12 : 1.15,
    isPastel ? 0.94 : 0.92,
  );
}

function computeBodyContrastBand(textRatio, minFloor = 4.5) {
  return buildBand(textRatio, normaliseFloor(minFloor), 0.90, 1.10, 1.0);
}

function computeVisitedContrastBand(textRatio, minFloor = 4.5) {
  return buildBand(textRatio, normaliseFloor(minFloor), 0.74, 1.00, 0.87);
}

function harmonizeEngineTextLinkContrast(theme, {
  lockedTokens = new Set(),
  minFloor = 4.5,
  mode = 'full',
} = {}) {
  if (!theme || typeof theme !== 'object' || minFloor <= 0) return theme;
  const bgCss = theme['--surface-1'] || theme['--app-bg'];
  const textCss = theme['--text-primary'];
  if (!bgCss || !textCss) return theme;

  const textOk = parseOklch(textCss);
  if (!textOk) return theme;

  const out = { ...theme };
  const locked = lockedTokens instanceof Set ? lockedTokens : new Set(Array.isArray(lockedTokens) ? lockedTokens : []);
  const textRatio = getContrastRatio(bgCss, textCss);
  const linkBand = computeReadingContrastBand(textRatio, minFloor, mode);

  if (!locked.has('--accent-marker') && out['--accent-marker']) {
    const markerOk = parseOklch(out['--accent-marker']);
    if (markerOk) {
      const next = clampOklchToContrastBand(markerOk, bgCss, linkBand);
      out['--accent-marker'] = gamutSafeCss(next.l, next.c, next.h);
    }
  }

  return out;
}

const LINK_KEY_RE =
  /(^|[-_])(link|anchor|progressive|url|href|visited|wikilink|ntb-base-link|ntb-link)([-_]|$)/i;
const LINK_SELECTOR_RE = /(^|[\s,>+~])a(\b|:|\[|$)/i;
const BODY_TEXT_KEY_RE =
  /(^|[-_])(text-primary|body-text|color-base|color-emphasized|fg-default|ntb-base-text|paragraph|prose|content-text)([-_]|$)/i;
const BODY_TEXT_SELECTOR_RE = /(^|[\s,>+~])(p|li|ol|ul|body|article|main)(\b|\.|:|\[|$)/i;
const BUTTON_SELECTOR_RE = /(button|\bbtn\b|\bcta\b|role=["']?button)/i;
const FILL_PROPERTY_RE = /^background(-color)?$/i;

function isInlineLinkToken(tok) {
  if (!tok || !tok.key) return false;
  if (tok.virtualRole === 'link' || tok.key === '--ntb-base-link') return true;
  const usedOn = Array.isArray(tok.usedOn) ? tok.usedOn : [];
  const onlyBgOrBorder =
    usedOn.length > 0 &&
    !usedOn.includes('color') &&
    !usedOn.includes('text-decoration-color') &&
    !usedOn.includes('-webkit-text-fill-color');
  if (onlyBgOrBorder) return false;

  if (LINK_KEY_RE.test(tok.key)) return true;

  if (Array.isArray(tok.bindings) && tok.bindings.length > 0) {
    const hasLinkColorBinding = tok.bindings.some(
      (b) => b && b.property === 'color' && LINK_SELECTOR_RE.test(String(b.selector || '')),
    );
    if (hasLinkColorBinding) return true;
  }
  return false;
}

function isBodyTextToken(tok) {
  if (!tok || !tok.key) return false;
  if (tok.key === '--ntb-base-text') return true;
  if (tok.category !== 'Text') return false;
  if (BODY_TEXT_KEY_RE.test(tok.key)) return true;
  if (Array.isArray(tok.bindings) && tok.bindings.length > 0) {
    return tok.bindings.some(
      (b) => b && b.property === 'color' && BODY_TEXT_SELECTOR_RE.test(String(b.selector || '')),
    );
  }
  return false;
}

/**
 * True when harmonizing this token could break button text or a fill:
 * the token is used as a background (dual-use with text colour), or its colour
 * is bound to a button-like selector.
 */
function isSurfaceProtectedToken(tok) {
  if (!tok) return true;
  const usedOn = Array.isArray(tok.usedOn) ? tok.usedOn : [];
  if (usedOn.some((p) => FILL_PROPERTY_RE.test(String(p)))) return true;
  const bindings = Array.isArray(tok.bindings) ? tok.bindings : [];
  return bindings.some((b) => {
    if (!b) return false;
    if (FILL_PROPERTY_RE.test(String(b.property || ''))) return true;
    return b.property === 'color' && BUTTON_SELECTOR_RE.test(String(b.selector || ''));
  });
}

function harmonizeSiteReadingContrast(siteTokens, classifiedTokens, engineTokens, {
  lockedKeys = new Set(),
  manualOverrides = {},
  minFloor = 4.5,
  mode = 'full',
} = {}) {
  if (!siteTokens || !classifiedTokens?.length || minFloor <= 0) return siteTokens;

  const bgCss =
    siteTokens['--ntb-base-bg'] ||
    engineTokens?.['--surface-1'] ||
    engineTokens?.['--app-bg'];
  const refTextCss =
    siteTokens['--ntb-base-text'] ||
    engineTokens?.['--text-primary'];
  if (!bgCss || !refTextCss) return siteTokens;

  const bgOk = parseAnyColor(bgCss);
  const refTextOk = parseAnyColor(refTextCss);
  if (!bgOk || !refTextOk) return siteTokens;

  const bgCanonical = gamutSafeCss(bgOk.l, bgOk.c, bgOk.h);
  const refTextCanonical = gamutSafeCss(refTextOk.l, refTextOk.c, refTextOk.h);
  const refTextRatio = getContrastRatio(bgCanonical, refTextCanonical);
  if (!Number.isFinite(refTextRatio) || refTextRatio < 2) return siteTokens;

  const linkBand = computeReadingContrastBand(refTextRatio, minFloor, mode);
  const visitedBand = computeVisitedContrastBand(refTextRatio, minFloor);
  const bodyBand = computeBodyContrastBand(refTextRatio, minFloor);

  const locked = lockedKeys instanceof Set ? lockedKeys : new Set(Array.isArray(lockedKeys) ? lockedKeys : []);
  const out = { ...siteTokens };

  for (const tok of classifiedTokens) {
    const key = tok.key;
    if (!key || !(key in out)) continue;
    if (locked.has(key) || (manualOverrides && key in manualOverrides)) continue;

    const isLink = isInlineLinkToken(tok);
    const isBody = !isLink && isBodyTextToken(tok);
    if (!isLink && !isBody) continue;
    if (isSurfaceProtectedToken(tok)) continue;

    const parsed = parseAnyColor(out[key]);
    if (!parsed || (parsed.a != null && parsed.a < 0.35)) continue;

    const isVisited = /visited/i.test(key);
    const band = isLink ? (isVisited ? visitedBand : linkBand) : bodyBand;
    const adjusted = clampOklchToContrastBand(parsed, bgCanonical, band);

    if (adjusted !== parsed) {
      out[key] = serializeTokenColor(adjusted, tok.formatKind || 'color');
    }
  }

  return out;
}

// ==== engine/generator.js ====
/**
 * @file generator.js
 * Responsibility: All theme generation, randomization, shuffle modes
 * (`full`, `pastel` Light/Dark/Mix, `rich`, `creative`), creative rule-breaking
 * (`splitHues`, `vividSurfaces`, `splitPolarity`, `wildStatus`), `mutateCreativeTheme`,
 * `creativeAnyColorAnywhere`, `shuffleWithin`, `freeShuffle`, and `SLIDER_SPEC`.
 *
 * Public contract:
 * - Preserves every generator algorithm, slider bound, quantizer, and recipe
 *   from `custom-theme-builder.js`.
 *
 * Design notes:
 * - Pure functions operating on explicit `(stateSnapshot, options)` inputs
 *   rather than global DOM state so Popup, Side Panel, and Editor Tab can
 *   share the exact same engine.
 */



const HARMONIES = ['monochromatic', 'analogous', 'complementary', 'split-complementary', 'triadic', 'tetradic'];

const RANDOMIZE_PARAMS = [
  { key: 'hue', label: 'Base hue' },
  { key: 'chroma', label: 'Chroma' },
  { key: 'spread', label: 'Harmony spread' },
  { key: 'lift', label: 'Lift (black point)' },
  { key: 'gain', label: 'Gain (white point)' },
  { key: 'gamma', label: 'Gamma' },
  { key: 'temperature', label: 'Temperature' },
  { key: 'mode', label: 'Light / dark mode' },
];

const RANDOMIZE_DEFAULTS = Object.fromEntries(RANDOMIZE_PARAMS.map((p) => [p.key, true]));

const signedInt = (v) => {
  const n = Math.round(v);
  return (n > 0 ? '+' : '') + n;
};

const SLIDER_SPEC = {
  'ed-l': { min: 0, max: 1, step: 0.001, format: (v) => v.toFixed(3) },
  'ed-c': { min: 0, max: 0.4, step: 0.001, format: (v) => v.toFixed(3) },
  'ed-h': { min: 0, max: 360, step: 1, format: (v) => String(Math.round(v)) },
  'gen-h': { min: 0, max: 360, step: 1, format: (v) => String(Math.round(v)), param: 'hue' },
  'gen-c': { min: 0, max: 0.4, step: 0.001, format: (v) => v.toFixed(3), param: 'chroma' },
  'gen-spread': { min: 15, max: 120, step: 1, format: (v) => String(Math.round(v)) },
  'gen-lift': { min: 0, max: 0.2, step: 0.01, format: (v) => v.toFixed(2), param: 'lift' },
  'gen-gain': { min: 0.8, max: 1, step: 0.01, format: (v) => v.toFixed(2), param: 'gain' },
  'gen-gamma': { min: 0.5, max: 2, step: 0.01, format: (v) => v.toFixed(2), param: 'gamma' },
  'gen-temp': { min: -100, max: 100, step: 1, format: signedInt, param: 'temperature' },
};

function quantizeSliderValue(id, value) {
  const spec = SLIDER_SPEC[id];
  if (!spec || !Number.isFinite(Number(value))) return null;
  const steps = Math.round((Number(value) - spec.min) / spec.step);
  return Number(clamp(spec.min + steps * spec.step, spec.min, spec.max).toFixed(4));
}

function normalizeGeneratorParams(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const pick = (field, id, fallback) => {
    const v = quantizeSliderValue(id, r[field] != null ? r[field] : fallback);
    return v == null ? quantizeSliderValue(id, fallback) : v;
  };
  return {
    hue: pick('hue', 'gen-h', 340),
    chroma: pick('chroma', 'gen-c', 0.15),
    harmony: HARMONIES.includes(r.harmony) ? r.harmony : 'monochromatic',
    spread: pick('spread', 'gen-spread', 30),
    lift: pick('lift', 'gen-lift', 0.05),
    gain: pick('gain', 'gen-gain', 0.95),
    gamma: pick('gamma', 'gen-gamma', 1),
    temperature: pick('temperature', 'gen-temp', -10),
    mode: r.mode === 'light' ? 'light' : 'dark',
  };
}

function randomParamValue(key, forcedMode = null) {
  switch (key) {
    case 'hue':
      return Math.floor(Math.random() * 360);
    case 'chroma':
      return Math.round(randomInRange(0.1, 0.2) * 1000) / 1000;
    case 'harmony':
      return HARMONIES[Math.floor(Math.random() * HARMONIES.length)];
    case 'spread':
      return Math.round(randomInRange(20, 45));
    case 'lift':
      return Math.round(randomInRange(0, 0.12) * 100) / 100;
    case 'gain':
      return Math.round(randomInRange(0.88, 1) * 100) / 100;
    case 'gamma':
      return Math.round(randomInRange(0.6, 1.8) * 100) / 100;
    case 'temperature':
      return Math.floor(randomInRange(-60, 61));
    case 'mode':
      return forcedMode || (Math.random() < 0.7 ? 'dark' : 'light');
    default:
      return null;
  }
}

function generateSmartTokenColor(key, bounds, smart = true, mode = 'dark') {
  let h = randomInRange(bounds.minHue, bounds.maxHue);
  const cr = bounds.maxChroma - bounds.minChroma;
  const lr = bounds.maxLight - bounds.minLight;
  let c;
  let l;
  if (!smart) {
    c = randomInRange(bounds.minChroma, bounds.maxChroma);
    l = randomInRange(bounds.minLight, bounds.maxLight);
  } else {
    const isBg = key.includes('bg') || key.includes('surface');
    const isText = key.includes('text');
    if (isBg || isText) c = randomInRange(bounds.minChroma, bounds.minChroma + cr * 0.25);
    else c = randomInRange(bounds.maxChroma - cr * 0.5, bounds.maxChroma);
    if (mode === 'dark') {
      if (isBg) l = randomInRange(bounds.minLight, bounds.minLight + lr * 0.35);
      else if (isText) l = randomInRange(bounds.maxLight - lr * 0.45, bounds.maxLight);
      else l = randomInRange(bounds.minLight + lr * 0.4, bounds.maxLight - lr * 0.1);
    } else {
      if (isBg) l = randomInRange(bounds.maxLight - lr * 0.35, bounds.maxLight);
      else if (isText) l = randomInRange(bounds.minLight, bounds.minLight + lr * 0.45);
      else l = randomInRange(bounds.minLight + lr * 0.2, bounds.maxLight - lr * 0.4);
    }
  }
  h = ((h % 360) + 360) % 360;
  return oklchToCss(clamp(l, 0, 1), clamp(c, 0, 0.4), h);
}

function borderTokensFromBase(baseHue, neutralChroma, mode, remap, borderL) {
  remap = remap || ((l) => l);
  const L = borderL || (mode === 'light' ? { bd: 0.69, bs: 0.54 } : { bd: 0.31, bs: 0.46 });
  return {
    '--border-dim': gamutSafeCss(remap(L.bd), neutralChroma, baseHue),
    '--border-strong': gamutSafeCss(remap(L.bs), neutralChroma, baseHue),
  };
}

function generateCohesiveTheme(seed) {
  const mode = seed.mode === 'light' ? 'light' : 'dark';
  const lift = clamp(seed.lift != null ? seed.lift : 0.05, 0, 0.2);
  const gain = clamp(seed.gain != null ? seed.gain : 0.95, 0.8, 1);
  const gamma = clamp(seed.gamma != null ? seed.gamma : 1, 0.5, 2);
  const remap = (l) => clamp(lift + (gain - lift) * Math.pow(clamp(l, 0, 1), 1 / gamma), 0, 1);

  const fillTargetL = mode === 'light' ? 0.38 : 0.62;
  const refL = remap(fillTargetL);
  const tempShift = ((seed.temperature || 0) / 100) * 15 * ((refL - 0.5) * 2);
  const baseHue = normaliseHue(seed.hue + tempShift);

  const accentRange = seed.accentChromaRange || [0, 0.4];
  const neutralRange = seed.neutralChromaRange || [0.008, 0.035];
  const chroma = seed.chroma != null ? seed.chroma : seed.accentChroma;
  const accentChroma = clamp(chroma, accentRange[0], accentRange[1]);
  const neutralChroma =
    seed.neutralChroma != null
      ? clamp(seed.neutralChroma, neutralRange[0], neutralRange[1])
      : clamp(accentChroma * 0.14, neutralRange[0], neutralRange[1]);

  const harmonyHues = generateHarmonies(baseHue, seed.harmony, seed.spread);
  const accentHue = normaliseHue(harmonyHues.length ? harmonyHues[0] : baseHue);

  if (seed.pastel === true) {
    const secondaryHue = normaliseHue(harmonyHues.length > 1 ? harmonyHues[1] : baseHue);
    const gamutC = (l, h, ratio, cap) => {
      const lim = maxSrgbChroma(l, h);
      return clamp(Math.min(lim * ratio, cap), 0, 0.4);
    };
    // An explicit light/dark pastel tone wins; `mix` (or none) follows the seed's mode.
    const tone = seed.pastelTone === 'light' || seed.pastelTone === 'dark' ? seed.pastelTone : mode;
    const boost = pastelHueLightnessBoost(accentHue);
    const accentRatio = clamp(
      seed.pastelAccentRatio != null ? seed.pastelAccentRatio : tone === 'dark' ? 0.72 : 0.78,
      0.5,
      0.92,
    );
    const tintBase = clamp(seed.pastelTint != null ? seed.pastelTint : tone === 'dark' ? 0.024 : 0.026, 0.012, 0.042);
    const textStyle = seed.pastelTextStyle || 'accent';
    const textHue =
      textStyle === 'contrast'
        ? normaliseHue(baseHue + (seed.pastelTextShift != null ? seed.pastelTextShift : 155))
        : textStyle === 'same'
          ? baseHue
          : accentHue;
    const textRatio = clamp(seed.pastelTextRatio != null ? seed.pastelTextRatio : 0.8, 0.52, 0.94);

    if (tone === 'light') {
      const appL = clamp(0.942 + (seed.lightnessShift || 0), 0.915, 0.96);
      const s1L = clamp(appL + 0.036, 0.965, 0.986);
      const s2L = clamp(appL - 0.032, 0.885, 0.93);
      const s3L = clamp(s1L + 0.014, 0.98, 0.995);
      const fillL = clamp(0.8 + boost + (seed.lightnessShift || 0) * 0.5, 0.76, 0.875);
      const fillC = clamp(gamutC(fillL, accentHue, accentRatio, 0.132), 0.062, 0.132);
      const primaryFill = gamutSafeCss(fillL, fillC, accentHue);

      const secL = clamp(appL - 0.052, 0.865, 0.915);
      const secC = clamp(gamutC(secL, secondaryHue, 0.46, 0.058), 0.022, 0.058);

      const STATUS_HUES = [148, 72, 22];
      const STATUS_L = [0.65, 0.72, 0.63];
      let statusC = 0.125;
      while (
        statusC > 0 &&
        STATUS_HUES.some((h, i) => {
          const q = roundedOklch(STATUS_L[i], statusC, h);
          return isGamutClipped(q.l, q.c, q.h);
        })
      ) {
        statusC = Math.max(0, Math.round((statusC - 0.001) * 1000) / 1000);
      }

      const tpL = clamp(seed.pastelTextL != null ? seed.pastelTextL : 0.295, 0.245, 0.345);
      const tsL = clamp(tpL + 0.145, 0.4, 0.475);
      const ttL = clamp(tpL + 0.255, 0.52, 0.6);
      const onPrimL = clamp(tpL - 0.03, 0.22, 0.295);
      const onSecL = clamp(tpL - 0.01, 0.24, 0.315);

      return {
        '--app-bg': gamutSafeCss(appL, gamutC(appL, baseHue, 0.82, tintBase), baseHue),
        '--surface-1': gamutSafeCss(s1L, gamutC(s1L, baseHue, 0.7, tintBase * 0.42), baseHue),
        '--surface-2': gamutSafeCss(s2L, gamutC(s2L, baseHue, 0.84, tintBase * 1.18), baseHue),
        '--surface-3': gamutSafeCss(s3L, gamutC(s3L, baseHue, 0.65, tintBase * 0.28), baseHue),
        '--text-primary': gamutSafeCss(tpL, gamutC(tpL, textHue, textRatio, 0.105), textHue),
        '--text-secondary': gamutSafeCss(tsL, gamutC(tsL, textHue, textRatio * 0.92, 0.095), textHue),
        '--text-tertiary': gamutSafeCss(ttL, gamutC(ttL, textHue, textRatio * 0.82, 0.082), textHue),
        '--primary-fill': primaryFill,
        '--primary-content': gamutSafeCss(onPrimL, gamutC(onPrimL, accentHue, 0.82, 0.095), accentHue),
        '--secondary-fill': gamutSafeCss(secL, secC, secondaryHue),
        '--secondary-content': gamutSafeCss(onSecL, gamutC(onSecL, secondaryHue, 0.8, 0.09), secondaryHue),
        '--border-dim': gamutSafeCss(0.855, gamutC(0.855, baseHue, 0.72, tintBase * 1.15), baseHue),
        '--border-strong': gamutSafeCss(0.755, gamutC(0.755, baseHue, 0.75, tintBase * 1.45), baseHue),
        '--accent-marker': primaryFill,
        '--status-success': gamutSafeCss(STATUS_L[0], statusC, STATUS_HUES[0]),
        '--status-warning': gamutSafeCss(STATUS_L[1], statusC, STATUS_HUES[1]),
        '--status-danger': gamutSafeCss(STATUS_L[2], statusC, STATUS_HUES[2]),
      };
    }

    // Dark pastel
    const appL = clamp(0.175 + (seed.lightnessShift || 0), 0.15, 0.205);
    const s1L = clamp(appL + 0.048, 0.2, 0.26);
    const s2L = clamp(s1L + 0.044, 0.245, 0.31);
    const s3L = clamp(s2L + 0.044, 0.29, 0.355);
    const fillL = clamp(0.8 + boost * 0.5, 0.77, 0.855);
    const fillC = clamp(gamutC(fillL, accentHue, accentRatio, 0.118), 0.062, 0.118);
    const primaryFill = gamutSafeCss(fillL, fillC, accentHue);

    const secL = clamp(s2L + 0.035, 0.285, 0.345);
    const secC = clamp(gamutC(secL, secondaryHue, 0.5, 0.044), 0.018, 0.044);

    const STATUS_HUES = [148, 78, 22];
    const STATUS_L = [0.78, 0.82, 0.75];
    let statusC = 0.115;
    while (
      statusC > 0 &&
      STATUS_HUES.some((h, i) => {
        const q = roundedOklch(STATUS_L[i], statusC, h);
        return isGamutClipped(q.l, q.c, q.h);
      })
    ) {
      statusC = Math.max(0, Math.round((statusC - 0.001) * 1000) / 1000);
    }

    const tpL = clamp(seed.pastelTextL != null ? seed.pastelTextL : 0.915, 0.885, 0.945);
    const tsL = clamp(tpL - 0.145, 0.74, 0.805);
    const ttL = clamp(tpL - 0.305, 0.58, 0.645);

    return {
      '--app-bg': gamutSafeCss(appL, gamutC(appL, baseHue, 0.45, tintBase), baseHue),
      '--surface-1': gamutSafeCss(s1L, gamutC(s1L, baseHue, 0.46, tintBase * 1.15), baseHue),
      '--surface-2': gamutSafeCss(s2L, gamutC(s2L, baseHue, 0.48, tintBase * 1.3), baseHue),
      '--surface-3': gamutSafeCss(s3L, gamutC(s3L, baseHue, 0.48, tintBase * 1.4), baseHue),
      '--text-primary': gamutSafeCss(tpL, gamutC(tpL, textHue, textRatio, 0.072), textHue),
      '--text-secondary': gamutSafeCss(tsL, gamutC(tsL, textHue, textRatio * 0.92, 0.085), textHue),
      '--text-tertiary': gamutSafeCss(ttL, gamutC(ttL, textHue, textRatio * 0.82, 0.075), textHue),
      '--primary-fill': primaryFill,
      '--primary-content': gamutSafeCss(0.245, gamutC(0.245, accentHue, 0.8, 0.088), accentHue),
      '--secondary-fill': gamutSafeCss(secL, secC, secondaryHue),
      '--secondary-content': gamutSafeCss(0.895, gamutC(0.895, secondaryHue, 0.78, 0.068), secondaryHue),
      '--border-dim': gamutSafeCss(0.335, gamutC(0.335, baseHue, 0.48, 0.028), baseHue),
      '--border-strong': gamutSafeCss(0.465, gamutC(0.465, baseHue, 0.48, 0.036), baseHue),
      '--accent-marker': primaryFill,
      '--status-success': gamutSafeCss(STATUS_L[0], statusC, STATUS_HUES[0]),
      '--status-warning': gamutSafeCss(STATUS_L[1], statusC, STATUS_HUES[1]),
      '--status-danger': gamutSafeCss(STATUS_L[2], statusC, STATUS_HUES[2]),
    };
  }

  const L =
    mode === 'dark'
      ? { app: 0.14, s1: 0.19, s2: 0.24, s3: 0.29, tp: 0.94, ts: 0.72, tt: 0.52, fill: 0.62, secFill: 0.26, secText: 0.86, onAccent: 0.99, success: 0.68, warning: 0.74, danger: 0.6 }
      : { app: 0.86, s1: 0.81, s2: 0.76, s3: 0.71, tp: 0.06, ts: 0.28, tt: 0.48, fill: 0.38, secFill: 0.74, secText: 0.14, onAccent: 0.01, success: 0.32, warning: 0.26, danger: 0.4 };

  if (seed.lightnessShift) {
    Object.keys(L).forEach((k) => {
      L[k] = clamp(L[k] + seed.lightnessShift, 0, 1);
    });
  }
  if (seed.surfaceLightnessSpread && seed.surfaceLightnessSpread !== 1) {
    const k = clamp(seed.surfaceLightnessSpread, 0.4, 1.6);
    const dir = mode === 'light' ? -1 : 1;
    L.s1 = clamp(L.app + dir * 0.05 * k, 0, 1);
    L.s2 = clamp(L.app + dir * 0.1 * k, 0, 1);
    L.s3 = clamp(L.app + dir * 0.15 * k, 0, 1);
  }

  let statusChroma = clamp(accentChroma * 0.8, 0, 0.4);
  const STATUS_HUES = [145, 85, 25];
  const STATUS_L = [L.success, L.warning, L.danger];
  while (
    statusChroma > 0 &&
    STATUS_HUES.some((h, i) => {
      const q = roundedOklch(remap(STATUS_L[i]), statusChroma, h);
      return isGamutClipped(q.l, q.c, q.h);
    })
  ) {
    statusChroma = Math.max(0, Math.round((statusChroma - 0.001) * 1000) / 1000);
  }

  const primaryFill = gamutSafeCss(remap(L.fill), accentChroma, accentHue);
  return {
    '--app-bg': gamutSafeCss(remap(L.app), neutralChroma, baseHue),
    '--surface-1': gamutSafeCss(remap(L.s1), neutralChroma, baseHue),
    '--surface-2': gamutSafeCss(remap(L.s2), neutralChroma, baseHue),
    '--surface-3': gamutSafeCss(remap(L.s3), neutralChroma, baseHue),
    '--text-primary': gamutSafeCss(remap(L.tp), neutralChroma, baseHue),
    '--text-secondary': gamutSafeCss(remap(L.ts), neutralChroma, baseHue),
    '--text-tertiary': gamutSafeCss(remap(L.tt), neutralChroma, baseHue),
    '--primary-fill': primaryFill,
    '--primary-content': gamutSafeCss(remap(L.onAccent), neutralChroma * 0.5, accentHue),
    '--secondary-fill': gamutSafeCss(remap(L.secFill), neutralChroma * 1.5, baseHue),
    '--secondary-content': gamutSafeCss(remap(L.secText), neutralChroma, baseHue),
    ...borderTokensFromBase(baseHue, neutralChroma, mode, remap, null),
    '--accent-marker': primaryFill,
    '--status-success': gamutSafeCss(remap(L.success), statusChroma, 145),
    '--status-warning': gamutSafeCss(remap(L.warning), statusChroma, 85),
    '--status-danger': gamutSafeCss(remap(L.danger), statusChroma, 25),
  };
}

function generateCreativeTheme(seed = {}) {
  const rules = {
    splitHues: true,
    vividSurfaces: true,
    splitPolarity: false,
    wildStatus: false,
    ...(seed.creativeRules || {}),
  };
  const baseHue = normaliseHue(seed.hue != null ? seed.hue : Math.random() * 360);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const rot = (h, deg) => normaliseHue(h + deg);
  const sign = () => (Math.random() < 0.5 ? -1 : 1);
  const relC = (l, h, frac, cap = 0.36) => {
    const lim = maxSrgbChroma(l, h);
    return clamp(Math.min(lim * frac, cap), 0, 0.4);
  };
  const heavyTail = (lo, hi) => {
    const u = Math.random();
    const s = u < 0.5 ? Math.pow(u * 2, 1.7) * 0.5 : 1 - Math.pow((1 - u) * 2, 1.7) * 0.5;
    return lo + s * (hi - lo);
  };

  // Respect explicit mode lock when supplied (strict Light/Dark separation), else random
  const baseLight = seed.mode ? seed.mode === 'light' : Math.random() < 0.48;
  const pickHue = (fallback, minJump = 35, maxJump = 180) =>
    rules.splitHues ? rot(baseHue, sign() * randomInRange(minJump, maxJump)) : fallback;

  const bgHue = baseHue;
  const s1Hue = rules.splitHues ? rot(bgHue, sign() * randomInRange(35, 175)) : bgHue;
  const s2Hue = rules.splitHues ? rot(s1Hue, sign() * randomInRange(35, 165)) : bgHue;
  const s3Hue = rules.splitHues ? rot(bgHue, sign() * randomInRange(45, 180)) : bgHue;
  const accentHue = rot(bgHue, pick([95, 130, 165, 180, 215, 250, 290]));
  const secHue = pickHue(rot(accentHue, 40), 50, 170);
  const markerHue = rules.splitHues ? rot(accentHue, sign() * randomInRange(45, 175)) : accentHue;
  const borderHue = rules.splitHues ? pick([accentHue, markerHue, s2Hue, Math.random() * 360]) : bgHue;
  const textHue = rules.splitHues ? rot(s1Hue, sign() * randomInRange(0, 170)) : bgHue;

  let appL;
  let s1L;
  let s2L;
  let s3L;
  if (rules.splitPolarity) {
    const appIsLight = baseLight;
    const cardIsLight = Math.random() < 0.72 ? !appIsLight : appIsLight;
    const wellIsLight = Math.random() < 0.5 ? cardIsLight : !cardIsLight;
    const modalIsLight = Math.random() < 0.5 ? cardIsLight : !cardIsLight;
    appL = appIsLight ? heavyTail(0.62, 0.86) : heavyTail(0.11, 0.38);
    s1L = cardIsLight ? heavyTail(0.72, 0.96) : heavyTail(0.13, 0.36);
    s2L = wellIsLight ? heavyTail(0.66, 0.92) : heavyTail(0.14, 0.4);
    s3L = modalIsLight ? heavyTail(0.76, 0.97) : heavyTail(0.16, 0.42);
  } else if (baseLight) {
    appL = heavyTail(0.64, 0.87);
    s1L = clamp(appL + pick([-0.08, 0.07]), 0.66, 0.97);
    s2L = clamp(s1L + (s1L > appL ? -0.09 : 0.08), 0.64, 0.95);
    s3L = clamp(s1L + (s1L > appL ? 0.04 : -0.05), 0.66, 0.98);
  } else {
    appL = heavyTail(0.12, 0.36);
    s1L = clamp(appL + randomInRange(0.05, 0.11), 0.18, 0.44);
    s2L = clamp(s1L + pick([-0.06, 0.06]), 0.14, 0.42);
    s3L = clamp(s1L + randomInRange(0.05, 0.09), 0.24, 0.48);
  }

  const surfC = (l, h, lo, hi, cap) =>
    rules.vividSurfaces ? relC(l, h, heavyTail(lo, hi), cap) : relC(l, h, randomInRange(0.1, 0.28), 0.032);

  const cardLight = s1L >= 0.5;
  const tpL = cardLight ? randomInRange(0.13, 0.24) : randomInRange(0.9, 0.97);
  const tsL = cardLight ? randomInRange(0.28, 0.41) : randomInRange(0.72, 0.84);
  const ttL = cardLight ? randomInRange(0.43, 0.54) : randomInRange(0.56, 0.68);
  const textCap = rules.vividSurfaces ? 0.16 : 0.045;
  const textFrac = rules.vividSurfaces ? randomInRange(0.4, 0.92) : randomInRange(0.15, 0.4);

  const fillL = heavyTail(0.3, 0.88);
  const secL = heavyTail(0.2, 0.88);
  const onPrimL = fillL >= 0.6 ? randomInRange(0.13, 0.22) : randomInRange(0.92, 0.98);
  const onSecL = secL >= 0.58 ? randomInRange(0.13, 0.24) : randomInRange(0.9, 0.97);

  const bdL = cardLight ? clamp(s1L - 0.15, 0.42, 0.84) : clamp(s1L + 0.17, 0.34, 0.66);
  const bsL = cardLight ? clamp(s1L - 0.3, 0.28, 0.72) : clamp(s1L + 0.32, 0.5, 0.84);
  const bDimC =
    rules.vividSurfaces || rules.splitHues
      ? relC(bdL, borderHue, randomInRange(0.45, 0.88), 0.24)
      : relC(bdL, borderHue, 0.25, 0.035);
  const bStrongC =
    rules.vividSurfaces || rules.splitHues
      ? relC(bsL, borderHue, randomInRange(0.72, 0.98), 0.32)
      : relC(bsL, borderHue, 0.35, 0.05);

  const stBase = Math.random() * 360;
  const stHues = rules.wildStatus
    ? [rot(stBase, 0), rot(stBase, randomInRange(90, 145)), rot(stBase, randomInRange(215, 275))]
    : [rot(145, randomInRange(-18, 18)), rot(85, randomInRange(-14, 14)), rot(25, randomInRange(-18, 18))];
  const stL = cardLight ? [0.55, 0.64, 0.53] : [0.76, 0.83, 0.72];

  const primaryFill = gamutSafeCss(fillL, relC(fillL, accentHue, heavyTail(0.68, 0.98), 0.34), accentHue);
  const markerL = rules.splitHues ? heavyTail(0.48, 0.86) : fillL;
  const accentMarker = rules.splitHues
    ? gamutSafeCss(markerL, relC(markerL, markerHue, heavyTail(0.75, 0.98), 0.34), markerHue)
    : primaryFill;

  return {
    '--app-bg': gamutSafeCss(appL, surfC(appL, bgHue, 0.7, 1.0, 0.28), bgHue),
    '--surface-1': gamutSafeCss(s1L, surfC(s1L, s1Hue, 0.35, 0.94, 0.22), s1Hue),
    '--surface-2': gamutSafeCss(s2L, surfC(s2L, s2Hue, 0.4, 0.96, 0.24), s2Hue),
    '--surface-3': gamutSafeCss(s3L, surfC(s3L, s3Hue, 0.35, 0.92, 0.22), s3Hue),
    '--text-primary': gamutSafeCss(tpL, relC(tpL, textHue, textFrac, textCap), textHue),
    '--text-secondary': gamutSafeCss(tsL, relC(tsL, textHue, textFrac * 0.92, textCap), textHue),
    '--text-tertiary': gamutSafeCss(ttL, relC(ttL, textHue, textFrac * 0.82, textCap * 0.9), textHue),
    '--primary-fill': primaryFill,
    '--primary-content': gamutSafeCss(onPrimL, relC(onPrimL, accentHue, 0.5, 0.09), accentHue),
    '--secondary-fill': gamutSafeCss(secL, relC(secL, secHue, heavyTail(0.45, 0.96), 0.28), secHue),
    '--secondary-content': gamutSafeCss(onSecL, relC(onSecL, secHue, 0.5, 0.09), secHue),
    '--border-dim': gamutSafeCss(bdL, bDimC, borderHue),
    '--border-strong': gamutSafeCss(bsL, bStrongC, borderHue),
    '--accent-marker': accentMarker,
    '--status-success': gamutSafeCss(stL[0], relC(stL[0], stHues[0], 0.9, 0.28), stHues[0]),
    '--status-warning': gamutSafeCss(stL[1], relC(stL[1], stHues[1], 0.9, 0.28), stHues[1]),
    '--status-danger': gamutSafeCss(stL[2], relC(stL[2], stHues[2], 0.9, 0.28), stHues[2]),
  };
}

function buildMutatedCreativeTheme(currentTheme, lockedSet, creativeRules = {}) {
  const rules = creativeRules || {};
  // Callers may hand us a Set, a deserialized `locked` array, or nothing at all.
  const locked = lockedSet instanceof Set ? lockedSet : new Set(Array.isArray(lockedSet) ? lockedSet : []);
  const theme = currentTheme && typeof currentTheme === 'object' ? currentTheme : {};
  const unlocked = TOKENS.filter((t) => !locked.has(t.key));
  if (!unlocked.length) return { next: null, count: 0 };

  const next = { ...theme };
  const count = Math.min(unlocked.length, 2 + Math.floor(Math.random() * 4));
  const pool = [...unlocked];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const chosen = pool.slice(0, count);
  const globalHueNudge = (Math.random() < 0.5 ? -1 : 1) * randomInRange(18, 55);

  chosen.forEach((t) => {
    const ok = parseOklch(theme[t.key]) || hexToOklch(theme[t.key]);
    if (!ok) return;
    let l = ok.l;
    let c = ok.c;
    let h = ok.h;
    const isSurface = t.type === 'surface';
    const isStatus = t.type === 'status';

    if (rules.splitHues || !isSurface) {
      if (!isStatus || rules.wildStatus) {
        h = normaliseHue(h + (Math.random() < 0.5 ? -1 : 1) * randomInRange(35, 165));
      } else {
        h = normaliseHue(h + randomInRange(-12, 12));
      }
    } else {
      h = normaliseHue(h + globalHueNudge);
    }

    if (rules.splitPolarity && isSurface && Math.random() < 0.55) {
      l = clamp(1 - l + randomInRange(-0.08, 0.08), 0.12, 0.96);
    } else {
      l = clamp(l + randomInRange(-0.14, 0.14), 0.1, 0.96);
    }

    const lim = maxSrgbChroma(l, h);
    if (isSurface && !rules.vividSurfaces) {
      c = clamp(Math.min(lim * randomInRange(0.12, 0.3), 0.032), 0, 0.4);
    } else {
      c = clamp(Math.min(lim * randomInRange(0.35, 0.96), 0.34), 0.02, 0.4);
    }

    const css = gamutSafeCss(l, c, h);
    next[t.key] = css;
    if (!rules.splitHues && COUPLED_TOKENS[t.key] && !locked.has(COUPLED_TOKENS[t.key])) {
      next[COUPLED_TOKENS[t.key]] = css;
    }
  });

  return { next, count: chosen.length };
}

function buildCreativeAnyColorAnywhere(currentTheme, lockedSet, creativeRules = {}) {
  const rules = creativeRules || {};
  const locked = lockedSet instanceof Set ? lockedSet : new Set(Array.isArray(lockedSet) ? lockedSet : []);
  const theme = currentTheme && typeof currentTheme === 'object' ? currentTheme : {};
  const unlocked = TOKENS.filter((t) => !locked.has(t.key));
  if (!unlocked.length) return null;

  const values = unlocked.map((t) => theme[t.key]);
  const injectCount = Math.min(values.length, rules.vividSurfaces ? 3 : 2);
  for (let i = 0; i < injectCount; i++) {
    const h = Math.random() * 360;
    const l = randomInRange(0.14, 0.94);
    const lim = maxSrgbChroma(l, h);
    const c = clamp(Math.min(lim * randomInRange(0.45, 0.98), 0.34), 0.03, 0.4);
    values[Math.floor(Math.random() * values.length)] = gamutSafeCss(l, c, h);
  }
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  const next = { ...theme };
  unlocked.forEach((t, i) => {
    next[t.key] = values[i];
  });
  return next;
}

const SHUFFLE_BANDS = [
  ['--app-bg', '--surface-1', '--surface-2', '--surface-3'],
  ['--text-primary', '--text-secondary', '--text-tertiary'],
  ['--secondary-fill', '--secondary-content'],
  ['--border-dim', '--border-strong'],
  [['--primary-fill', '--accent-marker'], '--primary-content'],
  ['--status-success', '--status-warning', '--status-danger'],
];

const PASTEL_RECIPES = [
  { harmonies: ['analogous', 'split-complementary'], spread: [22, 42], tint: [0.022, 0.032], accentRatio: [0.76, 0.88], shift: [-0.008, 0.008] },
  { harmonies: ['monochromatic', 'analogous'], spread: [16, 28], tint: [0.018, 0.026], accentRatio: [0.68, 0.8], shift: [0.0, 0.01] },
  { harmonies: ['complementary', 'triadic'], spread: [24, 38], tint: [0.024, 0.036], accentRatio: [0.8, 0.9], shift: [-0.012, 0.004] },
];

function pickFreshPastelHue(lastPastelHue) {
  let h = Math.floor(Math.random() * 360);
  if (lastPastelHue != null) {
    for (let tries = 0; tries < 12; tries++) {
      const dist = Math.abs((((h - lastPastelHue) + 540) % 360) - 180);
      if (dist >= 48) break;
      h = Math.floor(Math.random() * 360);
    }
  }
  return h;
}

function buildModeSeed(shuffleMode, baseParams, options = {}) {
  const { pastelTone = 'light', lastPastelHue = null, creativeRules = {}, siteMode = null } = options;
  const effectiveSiteMode = siteMode === 'light' || siteMode === 'dark' ? siteMode : null;

  if (shuffleMode === 'pastel') {
    const recipe = PASTEL_RECIPES[Math.floor(Math.random() * PASTEL_RECIPES.length)];
    // The explicit tone chip (light | dark | mix) is the user's choice and wins
    // over the page's own mode: a Light Pastel on a dark site must stay light.
    // siteMode only supplies the default when no explicit tone is given.
    const explicitTone = pastelTone === 'light' || pastelTone === 'dark' || pastelTone === 'mix';
    const tone = !explicitTone && effectiveSiteMode
      ? effectiveSiteMode
      : pastelTone === 'mix'
        ? Math.random() < 0.65
          ? 'light'
          : 'dark'
        : pastelTone === 'dark'
          ? 'dark'
          : 'light';
    const hue = pickFreshPastelHue(lastPastelHue);
    const harmony = recipe.harmonies[Math.floor(Math.random() * recipe.harmonies.length)];
    const spread = Math.round(randomInRange(recipe.spread[0], recipe.spread[1]));
    const pastelTint = randomInRange(recipe.tint[0], recipe.tint[1]);
    const pastelAccentRatio = randomInRange(recipe.accentRatio[0], recipe.accentRatio[1]);
    const chroma = Math.round(randomInRange(0.075, 0.125) * 1000) / 1000;
    return {
      ...baseParams,
      pastel: true,
      pastelTone: tone,
      mode: tone,
      hue,
      chroma,
      pastelTint,
      pastelAccentRatio,
      pastelTextStyle: ['same', 'accent', 'accent', 'contrast'][Math.floor(Math.random() * 4)],
      pastelTextShift: (Math.random() < 0.5 ? 1 : -1) * Math.round(randomInRange(115, 185)),
      pastelTextRatio: randomInRange(0.66, 0.92),
      pastelTextL: tone === 'light' ? randomInRange(0.255, 0.335) : randomInRange(0.89, 0.94),
      lightnessShift: randomInRange(recipe.shift[0], recipe.shift[1]),
      harmony,
      spread,
      lift: 0.02,
      gain: 0.99,
      gamma: 1,
      temperature: Math.round(randomInRange(-12, 12)),
    };
  }

  if (shuffleMode === 'rich') {
    return {
      ...baseParams,
      hue: Math.floor(Math.random() * 360),
      chroma: randomInRange(0.15, 0.22),
      accentChromaRange: [0.15, 0.22],
      mode: effectiveSiteMode || (Math.random() < 0.7 ? 'dark' : 'light'),
    };
  }

  if (shuffleMode === 'creative') {
    return {
      ...baseParams,
      creative: true,
      creativeRules: { ...creativeRules },
      hue: Math.floor(Math.random() * 360),
      chroma: Math.round(randomInRange(0.16, 0.32) * 1000) / 1000,
      ...(effectiveSiteMode ? { mode: effectiveSiteMode } : {}),
    };
  }

  return null;
}

const SHUFFLE_BOUND_SPEC = {
  minHue: { lo: 0, hi: 360 },
  maxHue: { lo: 0, hi: 360 },
  minChroma: { lo: 0, hi: 0.4 },
  maxChroma: { lo: 0, hi: 0.4 },
  minLight: { lo: 0, hi: 1 },
  maxLight: { lo: 0, hi: 1 },
};

function sanitizeShuffleBounds(raw) {
  const fallback = { minHue: 0, maxHue: 360, minChroma: 0, maxChroma: 0.3, minLight: 0.05, maxLight: 0.98 };
  const out = {};
  Object.entries(SHUFFLE_BOUND_SPEC).forEach(([key, spec]) => {
    const v = Number(raw && raw[key]);
    out[key] = Number.isFinite(v) ? clamp(v, spec.lo, spec.hi) : fallback[key];
  });
  [
    ['minHue', 'maxHue'],
    ['minChroma', 'maxChroma'],
    ['minLight', 'maxLight'],
  ].forEach(([lo, hi]) => {
    if (out[lo] > out[hi]) {
      const t = out[lo];
      out[lo] = out[hi];
      out[hi] = t;
    }
  });
  return out;
}

// ==== bridge/auto-mapper.js ====
/**
 * @file auto-mapper.js
 * Responsibility: Classifies unlimited website CSS color custom properties
 * (`N` tokens) into the 6 core engine categories (`Surfaces`, `Text`, `Actions`,
 * `Borders`, `Accent`, `Status`) or `Uncategorized`, and suggests a canonical
 * 17-role slot for each token.
 *
 * Public contract:
 * - Exports `CORE_CATEGORIES`, `ALL_DEFAULT_CATEGORIES`, `classifySiteToken`,
 *   and `classifyAllSiteTokens`.
 * - Honors user overrides in `siteMeta.categories` and `siteMeta.pins` first.
 * - Honors `token.virtualCategory`, set by `scanner.js` for synthesized page
 *   tokens (`--ntb-*`) whose generated names are not semantic enough for the
 *   name heuristics (`--ntb-bg-ffffff` must still land in `Surfaces`).
 *
 * Design notes:
 * - Real-world sites (YouTube, GitHub, Reddit, Tailwind/Shadcn) use widely
 *   varying naming conventions. Combining `usedOn` CSS properties, variable
 *   name tokens, and live computed OKLCH lightness/chroma gives reliable
 *   classification without hardcoding site-specific rules.
 */


const CORE_CATEGORIES = Object.freeze([
  'Surfaces',
  'Text',
  'Actions',
  'Borders',
  'Accent',
  'Status',
]);

const ALL_DEFAULT_CATEGORIES = Object.freeze([...CORE_CATEGORIES, 'Uncategorized']);

// Name evidence is matched per segment (`--bg-primary` -> [bg, primary]) so that
// substrings never leak across words (`tab` in `table`, `ink` in `link`, `line`
// in `inline`, `bg` inside `--icon-bg`). A segment that names a surface, text,
// border, accent or status role outweighs a bare action word such as `primary`.
const SEGMENT_RULES = [
  ['Status', /^(success|valid|positive|ok|passed|online|green|warn|warning|caution|pending|amber|yellow|orange|danger|error|err|fail|failed|critical|invalid|alert|destructive|red|negative)$/],
  ['Borders', /^(border|borders|divider|separator|hairline|stroke|outline|ring|rule|line|underline)$/],
  ['Text', /^(text|txt|fg|foreground|ink|font|title|heading|label|muted|subtle|placeholder|caption|icon|glyph|copy|on)$/],
  ['Surfaces', /^(bg|background|backgrounds|surface|surfaces|canvas|base|card|panel|modal|dialog|popover|menu|sheet|header|nav|sidebar|footer|well|elevated|elevation|layer|overlay|backdrop|scrim|wash|hover|page|paper|container)$/],
  ['Actions', /^(btn|button|buttons|cta|action|actions|control|controls|interactive|chip|pill|tab|switch|toggle|ghost|neutral)$/],
  ['Accent', /^(accent|brand|highlight|marker|badge|link|anchor|focus|tint|promo|selection)$/],
];
// Action words that are common in both Actions and Text/Surface names. They only
// count toward Actions when nothing more specific is present.
const SOFT_ACTION = /^(primary|secondary)$/;

const RE_STATUS_SUCCESS = /(success|valid|positive|ok\b|passed|online|green)/i;
const RE_STATUS_WARNING = /(warn|warning|caution|pending|amber|yellow|orange)/i;
const RE_STATUS_DANGER = /(danger|error|err\b|fail|critical|invalid|alert|destructive|red)/i;

const CATEGORY_PRIORITY = ['Status', 'Borders', 'Text', 'Surfaces', 'Actions', 'Accent'];

function segmentsOf(name) {
  return String(name)
    .replace(/^--/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

function nameScores(name) {
  const scores = { Surfaces: 0, Text: 0, Actions: 0, Borders: 0, Accent: 0, Status: 0 };
  const segs = segmentsOf(name);
  for (const seg of segs) {
    for (const [category, re] of SEGMENT_RULES) {
      // Status words are explicit semantics (`--status-ok-text` is a status, not text).
      if (re.test(seg)) scores[category] += category === 'Status' ? 8 : 3;
    }
    if (SOFT_ACTION.test(seg)) scores.Actions += 1;
  }
  // Control content (`--btn-primary-text`, `--chip-fg`) belongs to the control, so
  // the text word inside an action name is an Actions signal, not a Text signal.
  const hasStrongAction = segs.some((seg) => SEGMENT_RULES[4][1].test(seg));
  if (hasStrongAction && segs.some((seg) => SEGMENT_RULES[2][1].test(seg))) scores.Actions += 5;
  return scores;
}

// CSS usage is ground truth for what a variable paints. A var used for exactly one
// kind of property is strong evidence (weight 4); mixed usage is ambiguous and adds
// nothing, so the name decides.
function usageScores(usedOn = []) {
  const scores = { Surfaces: 0, Text: 0, Borders: 0, Actions: 0, Accent: 0, Status: 0 };
  const kinds = new Set();
  for (const raw of usedOn) {
    const p = String(raw || '').toLowerCase();
    if (p.startsWith('border') || p.startsWith('outline') || p === 'column-rule-color' || p === 'stroke') {
      kinds.add('Borders');
    } else if (p === 'accent-color') {
      kinds.add('Accent');
    } else if (p === 'color' || p === 'caret-color' || p === 'text-decoration-color' || p === 'text-shadow' || p === 'fill') {
      kinds.add('Text');
    } else if (p.startsWith('background') || p === 'scrollbar-color') {
      kinds.add('Surfaces');
    }
  }
  if (kinds.size === 1) scores[[...kinds][0]] += 4;
  return scores;
}

function defaultRoleForCategory(category, ok, siteMode, name) {
  const l = ok ? ok.l : 0.5;
  const c = ok ? ok.c : 0;
  const isLight = siteMode === 'light';
  const low = name.toLowerCase();

  switch (category) {
    case 'Surfaces': {
      if (/(modal|dialog|popover|menu|overlay|sheet)/.test(low)) return '--surface-3';
      if (/(card|panel|elevated)/.test(low)) return '--surface-1';
      if (isLight) {
        if (l >= 0.94) return '--app-bg';
        if (l >= 0.88) return '--surface-1';
        if (l >= 0.80) return '--surface-2';
        return '--surface-3';
      }
      if (l <= 0.16) return '--app-bg';
      if (l <= 0.22) return '--surface-1';
      if (l <= 0.28) return '--surface-2';
      return '--surface-3';
    }
    case 'Text': {
      if (/(muted|secondary|sub|caption)/.test(low)) return '--text-secondary';
      if (/(subtle|tertiary|disabled|placeholder)/.test(low)) return '--text-tertiary';
      if (isLight) {
        if (l <= 0.25) return '--text-primary';
        if (l <= 0.45) return '--text-secondary';
        return '--text-tertiary';
      }
      if (l >= 0.82) return '--text-primary';
      if (l >= 0.60) return '--text-secondary';
      return '--text-tertiary';
    }
    case 'Actions': {
      if (/(text|fg|foreground|content|ink|on-)/.test(low)) {
        return /secondary/.test(low) ? '--secondary-content' : '--primary-content';
      }
      if (/secondary|subtle|ghost|neutral/.test(low) || c < 0.05) return '--secondary-fill';
      return '--primary-fill';
    }
    case 'Borders': {
      if (/strong|focus|active|heavy/.test(low)) return '--border-strong';
      return '--border-dim';
    }
    case 'Accent':
      return '--accent-marker';
    case 'Status': {
      if (RE_STATUS_SUCCESS.test(low)) return '--status-success';
      if (RE_STATUS_WARNING.test(low)) return '--status-warning';
      if (RE_STATUS_DANGER.test(low)) return '--status-danger';
      // Hue fallback: ~145 green, ~85 yellow/amber, ~25 red
      const h = ok ? ok.h : 0;
      if (h >= 105 && h < 185) return '--status-success';
      if (h >= 50 && h < 105) return '--status-warning';
      return '--status-danger';
    }
    default:
      return TOKENS[0].key;
  }
}

function classifySiteToken(token, siteMode = 'dark', siteMeta = null) {
  const key = token.key;
  const userCategory = siteMeta && siteMeta.categories ? siteMeta.categories[key] : null;
  const userPin = siteMeta && siteMeta.pins ? siteMeta.pins[key] : null;
  const ok = token.originalOklch || { l: 0.5, c: 0, h: 0, a: 1 };

  let autoCategory = 'Uncategorized';
  // Synthesized tokens (hardcoded CSS colors, browser/HTML defaults) declare their
  // category at capture time so classification never depends on a hex suffix.
  const virtualCategory =
    token.virtualCategory && ALL_DEFAULT_CATEGORIES.includes(token.virtualCategory)
      ? token.virtualCategory
      : null;
  if (virtualCategory) {
    autoCategory = virtualCategory;
  } else {
    const scores = nameScores(key);
    const use = usageScores(token.usedOn);
    for (const cat of Object.keys(scores)) scores[cat] += use[cat] || 0;
    const best = Math.max(...Object.values(scores));
    if (best > 0) {
      autoCategory = CATEGORY_PRIORITY.find((cat) => scores[cat] === best) || 'Uncategorized';
    } else if (ok.c >= 0.08) {
      autoCategory = 'Accent';
    } else if (ok.a < 0.85) {
      autoCategory = 'Surfaces';
    } else if (siteMode === 'light') {
      autoCategory = ok.l >= 0.72 ? 'Surfaces' : ok.l <= 0.48 ? 'Text' : 'Borders';
    } else {
      autoCategory = ok.l <= 0.36 ? 'Surfaces' : ok.l >= 0.62 ? 'Text' : 'Borders';
    }
  }

  const category = userCategory || autoCategory;
  const role = userPin || defaultRoleForCategory(category, ok, siteMode, key);

  return {
    autoCategory,
    category,
    role,
    pinnedRole: userPin || null,
    nickname: (siteMeta && siteMeta.nicknames && siteMeta.nicknames[key]) || '',
  };
}

function classifyAllSiteTokens(scannedTokens, siteMode = 'dark', siteMeta = null) {
  return (scannedTokens || []).map((token) => ({
    ...token,
    ...classifySiteToken(token, siteMode, siteMeta),
  }));
}

// ==== bridge/theme-projector.js ====
/**
 * @file theme-projector.js
 * Responsibility: Projects the 17-role OKLCH engine palette onto ALL `N` scanned
 * website tokens, preserving multi-token lightness elevation ramps, original
 * alpha channels, native raw channel formats (`rgb-channels`, `hsl-channels`),
 * and honoring user nicknames, categories, pins, locks, links, and manual edits.
 *
 * Public contract:
 * - Exports `projectThemeToSite`, `buildSelectorPayload`, `buildBindingPayload`,
 *   and `evaluateThemeCoverage`.
 * - `projectThemeToSite` returns `{ siteTokens, classifiedTokens, selectors,
 *   bindings, uncoveredKeys }`. `bindings` is the structural half of the hybrid
 *   engine: it maps each hardcoded/HTML-default `(selector, property)` pair onto
 *   the synthesized `--ntb-*` token so injection can re-point it at a variable.
 *
 * Design notes:
 * - When a site has e.g. 15 Surface tokens, ranking them by their semantic
 *   hierarchy in the *site's own* mode and piecewise-interpolating along the
 *   engine's semantic Surface stops (`--app-bg`, `--surface-1`, `--surface-2`,
 *   `--surface-3`) keeps subtle card/well/overlay steps intact instead of
 *   collapsing them to 1 color — and never inverts a cross-tone projection.
 * - `projectColorsOnly` is the 60fps path: it reuses a cached classification and
 *   only recomputes the `{ tokenKey: cssValue }` map, skipping selector and
 *   binding rebuilds.
 * - Circular hue interpolation prevents awkward rainbows when interpolating
 *   across 360->0 degrees.
 */






function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpHue(h1, h2, t) {
  let d = (((h2 - h1) + 540) % 360) - 180;
  return (((h1 + d * t) % 360) + 360) % 360;
}

function interpolateStops(stops, u) {
  if (!stops.length) return { l: 0.5, c: 0, h: 0, a: 1 };
  if (stops.length === 1) return { ...stops[0] };
  const t = clamp(u, 0, 1) * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(t));
  const local = t - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return {
    l: lerp(a.l, b.l, local),
    c: lerp(a.c, b.c, local),
    h: lerpHue(a.h, b.h, local),
    a: 1,
  };
}

/**
 * Explicit semantic order of each scalable category: index 0 is the lowest
 * hierarchy rank (`u = 0`), the last entry is the highest (`u = 1`).
 * These lists must NEVER be sorted by lightness: a light engine palette has its
 * page background at the bright end of the ramp, so an ascending sort used to
 * map a website's page background onto `--surface-3` and its main ink onto the
 * dimmest tertiary text.
 */
const CATEGORY_ROLE_ORDER = Object.freeze({
  Surfaces: ['--app-bg', '--surface-1', '--surface-2', '--surface-3'],
  Text: ['--text-primary', '--text-secondary', '--text-tertiary'],
  Borders: ['--border-dim', '--border-strong'],
  ActionFills: ['--secondary-fill', '--primary-fill'],
  ActionText: ['--secondary-content', '--primary-content'],
});

/** Collect engine stops in semantic order (deliberately unsorted). */
function semanticStops(engineTokens, keys) {
  return keys.map((k) => parseAnyColor(engineTokens[k])).filter(Boolean);
}

function buildCategoryRamps(engineTokens) {
  return {
    Surfaces: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.Surfaces),
    Text: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.Text),
    ActionFills: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.ActionFills),
    ActionText: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.ActionText),
    Borders: semanticStops(engineTokens, CATEGORY_ROLE_ORDER.Borders),
    Accent: parseAnyColor(engineTokens['--accent-marker']) || parseAnyColor(engineTokens['--primary-fill']),
    Status: {
      '--status-success': parseAnyColor(engineTokens['--status-success']),
      '--status-warning': parseAnyColor(engineTokens['--status-warning']),
      '--status-danger': parseAnyColor(engineTokens['--status-danger']),
    },
  };
}

/**
 * Normalized semantic rank `u` in [0, 1] of a site token inside its category.
 *
 * The rank is derived from the *website's own* mode, not from the generated
 * theme's tone, which is what makes cross-tone projection correct:
 * - Light site: Surfaces/Borders rank bright -> dark (`--app-bg`, `--border-dim`
 *   are the lightest), Text ranks dark -> bright (`--text-primary` is the ink).
 * - Dark site: Surfaces/Borders rank dark -> bright (`--app-bg`,
 *   `--border-dim` are the darkest), Text ranks bright -> dark (`--text-primary`
 *   is the brightest ink).
 * Actions keep the engine's own `secondary -> primary` ordering.
 */
function semanticRank(group, lightness, bounds, siteMode) {
  const span = bounds ? bounds.max - bounds.min : 0;
  if (!(span > 0)) return 0.5;
  const u = (lightness - bounds.min) / span;
  const light = siteMode === 'light';
  if (group === 'Text') return light ? u : 1 - u;
  if (group === 'Surfaces' || group === 'Borders') return light ? 1 - u : u;
  return u;
}

function resolveActionSubgroup(tok) {
  const low = tok.key.toLowerCase();
  if (/(text|fg|foreground|content|ink|on-)/.test(low)) return 'ActionText';
  if ((tok.usedOn || []).includes('color') && !(tok.usedOn || []).some((p) => p.startsWith('background'))) {
    return 'ActionText';
  }
  return 'ActionFills';
}

/**
 * Project a 17-role `engineTokens` object onto all scanned `N` tokens of a site.
 * Returns `{ siteTokens, classifiedTokens, selectors, uncoveredKeys }`.
 */
function projectThemeToSite(engineTokens, scannedTokens, siteMode = 'dark', siteMeta = null, options = {}) {
  // `options.classifiedTokens` lets callers reuse a classification they already
  // hold (slider drags), and `options.skipStructure` skips rebuilds of the
  // selector/binding payloads that only a rescan or a siteMeta edit can affect.
  const classified = options.classifiedTokens || classifyAllSiteTokens(scannedTokens, siteMode, siteMeta);
  const ramps = buildCategoryRamps(engineTokens || {});
  const lockedSet = new Set((siteMeta && siteMeta.locked) || []);
  const manual = (siteMeta && siteMeta.manualOverrides) || {};
  const userLinks = (siteMeta && siteMeta.links) || {};
  // Previously-projected values, used only to keep a locked token exactly as the
  // user pinned it. Named apart from the `baseSiteTokens` we RETURN, which is the
  // pre-Fine-Tune projection.
  const existingBase = options.existingSiteTokens || {};

  // Pre-compute lightness min/max per scalable category so multi-token scaling
  // spreads cleanly across the engine ramp.
  const boundsByGroup = {};
  const assignToScaleGroup = (tok) => {
    if (tok.category === 'Actions') return resolveActionSubgroup(tok);
    if (['Surfaces', 'Text', 'Borders', 'Accent'].includes(tok.category)) return tok.category;
    if (tok.category === 'Status') return null;
    // Fallback for Uncategorized or custom categories: never silently drop!
    const used = tok.usedOn || [];
    const ok = tok.originalOklch || { l: 0.5, c: 0, h: 0, a: 1 };
    if (used.some((p) => p.startsWith('border') || p.startsWith('outline'))) return 'Borders';
    if (used.includes('color') && !used.some((p) => p.startsWith('background'))) return 'Text';
    if (ok.c >= 0.08) return 'Accent';
    if (siteMode === 'light') return ok.l >= 0.65 ? 'Surfaces' : 'Text';
    return ok.l <= 0.42 ? 'Surfaces' : 'Text';
  };

  const isInvertedSurface = (tok) => {
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    return siteMode === 'light' ? l < 0.45 : l > 0.72;
  };
  const isInvertedText = (tok) => {
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    const low = tok.key.toLowerCase();
    if (/(invert|on-dark|on-primary|on-accent|white)/i.test(low)) return siteMode === 'light' && l > 0.72;
    return siteMode === 'light' ? l > 0.78 : l < 0.25;
  };

  const classifiedKeys = new Set(classified.map((t) => t.key));

  for (const tok of classified) {
    const grp = assignToScaleGroup(tok);
    if (!grp) continue;
    if (grp === 'Surfaces' && isInvertedSurface(tok)) continue;
    if (grp === 'Text' && isInvertedText(tok)) continue;
    const l = tok.originalOklch ? tok.originalOklch.l : 0.5;
    if (!boundsByGroup[grp]) boundsByGroup[grp] = { min: l, max: l, count: 0 };
    boundsByGroup[grp].min = Math.min(boundsByGroup[grp].min, l);
    boundsByGroup[grp].max = Math.max(boundsByGroup[grp].max, l);
    boundsByGroup[grp].count += 1;
  }

  const rawProjectedOklch = {};
  let siteTokens = {};
  const uncoveredKeys = [];

  for (const tok of classified) {
    const k = tok.key;

    // 1. Locked tokens keep existing value (or original)
    if (lockedSet.has(k)) {
      if (existingBase[k]) {
        siteTokens[k] = existingBase[k];
        rawProjectedOklch[k] = parseAnyColor(existingBase[k]) || tok.originalOklch;
      } else if (manual[k]) {
        siteTokens[k] = manual[k];
        rawProjectedOklch[k] = parseAnyColor(manual[k]) || tok.originalOklch;
      } else {
        rawProjectedOklch[k] = tok.originalOklch;
      }
      continue;
    }

    // 2. Direct manual edit on this specific site variable
    if (manual[k]) {
      siteTokens[k] = manual[k];
      rawProjectedOklch[k] = parseAnyColor(manual[k]) || tok.originalOklch;
      continue;
    }

    // 3. Explicit pin to one of the 17 canonical engine roles
    if (tok.pinnedRole && engineTokens[tok.pinnedRole]) {
      const baseOk = parseAnyColor(engineTokens[tok.pinnedRole]);
      if (baseOk) {
        const origA = tok.originalOklch && tok.originalOklch.a < 0.999 ? tok.originalOklch.a : 1;
        const okWithAlpha = { ...baseOk, a: origA };
        rawProjectedOklch[k] = okWithAlpha;
        siteTokens[k] = serializeTokenColor(okWithAlpha, tok.formatKind, tok.rawValue);
        continue;
      }
    }

    // 4. Auto-detected var-ref chain that isn't manually re-linked: leave
    // native `var(--other)` cascade intact ONLY if aliasTarget is also scanned.
    if (tok.formatKind === 'var-ref' && !userLinks[k] && tok.aliasTarget && classifiedKeys.has(tok.aliasTarget)) {
      continue;
    }

    // 5. Category projection
    let projected = null;
    if (tok.category === 'Status') {
      projected = ramps.Status[tok.role] || ramps.Status['--status-success'];
    } else if (tok.category === 'Accent') {
      if (ramps.Accent) {
        const b = boundsByGroup.Accent;
        const delta = b && b.max > b.min ? ((tok.originalOklch?.l ?? 0.5) - (b.min + b.max) / 2) * 0.25 : 0;
        const newL = clamp(ramps.Accent.l + delta, 0.12, 0.92);
        const safeC = Math.min(ramps.Accent.c, maxSrgbChroma(newL, ramps.Accent.h) * 0.92);
        projected = { ...ramps.Accent, l: newL, c: clamp(safeC, 0, 0.4) };
      }
    } else {
      const grp = assignToScaleGroup(tok);
      if (grp === 'Surfaces' && isInvertedSurface(tok)) {
        const invStop = ramps.ActionFills[0] || ramps.Text[ramps.Text.length - 1];
        if (invStop) projected = { ...invStop };
      } else if (grp === 'Text' && isInvertedText(tok)) {
        const invText = ramps.ActionText[ramps.ActionText.length - 1] || ramps.Surfaces[ramps.Surfaces.length - 1];
        if (invText) projected = { ...invText };
      }
      if (!projected) {
                  const stops = grp ? ramps[grp] : null;
        if (stops && stops.length) {
          const b = boundsByGroup[grp];
          const origL = tok.originalOklch ? tok.originalOklch.l : 0.5;
          const u = semanticRank(grp, origL, b, siteMode);
          projected = interpolateStops(stops, u);
        }
      }
    }

    if (!projected) {
      // Uncategorized or custom category without pins/overrides
      if (options.precomputedSiteTokens && options.precomputedSiteTokens[k]) {
        siteTokens[k] = options.precomputedSiteTokens[k];
        rawProjectedOklch[k] = parseAnyColor(siteTokens[k]) || tok.originalOklch;
      } else {
        uncoveredKeys.push(k);
      }
      continue;
    }

    // Preserve original alpha (hover washes, translucent overlays, dim borders)
    const origA = tok.originalOklch && tok.originalOklch.a < 0.999 ? tok.originalOklch.a : 1;
    const okWithAlpha = { ...projected, a: origA };
    rawProjectedOklch[k] = okWithAlpha;
    siteTokens[k] = serializeTokenColor(okWithAlpha, tok.formatKind, tok.rawValue);
  }

  // 6. Resolve user-defined site token links (and canonical role links)
  const tokByKey = Object.fromEntries(classified.map((t) => [t.key, t]));
  const linkKeys = Object.keys(userLinks);
  for (let pass = 0; pass <= linkKeys.length; pass++) {
    let changed = false;
    for (const k of linkKeys) {
      if (lockedSet.has(k)) continue;
      const link = userLinks[k];
      const tok = tokByKey[k];
      if (!tok || !link || link.mode === 'auto') continue;
      if (link.mode === 'none' || link.mode === 'transparent') {
        const val = serializeTokenColor('transparent', tok.formatKind, tok.rawValue);
        if (siteTokens[k] !== val) {
          siteTokens[k] = val;
          changed = true;
        }
      } else if (link.mode === 'link' && link.source) {
        let srcOk = rawProjectedOklch[link.source] || parseAnyColor(siteTokens[link.source]);
        if (!srcOk && engineTokens[link.source]) srcOk = parseAnyColor(engineTokens[link.source]);
        if (!srcOk && tokByKey[link.source]) srcOk = tokByKey[link.source].originalOklch;
        if (srcOk) {
          const val = serializeTokenColor(srcOk, tok.formatKind, tok.rawValue);
          if (siteTokens[k] !== val) {
            siteTokens[k] = val;
            rawProjectedOklch[k] = srcOk;
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  const selectors = options.skipStructure ? null : buildSelectorPayload(classified, siteTokens);
  const bindings = options.skipStructure ? null : buildBindingPayload(classified, siteTokens);
  // 6.5 Reading contrast parity: harmonize inline link + body text tokens against
  // the projected page surface. Runs BEFORE Fine-Tune so user Fine-Tune sliders
  // always win (Fine-Tune is the final pass below).
  const contrastFloor = options.contrastFloor != null ? options.contrastFloor : 4.5;
  const shuffleMode = options.shuffleMode || 'full';
  if (contrastFloor > 0) {
    siteTokens = harmonizeSiteReadingContrast(siteTokens, classified, engineTokens, {
      lockedKeys: lockedSet,
      manualOverrides: manual,
      minFloor: contrastFloor,
      mode: shuffleMode === 'pastel' ? 'pastel' : 'full',
    });
  }

  // 7. Selective Fine-Tune adjustment layers are the FINAL pass: a layer sees
  // exactly what the rest of the pipeline painted (pins, links, manual
  // overrides) so nothing above it can silently undo the user's fixes.
  const tuned = applyFineTuneToProjection(siteTokens, options.fineTuneLayers, classified, lockedSet);
  return {
    siteTokens: tuned.siteTokens,
    // The pre-Fine-Tune map. Dragging a Fine-Tune slider re-runs only the layer
    // stack over this, so a drag never re-projects the whole theme.
    baseSiteTokens: tuned.baseSiteTokens,
    fineTuneStatsByLayer: tuned.matchStatsByLayer,
    classifiedTokens: classified,
    selectors,
    bindings,
    uncoveredKeys,
  };
}

/**
 * Per-token serialization hints for the Fine-Tune engine: pages that keep colours
 * as raw channel triples (`--x: 24 24 27`) must stay raw after an adjustment.
 */
function buildFineTuneTokenMeta(classifiedTokens) {
  const meta = {};
  for (const tok of classifiedTokens || []) {
    if (!tok || !tok.key) continue;
    meta[tok.key] = {
      formatKind: tok.formatKind,
      rawValue: tok.rawValue,
      isAccent:
        tok.category === 'Actions' ||
        tok.category === 'Accent' ||
        tok.category === 'Status',
    };
  }
  return meta;
}

/** Apply the Fine-Tune stack (if any) on top of a finished projection. */
function applyFineTuneToProjection(siteTokens, layers, classifiedTokens, lockedSet) {
  const hasLayers = Array.isArray(layers) && layers.some((l) => l && l.enabled !== false);
  if (!hasLayers) return { siteTokens, baseSiteTokens: siteTokens, matchStatsByLayer: {} };
  const { siteTokens: tuned, matchStatsByLayer } = applyFineTuneLayers(siteTokens, layers, {
    tokenMeta: buildFineTuneTokenMeta(classifiedTokens),
    lockedKeys: lockedSet,
  });
  return { siteTokens: tuned, baseSiteTokens: siteTokens, matchStatsByLayer };
}

/**
 * 60fps projection path: recompute ONLY the `{ tokenKey: cssValue }` map from an
 * already-classified token list. No regex classification, no selector payload,
 * no binding payload. Used on every slider frame so a drag never re-serializes
 * hundreds of rules or sends them over the message port.
 */
function projectColorsOnly(
  engineTokens,
  classifiedTokens,
  siteMode = 'dark',
  siteMeta = null,
  existingSiteTokens = {},
  fineTuneLayers = [],
) {
  if (!Array.isArray(classifiedTokens) || !classifiedTokens.length) return {};
  const { siteTokens } = projectThemeToSite(engineTokens, null, siteMode, siteMeta, {
    classifiedTokens,
    existingSiteTokens,
    skipStructure: true,
    fineTuneLayers,
  });
  return siteTokens;
}

/**
 * Flatten every synthesized token's captured declarations into the injection
 * bindings list. A binding is `{ selector, property, tokenKey, at }`, where `at`
 * holds the enclosing at-rule preludes (`@media ...`, `@supports ...`) that must
 * wrap the emitted rule so conditional styles stay conditional.
 *
 * Invariants enforced here (the injector re-checks them defensively):
 * - Only color longhands are bound. Never `background`, `background-image`,
 *   `border` width/style, so images and invisible borders stay intact.
 * - Only colors that were actually declared on the page get a binding, so
 *   containers that computed to `transparent` are never turned into solid boxes.
 * - Pseudo-elements and media elements are dropped.
 */
function buildBindingPayload(classifiedTokens, siteTokens) {
  const out = [];
  for (const tok of classifiedTokens || []) {
    if (!tok || !Array.isArray(tok.bindings) || !tok.bindings.length) continue;
    if (!(tok.key in siteTokens)) continue;
    for (const b of tok.bindings) {
      if (!b || typeof b.selector !== 'string' || !b.selector.trim()) continue;
      if (!b.property) continue;
      const selector = b.selector.trim();
      if (selector.includes('::')) continue;
      if (selector.length > 400) continue;
      out.push({
        selector,
        property: String(b.property).toLowerCase(),
        tokenKey: tok.key,
        weak: b.weak === true,
        at: Array.isArray(b.at) ? b.at.filter((a) => typeof a === 'string' && a) : [],
      });
    }
  }
  return out;
}

/**
 * Group non-`:root` selectors that re-declare overridden tokens so `injector.js`
 * can emit high-specificity `!important` rules for them.
 */
function buildSelectorPayload(classifiedTokens, siteTokens) {
  const selectors = {};
  for (const tok of classifiedTokens || []) {
    if (!(tok.key in siteTokens)) continue;
    // Synthesized tokens are declared once on `:root` and consumed through the
    // bindings sheet; re-declaring them per selector would only bloat the CSS.
    if (tok.sourceType) continue;
    const sels = tok.selectors || [];
    for (const sel of sels) {
      const s = String(sel || '').trim();
      if (!s || s === ':root' || s === '*') continue;
      if (!selectors[s]) selectors[s] = [];
      if (!selectors[s].includes(tok.key)) selectors[s].push(tok.key);
    }
  }
  return selectors;
}

/**
 * Evaluate how cleanly an extrapolated theme covers a target site's tokens.
 * Used when reusing a saved theme on a new site (FR-6).
 */
function evaluateThemeCoverage(theme, scannedTokens) {
  if (!theme || !scannedTokens || !scannedTokens.length) {
    return { perfect: true, missingTokens: [] };
  }
  const hasEngine = theme.engineTokens && Object.keys(theme.engineTokens).length >= 10;
  if (hasEngine) {
    // Check if there are Uncategorized tokens not present in saved siteTokens
    const savedSite = theme.siteTokens || {};
    const missing = scannedTokens
      .filter((t) => !(t.key in savedSite) && t.category === 'Uncategorized')
      .map((t) => t.key);
    return { perfect: missing.length === 0, missingTokens: missing };
  }
  const savedSite = theme.siteTokens || {};
  const missing = scannedTokens.filter((t) => !(t.key in savedSite)).map((t) => t.key);
  return { perfect: missing.length === 0, missingTokens: missing };
}

// ==== engine/element-rules.js ====
/**
 * @file element-rules.js
 * Responsibility: Semantic HTML element groups (Paragraphs, Headings, Links,
 * Quotes, Code, Buttons, Rules + user custom selectors), cascade-safe CSS rule
 * generation, and WCAG-aware single-element colour shuffling.
 *
 * Why a separate layer exists: on real sites `p`, `h1` and `li` frequently share
 * ONE custom property (`--text-primary`, `--color-base`). Locking or shuffling
 * that variable freezes / mutates all of them. So semantic groups own their own
 * `--ntb-el-<group>-<prop>` variables, emitted into a dedicated stylesheet that
 * wins the cascade by source order, and each group only emits CSS while it is
 * locked or customised.
 *
 * Key invariants:
 * - Rule order is strictly bottom-up by nesting: paragraphs -> headings -> quotes
 *   -> code -> links -> buttons -> dividers -> custom. An `<a>` inside `<p>` or
 *   `<h2>` therefore stays link-coloured instead of inheriting the parent rule.
 * - Selectors are boosted with the same `:not(#_#_)` trick `injector.js` uses, so
 *   the element layer ties on specificity with the token sheet and wins purely
 *   by being emitted later. Without that, `:is(p):not(#_#_)` in the token sheet
 *   would beat a plain `p { color }` and element locks would silently no-op.
 * - Links exclude button-styled anchors so recolouring text links never breaks
 *   CTA label contrast.
 * - Groups with no lock and no custom values emit ZERO CSS.
 * - The declaration block selector is exactly `ELEMENT_DECL_SELECTOR`; the
 *   injector derives its Shadow DOM copy with one substitution (`:host, :root`)
 *   instead of duplicating the generator.
 *
 * Zero DOM, zero storage: pure functions only, so this is trivially testable.
 */



/** Declaration block selector for the document sheet. Mirrored for shadow DOM. */
const ELEMENT_DECL_SELECTOR = ':root, html, body';

/**
 * Built-in semantic element groups, ordered strictly by safe cascade order.
 * Earlier entries are broader containers; later entries are inner/interactive.
 */
const ELEMENT_GROUPS = Object.freeze([
  {
    id: 'paragraphs',
    label: 'Text & Lists',
    badge: 'p · li',
    role: 'text',
    props: ['color'],
    selector: 'p, li, ol, ul, dd, dt',
    sampleSelector: 'p',
    description: 'Body copy, lists and reading text',
  },
  {
    id: 'headings',
    label: 'Headings',
    badge: 'h1–h6',
    role: 'heading',
    props: ['color'],
    selector: 'h1, h2, h3, h4, h5, h6',
    sampleSelector: 'h1, h2, h3',
    description: 'Page titles and section headings',
  },
  {
    id: 'quotes',
    label: 'Blockquotes',
    badge: 'quote',
    role: 'surface-accent',
    props: ['color', 'background-color', 'border-left-color'],
    selector: 'blockquote',
    sampleSelector: 'blockquote',
    description: 'Callouts and quoted passages',
  },
  {
    id: 'code',
    label: 'Code Blocks',
    badge: 'code',
    role: 'surface-code',
    props: ['color', 'background-color'],
    selector: 'pre, code, kbd, samp',
    sampleSelector: 'pre, code',
    description: 'Inline code and preformatted snippets',
  },
  {
    id: 'links',
    label: 'Links',
    badge: 'a',
    role: 'accent',
    props: ['color'],
    // Button-styled anchors are excluded so nav/CTA labels keep their contrast.
    selector:
      'a:not([role="button"]):not([class*="btn"]):not([class*="button"]), ' +
      'a:link:not([role="button"]):not([class*="btn"]):not([class*="button"])',
    visitedSelector:
      'a:visited:not([role="button"]):not([class*="btn"]):not([class*="button"])',
    sampleSelector: 'a[href]:not([role="button"])',
    description: 'Hyperlinks across the page (visited auto-tinted)',
  },
  {
    id: 'buttons',
    label: 'Buttons',
    badge: 'btn',
    role: 'action',
    props: ['background-color', 'color'],
    selector:
      'button:not([aria-hidden="true"]), input[type="submit"], input[type="button"], [role="button"]',
    sampleSelector: 'button',
    description: 'Interactive buttons and submit controls',
  },
  {
    id: 'dividers',
    label: 'Borders & Rules',
    badge: 'hr',
    role: 'border',
    props: ['border-color'],
    selector: 'hr, table, th, td',
    sampleSelector: 'hr, td',
    description: 'Horizontal rules and table borders',
  },
]);

const ELEMENT_GROUP_MAP = Object.freeze(
  Object.fromEntries(ELEMENT_GROUPS.map((g) => [g.id, g])),
);

/** Properties a user-defined custom selector may drive. */
const CUSTOM_PROP_KINDS = Object.freeze({
  text: { label: 'Text', props: ['color'] },
  background: { label: 'Background', props: ['background-color'] },
  border: { label: 'Border', props: ['border-color'] },
});

/**
 * State shape for one element rule (persisted in snapshots, drafts and themes):
 * {
 *   id: 'links',                 // built-in group id OR 'custom_<slug>'
 *   label: 'Links',
 *   selector: 'a:not(...)',      // custom selector for user-defined rules
 *   props: ['color'],            // properties controlled
 *   locked: false,               // when true, survives every full-page shuffle
 *   active: false,               // true when locked OR solo-shuffled / hand-picked
 *   values: { color: 'oklch(...)' }
 * }
 */

function elementVarName(groupId, prop) {
  const safeId = String(groupId).replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
  const safeProp = String(prop).replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
  return `--ntb-el-${safeId}-${safeProp}`;
}

/** Deep clone of an element-rules map (plain data, so JSON is enough). */
function cloneElementRules(rules) {
  if (!rules || typeof rules !== 'object') return {};
  try {
    return JSON.parse(JSON.stringify(rules));
  } catch (_) {
    return {};
  }
}

/**
 * Selector safety guard for user-entered CSS selectors. Rejects anything that
 * could break out of a declaration block or inject a second stylesheet, and
 * caps length so a pasted essay cannot bloat every theme record.
 */
function sanitizeCustomSelector(input) {
  let sel = String(input == null ? '' : input).trim();
  if (!sel || sel.length > 200) return null;
  if (/[{}();\\<>]/.test(sel)) return null;
  if (/@|url\s*\(|expression|javascript:/i.test(sel)) return null;
  // Collapse whitespace so `p  >  a` and `p > a` are the same rule.
  sel = sel.replace(/\s+/g, ' ');
  return sel || null;
}

/** Build a state entry for a user-defined selector. */
function makeCustomElementRule(input, propKind = 'text', label = '') {
  const selector = sanitizeCustomSelector(input);
  if (!selector) return null;
  const kind = CUSTOM_PROP_KINDS[propKind] ? propKind : 'text';
  const slug = selector.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40);
  return {
    id: `custom-${slug || 'rule'}-${kind}`,
    label: String(label || '').trim() || selector,
    selector,
    props: [...CUSTOM_PROP_KINDS[kind].props],
    custom: true,
    propKind: kind,
    locked: false,
    active: false,
    values: {},
  };
}

/** A selector list boosted to tie with the token sheet, so source order wins. */
function boost(selector) {
  const sel = String(selector || '').trim();
  if (!sel) return '';
  return `:is(${sel}):not(#_#_)`;
}

/**
 * Build the complete CSS text for `#chroma-studio-element-rules`.
 * Emits ONLY active (locked or customised) groups so untouched elements follow
 * the normal site theme with zero overhead.
 *
 * @param {Record<string, object>} elementRules
 * @param {'doc'|'shadow'} [scope] Shadow scope swaps the declaration selector.
 */
function buildElementRulesCss(elementRules = {}, scope = 'doc') {
  const varDecls = [];
  const ruleBlocks = [];

  const orderedIds = [
    ...ELEMENT_GROUPS.map((g) => g.id),
    ...Object.keys(elementRules || {}).filter((id) => !ELEMENT_GROUP_MAP[id]),
  ];

  for (const id of orderedIds) {
    const rule = elementRules[id];
    if (!rule || !rule.active || !rule.values) continue;

    const builtin = ELEMENT_GROUP_MAP[id];
    const selector = (rule.selector || (builtin && builtin.selector) || '').trim();
    if (!selector) continue;

    const propLines = [];
    for (const [prop, val] of Object.entries(rule.values)) {
      if (!val || typeof val !== 'string') continue;
      // Strip declaration-breaking characters, as the token path does.
      const cleanVal = val.replace(/[;{}]/g, '').trim();
      if (!cleanVal) continue;
      const varName = elementVarName(id, prop);
      varDecls.push(`  ${varName}: ${cleanVal} !important;`);
      propLines.push(`  ${prop}: var(${varName}) !important;`);
    }
    if (!propLines.length) continue;

    ruleBlocks.push(`${boost(selector)} {\n${propLines.join('\n')}\n}`);

    // Subtle visited companion: distinguishable yet harmonious with the link.
    if (id === 'links' && builtin?.visitedSelector && rule.values.color && !rule.values['visited-color']) {
      const ok = parseOklch(rule.values.color);
      if (ok) {
        const visitedVar = elementVarName(id, 'visited-color');
        const visitedCss = gamutSafeCss(
          clamp(ok.l + (ok.l > 0.5 ? -0.08 : 0.08), 0.12, 0.92),
          clamp(ok.c * 0.82, 0, 0.35),
          normaliseHue(ok.h + 28),
        );
        varDecls.push(`  ${visitedVar}: ${visitedCss} !important;`);
        ruleBlocks.push(`${boost(builtin.visitedSelector)} {\n  color: var(${visitedVar}) !important;\n}`);
      }
    }
  }

  if (!varDecls.length) return '';
  const declSelector = scope === 'shadow' ? ':host, :root' : ELEMENT_DECL_SELECTOR;
  return `${declSelector} {\n${varDecls.join('\n')}\n}\n\n${ruleBlocks.join('\n\n')}`;
}

/**
 * Hand a previously generated document sheet to the Shadow DOM scope. Kept here
 * (not in the injector) so the substitution is covered by the module's tests.
 */
function toShadowElementCss(docCss) {
  if (!docCss) return '';
  const prefix = `${ELEMENT_DECL_SELECTOR} {`;
  return docCss.startsWith(prefix) ? `:host, :root {${docCss.slice(prefix.length)}` : docCss;
}

/** How many groups currently paint anything (drives the panel badge). */
function activeElementRuleCount(elementRules = {}) {
  return Object.values(elementRules || {}).filter((r) => r && r.active).length;
}

/**
 * A full-page Shuffle/Generate must repaint everything EXCEPT what the user
 * locked. Solo-shuffled-but-unlocked groups reset cleanly so no stale override
 * stays stuck on top of the fresh palette.
 */
function resetUnlockedElementRules(elementRules = {}) {
  let changed = false;
  const out = {};
  for (const [id, rule] of Object.entries(elementRules || {})) {
    if (!rule) continue;
    if (rule.locked && rule.active) {
      out[id] = rule;
      continue;
    }
    if (rule.active || (rule.values && Object.keys(rule.values).length)) changed = true;
    if (rule.custom) {
      // A custom selector with no lock has nothing left to say; drop it so the
      // custom list only holds rules that are actually doing something.
      changed = true;
      continue;
    }
    out[id] = { ...rule, active: false, values: {} };
  }
  return { rules: out, changed };
}

/**
 * Roll a fresh, readable OKLCH colour for ONE element group, respecting the
 * current page background for WCAG contrast (unless the guardrail is off).
 */
function shuffleElementRuleValues(groupId, {
  pageBgCss = 'oklch(0.16 0.01 260)',
  mode = 'full',
  contrastOn = true,
  props: customProps = null,
  refTextCss = null,
} = {}) {
  const builtin = ELEMENT_GROUP_MAP[groupId];
  const role = builtin ? builtin.role : 'text';
  const props = customProps || (builtin ? builtin.props : ['color']);

  const bgOk = parseOklch(pageBgCss) || { l: 0.16, c: 0.01, h: 260 };
  const isDarkBg = bgOk.l < 0.5;
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);

  const ensureReadable = (l, c, h, refBgCss, minRatio = 4.5) => {
    if (!contrastOn) return gamutSafeCss(l, c, h);
    let curL = l;
    const dir = (parseOklch(refBgCss)?.l ?? bgOk.l) < 0.5 ? 1 : -1;
    for (let i = 0; i < 40; i++) {
      const css = gamutSafeCss(curL, c, h);
      if (getContrastRatio(refBgCss, css) >= minRatio) return css;
      curL = clamp(curL + dir * 0.025, 0.03, 0.98);
    }
    return gamutSafeCss(curL, c, h);
  };

  const hue = Math.floor(Math.random() * 360);
  const out = {};

  if (!builtin) {
    // User-defined selector: honour exactly the properties they chose.
    if (props.includes('color')) {
      out.color = ensureReadable(isDarkBg ? 0.86 : 0.2, rand(0.04, 0.18), hue, pageBgCss, 4.5);
    }
    if (props.includes('background-color')) {
      out['background-color'] = gamutSafeCss(
        isDarkBg ? rand(0.18, 0.32) : rand(0.84, 0.95),
        rand(0.02, 0.08),
        hue,
      );
    }
    if (props.includes('border-color')) {
      out['border-color'] = gamutSafeCss(isDarkBg ? 0.38 : 0.7, rand(0.01, 0.06), hue);
    }
    return out;
  }

  if (role === 'accent') {
    const c = mode === 'pastel' ? rand(0.06, 0.11) : mode === 'rich' ? rand(0.16, 0.25) : rand(0.11, 0.22);
    const l = isDarkBg ? rand(0.68, 0.84) : rand(0.32, 0.52);
    out.color = ensureReadable(l, c, hue, pageBgCss, 4.5);
  } else if (role === 'heading') {
    const c = mode === 'creative' ? rand(0.08, 0.22) : mode === 'pastel' ? rand(0.04, 0.1) : rand(0.02, 0.14);
    const l = isDarkBg ? rand(0.78, 0.96) : rand(0.12, 0.34);
    out.color = ensureReadable(l, c, hue, pageBgCss, 4.5);
  } else if (role === 'text') {
    const c = mode === 'creative' ? rand(0.04, 0.12) : rand(0.008, 0.055);
    const l = isDarkBg ? rand(0.8, 0.94) : rand(0.14, 0.3);
    out.color = ensureReadable(l, c, hue, pageBgCss, 4.5);
  } else if (role === 'action') {
    const c = mode === 'pastel' ? rand(0.06, 0.12) : rand(0.12, 0.24);
    const fillL = mode === 'pastel' ? rand(0.76, 0.86) : rand(0.38, 0.68);
    const fillCss = gamutSafeCss(fillL, c, hue);
    const textL = fillL > 0.6 ? 0.16 : 0.96;
    out['background-color'] = fillCss;
    out.color = ensureReadable(textL, 0.02, hue, fillCss, 4.5);
  } else if (role === 'surface-code' || role === 'surface-accent') {
    const surfL = isDarkBg
      ? clamp(bgOk.l + rand(0.06, 0.14), 0.12, 0.4)
      : clamp(bgOk.l - rand(0.04, 0.1), 0.72, 0.95);
    const surfC = mode === 'creative' ? rand(0.03, 0.09) : rand(0.01, 0.035);
    const surfCss = gamutSafeCss(surfL, surfC, hue);
    out['background-color'] = surfCss;
    out.color = ensureReadable(isDarkBg ? 0.88 : 0.22, rand(0.02, 0.08), hue, surfCss, 4.5);
    if (props.includes('border-left-color')) {
      out['border-left-color'] = gamutSafeCss(isDarkBg ? 0.68 : 0.45, rand(0.1, 0.2), hue);
    }
  } else if (role === 'border') {
    const l = isDarkBg ? rand(0.3, 0.52) : rand(0.62, 0.82);
    out['border-color'] = gamutSafeCss(l, rand(0.01, 0.08), hue);
  }

  // Reading-contrast parity for solo-shuffled links / paragraphs: keep the
  // rolled colour inside the harmonized band around the page's body text.
  if (refTextCss && contrastOn && out.color && (groupId === 'links' || groupId === 'paragraphs')) {
    const ok = parseOklch(out.color);
    if (ok) {
      const refRatio = getContrastRatio(pageBgCss, refTextCss);
      if (Number.isFinite(refRatio) && refRatio >= 2) {
        const band =
          groupId === 'links'
            ? computeReadingContrastBand(refRatio, 4.5, mode)
            : {
                minRatio: Math.max(4.5, refRatio * 0.9),
                maxRatio: Math.min(21, refRatio * 1.1),
                idealRatio: refRatio,
              };
        const adjusted = clampOklchToContrastBand(ok, pageBgCss, band);
        out.color = gamutSafeCss(adjusted.l, adjusted.c, adjusted.h);
      }
    }
  }

  return out;
}

/** Hex for a `<input type="color">`, or null when the value is unparseable. */
function elementValueHex(value) {
  const ok = parseOklch(value);
  return ok ? oklchToHex(ok.l, ok.c, ok.h) : null;
}

/** OKLCH string from a hex swatch pick. */
function hexToElementValue(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || ''));
  if (!m) return null;
  const r = parseInt(m[1], 16);
  const g = parseInt(m[2], 16);
  const b = parseInt(m[3], 16);
  const lin = (v) => {
    const n = v / 255;
    return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  const lr = lin(r);
  const lg = lin(g);
  const lb = lin(b);
  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const hue = normaliseHue((Math.atan2(bb, a) * 180) / Math.PI);
  return gamutSafeCss(clamp(L, 0, 1), Math.sqrt(a * a + bb * bb), hue);
}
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
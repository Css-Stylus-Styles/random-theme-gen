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

export const TOKENS = [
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

export const TOKEN_MAP = Object.fromEntries(TOKENS.map((t) => [t.key, t]));
export const BORDER_KEYS = TOKENS.filter((t) => t.type === 'border').map((t) => t.key);
export const TOKEN_GROUPS = [...new Set(TOKENS.map((t) => t.group))];
export const COUPLED_TOKENS = {
  '--primary-fill': '--accent-marker',
  '--accent-marker': '--primary-fill',
};
export const TUNER_ACCENT_TYPES = new Set(['action', 'accent', 'status']);

export const CONTRAST_PAIRS = [
  ['--app-bg', '--text-primary'],
  ['--app-bg', '--text-secondary'],
  ['--surface-1', '--text-primary'],
  ['--surface-1', '--text-secondary'],
  ['--primary-fill', '--primary-content'],
  ['--secondary-fill', '--secondary-content'],
];

export const PRESETS = [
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

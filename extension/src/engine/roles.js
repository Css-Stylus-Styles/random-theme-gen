/**
 * @file roles.js
 * Responsibility: the universal role taxonomy and the pure rules that turn a
 * MEASURED painted pair (ink + surface + text size + weight) into a role and a
 * WCAG contrast target. No DOM access here, so every rule is unit-testable in Node.
 *
 * Why roles and not class names: site CSS names ("btn", "card", "nav") are only
 * evidence. What a reader experiences is the colour painted behind a glyph and the
 * glyph's size and weight. Those are measured by the scanner and mapped here.
 *
 * Surfaces: page, raised, inset, overlay, accent.
 * Inks:     body, heading, link, control, muted, inverse, border, status.
 */

/** WCAG 2.2 thresholds. AA is the default; AAA is opt-in per the user. */
export const WCAG = Object.freeze({
  AA: Object.freeze({ text: 4.5, large: 3, nonText: 3 }),
  AAA: Object.freeze({ text: 7, large: 4.5, nonText: 3 }),
});

/** A text run at >= 24px, or >= 18.66px and bold (700+), is "large" in WCAG. */
export const LARGE_TEXT = Object.freeze({ px: 24, boldPx: 18.66, boldWeight: 700 });

export const SURFACE_ROLES = Object.freeze(['page', 'raised', 'inset', 'overlay', 'accent']);

export const INK_ROLES = Object.freeze(['body', 'heading', 'link', 'control', 'muted', 'inverse', 'border', 'status']);

/**
 * Role data. `kind` says whether the role is a text colour, a surface, or a
 * non-text graphic. `needs` is the WCAG class a pair with this role must meet.
 * Keeping this as data lets the pair solver and the UI read one table.
 */
export const ROLE_TABLE = Object.freeze({
  page: { kind: 'surface', needs: null },
  raised: { kind: 'surface', needs: null },
  inset: { kind: 'surface', needs: null },
  overlay: { kind: 'surface', needs: null },
  accent: { kind: 'surface', needs: null },
  body: { kind: 'ink', needs: 'text' },
  heading: { kind: 'ink', needs: 'text' },
  link: { kind: 'ink', needs: 'text' },
  control: { kind: 'ink', needs: 'text' },
  muted: { kind: 'ink', needs: 'text' },
  inverse: { kind: 'ink', needs: 'text' },
  border: { kind: 'ink', needs: 'nonText' },
  status: { kind: 'ink', needs: 'text' },
});

const HEADING_TAG = /^H[1-6]$/;
const CONTROL_TAG = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']);
const LINK_TAG = new Set(['A']);

/**
 * Size and weight decide whether a glyph is "large" for WCAG.
 * @returns {boolean}
 */
export function isLargeText(fontPx, fontWeight) {
  const px = Number(fontPx) || 0;
  const w = Number(fontWeight) || 400;
  return px >= LARGE_TEXT.px || (px >= LARGE_TEXT.boldPx && w >= LARGE_TEXT.boldWeight);
}

/** WCAG minimum contrast for a role at a given glyph size. */
export function requiredRatio(role, { fontPx = 16, fontWeight = 400, level = 'AA' } = {}) {
  const row = WCAG[level] || WCAG.AA;
  const spec = ROLE_TABLE[role];
  if (!spec || !spec.needs) return 0;
  if (spec.needs === 'nonText') return row.nonText;
  return isLargeText(fontPx, fontWeight) ? row.large : row.text;
}

/**
 * Map one measured painted sample to an ink role. Priority is fixed and explicit,
 * so the same measurement always gives the same role. Tag names and ARIA-style
 * signals are read as web-standard semantics, never as site class names.
 *
 * @param {object} m measurement from the scanner
 * @param {string} m.tag upper-case tag name
 * @param {string} [m.role] ARIA role attribute, if present
 * @param {boolean} [m.isLink] inside or is an <a href>
 * @param {boolean} [m.isControl] button-like, or ARIA button/checkbox/etc.
 * @param {boolean} [m.isMuted] ink is lower-contrast than the body ink on the same page
 * @param {boolean} [m.inverse] text sits on a dark surface in a light page (or vice versa)
 * @returns {string} one of INK_ROLES
 */
export function inkRoleOf(m = {}) {
  const tag = String(m.tag || '').toUpperCase();
  const aria = String(m.role || '').toLowerCase();
  if (m.isControl || CONTROL_TAG.has(tag) || aria === 'button' || aria === 'checkbox' || aria === 'radio' || aria === 'switch') {
    return 'control';
  }
  if (m.isLink || LINK_TAG.has(tag) || aria === 'link') return 'link';
  if (HEADING_TAG.test(tag) || aria === 'heading') return 'heading';
  if (m.status) return 'status';
  if (m.inverse) return 'inverse';
  if (m.isMuted) return 'muted';
  return 'body';
}

/**
 * Map a measured surface to a surface role. `accent` is any saturated, non-neutral
 * surface that is not the page or a control; `raised` sits above the page (cards,
 * panels); `inset` sits within it (code blocks, wells); `overlay` is fixed/sticky.
 *
 * @param {object} m
 * @param {boolean} [m.isPage] the largest opaque surface under the viewport
 * @param {boolean} [m.isFixed] position fixed or sticky
 * @param {boolean} [m.isInset] darker than its parent surface in a light page
 * @param {number} [m.chroma] OKLCH chroma of the surface
 * @returns {string} one of SURFACE_ROLES
 */
export function surfaceRoleOf(m = {}) {
  if (m.isPage) return 'page';
  if (m.isFixed) return 'overlay';
  if (m.chroma != null && m.chroma > 0.06 && !m.isPage) return 'accent';
  if (m.isInset) return 'inset';
  return 'raised';
}

/**
 * Score a measured (ink, surface) pair against its role's requirement.
 * @returns {{ ratio:number, required:number, pass:boolean, role:string }}
 */
export function scorePair(ratio, role, opts = {}) {
  const required = requiredRatio(role, opts);
  const r = Number.isFinite(ratio) ? ratio : 0;
  return { ratio: r, required, pass: r + 1e-9 >= required, role };
}

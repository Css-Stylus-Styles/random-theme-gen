/**
 * @file layout-resizer.js
 * Responsibility: Keyboard-accessible resizable 3-column splitters for the
 * Full Editor Tab (`editor.html`). Adapted from `builder-layout.js`.
 *
 * Public contract:
 * - Exports `initLayoutResizer(rootElement)`.
 * - Stores column widths in `--ntb-left-size` / `--ntb-right-size` CSS
 *   custom properties so sidebar collapse state keeps working.
 *
 * Design notes:
 * - Chrome only; never writes theme tokens or touches the colour engine.
 */

export function initLayoutResizer(root) {
  if (!root) return;

  const LIMITS = {
    left: { min: 280, max: 560, fallback: 368, prop: '--ntb-left-size' },
    right: { min: 260, max: 520, fallback: 310, prop: '--ntb-right-size' },
  };
  const sizes = { left: 0, right: 0 };

  function initial(side) {
    const inline = parseFloat(root.style.getPropertyValue(LIMITS[side].prop));
    if (Number.isFinite(inline) && inline > 0) return inline;
    const track = getComputedStyle(root).gridTemplateColumns.split(' ').map(parseFloat);
    const measured = side === 'left' ? track[0] : track[track.length - 1];
    return Number.isFinite(measured) && measured >= LIMITS[side].min ? measured : LIMITS[side].fallback;
  }

  function apply(side, requested) {
    const cfg = LIMITS[side];
    const other = side === 'left' ? sizes.right : sizes.left;
    const room = root.clientWidth - other - 16 - 320;
    const cap = Math.max(cfg.min, Math.min(cfg.max, room));
    const next = Math.max(cfg.min, Math.min(cap, requested));
    sizes[side] = next;
    root.style.setProperty(cfg.prop, next + 'px');
    const handle = root.querySelector(`[data-resize="${side}"]`);
    if (handle) {
      handle.setAttribute('aria-valuemin', String(cfg.min));
      handle.setAttribute('aria-valuemax', String(Math.round(cap)));
      handle.setAttribute('aria-valuenow', String(Math.round(next)));
    }
  }

  function wire(handle) {
    const side = handle.getAttribute('data-resize');
    if (!LIMITS[side]) return;

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.setAttribute('aria-busy', 'true');
      document.body.classList.add('ntb-resizing');
      const startX = e.clientX;
      const start = sizes[side];
      const move = (ev) => {
        const delta = side === 'left' ? ev.clientX - startX : startX - ev.clientX;
        apply(side, start + delta);
      };
      const stop = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', stop);
        handle.removeEventListener('pointercancel', stop);
        handle.removeAttribute('aria-busy');
        document.body.classList.remove('ntb-resizing');
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', stop);
      handle.addEventListener('pointercancel', stop);
    });

    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 48 : 16;
      const dir = side === 'left' ? 1 : -1;
      if (e.key === 'ArrowRight') apply(side, sizes[side] + step * dir);
      else if (e.key === 'ArrowLeft') apply(side, sizes[side] - step * dir);
      else if (e.key === 'Home') apply(side, LIMITS[side].fallback);
      else return;
      e.preventDefault();
    });

    handle.addEventListener('dblclick', () => apply(side, LIMITS[side].fallback));
  }

  sizes.left = initial('left');
  sizes.right = initial('right');
  root.querySelectorAll('.ntb-resizer').forEach(wire);
  apply('left', sizes.left);
  apply('right', sizes.right);
  window.addEventListener('resize', () => {
    apply('left', sizes.left);
    apply('right', sizes.right);
  });
}

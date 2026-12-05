/**
 * @file slider-controls.js
 * Responsibility: one shared controller for every Apple Liquid Glass slider in
 * the extension (`<div class="lg-slider" data-sl-wrap>` wrapping a native
 * `<input type="range">`): fill/thumb sync, numeric readout, a subtle "modified"
 * dot, and double-click-to-reset.
 *
 * Public contract:
 * - Exports `DEFAULT_EPSILON`, `sliderDefault`, `syncGlassSlider`,
 *   `markSliderModified`, `wireSliderDoubleClickReset`, `initSliderControls`.
 * - Zero engine knowledge, zero `chrome.*`: callers pass a formatter and (for
 *   programmatic resets) let the synthetic `input`/`change` events reach their own
 *   existing handlers, so a reset costs exactly one undo step like a drag.
 *
 * Invariants:
 * - Never invents a value: defaults come from `data-default` or the input's own
 *   authored `value` attribute (`input.defaultValue`).
 * - A slider at its default never shows the modified dot.
 */

/** Values within this distance of the default are treated as "not modified". */
export const DEFAULT_EPSILON = 0.002;

/** The authored default of a slider (`data-default` wins over the HTML value). */
export function sliderDefault(inputEl) {
  if (!inputEl) return null;
  const explicit = inputEl.dataset ? inputEl.dataset.default : null;
  const raw = explicit != null && explicit !== '' ? explicit : inputEl.defaultValue;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

/**
 * Sync a glass slider's fill, thumb, numeric readout and modified dot from its
 * underlying `<input type="range">` value. Safe on inputs that have no glass
 * wrapper (it just skips the visual half).
 */
export function syncGlassSlider(inputEl, defaultValue = undefined, formatFn = null) {
  if (!inputEl) return;
  const min = parseFloat(inputEl.min || '0');
  const max = parseFloat(inputEl.max === '' || inputEl.max == null ? '1' : inputEl.max);
  const val = parseFloat(inputEl.value);
  const pct = max > min && Number.isFinite(val) ? Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100)) : 0;

  const wrap = inputEl.closest ? inputEl.closest('[data-sl-wrap]') || inputEl.closest('.lg-slider') : null;
  if (wrap) {
    // `--lg-progress` is the vendor's single source of truth: the track fill is
    // `scaleX(var(--lg-progress))` and the thumb is positioned from the same
    // value. Setting `fill.style.width` or `thumb.style.left` as well applies the
    // position twice (fill ends short, thumb floats ahead of it).
    wrap.style.setProperty('--lg-progress', String(pct / 100));
    const thumb = wrap.querySelector('.lg-slider-thumb');
    if (thumb && !thumb.querySelector('.lg-thumb-face')) {
      const face = document.createElement('span');
      face.className = 'lg-thumb-face';
      thumb.appendChild(face);
    }
  }

  // Only a formatter knows the unit, so a caller without one never rewrites a
  // readout it did not format (that would turn "1.00×" into "1").
  const out = inputEl.id ? document.getElementById(inputEl.id + '-val') : null;
  if (out && typeof formatFn === 'function') out.textContent = formatFn(val);

  markSliderModified(inputEl, defaultValue == null ? sliderDefault(inputEl) : defaultValue);
}

/** Show/hide the little blue dot that marks a slider as moved off its default. */
export function markSliderModified(inputEl, defaultValue = undefined) {
  if (!inputEl) return false;
  const def = defaultValue == null ? sliderDefault(inputEl) : Number(defaultValue);
  if (!Number.isFinite(def)) return false;
  const val = parseFloat(inputEl.value);
  if (!Number.isFinite(val)) return false;
  const modified = Math.abs(val - def) > DEFAULT_EPSILON;
  const row = inputEl.closest ? inputEl.closest('.ntb-slider-row, .cs-ft-field, .cs-adj-field') : null;
  if (row) {
    row.classList.toggle('is-modified', modified);
    let dot = row.querySelector('.cs-slider-dot');
    if (modified && !dot) {
      const label = row.querySelector('label');
      if (label) {
        dot = document.createElement('span');
        dot.className = 'cs-slider-dot';
        dot.setAttribute('aria-hidden', 'true');
        dot.title = 'Changed from the default';
        label.appendChild(dot);
      }
    }
    if (dot) dot.hidden = !modified;
  }
  return modified;
}

/**
 * Double-click a slider's label (or its row) to snap that single control back to
 * its neutral value. Callbacks are optional: without them the synthetic events
 * drive whatever handler the surface already registered.
 */
export function wireSliderDoubleClickReset(inputEl, defaultValue, onInput, onCommit) {
  const row = inputEl && inputEl.closest ? inputEl.closest('.ntb-slider-row, .cs-ft-field, .cs-adj-field') : null;
  if (!inputEl || !row || row.dataset.dblResetWired) return;
  row.dataset.dblResetWired = '1';
  const def = defaultValue == null ? sliderDefault(inputEl) : Number(defaultValue);
  const apply = () => {
    if (!Number.isFinite(def)) return;
    inputEl.value = String(def);
    syncGlassSlider(inputEl, def);
    if (typeof onInput === 'function') onInput(def);
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    if (typeof onCommit === 'function') onCommit(def);
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const label = row.querySelector('label');
  if (label) {
    label.title = 'Double-click to reset to default';
    label.addEventListener('dblclick', apply);
  }
  row.addEventListener('dblclick', (e) => {
    // The label already handles its own double-click; ignore the bubbles it sends.
    if (label && label.contains(e.target)) return;
    if (e.target.closest && e.target.closest('input[type="range"]')) return;
    apply();
  });
}

/**
 * Wire every Liquid Glass slider under `root` for modified dots + double-click
 * reset, and paint each one from its current value.
 */
export function initSliderControls(root = document, formatFns = {}) {
  const scope = root && root.querySelectorAll ? root : document;
  scope.querySelectorAll('input[type="range"]').forEach((input) => {
    const def = sliderDefault(input);
    syncGlassSlider(input, def, formatFns[input.id] || null);
    wireSliderDoubleClickReset(input, def);
    input.addEventListener('input', () => markSliderModified(input, def));
    input.addEventListener('change', () => markSliderModified(input, def));
  });
}

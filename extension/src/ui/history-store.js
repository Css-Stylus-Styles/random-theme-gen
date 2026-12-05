/**
 * @file history-store.js
 * Responsibility: Immutable, deep-cloned Undo/Redo timeline with visual swatch
 * previews, gesture coalescing, and byte-exact snapshot restoration.
 *
 * Why it exists: the old studio kept a bare array of `{theme, links, locked}`
 * on `state`. Undo then re-projected the restored palette, so border cohesion /
 * contrast enforcement / generator passes ran again on the way back and subtly
 * shifted delicate Pastel lightness and chroma. It also only fingerprinted the
 * engine palette, so Fine-Tune layers and hand-picked site colours were often
 * deduped away — and snapshots shared references with live state, so a drag
 * could silently mutate a history entry.
 *
 * Invariants:
 * - Every snapshot is deep-cloned on BOTH `commit()` and `jumpTo()/undo()/redo()`,
 *   making accidental cross-snapshot mutation impossible.
 * - Fingerprinting hashes ALL visual layers (engineTokens, siteTokens,
 *   fineTuneLayers, manualOverrides, links, locked, site links/locks), so
 *   Fine-Tune and single-token edits are never falsely deduplicated.
 * - `commit()` is a no-op while a restore is in flight, so UI sync events fired
 *   by a restore can never wipe the forward (Redo) branch.
 * - Capped at `maxEntries` (default 60) with clean redo-branch truncation on new
 *   edits.
 *
 * Zero DOM, zero engine imports: this module pure state, so it is trivially
 * testable in Node and reusable by any surface.
 */

/** Deep clone that never throws on structured data. */
export function deepClone(obj) {
  if (obj == null) return obj;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(obj);
    } catch (_) {
      // Fall through to JSON clone if a non-cloneable value sneaks in.
    }
  }
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Deterministic fingerprint covering every layer that affects painted pixels.
 * Ordering is fixed by construction (keyed maps serialized as plain objects);
 * callers own key order inside those maps, which is stable for a given state
 * shape because every map is built by the same writers.
 */
export function buildVisualFingerprint(snap) {
  return JSON.stringify({
    e: snap.engineTokens || {},
    s: snap.siteTokens || {},
    f: snap.fineTuneLayers || [],
    m: snap.manualOverrides || {},
    l: snap.links || {},
    k: snap.locked || [],
    sl: snap.siteLinks || {},
    sk: snap.siteLocked || [],
    // Semantic element layer: a Link lock or solo Paragraph shuffle changes
    // painted pixels without touching a single token, so it must be part of the
    // fingerprint or those steps would be deduped away.
    r: snap.elementRules || {},
  });
}

/**
 * Extract 4 representative swatches so the footer can show a visual history
 * strip without re-projecting anything.
 */
export function extractPreviewSwatches(snap) {
  const e = snap.engineTokens || {};
  return [
    e['--app-bg'] || '#141418',
    e['--surface-1'] || '#222228',
    e['--text-primary'] || '#f5f5f7',
    e['--primary-fill'] || e['--accent-marker'] || '#0a84ff',
  ];
}

export function createHistoryStore({ maxEntries = 60, onChange } = {}) {
  let entries = [];
  let index = -1;
  let restoring = false;
  let nextId = 1;

  function notify() {
    onChange?.(getMeta());
  }

  function canUndo() {
    return index > 0;
  }

  function canRedo() {
    return index >= 0 && index < entries.length - 1;
  }

  /**
   * Initialize / reset the timeline with a clean starting snapshot. Used when
   * the studio connects to a (different) page, never on a re-render or refocus.
   */
  function reset(initialSnapshot, label = 'Starting theme') {
    const cloned = deepClone(initialSnapshot);
    entries = [
      {
        id: nextId++,
        label,
        timestamp: Date.now(),
        coalesceKey: null,
        fingerprint: buildVisualFingerprint(cloned),
        swatches: extractPreviewSwatches(cloned),
        snapshot: cloned,
      },
    ];
    index = 0;
    notify();
    return getMeta();
  }

  /**
   * Commit a new snapshot.
   * - Ignored while restoring (prevents UI sync events from wiping Redo).
   * - Skipped only if the full visual fingerprint is identical to the current
   *   entry, so nothing that changes pixels is ever dropped.
   * - Truncates any forward Redo branch cleanly.
   * - Optional `coalesceKey` lets rapid repeated taps of the same micro-action
   *   within `coalesceMs` update the tip instead of flooding history.
   */
  function commit(snapshot, label = 'Theme change', { coalesceKey = null, coalesceMs = 0 } = {}) {
    if (restoring || index < 0) return false;

    const cloned = deepClone(snapshot);
    const fingerprint = buildVisualFingerprint(cloned);
    const current = entries[index];

    if (current && current.fingerprint === fingerprint) return false;

    const now = Date.now();
    const record = {
      id: nextId++,
      label,
      timestamp: now,
      coalesceKey: coalesceKey || null,
      fingerprint,
      swatches: extractPreviewSwatches(cloned),
      snapshot: cloned,
    };

    // A fresh edit after Undo branches from the current entry.
    if (index < entries.length - 1) entries = entries.slice(0, index + 1);

    const canCoalesce =
      Boolean(coalesceKey) &&
      coalesceMs > 0 &&
      current &&
      current.coalesceKey === coalesceKey &&
      now - current.timestamp <= coalesceMs &&
      index > 0;

    if (canCoalesce) {
      entries[index] = record;
    } else {
      entries.push(record);
      if (entries.length > maxEntries) entries.shift();
      index = entries.length - 1;
    }

    notify();
    return true;
  }

  /**
   * Jump to any entry and run `applyFn(clonedSnapshot, entry)` under the
   * re-entrancy guard.
   */
  function jumpTo(targetIndex, applyFn) {
    if (targetIndex < 0 || targetIndex >= entries.length || targetIndex === index) return null;
    index = targetIndex;
    const entry = entries[index];
    const cloned = deepClone(entry.snapshot);

    restoring = true;
    try {
      applyFn?.(cloned, entry);
    } finally {
      restoring = false;
    }

    notify();
    return { snapshot: cloned, entry };
  }

  function undo(applyFn) {
    if (!canUndo()) return null;
    return jumpTo(index - 1, applyFn);
  }

  function redo(applyFn) {
    if (!canRedo()) return null;
    return jumpTo(index + 1, applyFn);
  }

  function isRestoring() {
    return restoring;
  }

  /** Lightweight metadata for the footer buttons and the Visual History popover. */
  function getMeta() {
    const current = entries[index];
    return {
      index,
      length: entries.length,
      canUndo: canUndo(),
      canRedo: canRedo(),
      current: current ? { id: current.id, label: current.label, swatches: current.swatches } : null,
      prevLabel: canUndo() ? entries[index - 1].label : null,
      nextLabel: canRedo() ? entries[index + 1].label : null,
      items: entries.map((e, i) => ({
        index: i,
        id: e.id,
        label: e.label,
        timestamp: e.timestamp,
        swatches: e.swatches,
        isCurrent: i === index,
      })),
    };
  }

  return {
    reset,
    commit,
    undo,
    redo,
    jumpTo,
    canUndo,
    canRedo,
    isRestoring,
    getMeta,
  };
}

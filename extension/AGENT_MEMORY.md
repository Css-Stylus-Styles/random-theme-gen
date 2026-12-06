# Chroma Studio — Agent Technical Memory (Keep < 100 Lines)

> **End-of-Turn Protocol (Mandatory for All Agents):**
> Whenever you fix a non-obvious bug or change a cross-module invariant, add or update **1 concise entry (max 3 lines)** below before finishing. Replace outdated entries in place—never turn this file into a chronological diary.

## Verified Invariants & Past Traps

### Color Math & Sliders
- **`applyFineTuneLayers` stats shadowing (`src/engine/fine-tune.js:applyFineTuneLayers`):** An inner `const stats` shadowed `computePaletteStats(entries)`, feeding `NaN` pivots into Contrast/Separation/Dehaze and making Chrome reject CSS. → Keep outer `paletteStats` and inner `matchStats` separate; guard every OKLCH output with finite fallbacks.
- **Accent classification parity (`src/bridge/theme-projector.js:buildFineTuneTokenMeta`, `src/engine/color-adjust.js:isAccentLikeToken`):** `Actions`, `Accent` and `Status` must all be `isAccent = true`, or `Separation` differs between All Colors and selective Fine-Tune. → Keep both lists identical.
- **Slider double-click reset (`src/ui/slider-controls.js:wireSliderDoubleClickReset`):** Reset relies on synthetic `input`/`change` reaching per-slider handlers; `history-store.js:buildVisualFingerprint` dedupes no-op steps. → Do not drop the events; programmatic syncs (`syncGlassSlider`) must not dispatch.
- **All Colors composition (`src/ui/shared-studio.js:applyAllColorsAdjust`, `applyMany`):** The base is frozen per gesture (`adjustBase`, cleared only by `resetAdjustBase`) and `applyMany` runs with `resetAdjustContext:false`, so no drift. `resetFineTune` is never passed, so `fineTuneLayers`, `manualEdits` and element rules survive a drag. Only Shuffle/Generate (`resetFineTune:true`) wipes them.
- **Creative borders (`src/ui/shared-studio.js:resolverCtx`, `src/engine/resolver.js:coerceBorderCohesion`):** Creative forces `preserveBorders`, so cohesion returns early. Full/Pastel cohesion is intentional and skipped when surface chroma ≥ 0.045. → Do not add a border guard to Full/Pastel without a reason.

### Manual Site-Token Edits
- **Single source of truth (`src/ui/shared-studio.js:liveTokenEdit`, `projectionMeta`, `captureFullSnapshot`):** Picks live ONLY in `state.manualEdits`. The projector reads them via `projectionMeta()`, Undo/Redo snapshot them as `manualOverrides`, and Save writes them to the draft. → Never write picks to `state.siteMeta.manualOverrides`; that key is legacy, cleared on save/restore, and read only for one-time migration (`~3297`).
- **Shuffle clears picks (`src/ui/shared-studio.js:applyMany`):** `resetFineTune` sets `manualEdits = {}` before projection, so Undo restores the previous picks in the same snapshot. → Keep the wipe before `projectAndStreamToTab`.

### Reading Contrast Parity (`src/engine/contrast-harmony.js`)
- **Const reassignment (`src/bridge/theme-projector.js:siteTokens`):** Parity step 6.5 reassigns `siteTokens`, so it must be `let`; a `const` throws `Assignment to constant variable` at runtime. → Re-check reassigned bindings after any projection edit.
- **Serialization drift:** `serializeTokenColor` rounds to 3 decimals, so a chroma measured at 0.16279 emits 0.163 and can leave the band. → Solver returns the `gamutSafeCss` 3-decimal value it measured; never clamp chroma after solving.
- **Button and fill safety:** Link harmonization must skip tokens bound to fills or `button`/`.btn` selectors (`isSurfaceProtectedToken`). → Keep that check before any band clamp.

### Content Scripts & Performance
- **Hot-path 60fps drag rule (`src/content/injector.js`, `src/ui/shared-studio.js:sendFineTuneFrame`):** Drag frames send ONLY `{ siteTokens, isDragFrame: true }`. → Never call `adoptShadowRoots(document.documentElement)`, `verifyAndForceStubbornTokens()`, `classifyAllSiteTokens()` or full token-list `innerHTML` rebuilds inside a drag frame.
- **Extension reload crash (`src/content/injector.js`, `src/content/content-main.js`):** `chrome.storage.local.get()` throws synchronously after an extension reload on open tabs. → Guard with `chrome?.runtime?.id` + `try/catch`; disconnect observers/timers on invalidation.
- **Observer self-triggering (`src/content/injector.js`, `src/content/content-main.js`):** Observers must ignore `#chroma-studio-override`, `#chroma-studio-bindings`, `#chroma-studio-element-rules`, `#chroma-inspector-host`, `#chroma-eyedropper-host`, and must not watch `style` attribute mutations. → Keep those IDs in the ignore list.

### Storage & Undo
- **Zero-overwrite Storage v2 (`src/shared/storage.js`, `src/shared/scopes.js`, `src/content/injector.js`):** `themesById` and `activeByScope` are decoupled; `injector.js` mirrors v2 lookup at `document_start`. → Do not merge them into one record.
- **Verbatim Undo (`src/ui/history-store.js`, `src/ui/shared-studio.js:restoreFullSnapshot`):** Undo/Redo restores the full snapshot and streams exact `siteTokens`, skipping contrast/cohesion passes. → Do not re-run projection passes on restore.

## Local Verification Command
- Run `node extension/test/verify-sliders.mjs` after any change to `src/engine/` or `src/bridge/`.

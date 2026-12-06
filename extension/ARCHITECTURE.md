# Chroma Studio Architecture

## System Overview

```text
Popup (popup.html) ──┐
Side Panel (sidepanel.html) ──┼──► shared-studio.js ──► engine/ (17-role OKLCH)
Full Editor (editor.html) ──┘          │                    │
                                       ▼                    ▼
                                 bridge/ (auto-mapper + theme-projector)
                                       │
                        chrome.tabs.sendMessage (RAF 60fps)
                                       ▼
Webpage Tab:
  - injector.js (document_start: :root + selector !important + Shadow DOM CSSStyleSheet)
  - scanner.js  (document_idle: stylesheets + worker CDN fetch + Shadow DOM + SPA observer)
  - inspector.js (Shadow DOM hover HUD + token usage map)
  - content-main.js (coordinator)
                                       ▲
                                       │ chrome.runtime.sendMessage
                                       ▼
                        service-worker.js (CORS-free CDN CSS fetch, badge, theme projection)
```

## Key Invariants

1. **Engine Isolation (`src/engine/`):** The 17-role OKLCH engine (`presets.js`, `color-math.js`, `generator.js`, `tuner.js`, `resolver.js`) has zero DOM/Chrome dependencies and remains pure.
2. **Two-Layer Bridge (`src/bridge/`):** `auto-mapper.js` classifies `N` site variables into 6 core categories; `theme-projector.js` maps the 17 engine roles onto `N` site variables via piecewise lightness ramp interpolation, preserving original alpha and channel formats (`color`, `rgb-channels`, `hsl-channels`).
3. **Strict Light/Dark Separation:** `resolveThemeForUrl()` in `src/shared/scopes.js` and `injector.js` strictly matches `mode === siteMode` (`light` vs `dark`).
4. **Scope Precedence:** `path` > `subdomain` > `domain` > `global`.
5. **Single Write Seam:** All studio theme writes flow through `applyToken` / `applyMany` in `shared-studio.js`, guaranteeing link resolution, border cohesion, lock protection, WCAG contrast enforcement, and 50-step deduped undo/redo.
6. **Zero-Build MV3:** Extension UI pages and the service worker use native ES modules; content scripts are classic ordered IIFEs sharing the `MSG` string protocol defined in `src/shared/protocol.js`.
- See AGENT_MEMORY.md for verified invariants, past bug traps, and the end-of-turn update rule.

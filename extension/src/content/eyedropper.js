/**
 * @file eyedropper.js
 * Responsibility: A true viewport PIXEL eyedropper. The background captures the
 * visible tab with `chrome.tabs.captureVisibleTab`, hands the PNG here, and this
 * script mounts a full-viewport crosshair overlay with a magnified loupe so the
 * user can sample the exact rendered pixel under the cursor.
 *
 * Public contract:
 * - Exposes `window.__ChromaEyedropper`:
 *   - `start(dataUrl)` -> boolean (false if the image could not be decoded)
 *   - `cancel()`
 *   - `isActive()`
 *
 * Design notes:
 * - This is deliberately NOT the Element Inspector. `__ChromaInspector` reads DOM
 *   variables and computed styles; this reads pixels, so it works on canvases,
 *   gradients, images, `background-blend-mode`, vendor CSS and cross-origin
 *   iframes' rendered output alike. The two tools never call each other.
 * - The captured bitmap is viewport-sized in DEVICE pixels, so `clientX/clientY`
 *   are mapped through `image.width / window.innerWidth` (not `devicePixelRatio`)
 *   which stays correct under browser zoom.
 * - Everything lives in a shadow root on `#chroma-eyedropper-host`, so no page
 *   stylesheet, `!important` override or scanner pass can reach it. Styles use a
 *   constructable stylesheet rather than an inline element: page CSP cannot block
 *   it and no inline script or handler is ever created (MV3-safe).
 * - Sampling happens on pointerdown (like Photoshop), never on pointerup, so a
 *   drag cannot accidentally report a different pixel than the one previewed.
 */

(function () {
  'use strict';

  if (window.__ChromaEyedropper) return;

  const HOST_ID = 'chroma-eyedropper-host';
  // Mirrors MSG.* in src/shared/protocol.js (content scripts cannot import it).
  const MSG_START = 'UI_START_EYEDROPPER';
  const MSG_CANCEL = 'UI_CANCEL_EYEDROPPER';
  const MSG_PICKED = 'CS_EYEDROPPER_COLOR_PICKED';
  const MSG_CLOSED = 'CS_EYEDROPPER_CLOSED';

  // 11 source pixels at exactly 10 CSS px each: integer cells, so the grid reads
  // as crisp squares instead of blurring across fractional boundaries.
  const GRID = 11;
  const CELL = 10;
  const LOUPE = GRID * CELL;

  const CSS = `
    /* Positioned in :host rather than an inline style attribute, which a strict
       page CSP (style-src without 'unsafe-inline') would refuse. */
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      margin: 0;
      padding: 0;
      border: 0;
      z-index: 2147483647;
    }
    .root {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      cursor: crosshair;
      pointer-events: auto;
      overflow: hidden;
      contain: layout paint;
      font: 500 11px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .loupe {
      position: absolute;
      top: 0;
      left: 0;
      width: ${LOUPE}px;
      height: ${LOUPE}px;
      margin: -${LOUPE / 2}px 0 0 -${LOUPE / 2}px;
      border-radius: 50%;
      background: #101014;
      box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.22),
        0 14px 38px rgba(0, 0, 0, 0.55),
        0 2px 8px rgba(0, 0, 0, 0.4),
        inset 0 0 0 1px rgba(0, 0, 0, 0.6);
      transform: translate3d(0, 0, 0);
      will-change: transform;
      pointer-events: none;
      overflow: hidden;
    }
    .loupe canvas {
      display: block;
      width: ${LOUPE}px;
      height: ${LOUPE}px;
      image-rendering: pixelated;
      border-radius: 50%;
    }
    .crosshair {
      position: absolute;
      top: 50%;
      left: 50%;
      width: ${CELL}px;
      height: ${CELL}px;
      margin: -${CELL / 2}px 0 0 -${CELL / 2}px;
      box-shadow: 0 0 0 1.5px #fff, 0 0 0 2.5px rgba(0, 0, 0, 0.65);
      border-radius: 1px;
      pointer-events: none;
    }
    .pill {
      position: absolute;
      top: 0;
      left: 0;
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 6px 10px 6px 6px;
      border-radius: 999px;
      background: rgba(18, 18, 22, 0.72);
      -webkit-backdrop-filter: blur(18px) saturate(180%);
      backdrop-filter: blur(18px) saturate(180%);
      box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.16),
        0 10px 26px rgba(0, 0, 0, 0.45);
      color: #f5f5f7;
      white-space: nowrap;
      transform: translate3d(0, 0, 0);
      will-change: transform;
      pointer-events: none;
    }
    .swatch {
      width: 22px;
      height: 22px;
      border-radius: 7px;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35);
      flex: 0 0 auto;
    }
    .meta { display: flex; flex-direction: column; gap: 2px; }
    .hex {
      font: 600 11px/1.1 ui-monospace, SFMono-Regular, Menlo, monospace;
      letter-spacing: 0.02em;
    }
    .oklch {
      font: 400 9px/1.1 ui-monospace, SFMono-Regular, Menlo, monospace;
      color: rgba(245, 245, 247, 0.62);
      letter-spacing: 0.01em;
    }
    .hint {
      position: absolute;
      left: 50%;
      bottom: 22px;
      transform: translateX(-50%);
      padding: 7px 14px;
      border-radius: 999px;
      background: rgba(18, 18, 22, 0.72);
      -webkit-backdrop-filter: blur(18px) saturate(180%);
      backdrop-filter: blur(18px) saturate(180%);
      box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14), 0 10px 26px rgba(0, 0, 0, 0.4);
      color: rgba(245, 245, 247, 0.9);
      font-size: 11px;
      pointer-events: none;
    }
    .hint b { color: #fff; font-weight: 600; }
  `;

  let hostEl = null;
  let shadow = null;
  let rootEl = null;
  let loupeEl = null;
  let gridCanvas = null;
  let gridCtx = null;
  let pillEl = null;
  let hexEl = null;
  let oklchEl = null;
  let swatchEl = null;
  let sourceCanvas = null;
  let sourceCtx = null;
  let active = false;
  let rafId = 0;
  let pending = null;
  let scaleX = 1;
  let scaleY = 1;
  let imgW = 0;
  let imgH = 0;
  const listeners = [];

  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    listeners.push(() => target.removeEventListener(type, fn, opts));
  }

  function srgbToLinear(v) {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  /** sRGB bytes -> OKLCH, matching `oklchToHex`'s conventions in color-math.js. */
  function rgbToOklch(r, g, b) {
    const lr = srgbToLinear(r);
    const lg = srgbToLinear(g);
    const lb = srgbToLinear(b);
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const c = Math.hypot(A, B);
    let h = (Math.atan2(B, A) * 180) / Math.PI;
    if (h < 0) h += 360;
    return { l: L, c, h, a: 1 };
  }

  function hexOf(r, g, b) {
    const to = (v) => v.toString(16).padStart(2, '0');
    return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
  }

  function oklchText(ok) {
    return `oklch(${ok.l.toFixed(2)} ${ok.c.toFixed(3)} ${Math.round(ok.h)})`;
  }

  function buildOverlay() {
    hostEl = document.getElementById(HOST_ID);
    if (!hostEl) {
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      hostEl.setAttribute('data-chroma-studio', 'eyedropper');
      document.documentElement.appendChild(hostEl);
    }
    shadow = hostEl.shadowRoot || hostEl.attachShadow({ mode: 'open' });
    shadow.textContent = '';
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch (_) {
      // Older engines: a style element is equivalent here (no script involved).
      const styleEl = document.createElement('style');
      styleEl.textContent = CSS;
      shadow.appendChild(styleEl);
    }

    rootEl = document.createElement('div');
    rootEl.className = 'root';

    loupeEl = document.createElement('div');
    loupeEl.className = 'loupe';
    gridCanvas = document.createElement('canvas');
    gridCanvas.width = LOUPE;
    gridCanvas.height = LOUPE;
    gridCtx = gridCanvas.getContext('2d', { willReadFrequently: true });
    gridCtx.imageSmoothingEnabled = false;
    const crosshair = document.createElement('div');
    crosshair.className = 'crosshair';
    loupeEl.append(gridCanvas, crosshair);

    pillEl = document.createElement('div');
    pillEl.className = 'pill';
    swatchEl = document.createElement('span');
    swatchEl.className = 'swatch';
    const meta = document.createElement('span');
    meta.className = 'meta';
    hexEl = document.createElement('span');
    hexEl.className = 'hex';
    oklchEl = document.createElement('span');
    oklchEl.className = 'oklch';
    meta.append(hexEl, oklchEl);
    pillEl.append(swatchEl, meta);

    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.append(document.createTextNode('Click to sample · '));
    const esc = document.createElement('b');
    esc.textContent = 'Esc';
    hint.append(esc, document.createTextNode(' to cancel'));

    rootEl.append(loupeEl, pillEl, hint);
    shadow.appendChild(rootEl);
  }

  function teardown() {
    active = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    pending = null;
    while (listeners.length) {
      const off = listeners.pop();
      try {
        off();
      } catch (_) {}
    }
    if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl);
    hostEl = null;
    shadow = null;
    rootEl = null;
    loupeEl = null;
    gridCanvas = null;
    gridCtx = null;
    pillEl = null;
    hexEl = null;
    oklchEl = null;
    swatchEl = null;
    sourceCanvas = null;
    sourceCtx = null;
  }

  function cancel() {
    if (!active) return;
    teardown();
    try {
      chrome.runtime.sendMessage({ type: MSG_CLOSED }).catch(() => {});
    } catch (_) {}
  }

  function finish(r, g, b) {
    const hex = hexOf(r, g, b);
    const oklch = rgbToOklch(r, g, b);
    teardown();
    try {
      chrome.runtime
        .sendMessage({ type: MSG_PICKED, hex, oklch })
        .catch(() => {});
    } catch (_) {}
  }

  /** Viewport CSS coordinates -> the exact source pixel, clamped to the bitmap. */
  function pixelAt(clientX, clientY) {
    const x = Math.min(imgW - 1, Math.max(0, Math.round(clientX * scaleX)));
    const y = Math.min(imgH - 1, Math.max(0, Math.round(clientY * scaleY)));
    return { x, y };
  }

  function paint() {
    rafId = 0;
    if (!active || !pending || !gridCtx || !sourceCanvas) return;
    const { clientX, clientY } = pending;
    const { x, y } = pixelAt(clientX, clientY);

    // 11x11 around the sampled pixel, scaled up with smoothing off: the loupe
    // shows the actual rendered pixels, not an interpolated guess.
    const half = Math.floor(GRID / 2);
    gridCtx.imageSmoothingEnabled = false;
    gridCtx.clearRect(0, 0, LOUPE, LOUPE);
    gridCtx.drawImage(
      sourceCanvas,
      x - half,
      y - half,
      GRID,
      GRID,
      0,
      0,
      LOUPE,
      LOUPE,
    );

    let r = 0;
    let g = 0;
    let b = 0;
    const data = sourceCtx.getImageData(x, y, 1, 1).data;
    r = data[0];
    g = data[1];
    b = data[2];
    const hex = hexOf(r, g, b);
    const ok = rgbToOklch(r, g, b);
    hexEl.textContent = hex;
    oklchEl.textContent = oklchText(ok);
    swatchEl.style.background = hex;

    // Keep the loupe beside the cursor and flip it away from the viewport edges,
    // so the pixel being sampled is never hidden by the glass.
    const pad = 18;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const flipX = clientX > w - (LOUPE / 2 + pad + 8);
    const flipY = clientY < LOUPE / 2 + 12;
    const lx = clientX + (flipX ? -1 : 1) * (LOUPE / 2 + pad);
    const ly = clientY + (flipY ? 1 : -1) * (LOUPE / 2 + pad);
    loupeEl.style.transform = `translate3d(${Math.round(lx)}px, ${Math.round(ly)}px, 0)`;
    const px = clientX + pad;
    const py = clientY + pad;
    pillEl.style.transform = `translate3d(${Math.round(Math.min(px, w - 150))}px, ${Math.round(
      Math.min(py, h - 46),
    )}px, 0)`;
  }

  function schedulePaint(e) {
    pending = { clientX: e.clientX, clientY: e.clientY };
    if (!rafId) rafId = requestAnimationFrame(paint);
  }

  function start(dataUrl) {
    if (active) cancel();
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return false;
    buildOverlay();

    const img = new Image();
    img.decoding = 'sync';
    img.src = dataUrl;
    if (!img.complete || !img.naturalWidth) {
      // The decode is asynchronous the first time; wait for it before mounting.
      img.addEventListener('load', () => mount(img), { once: true });
      img.addEventListener('error', () => teardown(), { once: true });
      return true;
    }
    mount(img);
    return true;
  }

  function mount(img) {
    imgW = img.naturalWidth || img.width;
    imgH = img.naturalHeight || img.height;
    if (!imgW || !imgH) {
      teardown();
      return;
    }
    sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = imgW;
    sourceCanvas.height = imgH;
    sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    sourceCtx.drawImage(img, 0, 0);
    // Map CSS viewport coordinates onto the captured bitmap; this also absorbs
    // browser zoom, where innerWidth shrinks while the bitmap stays physical.
    scaleX = imgW / Math.max(1, window.innerWidth);
    scaleY = imgH / Math.max(1, window.innerHeight);

    active = true;
    on(window, 'keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    }, true);
    on(window, 'blur', () => cancel());
    on(rootEl, 'pointermove', schedulePaint);
    on(rootEl, 'pointerdown', (e) => {
      if (e.button === 2) {
        e.preventDefault();
        cancel();
        return;
      }
      if (e.button !== 0) return;
      e.preventDefault();
      const { x, y } = pixelAt(e.clientX, e.clientY);
      const data = sourceCtx.getImageData(x, y, 1, 1).data;
      finish(data[0], data[1], data[2]);
    });
    on(rootEl, 'contextmenu', (e) => {
      e.preventDefault();
      cancel();
    });
    // A wheel scroll would desynchronise the captured bitmap from the page, so
    // the overlay owns the wheel and swallows it while active.
    on(rootEl, 'wheel', (e) => e.preventDefault(), { passive: false });

    // Prime the loupe at the centre of the viewport so it is visible immediately.
    schedulePaint({ clientX: window.innerWidth / 2, clientY: window.innerHeight / 3 });
  }

  window.__ChromaEyedropper = {
    start,
    cancel,
    isActive: () => active,
  };

  // The studio asks for a loupe by message, so it never has to poke at page
  // globals (and works even when the page's own script wrapped them).
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;
    if (message.type === MSG_START) {
      sendResponse({ ok: start(message.dataUrl) });
      return false;
    }
    if (message.type === MSG_CANCEL) {
      cancel();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
})();

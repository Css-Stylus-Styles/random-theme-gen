// Liquid Glass — bundled classic script (generated from glass/*.js).
// Loading it as a plain script keeps the behaviour working from file://.
var LG = {};

(function () {
// ---- spring.js
const moving = new Set();
let frame = 0;
let last = 0;

function advance(s, dt) {
  const x = s.value - s.target;
  const v = s.velocity;
  const half = s.damping / 2;
  const discriminant = half * half - s.stiffness;

  if (Math.abs(discriminant) < 1e-4) {
    const decay = Math.exp(-half * dt);
    const b = v + half * x;
    s.value = s.target + decay * (x + b * dt);
    s.velocity = decay * (v - half * b * dt);
  } else if (discriminant > 0) {
    const root = Math.sqrt(discriminant);
    const r1 = -half + root;
    const r2 = -half - root;
    const a = (v - r2 * x) / (r1 - r2);
    const b = x - a;
    s.value = s.target + a * Math.exp(r1 * dt) + b * Math.exp(r2 * dt);
    s.velocity = a * r1 * Math.exp(r1 * dt) + b * r2 * Math.exp(r2 * dt);
  } else {
    const omega = Math.sqrt(-discriminant);
    const decay = Math.exp(-half * dt);
    const cos = Math.cos(omega * dt);
    const sin = Math.sin(omega * dt);
    s.value = s.target + decay * (x * cos + ((v + half * x) / omega) * sin);
    s.velocity = decay * (v * cos - ((half * v + s.stiffness * x) / omega) * sin);
  }
}

function tick(time) {
  frame = 0;
  const dt = Math.min(0.1, Math.max(0, (time - last) / 1000));
  last = time;
  for (const s of moving) {
    advance(s, dt);
    if (Math.abs(s.value - s.target) < 1e-4 && Math.abs(s.velocity) < 1e-3) {
      s.value = s.target;
      s.velocity = 0;
      moving.delete(s);
    }
    s.paint(s.value);
  }
  if (moving.size) frame = requestAnimationFrame(tick);
}

function prefersReducedMotion() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function createSpring(
  value,
  stiffness,
  damping,
  paint,
) {
  const s = { value, target: value, velocity: 0, stiffness, damping, paint };
  return {
    paint: () => paint(s.value),
    set(target, instant = false) {
      s.target = target;
      if (instant || document.hidden || prefersReducedMotion()) {
        s.value = target;
        s.velocity = 0;
        moving.delete(s);
        paint(target);
        return;
      }
      moving.add(s);
      if (!frame) {
        // Measure from the start of the current frame, so the next one
        // already shows a frame's worth of motion.
        last = Number(document.timeline?.currentTime ?? performance.now());
        frame = requestAnimationFrame(tick);
      }
    },
    tune(nextStiffness, nextDamping) {
      s.stiffness = nextStiffness;
      s.damping = nextDamping;
    },
    stop: () => {
      moving.delete(s);
    },
  };
}

LG['spring'] = { createSpring, prefersReducedMotion };
})();

(function () {
// ---- hold.js
/**
 * How long a touch rests on a control before it belongs to the control rather
 * than the page, as with UIScrollView's delay before its controls take a
 * touch. A quick swipe that starts on a control still scrolls the page; a
 * press held this long, or a drag already under way, keeps the touch.
 */
const HOLD = 150;

const held = (at, moved) => moved || performance.now() - at >= HOLD;

LG['hold'] = { HOLD, held };
})();

(function () {
// ---- cx.js
function cx(...names) {
  return names.filter(Boolean).join(" ");
}

LG['cx'] = { cx };
})();

(function () {
// ---- press.js
const { createSpring } = LG['spring'];
// A mouse press stays subtle.
const POINTER = { grow: 6, press: [417.6, 29.2], release: [230, 23.7] };
// A finger gets the iOS 26 glass button: it grows until its longer side is
// about 15pt bigger, and bounces back past its resting size on release.
const TOUCH = { grow: 15, press: [515, 27.3], release: [250, 11.8] };

/** Presses like a glass button: it swells, follows the drag, and springs back. */
function enhancePress(element) {
  const value = [1, 1, 0, 0];
  const paint = () => {
    element.style.scale = `${value[0]} ${value[1]}`;
    element.style.translate = `${value[2]}px ${value[3]}px`;
  };
  const springs = value.map((initial, index) =>
    createSpring(initial, ...POINTER.release, (next) => {
      value[index] = next;
      paint();
    }),
  );

  let pointer = null;

  const target = (next, [stiffness, damping]) => {
    springs.forEach((spring, index) => {
      spring.tune(stiffness, damping);
      spring.set(next[index] ?? 0);
    });
  };

  const track = (event) => {
    if (!pointer) return;
    const { box, feel } = pointer;
    element.style.setProperty("--lg-x", `${((event.clientX - box.left) / box.width) * 100}%`);
    element.style.setProperty("--lg-y", `${((event.clientY - box.top) / box.height) * 100}%`);

    const { width, height } = box;
    const base = 1 + feel.grow / Math.max(width, height);
    const aspect = width / height;
    const dx = (event.clientX - pointer.x) / aspect;
    const dy = event.clientY - pointer.y;
    const length = Math.hypot(dx, dy);
    if (!length) return target([base, base, 0, 0], feel.press);

    const nx = dx / length;
    const ny = dy / length;
    const rubber = 1 - 1 / (1 + length / height / (5 * aspect));
    const stretch = 1 + (6 / height) * rubber * Math.abs(Math.abs(nx) - Math.abs(ny));
    const horizontal = Math.abs(nx) > Math.abs(ny);
    target(
      [
        base * (horizontal ? stretch : 1 / stretch),
        base * (horizontal ? 1 / stretch : stretch),
        nx * 8 * rubber,
        ny * 8 * rubber,
      ],
      feel.press,
    );
  };

  const move = (event) => {
    if (event.pointerId === pointer?.id) track(event);
  };

  const end = (event) => {
    if (event && event.pointerId !== pointer?.id) return;
    const feel = pointer?.feel ?? POINTER;
    pointer = null;
    delete element.dataset.pressed;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    target([1, 1, 0, 0], feel.release);
  };

  const down = (event) => {
    if (!event.isPrimary || event.button !== 0 || pointer || element.matches(":disabled")) return;
    pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      box: element.getBoundingClientRect(),
      feel: event.pointerType === "mouse" ? POINTER : TOUCH,
    };
    // The tint lands at once; the motion rides the springs.
    element.dataset.pressed = "";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    track(event);
  };

  const reset = () => end();

  element.addEventListener("pointerdown", down);
  window.addEventListener("blur", reset);
  return () => {
    end();
    springs.forEach((spring) => spring.stop());
    element.removeEventListener("pointerdown", down);
    window.removeEventListener("blur", reset);
    delete element.dataset.pressed;
    element.style.removeProperty("scale");
    element.style.removeProperty("translate");
  };
}

LG['press'] = { enhancePress };
})();

(function () {
// ---- refraction.js
// Refraction model: https://kube.io/blog/liquid-glass-css-svg/

const SVG = "http://www.w3.org/2000/svg";

const lenses = new Map();
let defs;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function svg(name, attributes) {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function container() {
  if (defs?.isConnected) return defs;
  const root = svg("svg", { width: 0, height: 0, "aria-hidden": "true" });
  root.style.cssText = "position:absolute;pointer-events:none";
  defs = svg("defs", {}) ;
  root.append(defs);
  document.body.append(root);
  return defs;
}

function profile(bezel, thickness) {
  const samples = new Float32Array(128);
  let maximum = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = Math.max(0.001, i / (samples.length - 1));
    const surface = (1 - (1 - t) ** 4) ** 0.25;
    const incident = Math.atan((1 - t) ** 3 / surface ** 3);
    const refracted = Math.asin(Math.sin(incident) / 1.5);
    samples[i] = Math.tan(incident - refracted) * (thickness + surface * bezel);
    maximum = Math.max(maximum, samples[i]);
  }
  return { samples, maximum };
}

function maps(width, height, radius, selection, shape) {
  const density = Math.min(devicePixelRatio || 1, 2);
  const bezel = shape.bezel ?? clamp(Math.min(width, height) * 0.12, 4, 10);
  const thickness = shape.thickness ?? clamp(Math.min(width, height) * 0.2, 8, 24);
  const { samples, maximum } = profile(bezel, thickness);

  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * density);
  canvas.height = Math.ceil(height * density);
  const context = canvas.getContext("2d") ;
  const field = context.createImageData(canvas.width, canvas.height);
  const shine = context.createImageData(canvas.width, canvas.height);
  const magnify = shape.zoom > 1 ? context.createImageData(canvas.width, canvas.height) : undefined;
  const reach = Math.max(width, height) / 2;
  const direction = selection ? 1 : -1;

  // Past this distance from the edge both gaussians in the highlight are
  // already zero to the nearest byte, so they don't have to be evaluated.
  const band = bezel * 2.5;
  const inner = radius - band;

  // Hoisted out of the loop: canvas.width and ImageData.data are DOM getters,
  // and re-reading them per pixel was the bulk of the bake time.
  const columns = canvas.width;
  const rows = canvas.height;
  const fieldData = field.data;
  const shineData = shine.data;
  const magnifyData = magnify ? magnify.data : undefined;
  const halfWidth = width / 2 - radius;
  const halfHeight = height / 2 - radius;
  const lastSample = samples.length - 1;

  // The interior of the face neither bends the backdrop nor catches light, so
  // both maps start out at its flat value and only a bezel around the rim is
  // computed. Running the trig over the whole field made a single lens cost a
  // couple of hundred milliseconds, which stalled every morph that pre-bakes
  // one.
  const fieldFill = new Uint32Array(1);
  new Uint8Array(fieldFill.buffer).set([128, 128, 128, 255]);
  const shineFill = new Uint32Array(1);
  new Uint8Array(shineFill.buffer).set([255, 255, 255, 0]);
  new Uint32Array(fieldData.buffer).fill(fieldFill[0]);
  new Uint32Array(shineData.buffer).fill(shineFill[0]);

  const xLimit = halfWidth + inner;
  const leftEnd = Math.ceil(((width / 2 - xLimit) * columns) / width - 0.5) - 1;
  const rightStart = Math.floor(((width / 2 + xLimit) * columns) / width - 0.5) + 1;

  for (let y = 0; y < rows; y++) {
    const py = ((y + 0.5) * height) / rows - height / 2;
    const qy = Math.abs(py) - halfHeight;
    const rowStart = y * columns * 4;
    // Rows crossing the top or bottom bezel are walked end to end; the rest
    // only touch the two bands down the sides. Selection lenses ramp colour
    // across the whole face and a magnified one carries a gradient over all of
    // it, so those always walk every pixel.
    const wholeRow = selection || magnifyData !== undefined || qy > inner;
    for (let x = 0; x < columns; x++) {
      if (!wholeRow && x > leftEnd && x < rightStart) {
        if (rightStart >= columns) break;
        x = rightStart - 1;
        continue;
      }
      const px = ((x + 0.5) * width) / columns - width / 2;
      const qx = Math.abs(px) - halfWidth;
      const i = rowStart + x * 4;
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const length = Math.hypot(ox, oy);
      const distance = radius - (length + Math.min(Math.max(qx, qy), 0));
      const nx = length > 0 ? (ox / length) * Math.sign(px) : qx > qy ? Math.sign(px) : 0;
      const ny = length > 0 ? (oy / length) * Math.sign(py) : qx > qy ? 0 : Math.sign(py);

      let shift = 0;
      if (distance >= 0 && distance < bezel) {
        const sample = (distance / bezel) * lastSample;
        const lower = Math.floor(sample);
        const a = samples[lower];
        const b = samples[Math.min(lower + 1, lastSample)];
        shift = a + (b - a) * (sample - lower);
      }

      fieldData[i] = shift ? Math.round(127.5 + ((direction * nx * shift) / maximum) * 127.5) : 128;
      fieldData[i + 1] = shift ? Math.round(127.5 + ((direction * ny * shift) / maximum) * 127.5) : 128;
      fieldData[i + 2] = 128;
      fieldData[i + 3] = 255;

      const light = -(nx + ny) * Math.SQRT1_2;
      const glint = Math.max(light, 0) ** 3;
      const reflected = Math.max(-light, 0) ** 3;
      shineData[i] = shineData[i + 1] = shineData[i + 2] = 255;

      let alpha = 0;
      if (distance >= 0 && selection) {
        // Keep the same three highlight bands without allocating an array and
        // running map/spread for every pixel in the displacement image.
        const redBand = Math.exp(-(((distance - 0.18) / 0.22) ** 2));
        const greenBand = Math.exp(-(((distance - 0.42) / 0.22) ** 2));
        const blueBand = Math.exp(-(((distance - 0.66) / 0.22) ** 2));
        const peak = Math.max(redBand, greenBand, blueBand);
        alpha = peak * (0.06 + 0.8 * glint + 0.35 * reflected) * 0.85;
        shineData[i] = Math.round(255 * (0.65 + 0.35 * (peak ? redBand / peak : 0)));
        shineData[i + 1] = Math.round(255 * (0.65 + 0.35 * (peak ? greenBand / peak : 0)));
        shineData[i + 2] = Math.round(255 * (0.65 + 0.35 * (peak ? blueBand / peak : 0)));
      } else if (distance >= 0 && distance < band) {
        const rim = Math.exp(-(((distance - 0.4) / 0.38) ** 2));
        const bloom = Math.exp(-((distance / (bezel * 0.22)) ** 2));
        alpha = rim * (0.045 + 0.52 * glint + 0.2 * reflected) + bloom * 0.02 * glint;
      }
      shineData[i + 3] = Math.round(clamp(alpha, 0, 1) * 255);

      // A linear field: each point samples from closer to the centre, which
      // enlarges the whole face evenly.
      if (magnifyData) {
        magnifyData[i] = Math.round(127.5 - (px / reach) * 127.5);
        magnifyData[i + 1] = Math.round(127.5 - (py / reach) * 127.5);
        magnifyData[i + 2] = 128;
        magnifyData[i + 3] = 255;
      }
    }
  }

  context.putImageData(field, 0, 0);
  const displacement = canvas.toDataURL();
  context.putImageData(shine, 0, 0);
  const highlight = canvas.toDataURL();
  let zoom;
  if (magnify) {
    context.putImageData(magnify, 0, 0);
    zoom = { map: canvas.toDataURL(), scale: 2 * reach * (1 - 1 / shape.zoom) };
  }
  return { displacement, highlight, zoom, scale: maximum * 2 * shape.level };
}

// The filter only bends the rim. Blur and the rim highlight are applied in CSS,
// which Chromium positions correctly when it repaints part of the glass.
function lens(width, height, radius, selection, shape, cachedOnly = false) {
  const key = Object.values({ width, height, radius, selection, ...shape }).join("-");
  const cached = lenses.get(key);
  if (cached) return cached;
  // A caller that wants the material from its first frame — a morph about to
  // start — must not pay for a miss: baking one costs a frame's worth of work
  // and would delay the animation instead of decorating it.
  if (cachedOnly) return undefined;

  const { displacement, highlight, zoom, scale } = maps(width, height, radius, selection, shape);
  const id = `glisse-${lenses.size}`;
  const box = { x: 0, y: 0, width, height };
  const filter = svg("filter", {
    id,
    ...box,
    filterUnits: "userSpaceOnUse",
    primitiveUnits: "userSpaceOnUse",
    "color-interpolation-filters": "sRGB",
  });

  filter.append(svg("feImage", { href: displacement, ...box, preserveAspectRatio: "none", result: "field" }));

  if (selection) {
    const channels = [
      ["r", 1.035, "1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"],
      ["g", 1, "0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0"],
      ["b", 0.965, "0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0"],
    ];
    for (const [name, factor, values] of channels) {
      filter.append(
        svg("feDisplacementMap", {
          in: "SourceGraphic",
          in2: "field",
          scale: scale * factor,
          xChannelSelector: "R",
          yChannelSelector: "G",
          result: `${name}-ray`,
        }),
        svg("feColorMatrix", { in: `${name}-ray`, type: "matrix", values, result: name }),
      );
    }
    filter.append(
      svg("feComposite", { in: "r", in2: "g", operator: "arithmetic", k2: 1, k3: 1, result: "rg" }),
      svg("feComposite", { in: "rg", in2: "b", operator: "arithmetic", k2: 1, k3: 1 }),
    );
  } else {
    if (zoom) {
      filter.append(
        svg("feImage", { href: zoom.map, ...box, preserveAspectRatio: "none", result: "zoom" }),
        svg("feDisplacementMap", {
          in: "SourceGraphic",
          in2: "zoom",
          scale: zoom.scale,
          xChannelSelector: "R",
          yChannelSelector: "G",
          result: "magnified",
        }),
      );
    }
    filter.append(
      svg("feDisplacementMap", {
        in: zoom ? "magnified" : "SourceGraphic",
        in2: "field",
        scale,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: "bent",
      }),
      // The displacement samples the nearest pixel, which leaves stair-steps
      // where the rim bends hardest; a sub-pixel blur smooths them.
      svg("feGaussianBlur", { in: "bent", stdDeviation: 0.4, result: "displaced" }),
      svg("feColorMatrix", { in: "displaced", type: "saturate", values: 1.5, result: "face" }),
    );
    // Along the rim highlight, show the bent backdrop far more saturated, so
    // strong edges break into colour where they cross it.
    if (shape.saturation > 1) {
      const mask = svg("feComponentTransfer", { in: "shine", result: "mask" });
      mask.append(svg("feFuncA", { type: "linear", slope: 1.8 }));
      filter.append(
        svg("feColorMatrix", { in: "displaced", type: "saturate", values: shape.saturation, result: "vivid" }),
        svg("feImage", { href: highlight, ...box, preserveAspectRatio: "none", result: "shine" }),
        mask,
        svg("feComposite", { in: "vivid", in2: "mask", operator: "in", result: "edge" }),
        svg("feBlend", { in: "edge", in2: "face", mode: "normal" }),
      );
    }
  }
  container().append(filter);

  const result = { filter: `url("#${id}")`, rim: `url("${highlight}")` };
  lenses.set(key, result);
  if (lenses.size > 200) lenses.clear();
  return result;
}

function fit(element, selection, filtered, cachedOnly = false) {
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  if (!width || !height) return;
  const style = getComputedStyle(element);
  const corner = style.borderTopLeftRadius;
  const radius = Math.min(
    width / 2,
    height / 2,
    corner.endsWith("%") ? (Math.min(width, height) * parseFloat(corner)) / 100 : parseFloat(corner),
  );
  const length = (name) => {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : undefined;
  };
  const shape = {
    bezel: length("--lg-bezel"),
    thickness: length("--lg-thickness"),
    level: length("--lg-refraction") ?? 1,
    zoom: Math.max(1, length("--lg-zoom") ?? 1),
    saturation: Math.max(1, length("--lg-rim-saturation") ?? 1),
  };
  const result = lens(width, height, radius, selection, shape, cachedOnly);
  if (!result) return;
  if (filtered) element.style.setProperty("--lg-filter", result.filter);
  element.style.setProperty("--lg-rim", result.rim);
}

function whenIdle(callback) {
  if ("requestIdleCallback" in window) {
    const handle = requestIdleCallback(callback, { timeout: 500 });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(callback, 50);
  return () => clearTimeout(handle);
}

/** Only Chromium applies SVG filters to the live backdrop. */
const refractsBackdrop = () => /Chrom(?:e|ium)\//.test(navigator.userAgent);

// Refits the lens whenever the element changes size. Unfiltered, it sets only
// the rim highlight: the nearest Safari and Firefox come to refraction over
// content they have no copy of.
// The shape variables the lens is built from; changing any of them means the
// maps have to be rebuilt.
const SHAPE = ["--lg-bezel", "--lg-thickness", "--lg-refraction", "--lg-zoom", "--lg-rim-saturation"];

// Every copy-backdrop layer shares one animation loop, rather than running a
// loop of its own: one rAF drives all of them.
const layers = new Set();
let layerFrame = 0;
function pump() {
  layerFrame = 0;
  for (const layer of layers) {
    layer.restyle();
    layer.animate();
    layer.align();
  }
  if (layers.size) layerFrame = requestAnimationFrame(pump);
}

function refract(element, selection, filtered) {
  let cancel;
  let seen;
  const shape = () => {
    const style = getComputedStyle(element);
    return SHAPE.map((name) => style.getPropertyValue(name)).join("|");
  };
  const bake = (options) => {
    cancel?.();
    fit(element, selection, filtered, options?.cachedOnly);
  };
  // Exposed so a morph can bake the lens synchronously before it starts.
  element.refitGlass = bake;
  const schedule = () => {
    // A morph owns the box: the lens stays frozen at the size it was baked
    // at and refits once, when the element lands. Rebuilding the displacement
    // map on every morph frame (a fresh PNG + filter id each time) was what
    // glitched the menu-open animation.
    if (element.hasAttribute("data-morph")) return;
    cancel?.();
    cancel = whenIdle(() => {
      // A morph may have started while this was queued; baking now would freeze
      // the lens at a size the box is already leaving.
      if (element.hasAttribute("data-morph")) return;
      fit(element, selection, filtered);
    });
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(element);
  // The shape variables are read when the lens is fitted, so a change to any
  // of them (this element's own style, or the root's) refits it.
  const style = new MutationObserver((records) => {
    if (records.some((record) => record.attributeName === "data-morph")) {
      if (element.hasAttribute("data-morph")) return;
      seen = shape();
      schedule();
      return;
    }
    const next = shape();
    if (next === seen) return;
    seen = next;
    schedule();
  });
  style.observe(element, { attributes: true, attributeFilter: ["style", "data-morph"] });
  style.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  seen = shape();
  return () => {
    cancel?.();
    observer.disconnect();
    style.disconnect();
    delete element.refitGlass;
    element.style.removeProperty("--lg-filter");
    element.style.removeProperty("--lg-rim");
  };
}

const MARK = "data-glisse-backdrop";

// The part of an element that can be seen, cut down by every ancestor that
// clips its overflow (a large image inside a small scroller shows only the scroller).
function visibleBox(element) {
  let { left, top, right, bottom } = element.getBoundingClientRect();
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (!/hidden|clip|auto|scroll/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)) continue;
    const clip = node.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

/** The marked content behind the glass: the closest one whose visible part it overlaps. */
function findBackdrop(element) {
  const box = element.getBoundingClientRect();
  const behind = (candidate) => {
    if (candidate.contains(element) || element.contains(candidate)) return false;
    const other = visibleBox(candidate);
    return other.left < box.right && other.right > box.left && other.top < box.bottom && other.bottom > box.top;
  };
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const found = [...node.querySelectorAll (`[${MARK}]`)].find(behind);
    if (found) return found;
  }
  return null;
}

// A copy never animates on its own (it follows the original instead), and its
// root is placed by the layer rather than where the original sits.
const STILL = /^(transition|animation|view-transition)/;
const PLACED = {
  position: "absolute",
  top: "0px",
  left: "0px",
  right: "auto",
  bottom: "auto",
  "margin-top": "0px",
  "margin-right": "0px",
  "margin-bottom": "0px",
  "margin-left": "0px",
  transform: "none",
  translate: "none",
  scale: "none",
  rotate: "none",
};

const kebab = (name ) => (name.startsWith("--") ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));

// Writes an element's computed style onto its copy: every property, or only
// the named ones.
function inline(original, copy, root, names) {
  const computed = getComputedStyle(original);
  const write = (name) => {
    if (STILL.test(name) || (root && (name in PLACED || name === "width" || name === "height"))) return;
    const value = computed.getPropertyValue(name);
    if (copy.style.getPropertyValue(name) !== value) copy.style.setProperty(name, value);
  };
  if (names) for (const name of names) write(name);
  else for (let i = 0; i < computed.length; i++) write(computed[i]);
  if (!root) return;
  for (const [name, value] of Object.entries(PLACED)) copy.style.setProperty(name, value);
  copy.style.width = `${original.offsetWidth}px`;
  copy.style.height = `${original.offsetHeight}px`;
}

// A deep copy that renders like the original wherever it's placed: each
// element carries its computed style inline, minus anything that would animate
// it or tie it to the original.
function copyOf(source) {
  const root = source.cloneNode(true);
  const originals = [source, ...source.querySelectorAll("*")];
  const copies = [root, ...root.querySelectorAll ("*")];
  const pairs = new Map();
  originals.forEach((original, index) => {
    const copy = copies[index];
    if (!copy) return;
    pairs.set(original, copy);
    copy.removeAttribute("id");
    // Detached, a lazy image would never load.
    if (copy instanceof HTMLImageElement) copy.loading = "eager";
    copy.style.transition = copy.style.animation = "none";
    copy.style.setProperty("view-transition-name", "none");
    inline(original, copy, original === source);
  });
  root.removeAttribute(MARK);
  return { root, pairs };
}

const TIMING = new Set(["offset", "computedOffset", "easing", "composite"]);

// The properties that each running transition or animation in the original
// is changing, by element.
function animating(source) {
  const found = new Map();
  if (typeof source.getAnimations !== "function") return found;
  for (const animation of source.getAnimations({ subtree: true })) {
    const effect = animation.effect;
    if (!effect?.target || effect.pseudoElement) continue;
    const names = found.get(effect.target) ?? new Set();
    if ("transitionProperty" in animation) names.add(String(animation.transitionProperty));
    else
      for (const keyframe of effect.getKeyframes())
        for (const key of Object.keys(keyframe)) if (!TIMING.has(key)) names.add(kebab(key));
    found.set(effect.target, names);
  }
  return found;
}

const SOURCE = new Set(["src", "srcset", "sizes"]);

// Where the live backdrop can't be filtered, a copy of the marked content is
// filtered instead, in a layer laid just behind the glass and matched to its
// box. The glass then paints its tint, rim and shadows over it, as it would
// over the live backdrop.
function copyBackdrop(element, source) {
  const layer = document.createElement("div");
  const frame = document.createElement("div");
  layer.className = "lg-glass-copy";
  layer.setAttribute("aria-hidden", "true");
  layer.setAttribute("inert", "");
  layer.append(frame);
  element.before(layer);
  element.setAttribute("data-copy", "");

  // The layer is a sibling, so it copies the glass's filter, shape and
  // opacity rather than inheriting them. Checked every frame so transitions
  // on the glass carry over.
  const style = getComputedStyle(element);
  let styled = "";
  const restyle = () => {
    const blur = style.getPropertyValue("--lg-blur").trim() || "3px";
    const filter = style.getPropertyValue("--lg-filter").trim() || "saturate(1.5)";
    const next = [`blur(${blur}) ${filter}`, style.borderRadius, style.opacity, style.visibility];
    if (next.join("|") === styled) return;
    styled = next.join("|");
    layer.style.filter = next[0];
    layer.style.borderRadius = next[1];
    layer.style.clipPath = `inset(0 round ${next[1]})`;
    layer.style.opacity = next[2];
    layer.style.visibility = next[3];
  };

  let placed = "";
  let shift = { x: 0, y: 0 };
  const align = () => {
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (!width || !height || !source.offsetWidth || !source.offsetHeight) {
      layer.style.display = "none";
      return;
    }
    layer.style.display = "";
    const box = element.getBoundingClientRect();
    const from = source.getBoundingClientRect();
    const at = layer.getBoundingClientRect();
    const sx = box.width / width;
    const sy = box.height / height;
    // The layer's untransformed origin, recovered from where it sits now.
    const x = box.left - (at.left - shift.x);
    const y = box.top - (at.top - shift.y);
    const next = [
      width,
      height,
      `translate(${x}px, ${y}px) scale(${sx}, ${sy})`,
      `translate(${(from.left - box.left) / sx}px, ${(from.top - box.top) / sy}px) scale(${
        from.width / source.offsetWidth / sx
      }, ${from.height / source.offsetHeight / sy})`,
    ].join("|");
    if (next === placed) return;
    placed = next;
    shift = { x, y };
    layer.style.width = `${width}px`;
    layer.style.height = `${height}px`;
    layer.style.transform = `translate(${x}px, ${y}px) scale(${sx}, ${sy})`;
    frame.style.transform = next.split("|")[3] ;
  };

  let copy = copyOf(source);
  frame.append(copy.root);
  let stopped = false;

  // Restyles the copy in place, for anything that changes how the original
  // looks without changing what it holds.
  const follow = () => {
    for (const [original, target] of copy.pairs) inline(original, target, original === source);
    placed = "";
    align();
  };

  // Takes a new copy when the original's content changes, keeping the old one
  // up until the new one's images can paint.
  let refresh = 0;
  let version = 0;
  const recopy = () => {
    refresh = 0;
    const next = copyOf(source);
    const id = ++version;
    const images = [...next.root.querySelectorAll("img")];
    if (next.root instanceof HTMLImageElement) images.push(next.root);
    void Promise.all(
      images.map((image) => (typeof image.decode === "function" ? image.decode().catch(() => undefined) : undefined)),
    ).then(() => {
      if (stopped || id !== version) return;
      frame.replaceChildren(next.root);
      copy = next;
      placed = "";
      align();
    });
  };
  const schedule = () => {
    refresh ||= requestAnimationFrame(recopy);
  };

  // Transitions and animations in the original play in the copy too: each
  // frame, whatever they're changing is copied across, and once more after
  // they finish so the copy settles where the original does.
  let moving = new Map();
  const animate = () => {
    const now = animating(source);
    for (const [original, names] of new Map([...moving, ...now])) {
      const target = copy.pairs.get(original);
      if (target) inline(original, target, original === source, names);
    }
    moving = now;
  };

  // Moving or restyling the glass realigns before the frame is drawn, so the
  // copy never trails it. Scrolls and resizes realign as they happen, and a
  // per-frame check catches anything else that moves either one.
  const moved = new MutationObserver(() => {
    restyle();
    align();
  });
  moved.observe(element, { attributes: true, attributeFilter: ["style", "class", "disabled"] });
  const changed = new MutationObserver((records) => {
    let content = false;
    for (const record of records) {
      const name = record.attributeName;
      if (record.type !== "attributes" || SOURCE.has(name )) {
        content = true;
        continue;
      }
      const target = copy.pairs.get(record.target);
      if (!target || name === "id" || name === "style" || name === MARK) continue;
      const value = (record.target).getAttribute(name);
      if (value === null) target.removeAttribute(name);
      else target.setAttribute(name, value);
    }
    if (content) schedule();
    follow();
  });
  changed.observe(source, { attributes: true, childList: true, characterData: true, subtree: true });
  // A theme or state set further up, such as data-theme on the page, restyles
  // the original without touching it.
  const context = new MutationObserver(follow);
  for (let node = source.parentElement; node; node = node.parentElement) context.observe(node, { attributes: true });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", follow);
  const resized = new ResizeObserver(follow);
  resized.observe(source);
  source.addEventListener("load", follow, true);
  source.addEventListener("transitionend", follow);
  document.addEventListener("scroll", align, { capture: true, passive: true });
  window.addEventListener("resize", align);
  restyle();
  align();
  const ticker = { restyle, animate, align };
  layers.add(ticker);
  if (!layerFrame) layerFrame = requestAnimationFrame(pump);

  return () => {
    stopped = true;
    layers.delete(ticker);
    cancelAnimationFrame(refresh);
    moved.disconnect();
    changed.disconnect();
    context.disconnect();
    resized.disconnect();
    scheme.removeEventListener("change", follow);
    source.removeEventListener("load", follow, true);
    source.removeEventListener("transitionend", follow);
    document.removeEventListener("scroll", align, { capture: true });
    window.removeEventListener("resize", align);
    layer.remove();
    element.removeAttribute("data-copy");
  };
}

/**
 * Refracts what's behind the element. Chromium filters the live backdrop.
 * Safari and Firefox filter a copy of content marked `data-glisse-backdrop`
 * nearby, and otherwise keep the blur with the rim highlight.
 */
function attachRefraction(element, selection = false) {
  if (refractsBackdrop()) return refract(element, selection, true);
  const source = selection ? null : findBackdrop(element);
  if (!source) return refract(element, selection, false);
  const stop = copyBackdrop(element, source);
  const unfit = refract(element, selection, true);
  return () => {
    unfit();
    stop();
  };
}

function refitGlass(element, options) {
  element.refitGlass?.(options);
}

LG['refraction'] = { attachRefraction, refractsBackdrop, refitGlass };
})();

(function () {
// ---- glass.js
const { attachRefraction } = LG['refraction'];
const done = new WeakSet();

/**
 * Attaches the lens engine to an element that already carries the glass styles
 * (`.lg-glass`). Mark an element `data-refraction="selection"` for the tab
 * bar's dispersion variant.
 */
function enhanceGlass(element) {
  if (done.has(element)) return;
  done.add(element);
  const detach = attachRefraction(element, element.dataset.refraction === "selection");
  element.detachGlass = detach;
}

LG['glass'] = { enhanceGlass };
})();

(function () {
// ---- button.js
const { enhancePress } = LG['press'];
const done = new WeakSet();

/**
 * Enhances a real `<button class="lg-glass lg-button">`. Give it an icon by
 * putting an `<svg data-icon>` (or any `[data-icon]`) inside; `data-icon`
 * becomes `only` when there is no label. `data-variant`, `data-destructive`
 * and `data-tint` are read straight from the markup by the stylesheet.
 */
function enhanceButton(element) {
  if (done.has(element)) return;
  done.add(element);
  // As React's Button does: default to a non-submitting button, but never
  // override an explicit `type` the markup asked for.
  if (!element.hasAttribute("type")) element.type = "button";

  if (!element.hasAttribute("data-icon")) {
    const icon = element.querySelector("[data-icon]");
    if (icon) {
      const labelled = [...element.childNodes].some(
        (node) =>
          (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) ||
          (node.nodeType === Node.ELEMENT_NODE && node !== icon),
      );
      element.setAttribute("data-icon", labelled ? "" : "only");
    }
  }

  element.detachPress = enhancePress(element);
}

LG['button'] = { enhanceButton };
})();

(function () {
// ---- input.js
const done = new WeakSet();

const CLEAR = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden><path d="m4.5 4.5 7 7m0-7-7 7"/></svg>`;

/**
 * Enhances `<div class="lg-glass lg-input">` with an `<input>` inside. Put the
 * icon in `<span class="lg-input-icon">`. A `type="search"` input gets the
 * clear button while it has a value, as `SearchField` does.
 */
function enhanceInput(element) {
  if (done.has(element)) return;
  done.add(element);
  const input = element.querySelector("input");
  if (!input) return;

  // Anywhere on the glass focuses the field, not just the text itself.
  const focus = (event) => {
    if (event.target !== input) input.focus();
  };
  element.addEventListener("pointerdown", focus);

  let clear = null;
  const make = () => {
    clear = document.createElement("button");
    clear.type = "button";
    clear.className = "lg-input-clear";
    clear.setAttribute("aria-label", "Clear");
    clear.innerHTML = CLEAR;
    clear.addEventListener("pointerdown", (event) => event.preventDefault());
    clear.addEventListener("click", () => {
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.focus();
    });
  };

  const sync = () => {
    const wanted = input.type === "search" && input.value !== "" && !input.disabled;
    if (wanted && !clear) {
      make();
      element.append(clear);
    } else if (!wanted && clear) {
      clear.remove();
      clear = null;
    }
  };

  input.addEventListener("input", sync);
  input.addEventListener("change", sync);
  sync();

  return () => {
    element.removeEventListener("pointerdown", focus);
    input.removeEventListener("input", sync);
    input.removeEventListener("change", sync);
    clear?.remove();
    clear = null;
  };
}

LG['input'] = { enhanceInput };
})();

(function () {
// ---- menu.js
const { enhanceButton } = LG['button'];
const { enhancePress } = LG['press'];
const { createSpring } = LG['spring'];
const { enhanceGlass } = LG['glass'];
const { refitGlass } = LG['refraction'];
const done = new WeakSet();
const clamp = (value) => Math.min(1, Math.max(0, value));
const resistance = (value) => Math.sign(value) * 7 * (1 - Math.exp((-Math.abs(value) * 0.12) / 7));

/**
 * Enhances `<div class="lg-menu">`: the first `.lg-button` inside is the
 * trigger, every other child is an item (`.lg-menu-separator` or an `hr`
 * separates groups). Items are real buttons, so their own click listeners run;
 * the menu adds the iOS glass morph, the sliding plate, drag and keyboard.
 * Give the menu an `aria-label`; `data-align="start"` lines the card up with
 * the trigger's leading edge instead of its trailing one.
 */
function enhanceMenu(element) {
  if (done.has(element)) return;
  done.add(element);
  const trigger = element.querySelector(".lg-button, [data-menu-trigger]");
  if (!trigger) return;

  const label = element.getAttribute("aria-label") ?? "Menu";
  const items = [...element.children].filter((child) => child !== trigger && !child.matches(".lg-menu-card"));
  for (const item of items) {
    if (item.matches("hr, .lg-menu-separator")) {
      item.classList.add("lg-menu-separator");
      item.setAttribute("role", "separator");
      item.setAttribute("aria-hidden", "");
    }
  }

  enhanceButton(trigger);
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  if (!trigger.hasAttribute("aria-label")) trigger.setAttribute("aria-label", label);

  let phase = "closed";
  let card = null;
  let instance = null;

  const teardown = () => {
    instance?.destroy();
    instance = null;
    card?.remove();
    card = null;
    trigger.style.opacity = "";
    trigger.setAttribute("aria-expanded", "false");
    delete element.dataset.lifted;
    phase = "closed";
  };

  const setPhase = (next) => {
    if (phase === next) return;
    phase = next;
    if (next === "open") instance?.morph.set(1);
    if (next === "leaving") instance?.morph.set(0);
    if (next === "closed") teardown();
  };

  const leave = (restoreFocus = true) => {
    setPhase("leaving");
    if (restoreFocus) trigger.focus({ preventScroll: true });
  };

  const build = () => {
    card = document.createElement("div");
    card.className = "lg-menu-card";
    card.setAttribute("role", "menu");
    card.setAttribute("aria-label", label);
    card.dataset.align = element.dataset.align === "start" ? "start" : "end";
    // A multi-select menu stays open while its options are toggled, as a
    // filter menu does; a normal menu closes on the choice.
    if (element.hasAttribute("data-multi")) card.dataset.multi = "";

    const surface = document.createElement("span");
    // The surface is a glass element too, so it gets the library's rim map and
    // displacement lens rather than a plain tinted rectangle.
    surface.className = "lg-menu-surface lg-glass";
    surface.setAttribute("aria-hidden", "");

    const glyph = document.createElement("span");
    glyph.className = "lg-menu-glyph";
    glyph.setAttribute("aria-hidden", "");
    glyph.innerHTML = trigger.innerHTML;
    // The copy is decoration only: its ids would collide with the trigger's.
    glyph.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));

    const content = document.createElement("div");
    content.className = "lg-menu-content";
    content.setAttribute("role", "none");
    const plate = document.createElement("span");
    plate.className = "lg-menu-plate";
    plate.setAttribute("aria-hidden", "");
    content.append(plate);

    items.forEach((item, index) => {
      if (item.matches("hr, .lg-menu-separator")) {
        item.classList.add("lg-menu-separator");
        item.setAttribute("role", "separator");
        content.append(item);
        return;
      }
      item.classList.add("lg-menu-item");
      item.setAttribute("role", "menuitem");
      // Rows are glass buttons too: they swell, follow the finger and spring
      // back like the trigger, with the tint coming from the pressed state.
      if (!item.detachPress) item.detachPress = enhancePress(item);
      item.dataset.index = String(index);
      content.append(item);
    });

    card.append(surface, glyph, content);
    element.append(card);
    trigger.setAttribute("aria-expanded", "true");
    element.dataset.lifted = "";
    // One spring owns the open (Apple's choreography from the Landmarks
    // sample): freeze the lens at the card's final box for the whole flight.
    // The morph only stretches the baked map; refitting it every frame meant a
    // fresh PNG + filter id per frame, which was the visible glitch on open.
    // Reopening a menu hits the lens cache, so baking here costs milliseconds
    // and gives the flight its glass from the first frame. A first open would
    // cost a frame's worth of work and stall the start, so that bake is left
    // to the frame the morph lands on.
    enhanceGlass(surface);
    surface.dataset.morph = "";
    refitGlass(surface, { cachedOnly: true });

    instance = attach(card, { trigger, content, surface, glyph, plate, items, leave, done: () => setPhase("closed") });
    card.dataset.phase = "open";
    phase = "open";
    instance.morph.set(1);
  };

  trigger.addEventListener("click", () => {
    if (phase === "open") setPhase("leaving");
    else if (phase === "closed") build();
  });

  element.__lgMenu = {
    open: () => {
      if (phase === "closed") build();
    },
    close: leave,
  };
}

/** The behaviour of one open menu: morph, plate, drag, keyboard, dismissal. */
function attach(card, { trigger, content, surface, glyph, plate, items, leave, done }) {
  // As on iOS, the glass grows out of the trigger while the items scale up
  // from its centre and come into focus. Closing runs it back.
  const from = { width: trigger.offsetWidth, height: trigger.offsetHeight };
  const to = { width: card.offsetWidth, height: card.offsetHeight };
  const radius = parseFloat(getComputedStyle(surface).borderTopLeftRadius);
  const trailing = card.dataset.align !== "start";
  const origin = { x: trailing ? to.width - from.width / 2 : from.width / 2, y: from.height / 2 };
  content.style.transformOrigin = `${origin.x}px ${origin.y}px`;
  glyph.style.width = `${from.width}px`;
  glyph.style.height = `${from.height}px`;

  let leaving = false;
  // Shared feel: the card opens and closes with the panel in glass/styles.css.
  const shape = createSpring(0, 1400, 150, (value) => {
    const t = clamp(value);
    const settled = t === 1;
    const width = from.width + (to.width - from.width) * t;
    const height = from.height + (to.height - from.height) * t;
    const scale = 0.5 + 0.5 * t;
    // The items stay inside the glass: clip them to its rect, mapped back
    // through their own scale.
    const local = (edge, centre) => centre + (edge - centre) / scale;
    const left = local(trailing ? to.width - width : 0, origin.x);
    const right = local(trailing ? to.width : width, origin.x);
    const bottom = local(height, origin.y);
    const top = local(0, origin.y);    // The lens is frozen while the box is in flight and bakes once more the
    // frame it lands — same size as the pre-bake, so it's a cache hit: no
    // repaint, no pop.
    if (settled) {
      if (surface.hasAttribute("data-morph")) delete surface.dataset.morph;
    } else if (!surface.hasAttribute("data-morph")) {
      surface.dataset.morph = "";
    }
    surface.style.width = settled ? "" : `${width}px`;
    surface.style.height = settled ? "" : `${height}px`;
    surface.style.opacity = String(clamp(t / 0.2));
    trigger.style.opacity = t === 0 ? "" : String(1 - clamp(t / 0.2));
    // The trigger's icon rides the glass towards its centre, swelling and
    // blurring away as the items arrive.
    const drift = 0.3 * t;
    const dx = ((trailing ? to.width - width / 2 : width / 2) - origin.x) * drift;
    const dy = (height / 2 - origin.y) * drift;
    glyph.style.opacity = String(1 - clamp(t / 0.45));
    glyph.style.transform = `translate(${dx}px, ${dy}px) scale(${1 + 0.6 * t})`;
    glyph.style.filter = `blur(${8 * t}px)`;
    content.style.opacity = String(leaving ? clamp((t - 0.55) / 0.45) : clamp((t - 0.15) / 0.6));
    content.style.transform = settled ? "" : `scale(${scale})`;
    content.style.filter = settled ? "" : `blur(${4 * (1 - t)}px)`;
    content.style.clipPath = settled
      ? ""
      : `inset(${top}px ${to.width - right}px ${to.height - bottom}px ${left}px round ${radius / scale}px)`;
    if (leaving && value === 0) done();
  });

  const morph = {
    ...shape,
    set(target, instant) {
      leaving = target === 0;
      if (leaving) shape.tune(1600, 160);
      else shape.tune(1400, 150);
      shape.set(target, instant);
    },
  };
  shape.paint();

  const rows = () => [...card.querySelectorAll(".lg-menu-item:not(:disabled)")];
  rows()[0]?.focus({ preventScroll: true });

  const offset = { scale: 1, x: 0, y: 0 };
  const paint = () => {
    card.style.scale = String(offset.scale);
    card.style.translate = `${offset.x}px ${offset.y}px`;
  };
  const scale = createSpring(1, 1400, 150, (value) => {
    offset.scale = value;
    paint();
  });
  const x = createSpring(0, 1400, 150, (value) => {
    offset.x = value;
    paint();
  });
  const y = createSpring(0, 1400, 150, (value) => {
    offset.y = value;
    paint();
  });

  let gesture = null;
  let current = null;
  let suppressClickUntil = 0;

  // The plate slides between rows for a drag and for a hovering mouse alike.
  const highlight = (row) => {
    if (current === row) return;
    const first = !current;
    current = row;
    if (!row) {
      delete card.dataset.scrubbing;
      plate.style.opacity = "0";
      return;
    }
    card.dataset.scrubbing = "";
    plate.style.width = `${row.offsetWidth}px`;
    plate.style.height = `${row.offsetHeight}px`;
    // The first row lights up in place and at once, taking over from the
    // row's own hover background without a gap; later rows slide to it.
    if (first) plate.style.transition = "none";
    plate.style.transform = `translate(${row.offsetLeft}px, ${row.offsetTop}px)`;
    plate.style.opacity = "1";
    if (first) {
      void plate.offsetWidth;
      plate.style.transition = "";
    }
  };

  const rowAt = (clientX, clientY) => {
    const row = document.elementFromPoint(clientX, clientY)?.closest(".lg-menu-item");
    return row && !row.disabled && card.contains(row) ? row : null;
  };

  const down = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
    card.setPointerCapture(event.pointerId);
    scale.set(1 + 5 / Math.max(card.offsetWidth, card.offsetHeight, 200));
    card.dataset.pressed = "";
    highlight(rowAt(event.clientX, event.clientY));
  };

  const move = (event) => {
    if (!gesture) {
      // Crossing a separator keeps the plate on the last row, so it slides
      // across the gap to the next one instead of fading out and reappearing.
      const row = event.pointerType === "mouse" ? rowAt(event.clientX, event.clientY) : null;
      if (row) highlight(row);
      return;
    }
    if (event.pointerId !== gesture.id) return;
    highlight(rowAt(event.clientX, event.clientY));
    x.set(resistance(event.clientX - gesture.x), true);
    y.set(resistance(event.clientY - gesture.y), true);
  };

  const end = (event) => {
    if (event.pointerId !== gesture?.id) return;
    const chosen = event.type === "pointerup" ? rowAt(event.clientX, event.clientY) : null;
    highlight(null);
    gesture = null;
    scale.set(1);
    delete card.dataset.pressed;
    x.set(0);
    y.set(0);
    suppressClickUntil = performance.now() + 500;
    chosen?.click();
  };

  const out = (event) => {
    if (!gesture && event.pointerType === "mouse") highlight(null);
  };

  const click = (event) => {
    const row = event.target.closest?.(".lg-menu-item");
    if (!row || (event.detail !== 0 && performance.now() < suppressClickUntil)) return;
    const item = items[Number(row.dataset.index)];
    if (!item || item.matches("hr, .lg-menu-separator")) return;
    row.dispatchEvent(new CustomEvent("select", { bubbles: true, detail: { item, index: Number(row.dataset.index) } }));
    if (!card.hasAttribute("data-multi")) leave(true);
  };

  const key = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      leave(true);
    } else if (event.key === "Tab") {
      leave(false);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      if (!gesture) highlight(null);
      const list = rows();
      const index = list.indexOf(document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? list.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    }
  };

  const outside = (event) => {
    const target = event.target;
    if (!card.contains(target) && !trigger.contains(target)) leave(false);
  };

  card.addEventListener("pointerdown", down);
  card.addEventListener("pointermove", move);
  card.addEventListener("pointerleave", out);
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
  card.addEventListener("lostpointercapture", end);
  card.addEventListener("click", click);
  card.addEventListener("keydown", key);
  document.addEventListener("pointerdown", outside, true);

  return {
    morph,
    destroy() {
      surface.detachGlass?.();
      [shape, scale, x, y].forEach((spring) => spring.stop());
      card.removeEventListener("pointerdown", down);
      card.removeEventListener("pointermove", move);
      card.removeEventListener("pointerleave", out);
      card.removeEventListener("pointerup", end);
      card.removeEventListener("pointercancel", end);
      card.removeEventListener("lostpointercapture", end);
      card.removeEventListener("click", click);
      card.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside, true);
    },
  };
}

LG['menu'] = { enhanceMenu };
})();

(function () {
// ---- slider.js
const { createSpring } = LG['spring'];
const done = new WeakSet();

/**
 * Enhances `<div class="lg-slider">` with a native `<input type="range">`
 * inside. The native input keeps the touch, the keyboard and the events; the
 * glass track and thumb are drawn behind it.
 */
function enhanceSlider(element) {
  if (done.has(element)) return;
  done.add(element);
  const input = element.querySelector('input[type="range"]');
  if (!input) return;

  if (!element.querySelector(".lg-slider-track")) {
    const track = document.createElement("span");
    track.className = "lg-slider-track";
    track.setAttribute("aria-hidden", "");
    const fill = document.createElement("span");
    fill.className = "lg-slider-fill";
    track.append(fill);

    const thumb = document.createElement("span");
    thumb.className = "lg-slider-thumb";
    thumb.setAttribute("aria-hidden", "");
    const face = document.createElement("span");
    face.className = "lg-thumb-face";
    thumb.append(face);

    input.before(track, thumb);
  }

  const thumb = element.querySelector(".lg-slider-thumb");
  const face = element.querySelector(".lg-thumb-face");

  const progress = () => {
    const min = Number(input.min) || 0;
    const max = input.max === "" ? 100 : Number(input.max);
    return max > min ? Math.min(1, Math.max(0, (input.valueAsNumber - min) / (max - min))) : 0;
  };
  const paint = () => element.style.setProperty("--lg-progress", String(progress()));
  input.addEventListener("input", paint);
  paint();

  const lift = createSpring(0, 2000, 80, (amount) => {
    thumb.style.scale = String(0.6 + 0.4 * amount);
    face.style.opacity = String(1 - 0.85 * Math.min(1, Math.max(0, amount)));
  });

  const hold = () => {
    if (!input.disabled) lift.set(1);
  };
  const release = () => lift.set(0);
  const ends = ["pointerup", "pointercancel", "lostpointercapture", "blur"];

  input.addEventListener("pointerdown", hold);
  ends.forEach((type) => input.addEventListener(type, release));
  window.addEventListener("pointerup", release);
  return () => {
    lift.stop();
    input.removeEventListener("input", paint);
    input.removeEventListener("pointerdown", hold);
    ends.forEach((type) => input.removeEventListener(type, release));
    window.removeEventListener("pointerup", release);
  };
}

LG['slider'] = { enhanceSlider };
})();

(function () {
// ---- switch.js
const { held } = LG['hold'];
const { createSpring } = LG['spring'];
const done = new WeakSet();

// How far the thumb travels across the 60px track.
const TRAVEL = 57.9 * 0.375;
const unit = (value) => Math.min(1, Math.max(0, value));

/**
 * Enhances a `<button class="lg-switch">`. `checked` is a property; toggling it
 * fires `input` and `change` events, and the switch animates with springs, the
 * way the iOS one does. A drag lands where it is let go; a tap only counts on
 * the switch itself. A quick swipe starting on it still scrolls the page.
 */
function enhanceSwitch(element) {
  if (done.has(element)) return;
  done.add(element);

  if (element.tagName === "BUTTON" && !element.hasAttribute("type")) element.type = "button";
  if (!element.hasAttribute("role")) element.setAttribute("role", "switch");
  if (!element.hasAttribute("aria-checked")) {
    element.setAttribute("aria-checked", element.hasAttribute("checked") ? "true" : "false");
  }
  element.removeAttribute("checked");

  if (!element.querySelector(".lg-switch-fill")) {
    const fill = document.createElement("span");
    fill.className = "lg-switch-fill";
    fill.setAttribute("aria-hidden", "");

    const thumb = document.createElement("span");
    thumb.className = "lg-switch-thumb";
    thumb.setAttribute("aria-hidden", "");
    const face = document.createElement("span");
    face.className = "lg-thumb-face";
    thumb.append(face);

    element.append(fill, thumb);
  }

  const fill = element.querySelector(".lg-switch-fill");
  const thumb = element.querySelector(".lg-switch-thumb");
  const face = element.querySelector(".lg-thumb-face");

  let x = 0;
  let scale = 0.65;
  const paint = () => {
    thumb.style.transform = `translate(${x}px, -50%) scale(${scale})`;
  };

  const isChecked = () => element.getAttribute("aria-checked") === "true";
  const initial = isChecked() ? 1 : 0;

  const position = createSpring(initial, 1000, 80, (value) => {
    x = value * TRAVEL;
    paint();
  });
  const color = createSpring(initial, 1000, 80, (value) => {
    fill.style.opacity = String(unit(value));
  });
  const lift = createSpring(0, 2000, 80, (value) => {
    scale = 0.65 + 0.25 * value;
    face.style.opacity = String(1 - 0.85 * unit(value));
    paint();
  });
  position.paint();
  color.paint();
  lift.paint();

  const setChecked = (next, emit = true) => {
    const value = Boolean(next);
    if (value === isChecked()) return;
    element.setAttribute("aria-checked", String(value));
    position.set(value ? 1 : 0);
    color.set(value ? 1 : 0);
    if (emit) {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };

  Object.defineProperty(element, "checked", {
    get: isChecked,
    set: (value) => setChecked(value, false),
    configurable: true,
  });

  let gesture = null;
  let ignoreClick = false;

  const sync = () => {
    position.set(isChecked() ? 1 : 0);
    color.set(isChecked() ? 1 : 0);
  };

  const settle = (next) => {
    const old = gesture;
    gesture = null;
    lift.set(0);
    if (old && element.hasPointerCapture?.(old.id)) element.releasePointerCapture(old.id);
    if (next === undefined || next === isChecked()) return sync();
    setChecked(next);
    requestAnimationFrame(sync);
  };

  const down = (event) => {
    if (!event.isPrimary || event.button !== 0 || element.disabled) return;
    event.preventDefault();
    ignoreClick = false;
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: isChecked() ? 1 : 0,
      moved: false,
      at: performance.now(),
      box: element.getBoundingClientRect(),
    };
    element.setPointerCapture(event.pointerId);
    lift.set(1);
  };

  const move = (event) => {
    if (event.pointerId !== gesture?.id) return;
    const dx = event.clientX - gesture.x;
    const dy = Math.abs(event.clientY - gesture.y);
    // A quick vertical swipe is a scroll; once held, the switch keeps it.
    if (!held(gesture.at, gesture.moved) && dy > 10 && dy > Math.abs(dx) + 4) {
      ignoreClick = true;
      return settle();
    }
    if (!gesture.moved && Math.abs(dx) < 4) return;
    gesture.moved = true;
    const value = gesture.from + dx / TRAVEL;
    const overshoot = value < 0 ? value : value > 1 ? value - 1 : 0;
    position.set(unit(value) + overshoot / 22);
    color.set(value > 0.5 ? 1 : 0);
  };

  const up = (event) => {
    if (event.pointerId !== gesture?.id) return;
    ignoreClick = true;
    const { from, x: startX, moved, box } = gesture;
    const value = from + (event.clientX - startX) / TRAVEL;
    // A drag lands where it's let go; a tap only counts on the switch.
    const near = event.clientY >= box.top - 24 && event.clientY <= box.bottom + 24;
    settle(moved ? value > 0.5 : near ? !isChecked() : undefined);
  };

  const keep = (event) => {
    if (gesture && event.cancelable && held(gesture.at, gesture.moved)) event.preventDefault();
  };

  const cancel = () => {
    if (!gesture) return;
    ignoreClick = true;
    settle();
  };

  const click = () => {
    if (ignoreClick) ignoreClick = false;
    else if (!element.disabled) setChecked(!isChecked());
  };

  element.addEventListener("pointerdown", down);
  element.addEventListener("pointermove", move);
  element.addEventListener("pointerup", up);
  element.addEventListener("pointercancel", cancel);
  element.addEventListener("lostpointercapture", cancel);
  element.addEventListener("touchmove", keep, { passive: false });
  element.addEventListener("click", click);

  return () => {
    [position, color, lift].forEach((spring) => spring.stop());
    element.removeEventListener("pointerdown", down);
    element.removeEventListener("pointermove", move);
    element.removeEventListener("pointerup", up);
    element.removeEventListener("pointercancel", cancel);
    element.removeEventListener("lostpointercapture", cancel);
    element.removeEventListener("touchmove", keep);
    element.removeEventListener("click", click);
  };
}

LG['switch'] = { enhanceSwitch };
})();

(function () {
// ---- tab-bar.js
const { enhanceGlass } = LG['glass'];
const { held } = LG['hold'];
const { createSpring } = LG['spring'];
const done = new WeakSet();

const KEYS = ["ArrowLeft", "ArrowRight", "Home", "End"];
const REST = [1024, 58.9, 676, 47.8];
const DRAG = [2500, 94, 576, 44.2];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Enhances `<div class="lg-tab-bar">` with tabs as its children (buttons, or
 * links when every tab has an `href`). Set the selected tab with
 * `value="…"` on the bar (or `data-value` on a tab); changing it fires a
 * `change` event. The selection lens is the library's dispersion variant:
 * red, green and blue are bent by different amounts, as the iOS 26 tab bar does.
 */
function enhanceTabBar(element) {
  if (done.has(element)) return;
  done.add(element);

  const tabs = [...element.children].filter((child) => child.matches("button, a, .lg-tab"));
  if (!tabs.length) return;
  const navigation = tabs.every((tab) => tab instanceof HTMLAnchorElement);
  const tabValue = (tab, index) => tab.dataset.value ?? String(index);

  const glass = document.createElement("span");
  glass.className = "lg-glass lg-tab-bar-glass";
  glass.setAttribute("aria-hidden", "");
  element.prepend(glass);

  const tint = document.createElement("span");
  tint.className = "lg-tab-tint";
  tint.setAttribute("aria-hidden", "");
  const row = document.createElement("span");
  row.className = "lg-tab-row";
  tint.append(row);

  const lens = document.createElement("span");
  lens.className = "lg-glass lg-tab-lens";
  lens.setAttribute("aria-hidden", "");
  lens.dataset.refraction = "selection";
  element.append(tint, lens);

  element.setAttribute("role", navigation ? "navigation" : "tablist");
  element.style.setProperty("--lg-tabs", String(tabs.length));

  tabs.forEach((tab, index) => {
    tab.classList.add("lg-tab");
    tab.draggable = false;
    if (tab instanceof HTMLAnchorElement) {
      tab.removeAttribute("aria-current");
    } else {
      tab.setAttribute("role", "tab");
      if (tab.tagName === "BUTTON" && !tab.hasAttribute("type")) tab.type = "button";
    }
    const copy = document.createElement("span");
    copy.className = "lg-tab-copy";
    copy.innerHTML = tab.innerHTML;
    row.append(copy);
  });

  enhanceGlass(glass);
  enhanceGlass(lens);

  let selected = tabs.findIndex((tab, index) => tab.dataset.selected !== undefined || tabValue(tab, index) === element.getAttribute("value"));
  if (element.getAttribute("value") === null && selected < 0) selected = tabs.findIndex((tab) => tab.hasAttribute("data-selected"));

  /** The selection, kept in sync across the markup, the lens and the events. */
  const setValue = (next, emit = true) => {
    const index = tabs.findIndex((tab, position) => tabValue(tab, position) === next);
    apply(index, emit);
  };

  const apply = (index, emit) => {
    selected = index;
    const value = index >= 0 ? tabValue(tabs[index], index) : null;
    if (value === null) element.removeAttribute("value");
    else element.setAttribute("value", value);
    element.style.setProperty("--lg-index", String(Math.max(index, 0)));
    tabs.forEach((tab, position) => {
      const on = position === index;
      if (on) tab.dataset.selected = "";
      else delete tab.dataset.selected;
      if (tab instanceof HTMLAnchorElement) {
        if (on) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      } else {
        tab.setAttribute("aria-selected", String(on));
        tab.setAttribute("tabindex", String(on || (index < 0 && position === 0) ? 0 : -1));
      }
    });
    controller?.setActive(index);
    if (emit && value !== null) element.dispatchEvent(new CustomEvent("change", { bubbles: true, detail: { value } }));
  };

  Object.defineProperty(element, "value", {
    get: () => (selected >= 0 ? tabValue(tabs[selected], selected) : null),
    set: (next) => setValue(next, false),
    configurable: true,
  });

  // The attribute is how a selection is written in markup, so a page that sets
  // it directly — rather than through the property — moves the lens too. Like
  // the property it stays silent: `change` is for interaction only.
  new MutationObserver(() => {
    const next = element.getAttribute("value");
    const current = selected >= 0 ? tabValue(tabs[selected], selected) : null;
    if (next !== current) setValue(next, false);
  }).observe(element, { attributes: true, attributeFilter: ["value"] });

  const controller = attach({ bar: element, glass, lens, tint, row, tabs }, (index) => apply(index, true));

  apply(selected, false);
}

/** The lens controller: measure, springs, drag, tap, keyboard, resize. */
function attach({ bar, glass, lens, tint, row, tabs }, select) {
  let slot = 0;
  let height = 0;
  let growX = 16;
  let growY = 12;
  let active = -1;
  let shown = false;
  let gesture = null;
  const state = { x: 0, lift: 0 };

  const measure = () => {
    const style = getComputedStyle(bar);
    slot = (bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) / tabs.length;
    height = lens.offsetHeight;
    growX = parseFloat(style.getPropertyValue("--lg-lens-grow-x")) || 0;
    growY = parseFloat(style.getPropertyValue("--lg-lens-grow-y")) || 0;
  };

  const paint = () => {
    const { x, lift } = state;
    const sx = 1 + (growX / slot) * lift;
    const sy = 1 + (growY / height) * lift;
    lens.style.transform = tint.style.transform = `translateX(${x}px) scale(${sx}, ${sy})`;
    row.style.transform = `scale(${1 / sx}, ${1 / sy}) translate(${-x + ((sx - 1) * slot) / 2}px, ${((sy - 1) * height) / 2}px)`;
    if (!gesture && lift < 0.01) delete bar.dataset.refracting;
  };

  const x = createSpring(0, REST[0], REST[1], (value) => {
    state.x = value;
    paint();
  });
  const lift = createSpring(0, REST[2], REST[3], (value) => {
    state.lift = value;
    paint();
  });

  const move = (target, lifted, instant = false) => {
    const [slideStiffness, slideDamping, liftStiffness, liftDamping] = gesture ? DRAG : REST;
    x.tune(slideStiffness, slideDamping);
    lift.tune(liftStiffness, liftDamping);
    x.set(target, instant);
    lift.set(lifted ? 1 : 0, instant);
  };

  const settle = (instant = false) => {
    if (gesture) return;
    const show = active >= 0;
    if (show) delete bar.dataset.hidden;
    else bar.dataset.hidden = "";
    if (show) move(active * slot, false, instant || !shown);
    shown = show;
  };

  const position = (event) => clamp(gesture.anchor + event.clientX - gesture.x, 0, slot * (tabs.length - 1));

  const light = (event, box) => {
    glass.style.setProperty("--lg-x", `${clamp(((event.clientX - box.left) / box.width) * 100, 0, 100)}%`);
    lens.style.setProperty("--lg-x", `${clamp(((event.clientX - box.left - 4 - state.x) / slot) * 100, 0, 100)}%`);
  };

  const release = () => {
    const old = gesture;
    gesture = null;
    delete bar.dataset.lifted;
    if (old && bar.hasPointerCapture(old.id)) bar.releasePointerCapture(old.id);
    return old;
  };

  let suppressClick = false;

  const onPointerDown = (event) => {
    const tab = event.target.closest?.(".lg-tab");
    if (!event.isPrimary || event.button !== 0 || gesture || !tab) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    measure();
    const box = bar.getBoundingClientRect();
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      anchor: tabs.indexOf(tab) * slot,
      moved: false,
      box,
      at: performance.now(),
    };
    suppressClick = false;
    bar.dataset.lifted = "";
    bar.dataset.refracting = "";
    delete bar.dataset.hidden;
    light(event, box);
    lens.dataset.pressed = "";
    move(gesture.anchor, true, !shown);
    shown = true;
  };

  const onPointerMove = (event) => {
    if (event.pointerId !== gesture?.id) return;
    if (!gesture.moved && Math.abs(event.clientX - gesture.x) > 6) {
      gesture.moved = true;
      bar.setPointerCapture(event.pointerId);
    }
    if (gesture.moved) move(position(event), true);
    light(event, gesture.box);
  };

  const onPointerEnd = (event) => {
    if (event.pointerId !== gesture?.id) return;
    // Touch implicitly captures the tab before a drag captures the bar. The
    // tab's bubbling capture-loss event is a handoff, not the end of the drag.
    if (event.type === "lostpointercapture" && event.target !== bar) return;
    const index = Math.round(position(event) / slot);
    const { moved, box } = release();
    // A drag selects wherever it leaves the lens, even released off the bar.
    // A tap only counts if it ends on the bar, as with a button.
    const near = event.clientY >= box.top - 24 && event.clientY <= box.bottom + 24;
    if (event.type === "pointerup" && (moved || near)) {
      // Activate taps and drags at release, before settling.
      suppressClick = true;
      tabs[index]?.click();
    } else {
      suppressClick = moved;
      settle();
    }
  };

  // A quick swipe that starts on the bar still scrolls the page, but a press
  // that has rested there, or a drag already under way, keeps the touch.
  const onTouchMove = (event) => {
    if (gesture && event.cancelable && held(gesture.at, gesture.moved)) event.preventDefault();
  };

  const onClick = (event) => {
    if (event.isTrusted && suppressClick && event.detail !== 0) {
      suppressClick = false;
      event.preventDefault();
      return;
    }
    const tab = event.target.closest?.(".lg-tab");
    if (!tab || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    select(tabs.indexOf(tab));
  };

  const onKeyDown = (event) => {
    const tab = event.target.closest?.(".lg-tab");
    if (!tab || tab instanceof HTMLAnchorElement || !KEYS.includes(event.key)) return;
    event.preventDefault();
    const current = tabs.indexOf(tab);
    const index =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (current + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
    select(index);
    tabs[index]?.focus();
  };

  const reset = () => {
    release();
    settle(true);
  };
  const onVisibilityChange = () => {
    if (document.hidden) reset();
  };
  const observer = new ResizeObserver(() => {
    measure();
    if (!gesture) settle(true);
  });

  measure();
  bar.dataset.ready = "";
  bar.addEventListener("pointerdown", onPointerDown);
  // A mouse isn't captured until it has moved, so follow it past the bar.
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerEnd);
  window.addEventListener("pointercancel", onPointerEnd);
  bar.addEventListener("lostpointercapture", onPointerEnd);
  bar.addEventListener("touchmove", onTouchMove, { passive: false });
  bar.addEventListener("click", onClick, true);
  bar.addEventListener("keydown", onKeyDown);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("blur", reset);
  observer.observe(bar);

  return {
    setActive(index) {
      active = index;
      settle();
    },
    destroy() {
      x.stop();
      lift.stop();
      observer.disconnect();
      for (const key of ["ready", "hidden", "lifted", "refracting"]) delete bar.dataset[key];
      bar.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      bar.removeEventListener("lostpointercapture", onPointerEnd);
      bar.removeEventListener("touchmove", onTouchMove);
      bar.removeEventListener("click", onClick, true);
      bar.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", reset);
    },
  };
}

LG['tab-bar'] = { enhanceTabBar };
})();

(function () {
// ---- index.js
const { enhanceButton } = LG['button'];
const { enhanceGlass } = LG['glass'];
const { enhanceInput } = LG['input'];
const { enhanceMenu } = LG['menu'];
const { enhanceSlider } = LG['slider'];
const { enhanceSwitch } = LG['switch'];
const { enhanceTabBar } = LG['tab-bar'];
// Liquid Glass — plain JavaScript + CSS port of the glisse components.
//
// Markup carries the styles; this module attaches the behaviour. Import it
// once and everything with a `lg-` class is enhanced, including content added
// later. `enhance(root)` does the same on demand for a subtree.









const SELECTOR = ".lg-menu, .lg-tab-bar, .lg-glass, .lg-button, .lg-switch, .lg-slider, .lg-input";

// Order matters only in that menus and tab bars build the glass they need
// themselves; every enhancer is idempotent, so overlap is harmless.
const ORDER = [
  [".lg-menu", enhanceMenu],
  [".lg-tab-bar", enhanceTabBar],
  [".lg-glass", enhanceGlass],
  [".lg-button", enhanceButton],
  [".lg-switch", enhanceSwitch],
  [".lg-slider", enhanceSlider],
  [".lg-input", enhanceInput],
];

/** Enhances every component in `root` (a document or an element). */
function enhance(root = document) {
  const nodes = [];
  for (const node of root instanceof Element ? [root] : [document.documentElement]) {
    if (node.matches?.(SELECTOR)) nodes.push(node);
    nodes.push(...(node.querySelectorAll?.(SELECTOR) ?? []));
  }
  for (const [selector, run] of ORDER) {
    for (const node of nodes) if (node.matches(selector)) run(node);
  }
}

// Rows inside these containers are rebuilt wholesale on every colour change and
// never need the refraction lens (a fresh canvas + displacement map each).
// Enhancing them was the main cost of a studio slider drag.
const SKIP_SUBTREES = "#cs-site-token-list, #ntb-token-list, #ntb-library-list, #sc-matrix";

if (typeof document !== "undefined") {
  const auto = () => {
    enhance(document);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.closest?.(SKIP_SUBTREES)) continue;
          if (node.matches?.(SELECTOR) || node.querySelector?.(SELECTOR)) enhance(node);
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.__lgEnhancer = observer;
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto, { once: true });
  else auto();
}

LG['index'] = { enhance, enhanceButton, enhanceGlass, enhanceInput, enhanceMenu, enhanceSlider, enhanceSwitch, enhanceTabBar };
})();

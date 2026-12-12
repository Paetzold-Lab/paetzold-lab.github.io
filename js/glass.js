/* Liquid-glass controls. Interaction works independently of SVG refraction.
   Chromium can run an SVG filter inside backdrop-filter, so there each glass
   control gets a displacement map shaped like its own outline: near the rim the
   backdrop is pulled toward the centre along a circular-arc profile, the way the
   edge of a convex lens bends what lies behind it. style.css reads the filter
   from --glass-lens. Other browsers, touch-only devices (like the depth motion
   in motion.js, to spare phone GPUs) and reduced transparency keep the plain
   frosted glass. */

(() => {
  const chromium = navigator.userAgentData?.brands?.some(entry => entry.brand === "Chromium");
  const canRefract = chromium && window.CSS?.supports?.("backdrop-filter", "url(#glass) blur(1px)") &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  const SELECTOR = ".carousel-arrow, .carousel-indicators, .hero-btn.secondary, .pub-scroll-btn, .paper-zoom-close";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const reducedTransparency = window.matchMedia("(prefers-reduced-transparency: reduce)");
  const filters = new Map();
  const tracked = new WeakSet();
  let defs = null;

  const sizeObserver = new ResizeObserver(entries => entries.forEach(entry => applyLens(entry.target)));

  function ensureDefs() {
    if (defs) return defs;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
    defs = document.createElementNS(SVG_NS, "defs");
    svg.append(defs);
    document.body.append(svg);
    return defs;
  }

  function radiusOf(element, width, height) {
    const raw = getComputedStyle(element).borderTopLeftRadius;
    const value = parseFloat(raw) || 0;
    const radius = raw.endsWith("%") ? value / 100 * Math.min(width, height) : value;
    return Math.min(radius, width / 2, height / 2);
  }

  /* R and G hold the x and y pull (0.5 = none). Inside a rounded rectangle the
     signed distance to the outline gives the depth below the rim; the bezel
     profile 1 - sqrt((2 - t) t) is 1 at the rim and falls to 0 one bezel in. */
  function displacementMap(width, height, radius, bezel) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    const image = context.createImageData(width, height);
    const halfX = width / 2;
    const halfY = height / 2;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const px = x + 0.5 - halfX;
        const py = y + 0.5 - halfY;
        const qx = Math.abs(px) - (halfX - radius);
        const qy = Math.abs(py) - (halfY - radius);
        const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
        const depth = Math.max(0, -(outside + Math.min(Math.max(qx, qy), 0) - radius));
        const t = Math.min(depth / bezel, 1);
        const pull = 1 - Math.sqrt((2 - t) * t);
        let nx = 0;
        let ny = 0;
        if (qx > 0 && qy > 0) {
          nx = qx / outside * Math.sign(px);
          ny = qy / outside * Math.sign(py);
        } else if (qx > qy) {
          nx = Math.sign(px);
        } else {
          ny = Math.sign(py);
        }
        const index = (y * width + x) * 4;
        image.data[index] = Math.round(128 - 127 * nx * pull);
        image.data[index + 1] = Math.round(128 - 127 * ny * pull);
        image.data[index + 2] = 128;
        image.data[index + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    return canvas.toDataURL("image/png");
  }

  function lensFilter(width, height, radius) {
    const key = `${width}x${height}r${Math.round(radius)}`;
    if (filters.has(key)) return filters.get(key);
    const short = Math.min(width, height);
    const bezel = Math.max(6, Math.min(radius || short / 2, short / 2) * 0.8);
    const strength = Math.min(14, bezel * 0.6);
    const id = `glass-lens-${key}`;
    const filter = document.createElementNS(SVG_NS, "filter");
    filter.id = id;
    filter.setAttribute("x", "0");
    filter.setAttribute("y", "0");
    filter.setAttribute("width", String(width));
    filter.setAttribute("height", String(height));
    filter.setAttribute("filterUnits", "userSpaceOnUse");
    filter.setAttribute("primitiveUnits", "userSpaceOnUse");
    filter.setAttribute("color-interpolation-filters", "sRGB");
    const map = document.createElementNS(SVG_NS, "feImage");
    map.setAttribute("href", displacementMap(width, height, radius, bezel));
    map.setAttribute("x", "0");
    map.setAttribute("y", "0");
    map.setAttribute("width", String(width));
    map.setAttribute("height", String(height));
    map.setAttribute("preserveAspectRatio", "none");
    map.setAttribute("result", "map");
    const displace = document.createElementNS(SVG_NS, "feDisplacementMap");
    displace.setAttribute("in", "SourceGraphic");
    displace.setAttribute("in2", "map");
    displace.setAttribute("scale", String(strength * 2));
    displace.setAttribute("xChannelSelector", "R");
    displace.setAttribute("yChannelSelector", "G");
    filter.append(map, displace);
    ensureDefs().append(filter);
    const value = `url(#${id})`;
    filters.set(key, value);
    return value;
  }

  function applyLens(element) {
    const width = Math.round(element.offsetWidth);
    const height = Math.round(element.offsetHeight);
    if (reducedTransparency.matches || width < 8 || height < 8 || width * height > 160000) {
      element.style.removeProperty("--glass-lens");
      return;
    }
    element.style.setProperty("--glass-lens", lensFilter(width, height, radiusOf(element, width, height)));
  }

  function scan() {
    document.querySelectorAll(SELECTOR).forEach(element => {
      if (tracked.has(element)) return;
      tracked.add(element);
      sizeObserver.observe(element);
    });
  }

  // Keep the actual links and buttons in place. The moving lens is drawn by
  // the track, so hit testing, focus order and accessible names stay native.
  const BUTTON = ".hero-btn, .carousel-arrow, .pub-scroll-btn, .paper-zoom-close, .search-btn, .overlay-close, .gallery-controls button, .collaborators .scroll-btn, .legal-popup-close";
  const ITEM = ".top-nav a, .carousel-indicators .dot";
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
  let press = null;
  let cancelClick = null;

  // Exact damped-spring step. Retargeting preserves velocity, including when
  // the pointer reverses mid-flight. Sleep once the last fraction of a pixel settles.
  function spring(initial, paint) {
    const value = initial.slice();
    const velocity = initial.map(() => 0);
    let target = initial;
    let frame = 0;
    let previous = 0;
    let damping, frequency;

    function step(now) {
      const dt = clamp((now - previous) / 1000, 0, 0.064);
      previous = now;
      const decay = Math.exp(-damping * dt);
      const c = Math.cos(frequency * dt);
      const s = Math.sin(frequency * dt);
      let moving = false;
      for (let i = 0; i < value.length; i++) {
        const d = value[i] - target[i];
        const b = (velocity[i] + damping * d) / frequency;
        const next = decay * (d * c + b * s);
        velocity[i] = decay * frequency * (b * c - d * s) - damping * next;
        value[i] = target[i] + next;
        if (Math.abs(next) > 0.025 || Math.abs(velocity[i]) > 0.5) moving = true;
      }
      frame = 0;
      if (!moving || reducedMotion.matches) return set(target, true);
      paint(value, velocity);
      frame = requestAnimationFrame(step);
    }

    function set(goal, immediate = false, drag = 20, rate = 19, impulse = 0) {
      // Give even a tap shorter than one frame a little weight.
      velocity[velocity.length - 1] += impulse;
      target = goal;
      damping = drag;
      frequency = rate;
      if (immediate || reducedMotion.matches) {
        cancelAnimationFrame(frame);
        frame = 0;
        velocity.fill(0);
        value.splice(0, value.length, ...target);
        paint(value, velocity);
      } else if (!frame) {
        previous = performance.now();
        frame = requestAnimationFrame(step);
      }
    }
    return set;
  }

  const tracks = new WeakMap();
  const pulls = new WeakMap();

  function initTrack(element) {
    if (!element) return;
    const nav = element.closest(".top-nav");
    const base = nav ? 80 : 44;
    const track = { element, items: [] };
    // Keep deformation independent from position. A finger controls the
    // centre directly while the rim lags slightly, even during a reversal.
    const shape = spring([0, 0], ([lean, lift]) => {
      element.style.setProperty("--glint", (32 + lean) + "%");
      element.style.setProperty("--lift", String(1 + lift / 100));
    });
    const relax = () => shape([0, 0], false, 16, 24);
    tracks.set(element, track);

    // Both faces use one fixed-size lens. No width layouts or new SVG maps
    // while crossing labels of different lengths.
    const aim = spring([0, base], ([center, width], [speed]) => {
      const stretch = Math.min(0.21, Math.abs(speed) / 7200);
      const w = Math.min(track.width, width * (1 + stretch));
      const left = clamp(center - w / 2, 0, track.width - w);
      element.style.setProperty("--lens-transform",
        `translate3d(${left}px, 0, 0) scale(${w / base}, ${1 - stretch * 0.35})`);
    });
    if (nav && canRefract && !reducedTransparency.matches) {
      element.style.setProperty("--label-lens", lensFilter(base, 44, 22));
    }

    function select(item, immediate = false) {
      if (item) aim([item.center, item.width], immediate);
    }
    track.reset = (immediate = false) => {
      if (press?.track !== track) select(track.items.find(item => item.node.matches(".active")), immediate);
    };
    function measure() {
      const bounds = element.getBoundingClientRect();
      track.width = bounds.width;
      track.items = [...element.querySelectorAll(ITEM)].map(node => {
        const box = node.getBoundingClientRect();
        return { node, center: box.left + box.width / 2 - bounds.left, width: box.width };
      });
      // Keep native horizontal scrolling at high text zoom.
      const last = track.items.at(-1);
      const fits = last && (!nav || last.center + last.width / 2 <= nav.clientWidth + 1);
      element.classList.toggle("glass-track", Boolean(fits));
      track.reset(true);
      if (press?.track !== track) shape([0, 0], true);
    }

    track.select = node => select(track.items.find(item => item.node === node));
    track.grab = (control, x) => {
      const item = track.items.find(item => item.node === control);
      track.left = element.getBoundingClientRect().left;
      track.grip = item.center - (x - track.left);
      select(item);
      track.lastX = x;
      shape([clamp(-track.grip, -24, 48), nav ? 9 : 35], false, 24, 24, 170);
    };
    track.relax = relax;
    if (nav) {
      element.addEventListener("pointermove", event => {
        if (press || event.pointerType !== "mouse" || reducedMotion.matches) return;
        const item = track.items.find(item => item.node === event.target);
        if (item) shape([clamp((event.offsetX - item.width / 2) * 1.2 + 16, -24, 58), 2]);
      }, { passive: true });
    }
    track.drag = (x, dx) => {
      // Ease out an off-centre grip. A direct drag has no animation delay.
      const local = x - track.left;
      const items = track.items;
      const center = clamp(local + track.grip * Math.exp(-Math.abs(dx) / 30),
        items[0].center, items.at(-1).center);
      let index = 0;
      while (index < items.length - 1 && items[index + 1].center <= center) index++;
      const a = items[index], b = items[index + 1] || a;
      const t = a === b ? 0 : clamp((center - a.center) / (b.center - a.center), 0, 1);
      const choice = t < 0.5 ? a : b;
      const blend = t * t * (3 - 2 * t);
      const width = a.width + (b.width - a.width) * blend + 24 * t * (1 - t);
      if (reducedMotion.matches) select(choice, true);
      else {
        const lag = clamp((x - track.lastX) * 1.8, -24, 46);
        track.lastX = x;
        shape([16 + lag, nav ? 9 : 35], false, 24, 24);
        aim([center, width], true);
      }
      return choice.node;
    };

    new ResizeObserver(measure).observe(element);
    if (nav) {
      const preview = event => {
        if (!press && element.classList.contains("glass-track")) {
          track.select(event.target);
        }
      };
      element.addEventListener("pointerover", event => {
        if (event.pointerType === "mouse") preview(event);
      });
      element.addEventListener("pointerleave", () => {
        if (press?.track !== track) relax();
        track.reset();
      });
      element.addEventListener("focusin", preview);
      element.addEventListener("focusout", () => track.reset());
      window.addEventListener("pageshow", measure);
    } else {
      // Remeasure only when slides arrive. Autoplay, swipes and keyboard
      // selection move the existing lens without reading layout.
      new MutationObserver(records => {
        if (records.some(record => record.type === "childList")) measure();
        else track.reset();
      }).observe(element, { childList: true, subtree: true, attributeFilter: ["aria-current"] });
    }
    measure();
  }

  function pullFor(control) {
    if (!pulls.has(control)) {
      pulls.set(control, spring([0, 0, 0], ([x, y, pressure]) => {
        const rest = !x && !y && !pressure;
        const size = 1 - pressure / 100;
        control.style.translate = rest ? "" : `${x}px ${y}px`;
        control.style.scale = rest ? "" : `${size + Math.abs(x) / 105} ${size + Math.abs(y) / 105}`;
      }));
    }
    return pulls.get(control);
  }

  let hoverTarget, hoverBox;
  function light(element, event, box) {
    const x = clamp((event.clientX - box.left) / box.width, 0, 1);
    const y = clamp((event.clientY - box.top) / box.height, 0, 1);
    element.style.setProperty("--light-x", x * 100 + "%");
    element.style.setProperty("--light-y", y * 100 + "%");
  }

  function move(event) {
    if (!press) {
      if (event.pointerType !== "mouse" || reducedMotion.matches) return;
      const hover = event.target.closest?.(BUTTON + ", a.search-result-item");
      if (hover !== hoverTarget) {
        hoverTarget = hover;
        hoverBox = hover?.getBoundingClientRect();
      }
      if (hover) light(hover, event, hoverBox);
      return;
    }
    if (event.pointerId !== press.id) return;
    // A mouse released outside the browser may re-enter without a pointerup.
    if (event.type === "pointermove" && event.pointerType === "mouse" && !event.buttons) {
      finish(event);
      return;
    }
    const { track, control, x, y } = press;
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    const distance = Math.hypot(dx, dy);
    if (distance > 9) press.dragged = true;
    if (track) {
      if (Math.abs(dx) > 3 || press.choice) press.choice = track.drag(event.clientX, dx);
    } else if (!reducedMotion.matches) {
      light(control, event, press.box);
      const gain = 17 / (distance + 36);
      pullFor(control)([dx * gain, dy * gain, 5], false, 55, 30, event.type === "pointerdown" ? 260 : 0);
    }
  }

  function finish(event) {
    if (!press || (event.pointerId != null && event.pointerId !== press.id)) return;
    if (event.type === "pointerup") move(event);
    const { control, track, choice, dragged, id } = press;
    press = null;
    (track?.element || control).classList.remove("glass-held");
    if (event.type !== "pointerup" && control.hasPointerCapture(id)) control.releasePointerCapture(id);
    if (track) track.relax();
    else pulls.get(control)?.([0, 0, 0], false, 15, 24);
    // Keep the destination lit while a normal link click loads the next page.
    if (track && !dragged && event.type === "pointerup") {
      track.select(control);
      return;
    }
    if (dragged && event.type === "pointerup") {
      // Suppress the captured native click. Only a release on the track selects.
      cancelClick = control;
      if (track && choice) {
        const rect = track.element.getBoundingClientRect();
        if (event.clientX >= rect.left && event.clientX <= rect.right &&
            event.clientY >= rect.top - 10 && event.clientY <= rect.bottom + 10) {
          track.select(choice);
          choice.focus({ preventScroll: true });
          choice.click();
          return;
        }
      }
    }
    track?.reset();
  }

  function initInteractions() {
    document.addEventListener("header-loaded", () => initTrack(document.querySelector(".top-nav ul")));
    initTrack(document.querySelector(".carousel-indicators"));
    document.addEventListener("pointerdown", event => {
      if (!event.isTrusted || !event.isPrimary || event.button !== 0 || press) return;
      cancelClick = null;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const control = event.target.closest?.(BUTTON + ", " + ITEM);
      if (!control || control.matches(":disabled")) return;
      const track = tracks.get(control.closest(".glass-track"));
      if (!track && control.matches(ITEM)) return;
      press = { control, track, id: event.pointerId, x: event.clientX, y: event.clientY };
      control.setPointerCapture(event.pointerId);
      if (track) track.grab(control, event.clientX);
      else {
        press.box = control.getBoundingClientRect();
        move(event);
      }
      (track?.element || control).classList.add("glass-held");
    });
    document.addEventListener("dragstart", event => {
      if (press?.control.contains(event.target)) event.preventDefault();
    });
    document.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("scroll", () => { hoverTarget = null; }, { capture: true, passive: true });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      document.addEventListener(type, finish);
    }
    window.addEventListener("blur", finish);
    document.addEventListener("click", event => {
      if (!event.detail || !cancelClick?.contains(event.target)) return;
      cancelClick = null;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  function start() {
    initInteractions();
    if (!canRefract) return;
    scan();
    document.addEventListener("hero-ready", scan, { once: true });
    reducedTransparency.addEventListener("change", () => {
      document.querySelectorAll(SELECTOR).forEach(element => tracked.has(element) && applyLens(element));
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();

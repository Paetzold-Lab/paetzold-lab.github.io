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
  let scanQueued = false;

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
    scanQueued = false;
    document.querySelectorAll(SELECTOR).forEach(element => {
      if (tracked.has(element)) return;
      tracked.add(element);
      sizeObserver.observe(element);
    });
  }

  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(scan);
  }

  // Keep the actual links and buttons in place. The moving lens is drawn by
  // the track, so hit testing, focus order and accessible names stay native.
  const BUTTON = ".hero-btn, .carousel-arrow, .pub-scroll-btn, .paper-zoom-close, .search-btn, .overlay-close";
  const ITEM = ".top-nav a, .carousel-indicators .dot";
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
  let press = null;
  let cancelClick = null;

  function positionLens(track, item, x) {
    const bounds = track.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    const width = box.width;
    const center = x ?? box.left + width / 2;
    const left = clamp(center - bounds.left - width / 2, 0, bounds.width - width);
    track.style.setProperty("--lens-left", left + "px");
    track.style.setProperty("--lens-width", width + "px");
    if (canRefract && !reducedTransparency.matches && track.matches(".top-nav ul") && width > 0) {
      track.style.setProperty("--label-lens", lensFilter(Math.round(width), 44, 22));
    }
  }

  function initTrack(track) {
    if (!track) return;
    const nav = track.closest(".top-nav");
    const reset = () => {
      if (press?.track === track) return;
      const selected = track.querySelector(".active");
      // A narrow header may need native horizontal scrolling at high text zoom.
      const fits = selected && (!nav || track.lastElementChild.getBoundingClientRect().right -
        track.getBoundingClientRect().left <= nav.clientWidth + 1);
      track.classList.toggle("glass-track", Boolean(fits));
      if (fits) positionLens(track, selected);
    };
    new ResizeObserver(reset).observe(track);
    if (nav) {
      const preview = event => {
        const link = event.target.closest("a");
        if (link && !press && track.classList.contains("glass-track")) positionLens(track, link);
      };
      track.addEventListener("pointerover", event => {
        if (event.pointerType === "mouse") preview(event);
      });
      track.addEventListener("pointerleave", reset);
      track.addEventListener("focusin", preview);
      track.addEventListener("focusout", reset);
      window.addEventListener("pageshow", reset);
    } else {
      // Indicators arrive asynchronously and aria-current changes on autoplay,
      // swipes, keyboard selection, and clicks.
      new MutationObserver(reset).observe(track, {
        childList: true, subtree: true, attributeFilter: ["aria-current"]
      });
    }
    reset();
  }

  function light(element, event) {
    const box = element.getBoundingClientRect();
    const x = clamp((event.clientX - box.left) / box.width, 0, 1);
    const y = clamp((event.clientY - box.top) / box.height, 0, 1);
    element.style.setProperty("--light-x", x * 100 + "%");
    element.style.setProperty("--light-y", y * 100 + "%");
  }

  function move(event) {
    if (!press) {
      if (event.pointerType !== "mouse" || reducedMotion.matches) return;
      const hover = event.target.closest(BUTTON + ", a.search-result-item");
      if (hover) light(hover, event);
      return;
    }
    if (event.pointerId !== press.id) return;
    const { track, control, x, y } = press;
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    const distance = Math.hypot(dx, dy);
    if (distance > 9) press.dragged = true;
    if (track) {
      if (!press.dragged) return;
      // Compare with the fixed button boxes even while the lens is between them.
      let closest = Infinity;
      for (const item of track.querySelectorAll(ITEM)) {
        const box = item.getBoundingClientRect();
        const gap = Math.max(box.left - event.clientX, event.clientX - box.right, 0);
        if (gap < closest) {
          closest = gap;
          press.choice = item;
        }
        if (!gap) break;
      }
      if (press.choice) positionLens(track, press.choice, reducedMotion.matches ? undefined : event.clientX);
    } else if (!reducedMotion.matches) {
      light(control, event);
      // Rubber-band resistance limits travel even if dragged off the page.
      const gain = 15 / (distance + 38);
      control.style.setProperty("--pull-x", dx * gain + "px");
      control.style.setProperty("--pull-y", dy * gain + "px");
      control.style.setProperty("--stretch-x", 0.965 + Math.abs(dx) * gain / 95);
      control.style.setProperty("--stretch-y", 0.965 + Math.abs(dy) * gain / 95);
    }
  }

  function finish(event) {
    if (!press || (event.pointerId != null && event.pointerId !== press.id)) return;
    if (event.type === "pointerup") move(event);
    const { control, track, choice, dragged, id } = press;
    press = null;
    (track || control).classList.remove("glass-held");
    if (event.type === "blur" && control.hasPointerCapture(id)) control.releasePointerCapture(id);
    if (track) {
      const active = track.querySelector(".active");
      if (active) positionLens(track, active);
    }
    if (!dragged || event.type !== "pointerup") return;
    // Capture targets the original control on release. Discard that click,
    // then commit a scrub only if released on the track.
    cancelClick = control;
    if (track && choice) {
      const rect = track.getBoundingClientRect();
      if (event.clientX >= rect.left && event.clientX <= rect.right &&
          event.clientY >= rect.top - 10 && event.clientY <= rect.bottom + 10) {
        choice.focus({ preventScroll: true });
        choice.click();
      }
    }
  }

  function initInteractions() {
    document.addEventListener("header-loaded", () => initTrack(document.querySelector(".top-nav ul")));
    initTrack(document.querySelector(".carousel-indicators"));
    document.addEventListener("pointerdown", event => {
      if (!event.isTrusted || !event.isPrimary || event.button !== 0 || press) return;
      cancelClick = null;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const control = event.target.closest(BUTTON + ", " + ITEM);
      if (!control || control.matches(":disabled")) return;
      const track = control.closest(".glass-track");
      if (!track && control.matches(ITEM)) return;
      press = { control, track, id: event.pointerId, x: event.clientX, y: event.clientY };
      control.setPointerCapture(event.pointerId);
      (track || control).classList.add("glass-held");
      if (track) positionLens(track, control);
      else move(event);
    });
    document.addEventListener("dragstart", event => {
      if (press?.control.contains(event.target)) event.preventDefault();
    });
    document.addEventListener("pointermove", move, { passive: true });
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
    // The banner slides and their buttons are rendered after the publication data loads.
    new MutationObserver(queueScan).observe(document.body, { childList: true, subtree: true });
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

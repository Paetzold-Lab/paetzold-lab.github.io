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

  // Drawing a lens takes several milliseconds, so each one waits for an idle
  // moment after the first paint. Until then the plain frosted glass shows.
  const whenIdle = window.requestIdleCallback
    ? run => requestIdleCallback(run, { timeout: 1500 })
    : run => setTimeout(run, 200);
  const waiting = new Set();
  const drawNext = () => {
    const [element] = waiting;
    if (!element) return;
    waiting.delete(element);
    applyLens(element);
    if (waiting.size) whenIdle(drawNext);
  };
  const sizeObserver = new ResizeObserver(entries => {
    const scheduled = waiting.size > 0;
    entries.forEach(entry => waiting.add(entry.target));
    if (!scheduled) whenIdle(drawNext);
  });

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
    // Sample at screen density so the rim stays smooth on Retina displays.
    const density = Math.min(2, Math.max(1, Math.ceil(devicePixelRatio || 1)));
    const columns = width * density;
    const rows = height * density;
    canvas.width = columns;
    canvas.height = rows;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const image = context.createImageData(columns, rows);
    const halfX = width / 2;
    const halfY = height / 2;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const px = (x + 0.5) / density - halfX;
        const py = (y + 0.5) / density - halfY;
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
        const index = (y * columns + x) * 4;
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

  // Keep links and page buttons in place so hit testing and focus stay native.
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

    function set(goal, immediate = false, drag = 20, rate = 19, impulse = 0, launch) {
      if (launch) velocity.splice(0, velocity.length, ...launch);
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

  // A page control is one optical surface. The marks only change emphasis.
  // Interpolate across the seam without lighting the intervening pages.
  function pageGlass(track) {
    const { element } = track;
    const light = spring([26, 0, 0], ([x, pressure, y]) => {
      element.style.setProperty("--reflection", x.toFixed(2) + "%");
      element.style.setProperty("--pressure", (pressure / 100).toFixed(3));
      element.style.setProperty("--drift", y.toFixed(2) + "px");
    });
    function highlight(position, scrubbing) {
      const count = track.items.length;
      const page = ((position % count) + count) % count;
      element.classList.toggle("is-scrubbing", scrubbing);
      track.items.forEach((item, i) => {
        const d = Math.abs(i - page);
        const t = Math.max(0, 1 - Math.min(d, count - d));
        const weight = t * t * (3 - 2 * t);
        if (item.weight === weight) return;
        item.weight = weight;
        item.node.style.setProperty("--weight", weight.toFixed(3));
      });
    }
    const rest = immediate => light([26, 0, 0], immediate, 19, 20);
    element.addEventListener("slide-pan", event => {
      if (!press && track.items.length && !reducedMotion.matches) highlight(event.detail, true);
    });
    element.addEventListener("pointerenter", () => {
      if (!press) track.left = element.getBoundingClientRect().left;
    });
    element.addEventListener("pointermove", event => {
      if (press || event.pointerType !== "mouse" || reducedMotion.matches) return;
      light([100 * (event.clientX - track.left) / track.width, 12, 0], false, 32, 21);
    }, { passive: true });
    element.addEventListener("pointerleave", () => {
      if (press?.track !== track) rest(false);
    });
    return {
      select(item, immediate) {
        highlight(item.index, false);
        rest(immediate);
      },
      drag(position, x, dy) {
        highlight(position, true);
        light([100 * x / track.width, 100, 1.5 * Math.tanh(dy / 18)], false, 31, 24);
      }
    };
  }

  function initTrack(element) {
    if (!element || tracks.has(element)) return;
    const nav = element.closest(".top-nav");
    const base = 80;
    const track = { element, items: [] };
    tracks.set(element, track);
    const pager = nav ? null : pageGlass(track);

    // The centre is kinematic under the finger. Only the rim has inertia.
    // Its displacement from the centre drives both stretch and reflected light.
    let center = 0, width = base, tail = 0, lift = 0, shift = 0;
    function draw() {
      const lag = Math.tanh((center - tail) / 52);
      const stretch = Math.abs(lag) * 0.15;
      const room = Math.min(center, track.width - center);
      const inset = track.height >= 48 ? 4 : 3;
      const h = Math.min(track.height - 2, (track.height - 2 * inset) * (1 + lift / 100)) * (1 - stretch * .54);
      const gutter = (track.height - h) / 2;
      const w = Math.min(width * (1 + stretch), Math.max(width * .76, 2 * (room - gutter)), track.width - 2 * gutter);
      const left = clamp(center - w / 2, gutter, track.width - w - gutter);
      const light = 32 + 30 * (center / track.width) - lag * 24;
      element.style.setProperty("--glint", light.toFixed(2) + "%");
      // Compensate for the transform so each end remains a semicircle.
      element.style.setProperty("--lens-radius", (h / 2 * base / w).toFixed(3) + "px");
      element.style.setProperty("--lens-transform",
        `translate3d(${left}px, ${shift}px, 0) scale(${w / base}, ${h / 44})`);
    }
    const rim = spring([0, 0, 0], ([x, height, y]) => {
      shift = y;
      tail = x;
      lift = height;
      draw();
    });
    const aim = spring([0, base], ([x, size]) => {
      center = x;
      width = size;
      draw();
    });
    if (nav && canRefract && !reducedTransparency.matches) {
      whenIdle(() => element.style.setProperty("--label-lens", lensFilter(base, 44, 22)));
    }

    function select(item, immediate = false, velocity = 0) {
      if (!item) return;
      if (pager) return pager.select(item, immediate);
      const speed = clamp(velocity * .32, -480, 480);
      aim([item.center, item.width], immediate, 23, 17, 0, speed ? [speed, 0] : null);
      rim([item.center, 0, 0], immediate, 19, 20);
    }
    // The link whose page is loading. The lens waits there until the new page arrives.
    let leaving = null;
    track.reset = (immediate = false) => {
      if (press?.track === track) return;
      const focused = nav && track.items.find(item => item.node === leaving || showsFocus(item.node));
      select(focused || track.items.find(item => item.node.matches(".active")), immediate);
    };
    function measure() {
      track.stopHover?.();
      const bounds = element.getBoundingClientRect();
      track.width = bounds.width;
      track.height = bounds.height;
      track.left = bounds.left;
      track.items = [...element.querySelectorAll(ITEM)].map((node, index) => {
        const box = node.getBoundingClientRect();
        return { node, index, center: box.left + box.width / 2 - bounds.left, width: box.width };
      });
      // Keep native horizontal scrolling at high text zoom.
      const last = track.items.at(-1);
      const fits = last && track.width && (!nav || last.center + last.width / 2 <= nav.clientWidth + 1);
      element.classList.toggle("glass-track", Boolean(fits));
      if (press?.track === track) finish({ type: "resize" });
      if (fits) track.reset(true);
    }

    // The label under x, and the two labels around it.
    function locate(x) {
      const items = track.items;
      const bounded = clamp(x, items[0].center, items.at(-1).center);
      let index = 0;
      while (index + 1 < items.length && items[index + 1].center <= bounded) index++;
      const a = items[index], b = items[index + 1] || a;
      const t = a === b ? 0 : (bounded - a.center) / (b.center - a.center);
      // Keep real hit areas intact. Split only the gap between the labels.
      const boundary = (a.center + a.width / 2 + b.center - b.width / 2) / 2;
      return { a, b, t, index, bounded, choice: bounded < boundary ? a : b };
    }
    // Distance from the pointer to the lens when a drag begins. It fades to zero.
    let gap = 0, held = null;
    const close = spring([0], ([rest]) => {
      gap = rest;
      if (held?.moving) follow(held.x, true, held.dy);
    });
    function follow(finger, held, dy = 0) {
      const { choice } = locate(finger);
      const local = finger + gap;
      const { a, b, t, index, bounded } = locate(local);
      if (reducedMotion.matches) select(choice, true);
      else if (pager) pager.drag(index + t, bounded, dy);
      else {
        const blend = t * t * (3 - 2 * t);
        const size = a.width + (b.width - a.width) * blend;
        // Compress against the ends instead of abruptly stopping there.
        const edge = size * .12;
        const x = bounded + edge * Math.tanh((local - bounded) / edge);
        aim([x, size], true);
        const rise = held ? 8 : 3;
        const y = Math.tanh(dy / 24);
        rim([x, rise, y], false, 33, 24);
      }
      return choice.node;
    }
    track.letGo = () => { held = null; close([0], true); };
    track.select = (node, speed) => select(track.items.find(item => item.node === node), false, speed);
    track.grab = x => {
      leaving = null;
      track.stopHover?.();
      track.left = element.getBoundingClientRect().left;
      const local = x - track.left;
      const { choice } = locate(local);
      // A press on the label under the lens leaves the lens there until the pointer
      // really drags. Anywhere else it answers at once, as on touch.
      const apart = center - local;
      const near = nav && !reducedMotion.matches && Math.abs(apart) < choice.width / 2;
      held = { start: local, x: local, dy: 0, moving: !near };
      close([near ? apart : 0], true);
      if (!near) return follow(local, true);
      rim([center, 8, 0], false, 33, 24);
      return choice.node;
    };
    track.drag = (x, dy) => {
      const local = x - track.left;
      if (!held.moving && Math.abs(local - held.start) < 4) return locate(local).choice.node;
      held.x = local;
      held.dy = dy;
      if (!held.moving) {
        held.moving = true;
        close([0], false, 52, 19);
      }
      return follow(local, true, dy);
    };

    new ResizeObserver(measure).observe(element);
    if (nav) {
      // A moving mouse owns the centre. When it pauses, ease the small
      // remaining offset back to the label. Release that offset smoothly on
      // the first movement so there is no jump when leaving a resting label.
      let hoverX, offset = 0, idle, resting;
      const magnet = spring([0], ([bias]) => {
        offset = bias;
        if (hoverX != null) follow(hoverX + offset, false);
      });
      track.stopHover = () => {
        clearTimeout(idle);
        resting = null;
        hoverX = null;
        magnet([0], true);
      };
      element.addEventListener("pointermove", event => {
        if (press || event.buttons || event.pointerType !== "mouse" ||
            reducedMotion.matches || !element.classList.contains("glass-track")) return;
        if (hoverX == null) {
          track.left = element.getBoundingClientRect().left;
          const gap = center - (event.clientX - track.left);
          if (Math.abs(gap) > 12) magnet([gap], true);
        }
        const x = event.clientX - track.left;
        // Ignore hand tremor once attached, without delaying a new drag.
        if (resting?.node === event.target && Math.abs(x - hoverX) < 3) return;
        hoverX = x;
        const nearest = follow(x + offset, false);
        if (offset || resting) magnet([0], false, 52, 19);
        resting = null;
        clearTimeout(idle);
        idle = setTimeout(() => {
          const item = track.items.find(item => item.node === event.target) ||
            track.items.find(item => item.node === nearest);
          resting = item;
          if (item) magnet([item.center - hoverX], false, 23, 17);
        }, 110);
      }, { passive: true });
      element.addEventListener("pointerleave", () => {
        track.stopHover();
        track.reset();
      });
      element.addEventListener("click", event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const link = leaving = event.target.closest("a");
        if (!link) return;
        track.select(link);
        // Still here much later means that the loading was stopped.
        setTimeout(() => {
          if (leaving !== link) return;
          leaving = null;
          track.reset();
        }, 8000);
      });
      element.addEventListener("focusin", event => {
        if (!press && showsFocus(event.target)) {
          track.stopHover();
          track.select(event.target);
        }
      });
      element.addEventListener("focusout", () => track.reset());
      window.addEventListener("pageshow", () => { leaving = null; measure(); });
      // The Safari address bar changes viewport height throughout a scroll.
      // Recalculate horizontal label positions only on a width change.
      let viewportWidth = innerWidth;
      window.addEventListener("resize", () => {
        if (innerWidth === viewportWidth) return;
        viewportWidth = innerWidth;
        measure();
      });
    } else {
      new MutationObserver(records => {
        if (records.some(record => record.type === "childList")) measure();
        else track.reset();
      }).observe(element, { childList: true, subtree: true, attributeFilter: ["aria-current"] });
    }
    measure();
  }

  function pullFor(control) {
    if (!pulls.has(control)) {
      let x = 0, y = 0, pressure = 0;
      function draw() {
        const rest = !x && !y && !pressure;
        const size = 1 - pressure / 100;
        const strain = (Math.abs(x) - Math.abs(y)) / 270;
        control.style.translate = rest ? "" : `${x}px ${y}px`;
        control.style.scale = rest ? "" : `${size + strain} ${size - strain}`;
      }
      const offset = spring([0, 0], ([dx, dy]) => {
        x = dx;
        y = dy;
        draw();
      });
      const depth = spring([0], ([amount]) => {
        pressure = amount;
        draw();
      });
      const radius = 16;
      let originX, originY, startX, startY;
      pulls.set(control, {
        grab() {
          // Re-grabbing a returning button should catch it where it is.
          offset([x, y], true);
          originX = x;
          originY = y;
          // Undo the resistance curve before adding new displacement.
          // This keeps the grab continuous even near the elastic limit.
          const ratio = Math.min(.9999, Math.hypot(x, y) / radius);
          const inverse = ratio ? Math.atanh(ratio) / ratio : 1;
          startX = x * inverse;
          startY = y * inverse;
          depth([4], false, 34, 22, 150);
        },
        move(dx, dy, event, box) {
          const u = startX + dx, v = startY + dy;
          const distance = Math.hypot(u, v);
          const gain = distance ? radius * Math.tanh(distance / radius) / distance : 1;
          offset([u * gain, v * gain], true);
          light(control, event, box, x - originX, y - originY);
        },
        release(vx, vy) {
          const give = Math.max(0, 1 - (x * x + y * y) / (radius * radius));
          const speed = v => clamp(v * give, -240, 240);
          offset([0, 0], false, 16, 22, 0, [speed(vx), speed(vy)]);
          depth([0], false, 18, 23);
        }
      });
    }
    return pulls.get(control);
  }

  let hoverTarget, hoverBox;
  function light(element, event, box, shiftX = 0, shiftY = 0) {
    const x = clamp((event.clientX - box.left - shiftX) / box.width, 0, 1);
    const y = clamp((event.clientY - box.top - shiftY) / box.height, 0, 1);
    element.style.setProperty("--light-x", x * 100 + "%");
    element.style.setProperty("--light-y", y * 100 + "%");
  }

  function move(event) {
    if (!press) {
      if (event.pointerType !== "mouse" || reducedMotion.matches) return;
      const hover = event.target.closest?.(BUTTON + ", .search-field, .submit-btn");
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
    if (event.type === "pointermove") press.velocity.move(event);
    if (track && press.touch && !press.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      press.axis = Math.abs(dx) > Math.abs(dy) * 1.12 ? "x" : "y";
    }
    if (press.axis === "y") {
      press.dragged = true;
      press.choice = null;
      return;
    }
    if (press.axis === "x" || Math.hypot(dx, dy) > 9) press.dragged = true;
    if (track) press.choice = track.drag(event.clientX, dy);
    else if (press.box && !reducedMotion.matches) {
      pullFor(control).move(dx, dy, event, press.box);
    }
  }

  function finish(event) {
    if (!press || (event.pointerId != null && event.pointerId !== press.id)) return;
    if (event.type === "lostpointercapture" && event.target !== press.control) return;
    const released = event.type === "pointerup";
    if (released) move(event);
    const { control, track, choice, dragged, id, velocity, previousFocus, touch } = press;
    const [vx, vy] = released ? velocity.release(event) : [0, 0];
    press = null;
    track?.letGo?.();
    hoverTarget = null;
    (track?.element || control).classList.remove("glass-held");
    if (!released && control.hasPointerCapture(id)) control.releasePointerCapture(id);
    if (!track) pulls.get(control)?.release(vx, vy);

    // A tap stays native, including keyboard activation and link semantics.
    if (released && !dragged && control !== track?.element) {
      track?.select(control);
      return;
    }
    cancelClick = track?.element || control;
    if (released && track && choice) {
      const rect = track.element.getBoundingClientRect();
      // A thumb drifts off the small dot bar while its last dot is still lit.
      const slack = track.element.closest(".top-nav") ? 10 : 44;
      if (event.clientX >= rect.left - slack && event.clientX <= rect.right + slack &&
          event.clientY >= rect.top - slack && event.clientY <= rect.bottom + slack) {
        if (!touch) choice.focus({ preventScroll: true });
        track.select(choice, vx);
        choice.click();
        return;
      }
    }
    if (track && document.activeElement === control && previousFocus !== control) {
      // Escape can switch a pointer-focused link to :focus-visible.
      // Return that temporary focus before choosing the resting lens.
      control.blur();
      if (previousFocus !== document.body) previousFocus?.focus({ preventScroll: true });
    }
    track?.reset();
  }

  function initInteractions() {
    document.addEventListener("header-loaded", () => initTrack(document.querySelector(".top-nav ul")));
    initTrack(document.querySelector(".carousel-indicators"));
    document.addEventListener("pointerdown", event => {
      if (!event.isTrusted) return;
      if (press?.touch && !event.isPrimary && event.pointerType === "touch") {
        finish({ type: "pinch" });
        return;
      }
      if (!event.isPrimary || event.button !== 0 || press) return;
      cancelClick = null;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const control = event.target.closest?.(BUTTON + ", " + ITEM + ", .glass-track");
      if (!control || control.matches(":disabled, [aria-disabled='true']")) return;
      const track = tracks.get(control.closest(".glass-track"));
      if (!track && control.matches(ITEM)) return;
      press = { control, track, id: event.pointerId, touch: event.pointerType === "touch",
        x: event.clientX, y: event.clientY,
        velocity: pointerVelocity(event), previousFocus: document.activeElement };
      control.setPointerCapture(event.pointerId);
      if (track) press.choice = track.grab(event.clientX);
      else if (!reducedMotion.matches) {
        press.box = control.getBoundingClientRect();
        pullFor(control).grab();
        light(control, event, press.box);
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
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") finish(event);
    });
    window.addEventListener("blur", finish);
    window.addEventListener("pagehide", finish);
    document.addEventListener("visibilitychange", event => {
      if (document.hidden) finish(event);
    });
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

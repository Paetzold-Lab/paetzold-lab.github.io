const HERO_PUBLICATION_IDS = [
  "auto_482c89c131", // Adina Scheinfeld: LSFM foundation model
  "auto_09034b913d", // Laurin Lux / Alexander Berger: MIDL
  "auto_74ca8cdcb0", // Lucas Stoffl: VERITAS
  "auto_82686f45e6", // Roel van Herten: GeoReg
  "auto_ebdd832b58", // Chenjun Li: MELD
  "auto_6295fd2b61"  // Chenjun/Laurin/Alex: medical VLM
];

const HERO_IMAGE_SETS = {
  auto_482c89c131: [
    { src: "./images/publications/hero/auto_482c89c131-primary.webp", label: "Light-sheet microscopy task examples" },
    { src: "./images/publications/hero/auto_482c89c131-results.webp", label: "Few-shot task performance" }
  ],
  auto_09034b913d: [
    { src: "./images/publications/hero/auto_09034b913d-primary.webp", label: "Gradient surgery visual analysis" },
    { src: "./images/publications/hero/auto_09034b913d-gradient.webp", label: "Gradient dynamics curves" }
  ],
  auto_74ca8cdcb0: [
    { src: "./images/publications/hero/auto_74ca8cdcb0-primary.webp", label: "VERITAS architecture and evidence flow" },
    { src: "./images/publications/hero/auto_74ca8cdcb0-provenance.webp", label: "Artifact provenance graph" }
  ],
  auto_82686f45e6: [
    { src: "./images/publications/hero/auto_82686f45e6-primary.webp", label: "Biplanar DSA-to-CTA registration geometry" },
    { src: "./images/publications/hero/auto_82686f45e6-method.webp", label: "GeoReg method overview" }
  ],
  auto_ebdd832b58: [
    { src: "./images/publications/hero/auto_ebdd832b58-primary.webp", label: "MELD overview" },
    { src: "./images/publications/hero/auto_ebdd832b58-umap.webp", label: "Generator separability embedding" }
  ],
  auto_6295fd2b61: [
    { src: "./images/publications/hero/auto_6295fd2b61-primary.webp", label: "Synthetic vasculature reasoning framework" },
    { src: "./images/publications/hero/auto_6295fd2b61-pathology.webp", label: "Synthetic DR pathologies" },
    { src: "./images/publications/hero/auto_6295fd2b61-reasoning.webp", label: "OCTA reasoning example" }
  ],
  pub119: [
    { src: "./images/publications/hero/pub119-primary.jpg", label: "Graph-based VLM method overview" },
    { src: "./images/publications/hero/pub119-tuning.jpg", label: "Instruction tuning example" },
    { src: "./images/publications/hero/pub119-interpretability.jpg", label: "Interpretability comparison" },
    { src: "./images/publications/hero/pub119-octa.jpg", label: "OCTA heatmap detail", position: "center top" }
  ],
  pub002: [
    { src: "./images/publications/hero/pub002-primary.jpg", label: "Soft-clDice topology-preserving workflow" },
    { src: "./images/publications/hero/pub002-input.jpg", label: "Retinal input image" },
    { src: "./images/publications/hero/pub002-mask.jpg", label: "Mask and soft skeleton comparison" },
    { src: "./images/publications/hero/pub002-module.jpg", label: "Soft-clDice module" }
  ]
};

const HERO_TEASERS = {
  auto_482c89c131: "Few labels, many light-sheet microscopy tasks.",
  auto_09034b913d: "Calibrated segmentation without sacrificing accuracy.",
  auto_74ca8cdcb0: "Auditable agents test image-derived clinical hypotheses.",
  auto_82686f45e6: "Direct DSA-to-CTA registration for stroke workflows.",
  auto_ebdd832b58: "Robust AI-text detection across attacks and domains.",
  auto_6295fd2b61: "Synthetic OCTA data teaches VLMs clinical reasoning."
};

async function getFeaturedPublications() {
  const { publications: pubs, categories } = await loadPublicationData();
  // 1. Explicit featured entries (preferred)
  const featured = pubs
    .filter(p => p.featured)
    .sort((a, b) => (a.featuredOrder ?? 999) - (b.featuredOrder ?? 999));
  if (featured.length) return featured;

  // 2. Legacy manual id list (kept for backward compatibility if old ids still exist)
  const manualIds = ["pub001", "pub028", "pub013", "pub055", "pub088", "pub006"];
  const manual = pubs
    .filter(p => manualIds.includes(p.id))
    .sort((a, b) => manualIds.indexOf(a.id) - manualIds.indexOf(b.id));
  if (manual.length) return manual;

  // 3. Category-based diverse selection (derive categories if top-level summary missing)
  let categoryMap = categories;
  if (!Object.keys(categoryMap).length) {
    categoryMap = {};
    pubs.forEach(p => (p.categories || []).forEach(c => (categoryMap[c] = c)));
  }
  const auto = [];
  Object.keys(categoryMap).forEach(cat => {
    auto.push(
      ...pubs
        .filter(p => p.categories?.includes(cat))
        .sort((a, b) => (b.citations ?? 0) - (a.citations ?? 0))
        .slice(0, 1) // take top 1 per category first for diversity
    );
  });
  // Fill remaining slots (up to 6) with next best across categories
  if (auto.length < 6) {
    const remaining = pubs
      .filter(p => !auto.find(a => a.id === p.id))
      .sort((a, b) => (b.citations ?? 0) - (a.citations ?? 0));
    auto.push(...remaining.slice(0, 6 - auto.length));
  }
  if (auto.length) {
    return auto
      .filter((v, i, arr) => arr.findIndex(x => x.id === v.id) === i)
      .slice(0, 6);
  }

  // 4. Absolute fallback: pick top 6 by citations or by year if citations absent
  const scored = [...pubs].sort((a, b) => {
    const ca = a.citations ?? 0;
    const cb = b.citations ?? 0;
    if (cb !== ca) return cb - ca;
    const ya = a.year ?? 0;
    const yb = b.year ?? 0;
    return yb - ya;
  });
  return scored.slice(0, 6);
}

function heroTeaser(pub) {
  return HERO_TEASERS[pub?.id] || ellipsis(pub?.summary || pub?.abstract || "", 88);
}

function publicationSearchUrl(pub) {
  return `research.html?q=${encodeURIComponent(pub.title || "")}`;
}

function selectHeroPublications(pubs) {
  const byId = new Map(pubs.map(pub => [pub.id, pub]));
  const selected = HERO_PUBLICATION_IDS
    .map(id => byId.get(id))
    .filter(Boolean);
  const selectedIds = new Set(selected.map(pub => pub.id));
  pubs.forEach(pub => {
    if (selected.length < HERO_PUBLICATION_IDS.length && !selectedIds.has(pub.id)) {
      selected.push(pub);
      selectedIds.add(pub.id);
    }
  });
  return selected.slice(0, HERO_PUBLICATION_IDS.length);
}

function heroCollageItems(pub) {
  const classes = ["primary", "secondary", "tertiary", "quaternary"];
  const imageSet = HERO_IMAGE_SETS[pub?.id] || [
    { src: publicationImage(pub), label: pub?.title || "Featured research" }
  ];
  const uniqueItems = imageSet
    .filter(item => normalizeLink(item.src))
    .filter((item, index, array) => array.findIndex(other => normalizeLink(other.src) === normalizeLink(item.src)) === index)
    .slice(0, classes.length);
  return uniqueItems.map((item, offset) => {
    const figureLabel = item.label || pub?.title || "Featured research figure";
    const fullLabel = item.label ? `${pub?.title || "Featured research"} - ${item.label}` : figureLabel;
    const src = normalizeLink(item.src) || publicationImage(pub);
    return {
      className: classes[offset],
      src: versionedImage(src),
      position: item.position || "center",
      title: figureLabel,
      ariaLabel: fullLabel
    };
  });
}

// Only pull on the image. Captions keep native scrolling, and a second
// finger hands the gesture back to Safari for pinch zoom.
function bindPreviewPull(modal) {
  const surface = modal.querySelector(".paper-zoom-image-wrap");
  const dialog = modal.querySelector(".paper-zoom-dialog");
  const backdrop = modal.querySelector(".paper-zoom-backdrop");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let drag, motion, shade;

  function reset() {
    drag = null;
    motion?.cancel();
    shade?.cancel();
    motion = shade = null;
    dialog.style.translate = "";
    backdrop.style.opacity = "";
  }

  function zoomChanged() {
    const zoomed = window.visualViewport?.scale > 1.01;
    surface.classList.toggle("can-pull", !zoomed);
    if (zoomed) reset();
  }

  window.visualViewport?.addEventListener("resize", zoomChanged, { passive: true });
  zoomChanged();
  modal.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch") return;
    if (!event.isPrimary) return reset();
    if (!surface.contains(event.target) || !surface.classList.contains("can-pull")) return;
    const start = motion ? parseFloat(getComputedStyle(dialog).translate.split(" ")[1]) || 0 : 0;
    reset();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start,
      offset: start, threshold: Math.min(128, innerHeight * .17), velocity: pointerVelocity(event) };
    if (start) dialog.style.translate = `0 ${start}px`;
    surface.setPointerCapture(event.pointerId);
  }, { passive: true });

  function move(event) {
    const dy = event.clientY - drag.y;
    if (!drag.active && dy > 5 && dy > Math.abs(event.clientX - drag.x)) drag.active = true;
    if (event.type === "pointermove") drag.velocity.move(event);
    if (!drag.active) return;
    drag.offset = Math.max(0, drag.start + dy);
    if (!reduced.matches) dialog.style.translate = `0 ${drag.offset}px`;
    backdrop.style.opacity = String(1 - .55 * Math.min(1, drag.offset / drag.threshold));
  }

  surface.addEventListener("pointermove", event => {
    if (event.pointerId === drag?.id) move(event);
  }, { passive: true });

  function finish(event) {
    if (event.target !== surface && event.type === "lostpointercapture") return;
    if (event.pointerId !== drag?.id) return;
    const up = event.type === "pointerup";
    if (up) move(event);
    const { active, velocity, offset, threshold } = drag;
    const speed = up ? velocity.release(event)[1] : 0;
    drag = null;
    const dismiss = up && active && offset > 24 && offset + speed * .12 > threshold;
    const opacity = backdrop.style.opacity;
    dialog.style.translate = "";
    backdrop.style.opacity = "";
    if (dismiss) closePaperZoom();
    if (!offset || reduced.matches) return;
    if (dismiss) {
      // Keep travelling while the preview fades. Never snap back on close.
      const end = offset + Math.max(48, Math.min(220, speed * .12));
      motion = dialog.animate([{ translate: `0 ${offset}px` }, { translate: `0 ${end}px` }],
        { duration: 180, easing: "ease-out" });
      shade = backdrop.animate([{ opacity }, { opacity: 0 }], { duration: 180 });
    } else {
      motion = releaseSpring(dialog, offset, Math.max(-900, Math.min(900, speed)),
        y => ({ translate: `0 ${y}px` }));
      shade = backdrop.animate([{ opacity: opacity || 1 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
    }
    motion.onfinish = () => { motion = null; };
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) surface.addEventListener(type, finish);
  window.addEventListener("pagehide", reset);
  window.addEventListener("blur", reset);
  reduced.addEventListener("change", reset);
  return reset;
}

function ensurePaperZoomModal() {
  let modal = document.getElementById("paper-zoom-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "paper-zoom-modal";
    modal.className = "paper-zoom-modal";
    modal.setAttribute("aria-hidden", "true");
    modal.setAttribute("inert", "");
    modal.innerHTML = `
      <button type="button" class="paper-zoom-backdrop" tabindex="-1" aria-label="Close preview"></button>
      <div class="paper-zoom-dialog" role="dialog" aria-modal="true" aria-labelledby="paper-zoom-title">
        <button type="button" class="paper-zoom-close" aria-label="Close preview"><svg class="control-icon close-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 5 19 19M19 5 5 19"/></svg></button>
        <div class="paper-zoom-image-wrap"></div>
        <p class="paper-zoom-caption" id="paper-zoom-title"></p>
      </div>`;
    document.body.appendChild(modal);
    modal.resetPull = bindPreviewPull(modal);
  }

  if (!modal.dataset.bound) {
    modal.querySelector(".paper-zoom-backdrop")?.addEventListener("click", closePaperZoom);
    modal.querySelector(".paper-zoom-close")?.addEventListener("click", closePaperZoom);
    document.addEventListener("keydown", event => {
      if (!modal.classList.contains("is-open")) return;
      if (event.key === "Escape") {
        closePaperZoom();
        return;
      }
      if (event.key === "Tab") tabInside(modal, event);
    });
    modal.dataset.bound = "true";
  }

  return modal;
}

function openPaperZoom(frame, title) {
  const modal = ensurePaperZoomModal();
  modal.resetPull?.();
  // A fresh element never shows the previous picture while the next one loads.
  const img = document.createElement("img");
  modal.querySelector(".paper-zoom-image-wrap").replaceChildren(img);
  const preview = frame.querySelector("img");
  const dialog = modal.querySelector(".paper-zoom-dialog");
  const bounds = frame.getBoundingClientRect();
  modal.previousFocus = frame;
  // Resolve the layout from the thumbnail before the opening transition, and
  // hold the place of a picture that is still loading.
  const fit = image => {
    const width = image.naturalWidth || +image.getAttribute("width") || 3;
    const height = image.naturalHeight || +image.getAttribute("height") || 2;
    dialog.classList.toggle("is-wide", width >= height * 0.85);
    img.style.cssText = image.naturalWidth ? "" : `width: 100%; aspect-ratio: ${width} / ${height}`;
  };
  fit(preview);
  dialog.style.transformOrigin = ((bounds.left + bounds.width / 2) / innerWidth * 100) + "% " +
    ((bounds.top + bounds.height / 2) / innerHeight * 100) + "%";
  const larger = preview.srcset;
  img.onload = () => {
    if (!img.isConnected) return; // Another picture is open by now.
    fit(img);
    if (!larger || img.srcset === larger) return;
    // Swap only once the larger file is ready. Before that, the browser would show
    // the small one at the density of the large one, and so at a smaller size.
    const full = new Image();
    full.sizes = img.sizes;
    full.srcset = larger;
    full.decode().then(() => { img.srcset = larger; }, () => {});
  };
  img.onerror = () => {
    img.onload = img.onerror = null;
    img.removeAttribute("srcset");
    img.src = preview.currentSrc || DEFAULT_PUBLICATION_IMAGE;
  };
  if (larger) {
    // Show the version the page has already loaded, then swap in the larger one.
    // The "1w" makes both fill the same space.
    img.sizes = "min(92vw, 1040px)";
    img.srcset = preview.naturalWidth ? `${preview.currentSrc} 1w` : larger;
  }
  img.src = preview.src;
  img.alt = preview.alt || title;
  modal.querySelector(".paper-zoom-caption").textContent = title;
  modal.classList.add("is-open");
  modal.removeAttribute("inert");
  modal.setAttribute("aria-hidden", "false");
  lockPage("paper-zoom-open");
  modal.querySelector(".paper-zoom-close")?.focus({ preventScroll: true });
  document.dispatchEvent(new CustomEvent("site-modal-change"));
}

function closePaperZoom() {
  const modal = document.getElementById("paper-zoom-modal");
  if (!modal) return;
  modal.resetPull?.();
  modal.classList.remove("is-open");
  document.body.classList.remove("paper-zoom-open");
  modal.previousFocus?.focus({ preventScroll: true });
  modal.setAttribute("aria-hidden", "true");
  modal.setAttribute("inert", "");
  document.dispatchEvent(new CustomEvent("site-modal-change"));
}

function bindPaperCollageZoom(scope = document) {
  if (scope.dataset?.collageZoomBound) return;
  scope.addEventListener("click", event => {
    const frame = event.target.closest?.(".paper-collage-frame");
    if (!frame || !scope.contains(frame)) return;
    event.preventDefault();
    event.stopPropagation();
    openPaperZoom(frame, frame.dataset.zoomTitle);
  });
  if (scope.dataset) scope.dataset.collageZoomBound = "true";
}

function renderHeroPublications(pubs) {
  const wrap = document.getElementById("carousel-wrapper");
  const indicators = document.getElementById("carousel-indicators");
  if (!wrap) return;

  const heroPubs = selectHeroPublications(pubs);
  if (!heroPubs.length) return;

  const paperSlides = heroPubs.map(pub => {
    const categories = visibleCategories(pub, 2);
    const summary = heroTeaser(pub);
    const demo = safeURL(pub.demo_url);
    const collageItems = heroCollageItems(pub);
    return `
      <div class="carousel-slide paper-slide" aria-hidden="true" inert>
        <div class="paper-bg">
          <div class="paper-collage" data-paper-id="${escapeHTML(pub.id || "")}" data-image-count="${collageItems.length}" aria-label="Featured research image collage for ${escapeHTML(pub.title || "paper")}">
            ${collageItems.map(item => `
              <button type="button" class="paper-collage-frame ${item.className}" style="--paper-image-position:${escapeHTML(item.position)}" data-zoom-title="${escapeHTML(item.title)}" aria-label="Preview ${escapeHTML(item.ariaLabel)}">
                <img src="${escapeHTML(item.src)}" alt="" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${DEFAULT_PUBLICATION_IMAGE}';">
              </button>`).join("")}
          </div>
        </div>
        <div class="slide-content paper-slide-content">
          <div class="hero-paper-kicker">
            <span>Featured research</span>
            ${pub.year ? `<span>${escapeHTML(pub.year)}</span>` : ""}
            ${categories.map(c => `<span>${escapeHTML(categoryLabel(c))}</span>`).join("")}
          </div>
          <h2>${escapeHTML(pub.title)}</h2>
          ${summary ? `<p class="hero-paper-summary">${escapeHTML(summary)}</p>` : ""}
          ${pub.venue ? `<div class="hero-paper-venue">${escapeHTML(pub.venue)}</div>` : ""}
          <div class="hero-paper-actions">
            <a href="${escapeHTML(publicationSearchUrl(pub))}" class="hero-btn">View paper</a>
            ${demo ? `<a href="${escapeHTML(demo)}" class="hero-btn secondary" target="_blank" rel="noopener">Live demo</a>` : ""}
          </div>
        </div>
      </div>`;
  }).join("");

  // Keep the painted group photo and any focus on its links while data loads.
  wrap.querySelector(".hero-sizer")?.remove();
  wrap.insertAdjacentHTML("beforeend", paperSlides);

  const indicatorLabels = ["Paetzold Lab overview", ...heroPubs.map(pub => pub.title || "paper")];
  if (indicators) indicators.innerHTML = indicatorLabels
    .map((label, index) => `<button type="button" class="dot ${index === 0 ? "active" : ""}" aria-label="Go to slide ${index + 1}: ${escapeHTML(label)}" aria-current="${index === 0 ? "true" : "false"}"></button>`)
    .join("");

  window.initializeCarousel?.();
  bindPaperCollageZoom(wrap);
  document.dispatchEvent(new CustomEvent("hero-ready"));
}

document.addEventListener("DOMContentLoaded", async () => {
  document.querySelector(".cards-scroll-wrapper")?.addEventListener("click", event => {
    const card = event.target.closest(".small-card");
    if (card) openPaperZoom(card, card.querySelector(".card-year").textContent);
  });
  const wrap = document.querySelector(".pub-featured");
  const left = document.getElementById("pub-left");
  const right = document.getElementById("pub-right");
  if (!wrap) return;

  wrap.textContent = "Loading publications...";
  let pubs = [];
  try {
    pubs = await getFeaturedPublications();
    wrap.removeAttribute("aria-busy");
  } catch {
    wrap.removeAttribute("aria-busy");
    wrap.innerHTML = '<p class="no-results" role="status">Featured publications could not load. <a class="link-emphasis" href="research.html">Open the publication list to try again.</a></p>';
    if (left) left.hidden = true;
    if (right) right.hidden = true;
    return;
  }
  if (!pubs.length) {
    wrap.textContent = "No publications found.";
    if (left) left.hidden = true;
    if (right) right.hidden = true;
    return;
  }

  renderHeroPublications(pubs);

  wrap.innerHTML = pubs
    .map(p => {
      const url = safeURL(p.url) || safeURL(scholarURL(p.scholar_link)) || safeURL(p.pdf_link) || "#";
      const thumbnail = versionedImage(publicationImage(p));
      const members = displayMembers(p, 3);
      return `
        <article class="pub-card">
          <a href="${escapeHTML(url)}" target="_blank" rel="noopener" class="pub-card-link">
              <div class="pub-card-image">
              <img src="${escapeHTML(thumbnail)}" alt="" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${DEFAULT_PUBLICATION_IMAGE}';">
            </div>
            <div class="pub-card-content">
              <div class="pub-card-meta">
                ${visibleCategories(p, 2)
                  .map(c => `<span class="pub-card-badge ${escapeClassName(c)}">${escapeHTML(categoryLabel(c))}</span>`)
                  .join("")}
                <span class="pub-card-badge year">${escapeHTML(p.year || "")}</span>
              </div>
              <h3 title="${escapeHTML(p.title)}">${escapeHTML(p.title)}</h3>
              ${p.venue ? `<p class="pub-card-venue">${escapeHTML(p.venue)}</p>` : ""}
              <div class="pub-metrics">
                ${p.citations ? `<span class="metric">${escapeHTML(p.citations)} citation${+p.citations === 1 ? "" : "s"}</span>` : ""}
                ${members.shown.map(m => `<span class="metric">${escapeHTML(m)}</span>`).join("")}
                ${members.hidden ? `<span class="metric">+${members.hidden}</span>` : ""}
              </div>
            </div>
          </a>
        </article>`;
    })
    .join("");

  initializeHorizontalScroller(wrap, left, right);
});

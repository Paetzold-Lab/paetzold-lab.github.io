document.addEventListener("DOMContentLoaded", () => {
  document.addEventListener("header-loaded", initializeSearch);
  document.addEventListener("search-overlay-loaded", initializeSearch);

  initializeUI();
  initializeCarousel();
  initializeContactForm();
  initializeGallery();
  initializeCollaboratorScrolling();
});

const SEARCH_PAGES = [
  "index.html",
  "team.html",
  "research.html",
  "join_us.html",
  "contact.html",
  "pi.html",
  "team_members_subpage/Adina.html",
  "team_members_subpage/Jana.html",
  "team_members_subpage/Laurin.html",
  "team_members_subpage/Lucas.html",
  "team_members_subpage/Matt.html",
  "team_members_subpage/Robert.html",
  "team_members_subpage/Roel.html"
];
const MAX_SEARCH_RESULTS = 12;
let searchIndexPromise = null;

function highlightTerm(value, term) {
  const text = String(value ?? "");
  const query = String(term ?? "");
  if (!query) return escapeHTML(text);
  const re = new RegExp(escapeRegExp(query), "gi");
  let lastIndex = 0;
  let output = "";
  text.replace(re, (match, offset) => {
    output += escapeHTML(text.slice(lastIndex, offset));
    output += `<span class="highlight">${escapeHTML(match)}</span>`;
    lastIndex = offset + match.length;
    return match;
  });
  return output + escapeHTML(text.slice(lastIndex));
}

function openOverlay(overlay, opener) {
  overlay.previousFocus = opener;
  overlay.scrollTop = 0;
  overlay.removeAttribute("inert");
  overlay.classList.add("active");
  overlay.setAttribute("aria-hidden", "false");
  document.body.classList.add("overlay-open");
  document.dispatchEvent(new CustomEvent("site-modal-change"));
}

function closeOverlay(overlay) {
  if (!overlay) return;
  overlay.classList.remove("active");
  overlay.setAttribute("aria-hidden", "true");
  document.body.classList.remove("overlay-open");
  overlay.previousFocus?.focus({ preventScroll: true });
  overlay.setAttribute("inert", "");
  document.dispatchEvent(new CustomEvent("site-modal-change"));
}

function initializeUI() {
  document.addEventListener("click", e => {
    if (e.target.matches(".overlay-close, .blur-bg")) closeOverlay(e.target.closest(".overlay"));
  });

  document.addEventListener("keydown", e => {
    const activeOverlay = document.querySelector(".overlay.active");
    if (!activeOverlay) return;
    if (e.isComposing) return;
    if (e.key === "Escape") {
      closeOverlay(activeOverlay);
      return;
    }
    if (e.key !== "Tab") return;
    const focusable = [...activeOverlay.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )].filter(element => element.tabIndex >= 0 && !element.hasAttribute("inert") && element.offsetParent !== null);
    if (!focusable.length) {
      e.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

function initializeSearch() {
  // Fragments can arrive in either order, including on a slow connection.
  const button = document.querySelector(".search-btn");
  const overlay = document.getElementById("search-overlay");
  const input = overlay?.querySelector(".search-input");
  const results = overlay?.querySelector(".search-results");
  if (!button) return;
  button.hidden = !input || !results;
  if (button.hidden || button.dataset.searchReady) return;
  button.dataset.searchReady = "true";
  button.addEventListener("click", () => {
    openOverlay(overlay, button);
    input.focus({ preventScroll: true });
    getSearchIndex().catch(() => {});
  });

  let revision = 0;
  let loading;
  const renderResults = async () => {
    const request = ++revision;
    clearTimeout(loading);
    overlay.scrollTop = 0;
    const rawQuery = input.value.trim();
    const q = rawQuery.toLowerCase();
    if (!q) {
      results.innerHTML = "";
      return;
    }

    // A warm index resolves before paint. Only show progress for a slow load.
    loading = setTimeout(() => {
      results.innerHTML = '<div class="search-result-item is-loading">Searching…</div>';
    }, 180);
    let index;
    try {
      index = await getSearchIndex();
    } catch {
      if (request === revision) {
        results.innerHTML = '<p class="search-result-item is-empty">Search could not load. Check your connection, then <button type="button" class="retry-search">try again</button>.</p>';
      }
      return;
    } finally {
      if (request === revision) clearTimeout(loading);
    }
    if (request !== revision || input.value.trim().toLowerCase() !== q) return;

    const matches = index
      .filter(p => p.searchTitle.includes(q) || p.searchContent.includes(q))
      .sort((a, b) => Number(b.searchTitle.includes(q)) - Number(a.searchTitle.includes(q)))
      .slice(0, MAX_SEARCH_RESULTS);

    if (!matches.length) {
      results.innerHTML = '<div class="search-result-item is-empty">No results found.</div>';
      return;
    }

    results.innerHTML = matches
      .map(p => {
        const i = p.searchContent.indexOf(q);
        const start = Math.max(0, i - 56);
        const end = i < 0 ? 128 : i + rawQuery.length + 72;
        const snippet = (start ? "..." : "") + p.content.slice(start, end) + (end < p.content.length ? "..." : "");

        return `
          <a class="search-result-item" href="${escapeHTML(p.url)}">
            <h3>${highlightTerm(p.title, rawQuery)}</h3>
            <p>${highlightTerm(snippet, rawQuery)}</p>
          </a>`;
      })
      .join("");
  };

  input.addEventListener("input", event => {
    if (!event.isComposing) renderResults();
  });
  input.addEventListener("compositionend", renderResults);
  results.addEventListener("click", event => {
    if (event.target.closest(".retry-search")) {
      input.focus({ preventScroll: true });
      renderResults();
    }
  });
  overlay.addEventListener("keydown", event => {
    if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [input, ...results.querySelectorAll("a")];
    const index = items.indexOf(event.target);
    if (index < 0 || items.length === 1) return;
    const next = items[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  });
}

async function getSearchIndex() {
  if (searchIndexPromise) return searchIndexPromise;
  searchIndexPromise = buildSearchIndex().catch(error => {
    console.warn("Unable to build search index", error);
    searchIndexPromise = null;
    throw error;
  });
  return searchIndexPromise;
}

async function buildSearchIndex() {
  const pageIndex = (
    await Promise.all(
      SEARCH_PAGES.map(async page => {
        try {
          const r = await fetch(versionedAssetURL(page));
          if (!r.ok) return null;
          const html = await r.text();
          const doc = new DOMParser().parseFromString(html, "text/html");
          doc.querySelectorAll("script, style, template, noscript").forEach(node => node.remove());
          return normalizeSearchEntry({
            title: doc.title || page,
            url: siteAssetPath(page),
            content: (doc.querySelector("main") || doc.body).textContent.replace(/\s+/g, " ").trim()
          });
        } catch {
          return null;
        }
      })
    )
  ).filter(Boolean);

  let publicationIndex = [];
  try {
    const { publications } = await loadPublicationData();
    publicationIndex = publications.map(p => normalizeSearchEntry({
      title: p.title,
      url: `${siteAssetPath("research.html")}?q=${encodeURIComponent(p.title || "")}`,
      content: [
        p.title,
        p.authors,
        p.venue,
        p.year,
        p.summary,
        p.abstract,
        (p.source_members || []).join(" "),
        (p.categories || []).join(" "),
        (p.llm_tags || []).join(" ")
      ].filter(Boolean).join(" ")
    }));
  } catch {
    publicationIndex = [];
  }

  const index = [...pageIndex, ...publicationIndex];
  if (!index.length) throw new Error("Search is unavailable");
  // Partial results can still be useful, but a later search should retry missing data.
  if (pageIndex.length !== SEARCH_PAGES.length || !publicationIndex.length) searchIndexPromise = null;
  return index;
}

function normalizeSearchEntry(entry) {
  const title = String(entry.title || "Untitled").replace(/\s+/g, " ").trim();
  const content = String(entry.content || "").replace(/\s+/g, " ").trim();
  return {
    title,
    content,
    url: entry.url,
    searchTitle: title.toLowerCase(),
    searchContent: content.toLowerCase()
  };
}

function initializeCarousel() {
  const wrap = document.getElementById("carousel-wrapper");
  const carousel = wrap?.closest(".hero-carousel");
  if (!wrap || !carousel) return;
  wrap.carouselCleanup?.();
  const slides = [...wrap.querySelectorAll(".carousel-slide")];
  if (!slides.length) return;
  const controls = new AbortController();
  const { signal } = controls;
  const dots = [...document.querySelectorAll("#carousel-indicators .dot")];
  const pause = document.getElementById("carousel-pause");
  const prev = document.getElementById("carousel-prev");
  const next = document.getElementById("carousel-next");
  let idx = 0;
  let timer;
  let gesture = null;
  let suppressClick = false;
  wrap.carouselPaused ??= false;

  const stop = () => { clearInterval(timer); timer = null; };
  let fade;
  const update = index => {
    const previous = idx;
    idx = (index + slides.length) % slides.length;
    // A loop or scrub can span six slides. Fade the outgoing slide in place
    // over the destination so intermediate papers never fly past.
    const jump = Math.abs(idx - previous) > 1;
    fade?.cancel();
    wrap.style.transitionProperty = jump ? "translate" : "";
    wrap.style.transform = `translateX(-${idx * 100}%)`;
    if (jump && !isReducedMotion()) {
      const transform = `translateX(${(idx - previous) * 100}%)`;
      fade = slides[previous].animate?.([
        { transform, zIndex: 3, opacity: 1 },
        { transform, zIndex: 3, opacity: 0 }
      ], { duration: 360, easing: "cubic-bezier(.32, 0, .18, 1)" });
    }
    slides.forEach((slide, i) => {
      slide.classList.toggle("active", i === idx);
      slide.setAttribute("aria-hidden", String(i !== idx));
      slide.toggleAttribute("inert", i !== idx);
      slide.setAttribute("role", "group");
      slide.setAttribute("aria-roledescription", "slide");
      slide.setAttribute("aria-label", `${i + 1} of ${slides.length}`);
    });
    dots.forEach((dot, i) => {
      dot.classList.toggle("active", i === idx);
      dot.setAttribute("aria-current", String(i === idx));
    });
  };
  const sync = () => {
    stop();
    const paused = wrap.carouselPaused || isReducedMotion();
    if (pause) {
      pause.hidden = slides.length < 2;
      pause.textContent = paused ? "Play slideshow" : "Pause slideshow";
      pause.setAttribute("aria-label", paused ? "Play slideshow" : "Pause slideshow");
    }
    const active = !gesture && !paused && slides.length > 1 && !document.hidden &&
      !carousel.matches(":hover") && !carousel.contains(document.activeElement) &&
      !document.querySelector(".overlay.active, .paper-zoom-modal.is-open, .legal-popup.active");
    wrap.setAttribute("aria-live", active ? "off" : "polite");
    if (active) timer = setInterval(() => update(idx + 1), 8000);
  };
  const goTo = index => { update(index); sync(); };
  dots.forEach((dot, i) => dot.addEventListener("click", () => goTo(i), { signal }));
  prev?.addEventListener("click", () => goTo(idx - 1), { signal });
  next?.addEventListener("click", () => goTo(idx + 1), { signal });
  [prev, next].forEach(button => { if (button) button.hidden = slides.length < 2; });
  pause?.addEventListener("click", () => {
    wrap.carouselPaused = !wrap.carouselPaused;
    sync();
  }, { signal });
  carousel.addEventListener("mouseenter", sync, { signal });
  carousel.addEventListener("mouseleave", sync, { signal });
  carousel.addEventListener("focusin", sync, { signal });
  carousel.addEventListener("focusout", () => queueMicrotask(sync), { signal });
  document.addEventListener("visibilitychange", sync, { signal });
  document.addEventListener("site-modal-change", sync, { signal });
  window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", sync, { signal });
  carousel.addEventListener("keydown", event => {
    if (!event.target.closest(".carousel-indicators, .carousel-arrow, #carousel-pause")) return;
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    goTo(idx + (event.key === "ArrowRight" ? 1 : -1));
  }, { signal });
  carousel.addEventListener("dragstart", event => {
    if (gesture) event.preventDefault();
  }, { signal });
  carousel.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    // A pull on a glass control is separate from a swipe on the slide.
    if (event.target.closest(".carousel-indicators, .carousel-arrow, .hero-btn") ||
        (event.pointerType === "mouse" && event.target.closest("a, button"))) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
    stop();
  }, { signal });
  // Give direct feedback during a swipe. Compose translate with the slide
  // transform so an interrupted swipe can settle without shifting the index.
  document.addEventListener("pointermove", event => {
    if (!gesture || gesture.id !== event.pointerId) return;
    if (event.pointerType === "mouse" && !event.buttons) return cancel();
    if (isReducedMotion()) return;
    const dx = event.clientX - gesture.x;
    if (!gesture.panning && Math.abs(dx) <= Math.max(5, Math.abs(event.clientY - gesture.y))) return;
    if (!gesture.panning) {
      gesture.panning = true;
      wrap.style.transitionProperty = "";
      wrap.classList.add("is-panning");
    }
    const edge = (idx === 0 && dx > 0) || (idx === slides.length - 1 && dx < 0);
    const limit = edge ? 18 : 150;
    wrap.style.translate = `${limit * Math.tanh(dx / limit)}px 0`;
  }, { signal, passive: true });
  const release = () => {
    if (gesture?.panning) {
      wrap.classList.remove("is-panning");
      wrap.style.translate = "";
    }
    gesture = null;
  };
  document.addEventListener("pointerup", event => {
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    release();
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      suppressClick = true;
      goTo(idx + (dx < 0 ? 1 : -1));
    } else sync();
  }, { signal });
  const cancel = () => {
    if (!gesture) return;
    release();
    sync();
  };
  carousel.addEventListener("pointercancel", cancel, { signal });
  window.addEventListener?.("blur", cancel, { signal });
  carousel.addEventListener("click", event => {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true, signal });
  wrap.carouselCleanup = () => { stop(); fade?.cancel(); release(); controls.abort(); };
  update(0);
  sync();
}

const CONTACT_ENDPOINT =
  "https://script.google.com/macros/s/AKfycbyEveVuAWICqewCw5FF8JnuQQwP8KEIFYgAmZShgnKzlTsIOBjRD3PSHilzQ12rxy1j/exec";
const CONTACT_FIELD_LIMITS = { name: 120, email: 200, message: 4000 };

function validateContactData(data) {
  for (const [field, limit] of Object.entries(CONTACT_FIELD_LIMITS)) {
    if (!data[field]) return { field, message: "Please complete this field." };
    if (data[field].length > limit) return { field, message: `Please use ${limit} characters or fewer.` };
  }
  if (!/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(data.email)) {
    return { field: "email", message: "Please enter a valid email address." };
  }
  if (data.message.length < 10) return { field: "message", message: "Please write at least 10 characters." };
  if ((data.message.match(/https?:\/\//gi) || []).length > 4) {
    return { field: "message", message: "Please include no more than four links." };
  }
  return null;
}

async function sendContactMessage(data) {
  const result = await fetchJSONWithTimeout(CONTACT_ENDPOINT, {
    method: "POST",
    // A simple CORS request avoids an unsupported Apps Script preflight.
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify(data),
    mode: "cors",
    credentials: "omit"
  });
  if (result?.ok !== true) throw new Error("The contact service did not confirm receipt");
}

function initializeContactForm() {
  const form = document.getElementById("contact-form");
  if (!form || form.dataset.initialized) return;
  form.dataset.initialized = "true";
  const button = form.querySelector(".submit-btn");
  if (!button) return;
  const buttonContents = [...button.childNodes];
  const status = document.createElement("p");
  status.id = "contact-status";
  status.className = "form-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  form.appendChild(status);
  const trap = document.createElement("div");
  trap.className = "form-trap";
  trap.setAttribute("aria-hidden", "true");
  trap.innerHTML = '<label for="contact-website">Leave this field empty</label>' +
    '<input type="text" id="contact-website" name="website" tabindex="-1" autocomplete="off">';
  form.appendChild(trap);
  const openedAt = Date.now();
  let pending = false;
  // Use the inline status for custom errors. A native validation bubble on
  // the last field can cover Send even after the message has been corrected.
  form.addEventListener("input", ({ target }) => {
    if (target.getAttribute("aria-describedby") !== status.id) return;
    target.setCustomValidity("");
    target.removeAttribute("aria-invalid");
    target.removeAttribute("aria-describedby");
    status.textContent = "";
  });
  form.addEventListener("invalid", event => {
    if (event.target.getAttribute("aria-describedby") === status.id) event.preventDefault();
  }, true);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (pending) return;
    const values = new FormData(form);
    const data = Object.fromEntries(Object.keys(CONTACT_FIELD_LIMITS)
      .map(key => [key, String(values.get(key) || "").trim()]));
    Object.assign(data, {
      website: String(values.get("website") || ""),
      elapsed: Date.now() - openedAt,
      page: window.location.origin + window.location.pathname
    });
    const invalid = validateContactData(data);
    if (invalid) {
      const input = form.elements.namedItem(invalid.field);
      input?.setCustomValidity(invalid.message);
      status.textContent = invalid.message;
      input?.setAttribute("aria-invalid", "true");
      input?.setAttribute("aria-describedby", status.id);
      input?.focus();
      return;
    }
    if (data.elapsed < 2500) {
      status.textContent = "Please wait a moment, then send your message.";
      return;
    }
    pending = true;
    button.disabled = true;
    button.textContent = "Sending…";
    form.setAttribute("aria-busy", "true");
    status.textContent = "Sending your message…";
    try {
      await sendContactMessage(data);
      const current = new FormData(form);
      if (Object.keys(CONTACT_FIELD_LIMITS).some(key => current.get(key) !== values.get(key))) {
        status.textContent = "Your original message was received. Your latest edits have not been sent.";
      } else {
        status.textContent = "Thank you. Your message has been received.";
        form.reset();
      }
    } catch {
      status.textContent = "We could not confirm delivery. Your message is still here. Please try again.";
    } finally {
      pending = false;
      button.disabled = false;
      button.replaceChildren(...buttonContents);
      form.removeAttribute("aria-busy");
    }
  });
}

function initializeHorizontalScroller(container, prev, next) {
  if (!container || !prev || !next) return;
  const sync = () => {
    // Leave room for fractional pixels and scroll-snap padding at either edge.
    prev.disabled = container.scrollLeft <= 8;
    next.disabled = container.scrollLeft >= container.scrollWidth - container.clientWidth - 8;
  };
  // Step by whole cards. Rapid presses continue from the last requested
  // position, even while the browser is still easing into it.
  let goal = null;
  const release = () => { goal = null; };
  const move = direction => {
    const cards = [...container.querySelectorAll(".pub-card, .small-card, .collab-item")];
    if (!cards.length) return;
    const max = container.scrollWidth - container.clientWidth;
    const current = goal ?? container.scrollLeft;
    const first = cards[0].offsetLeft;
    const stops = [0, ...cards.map(card => card.offsetLeft - first), max];
    const ahead = stops.filter(x => x >= 0 && x <= max && direction * (x - current) > 8);
    if (direction < 0) ahead.reverse();
    if (!ahead.length) return;
    goal = ahead.filter(x => Math.abs(x - current) <= container.clientWidth + 1).at(-1) ?? ahead[0];
    container.scrollTo({ left: goal, behavior: isReducedMotion() ? "instant" : "smooth" });
  };
  for (const type of ["pointerdown", "wheel", "keydown", "scrollend"]) {
    container.addEventListener(type, release, { passive: true });
  }
  prev.addEventListener("click", () => move(-1));
  next.addEventListener("click", () => move(1));
  container.addEventListener("scroll", sync, { passive: true });
  container.querySelectorAll("img").forEach(img => img.addEventListener("load", sync));
  if ("ResizeObserver" in window) new ResizeObserver(() => { release(); sync(); }).observe(container);
  window.addEventListener("resize", sync, { passive: true });
  sync();
}

function initializeGallery() {
  const wrap = document.querySelector(".cards-scroll-wrapper.infinite-scroll");
  if (!wrap || wrap.dataset.galleryInitialized) return;
  wrap.dataset.galleryInitialized = "true";
  wrap.classList.add("is-static");
  initializeHorizontalScroller(wrap, document.getElementById("gallery-prev"), document.getElementById("gallery-next"));
}

function initializeCollaboratorScrolling() {
  initializeHorizontalScroller(
    document.querySelector(".collab-container"),
    document.querySelector(".collaborators .scroll-btn.prev"),
    document.querySelector(".collaborators .scroll-btn.next")
  );
}

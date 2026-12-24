document.addEventListener("DOMContentLoaded", () => {
  document.addEventListener("header-loaded", initializeSearch);
  document.addEventListener("search-overlay-loaded", initializeSearch);

  // Without these two files the dialog never arrives.
  if (!window.loadComponent || !window.versionedAssetURL) document.querySelector(".search-btn")?.setAttribute("hidden", "");
  initializeUI();
  initializeCarousel();
  initializeContactForm();
  initializeGallery();
  initializeBackButton();
  initializeTurning();
  initializeMap();
  initializeCollaboratorScrolling();
  setTimeout(explainMissingList);
});

// Both lists of papers have a script of their own, which has run by now. If it did not arrive, say so.
function explainMissingList() {
  const list = document.querySelector("#publications-container, .pub-featured");
  if (!list || [...list.childNodes].some(node => !["#comment", "NOSCRIPT"].includes(node.nodeName) && node.textContent.trim())) return;
  list.removeAttribute("aria-busy");
  document.querySelectorAll(".pub-scroll-btn, .pagination").forEach(control => { control.hidden = true; });
  list.innerHTML = list.id
    ? '<div class="no-results" role="alert"><p>Publications could not be loaded. Please check your connection.</p><button type="button" class="action-button">Try again</button></div>'
    : '<p class="no-results" role="status">Featured publications could not load. <a class="link-emphasis" href="research.html">Open the publication list to try again.</a></p>';
  list.querySelector("button")?.addEventListener("click", () => location.reload());
}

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
// The dialog arrives a moment after the button. An earlier click opens it then.
let openSearch = null;
let searchWanted = false;

// Neighbouring terms, such as a first and last name, share one mark.
function highlightTerms(value, terms) {
  const text = String(value ?? "").normalize("NFC");
  if (!terms.length) return escapeHTML(text);
  const any = `(?:${[...terms].sort((a, b) => b.length - a.length).join("|")})`;
  let last = 0;
  let output = "";
  const plain = ` ${plainText(text)}`;
  const pattern = new RegExp(`${any}(?: {1,2}${any})*`, "g");
  for (let match; (match = pattern.exec(plain));) {
    const { 0: found, index } = match;
    const first = found.split(" ")[0].length;
    // As in the search itself, a short term counts only at the start of a word or of a part ("wildDISCO").
    if (first <= SHORT_TERM && /[\p{L}\p{N}]/u.test(text[index - 2] || "") &&
      !/\p{Ll}\p{Lu}/u.test(text.slice(index - 2, index))) {
      pattern.lastIndex = index + first; // The next word can still count.
      continue;
    }
    output += `${escapeHTML(text.slice(last, index - 1))}<mark class="highlight">${escapeHTML(text.slice(index - 1, index - 1 + found.length))}</mark>`;
    last = index - 1 + found.length;
  }
  return output + escapeHTML(text.slice(last));
}

// Android's Back button closes an open dialog instead of leaving the page.
function initializeBackButton() {
  if (!("CloseWatcher" in window)) return;
  let watcher = null;
  document.addEventListener("site-modal-change", () => {
    const dialog = document.querySelector(".overlay.active, .paper-zoom-modal.is-open, .legal-popup.active");
    if (dialog && !watcher) {
      watcher = new CloseWatcher();
      watcher.onclose = () => {
        watcher = null;
        dialog.querySelector(".overlay-close, .paper-zoom-close, .legal-popup-close").click();
      };
    } else if (!dialog && watcher) {
      watcher.destroy();
      watcher = null;
    }
  });
}

// When an Android phone is turned, Chrome holds on to what lies at the top edge of the window.
// Here that is always the fixed header, so readers would end up at another paper. Hold on to the
// middle of the window instead, as iPhones and iPads do by themselves.
function initializeTurning() {
  if (!window.matchMedia("(pointer: coarse)").matches || CSS.supports("-webkit-touch-callout", "none")) return;
  const root = document.documentElement;
  let width = root.clientWidth;
  let place = null;
  let timer;
  window.addEventListener("scroll", () => {
    timer ||= setTimeout(() => {
      timer = 0;
      const middle = innerHeight / 2;
      const element = document.elementsFromPoint(width / 2, middle).find(e => e.matches("main *, footer *"));
      const box = element?.getBoundingClientRect();
      place = window.scrollY > 0 && box?.height ? { element, part: (middle - box.top) / box.height } : null;
    }, 100);
  }, { passive: true });
  window.addEventListener("resize", () => {
    if (root.clientWidth === width) return; // only the address bar or the keyboard
    width = root.clientWidth;
    timer = clearTimeout(timer);
    if (place?.element.isConnected) requestAnimationFrame(() => {
      const box = place.element.getBoundingClientRect();
      window.scrollBy({ top: box.top + place.part * box.height - innerHeight / 2, behavior: "instant" });
    });
  });
}

function openOverlay(overlay, opener) {
  overlay.previousFocus = opener;
  overlay.scrollTop = 0;
  overlay.removeAttribute("inert");
  overlay.classList.add("active");
  overlay.setAttribute("aria-hidden", "false");
  lockPage("overlay-open");
  document.dispatchEvent(new CustomEvent("site-modal-change"));
}

function closeOverlay(overlay) {
  if (!overlay) return;
  overlay.classList.remove("active");
  document.body.classList.remove("overlay-open");
  overlay.previousFocus?.focus({ preventScroll: true });
  overlay.setAttribute("aria-hidden", "true");
  overlay.setAttribute("inert", "");
  document.dispatchEvent(new CustomEvent("site-modal-change"));
}

function initializeUI() {
  // Keep the keyboard open when clearing either search field. Dispatching
  // input also invalidates pending results without touching other filters.
  document.addEventListener("mousedown", event => {
    if (event.target.closest(".clear-search")) event.preventDefault();
  });
  document.addEventListener("click", e => {
    const clear = e.target.closest(".clear-search");
    if (clear) {
      const field = clear.parentElement.querySelector("input");
      field.value = "";
      field.focus({ preventScroll: true });
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const button = e.target.closest(".search-btn");
    searchWanted = Boolean(button) && !openSearch; // Any other click means that the visitor has gone on.
    if (button) {
      openSearch?.(button);
      return;
    }
    if (e.target.closest(".overlay-close, .blur-bg")) closeOverlay(e.target.closest(".overlay"));
  });

  document.addEventListener("keydown", e => {
    const activeOverlay = document.querySelector(".overlay.active");
    if (!activeOverlay) return;
    if (e.isComposing) return;
    if (e.key === "Escape") {
      closeOverlay(activeOverlay);
      return;
    }
    if (e.key === "Tab") tabInside(activeOverlay, e);
  });
}

function initializeSearch() {
  // Fragments can arrive in either order, including on a slow connection.
  const button = document.querySelector(".search-btn");
  const overlay = document.getElementById("search-overlay");
  if (button) button.hidden = Boolean(document.querySelector('[data-component-error="search-overlay"]'));
  if (!overlay || openSearch) return;
  const input = overlay.querySelector(".search-input");
  const results = overlay.querySelector(".search-results");
  // On iOS the keyboard shrinks the visual viewport without resizing the
  // layout viewport. Keep the last result reachable without disabling zoom.
  const viewport = window.visualViewport;
  function fitSearch() {
    if (!overlay.classList.contains("active")) return;
    const inset = viewport && viewport.scale === 1 && viewport.height < innerHeight - 1;
    overlay.style.top = inset ? viewport.offsetTop + "px" : "";
    overlay.style.height = inset ? viewport.height + "px" : "";
  }
  overlay.addEventListener("scroll", () => {
    overlay.classList.toggle("is-scrolled", overlay.scrollTop > 4);
  }, { passive: true });
  viewport?.addEventListener("resize", fitSearch, { passive: true });
  viewport?.addEventListener("scroll", fitSearch, { passive: true });
  openSearch = opener => {
    openOverlay(overlay, opener);
    fitSearch();
    input.focus({ preventScroll: true });
    // Typing replaces the previous search. Its results stay until then.
    input.select();
    getSearchIndex().catch(() => {});
  };

  let revision = 0;
  let loading;
  // Read out one short sentence once typing stops, not every result.
  const status = overlay.querySelector(".search-status");
  let speaking;
  function announce(message) {
    clearTimeout(speaking);
    speaking = setTimeout(() => { status.textContent = message; }, message ? 500 : 0);
  }
  function showFailure() {
    results.innerHTML = '<p class="search-result-item is-empty">Search could not load. Check your connection, then <button type="button" class="retry-search">try again</button>.</p>';
    announce("Search could not load.");
  }
  const renderResults = async () => {
    const request = ++revision;
    clearTimeout(loading);
    overlay.scrollTop = 0;
    const rawQuery = input.value.trim();
    const q = rawQuery.toLowerCase();
    announce("");
    if (!q) {
      results.innerHTML = "";
      return;
    }

    // Remove stale links before accepting Enter or arrow-key navigation.
    results.replaceChildren();
    // A warm index resolves before paint. Only show progress for a slow load.
    loading = setTimeout(() => {
      results.innerHTML = '<div class="search-result-item is-loading">Searching…</div>';
    }, 180);
    let index;
    try {
      index = await getSearchIndex();
    } catch {
      if (request === revision) showFailure();
      return;
    } finally {
      if (request === revision) clearTimeout(loading);
    }
    if (request !== revision || input.value.trim().toLowerCase() !== q) return;

    const terms = searchTerms(rawQuery);
    const marks = printedForms(terms);
    const phrase = terms.join(" ");
    const hasTerms = termMatcher(terms);
    const hasWords = termMatcher(terms, false);
    // The page itself first, then titles with the phrase or with every term, then the words
    // as typed, so that "Martins" comes before "Martin".
    const rank = ({ searchTitle, searchText }) => {
      const title = ` ${searchTitle}`;
      if (searchTitle === phrase) return 5;
      if (`${title} `.includes(` ${phrase} `)) return 4;
      return hasWords(title) ? 3 : hasTerms(title) ? 2 : Number(hasWords(searchText));
    };
    const matches = !terms.length ? [] : index
      .filter(p => hasTerms(p.searchText))
      .map(p => [rank(p), p]).sort((a, b) => b[0] - a[0]).map(([, p]) => p);

    if (!matches.length) {
      if (index.partial) return showFailure();
      results.innerHTML = '<div class="search-result-item is-empty">No results found.</div>';
      announce("No results found.");
      return;
    }

    const shown = matches.slice(0, MAX_SEARCH_RESULTS);
    const papers = matches.filter(p => p.paper).length;
    results.innerHTML = shown
      .map(p => `
          <a class="search-result-item" href="${escapeHTML(p.url)}">
            <h3>${highlightTerms(p.title, marks)}</h3>
            <p>${highlightTerms(searchSnippet(p, terms), marks)}</p>
          </a>`)
      .join("") + (matches.length > shown.length && papers ? `
          <a class="search-result-item is-more" href="${escapeHTML(`${siteAssetPath("research.html")}?q=${encodeURIComponent(rawQuery)}`)}">See all ${papers} matching publications</a>` : "");
    announce(matches.length > shown.length ? `Showing ${shown.length} of ${matches.length} results.`
      : `${matches.length} result${matches.length === 1 ? "" : "s"}.`);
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
    if (event.key === "Enter" && event.target === input) {
      event.preventDefault(); // Otherwise Firefox opens the link that receives the focus here.
      const links = results.querySelectorAll("a");
      if (links.length === 1) links[0].click();
      else links[0]?.focus();
      return;
    }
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
  if (searchWanted && button && [button, document.body].includes(document.activeElement)) openSearch(button);
}

// The forms in which the terms can be printed: "tumours" also as "tumor", "Rückert" as "Rueckert".
const withUmlaut = term => term.replace(/([aou])e?(?=.)/g, "$1e?");
function printedForms(terms) {
  return terms.flatMap(term => [...new Set([term, american(term)])]
    .flatMap(word => [withUmlaut(word), `${singular(word)}\\b`]));
}

// Show the words around the phrase, or around the first term that occurs if it is split up:
// the initials in "JC Paetzold" are not in the text. A short term only counts at the start of a word.
function searchSnippet({ content, plainContent }, terms) {
  const text = ` ${plainContent}`;
  const words = terms.map(term => {
    const start = term.length > SHORT_TERM ? "" : " ";
    return printedForms([term]).map(form => start + form).find(form => text.search(form) >= 0) || start + term;
  });
  const phrase = [words[0], ...words.slice(1).map(word => word.trim())].join(" +");
  const found = text.match(phrase) || words.map(word => text.match(word)).find(Boolean);
  if (!found) return searchExcerpt(content, -1, 0);
  const lead = found[0].startsWith(" ") ? " " : "";
  return searchExcerpt(content, found.index + lead.length - 1, found[0].length - lead.length);
}

// Preserve the whole match, cutting the surrounding text at nearby word breaks.
function searchExcerpt(content, match, length) {
  let start = Math.max(0, match - 56);
  let end = match < 0 ? 128 : match + length + 72;
  if (start > 0) {
    const space = content.indexOf(" ", start - 1);
    if (space >= 0 && space < match && space < start + 18) start = space + 1;
  }
  if (end < content.length) {
    const space = content.lastIndexOf(" ", end);
    if (space > end - 18 && space >= match + length) end = space;
  }
  let excerpt = content.slice(start, end).trim().replace(/\.{3}/g, "…");
  if (start) excerpt = "…" + excerpt.replace(/^[….,;:) ·]+/, "");
  if (end < content.length) excerpt = excerpt.replace(/[.,… ·]+$/, "") + "…";
  return excerpt;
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
  // Start the largest request alongside the page fragments.
  const papers = loadPublicationData()
    .then(async ({ publications }) => {
      const entries = [];
      for (const paper of publications) {
        // All abstracts in one go would hold up the opening window on a phone.
        if (entries.length % 24 === 0) await new Promise(resolve => setTimeout(resolve));
        entries.push(publicationSearchEntry(paper));
      }
      return entries;
    })
    .catch(() => []);
  let failed = 0;
  const pageIndex = (
    await Promise.all(
      SEARCH_PAGES.map(async page => {
        try {
          const r = await fetch(versionedAssetURL(page), { signal: AbortSignal.timeout?.(10000) });
          if (!r.ok) {
            if (r.status !== 404) failed++; // A page that is gone needs no second attempt.
            return null;
          }
          const html = await r.text();
          const doc = new DOMParser().parseFromString(html, "text/html");
          // Controls are not content: the list of filters names every member.
          doc.querySelectorAll("script, style, template, noscript, button, select, .pub-controls").forEach(node => node.remove());
          return normalizeSearchEntry({
            title: page === "index.html" ? "Home" : (doc.title || page).replace(/ - Paetzold Lab$/, ""),
            url: siteAssetPath(page),
            content: `${doc.querySelector('meta[name="description"]')?.content || ""} ${(doc.querySelector("main") || doc.body).textContent}`
          });
        } catch {
          failed++;
          return null;
        }
      })
    )
  ).filter(Boolean);

  const publicationIndex = await papers;
  const index = [...pageIndex, ...publicationIndex];
  if (!index.length) throw new Error("Search is unavailable");
  // Partial results can still be useful, but a later search should retry missing data.
  if (failed || !publicationIndex.length) {
    searchIndexPromise = null;
    index.partial = true;
  }
  return index;
}

function publicationSearchEntry(p) {
  return normalizeSearchEntry({
    paper: true,
    title: p.title,
    url: `${siteAssetPath("research.html")}?q=${encodeURIComponent(p.title || "")}`,
    content: [
      p.venue,
      p.year,
      p.authors,
      p.summary,
      p.abstract,
      p.doi,
      arxivNumber(p),
      (p.source_members || []).join(" "),
      (p.categories || []).map(categoryLabel).join(" "),
      (p.llm_tags || []).join(" ")
    ].filter(Boolean).join(" · ")
  });
}

function normalizeSearchEntry(entry) {
  const title = String(entry.title || "Untitled").replace(/\s+/g, " ").trim();
  const content = String(entry.content || "").replace(/\s+/g, " ").trim().normalize("NFC");
  return {
    title,
    content,
    url: entry.url,
    paper: Boolean(entry.paper),
    plainContent: plainText(content),
    searchTitle: plainText(title).split(/ +/).join(" ").trim(),
    searchText: searchableText(title, content)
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
  const indicators = document.getElementById("carousel-indicators");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const transform = position => `translateX(${-100 * position}%)`;
  let motion, fades = [], controlPointer;
  // Keep the real slides on either side of the finger, including across the
  // loop. No cloned links, extra focus targets, or empty space at either end.
  function arrange(position) {
    slides.forEach((slide, i) => {
      const turns = Math.round((position - i) / slides.length);
      slide.style.transform = turns ? transform(-turns * slides.length) : "";
    });
  }
  function clearMotion() {
    if (motion) {
      motion.onfinish = null;
      motion.cancel();
      motion = null;
    }
    fades.forEach(fade => fade.cancel());
    fades = [];
    slides.forEach(slide => { slide.style.transform = ""; });
  }
  // Every slide that can be seen now, in page widths from the left edge.
  function onScreen() {
    const box = carousel.getBoundingClientRect();
    return slides.map((slide, i) => ({ slide, i, opacity: Number(getComputedStyle(slide).opacity),
      x: (slide.getBoundingClientRect().left - box.left) / box.width }))
      .filter(({ x, opacity }) => Math.abs(x) < .999 && opacity > .01);
  }
  function currentPosition() {
    if (!motion) return idx;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(wrap).transform);
    return -matrix.m41 / wrap.getBoundingClientRect().width;
  }

  // Percentage transforms keep the animation valid through a resize.
  function settle(from, velocity, calm) {
    const d = from - idx;
    if (!wrap.animate || Math.abs(d) < .0001 || reduced.matches) return;
    arrange((idx + from) / 2);
    // A fast reversal just short of home should not fling the next paper into view.
    const limit = Math.min(6, Math.abs(d) * 30);
    // Limit overshoot in physical space on wide banners, where even a
    // small fraction of a page can reveal a strip of the adjacent slide.
    const [frequency, damping] = calm ? [4, 10] : [wrap.clientWidth > 768 ? 8 : 11, 18];
    motion = releaseSpring(wrap, d, Math.max(-limit, Math.min(limit, velocity)),
      offset => ({ transform: transform(idx + offset) }), frequency, damping);
    motion.onfinish = clearMotion;
  }

  const update = (index, from = currentPosition(), velocity = 0, jump = false, calm = false) => {
    const seen = jump && !reduced.matches ? onScreen() : [];
    idx = (index + slides.length) % slides.length;
    clearMotion();
    wrap.style.transform = transform(idx);
    // Only a direct jump between distant dots needs a fade. When a swipe
    // reverses an unfinished transition, the old target may be offscreen.
    if (jump) {
      // Fade out exactly the picture that was there, even halfway through a turn.
      fades = seen.filter(({ i }) => i !== idx).map(({ slide, i, x, opacity }) => {
        const place = { transform: transform(i - idx - x), zIndex: opacity < 1 ? 4 : 3 };
        const fade = slide.animate([{ ...place, opacity }, { ...place, opacity: 0 }],
          { duration: 300, easing: "cubic-bezier(.32, 0, .18, 1)" });
        fade.onfinish = () => { fades = fades.filter(other => other !== fade); };
        return fade;
      });
    } else {
      settle(from + idx - index, velocity, calm);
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
    if (document.readyState === "complete") prepare();
  };
  // Lazy figures in a clipped slide are only requested once the slide moves in.
  // Ask for the neighbours early so that no slide arrives with empty frames. On a phone,
  // the slide before the first one (half a megabyte) waits for a finger on the banner.
  let touched = false;
  function prepare() {
    for (const by of idx || touched || canHover.matches ? [1, slides.length - 1] : [1]) {
      slides[(idx + by) % slides.length].querySelectorAll?.('img[loading="lazy"]')
        .forEach(img => { img.loading = "eager"; });
    }
  }
  window.addEventListener?.("load", prepare, { signal });
  for (const type of ["pointerdown", "focusin"]) {
    carousel.addEventListener(type, () => { touched = true; prepare(); }, { signal, once: true });
  }
  const canHover = window.matchMedia("(hover: hover)");
  // Safari updates :hover later than it sends these events, so remember them instead.
  let hovering = canHover.matches && carousel.matches(":hover");
  let inView = true;
  const sync = () => {
    stop();
    const paused = wrap.carouselPaused || reduced.matches;
    if (pause) {
      pause.hidden = slides.length < 2;
      pause.textContent = paused ? "Play slideshow" : "Pause slideshow";
      pause.setAttribute("aria-label", paused ? "Play slideshow" : "Pause slideshow");
    }
    // Safari can keep :hover after a tap. Pause for a real mouse or
    // keyboard focus without treating a finger lift as a lingering hover.
    const focused = carousel.contains(document.activeElement) &&
      showsFocus(document.activeElement);
    const active = !gesture && controlPointer == null && !paused && slides.length > 1 && !document.hidden &&
      inView && !hovering && !focused &&
      !document.querySelector(".overlay.active, .paper-zoom-modal.is-open, .legal-popup.active");
    wrap.setAttribute("aria-live", active ? "off" : "polite");
    if (active) timer = setInterval(() => update(idx + 1, idx, 0, false, true), 8000);
  };
  // A visitor who picks a slide stays on it. This is also the way to stop the
  // banner, so it must not start again by itself (WCAG 2.2.2).
  const stay = () => {
    if (wrap.carouselPaused) return;
    wrap.carouselPaused = true;
    document.dispatchEvent(new CustomEvent("banner-stopped"));
  };
  const goTo = (index, jump = false) => {
    stay();
    if (!gesture) update(index, currentPosition(), motion?.velocity?.() || 0, jump || fades.length > 0, true);
    sync();
  };
  dots.forEach((dot, i) => dot.addEventListener("click", () => goTo(i, Math.abs(i - idx) > 1), { signal }));
  prev?.addEventListener("click", () => goTo(idx - 1), { signal });
  next?.addEventListener("click", () => goTo(idx + 1), { signal });
  [prev, next].forEach(button => { if (button) button.hidden = slides.length < 2; });
  pause?.addEventListener("click", () => {
    wrap.carouselPaused = !wrap.carouselPaused;
    sync();
  }, { signal });
  for (const type of ["pointerenter", "pointerleave"]) {
    carousel.addEventListener(type, event => {
      if (event.pointerType === "touch") return;
      hovering = type === "pointerenter";
      sync();
    }, { signal });
  }
  if (window.IntersectionObserver) {
    const watcher = new IntersectionObserver(entries => {
      const visible = entries.at(-1).isIntersecting;
      if (visible === inView) return;
      inView = visible;
      sync();
    }, { threshold: .2 });
    watcher.observe(carousel);
    signal.addEventListener("abort", () => watcher.disconnect());
  }
  carousel.addEventListener("focusin", sync, { signal });
  carousel.addEventListener("focusout", () => queueMicrotask(sync), { signal });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancel();
    sync();
  }, { signal });
  window.addEventListener?.("pagehide", () => { cancel(); stop(); }, { signal });
  window.addEventListener?.("pageshow", sync, { signal });
  window.addEventListener?.("resize", () => {
    if (gesture && Math.abs(wrap.getBoundingClientRect().width - gesture.width) > 1) cancel();
  }, { signal });
  document.addEventListener("site-modal-change", sync, { signal });
  reduced.addEventListener("change", () => {
    if (reduced.matches) { cancel(); clearMotion(); }
    sync();
  }, { signal });
  carousel.addEventListener("keydown", event => {
    if (!event.target.closest(".carousel-indicators, .carousel-arrow, #carousel-pause")) return;
    // A held key repeats about 30 times a second, faster than seven slides can follow.
    if (event.repeat && event.key === "Enter") return event.preventDefault();
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing) return;
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    if (event.repeat && Math.abs(currentPosition() - idx) > .3) return;
    goTo(idx + (event.key === "ArrowRight" ? 1 : -1));
    if (event.target.closest(".dot")) dots[idx]?.focus({ preventScroll: true });
  }, { signal });
  carousel.addEventListener("dragstart", event => {
    if (gesture) event.preventDefault();
  }, { signal });
  carousel.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || gesture || controlPointer != null || slides.length < 2) return;
    suppressClick = false;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    stop();
    if (event.target.closest(".carousel-indicators, .carousel-arrow, .hero-btn, #carousel-pause")) {
      controlPointer = event.pointerId;
      return;
    }
    // Catch a moving slide at its rendered position. Defer capture until we
    // know this is horizontal so taps, vertical scroll and pinch stay native.
    const start = currentPosition();
    const width = wrap.getBoundingClientRect().width;
    if (motion && start !== idx) {
      clearMotion();
      arrange(start);
      wrap.style.transform = transform(start);
    }
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, anchor: event.clientX,
      start, width, position: start, touch: event.pointerType === "touch", velocity: pointerVelocity(event) };
  }, { signal });

  function pan(event) {
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.panning) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 5) { gesture.anchor = event.clientX; return; }
      // Lock the first clear direction. Don't turn a vertical scroll into a
      // page change when the finger curves just before Safari takes over.
      if (Math.abs(dx) <= Math.abs(dy) * 1.12) {
        if (gesture.touch && Math.abs(dy) >= 8) {
          suppressClick = true;
          cancel(event);
        } else {
          gesture.anchor = event.clientX;
        }
        return;
      }
      gesture.panning = true;
      suppressClick = true;
      // Firefox has begun to mark text by now, and would go on over the next slide.
      window.getSelection()?.removeAllRanges();
      fades.forEach(fade => fade.cancel());
      fades = [];
      if (event.type === "pointermove") carousel.setPointerCapture(event.pointerId);
      wrap.classList.add("is-panning");
      arrange(gesture.start);
    }
    if (event.type === "pointermove") gesture.velocity.move(event);
    // Count from where the sideways movement began, so the slide never jumps to the pointer.
    gesture.position = gesture.start - (event.clientX - gesture.anchor) / gesture.width;
    if (reduced.matches) return;
    wrap.style.transform = transform(gesture.position);
    indicators?.dispatchEvent(new CustomEvent("slide-pan", { detail: gesture.position }));
  }
  document.addEventListener("pointermove", event => {
    if (!gesture || gesture.id !== event.pointerId) return;
    if (event.pointerType === "mouse" && !event.buttons) return cancel();
    pan(event);
  }, { signal, passive: true });

  function release() {
    if (gesture?.panning) {
      wrap.classList.remove("is-panning");
      if (carousel.hasPointerCapture(gesture.id)) carousel.releasePointerCapture(gesture.id);
    }
    gesture = null;
  }
  document.addEventListener("pointerup", event => {
    if (event.pointerId === controlPointer) {
      controlPointer = null;
      sync();
    }
    if (!gesture || gesture.id !== event.pointerId) return;
    pan(event);
    if (!gesture) return;
    const { panning, position, start, width, velocity } = gesture;
    release();
    if (!panning && start === idx) return sync();

    // Project a short flick. Holding still removes momentum, and pulling back
    // to the starting point cancels even a fast reversal.
    const [speed] = velocity.release(event);
    const travel = (position - start) * width;
    const base = Math.round(start);
    const distance = (position - base) * width;
    const projected = distance - .14 * speed;
    const step = Math.abs(travel) >= 12 && Math.abs(projected) > Math.min(110, width * .27)
      && projected * travel > 0 ? Math.sign(travel) : 0;
    if (step) stay();
    update(panning ? base + step : idx, position, -speed / width);
    sync();
  }, { signal });
  function cancel(event) {
    if (!gesture && controlPointer == null) return;
    if (event?.pointerId == null || event.pointerId === controlPointer) controlPointer = null;
    if (gesture && (event?.pointerId == null || event.pointerId === gesture.id)) {
      const { position } = gesture;
      release();
      update(idx, position);
    }
    sync();
  }
  document.addEventListener("pointerdown", event => {
    if (!event.isPrimary && event.pointerType === "touch" && (gesture || controlPointer != null)) {
      suppressClick = true;
      cancel();
    }
  }, { signal, passive: true });
  document.addEventListener("pointercancel", cancel, { signal });
  carousel.addEventListener("lostpointercapture", event => {
    if ((event.target === carousel && gesture?.panning) || event.pointerId === controlPointer) cancel(event);
  }, { signal });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && (gesture || controlPointer != null)) cancel();
  }, { signal });
  window.addEventListener?.("blur", cancel, { signal });
  carousel.addEventListener("click", event => {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true, signal });
  wrap.carouselCleanup = () => { stop(); clearMotion(); release(); controls.abort(); };
  update(0);
  sync();
}

const CONTACT_ENDPOINT =
  "https://script.google.com/macros/s/AKfycbyEveVuAWICqewCw5FF8JnuQQwP8KEIFYgAmZShgnKzlTsIOBjRD3PSHilzQ12rxy1j/exec";
const CONTACT_FIELD_LIMITS = { name: 120, email: 200, message: 4000 };

function validateContactData(data) {
  for (const [field, limit] of Object.entries(CONTACT_FIELD_LIMITS)) {
    if (!data[field]) return { field, message: field === "message" ? "Please write a message." : `Please enter your ${field}.` };
    if (data[field].length > limit) {
      return { field, message: `Please use ${limit} characters or fewer. Your ${field} has ${data[field].length}.` };
    }
  }
  // The same rule as isAddress_ in scripts/contact-form.gs.
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(data.email)) {
    return { field: "email", message: "Please enter a valid email address." };
  }
  if (data.message.length < 10) return { field: "message", message: "Please write at least 10 characters." };
  if ((data.message.match(/https?:\/\//gi) || []).length > 4) {
    return { field: "message", message: "Please include no more than four links." };
  }
  return null;
}

// Firefox keeps "info@müller.de" as typed. Mail servers and the backend know that domain as "xn--mller-kva.de".
function plainAddress(email) {
  return email.replace(/@(.*[^\x00-\x7f].*)$/, (typed, domain) => {
    try { return `@${new URL(`http://${domain}`).hostname}`; } catch { return typed; }
  });
}

async function sendContactMessage(data) {
  const result = await fetchJSONWithTimeout(CONTACT_ENDPOINT, {
    method: "POST",
    // A simple CORS request avoids an unsupported Apps Script preflight.
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify(data),
    mode: "cors",
    credentials: "omit",
    // The message still arrives when the visitor closes the page at once.
    keepalive: true
    // The backend may wait 10 seconds for its turn, twice. Giving up earlier leads to messages that arrive twice.
  }, 30000);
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
  let sent = false;
  // An error stands below its field, everything else below the button, and always inside the window.
  function say(message, input) {
    input?.closest(".form-group").after(status);
    status.textContent = message;
    input?.focus();
    status.scrollIntoView({ block: "nearest" });
  }
  // Use the inline status for custom errors. A native validation bubble on
  // the last field can cover Send even after the message has been corrected.
  form.addEventListener("input", ({ target }) => {
    if (sent) status.textContent = "";
    sent = false;
    if (target.getAttribute("aria-describedby") !== status.id) return;
    target.setCustomValidity("");
    target.removeAttribute("aria-invalid");
    target.removeAttribute("aria-describedby");
    status.textContent = "";
    // Back to its place at once: screen readers can miss the next message if the region moves along with it.
    button.after(status);
  });
  form.addEventListener("invalid", event => {
    if (event.target.getAttribute("aria-describedby") !== status.id) return;
    event.preventDefault();
    // Send was pressed again without a correction.
    say(status.textContent, event.target);
  }, true);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (pending) return;
    const values = new FormData(form);
    const data = Object.fromEntries(Object.keys(CONTACT_FIELD_LIMITS)
      .map(key => [key, String(values.get(key) || "").trim()]));
    data.email = plainAddress(data.email);
    Object.assign(data, {
      website: String(values.get("website") || ""),
      elapsed: Date.now() - openedAt,
      page: window.location.origin + window.location.pathname
    });
    const invalid = validateContactData(data);
    if (invalid) {
      const input = form.elements.namedItem(invalid.field);
      input?.setCustomValidity(invalid.message);
      input?.setAttribute("aria-invalid", "true");
      input?.setAttribute("aria-describedby", status.id);
      say(invalid.message, input);
      return;
    }
    if (data.elapsed < 2500) {
      say("Please wait a moment, then send your message.");
      return;
    }
    const refocus = document.activeElement === button;
    pending = true;
    button.disabled = true;
    button.textContent = "Sending…";
    // No aria-busy on the form: screen readers skip every message inside a busy element.
    say("Sending your message…");
    try {
      await sendContactMessage(data);
      const current = new FormData(form);
      if (Object.keys(CONTACT_FIELD_LIMITS).some(key => current.get(key) !== values.get(key))) {
        status.textContent = "Your original message was received. Your latest edits have not been sent.";
      } else {
        status.textContent = "Thank you. Your message has been received.";
        sent = true;
        form.reset();
        // Safari keeps the labels raised when a script empties the fields.
        form.querySelectorAll("label").forEach(label => {
          label.style.transform = "none";
          label.getBoundingClientRect();
          label.style.transform = "";
        });
      }
    } catch {
      say("We could not confirm delivery. Your message is still here. Please try again.");
    } finally {
      pending = false;
      button.disabled = false;
      button.replaceChildren(...buttonContents);
      if (refocus && document.activeElement === document.body) button.focus({ preventScroll: true });
    }
  });
}

// `takeOver` lets the moving gallery answer the arrows. It returns true while
// the row has no ends.
function initializeHorizontalScroller(container, prev, next, takeOver = () => false) {
  if (!container || !prev || !next) return;
  const limit = () => container.scrollWidth - container.clientWidth;
  const sync = () => {
    // Leave room for fractional pixels and scroll-snap padding at either edge.
    // Unlike disabled, aria-disabled lets a button keep the keyboard focus.
    const endless = takeOver();
    prev.setAttribute("aria-disabled", String(!endless && container.scrollLeft <= 8));
    next.setAttribute("aria-disabled", String(!endless && container.scrollLeft >= limit() - 8));
  };

  // One spring carries all presses. Another press moves its goal and keeps the
  // speed, where the browser's smooth scrolling would slow down and start again.
  const RATE = 18;
  let goal = null, x = 0, speed = 0, frame = 0, last = 0;
  const jump = left => container.scrollTo({ left, behavior: "instant" });
  const release = () => {
    cancelAnimationFrame(frame);
    goal = null;
    container.style.scrollSnapType = "";
  };
  const tick = now => {
    const time = Math.min(.05, Math.max(0, now - last) / 1000);
    last = now;
    const gap = x - goal, push = speed + RATE * gap, decay = Math.exp(-RATE * time);
    x = goal + (gap + push * time) * decay;
    speed = (speed - RATE * push * time) * decay;
    if (Math.abs(x - goal) < .5 && Math.abs(speed) < 30) {
      jump(goal);
      release();
      return;
    }
    jump(x);
    frame = requestAnimationFrame(tick);
  };
  const glide = left => {
    const target = Math.max(0, Math.min(limit(), left));
    if (isReducedMotion()) {
      jump(target);
      return;
    }
    if (goal === null) {
      x = container.scrollLeft;
      speed = 0;
      last = performance.now();
      container.style.scrollSnapType = "none";
      frame = requestAnimationFrame(tick);
    }
    goal = target;
  };
  const move = direction => {
    if (takeOver(direction)) return;
    const cards = [...container.querySelectorAll(".pub-card, .small-card, .collab-item")];
    if (!cards.length) return;
    const max = limit();
    const current = goal ?? container.scrollLeft;
    // Match the CSS snap positions, including the centred collaborator cards
    // on phones. A viewport-sized step can skip a partially visible card.
    const centered = getComputedStyle(cards[0]).scrollSnapAlign === "center";
    const first = cards[0].offsetLeft;
    const stops = cards.map(card => centered
      ? card.offsetLeft + (card.offsetWidth - container.clientWidth) / 2
      : card.offsetLeft - first);
    // A last step of a few pixels would look like a dead button.
    while (stops.length && max - stops.at(-1) < 40) stops.pop();
    stops.unshift(0);
    stops.push(max);
    if (direction < 0) stops.reverse();
    const target = stops.find(x => x >= 0 && x <= max && direction * (x - current) > 8);
    if (target != null) glide(target);
  };
  for (const type of ["pointerdown", "wheel", "keydown"]) {
    container.addEventListener(type, release, { passive: true });
  }
  // Snapping pulls a partly visible card back after the browser reveals it, so
  // finish the job once the browser's own focus scroll is done.
  container.addEventListener("focusin", event => {
    const card = event.target.closest(".pub-card, .small-card, .collab-item");
    if (!card || takeOver() || !showsFocus(event.target)) return;
    requestAnimationFrame(() => {
      const box = card.getBoundingClientRect(), view = container.getBoundingClientRect();
      if (box.left >= view.left - 1 && box.right <= view.right + 1) return;
      const first = container.querySelector(".pub-card, .small-card, .collab-item");
      glide(getComputedStyle(card).scrollSnapAlign === "center"
        ? card.offsetLeft + (card.offsetWidth - container.clientWidth) / 2
        : card.offsetLeft - first.offsetLeft);
    });
  });
  // Firefox has no -webkit-user-drag. There, a click that slips by a few pixels
  // would drag the link away instead of opening it.
  container.addEventListener("dragstart", event => event.preventDefault());
  // Pulling the row with the mouse is not a click on the card under it.
  let pressed = null;
  container.addEventListener("pointerdown", event => { pressed = event; }, { passive: true });
  container.addEventListener("click", event => {
    if (!event.detail || pressed?.pointerType !== "mouse" || Math.abs(event.clientX - pressed.clientX) < 16) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  prev.addEventListener("click", () => move(-1));
  next.addEventListener("click", () => move(1));
  container.addEventListener("scroll", sync, { passive: true });
  container.querySelectorAll("img").forEach(img => img.addEventListener("load", sync));
  if ("ResizeObserver" in window) new ResizeObserver(() => { release(); sync(); }).observe(container);
  window.addEventListener("resize", sync, { passive: true });
  sync();
  return sync;
}

/* The lab gallery drifts by itself. The movement is a compositor animation on
   the track, so it stays even at sub-pixel speeds and while the page is busy.
   Swipes, wheels and keys keep the browser's own scrolling on the container,
   and neither side writes to the other during a gesture. Cards that have left
   one end are moved to the other, so the loop needs no cloned buttons. */
const GALLERY_SPEED = 30; // CSS pixels per second: one device pixel per frame at 60 Hz on a Retina screen
const GALLERY_ROOM = 40000; // spare scroll range at either end; css/style.css uses the same value

function initializeGallery() {
  const view = document.querySelector(".cards-scroll-wrapper.infinite-scroll");
  const track = view?.querySelector(".gallery-track");
  if (!track || view.dataset.galleryInitialized) return;
  view.dataset.galleryInitialized = "true";
  const cards = [...track.querySelectorAll(".small-card")];
  const toggle = document.getElementById("gallery-toggle");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let moving = false; // otherwise a plain scroller with two ends
  let lefts = [], widths = [], loop = 0;
  let offset = 0; // resting translateX of the track
  let motion = null, goal = null, ownScroll = 0, shown = 0, arranging, resting;

  const liveOffset = () => motion ? new DOMMatrixReadOnly(getComputedStyle(track).transform).m41 : offset;
  // How far along the endless row the left edge of the view is.
  const position = (shift = liveOffset()) => view.scrollLeft - GALLERY_ROOM - shift;
  const shiftTo = x => ({ transform: `translateX(${x}px)` });
  const wholePixel = x => Math.round(x * devicePixelRatio) / devicePixelRatio;
  // Join the current frame, so taking over a moving row never skips a beat.
  const begin = run => {
    run.startTime = document.timeline.currentTime;
    return run;
  };

  function scrollTo(x) {
    view.scrollTo({ left: x, behavior: "instant" });
    ownScroll = shown = view.scrollLeft;
  }
  function place(x) {
    offset = x;
    track.style.transform = shiftTo(x).transform;
  }

  // Show every card at the turn of the loop nearest to the view. A card only
  // changes sides while it is far out of sight.
  function arrange() {
    const middle = position() + view.clientWidth / 2;
    cards.forEach((card, i) => {
      const turn = Math.round((middle - lefts[i] - widths[i] / 2) / loop);
      const translate = turn ? `${turn * loop}px` : "";
      if (card.style.translate !== translate) card.style.translate = translate;
    });
  }

  function freeze() {
    if (!motion) return;
    const x = liveOffset();
    motion.onfinish = null;
    motion.cancel();
    motion = null;
    clearInterval(arranging);
    place(wholePixel(x)); // captions stay sharp at rest
  }

  // Gather speed over the first stretch, then hold it exactly.
  function drift(ramp = 1200) {
    clearTimeout(resting);
    if (!moving || motion?.drifting || holds.size) return;
    freeze();
    goal = null;
    // Stay away from the ends of the scroll range. The track takes up the
    // difference, so nothing moves on screen.
    const spare = GALLERY_ROOM - view.scrollLeft;
    if (Math.abs(spare) > GALLERY_ROOM / 2) {
      const before = view.scrollLeft;
      scrollTo(GALLERY_ROOM);
      place(offset + ownScroll - before);
    }
    arrange();
    const steady = 600000;
    const start = offset;
    const eased = start - GALLERY_SPEED * ramp / 2000;
    const run = begin(track.animate([
      { ...shiftTo(start), easing: "cubic-bezier(.3333, 0, .6667, .3333)" },
      { ...shiftTo(eased), offset: ramp / (ramp + steady), easing: "linear" },
      shiftTo(eased - GALLERY_SPEED * steady / 1000)
    ], { duration: ramp + steady, fill: "forwards" }));
    run.velocity = () => -GALLERY_SPEED * (ramp ? Math.min(1, run.currentTime / ramp) : 1);
    run.onfinish = () => { freeze(); drift(0); };
    run.drifting = true;
    motion = run;
    arranging = setInterval(arrange, 1000);
  }

  // Come to rest over a few pixels instead of stopping dead.
  function settle() {
    if (!motion?.drifting) return;
    const from = liveOffset();
    const to = wholePixel(from + motion.velocity() * .225);
    freeze();
    place(to);
    motion = begin(track.animate([shiftTo(from), shiftTo(to)], { duration: 450, easing: "cubic-bezier(.3333, .6667, .6667, 1)" }));
    motion.onfinish = () => { motion = null; };
  }

  // Every reason to stand still. The row moves again once the last is gone.
  const holds = new Set(["offscreen"]);
  const timers = {};
  function hold(reason, { soft = false, until = 0 } = {}) {
    holds.add(reason);
    clearTimeout(resting);
    clearTimeout(timers[reason]);
    if (until) timers[reason] = setTimeout(() => release(reason, 0), until);
    if (soft) settle();
    else freeze();
  }
  function release(reason, delay = 500) {
    clearTimeout(timers[reason]);
    if (!holds.delete(reason) || holds.size) return;
    clearTimeout(resting);
    resting = setTimeout(drift, delay);
  }

  // Arrows travel to the next card. Rapid presses add up, and each continues
  // from where the row is and how fast it is already moving.
  function step(direction) {
    if (!moving || !direction) return moving;
    const from = liveOffset();
    const velocity = motion?.velocity?.() || 0;
    const start = goal ?? position(from);
    const turn = Math.floor(start / loop);
    const stops = [turn - 1, turn, turn + 1].flatMap(n => lefts.map(left => left + n * loop));
    goal = direction > 0 ? stops.find(stop => stop > start + 8) : stops.reverse().find(stop => stop < start - 8);
    const to = wholePixel(view.scrollLeft - GALLERY_ROOM - goal);
    hold("arrow", { until: 3500 });
    place(to);
    const run = begin(releaseSpring(track, from - to, velocity, x => shiftTo(to + x), 8));
    run.onfinish = () => { motion = null; arrange(); };
    motion = run;
    (function follow() {
      if (motion !== run) return;
      arrange();
      requestAnimationFrame(follow);
    })();
    return true;
  }

  function measure() {
    const share = loop ? (moving ? position() : view.scrollLeft) / loop : 0;
    const drifting = motion?.drifting;
    freeze();
    cards.forEach(card => { card.style.translate = ""; });
    const boxes = cards.map(card => card.getBoundingClientRect());
    lefts = boxes.map(box => box.left - boxes[0].left);
    widths = boxes.map(box => box.width);
    loop = lefts.at(-1) + widths.at(-1) + (parseFloat(getComputedStyle(cards[0]).marginRight) || 0);
    // Visitors who prefer less motion, and screens wider than the row, keep
    // the plain scroller.
    const was = moving;
    moving = !reduced.matches && CSS.supports("translate", "1px") && loop > view.clientWidth + Math.max(...widths);
    view.classList.toggle("is-moving", moving);
    if (toggle) toggle.hidden = !moving;
    goal = null;
    if (moving) {
      if (!was) scrollTo(GALLERY_ROOM);
      place(wholePixel(view.scrollLeft - GALLERY_ROOM - share * loop));
      arrange();
      if (drifting) drift(0);
      else release("static");
    } else {
      hold("static");
      track.style.transform = "";
      offset = 0;
      if (was) view.scrollLeft = (share - Math.floor(share)) * loop;
    }
    syncArrows?.();
  }

  const syncArrows = initializeHorizontalScroller(view, document.getElementById("gallery-prev"),
    document.getElementById("gallery-next"), step);
  measure();

  // A mouse that rests while the page scrolls underneath is not a visit.
  let entered = null;
  view.addEventListener("pointerenter", event => { entered = event; });
  view.addEventListener("pointermove", event => {
    if (event.pointerType === "touch" || holds.has("hover") || !entered) return;
    if (Math.abs(event.clientX - entered.clientX) + Math.abs(event.clientY - entered.clientY) > 3) hold("hover", { soft: true });
  }, { passive: true });
  view.addEventListener("pointerleave", () => release("hover", 350));
  // Stop under the finger at once, then leave the swipe to the browser. Touch
  // events, unlike pointer events, also report the lift after a swipe.
  view.addEventListener("touchstart", () => hold("touch"), { passive: true });
  for (const type of ["touchend", "touchcancel"]) {
    view.addEventListener(type, event => {
      // Other fingers may still rest beside the row. Their lift is not reported here.
      if (![...event.touches].some(touch => view.contains(touch.target))) release("touch", 2500);
    }, { passive: true });
  }
  view.addEventListener("wheel", event => {
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) hold("scroll", { until: 2500 });
  }, { passive: true });
  view.addEventListener("scroll", () => {
    shown = view.scrollLeft;
    if (!moving || Math.abs(view.scrollLeft - ownScroll) < 1) return;
    goal = null;
    hold("scroll", { until: 2500 });
    arrange();
  }, { passive: true });
  view.addEventListener("focusin", event => {
    if (!showsFocus(event.target)) return;
    hold("focus");
    // After an enlarged photo the page stays where it is.
    if (!moving || event.target === view || holds.has("modal")) return;
    // Firefox has already jumped to a photo that was out of sight. Glide there from the old place instead.
    if (Math.abs(view.scrollLeft - shown) > 1) view.scrollTo({ left: shown, behavior: "instant" });
    // The browser is content with a slice of the photo, so show all of it. Safari needs a frame more to know its place.
    requestAnimationFrame(() => requestAnimationFrame(() => event.target.scrollIntoView({ block: "nearest", inline: "nearest" })));
  });
  view.addEventListener("focusout", () => release("focus"));
  // Someone who moves the pointer no longer needs the focus ring to stand still.
  // Safari also reports a resting mouse when the page scrolls below it.
  let pointer = null;
  document.addEventListener("pointermove", event => {
    if (pointer && (event.screenX !== pointer.screenX || event.screenY !== pointer.screenY)) release("focus");
    pointer = event;
  }, { passive: true });
  document.addEventListener("site-modal-change", () => {
    if (document.querySelector(".overlay.active, .paper-zoom-modal.is-open, .legal-popup.active")) hold("modal");
    else release("modal", 900);
  });
  document.addEventListener("visibilitychange", () => document.hidden ? hold("hidden") : release("hidden"));
  toggle?.addEventListener("click", () => {
    const paused = !holds.has("visitor");
    if (paused) hold("visitor", { soft: true });
    else release("visitor", 0);
    toggle.classList.toggle("is-paused", paused);
    toggle.setAttribute("aria-label", paused ? "Play gallery" : "Pause gallery");
  });
  reduced.addEventListener("change", measure);
  // Safari can resize the photos one layout later than the row, so watch both.
  const sizes = new ResizeObserver(measure);
  [view, ...cards].forEach(element => sizes.observe(element));
  // Load the row shortly before it is needed, so no card drifts in empty.
  new IntersectionObserver((entries, observer) => {
    if (!entries.at(-1).isIntersecting) return;
    track.querySelectorAll("img").forEach(img => { img.loading = "eager"; });
    observer.disconnect();
  }, { rootMargin: "600px 0px" }).observe(view);
  new IntersectionObserver(entries => {
    if (entries.at(-1).isIntersecting) release("offscreen", 600);
    else hold("offscreen");
  }, { threshold: .3 }).observe(view);
}

// The map is far down the homepage, but Chromium loads lazy frames from as far
// as 2500 pixels away. Wait until somebody comes near it.
function initializeMap() {
  const map = document.querySelector("iframe[data-src]");
  if (!map) return;
  new IntersectionObserver((entries, observer) => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    // Setting src would add a step to the history, so Back would seem to do nothing.
    map.contentWindow.location.replace(map.dataset.src);
  }, { rootMargin: "800px 0px" }).observe(map);
}

function initializeCollaboratorScrolling() {
  initializeHorizontalScroller(
    document.querySelector(".collab-container"),
    document.querySelector(".collaborators .scroll-btn.prev"),
    document.querySelector(".collaborators .scroll-btn.next")
  );
}

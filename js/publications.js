const ITEMS_PER_PAGE = 5;
const COMPACT_PAGER = "(max-width: 560px)";
const LAB_MEMBERS = [
  "Adina Scheinfeld",
  "Alexander Berger",
  "Chenjun Li",
  "Jana Armouti",
  "Johannes C. Paetzold",
  "Laurin Lux",
  "Lucas Stoffl",
  "Robert Graf",
  "Roel van Herten"
];

// Common abbreviated / variant forms appearing in publication metadata.
const LAB_MEMBER_ALIASES = {
  "Johannes C. Paetzold": ["Johannes Paetzold", "J Paetzold", "J C Paetzold", "Johannes C Paetzold", "JC Paetzold"],
  "Chenjun Li": ["Matt Li", "C Li", "C. Li"],
  "Jana Armouti": ["J Armouti"],
  "Laurin Lux": ["L Lux"],
  "Alexander Berger": ["A Berger", "A H Berger", "A. Berger", "A. H. Berger"],
  "Adina Scheinfeld": ["A Scheinfeld"],
  "Roel van Herten": ["Rudolf van Herten", "R van Herten", "R. van Herten", "R v Herten", "RLM van Herten"],
  "Lucas Stoffl": ["L Stoffl"],
  "Robert Graf": ["R Graf"]
};

function normalizeAuthorName(str) {
  return str.toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
}

function updateSortDirectionControl(button) {
  if (!button) return;
  button.classList.toggle("descending", !sortConfig.ascending);
  button.setAttribute("aria-label", sortConfig.ascending ? "Sort ascending" : "Sort descending");
}

const LAB_ALIAS_SET = new Set([
  ...LAB_MEMBERS.map(normalizeAuthorName),
  ...Object.values(LAB_MEMBER_ALIASES).flat().map(normalizeAuthorName)
]);

let publications = [];
let categories = {};
let publicationMeta = {};
let currentPage = 1;
let sortConfig = { field: "priority", ascending: true };
let activeFilter = "all";
let activeMember = "";
let searchQuery = "";

let publicationsLoaded = false;

async function fetchPublications() {
  const data = await loadPublicationData();
  publicationMeta = { lastUpdated: data.lastUpdated, automation: data.automation };
  categories = data.categories;
  updateFilterButtons(Object.keys(categories));
  return data.publications.map(p => ({
    ...p,
    thumbnail: publicationImage(p),
    links: {
      pdf: safeURL(p.pdf_link),
      source: safeURL(p.url) || safeURL(scholarURL(p.scholar_link)),
      doi: safeURL(doiURL(p.doi)),
      demo: safeURL(p.demo_url)
    }
  }));
}

async function loadAndRenderPublications() {
  const container = document.getElementById("publications-container");
  if (!container) return;
  publicationsLoaded = false;
  container.setAttribute("aria-busy", "true");
  container.innerHTML = '<p class="loading" role="status">Loading publications…</p>';
  try {
    publications = await fetchPublications();
    if (!Object.hasOwn(categories, activeFilter)) activeFilter = "all";
    updateMemberButtons(publications);
    publicationsLoaded = true;
    applyFiltersAndRender("initial");
  } catch {
    container.innerHTML = '<div class="no-results" role="alert"><p>Publications could not be loaded. Please check your connection.</p><button type="button" class="action-button retry-publications">Try again</button></div>';
    const meta = document.getElementById("pub-update-meta");
    if (meta) meta.textContent = "Publication list unavailable.";
    const pages = document.querySelector(".page-numbers");
    if (pages) pages.innerHTML = "";
    document.querySelectorAll(".pagination-btn").forEach(button => { button.disabled = true; });
  } finally {
    container.removeAttribute("aria-busy");
  }
}

function clearPublicationFilters() {
  activeFilter = "all";
  activeMember = "";
  searchQuery = "";
  currentPage = 1;
  const input = document.querySelector(".pub-search input");
  if (input) input.value = "";
  const url = new URL(window.location);
  ["q", "search", "filter", "member"].forEach(key => url.searchParams.delete(key));
  window.history.replaceState({}, "", url);
  applyFiltersAndRender("reset");
}

function updateFilterButtons(ids) {
  const box = document.querySelector(".pub-filters");
  if (!box) return;
  // Preserve keyboard focus and the row's scroll offset when the static
  // controls already match the downloaded categories.
  const visible = ["all", ...ids.filter(id => id !== "other")];
  if (box.children.length === visible.length && visible.every((id, i) =>
    box.children[i].dataset.filter === id && box.children[i].textContent === (categories[id] || "All")
  )) return;
  let html = `<button class="active" data-filter="all">All</button>`;
  ids.forEach(id => id !== "other" && (html += `<button data-filter="${escapeHTML(id)}">${escapeHTML(categories[id] || id)}</button>`));
  box.innerHTML = html;
  attachFilterListeners();
}

document.addEventListener("DOMContentLoaded", () => {
  const container = document.getElementById("publications-container");
  const pages = document.querySelector(".page-numbers");
  const prev = document.querySelector(".pagination-btn.prev");
  const next = document.querySelector(".pagination-btn.next");
  const searchInput = document.querySelector(".pub-search input");
  const sortSel = document.getElementById("sort-select");
  const sortDir = document.getElementById("sort-direction");

  // Hydrate once, before waiting for the network. Edits made while loading
  // or retrying remain the source of truth when the papers arrive.
  const params = new URLSearchParams(window.location.search);
  activeFilter = params.get("filter") || "all";
  const member = params.get("member");
  activeMember = LAB_MEMBERS.includes(member) ? member : "";
  const query = (params.get("q") || params.get("search") || "").trim();
  searchQuery = query.toLowerCase();
  if (searchInput) searchInput.value = query;
  attachFilterListeners();
  attachMemberFilterListeners();
  applyFiltersAndRender("initial");
  loadAndRenderPublications();
  // Safari changes viewport height when the address bar or keyboard moves.
  // Preserve both horizontal scroll positions until their usable width changes.
  let viewportWidth = innerWidth;
  window.addEventListener("resize", () => {
    if (innerWidth === viewportWidth) return;
    viewportWidth = innerWidth;
    revealActiveFilters();
  }, { passive: true });
  document.querySelectorAll(".pub-filters, .pub-member-filters").forEach(row => {
    row.addEventListener("scroll", () => updateFilterEdges(row), { passive: true });
  });
  window.matchMedia(COMPACT_PAGER).addEventListener("change", () => {
    if (!publicationsLoaded) return;
    const total = getFilteredPublications().length;
    if (total) updatePagination(total);
  });
  container?.addEventListener("click", event => {
    if (event.target.closest(".retry-publications")) {
      container.focus({ preventScroll: true });
      loadAndRenderPublications();
    }
    if (event.target.closest("[data-reset-filters]")) {
      clearPublicationFilters();
      container.focus({ preventScroll: true });
    }
  });
  document.getElementById("clear-pub-filters")?.addEventListener("click", () => {
    clearPublicationFilters();
    searchInput?.focus({ preventScroll: true });
  });

  let searchTimer;
  function scheduleSearch(event) {
    clearTimeout(searchTimer);
    if (event.isComposing) return;
    searchTimer = setTimeout(() => {
      const value = searchInput.value.trim();
      const query = value.toLowerCase();
      if (query === searchQuery) return;
      searchQuery = query;
      currentPage = 1;
      applyFiltersAndRender();
      const url = new URL(window.location);
      url.searchParams.delete("search");
      value ? url.searchParams.set("q", value) : url.searchParams.delete("q");
      window.history.replaceState({}, "", url);
    }, searchInput.value ? 150 : 0);
  }
  searchInput?.addEventListener("input", scheduleSearch);
  searchInput?.addEventListener("compositionend", scheduleSearch);

  function goToPage(page) {
    if (page === currentPage || !container || !publicationsLoaded) return;
    currentPage = page;
    applyFiltersAndRender("page");
    container.focus({ preventScroll: true });
  }

  // A browser can consider a focused link visible even when the sticky
  // controls cover it, especially when tabbing backwards through papers.
  container?.addEventListener("focusin", event => {
    const link = event.target.closest(".pub-links a");
    if (!link) return;
    requestAnimationFrame(() => {
      if (document.activeElement !== link) return;
      const offset = link.getBoundingClientRect().top - resultsInset();
      if (offset < 0) window.scrollBy({ top: offset, behavior: "instant" });
    });
  });

  pages?.addEventListener("click", event => {
    const button = event.target.closest("[data-page]");
    if (button) goToPage(Number(button.dataset.page));
  });
  prev?.addEventListener("click", () => goToPage(currentPage - 1));
  next?.addEventListener("click", () => goToPage(currentPage + 1));

  sortSel?.addEventListener("change", () => {
    sortConfig.field = sortSel.value;
    sortConfig.ascending = sortConfig.field === "priority" || sortConfig.field === "title";
    updateSortDirectionControl(sortDir);
    currentPage = 1;
    applyFiltersAndRender();
  });

  sortDir?.addEventListener("click", () => {
    sortConfig.ascending = !sortConfig.ascending;
    updateSortDirectionControl(sortDir);
    currentPage = 1;
    applyFiltersAndRender();
  });

  updateSortDirectionControl(sortDir);
});

function attachFilterListeners() {
  document.querySelectorAll(".pub-filters button").forEach(btn =>
    btn.addEventListener("click", () => {
      if (activeFilter === btn.dataset.filter && currentPage === 1) return;
      activeFilter = btn.dataset.filter;
      currentPage = 1;
      applyFiltersAndRender("topic");

      const url = new URL(window.location);
      activeFilter === "all" ? url.searchParams.delete("filter") : url.searchParams.set("filter", activeFilter);
      window.history.replaceState({}, "", url);
    })
  );
}

function updateMemberButtons(list) {
  const box = document.querySelector(".pub-member-filters");
  if (!box) return;
  const present = new Set();
  list.forEach(pub => (pub.source_members || []).forEach(member => present.add(member)));
  const members = LAB_MEMBERS.filter(member => present.has(member)).sort(compareMemberNames);
  if (!members.length) {
    box.innerHTML = "";
    return;
  }
  // As with the topics, keep focus and scroll position when nothing changed.
  const current = [...box.querySelectorAll("button")].map(button => button.dataset.member);
  if (current.join("|") === ["", ...members].join("|")) return;
  box.innerHTML = `
    <span class="member-filter-label">People</span>
    <button class="${activeMember ? "" : "active"}" data-member="">All members</button>
    ${members.map(member => `<button class="${member === activeMember ? "active" : ""}" data-member="${escapeHTML(member)}">${escapeHTML(member)}</button>`).join("")}
  `;
  attachMemberFilterListeners();
}

function attachMemberFilterListeners() {
  document.querySelectorAll(".pub-member-filters button").forEach(btn =>
    btn.addEventListener("click", () => {
      if (activeMember === btn.dataset.member && currentPage === 1) return;
      activeMember = btn.dataset.member || "";
      currentPage = 1;
      applyFiltersAndRender("person");

      const url = new URL(window.location);
      activeMember ? url.searchParams.set("member", activeMember) : url.searchParams.delete("member");
      window.history.replaceState({}, "", url);
    })
  );
}

function updateFilterEdges(row) {
  const remaining = row.scrollWidth - row.clientWidth - row.scrollLeft;
  row.classList.toggle("has-earlier", row.scrollLeft > 1);
  row.classList.toggle("has-more", remaining > 1);
}

function revealActiveFilters(group = ".pub-filters, .pub-member-filters", animate = false) {
  // A change to one row shouldn't move the other one under the finger.
  const behavior = animate && !isReducedMotion() ? "smooth" : "instant";
  document.querySelectorAll(group).forEach(row => {
    const button = row.querySelector(".active");
    if (!button) return;
    updateFilterEdges(row);
    if (row.scrollWidth <= row.clientWidth) return;
    if (button.dataset.member === "" || button.dataset.filter === "all") {
      row.scrollTo({ left: 0, behavior });
      return;
    }
    const bounds = row.getBoundingClientRect();
    const item = button.getBoundingClientRect();
    if (item.left < bounds.left + 16 || item.right > bounds.right - 16) {
      row.scrollBy({
        left: item.left - bounds.left - (bounds.width - item.width) / 2,
        behavior
      });
    }
  });
}

function resultsInset() {
  const panel = document.querySelector(".pub-controls");
  const style = getComputedStyle(panel);
  return 16 + (style.position === "sticky"
    ? parseFloat(style.top) + panel.offsetHeight
    : document.querySelector(".header").offsetHeight);
}

function applyFiltersAndRender(reason = "filter") {
  document.querySelectorAll(".pub-filters button").forEach(button => {
    const selected = button.dataset.filter === activeFilter;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  document.querySelectorAll(".pub-member-filters button").forEach(button => {
    const selected = button.dataset.member === activeMember;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  if (reason === "initial" || reason === "reset") revealActiveFilters();
  if (reason === "topic") revealActiveFilters(".pub-filters", true);
  if (reason === "person") revealActiveFilters(".pub-member-filters", true);
  const clear = document.getElementById("clear-pub-filters");
  if (clear) clear.disabled = activeFilter === "all" && !activeMember && !searchQuery;
  if (!publicationsLoaded) return;

  // Measure before replacing the cards. A short or empty result set can
  // otherwise clamp the document scroll position and strand the user below it.
  const box = document.getElementById("publications-container");
  const delta = reason === "initial" ? 0 : box.getBoundingClientRect().top - resultsInset();
  const top = window.scrollY + delta;
  const filtered = getFilteredPublications();
  const totalPages = Math.max(1, Math.ceil(filtered.length / ITEMS_PER_PAGE));
  currentPage = Math.min(currentPage, totalPages);
  renderPublications(filtered);
  updatePublicationMeta(filtered.length);
  if (reason === "page" || delta < 0) {
    window.scrollTo({ top, behavior: reason === "page" && !isReducedMotion() ? "smooth" : "instant" });
  }
}

function updatePublicationMeta(visibleCount = publications.length) {
  const el = document.getElementById("pub-update-meta");
  if (!el) return;
  const count = publications.length;
  const date = publicationMeta.lastUpdated ? new Date(publicationMeta.lastUpdated) : null;
  const dateLabel = date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
    : "";
  const countLabel = visibleCount === count
    ? `${count} publications`
    : `${visibleCount} shown of ${count} publications`;
  el.textContent = dateLabel
    ? `${countLabel}. Scholar citation data last refreshed ${dateLabel}.`
    : `${countLabel}.`;
}

function getFilteredPublications() {
  let filtered =
    activeFilter === "all" ? publications : publications.filter(p => p.categories?.includes(activeFilter));

  if (searchQuery) {
    const q = searchQuery.trim();
    filtered = filtered.filter(
      p =>
        String(p.title || "").toLowerCase().includes(q) ||
        String(p.abstract || "").toLowerCase().includes(q) ||
        String(p.summary || "").toLowerCase().includes(q) ||
        String(p.authors || "").toLowerCase().includes(q) ||
        String(p.venue || "").toLowerCase().includes(q) ||
        String(p.doi || "").toLowerCase().includes(q) ||
        String(p.year || "").includes(q) ||
        (p.source_members || []).join(" ").toLowerCase().includes(q) ||
        (p.categories || []).map(categoryLabel).join(" ").toLowerCase().includes(q) ||
        (p.llm_tags || []).join(" ").toLowerCase().includes(q)
    );
  }
  if (activeMember) {
    const target = normalizeAuthorName(activeMember);
    const aliases = [activeMember, ...(LAB_MEMBER_ALIASES[activeMember] || [])].map(normalizeAuthorName);
    filtered = filtered.filter(p => {
      const members = (p.source_members || []).map(normalizeAuthorName);
      if (members.includes(target)) return true;
      const authors = String(p.authors || "").split(/[,;]|\band\b/i).map(normalizeAuthorName);
      return aliases.some(alias => authors.includes(alias));
    });
  }
  return sortPublications(filtered);
}

function highlightAuthors(str) {
  const pairs = LAB_MEMBERS.map(n => {
    const parts = n.split(/\s+/);
    const first = parts[0];
    // Handle compound last names like "van Herten"
    const last = parts.slice(1).join(" ") || "";
    return { f: first.toLowerCase(), fi: first[0].toLowerCase(), l: last.toLowerCase() };
  });

  return str
    .split(", ")
    .map(rawName => {
      const display = rawName.trim();
      const norm = normalizeAuthorName(display);
      const safeDisplay = escapeHTML(display);

      // Direct alias / full match
      let isLab = LAB_ALIAS_SET.has(norm);

      if (!isLab) {
        // Try initial + last name heuristic
        isLab = pairs.some(p => {
          if (!p.l) return false;
            // Match full first + last
          if (norm.includes(p.f) && norm.includes(p.l)) return true;
          // Match first initial + last (supports compound last names)
          const lastEsc = p.l.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
          const re = new RegExp(`^${p.fi}\\s+${lastEsc}$`); // e.g. c li
          if (re.test(norm)) return true;
          // With optional middle initial(s)
          const reMid = new RegExp(`^${p.fi}(?:\\s+[a-z]){0,2}\\s+${lastEsc}$`); // a h berger
          if (reMid.test(norm)) return true;
          return false;
        });
      }

      return isLab ? `<span class="lab-member">${safeDisplay}</span>` : safeDisplay;
    })
    .join(", ");
}

function formatAuthors(raw) {
  if (!raw) return "";
  const list = raw.replace(/ and /g, ", ").split(",").map(a => a.trim()).filter(Boolean);
  // Some records already end in an ellipsis. Their last visible author
  // is not necessarily the final author of the paper.
  if (["...", "…"].includes(list.at(-1))) {
    return list.slice(0, -1).join(", ") + ", …";
  }
  return list.length <= 5
    ? list.join(", ")
    : `${list.slice(0, 3).join(", ")}, …, ${list.slice(-2).join(", ")}`;
}

function sortPublications(arr) {
  return [...arr].sort((a, b) => {
    if (sortConfig.field === "priority") {
      const pa = a.promotion_rank != null && Number.isFinite(+a.promotion_rank) ? +a.promotion_rank : 9999;
      const pb = b.promotion_rank != null && Number.isFinite(+b.promotion_rank) ? +b.promotion_rank : 9999;
      if (pa !== pb) return sortConfig.ascending ? pa - pb : pb - pa;
      const yearDiff = (+b.year || 0) - (+a.year || 0);
      if (yearDiff) return yearDiff;
      return (+b.citations || 0) - (+a.citations || 0);
    }

    let A = a[sortConfig.field] ?? "";
    let B = b[sortConfig.field] ?? "";
    if (sortConfig.field === "title") (A = A.toLowerCase()), (B = B.toLowerCase());
    if (["year", "citations"].includes(sortConfig.field)) (A = +A || 0), (B = +B || 0);
    if (A === B) return 0;
    const cmp = A < B ? -1 : 1;
    return sortConfig.ascending ? cmp : -cmp;
  });
}

function badges(cats) {
  if (!cats?.length) return '<span class="pub-category-badge other">Research</span>';
  return cats.map(c => `<span class="pub-category-badge ${escapeClassName(c)}">${escapeHTML(categoryLabel(c))}</span>`).join("");
}

function tags(tagsList) {
  if (!tagsList?.length) return "";
  return `
    <div class="pub-tags">
      ${tagsList.slice(0, 6).map(tag => `<span>${escapeHTML(tag)}</span>`).join("")}
    </div>`;
}

function labMemberRow(pub) {
  const members = displayMembers(pub, 4);
  if (!members.shown.length) return "";
  return `
    <div class="pub-lab-row">
      <span class="pub-lab-label">Lab</span>
      ${members.shown.map(member => `<span class="pub-lab-chip">${escapeHTML(member)}</span>`).join("")}
      ${members.hidden ? `<span class="pub-lab-chip">+${members.hidden}</span>` : ""}
    </div>`;
}

function renderPublication(p, index = 0) {
  const a = ellipsis(formatAuthors(p.authors), 180);
  const summary = ellipsis(p.summary || p.abstract, 320);
  const title = escapeHTML(p.title);
  const venue = escapeHTML(formatVenue(p.venue));
  const fullVenue = escapeHTML(p.venue || formatVenue(p.venue));
  const thumbnail = escapeHTML(versionedImage(publicationImage(p)));
  const imageLoading = index === 0 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';
  const { source, doi } = p.links;
  const isScholar = /^https?:\/\/scholar\.google\.com\//i.test(source);
  const isDOI = /^https?:\/\/(?:dx\.)?doi\.org\//i.test(source);
  const sourceLabel = isScholar ? "Scholar" : isDOI ? "DOI" : "Paper";
  const duplicateDOI = isDOI && doiURL(source) === doi;
  const citationLabel = p.citations ? `${p.citations} citation${+p.citations === 1 ? "" : "s"}` : "";
  return `
    <article class="pub-item" data-categories="${escapeHTML(p.categories?.join(" ") || "other")}">
      <div class="pub-thumb"><img src="${thumbnail}" alt="" ${imageLoading} decoding="async" onerror="this.onerror=null;this.src='${DEFAULT_PUBLICATION_IMAGE}';"></div>
      <div class="pub-content">
        <div class="pub-topline">
          <div class="pub-categories">${badges(visibleCategories(p, 3))}</div>
          <div class="pub-stats">
            ${p.year ? `<span>${escapeHTML(p.year)}</span>` : ""}
            ${citationLabel ? `<span>${escapeHTML(citationLabel)}</span>` : ""}
          </div>
        </div>
        <h3 title="${title}">${title}</h3>
        <p class="authors">${highlightAuthors(a)}</p>
        ${labMemberRow(p)}
        <div class="pub-meta">
          <span class="venue-name" title="${fullVenue}">${venue}</span>
        </div>
        ${tags(p.llm_tags)}
        ${summary ? `<p class="abstract">${escapeHTML(summary)}</p>` : ""}
        <div class="pub-links">
          ${p.links.demo ? `<a href="${escapeHTML(p.links.demo)}" class="btn-link demo" target="_blank" rel="noopener" aria-label="Open live demo for ${title}">Demo</a>` : ""}
          ${p.links.pdf ? `<a href="${escapeHTML(p.links.pdf)}" class="btn-link pdf" target="_blank" rel="noopener" aria-label="Open PDF for ${title}">PDF</a>` : ""}
          ${doi && !duplicateDOI ? `<a href="${escapeHTML(doi)}" class="btn-link doi" target="_blank" rel="noopener" aria-label="Open DOI for ${title}">DOI</a>` : ""}
          ${source ? `<a href="${escapeHTML(source)}" class="btn-link link" target="_blank" rel="noopener" aria-label="${sourceLabel} link for ${title}">${sourceLabel}</a>` : ""}
        </div>
      </div>
    </article>`;
}

function renderPublications(list) {
  const box = document.getElementById("publications-container");
  if (!box) return;

  if (!list.length) {
    box.innerHTML = '<div class="no-results">No publications match these filters. <button type="button" class="action-button" data-reset-filters>Clear filters</button></div>';
    const pages = document.querySelector(".page-numbers");
    if (pages) pages.innerHTML = "";
    document.querySelector(".pagination-btn.prev")?.setAttribute("disabled", "");
    document.querySelector(".pagination-btn.next")?.setAttribute("disabled", "");
    return;
  }

  const start = (currentPage - 1) * ITEMS_PER_PAGE;
  const slice = list.slice(start, start + ITEMS_PER_PAGE);
  box.innerHTML = slice.map((pub, index) => renderPublication(pub, index)).join("");
  updatePagination(list.length);
}

function updatePagination(total) {
  const pages = document.querySelector(".page-numbers");
  const prev = document.querySelector(".pagination-btn.prev");
  const next = document.querySelector(".pagination-btn.next");
  if (!pages || !prev || !next) return;

  const totalPages = Math.ceil(total / ITEMS_PER_PAGE);
  // Phones show a three-page window so the pager stays on a single row.
  const max = window.matchMedia(COMPACT_PAGER).matches ? 3 : 5;
  let s = Math.max(1, currentPage - Math.floor(max / 2));
  let e = Math.min(totalPages, s + max - 1);
  if (e - s + 1 < max) s = Math.max(1, e - max + 1);

  let html = "";
  if (s > 1) {
    html += `<button type="button" data-page="1" aria-label="Go to page 1">1</button>`;
    if (s > 2) html += `<span class="ellipsis">...</span>`;
  }

  for (let i = s; i <= e; i++)
    html += `<button type="button" class="${i === currentPage ? "active" : ""}" data-page="${i}" aria-label="Go to page ${i}" ${i === currentPage ? 'aria-current="page"' : ""}>${i}</button>`;

  if (e < totalPages) {
    if (e < totalPages - 1) html += `<span class="ellipsis">...</span>`;
    html += `<button type="button" data-page="${totalPages}" aria-label="Go to page ${totalPages}">${totalPages}</button>`;
  }

  pages.innerHTML = html;
  prev.disabled = currentPage === 1;
  next.disabled = currentPage === totalPages;
}

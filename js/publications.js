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

// First names in print that differ from the name on this site.
const LAB_FIRST_NAMES = { "Alexander Berger": "alex", "Chenjun Li": "matt", "Roel van Herten": "rudolf" };

// "Rudolf L. M. van Herten", "JC Paetzold" and "J. C. Paetzold*" are members, "C. Liu" is not.
function isMember(author, members) {
  const name = searchTerms(author).join(" ");
  const given = author.replace(/[^\p{L}\s-]/gu, "").trim().split(/\s+/)[0] || "";
  return members.some(member => {
    const [first, ...rest] = searchTerms(member);
    if (!name.endsWith(` ${rest.filter(part => part.length > 1).join(" ")}`)) return false;
    return [first, LAB_FIRST_NAMES[member]].includes(plainText(given)) ||
      (/^\p{Lu}{1,3}$/u.test(given) && given[0].toLowerCase() === first[0]);
  });
}

function updateSortDirectionControl(button) {
  if (!button) return;
  button.classList.toggle("descending", !sortConfig.ascending);
  button.setAttribute("aria-label", sortConfig.ascending ? "Sort ascending" : "Sort descending");
}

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
    source_members: p.source_members || [],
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
    window.finishScrollRestoration?.();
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

// The address always describes the list, so Reload, Back and a shared link restore it.
function syncURL() {
  const url = new URL(window.location);
  const query = document.querySelector(".pub-search input")?.value.trim();
  const state = {
    search: "",
    q: searchQuery && query,
    filter: activeFilter !== "all" && activeFilter,
    member: activeMember,
    sort: sortConfig.field !== "priority" && sortConfig.field,
    order: sortConfig.ascending !== startsAscending(sortConfig.field) && (sortConfig.ascending ? "asc" : "desc"),
    page: currentPage > 1 && currentPage
  };
  Object.entries(state).forEach(([key, value]) => value ? url.searchParams.set(key, value) : url.searchParams.delete(key));
  window.history.replaceState({}, "", url);
}

const startsAscending = field => field === "priority" || field === "title";

function clearPublicationFilters() {
  activeFilter = "all";
  activeMember = "";
  searchQuery = "";
  currentPage = 1;
  const input = document.querySelector(".pub-search input");
  if (input) input.value = "";
  applyFiltersAndRender("reset");
  syncURL();
}

// Labels that help on a card but are too rare for a filter of their own.
const UNFILTERED_CATEGORIES = ["other", "remote-sensing"];

function updateFilterButtons(ids) {
  const box = document.querySelector(".pub-filters");
  if (!box) return;
  // Preserve keyboard focus and the row's scroll offset when the static
  // controls already match the downloaded categories.
  const visible = ["all", ...ids.filter(id => !UNFILTERED_CATEGORIES.includes(id))];
  if (box.children.length === visible.length && visible.every((id, i) =>
    box.children[i].dataset.filter === id && box.children[i].textContent === (categories[id] || "All")
  )) return;
  let html = `<button class="active" data-filter="all">All</button>`;
  visible.slice(1).forEach(id => html += `<button data-filter="${escapeHTML(id)}">${escapeHTML(categories[id] || id)}</button>`);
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
  const field = params.get("sort");
  sortConfig.field = [...sortSel?.options || []].some(option => option.value === field) ? field : "priority";
  sortConfig.ascending = params.has("order") ? params.get("order") === "asc" : startsAscending(sortConfig.field);
  // After Back, the browser puts the old choice into the menu without an event.
  if (sortSel) sortSel.value = sortConfig.field;
  currentPage = Math.max(1, parseInt(params.get("page"), 10) || 1);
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
  document.getElementById("clear-pub-filters")?.addEventListener("click", event => {
    clearPublicationFilters();
    // The button switches itself off, so give a keyboard user a new place.
    // After a tap this would only open the phone's keyboard.
    if (!event.detail) searchInput?.focus({ preventScroll: true });
  });

  let searchTimer;
  function search() {
    clearTimeout(searchTimer);
    const query = searchInput.value.trim().toLowerCase();
    if (query === searchQuery) return;
    searchQuery = query;
    currentPage = 1;
    applyFiltersAndRender();
    syncURL();
  }
  function scheduleSearch(event) {
    clearTimeout(searchTimer);
    if (!event.isComposing) searchTimer = setTimeout(search, searchInput.value ? 150 : 0);
  }
  // The Search key on a phone puts the keyboard away and shows the papers.
  searchInput?.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    search();
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    searchInput.blur();
    showResults();
  });
  searchInput?.addEventListener("input", scheduleSearch);
  searchInput?.addEventListener("compositionend", scheduleSearch);

  function goToPage(page) {
    if (page === currentPage || !container || !publicationsLoaded) return;
    currentPage = page;
    applyFiltersAndRender("page");
    syncURL();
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
    sortConfig.ascending = startsAscending(sortConfig.field);
    updateSortDirectionControl(sortDir);
    currentPage = 1;
    applyFiltersAndRender();
    syncURL();
  });

  sortDir?.addEventListener("click", () => {
    sortConfig.ascending = !sortConfig.ascending;
    updateSortDirectionControl(sortDir);
    currentPage = 1;
    applyFiltersAndRender();
    syncURL();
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
      syncURL();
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
    <button class="${activeMember ? "" : "active"}" data-member="" aria-label="All members">All</button>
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
      syncURL();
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

// On a phone the filters fill the first screen. Someone who picked a paper in
// the site search should see that paper. Reload and Back keep their position.
function showLinkedPaper() {
  const fresh = performance.getEntriesByType("navigation")[0]?.type === "navigate";
  if (!searchQuery || !fresh || window.scrollY || !window.matchMedia("(max-width: 768px)").matches) return;
  // Safari runs this before the style sheets are applied. The first frame comes after them.
  requestAnimationFrame(() => document.getElementById("publications-container").scrollIntoView({ behavior: "instant" }));
}

function showResults() {
  const box = document.getElementById("publications-container");
  window.scrollTo({ top: window.scrollY + box.getBoundingClientRect().top - resultsInset(), behavior: isReducedMotion() ? "instant" : "smooth" });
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
  if (reason === "initial" && !publicationsLoaded) showLinkedPaper();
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
    : `${visibleCount} of ${count} publications`;
  el.textContent = countLabel;
  const source = document.getElementById("pub-update-source");
  if (source) source.textContent = dateLabel ? `Scholar citations, ${dateLabel}` : "";
}

// Fold each record once. Typing then only compares strings.
const publicationTexts = new WeakMap();
function publicationText(p) {
  if (!publicationTexts.has(p)) {
    publicationTexts.set(p, searchableText(p.title, p.authors, p.source_members, p.venue, p.year, p.doi, arxivNumber(p),
      p.summary, p.abstract, (p.categories || []).map(categoryLabel), p.llm_tags));
  }
  return publicationTexts.get(p);
}

function getFilteredPublications() {
  let filtered =
    activeFilter === "all" ? publications : publications.filter(p => p.categories?.includes(activeFilter));

  const terms = searchTerms(searchQuery);
  if (terms.length) filtered = filtered.filter(p => matchesTerms(publicationText(p), terms));
  if (activeMember) {
    filtered = filtered.filter(p => p.source_members?.length ? p.source_members.includes(activeMember)
      : String(p.authors || "").split(/[,;]|\band\b/i).some(author => isMember(author, [activeMember])));
  }
  return sortPublications(filtered);
}

function highlightAuthors(authors, members = []) {
  return authors.split(", ").map(author => isMember(author, members)
    ? `<span class="lab-member">${escapeHTML(author)}</span>` : escapeHTML(author)).join(", ");
}

// Long lists keep the first three authors, the last two and everyone from the lab.
function formatAuthors(raw, members = []) {
  if (!raw) return "";
  const list = raw.replace(/ and /g, ", ").split(",").map(a => a.trim()).filter(Boolean);
  // Some records already end in an ellipsis. Their last visible author
  // is not necessarily the final author of the paper.
  if (["...", "…"].includes(list.at(-1))) {
    return list.slice(0, -1).join(", ") + ", …";
  }
  if (list.length <= 6) return list.join(", ");
  const keep = list.map((author, i) => i < 3 || i >= list.length - 2 || isMember(author, members));
  return list.map((author, i) => keep[i] ? author : keep[i - 1] ? "…" : "").filter(Boolean).join(", ");
}

function sortPublications(arr) {
  // A link to one paper must show that paper first, also if others mention it.
  const phrase = searchTerms(searchQuery).join(" ");
  const named = new Map(!phrase ? [] : arr.map(p => {
    const title = searchTerms(p.title).join(" ");
    return [p, title === phrase ? 2 : Number(matchesTerms(` ${title}`, [phrase]))];
  }));
  const rank = p => p.promotion_rank != null && Number.isFinite(+p.promotion_rank) ? +p.promotion_rank : 9999;
  const recent = (a, b) => (+b.year || 0) - (+a.year || 0) || (+b.citations || 0) - (+a.citations || 0);
  return [...arr].sort((a, b) => {
    if (sortConfig.field === "priority") {
      if (phrase && named.get(a) !== named.get(b)) return named.get(b) - named.get(a);
      return (sortConfig.ascending ? rank(a) - rank(b) : rank(b) - rank(a)) || recent(a, b);
    }

    let A = a[sortConfig.field] ?? "";
    let B = b[sortConfig.field] ?? "";
    if (sortConfig.field === "title") (A = A.toLowerCase()), (B = B.toLowerCase());
    if (["year", "citations"].includes(sortConfig.field)) (A = +A || 0), (B = +B || 0);
    // Papers of the same year keep the featured order, then the most cited first.
    if (A === B) return rank(a) - rank(b) || recent(a, b);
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
  const summary = ellipsis(p.summary || p.abstract, 320);
  const title = escapeHTML(p.title);
  const venue = escapeHTML(p.venue);
  const thumbnail = escapeHTML(versionedImage(publicationImage(p)));
  const imageLoading = index === 0 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';
  const { source, doi } = p.links;
  const isScholar = /^https?:\/\/scholar\.google\.com\//i.test(source);
  const isDOI = /^https?:\/\/(?:dx\.)?doi\.org\//i.test(source);
  const sourceLabel = isScholar ? "Scholar" : isDOI ? "DOI" : "Paper";
  const main = source || doi || p.links.pdf;
  const duplicateDOI = isDOI && doiURL(source) === doi;
  // A publisher address that contains the DOI opens the same page as the DOI.
  const samePage = doi && source && !isDOI && source.toLowerCase().includes(doi.replace(/^https?:\/\/doi\.org\//i, "").toLowerCase());
  // Always show the topic that the visitor has chosen.
  const topics = visibleCategories(p, 3);
  if (activeFilter !== "all" && p.categories?.includes(activeFilter) && !topics.includes(activeFilter)) topics[2] = activeFilter;
  const citationLabel = p.citations ? `${p.citations} citation${+p.citations === 1 ? "" : "s"}` : "";
  return `
    <article class="pub-item" data-categories="${escapeHTML(p.categories?.join(" ") || "other")}">
      <div class="pub-thumb"><img src="${thumbnail}" alt="" ${imageLoading} decoding="async" onerror="this.onerror=null;this.src='${DEFAULT_PUBLICATION_IMAGE}';"></div>
      <div class="pub-content">
        <div class="pub-topline">
          <div class="pub-categories">${badges(topics)}</div>
          <div class="pub-stats">
            ${p.year ? `<span>${escapeHTML(p.year)}</span>` : ""}
            ${citationLabel ? `<span>${escapeHTML(citationLabel)}</span>` : ""}
          </div>
        </div>
        <h3 title="${title}">${main ? `<a href="${escapeHTML(main)}" target="_blank" rel="noopener" tabindex="-1">${title}</a>` : title}</h3>
        <p class="authors">${highlightAuthors(formatAuthors(p.authors, p.source_members), p.source_members)}</p>
        ${labMemberRow(p)}
        <div class="pub-meta">
          <span class="venue-name">${venue}</span>
        </div>
        ${tags(p.llm_tags)}
        ${summary ? `<p class="abstract">${escapeHTML(summary)}</p>` : ""}
        <div class="pub-links">
          ${p.links.demo ? `<a href="${escapeHTML(p.links.demo)}" class="btn-link demo" target="_blank" rel="noopener" aria-label="Open live demo for ${title}">Demo</a>` : ""}
          ${p.links.pdf ? `<a href="${escapeHTML(p.links.pdf)}" class="btn-link pdf" target="_blank" rel="noopener" aria-label="Open PDF for ${title}">PDF</a>` : ""}
          ${doi && !duplicateDOI ? `<a href="${escapeHTML(doi)}" class="btn-link doi" target="_blank" rel="noopener" aria-label="Open DOI for ${title}">DOI</a>` : ""}
          ${source && !samePage ? `<a href="${escapeHTML(source)}" class="btn-link link" target="_blank" rel="noopener" aria-label="${sourceLabel} link for ${title}">${sourceLabel}</a>` : ""}
        </div>
      </div>
    </article>`;
}

function renderPublications(list) {
  const box = document.getElementById("publications-container");
  if (!box) return;

  if (!list.length) {
    box.innerHTML = '<div class="no-results"><p>No publications match your search and filters.</p><button type="button" class="action-button" data-reset-filters>Clear filters</button></div>';
    const pages = document.querySelector(".page-numbers");
    if (pages) pages.innerHTML = "";
    document.querySelector(".pagination-btn.prev")?.setAttribute("disabled", "");
    document.querySelector(".pagination-btn.next")?.setAttribute("disabled", "");
    document.querySelector(".pagination")?.toggleAttribute("hidden", true);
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
  // One page needs no pager.
  pages.closest(".pagination").hidden = totalPages < 2;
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

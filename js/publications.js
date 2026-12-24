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
  button.setAttribute("aria-label", sortConfig.ascending ? "Order: ascending" : "Order: descending");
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
  categories = { ...data.categories, code: "Code & data" };
  updateFilterButtons(Object.keys(categories));
  return data.publications.map(p => ({
    ...p,
    source_members: p.source_members || [],
    thumbnail: publicationImage(p),
    links: {
      pdf: safeURL(p.pdf_link),
      source: safeURL(p.url) || safeURL(scholarURL(p.scholar_link)),
      doi: safeURL(doiURL(p.doi)),
      demo: safeURL(p.demo_url),
      code: safeURL(p.code_url),
      data: safeURL(p.data_url)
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
    document.querySelector(".pagination")?.toggleAttribute("hidden", true);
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

// Back can leave a step within the page, such as the skip link. The list stays, so its address stays too.
window.addEventListener?.("popstate", syncURL);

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
  const linked = (params.get("q") || params.get("search") || "").trim();
  // On a slow connection, visitors can type before this script arrives.
  const typed = searchInput?.value.trim();
  searchQuery = (typed || linked).toLowerCase();
  if (searchInput && !typed) searchInput.value = linked;
  const field = params.get("sort");
  sortConfig.field = [...sortSel?.options || []].some(option => option.value === field) ? field : "priority";
  sortConfig.ascending = params.has("order") ? params.get("order") === "asc" : startsAscending(sortConfig.field);
  // After Back, the browser puts the old choice into the menu without an event.
  if (sortSel) sortSel.value = sortConfig.field;
  currentPage = Math.max(1, parseInt(params.get("page"), 10) || 1);
  if (typed && typed !== linked) {
    currentPage = 1;
    syncURL();
  }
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
    const cite = event.target.closest("[data-cite]");
    if (cite) copyCitation(cite);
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

  // On phones the topics and people scroll sideways. A browser leaves a button
  // that it reaches with the Tab key cut off at the edge.
  document.querySelector(".pub-controls")?.addEventListener("focusin", event => {
    if (event.target.matches(":is(.pub-filters, .pub-member-filters) button:focus-visible")) {
      event.target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    }
  });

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

// The fades grow with the way to go. Switched on at once, they would blink under the finger.
function updateFilterEdges(row) {
  const fade = way => `${Math.min(24, Math.max(0, way))}px`;
  row.style.setProperty("--fade-start", fade(row.scrollLeft));
  row.style.setProperty("--fade-end", fade(row.scrollWidth - row.clientWidth - row.scrollLeft));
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
  const header = document.querySelector(".header");
  const style = getComputedStyle(panel);
  if (style.position === "sticky") return 16 + parseFloat(style.top) + panel.offsetHeight;
  // In very low windows the header scrolls away with the page.
  return 16 + (getComputedStyle(header).position === "fixed" ? header.offsetHeight : 0);
}

// On a phone the filters fill the first screen. Someone who picked a paper in
// the site search should see that paper. Reload and Back keep their position,
// and someone who is already typing here keeps the field.
function showLinkedPaper() {
  const fresh = performance.getEntriesByType("navigation")[0]?.type === "navigate";
  if (!searchQuery || !fresh || window.scrollY || !window.matchMedia("(max-width: 768px)").matches) return;
  if (document.activeElement?.matches(".pub-search input")) return;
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
    ? date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })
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
  let filtered = activeFilter === "all" ? publications : publications.filter(p => activeFilter === "code"
    ? p.links?.code || p.links?.data : p.categories?.includes(activeFilter));

  const terms = searchTerms(searchQuery);
  const hasTerms = termMatcher(terms);
  if (terms.length) filtered = filtered.filter(p => hasTerms(publicationText(p)));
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
  const list = String(raw).replace(/ and /g, ", ").split(",").map(a => a.trim()).filter(Boolean);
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
  // Papers with the words as typed come before those with the singular of a plural.
  const terms = searchTerms(searchQuery);
  const phrase = terms.join(" ");
  const hasPhrase = termMatcher([phrase]);
  const hasWords = termMatcher(terms, false);
  const named = new Map(!phrase ? [] : arr.map(p => {
    const title = searchTerms(p.title).join(" ");
    return [p, title === phrase ? 3 : hasPhrase(` ${title}`) ? 2 : Number(hasWords(publicationText(p)))];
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
          ${p.links.code ? `<a href="${escapeHTML(p.links.code)}" class="btn-link code" target="_blank" rel="noopener" aria-label="Code for ${title}">Code</a>` : ""}
          ${p.links.data ? `<a href="${escapeHTML(p.links.data)}" class="btn-link data" target="_blank" rel="noopener" aria-label="Data for ${title}">Data</a>` : ""}
          ${doi && !duplicateDOI ? `<a href="${escapeHTML(doi)}" class="btn-link doi" target="_blank" rel="noopener" aria-label="Open DOI for ${title}">DOI</a>` : ""}
          ${source && !samePage ? `<a href="${escapeHTML(source)}" class="btn-link link" target="_blank" rel="noopener" aria-label="${sourceLabel} link for ${title}">${sourceLabel}</a>` : ""}
          <button type="button" class="btn-link cite" data-cite="${escapeHTML(p.id)}" aria-label="Cite: copy BibTeX for ${title}"><span>Cite</span><span>Copied</span></button>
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
    box.setAttribute("aria-label", "Publication results");
    return;
  }

  const start = (currentPage - 1) * ITEMS_PER_PAGE;
  const slice = list.slice(start, start + ITEMS_PER_PAGE);
  box.innerHTML = slice.map((pub, index) => renderPublication(pub, index)).join("");
  updatePagination(list.length);
}

/* --- citations --- */

// Reference lists spell these out. Every other venue is cited as printed on the card.
const PROCEEDINGS = {
  AAAI: "AAAI Conference on Artificial Intelligence",
  CVPR: "IEEE/CVF Conference on Computer Vision and Pattern Recognition",
  ECCV: "European Conference on Computer Vision",
  ICCV: "IEEE/CVF International Conference on Computer Vision",
  ICLR: "International Conference on Learning Representations",
  ICML: "International Conference on Machine Learning",
  IPMI: "Information Processing in Medical Imaging",
  ISBI: "IEEE International Symposium on Biomedical Imaging",
  MICCAI: "Medical Image Computing and Computer Assisted Intervention",
  MIDL: "Medical Imaging with Deep Learning",
  NeurIPS: "Advances in Neural Information Processing Systems",
  WACV: "IEEE/CVF Winter Conference on Applications of Computer Vision"
};

const TEX = {
  "\\": "\\textbackslash{}", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}", "–": "--", "—": "---", "’": "'",
  "₂": "$_2$", "₄": "$_4$", "⁺": "$^+$", "β": "$\\beta$", "ν": "$\\nu$", "χ": "$\\chi$"
};
const texText = value => String(value ?? "").normalize("NFC")
  .replace(/[\\~^–—’₂₄⁺βνχ&%$#_{}]/g, c => TEX[c] || `\\${c}`);

// paetzold2021whole. A second paper with the same key gets a "b".
const citationKeys = new WeakMap();
function citationKey(pub) {
  if (!citationKeys.has(pub)) {
    const used = new Set();
    (publications.includes(pub) ? publications : [pub]).forEach(p => {
      const words = text => plainText(text).split(" ").filter(Boolean);
      const name = `${words(String(p.authors || "").split(",")[0]).at(-1) || "paper"}${p.year || ""}${
        words(p.title).find(word => !/^(?:an?|the|on|of|for|from|in|to)$/.test(word)) || ""}`;
      let key = name;
      for (let n = 98; used.has(key); n++) key = name + String.fromCharCode(n);
      used.add(key);
      citationKeys.set(p, key);
    });
  }
  return citationKeys.get(pub);
}

function bibtex(p) {
  const venue = String(p.venue || "");
  const thesis = venue.match(/^(.+ thesis), (.+)$/);
  const meeting = venue.match(/^(.*?) ?\b(?:19|20)\d\d\b(?: \((.+)\))?$/);
  const preprint = /^(?:\w+Rxiv|arXiv|Manuscript|US patent application)$/i.test(venue);
  const [type, field, value] = thesis ? [/^PhD/.test(venue) ? "phdthesis" : "mastersthesis", "school", thesis[2]]
    : preprint ? ["misc", "howpublished", venue]
    : meeting ? ["inproceedings", "booktitle", PROCEEDINGS[meeting[1]] ? `${PROCEEDINGS[meeting[1]]} (${meeting[1]})` : meeting[1]]
    : ["article", "journal", venue];
  const doi = String(p.doi || "").replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
  const arxiv = venue === "arXiv" && arxivNumber(p);
  const fields = {
    title: `{${texText(p.title)}}`,
    author: String(p.authors || "").split(/\s*,\s*/).filter(Boolean).map(name => /^(?:…|\.{3})$/.test(name) ? "others"
      : / consortium$/i.test(name) ? `{${texText(name)}}` : texText(name)).join(" and "),
    [field]: texText(value),
    year: p.year,
    note: meeting?.[2] && texText(meeting[2][0].toUpperCase() + meeting[2].slice(1)),
    eprint: arxiv,
    archivePrefix: arxiv && "arXiv",
    doi,
    url: !doi && safeURL(p.url)
  };
  return `@${type}{${citationKey(p)},\n${Object.entries(fields).filter(([, text]) => text)
    .map(([name, text]) => `  ${name} = {${text}}`).join(",\n")}\n}\n`;
}

function saveBibTeX(name, text) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/x-bibtex;charset=utf-8" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

async function copyCitation(button) {
  const pub = publications.find(p => String(p.id) === button.dataset.cite);
  if (!pub) return;
  const text = bibtex(pub);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    saveBibTeX(`${citationKey(pub)}.bib`, text); // The browser refused the clipboard.
    return;
  }
  const status = document.getElementById("cite-status");
  button.classList.add("copied");
  if (status) status.textContent = "BibTeX copied";
  clearTimeout(button.copiedTimer);
  button.copiedTimer = setTimeout(() => {
    button.classList.remove("copied");
    if (status) status.textContent = "";
  }, 1800);
}

function updatePagination(total) {
  const pages = document.querySelector(".page-numbers");
  const prev = document.querySelector(".pagination-btn.prev");
  const next = document.querySelector(".pagination-btn.next");
  if (!pages || !prev || !next) return;

  const totalPages = Math.ceil(total / ITEMS_PER_PAGE);
  // One page needs no pager.
  pages.closest(".pagination").hidden = totalPages < 2;
  document.getElementById("publications-container")?.setAttribute("aria-label",
    totalPages < 2 ? "Publication results" : `Publication results, page ${currentPage} of ${totalPages}`);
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

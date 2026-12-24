/* Shared helpers used by every page.
   Loaded first (classic script, defer) so components.js, main.js,
   featured-publications.js and the publications module can all reuse them. */

// Safari learned these two only in version 15.4.
Array.prototype.at ??= function (index) { return this[index < 0 ? this.length + index : index]; };
Object.hasOwn ??= (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/* Older Safari versions report an error for :focus-visible. */
function showsFocus(element) {
  try { return element.matches(":focus-visible"); } catch { return element === document.activeElement; }
}

const SITE_VERSION = "20261224a";

const SITE_SCRIPT_URL = document.currentScript?.src
  ? new URL(document.currentScript.src, document.baseURI)
  : new URL("./js/site-utils.js", document.baseURI);
const SITE_ROOT_URL = new URL("../", SITE_SCRIPT_URL);

function siteAssetPath(path) {
  return new URL(String(path || "").replace(/^\.?\//, ""), SITE_ROOT_URL).href;
}

function versionedAssetURL(path) {
  const url = new URL(siteAssetPath(path));
  url.searchParams.set("v", SITE_VERSION);
  return url.href;
}

/* Same as versionedAssetURL, but leaves absolute/data URLs untouched. */
function versionedImage(src) {
  const link = normalizeLink(src);
  if (!link || /^(?:https?:|data:|blob:)/i.test(link)) return link;
  return versionedAssetURL(link);
}

window.PaetzoldSite = {
  ...(window.PaetzoldSite || {}),
  assetBasePath: SITE_ROOT_URL.href,
  assetPath: siteAssetPath,
  componentVersion: SITE_VERSION
};

// Pointer velocity in CSS pixels per second. Weight samples by elapsed time,
// forget a previous direction on reversal and let a held finger come to rest.
function pointerVelocity(event) {
  let x = event.clientX, y = event.clientY, time = event.timeStamp;
  let vx = 0, vy = 0;
  function sample(point) {
    if (point.timeStamp < time) return;
    const dt = Math.max(1, point.timeStamp - time);
    const retain = Math.exp(-dt / 24);
    const blend = (v, delta) => {
      const previous = v * delta < 0 ? 0 : v;
      return previous * retain + (1 - retain) * delta * 1000 / dt;
    };
    vx = blend(vx, point.clientX - x);
    vy = blend(vy, point.clientY - y);
    x = point.clientX;
    y = point.clientY;
    time = point.timeStamp;
  }
  return {
    move(event) {
      // Use all available touch samples for momentum, but only the latest
      // position for painting. Do not count the last sample twice.
      const points = event.getCoalescedEvents?.();
      if (points?.length) {
        for (const point of points) sample(point);
      }
      if (!points?.length || event.clientX !== x || event.clientY !== y) sample(event);
    },
    release(event) {
      // A delayed lift after holding still must not create a new flick.
      const elapsed = event.timeStamp - time;
      if (elapsed > 0 && elapsed <= 40 && (event.clientX !== x || event.clientY !== y)) sample(event);
      const decay = Math.exp(-Math.max(0, event.timeStamp - time - 12) / 36);
      return [vx * decay, vy * decay];
    }
  };
}

// Preserve lift velocity, then let the compositor interpolate a damped
// return to zero. An 8 ms sample interval also covers high-refresh screens.
function releaseSpring(element, distance, velocity, frame, frequency = 11, damping = 18) {
  const b = (velocity + damping * distance) / frequency;
  const count = Math.round(1152 / damping); // 64 samples (512 ms) at the default damping
  const frames = Array.from({ length: count + 1 }, (_, i) => {
    const t = i * .008;
    const offset = Math.exp(-damping * t) *
      (distance * Math.cos(frequency * t) + b * Math.sin(frequency * t));
    return frame(i === count ? 0 : offset);
  });
  const motion = element.animate(frames, { duration: count * 8, easing: "linear" });
  // Speed at this moment, so a new command can carry on instead of starting from rest.
  if (motion) motion.velocity = () => {
    const t = Math.min(count * 8, motion.currentTime || 0) / 1000;
    return Math.exp(-damping * t) *
      (velocity * Math.cos(frequency * t) - (damping * b + frequency * distance) * Math.sin(frequency * t));
  };
  return motion;
}

/* --- text --- */

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[char]);
}

function escapeClassName(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-");
}

/* Trim to `limit` characters, preferring the nearest word boundary. */
function ellipsis(value, limit) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text || text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const boundary = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf(";"), cut.lastIndexOf(","));
  return `${cut.slice(0, boundary > limit * 0.62 ? boundary : limit - 1).replace(/[\s.,;:–-]+$/, "")}…`;
}

/* --- search --- */

/* The same text in plain lower-case letters, one for one, so a position found
   in it is also a position in the original: "Möller, X-ray, CO₂" -> "moller  x ray  co2". */
function plainText(value) {
  const letters = { "ø": "o", "Ø": "o", "ł": "l", "Ł": "l", "ß": "s", "ν": "v" }; // "Aν-Net" is typed "AV-Net"
  return String(value ?? "").normalize("NFC")
    .replace(/[^\x00-\x7f]/g, c => letters[c] || c.normalize("NFKD")[0])
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, c => " ".repeat(c.length));
}

/* British words in American spelling, and "arteries" as "artery". */
const SPELLINGS = [
  [/(behavi|col|fav|lab|neighb|tum)our/g, "$1or"],
  [/([a-z]{2}[iy])s(?=ation|e(?:[ds]|rs?)?\b|ing\b|ab(?:le|ility)\b)/g, "$1z"],
  [/(label|model|signal)l(?=ed|ing)/g, "$1"],
  [/(cent|fib|met)re(?=s?\b|lines?\b)/g, "$1er"],
  [/([hknp])ae(?=[dm])/g, "$1e"],
  [/\boedema/g, "edema"], [/\bfoet/g, "fet"], [/\bageing\b/g, "aging"], [/\bgrey/g, "gray"], [/artefact/g, "artifact"], [/\bprogramme/g, "program"],
  [/([a-z]{2})ies\b/g, "$1y"]
];
function american(text) {
  return SPELLINGS.reduce((result, [found, spelling]) => result.replace(found, spelling), text);
}

/* "gliomas" is also searched as "glioma", but "loss", "status", "analysis" and "news" are no plurals. */
function singular(word) {
  return word.replace(/(ch|sh|ss|x)es$/, "$1").replace(/(vertebra)e$/, "$1").replace(/((?!new)..[^siu]|mri|gpu|ct)s$/, "$1");
}

/* Some words are added once more in another form: those with a hyphen or an apostrophe
   in one piece, so "xray" finds "X-ray", the second part of a name, so "disco" finds
   "wildDISCO", and British ones in American spelling, so "tumor" finds "tumour". Many
   authors are printed as "Rückert" in one paper and "Rueckert" in the next, so names
   get both forms. Scholar and PubMed write "Johannes C. Paetzold" as "JC Paetzold". */
const UMLAUTS = { "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss" };
function searchableText(...values) {
  const text = values.flat().filter(Boolean).join(" · ").normalize("NFC");
  const joined = text.split(" ").filter(word => /[\p{L}\p{N}][-'’][\p{L}\p{N}]/u.test(word)).map(word => word.replace(/[-'’]/g, ""));
  const parts = (text.match(/[a-z][A-Z]\w*/g) || []).map(word => word.slice(1));
  const names = (text.match(/\p{Lu}[\p{L}-]*/gu) || []).flatMap(word => [
    word.replace(/([aou])e(?!l\b)/gi, "$1"), // not "Michael"
    word.replace(/[äöüß]/gi, letter => UMLAUTS[letter.toLowerCase()])
  ].filter(form => form !== word));
  const initials = (text.match(/\p{Lu}[\p{L}-]*(?: \p{Lu}\b\.?)+(?= \p{L})/gu) || []).map(name => name.replace(/[^\p{Lu}]/gu, ""));
  const plain = plainText([text, ...joined, ...parts, ...names, ...initials].join(" "));
  const words = plain.split(" ");
  return ` ${plain} ${american(plain).split(" ").filter((word, i) => word !== words[i]).join(" ")}`;
}

/* A pasted DOI, arXiv address or arXiv number finds the paper it points to. */
function searchTerms(query) {
  const text = String(query ?? "").trim()
    .replace(/^.*arxiv\D*(?=\d{4}\.\d{4})/i, "")
    .replace(/^(\d{4}\.\d{4,5})(?:v\d|\D).*$/i, "$1")
    .replace(/^.*?(?=10\.\d{4,}\/)/, "");
  // Such a number only counts as a whole. Its parts occur in many other papers.
  if (/^(?:\d{4}\.\d{4,5}|10\.\d{4,}\/\S+)$/.test(text)) return [plainText(text).trim()];
  // "Shit et al., 2021" means the papers by Shit from that year.
  return plainText(text).replace(/(\S +)et +al\b/g, "$1").split(" ").filter(Boolean);
}

/* A paper's DOI is often the one of the journal, so its arXiv number is searched as
   well. The field "arxiv" gives it for papers whose links lead elsewhere. */
function arxivNumber(pub) {
  return pub.arxiv || `${pub.url} ${pub.pdf_link}`.match(/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/i)?.[1];
}

/* Tells whether a text has every term, in either spelling. Up to seven letters must
   begin a word: "liver" does not match "deliver", but "vascular" matches "cardiovascular".
   The singular of a plural must be a whole word. */
const SHORT_TERM = 7;
function termMatcher(terms, plurals = true) {
  const forms = terms.map(term => [...new Set([term, american(term)])].flatMap(word => [
    word.length > SHORT_TERM ? word : ` ${word}`,
    ...(plurals && singular(word) !== word ? [` ${singular(word)} `] : [])
  ]));
  return text => {
    const padded = `${text} `;
    return forms.every(spellings => spellings.some(word => padded.includes(word)));
  };
}

/* --- links --- */

function normalizeLink(value) {
  const link = String(value ?? "").trim();
  return link || null;
}

/* Publication metadata is partly scraped from Scholar/arXiv, so treat any link
   built from it as untrusted: escaping alone does not stop a `javascript:` href.
   Returns null for anything that is not http(s), mailto, or a relative path. */
function safeURL(value) {
  const link = normalizeLink(value);
  if (!link) return null;
  // Browsers strip tabs, newlines and control characters before resolving a URL, so
  // the scheme must be read from the stripped form or "java<TAB>script:" slips through.
  const probe = link.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(probe) || probe.startsWith("//")) {
    // Allowlist rather than blocklist, so anything exotic fails closed.
    try {
      const { protocol } = new URL(probe, window.location.href);
      return ["http:", "https:", "mailto:"].includes(protocol) ? link : null;
    } catch {
      return null;
    }
  }
  return link; // relative path within the site
}

/* Scholar records are stored as site-relative paths ("/citations?..."). */
function scholarURL(value) {
  const link = normalizeLink(value);
  if (!link) return null;
  return link.startsWith("/") ? `https://scholar.google.com${link}` : link;
}

function doiURL(value) {
  const doi = String(value ?? "").trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
  return doi ? `https://doi.org/${doi}` : null;
}

/* --- publications --- */

const PI_NAME = "Johannes C. Paetzold";
const DEFAULT_PUBLICATION_IMAGE = "./images/publications/default.png";

/* Fallback labels for categories missing from publications.json `categories`. */
const CATEGORY_LABELS = {
  "medical-imaging": "Medical Imaging",
  gnn: "GNN",
  vlm: "VLM",
  generative: "Generative AI",
  topology: "Topology",
  microscopy: "Microscopy",
  spectroscopy: "Spectroscopy",
  "remote-sensing": "Remote Sensing",
  mri: "MRI",
  ct: "CT",
  pet: "PET",
  retinal: "Retinal Imaging",
  "x-ray": "X-ray",
  ultrasound: "Ultrasound",
  histology: "Histology",
  segmentation: "Segmentation",
  reconstruction: "Reconstruction",
  detection: "Detection",
  registration: "Registration",
  classification: "Classification",
  uncertainty: "Uncertainty",
  other: "Research"
};

function categoryLabel(id) {
  if (CATEGORY_LABELS[id]) return CATEGORY_LABELS[id];
  // Short all-lowercase ids are acronyms (mri -> MRI).
  if (/^[a-z]{2,4}$/.test(id)) return id.toUpperCase();
  return String(id)
    .split(/[-_]/)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

async function fetchJSONWithTimeout(url, options = {}, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/* Share the in-flight request with site search; failed requests remain retryable. */
let publicationDataPromise = null;
let publicationCache = "default";
function loadPublicationData() {
  if (!publicationDataPromise) {
    // These two options match the preload in research.html. With others, the
    // browser would download the file twice.
    const request = cache => fetchJSONWithTimeout(versionedAssetURL("data/publications.json"), { mode: "no-cors", credentials: "include", cache });
    publicationDataPromise = request(publicationCache)
      .catch(error => {
        // Safari keeps a failed preload and answers every later request with it.
        // A stalled one would hold up "Try again" in every browser.
        if (error.name === "AbortError") { publicationCache = "reload"; throw error; }
        return request("reload");
      })
      .then(data => {
        if (!Array.isArray(data.publications)) throw new Error("Invalid publication data");
        if (data.categories) Object.assign(CATEGORY_LABELS, data.categories);
        return {
          publications: data.publications,
          categories: data.categories || {},
          lastUpdated: data.last_updated || "",
          automation: data.automation || null
        };
      })
      .catch(error => {
        publicationDataPromise = null;
        throw error;
      });
  }
  return publicationDataPromise;
}

// Start early on the two pages that always need the papers. The consumer
// handles errors and offers a retry if this request fails.
if (document.currentScript?.dataset?.loadPublications !== undefined) {
  loadPublicationData().catch(() => {});
}

function publicationImage(pub) {
  return safeURL(pub?.thumbnail) || DEFAULT_PUBLICATION_IMAGE;
}

/* Primary category first, deduplicated, capped at `limit`. */
function visibleCategories(pub, limit) {
  const categories = pub.categories?.length ? pub.categories : ["other"];
  const ordered = [pub.primary_category || categories[0], ...categories].filter(Boolean);
  return ordered.filter((value, index, array) => array.indexOf(value) === index).slice(0, limit);
}

function compareMemberNames(a, b) {
  return String(a || "").localeCompare(String(b || ""), undefined, { sensitivity: "base" });
}

/* Lab members to credit on a card: students/postdocs first, PI only if alone. */
function displayMembers(pub, limit) {
  const members = (pub.source_members || []).filter(Boolean);
  const nonPi = members.filter(member => member !== PI_NAME).sort(compareMemberNames);
  const ordered = nonPi.length ? nonPi : [...members].sort(compareMemberNames);
  const shown = ordered.slice(0, limit);
  return { shown, hidden: Math.max(0, ordered.length - shown.length) };
}

/* --- misc --- */

// Hiding the scrollbar behind a dialog must not move the page. Where scrollbars
// float above the page, as on phones, their width is zero.
function lockPage(name) {
  const root = document.documentElement;
  const width = innerWidth - root.clientWidth;
  if (width > 0) root.style.setProperty("--scrollbar", `${width}px`);
  document.body.classList.add(name);
}

/* The second press of a double-click belongs to the first. It must not close the
   dialog that has just opened or take the focus from it, or open the one that has just
   closed. iPhones count every tap as a first press, so there time and place decide. */
let modalChanged = false, firstPress = null;
document.addEventListener("site-modal-change", () => { modalChanged = true; });
for (const type of ["mousedown", "click"]) {
  document.addEventListener(type, event => {
    const again = event.detail > 1 || (event.detail === 1 && firstPress && event.timeStamp - firstPress.timeStamp < 400 &&
      Math.hypot(event.clientX - firstPress.clientX, event.clientY - firstPress.clientY) < 30);
    if (!again) {
      modalChanged = false;
      firstPress = event;
    } else if (modalChanged) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}

/* Go round the controls of an open dialog with the Tab key. Browsers cannot be
   left to do it: Safari skips buttons and links, and after a click on plain text
   the next Tab starts on the page behind. */
function tabInside(dialog, event) {
  if (event.ctrlKey) return; // Ctrl+Tab changes the browser tab.
  event.preventDefault();
  const controls = [...dialog.querySelectorAll("a[href], button:not([disabled]), input:not([disabled])")]
    .filter(control => control.tabIndex >= 0 && control.offsetParent !== null);
  const at = controls.indexOf(document.activeElement);
  controls.at(event.shiftKey ? Math.max(at, 0) - 1 : (at + 1) % controls.length)?.focus();
}

function isReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

function debounce(fn, wait = 120) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

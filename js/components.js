/* Injects the shared header/footer/search fragments into their placeholders.
   Path and version helpers come from site-utils.js, which loads first. */

document.addEventListener("DOMContentLoaded", () => {
  ["header", "footer", "search-overlay"].forEach(name => {
    const target = document.getElementById(`${name}-placeholder`);
    if (target) loadComponent(name, target);
  });
});

/* On reload and Back, the browser restores the scroll position while the footer
   and the papers are still missing, and stops at the end of the shorter page.
   Go the rest of the way once they arrive, unless the visitor has moved on.
   The key belongs to one visit, because a page can be in the history twice. */
const scrollKey = () => `scroll:${window.navigation?.currentEntry?.key || location.pathname + location.search}`;
let missingScroll = 0;
try {
  if (/reload|back/.test(performance.getEntriesByType("navigation")[0]?.type)) missingScroll = +sessionStorage.getItem(scrollKey());
  window.addEventListener("pagehide", () => sessionStorage.setItem(scrollKey(), Math.round(window.scrollY)));
} catch { /* Storage can be blocked. The browser's own position remains. */ }
// Until the visitor moves on, the page must not follow the papers that appear above.
if (missingScroll) document.body.style.overflowAnchor = "none";
["wheel", "touchstart", "pointerdown", "keydown"].forEach(type =>
  window.addEventListener(type, () => {
    missingScroll = 0;
    document.body.style.overflowAnchor = "";
  }, { once: true, passive: true }));
function finishScrollRestoration() {
  if (missingScroll > window.scrollY + 1) window.scrollTo({ top: missingScroll, behavior: "instant" });
}
document.addEventListener("footer-loaded", finishScrollRestoration);

// Fetch the next page while the pointer still rests on its menu link, so that it
// appears at once. Only Chromium gets this: Safari would ask the server again
// even for a page that it still has.
if (navigator.userAgentData && HTMLScriptElement.supports?.("speculationrules")) {
  const rules = document.createElement("script");
  rules.type = "speculationrules";
  rules.textContent = JSON.stringify({
    prefetch: [{ where: { selector_matches: ".header a" }, eagerness: "moderate" }]
  });
  document.head.append(rules);
}

function loadComponent(name, target) {
  fetch(versionedAssetURL(`components/${name}.html`))
    .then(response => {
      if (!response.ok) throw new Error(response.status);
      return response.text();
    })
    .then(html => {
      // Every page already contains the header. A second copy would take away the
      // keyboard focus or a click that is under way, so only its script is added.
      if (target.querySelector(".header")) target.insertAdjacentHTML("beforeend", html.slice(html.indexOf("<script")));
      else target.innerHTML = html;
      // Scripts added this way do not run; re-create them so fragments can self-init.
      target.querySelectorAll("script").forEach(script => {
        const replacement = document.createElement("script");
        [...script.attributes].forEach(attr => replacement.setAttribute(attr.name, attr.value));
        replacement.textContent = script.textContent;
        script.parentNode.replaceChild(replacement, script);
      });
    })
    .catch(error => {
      target.dataset.componentError = name;
      // Keep the static navigation available if the component request fails.
      console.warn(`Unable to load ${name} component`, error);
    })
    .finally(() => document.dispatchEvent(new CustomEvent(`${name}-loaded`)));
}

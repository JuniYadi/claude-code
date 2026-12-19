/* design-studio preview loader. Written by `studio.mjs bootstrap`; do not edit.
 *
 * Preview mode only: Tailwind runs in the browser through the Play CDN, which Tailwind
 * documents as development-only. It needs network access and must never ship in a product.
 * Frames use utility class names and nothing else; this file does the setup.
 *
 * 0. Fast path: links the precompiled .design/preview.css (`node studio.mjs build-css`, tracked by a
 *    content hash). If it is missing, fails to load, or the frame is a srcdoc bundle
 *    (window.__studioTheme), steps 1-2 run instead. Self-heal: after the link loads, report() runs;
 *    unknown classes mean a stale preview.css, so the CDN path is also loaded and the console says
 *    "run: node studio.mjs build-css".
 * 1. Reads .design/theme.css (generated from DESIGN.md by `sync-tokens`) and injects it as
 *    <style type="text/tailwindcss">. The CDN cannot @import or <link> it.
 * 2. Loads the pinned Tailwind browser build.
 * 3. Expands <X data-include="name"></X> slots with .design/components/<name>.html at
 *    DOMContentLoaded (slot kept, content replaced; nested includes, depth cap 8, cycle check).
 *    window.__studioComponents ({name: html}) takes precedence over fetching (srcdoc bundles).
 * 4. Lists classes that produced no CSS in <html data-studio-unknown-classes="...">,
 *    because Tailwind drops unknown classes silently. Must be empty before approval.
 */
(function () {
  // Keep this version equal to TAILWIND_VERSION in studio.mjs (the CLI that builds preview.css).
  var TAILWIND = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";
  var base = document.currentScript ? document.currentScript.src.replace(/[^/]*$/, "") : "";

  function loadTheme() {
    // The Studio presets this when it renders an imported bundle through srcdoc.
    if (typeof window.__studioTheme === "string") return window.__studioTheme;
    var xhr = new XMLHttpRequest();
    xhr.open("GET", base + "theme.css", false);
    try {
      xhr.send();
    } catch (e) {
      /* status stays 0 */
    }
    if (xhr.status === 200) return xhr.responseText;
    console.error("[studio] .design/theme.css not loaded (HTTP " + xhr.status + "). Run: node studio.mjs sync-tokens, and serve .design/ over HTTP.");
    return "";
  }

  var cache = {};

  function loadComponent(name) {
    var preset = window.__studioComponents;
    if (preset && typeof preset === "object") return typeof preset[name] === "string" ? preset[name] : null;
    if (name in cache) return cache[name];
    var xhr = new XMLHttpRequest();
    xhr.open("GET", base + "components/" + name + ".html", false);
    try {
      xhr.send();
    } catch (e) {
      /* status stays 0 */
    }
    return (cache[name] = xhr.status === 200 ? xhr.responseText : null);
  }

  function expand(root, stack) {
    root.querySelectorAll("[data-include]").forEach(function (slot) {
      var name = slot.getAttribute("data-include");
      var err = null;
      var html = null;
      if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) err = "invalid component name '" + name + "'";
      else if (stack.indexOf(name) !== -1) err = "cyclic include " + stack.concat(name).join(" -> ");
      else if (stack.length >= 8) err = "include depth over 8 at '" + name + "'";
      else if ((html = loadComponent(name)) === null) err = "missing component '" + name + "' (.design/components/" + name + ".html)";
      if (err) {
        console.error("[studio] " + err);
        slot.textContent = "[studio: " + err + "]";
        slot.style.cssText += ";outline:2px dashed red;color:red";
        return;
      }
      slot.innerHTML = html;
      expand(slot, stack.concat(name));
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    expand(document, []);
  });

  var cdnStarted = false;
  function useCdn() {
    if (cdnStarted) return;
    cdnStarted = true;
    var css = loadTheme();
    if (css) {
      var theme = document.createElement("style");
      theme.type = "text/tailwindcss";
      theme.setAttribute("data-studio-theme", "");
      theme.textContent = css;
      document.head.appendChild(theme);
    }
    var cdn = document.createElement("script");
    cdn.src = TAILWIND;
    cdn.onload = function () {
      setTimeout(report, 400);
      setTimeout(report, 2000);
    };
    document.head.appendChild(cdn);
  }

  if (typeof window.__studioTheme === "string" || !base) {
    useCdn();
  } else {
    var pre = document.createElement("link");
    pre.rel = "stylesheet";
    pre.href = base + "preview.css";
    pre.onload = function () {
      document.documentElement.setAttribute("data-studio-precompiled", "");
      setTimeout(function () {
        if (report() && !cdnStarted) {
          console.warn("[studio] preview.css is stale (classes with no CSS); falling back to the CDN. run: node studio.mjs build-css");
          useCdn();
        }
      }, 400);
    };
    pre.onerror = useCdn;
    document.head.appendChild(pre);
  }

  function collect(rules, out) {
    for (var i = 0; i < rules.length; i++) {
      if (rules[i].selectorText) out.push(rules[i].selectorText);
      if (rules[i].cssRules) collect(rules[i].cssRules, out);
    }
  }

  // True when `.name` appears in a selector as a whole class name, not as a prefix of a longer one.
  function hasClass(selectors, name) {
    var needle = "." + CSS.escape(name);
    var at = -1;
    while ((at = selectors.indexOf(needle, at + 1)) !== -1) {
      if (!/[\w\-\\]/.test(selectors.charAt(at + needle.length))) return true;
    }
    return false;
  }

  function report() {
    var list = [];
    for (var i = 0; i < document.styleSheets.length; i++) {
      try {
        collect(document.styleSheets[i].cssRules, list);
      } catch (e) {
        /* cross-origin sheet */
      }
    }
    var selectors = list.join("\n");
    var seen = {};
    var unknown = [];
    document.querySelectorAll("[class]").forEach(function (el) {
      if (typeof el.className !== "string") return;
      el.className.split(/\s+/).forEach(function (c) {
        if (!c || seen[c]) return;
        seen[c] = 1;
        if (/^(group|peer)(\/|$)/.test(c)) return;
        if (!hasClass(selectors, c)) unknown.push(c);
      });
    });
    document.documentElement.setAttribute("data-studio-unknown-classes", unknown.join(" "));
    if (unknown.length) console.warn("[studio] classes with no generated CSS: " + unknown.join(" "));
    return unknown.length;
  }
})();

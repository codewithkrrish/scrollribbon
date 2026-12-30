// ==UserScript==
// @name         scrollribbon
// @namespace    https://github.com/codewithkrrish/scrollribbon
// @version      1.0.0
// @description  Remembers where you stopped reading: restore ribbon, progress bar, marked passages, export/import. Local only, no account.
// @author       Krrish
// @match        *://*/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
"use strict";
/*
 * scrollribbon core — the part that remembers.
 *
 * Everything in here is pure data logic: no DOM, no localStorage, no timers.
 * The widget (scrollribbon.js) feeds it numbers and quotes from the page and
 * renders whatever comes back. Keeping it this way means the store format,
 * the merge rules and the restore decision can be tested in plain Node.
 */
(function (global) {
  "use strict";

  var STORE_VERSION = 1;
  var STORAGE_KEY = "scrollribbon:v1";
  var MAX_QUOTE_LENGTH = 500;
  var MIN_QUOTE_LENGTH = 3;
  var RESTORE_MIN_SCROLL_PX = 400;
  var TRACKING_PARAMS = ["fbclid", "gclid", "mc_cid", "mc_eid", "ref_src"];

  function ScrollRibbonError(message) {
    this.name = "ScrollRibbonError";
    this.message = message;
  }
  ScrollRibbonError.prototype = Object.create(Error.prototype);
  ScrollRibbonError.prototype.constructor = ScrollRibbonError;

  /**
   * One page, one key. The same article shared with ?utm_source=twitter and
   * opened later without it has to land on the same record, so tracking
   * params and the #fragment go, and the remaining query is sorted.
   */
  function normalizeUrl(raw) {
    var url;
    try {
      url = new URL(String(raw));
    } catch (err) {
      throw new ScrollRibbonError("That does not look like a page URL: " + raw);
    }
    url.hash = "";
    var keep = [];
    url.searchParams.forEach(function (value, key) {
      if (key.indexOf("utm_") === 0) return;
      if (TRACKING_PARAMS.indexOf(key) !== -1) return;
      keep.push([key, value]);
    });
    keep.sort(function (a, b) {
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });
    url.search = "";
    keep.forEach(function (pair) {
      url.searchParams.append(pair[0], pair[1]);
    });
    // A trailing slash on the root is fine; on a path it splits one article
    // into two records on plenty of sites, so drop it.
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.slice(0, -1);
    }
    return url.toString();
  }

  function createEmptyStore() {
    return { version: STORE_VERSION, pages: {} };
  }

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  /** Accept only the shape we write; anything else is treated as corrupt. */
  function validateStore(data) {
    if (!isPlainObject(data)) {
      throw new ScrollRibbonError("Marks file is not a scrollribbon export.");
    }
    if (data.version !== STORE_VERSION) {
      throw new ScrollRibbonError(
        "Marks file version " + data.version + " is not supported (expected " + STORE_VERSION + ")."
      );
    }
    if (!isPlainObject(data.pages)) {
      throw new ScrollRibbonError("Marks file has no pages object.");
    }
    Object.keys(data.pages).forEach(function (key) {
      var page = data.pages[key];
      if (!isPlainObject(page) || typeof page.url !== "string") {
        throw new ScrollRibbonError("Marks file has a broken page record: " + key);
      }
      if (!Array.isArray(page.highlights)) {
        throw new ScrollRibbonError("Marks file page " + key + " has no highlights list.");
      }
    });
    return data;
  }

  function parseStore(text) {
    if (!text) return createEmptyStore();
    var data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      throw new ScrollRibbonError("Saved marks are corrupt JSON and cannot be read.");
    }
    return validateStore(data);
  }

  function clone(store) {
    return JSON.parse(JSON.stringify(store));
  }

  function blankPage(url, title, now) {
    return {
      url: url,
      title: title || "",
      scrollY: 0,
      progress: 0,
      updatedAt: now,
      highlights: [],
    };
  }

  function clampProgress(value) {
    var n = Number(value);
    if (!isFinite(n)) return 0;
    return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
  }

  /** Record where the reader stopped. Returns a new store; input untouched. */
  function upsertPosition(store, input) {
    var next = clone(validateStore(store));
    var key = normalizeUrl(input.url);
    var now = input.now || Date.now();
    var page = next.pages[key] || blankPage(key, input.title, now);
    page.title = input.title || page.title;
    page.scrollY = Math.max(0, Math.round(Number(input.scrollY) || 0));
    page.progress = clampProgress(input.progress);
    page.updatedAt = now;
    next.pages[key] = page;
    return next;
  }

  function getPage(store, url) {
    var key = normalizeUrl(url);
    return store.pages[key] || null;
  }

  function cleanQuote(quote) {
    return String(quote || "").replace(/\s+/g, " ").trim();
  }

  function makeId(now, randomValue) {
    var rand = Math.floor((randomValue == null ? Math.random() : randomValue) * 1e9);
    return "h" + now.toString(36) + "-" + rand.toString(36);
  }

  /**
   * Save a highlighted passage. The quote plus a little context on each side
   * is the anchor — it survives most page edits, unlike a DOM path, which
   * breaks the moment a site ships a new layout.
   */
  function addHighlight(store, input) {
    var quote = cleanQuote(input.quote);
    if (quote.length < MIN_QUOTE_LENGTH) {
      throw new ScrollRibbonError("Select at least " + MIN_QUOTE_LENGTH + " characters to mark.");
    }
    if (quote.length > MAX_QUOTE_LENGTH) {
      throw new ScrollRibbonError(
        "That passage is " + quote.length + " characters; marks are capped at " +
          MAX_QUOTE_LENGTH + " so they stay findable later."
      );
    }
    var next = clone(validateStore(store));
    var key = normalizeUrl(input.url);
    var now = input.now || Date.now();
    var page = next.pages[key] || blankPage(key, input.title, now);
    page.title = input.title || page.title;
    var prefix = cleanQuote(input.prefix).slice(-40);
    var suffix = cleanQuote(input.suffix).slice(0, 40);
    var existing = page.highlights.filter(function (h) {
      return h.quote === quote && h.prefix === prefix;
    })[0];
    if (existing) {
      return { store: next, highlight: existing, created: false };
    }
    var highlight = {
      id: input.id || makeId(now, input.randomValue),
      quote: quote,
      prefix: prefix,
      suffix: suffix,
      createdAt: now,
    };
    page.highlights.push(highlight);
    page.updatedAt = now;
    next.pages[key] = page;
    return { store: next, highlight: highlight, created: true };
  }

  function removeHighlight(store, url, id) {
    var next = clone(validateStore(store));
    var key = normalizeUrl(url);
    var page = next.pages[key];
    if (!page) return next;
    page.highlights = page.highlights.filter(function (h) {
      return h.id !== id;
    });
    next.pages[key] = page;
    return next;
  }

  function removePage(store, url) {
    var next = clone(validateStore(store));
    delete next.pages[normalizeUrl(url)];
    return next;
  }

  /** Most recently read first — that is the order a returning reader wants. */
  function listPages(store) {
    return Object.keys(store.pages)
      .map(function (key) {
        return store.pages[key];
      })
      .sort(function (a, b) {
        return b.updatedAt - a.updatedAt;
      });
  }

  function countHighlights(store) {
    return listPages(store).reduce(function (sum, page) {
      return sum + page.highlights.length;
    }, 0);
  }

  function exportJson(store) {
    return JSON.stringify(validateStore(store), null, 2) + "\n";
  }

  /**
   * Merge an imported export into the current store. Newer page records win
   * for position; highlights are unioned by id and by quote so importing the
   * same file twice changes nothing.
   */
  function importJson(store, text) {
    var incoming = parseStore(text);
    var next = clone(validateStore(store));
    var addedPages = 0;
    var addedHighlights = 0;
    Object.keys(incoming.pages).forEach(function (key) {
      var inc = incoming.pages[key];
      var cur = next.pages[key];
      if (!cur) {
        next.pages[key] = clone({ version: STORE_VERSION, pages: { x: inc } }).pages.x;
        addedPages += 1;
        addedHighlights += inc.highlights.length;
        return;
      }
      var seen = {};
      cur.highlights.forEach(function (h) {
        seen[h.id] = true;
        seen["q:" + h.quote + "|" + h.prefix] = true;
      });
      inc.highlights.forEach(function (h) {
        if (seen[h.id] || seen["q:" + h.quote + "|" + h.prefix]) return;
        cur.highlights.push(h);
        addedHighlights += 1;
      });
      if (inc.updatedAt > cur.updatedAt) {
        cur.scrollY = inc.scrollY;
        cur.progress = inc.progress;
        cur.title = inc.title || cur.title;
        cur.updatedAt = inc.updatedAt;
      }
      next.pages[key] = cur;
    });
    return { store: next, addedPages: addedPages, addedHighlights: addedHighlights };
  }

  /** Reading progress as a percentage of the scrollable distance. */
  function progressPercent(scrollY, scrollHeight, viewportHeight) {
    var travel = scrollHeight - viewportHeight;
    if (travel <= 0) return 100;
    return clampProgress((scrollY / travel) * 100);
  }

  /**
   * Offer the jump-back ribbon only when it would actually help: the reader
   * got a real way into the page, did not finish it, and is back near the
   * top now (so we never yank someone who is already reading).
   */
  function shouldOfferRestore(page, currentScrollY) {
    if (!page) return false;
    if (page.scrollY < RESTORE_MIN_SCROLL_PX) return false;
    if (page.progress >= 98) return false;
    if (currentScrollY > RESTORE_MIN_SCROLL_PX) return false;
    return true;
  }

  var api = {
    STORE_VERSION: STORE_VERSION,
    STORAGE_KEY: STORAGE_KEY,
    MAX_QUOTE_LENGTH: MAX_QUOTE_LENGTH,
    MIN_QUOTE_LENGTH: MIN_QUOTE_LENGTH,
    RESTORE_MIN_SCROLL_PX: RESTORE_MIN_SCROLL_PX,
    ScrollRibbonError: ScrollRibbonError,
    normalizeUrl: normalizeUrl,
    createEmptyStore: createEmptyStore,
    validateStore: validateStore,
    parseStore: parseStore,
    upsertPosition: upsertPosition,
    getPage: getPage,
    addHighlight: addHighlight,
    removeHighlight: removeHighlight,
    removePage: removePage,
    listPages: listPages,
    countHighlights: countHighlights,
    exportJson: exportJson,
    importJson: importJson,
    progressPercent: progressPercent,
    shouldOfferRestore: shouldOfferRestore,
    cleanQuote: cleanQuote,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.ScrollRibbonCore = api;
})(typeof window !== "undefined" ? window : globalThis);

/*
 * scrollribbon widget — the ribbon you see on the page.
 *
 * Loaded after scrollribbon-core.js. Everything it draws uses sr- prefixed
 * classes and its own <style> tag, so it does not lean on the host page's CSS
 * and tries hard not to break it either. Marks live in this site's
 * localStorage: a bookmarklet cannot read another origin's storage, and
 * pretending otherwise would be dishonest. Export/import is the bridge.
 */
(function (global) {
  "use strict";

  var Core = global.ScrollRibbonCore;
  if (!Core) {
    if (global.console) console.warn("scrollribbon: core not loaded, widget skipped.");
    return;
  }

  var CSS = [
    ".sr-bar{position:fixed;top:0;left:0;height:3px;width:0;background:#c73e2e;z-index:2147483000;transition:width .12s linear}",
    ".sr-ribbon{position:fixed;left:18px;bottom:18px;z-index:2147483001;max-width:min(340px,calc(100vw - 36px));background:#fffdf6;color:#1d2430;border:1px solid #e3d9c6;border-left:5px solid #c73e2e;border-radius:10px;box-shadow:0 14px 38px rgba(29,36,48,.22);padding:14px 16px;font:14px/1.45 -apple-system,'Segoe UI',Roboto,sans-serif}",
    ".sr-ribbon h2{margin:0 0 4px;font-size:15px;line-height:1.3}",
    ".sr-ribbon p{margin:0 0 10px;color:#5a6373;font-size:13px}",
    ".sr-row{display:flex;gap:8px;flex-wrap:wrap}",
    ".sr-btn{appearance:none;border:1px solid #d8cfba;background:#fff;color:#1d2430;border-radius:999px;padding:6px 13px;font:600 13px/1.2 -apple-system,'Segoe UI',Roboto,sans-serif;cursor:pointer}",
    ".sr-btn:hover{border-color:#c73e2e;color:#c73e2e}",
    ".sr-btn-primary{background:#c73e2e;border-color:#c73e2e;color:#fff}",
    ".sr-btn-primary:hover{background:#a93224;color:#fff}",
    ".sr-fab{position:fixed;right:18px;bottom:18px;z-index:2147483001;border:0;border-radius:999px;background:#1d2430;color:#fffdf6;padding:10px 16px;font:600 13px/1 -apple-system,'Segoe UI',Roboto,sans-serif;cursor:pointer;box-shadow:0 10px 26px rgba(29,36,48,.3)}",
    ".sr-fab:hover{background:#c73e2e}",
    ".sr-panel{position:fixed;right:18px;bottom:66px;z-index:2147483002;width:min(380px,calc(100vw - 36px));max-height:min(70vh,560px);overflow:auto;background:#fffdf6;color:#1d2430;border:1px solid #e3d9c6;border-radius:14px;box-shadow:0 18px 44px rgba(29,36,48,.26);padding:16px;font:14px/1.5 -apple-system,'Segoe UI',Roboto,sans-serif}",
    ".sr-panel h2{margin:0 0 2px;font-size:16px}",
    ".sr-panel h3{margin:16px 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#8a7f63}",
    ".sr-panel .sr-sub{margin:0;color:#5a6373;font-size:13px}",
    ".sr-mark-item{display:flex;gap:8px;align-items:flex-start;padding:8px 0;border-top:1px solid #efe7d4}",
    ".sr-mark-item button.sr-quote{flex:1;text-align:left;background:none;border:0;padding:0;cursor:pointer;color:#1d2430;font:14px/1.45 Georgia,serif}",
    ".sr-mark-item button.sr-quote:hover{color:#c73e2e}",
    ".sr-x{border:0;background:none;color:#98a0ae;cursor:pointer;font-size:15px;line-height:1;padding:2px}",
    ".sr-x:hover{color:#c73e2e}",
    ".sr-empty{color:#5a6373;font-size:13px;margin:6px 0}",
    ".sr-page-item{padding:7px 0;border-top:1px solid #efe7d4;font-size:13px}",
    ".sr-page-item a{color:#1d2430;font-weight:600;text-decoration:none}",
    ".sr-page-item a:hover{color:#c73e2e}",
    ".sr-page-meta{color:#5a6373}",
    ".sr-sel{position:fixed;z-index:2147483003;transform:translate(-50%,-130%);border:0;border-radius:999px;background:#c73e2e;color:#fff;padding:7px 14px;font:600 13px/1 -apple-system,'Segoe UI',Roboto,sans-serif;cursor:pointer;box-shadow:0 8px 20px rgba(199,62,46,.4)}",
    "mark.sr-mark{background:#ffe9a8;color:inherit;border-radius:2px;padding:0 1px}",
    ".sr-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483004;background:#1d2430;color:#fffdf6;border-radius:999px;padding:9px 18px;font:600 13px/1.3 -apple-system,'Segoe UI',Roboto,sans-serif;box-shadow:0 10px 26px rgba(29,36,48,.3);max-width:calc(100vw - 36px);text-align:center}",
    "@media (prefers-reduced-motion:reduce){.sr-bar{transition:none}}",
  ].join("\n");

  var state = null;

  function loadStore() {
    try {
      return Core.parseStore(global.localStorage.getItem(Core.STORAGE_KEY));
    } catch (err) {
      // Corrupt saved marks should not take the page down with them.
      return Core.createEmptyStore();
    }
  }

  function saveStore() {
    try {
      global.localStorage.setItem(Core.STORAGE_KEY, JSON.stringify(state.store));
    } catch (err) {
      toast("Could not save here — this browser is blocking local storage.");
    }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function toast(message) {
    var old = document.querySelector(".sr-toast");
    if (old) old.remove();
    var node = el("div", "sr-toast", message);
    node.setAttribute("role", "status");
    document.body.appendChild(node);
    global.setTimeout(function () {
      node.remove();
    }, 3400);
  }

  function currentProgress() {
    var doc = document.documentElement;
    return Core.progressPercent(global.scrollY, doc.scrollHeight, global.innerHeight);
  }

  function recordPosition() {
    state.store = Core.upsertPosition(state.store, {
      url: global.location.href,
      title: document.title,
      scrollY: global.scrollY,
      progress: currentProgress(),
    });
    saveStore();
  }

  function updateBar() {
    if (state.bar) state.bar.style.width = currentProgress() + "%";
  }

  function onScroll() {
    if (state.ticking) return;
    state.ticking = true;
    global.requestAnimationFrame(function () {
      state.ticking = false;
      updateBar();
    });
    global.clearTimeout(state.saveTimer);
    state.saveTimer = global.setTimeout(recordPosition, 400);
  }

  function showRibbon(page) {
    var ribbon = el("div", "sr-ribbon");
    ribbon.setAttribute("role", "dialog");
    ribbon.setAttribute("aria-label", "Resume reading");
    var pct = Math.round(page.progress);
    ribbon.appendChild(el("h2", null, "You stopped at " + pct + "% of this page"));
    var detail =
      page.highlights.length === 0
        ? "Pick up right where you left off."
        : page.highlights.length +
          (page.highlights.length === 1 ? " marked passage" : " marked passages") +
          " saved here.";
    ribbon.appendChild(el("p", null, detail));
    var row = el("div", "sr-row");
    var jump = el("button", "sr-btn sr-btn-primary", "Jump back");
    jump.type = "button";
    jump.addEventListener("click", function () {
      ribbon.remove();
      global.scrollTo({ top: page.scrollY, behavior: "smooth" });
    });
    var fresh = el("button", "sr-btn", "Start over");
    fresh.type = "button";
    fresh.addEventListener("click", function () {
      ribbon.remove();
      state.store = Core.upsertPosition(state.store, {
        url: global.location.href,
        title: document.title,
        scrollY: 0,
        progress: 0,
      });
      saveStore();
    });
    var close = el("button", "sr-btn", "Not now");
    close.type = "button";
    close.addEventListener("click", function () {
      ribbon.remove();
    });
    row.appendChild(jump);
    row.appendChild(fresh);
    row.appendChild(close);
    ribbon.appendChild(row);
    document.body.appendChild(ribbon);
    state.ribbon = ribbon;
  }

  // Wrap the first text-node match of a quote in <mark>. Quotes spanning
  // several elements are left unwrapped — the panel still lists them, and a
  // half-broken page would be worse than a missing highlight paint.
  function paintHighlight(quote) {
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || node.nodeValue.indexOf(quote) === -1) {
          return NodeFilter.FILTER_REJECT;
        }
        var parent = node.parentElement;
        if (!parent || parent.closest(".sr-panel,.sr-ribbon,.sr-toast,script,style,mark.sr-mark")) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    var node = walker.nextNode();
    if (!node) return false;
    var start = node.nodeValue.indexOf(quote);
    var range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + quote.length);
    var mark = el("mark", "sr-mark");
    try {
      range.surroundContents(mark);
      return true;
    } catch (err) {
      return false;
    }
  }

  function paintAll() {
    var page = Core.getPage(state.store, global.location.href);
    if (!page) return;
    page.highlights.forEach(function (h) {
      paintHighlight(h.quote);
    });
  }

  function hideSelectionButton() {
    if (state.selBtn) {
      state.selBtn.remove();
      state.selBtn = null;
    }
  }

  function onSelection() {
    global.setTimeout(function () {
      hideSelectionButton();
      var selection = global.getSelection();
      if (!selection || selection.isCollapsed) return;
      var quote = Core.cleanQuote(selection.toString());
      if (quote.length < Core.MIN_QUOTE_LENGTH) return;
      var rect = selection.getRangeAt(0).getBoundingClientRect();
      if (!rect.width && !rect.height) return;
      var btn = el("button", "sr-sel", "Mark this passage");
      btn.type = "button";
      btn.style.left = rect.left + rect.width / 2 + "px";
      btn.style.top = rect.top + "px";
      // mousedown, not click: click would collapse the selection first on
      // some browsers and we would lose the quote.
      btn.addEventListener("mousedown", function (event) {
        event.preventDefault();
        markSelection(quote);
        hideSelectionButton();
      });
      document.body.appendChild(btn);
      state.selBtn = btn;
    }, 10);
  }

  function markSelection(quote) {
    try {
      var result = Core.addHighlight(state.store, {
        url: global.location.href,
        title: document.title,
        quote: quote,
      });
      state.store = result.store;
      saveStore();
      paintHighlight(quote);
      toast(result.created ? "Passage marked. It will be here when you return." : "Already marked.");
      if (state.panel) renderPanel();
    } catch (err) {
      toast(err.message);
    }
  }

  function jumpToQuote(quote) {
    var marks = document.querySelectorAll("mark.sr-mark");
    for (var i = 0; i < marks.length; i++) {
      if (Core.cleanQuote(marks[i].textContent) === quote) {
        marks[i].scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
    }
    if (paintHighlight(quote)) {
      jumpToQuote(quote);
      return;
    }
    toast("That passage is not on the page anymore — the text may have changed.");
  }

  function downloadExport() {
    var blob = new Blob([Core.exportJson(state.store)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = el("a");
    a.href = url;
    a.download = "scrollribbon-marks.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    global.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
    toast("Marks exported as scrollribbon-marks.json");
  }

  function importFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var result = Core.importJson(state.store, String(reader.result));
        state.store = result.store;
        saveStore();
        paintAll();
        renderPanel();
        toast(
          "Imported " + result.addedHighlights + " new marks across " +
            result.addedPages + " new pages."
        );
      } catch (err) {
        toast(err.message);
      }
    };
    reader.onerror = function () {
      toast("Could not read that file.");
    };
    reader.readAsText(file);
  }

  function renderPanel() {
    var panel = state.panel;
    if (!panel) return;
    panel.innerHTML = "";
    var page = Core.getPage(state.store, global.location.href);
    var pages = Core.listPages(state.store);

    panel.appendChild(el("h2", null, "Your ribbon"));
    panel.appendChild(
      el(
        "p",
        "sr-sub",
        pages.length + (pages.length === 1 ? " page" : " pages") + " and " +
          Core.countHighlights(state.store) + " marks saved on this site."
      )
    );

    panel.appendChild(el("h3", null, "Marked on this page"));
    if (!page || page.highlights.length === 0) {
      panel.appendChild(
        el("p", "sr-empty", "Nothing yet. Select any passage and choose Mark this passage.")
      );
    } else {
      page.highlights.forEach(function (h) {
        var item = el("div", "sr-mark-item");
        var quoteBtn = el("button", "sr-quote", "\u201C" + h.quote + "\u201D");
        quoteBtn.type = "button";
        quoteBtn.title = "Jump to this passage";
        quoteBtn.addEventListener("click", function () {
          jumpToQuote(h.quote);
        });
        var remove = el("button", "sr-x", "\u00D7");
        remove.type = "button";
        remove.title = "Remove this mark";
        remove.setAttribute("aria-label", "Remove mark: " + h.quote);
        remove.addEventListener("click", function () {
          state.store = Core.removeHighlight(state.store, global.location.href, h.id);
          saveStore();
          renderPanel();
          toast("Mark removed.");
        });
        item.appendChild(quoteBtn);
        item.appendChild(remove);
        panel.appendChild(item);
      });
    }

    panel.appendChild(el("h3", null, "Reading on this site"));
    if (pages.length === 0) {
      panel.appendChild(el("p", "sr-empty", "Scroll a little and this page will appear here."));
    } else {
      pages.slice(0, 12).forEach(function (p) {
        var item = el("div", "sr-page-item");
        var link = el("a", null, p.title || p.url);
        link.href = p.url;
        item.appendChild(link);
        item.appendChild(
          el(
            "div",
            "sr-page-meta",
            Math.round(p.progress) + "% read · " + p.highlights.length +
              (p.highlights.length === 1 ? " mark" : " marks")
          )
        );
        panel.appendChild(item);
      });
    }

    var actions = el("div", "sr-row");
    actions.style.marginTop = "14px";
    var exportBtn = el("button", "sr-btn", "Export marks");
    exportBtn.type = "button";
    exportBtn.addEventListener("click", downloadExport);
    var importBtn = el("button", "sr-btn", "Import marks");
    importBtn.type = "button";
    var fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = "application/json,.json";
    fileInput.style.display = "none";
    fileInput.addEventListener("change", function () {
      if (fileInput.files && fileInput.files[0]) importFile(fileInput.files[0]);
    });
    importBtn.addEventListener("click", function () {
      fileInput.click();
    });
    var clearBtn = el("button", "sr-btn", "Forget this page");
    clearBtn.type = "button";
    clearBtn.addEventListener("click", function () {
      state.store = Core.removePage(state.store, global.location.href);
      saveStore();
      renderPanel();
      toast("This page is forgotten. Other pages are untouched.");
    });
    actions.appendChild(exportBtn);
    actions.appendChild(importBtn);
    actions.appendChild(clearBtn);
    actions.appendChild(fileInput);
    panel.appendChild(actions);
  }

  function togglePanel() {
    if (state.panel) {
      state.panel.remove();
      state.panel = null;
      return;
    }
    var panel = el("div", "sr-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "scrollribbon marks");
    document.body.appendChild(panel);
    state.panel = panel;
    renderPanel();
  }

  function init(options) {
    if (state) return global.ScrollRibbon;
    var opts = options || {};
    state = {
      store: loadStore(),
      bar: null,
      ribbon: null,
      panel: null,
      selBtn: null,
      ticking: false,
      saveTimer: null,
    };

    var style = el("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    state.style = style;

    state.bar = el("div", "sr-bar");
    state.bar.setAttribute("aria-hidden", "true");
    document.body.appendChild(state.bar);
    updateBar();

    var fab = el("button", "sr-fab", "Ribbon");
    fab.type = "button";
    fab.setAttribute("aria-label", "Open scrollribbon marks");
    fab.addEventListener("click", togglePanel);
    document.body.appendChild(fab);
    state.fab = fab;

    global.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("mouseup", onSelection);
    document.addEventListener("keyup", function (event) {
      if (event.key === "Escape") {
        hideSelectionButton();
        if (state.panel) togglePanel();
      }
    });
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") recordPosition();
    });
    global.addEventListener("beforeunload", recordPosition);

    paintAll();
    if (!opts.quiet) {
      var page = Core.getPage(state.store, global.location.href);
      if (Core.shouldOfferRestore(page, global.scrollY)) {
        // Small delay so the page settles first; a ribbon over a blank
        // loading page helps nobody.
        global.setTimeout(function () {
          if (state && !state.ribbon) showRibbon(page);
        }, 600);
      }
    }
    return global.ScrollRibbon;
  }

  function destroy() {
    if (!state) return;
    recordPosition();
    global.removeEventListener("scroll", onScroll);
    document.removeEventListener("mouseup", onSelection);
    [state.bar, state.fab, state.panel, state.ribbon, state.selBtn, state.style].forEach(
      function (node) {
        if (node) node.remove();
      }
    );
    state = null;
  }

  global.ScrollRibbon = { init: init, destroy: destroy, core: Core, version: "1.0.0" };
})(window);

if (window.ScrollRibbon) window.ScrollRibbon.init();
})();

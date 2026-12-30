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

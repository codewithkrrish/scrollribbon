import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../src/scrollribbon-core.js");

const ARTICLE = "https://example.com/long-read";

test("normalizeUrl drops tracking params, fragment and trailing slash", () => {
  assert.equal(
    Core.normalizeUrl("https://example.com/long-read/?utm_source=tw&fbclid=abc#section-2"),
    ARTICLE
  );
  assert.equal(Core.normalizeUrl("https://example.com/a?b=2&a=1"), "https://example.com/a?a=1&b=2");
  assert.equal(Core.normalizeUrl("https://example.com/"), "https://example.com/");
});

test("normalizeUrl rejects garbage instead of guessing", () => {
  assert.throws(() => Core.normalizeUrl("not a url"), Core.ScrollRibbonError);
});

test("position round-trips and does not mutate the input store", () => {
  const empty = Core.createEmptyStore();
  const next = Core.upsertPosition(empty, {
    url: ARTICLE + "?utm_medium=email",
    title: "A Long Read",
    scrollY: 2400,
    progress: 62.44,
    now: 1000,
  });
  assert.deepEqual(empty.pages, {});
  const page = Core.getPage(next, ARTICLE);
  assert.equal(page.scrollY, 2400);
  assert.equal(page.progress, 62.4);
  assert.equal(page.title, "A Long Read");
});

test("progressPercent handles short pages and overscroll", () => {
  assert.equal(Core.progressPercent(0, 2000, 1000), 0);
  assert.equal(Core.progressPercent(500, 2000, 1000), 50);
  assert.equal(Core.progressPercent(5000, 2000, 1000), 100);
  assert.equal(Core.progressPercent(0, 800, 1000), 100);
});

test("restore ribbon only when it would actually help", () => {
  const page = { scrollY: 2400, progress: 62, highlights: [] };
  assert.equal(Core.shouldOfferRestore(page, 0), true);
  assert.equal(Core.shouldOfferRestore(page, 900), false); // already reading
  assert.equal(Core.shouldOfferRestore({ ...page, progress: 99 }, 0), false); // finished
  assert.equal(Core.shouldOfferRestore({ ...page, scrollY: 120 }, 0), false); // barely started
  assert.equal(Core.shouldOfferRestore(null, 0), false);
});

test("highlights dedupe on quote + context and enforce length limits", () => {
  let store = Core.createEmptyStore();
  const first = Core.addHighlight(store, {
    url: ARTICLE,
    quote: "  the   exact\npassage ",
    prefix: "before",
    now: 10,
    id: "h1",
  });
  assert.equal(first.created, true);
  assert.equal(first.highlight.quote, "the exact passage");
  const again = Core.addHighlight(first.store, {
    url: ARTICLE,
    quote: "the exact passage",
    prefix: "before",
    now: 20,
  });
  assert.equal(again.created, false);
  assert.equal(Core.countHighlights(again.store), 1);

  assert.throws(
    () => Core.addHighlight(store, { url: ARTICLE, quote: "ab" }),
    /at least 3 characters/
  );
  assert.throws(
    () => Core.addHighlight(store, { url: ARTICLE, quote: "x".repeat(501) }),
    /capped at 500/
  );
});

test("removeHighlight and removePage touch only their target", () => {
  let { store } = Core.addHighlight(Core.createEmptyStore(), {
    url: ARTICLE,
    quote: "keep me",
    id: "a",
    now: 1,
  });
  ({ store } = Core.addHighlight(store, { url: ARTICLE, quote: "drop me", id: "b", now: 2 }));
  store = Core.upsertPosition(store, { url: "https://example.com/other", scrollY: 10, progress: 5, now: 3 });

  const afterRemove = Core.removeHighlight(store, ARTICLE, "b");
  assert.deepEqual(
    Core.getPage(afterRemove, ARTICLE).highlights.map((h) => h.id),
    ["a"]
  );
  const afterForget = Core.removePage(afterRemove, ARTICLE);
  assert.equal(Core.getPage(afterForget, ARTICLE), null);
  assert.notEqual(Core.getPage(afterForget, "https://example.com/other"), null);
});

test("export/import round-trips and importing twice changes nothing", () => {
  let { store } = Core.addHighlight(Core.createEmptyStore(), {
    url: ARTICLE,
    title: "A Long Read",
    quote: "worth keeping",
    id: "h1",
    now: 100,
  });
  store = Core.upsertPosition(store, { url: ARTICLE, scrollY: 900, progress: 40, now: 110 });

  const text = Core.exportJson(store);
  const once = Core.importJson(Core.createEmptyStore(), text);
  assert.equal(once.addedPages, 1);
  assert.equal(once.addedHighlights, 1);
  assert.equal(Core.getPage(once.store, ARTICLE).scrollY, 900);

  const twice = Core.importJson(once.store, text);
  assert.equal(twice.addedPages, 0);
  assert.equal(twice.addedHighlights, 0);
});

test("import merges highlights and keeps the newer position", () => {
  const older = Core.upsertPosition(Core.createEmptyStore(), {
    url: ARTICLE,
    scrollY: 100,
    progress: 10,
    now: 100,
  });
  let newer = Core.addHighlight(Core.createEmptyStore(), {
    url: ARTICLE,
    quote: "from the other browser",
    id: "x",
    now: 200,
  }).store;
  newer = Core.upsertPosition(newer, { url: ARTICLE, scrollY: 3000, progress: 80, now: 210 });

  const merged = Core.importJson(older, Core.exportJson(newer));
  assert.equal(merged.addedHighlights, 1);
  assert.equal(Core.getPage(merged.store, ARTICLE).scrollY, 3000);
});

test("corrupt or foreign files fail with a human message", () => {
  assert.throws(() => Core.parseStore("{not json"), /corrupt JSON/);
  assert.throws(() => Core.importJson(Core.createEmptyStore(), '{"hello":1}'), /not supported/);
  assert.throws(
    () => Core.importJson(Core.createEmptyStore(), '{"version":1,"pages":{"x":{"url":1,"highlights":[]}}}'),
    /broken page record/
  );
  assert.deepEqual(Core.parseStore(""), Core.createEmptyStore());
  assert.deepEqual(Core.parseStore(null), Core.createEmptyStore());
});

test("listPages sorts most recently read first", () => {
  let store = Core.createEmptyStore();
  store = Core.upsertPosition(store, { url: "https://example.com/a", scrollY: 1, progress: 1, now: 10 });
  store = Core.upsertPosition(store, { url: "https://example.com/b", scrollY: 1, progress: 1, now: 30 });
  store = Core.upsertPosition(store, { url: "https://example.com/c", scrollY: 1, progress: 1, now: 20 });
  assert.deepEqual(
    Core.listPages(store).map((p) => p.url),
    ["https://example.com/b", "https://example.com/c", "https://example.com/a"]
  );
});

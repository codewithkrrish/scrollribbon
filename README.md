# scrollribbon

A bookmark for the web, not just books. scrollribbon remembers where you
stopped reading on any page — come back later and a quiet ribbon offers to
jump you straight back, with the passages you marked still highlighted.

I kept losing my place in long articles. Browser history remembers the
address, never the paragraph. Paper books solved this with a ribbon sewn
into the spine, so I built the same thing for tabs: a bookmarklet (or
userscript) that saves your scroll position and your marked passages,
locally, with no account and no server.

## What it looks like

On a revisit, bottom-left of the page:

```
┌─────────────────────────────────┐
│ You stopped at 62% of this page │
│ 2 marked passages saved here.   │
│ [ Jump back ] [ Start over ]    │
└─────────────────────────────────┘
```

Plus a thin red progress bar at the top while you read, a floating
"Mark this passage" button when you select text, and a Ribbon panel
(bottom-right) listing your marks and everything you are reading on that
site, with export/import.

## Install

**Bookmarklet (10 seconds):** open `index.html` from this repo (or the
GitHub Pages copy) and drag the red **scrollribbon** button to your
bookmarks bar. On any article, click it once. That is the whole install.

No page handy? Create a bookmark manually and paste the contents of
[`dist/bookmarklet.txt`](dist/bookmarklet.txt) as its URL.

**Userscript (always on):** install
[`dist/scrollribbon.user.js`](dist/scrollribbon.user.js) in Tampermonkey
or Violentmonkey. It runs on every page by itself. Same code, same marks.

**Try the demo first:** open `index.html` — the ribbon is already running
on the demo article. Scroll, mark a sentence, reload, and it offers your
place back.

## How it works

- **Position** is saved per page (tracking params like `utm_*` are stripped,
  so the same article shared two ways is one record), debounced while you
  scroll and flushed when the tab hides or closes.
- **Marks** store the quoted passage plus a little context on each side —
  not a DOM path — so they survive small page edits and can be re-found and
  highlighted on return.
- **The restore ribbon** only appears when it would help: you got a real
  way into the page, did not finish it, and are back near the top. It never
  moves you without a click.
- **Export/import** is one JSON file. Import merges: newer positions win,
  highlights union, importing the same file twice changes nothing.

## Project structure

```
scrollribbon/
├── index.html                  install page + live demo article
├── src/
│   ├── scrollribbon-core.js    pure store logic (no DOM) — fully tested
│   └── scrollribbon.js         the widget: bar, ribbon, panel, marks
├── scripts/build.mjs           builds the installable forms, no bundler
├── dist/
│   ├── scrollribbon.user.js    userscript build
│   └── bookmarklet.txt         one-line javascript: bookmarklet
├── assets/bookmarklet.js       bookmarklet string for the install page
└── tests/core.test.mjs         node:test suite for the core
```

The core/widget split is deliberate: everything about the store format,
merge rules and restore decision is testable in plain Node, and the widget
is only DOM glue.

## Develop

Zero dependencies. Node 18+ for the tests and build:

```bash
npm test        # node --test tests/
npm run build   # regenerate dist/ and assets/ from src/
```

Edit `src/`, run the build, commit the regenerated `dist/` files with it.

## Limitations, honestly

- **Marks live per site.** A bookmarklet cannot read another origin's
  `localStorage` — browsers forbid it — so marks for a news site live on
  that news site. Export/import JSON is the bridge between browsers and
  machines. There is no sync because there is no server, on purpose.
- **Strict CSP sites can block bookmarklets.** The userscript form gets
  around most of that.
- **Infinite-scroll feeds** have no fixed place to return to. This is for
  long reads: articles, docs, essays, chapters.
- **A deleted passage stays deleted.** If the text is gone from the page,
  the panel keeps your copy of the quote and says so instead of guessing.

## License

MIT — see [LICENSE](LICENSE).

Built by [Krrish](https://github.com/codewithkrrish) ·
[Instagram @espreesio](https://www.instagram.com/espreesio)

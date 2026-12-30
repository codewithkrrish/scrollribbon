#!/usr/bin/env node
/*
 * Builds the two installable forms from src/:
 *   dist/scrollribbon.user.js  — userscript (Tampermonkey / Violentmonkey)
 *   dist/bookmarklet.txt       — one-line javascript: bookmarklet
 *   assets/bookmarklet.js      — same bookmarklet as a JS string, so the
 *                                install page can set its drag-to-bookmarks
 *                                link without fetching anything.
 * No bundler, no dependencies. The sources are already plain browser JS;
 * this just wraps them.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const core = readFileSync(join(root, "src/scrollribbon-core.js"), "utf8");
const widget = readFileSync(join(root, "src/scrollribbon.js"), "utf8");

const USERSCRIPT_HEADER = `// ==UserScript==
// @name         scrollribbon
// @namespace    https://github.com/codewithkrrish/scrollribbon
// @version      1.0.0
// @description  Remembers where you stopped reading: restore ribbon, progress bar, marked passages, export/import. Local only, no account.
// @author       Krrish
// @match        *://*/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
`;

mkdirSync(join(root, "dist"), { recursive: true });
mkdirSync(join(root, "assets"), { recursive: true });

const userscript =
  USERSCRIPT_HEADER +
  "\n(function () {\n\"use strict\";\n" +
  core +
  "\n" +
  widget +
  "\nif (window.ScrollRibbon) window.ScrollRibbon.init();\n})();\n";
writeFileSync(join(root, "dist/scrollribbon.user.js"), userscript);

// Bookmarklet: same code, URI-encoded. It must be a single javascript: URL
// or dragging it to the bookmarks bar breaks in some browsers.
const bookmarkletBody =
  "(function(){\"use strict\";" +
  core +
  "\n" +
  widget +
  "\nif(window.ScrollRibbon)window.ScrollRibbon.init();})();";
const bookmarklet = "javascript:" + encodeURIComponent(bookmarkletBody);
writeFileSync(join(root, "dist/bookmarklet.txt"), bookmarklet + "\n");
writeFileSync(
  join(root, "assets/bookmarklet.js"),
  "window.SCROLLRIBBON_BOOKMARKLET = " + JSON.stringify(bookmarklet) + ";\n"
);

console.log("built dist/scrollribbon.user.js (" + userscript.length + " bytes)");
console.log("built dist/bookmarklet.txt (" + bookmarklet.length + " bytes)");
console.log("built assets/bookmarklet.js");

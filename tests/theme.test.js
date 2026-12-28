// public/theme.js is a plain script that runs before everything else, also in browsers that can't run the app.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../public/theme.js", import.meta.url), "utf8");

function run({ stored = null, isBlocked = false, knowsColours = true, hasPopover = true } = {}) {
  const notice = { hidden: true }, dataset = {}, whenReady = [];
  const page = {
    localStorage: { getItem() { if (isBlocked) throw new Error("blocked"); return stored; } },
    document: { documentElement: { dataset }, getElementById: (id) => (id === "too-old" ? notice : null), addEventListener: (name, run) => whenReady.push(run) },
    CSS: { supports: () => knowsColours }, HTMLElement: function () {},
  };
  if (hasPopover) page.HTMLElement.prototype.popover = null;
  runInNewContext(source, page);
  for (const ready of whenReady) ready();
  return { mode: dataset.mode, isTooOld: !notice.hidden };
}

test("a chosen appearance is there before the page is painted", () => {
  assert.equal(run({ stored: "dark" }).mode, "dark");
  assert.equal(run({ stored: "light" }).mode, "light");
  assert.equal(run({ stored: "nonsense" }).mode, undefined);
  assert.equal(run({ isBlocked: true }).mode, undefined);
});

test("a browser that can't show the app says so instead of painting a page without colours", () => {
  assert.equal(run().isTooOld, false);
  assert.equal(run({ knowsColours: false }).isTooOld, true);
  assert.equal(run({ hasPopover: false }).isTooOld, true);
  assert.equal(run({ isBlocked: true, knowsColours: false }).isTooOld, true);
});

test("the page has the notice, and it needs none of the app's styles", () => {
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(page, /<p id="too-old" hidden style="[^"]*background: #fff[^"]*">/);
});

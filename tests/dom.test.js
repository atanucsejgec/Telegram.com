import test from "node:test";
import assert from "node:assert/strict";
import { html, icon, trusted } from "../js/ui/dom.js";

test("everything put into a template is escaped", () => {
  const name = `<img src=x onerror="alert(1)">'&`;
  assert.equal(html`<b title="${name}">${name}</b>`.text,
    "<b title=\"&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;\">&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;</b>");
});

test("templates can be nested and lists are joined", () => {
  assert.equal(html`<ul>${["a", "<b>"].map((x) => html`<li>${x}</li>`)}</ul>`.text, "<ul><li>a</li><li>&lt;b&gt;</li></ul>");
});

test("conditions leave nothing behind, but zero is a value", () => {
  assert.equal(html`${false}${null}${undefined}${true}${0}`.text, "0");
});

test("only what is marked as trusted stays markup", () => {
  assert.equal(html`${trusted("<i>x</i>")}`.text, "<i>x</i>");
  assert.equal(html`${{ text: "<i>x</i>" }}`.text, "[object Object]", "an object that merely looks like markup isn't");
});

test("an icon without words has a name for screen readers", () => {
  assert.match(icon("trash").text, /aria-hidden="true"/);
  assert.match(icon("trash", "In the trash").text, /role="img" aria-label="In the trash"/);
});

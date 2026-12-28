import test from "node:test";
import assert from "node:assert/strict";
import { cellsOf, colourOf, kindOf, kinds, nameOf } from "../js/ui/kinds.js";

const sum = (list) => list.reduce((a, b) => a + b, 0);

test("squares are shared out by size and always add up", () => {
  assert.deepEqual(cellsOf([50, 30, 20], 10), [5, 3, 2]);
  assert.deepEqual(cellsOf([1, 1, 1], 10), [4, 3, 3]);
  for (const sizes of [[7, 5, 3, 1], [1e12, 1, 1, 1, 1], [3], [1, 2, 3, 4, 5, 6, 7]]) for (const total of [12, 72, 200]) assert.equal(sum(cellsOf(sizes, total)), total);
});

test("even the smallest kind of file can be seen", () => {
  assert.deepEqual(cellsOf([1e12, 1, 1], 20), [18, 1, 1]);
});

test("nothing stored gives no squares", () => {
  assert.deepEqual(cellsOf([], 72), []);
  assert.deepEqual(cellsOf([0, 0], 72), [0, 0]);
  assert.deepEqual(cellsOf([5, 0], 8), [8, 0], "a kind without any bytes takes no space");
});

test("every type has a name and its own colour", () => {
  assert.equal(new Set(kinds.map(colourOf)).size, kinds.length);
  assert.deepEqual([nameOf("pdf"), nameOf("file"), nameOf("image")], ["Documents", "Other files", "Images"]);
  assert.equal(colourOf("pdf"), colourOf("document"));
});

test("one file is not called by the name of many", () => {
  assert.deepEqual(["image", "pdf", "text", "file"].map(kindOf), ["Image", "Document", "Text", "File"]);
});

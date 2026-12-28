import test from "node:test";
import assert from "node:assert/strict";
import { Selection } from "../js/selection.js";

function start(order = ["a", "b", "c", "d", "e"]) {
  let changes = 0;
  const selection = new Selection(() => { changes++; });
  selection.show(order);
  return { selection, changes: () => changes };
}

test("a click selects one item and drops the others", () => {
  const { selection } = start();
  selection.only("a");
  selection.only("c");
  assert.deepEqual(selection.ids, ["c"]);
  assert.equal(selection.has("c"), true);
  assert.equal(selection.has("a"), false);
});

test("Ctrl adds and removes, and the ids come in the order on the screen", () => {
  const { selection } = start();
  selection.toggle("d");
  selection.toggle("b");
  assert.deepEqual(selection.ids, ["b", "d"]);
  selection.toggle("d");
  assert.deepEqual(selection.ids, ["b"]);
});

test("Shift selects from the last clicked item, in both directions", () => {
  const { selection } = start();
  selection.only("c");
  selection.extendTo("e");
  assert.deepEqual(selection.ids, ["c", "d", "e"]);
  selection.extendTo("a");
  assert.deepEqual(selection.ids, ["a", "b", "c"]);
});

test("Shift keeps what was picked with Ctrl before", () => {
  const { selection } = start();
  selection.only("a");
  selection.toggle("c");
  selection.extendTo("d");
  assert.deepEqual(selection.ids, ["a", "c", "d"]);
});

test("Shift without a start selects only that item", () => {
  const { selection } = start();
  selection.extendTo("c");
  assert.deepEqual(selection.ids, ["c"]);
});

test("what is no longer shown is no longer selected", () => {
  const { selection, changes } = start();
  selection.all();
  assert.equal(selection.size, 5);
  const before = changes();
  selection.show(["b", "x"]);
  assert.deepEqual(selection.ids, ["b"]);
  assert.equal(changes(), before + 1);
  selection.show(["x", "b"]);
  assert.equal(changes(), before + 1, "a new order alone changes nothing");
});

test("a range that started at a vanished item starts afresh", () => {
  const { selection } = start();
  selection.only("a");
  selection.show(["b", "c", "d"]);
  selection.extendTo("d");
  assert.deepEqual(selection.ids, ["d"]);
});

test("clearing an empty selection isn't a change", () => {
  const { selection, changes } = start();
  selection.clear();
  assert.equal(changes(), 0);
  selection.only("a");
  selection.clear();
  assert.deepEqual([selection.size, changes()], [0, 2]);
});

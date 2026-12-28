import test from "node:test";
import assert from "node:assert/strict";
import { Navigator } from "../js/navigator.js";

/** The browser's session history, including that Back answers later. */
class FakeBrowser {
  entries = [null]; index = 0; listener = null; left = false;
  get state() { return this.entries[this.index]; }
  pushState(state) { this.entries.splice(this.index + 1, Infinity, structuredClone(state)); this.index++; }
  replaceState(state) { this.entries[this.index] = structuredClone(state); }
  back() { this.#move(-1); }
  forward() { this.#move(1); }
  #move(step) {
    setTimeout(() => {
      if (this.index + step < 0) { this.left = true; return; }
      if (this.index + step >= this.entries.length) return;
      this.index += step;
      this.listener?.({ state: this.state });
    });
  }
}

const settle = () => new Promise((r) => setTimeout(r, 20));
const HOME = { view: "files", folder: "root" };
const PHOTOS = { view: "files", folder: "photos" };
const TRASH = { view: "trash" };

function start(first = HOME, browser = new FakeBrowser()) {
  const shown = [];
  const navigator = new Navigator({ history: browser, listen: (listener) => { browser.listener = listener; }, onPlace: (place) => shown.push(place) });
  navigator.start(first);
  shown.length = 0;
  return { browser, navigator, shown };
}

test("going somewhere shows it, and Back returns", async () => {
  const { browser, navigator, shown } = start();
  navigator.go(PHOTOS);
  navigator.go(TRASH);
  browser.back();
  await settle();
  assert.deepEqual(shown, [PHOTOS, TRASH, PHOTOS]);
  assert.deepEqual(navigator.place, PHOTOS);
});

test("going to the current place shows it again without a new entry", async () => {
  const { browser, navigator, shown } = start();
  navigator.go({ ...HOME });
  assert.deepEqual(shown, [HOME]);
  assert.equal(browser.entries.length, 1);
});

test("Back closes a dialog and stays where it was", async () => {
  const { browser, navigator, shown } = start();
  navigator.go(PHOTOS);
  let closed = 0;
  navigator.open(() => closed++);
  browser.back();
  await settle();
  assert.equal(closed, 1);
  assert.deepEqual(navigator.place, PHOTOS);
  assert.deepEqual(shown, [PHOTOS], "the list behind the dialog isn't drawn again");
});

test("closing a dialog by its button leaves no trace in the history", async () => {
  const { browser, navigator } = start();
  navigator.go(PHOTOS);
  let closed = 0;
  const close = navigator.open(() => closed++);
  close();
  close();
  await settle();
  assert.equal(closed, 1);
  browser.back();
  await settle();
  assert.deepEqual(navigator.place, HOME, "one press is enough");
});

test("a question on top of a preview closes first", async () => {
  const { browser, navigator } = start();
  const closed = [];
  navigator.open(() => closed.push("preview"));
  navigator.open(() => closed.push("question"));
  assert.equal(navigator.isCovered, true);
  navigator.closeTop();
  await settle();
  assert.deepEqual(closed, ["question"]);
  browser.back();
  await settle();
  assert.deepEqual(closed, ["question", "preview"]);
  assert.equal(navigator.isCovered, false);
});

test("closing the lower of two layers closes the upper one as well", async () => {
  const { navigator, browser } = start();
  navigator.go(PHOTOS);
  const closed = [];
  const closePreview = navigator.open(() => closed.push("preview"));
  navigator.open(() => closed.push("question"));
  closePreview();
  await settle();
  assert.deepEqual(closed, ["question", "preview"]);
  browser.back();
  await settle();
  assert.deepEqual(navigator.place, HOME);
});

test("a dialog that opens while another one is closing stays open", async () => {
  const { navigator, browser } = start();
  const closed = [];
  const closeMenu = navigator.open(() => closed.push("menu"));
  closeMenu();
  navigator.open(() => closed.push("dialog"));
  await settle();
  assert.deepEqual(closed, ["menu"]);
  browser.back();
  await settle();
  assert.deepEqual(closed, ["menu", "dialog"]);
  assert.equal(browser.left, false);
});

test("going somewhere from a dialog closes it, and Back leads to where it was opened", async () => {
  const { navigator, browser } = start();
  const closed = [];
  navigator.open(() => closed.push("preview"));
  navigator.open(() => closed.push("info"));
  navigator.go(PHOTOS);
  await settle();
  assert.deepEqual(closed, ["info", "preview"]);
  assert.deepEqual(navigator.place, PHOTOS);
  browser.back();
  await settle();
  assert.deepEqual(navigator.place, HOME);
  assert.equal(browser.index, 0);
});

test("Forward doesn't lead into a dialog that is gone", async () => {
  const { navigator, browser } = start();
  navigator.open(() => {});
  browser.back();
  await settle();
  browser.forward();
  await settle();
  assert.deepEqual(navigator.place, HOME);
  assert.equal(navigator.isCovered, false);
  assert.equal(browser.index, 0);
});

test("after a reload the same folder is shown, without the dialog that was open", async () => {
  const { navigator, browser } = start();
  navigator.go(PHOTOS);
  navigator.open(() => {});
  const shown = [];
  const reloaded = new Navigator({ history: browser, listen: (listener) => { browser.listener = listener; }, onPlace: (place) => shown.push(place) });
  reloaded.start(HOME);
  await settle();
  assert.deepEqual(reloaded.place, PHOTOS);
  assert.equal(reloaded.isCovered, false);
  browser.back();
  await settle();
  assert.deepEqual(reloaded.place, HOME, "no press without an effect");
});

test("entries of other pages or older versions don't break anything", async () => {
  const browser = new FakeBrowser();
  browser.entries = [{ view: 7 }];
  const { navigator } = start(HOME, browser);
  assert.deepEqual(navigator.place, HOME);
  browser.pushState("something");
  browser.back();
  await settle();
  browser.forward();
  await settle();
  assert.deepEqual(navigator.place, HOME);
});

test("if the open folder is deleted while a dialog is open, nothing leads back into it", async () => {
  const { navigator, browser, shown } = start();
  navigator.go(PHOTOS);
  const close = navigator.open(() => {});
  navigator.replace(HOME);
  close();
  await settle();
  assert.deepEqual(navigator.place, HOME);
  assert.deepEqual(shown, [PHOTOS, HOME]);
  assert.deepEqual(browser.state, { place: HOME, depth: 0 });
});

test("many quick steps end where the last one led", async () => {
  const { navigator, browser } = start();
  const close = navigator.open(() => {});
  close();
  navigator.go(PHOTOS);
  const closeAgain = navigator.open(() => {});
  navigator.go(TRASH);
  closeAgain();
  await settle();
  assert.deepEqual(navigator.place, TRASH);
  assert.equal(navigator.isCovered, false);
  browser.back();
  await settle();
  assert.deepEqual(navigator.place, PHOTOS);
  browser.back();
  await settle();
  assert.deepEqual(navigator.place, HOME);
  assert.equal(browser.index, 0);
});

import test from "node:test";
import assert from "node:assert/strict";
import { overviewOf, statusOf } from "../js/progress.js";
import { Transfer } from "../js/transfers.js";

const MB = 1024 * 1024;
const item = (values) => ({ kind: "upload", name: "film.mp4", size: 100 * MB, loaded: 0, speed: 0, secondsLeft: null, waitSeconds: 0, error: null, state: "running", isOver: ["done", "failed"].includes(values.state), ...values });

test("the heading says what is going on", () => {
  const title = (...items) => overviewOf(items.map(item)).title;
  assert.equal(title({}), "Uploading 1 file");
  assert.equal(title({}, { state: "waiting" }, { state: "done" }), "Uploading 2 files");
  assert.equal(title({ kind: "download" }, { kind: "download" }), "Downloading 2 files");
  assert.equal(title({ kind: "download" }, {}), "1 upload, 1 download");
  assert.equal(title({ state: "paused" }, { state: "done" }), "1 file paused");
  assert.equal(title({ state: "paused" }, {}), "Uploading 1 file");
  assert.equal(title({ state: "done" }, { state: "done" }), "2 files done");
  assert.equal(title({ state: "done" }, { state: "failed" }), "1 of 2 files failed");
  assert.equal(title({ state: "failed" }), "1 file failed");
});

test("progress counts everything that isn't over, and what was finished with it", () => {
  const { fraction, secondsLeft } = overviewOf([item({ loaded: 50 * MB, speed: 5 * MB }), item({ state: "waiting" }), item({ state: "done", loaded: 100 * MB }), item({ state: "failed", loaded: 10 * MB })]);
  assert.equal(fraction, 0.5, "a failed file is left out");
  assert.equal(secondsLeft, 30);
});

test("empty files don't break the progress", () => {
  assert.equal(overviewOf([item({ size: 0 })]).fraction, 0);
  assert.equal(overviewOf([item({ size: 0, state: "done" })]).fraction, 1);
  assert.equal(overviewOf([]).fraction, 0);
});

test("while nothing moves, no time is promised", () => {
  assert.equal(overviewOf([item({ loaded: 5 })]).secondsLeft, null);
});

test("a line says where a file stands", () => {
  assert.equal(statusOf(item({ state: "waiting" })), "Waiting, 100 MB");
  assert.equal(statusOf(item({ loaded: 25 * MB, speed: 5 * MB, secondsLeft: 15 })), "25 MB of 100 MB, 5 MB/s, 15s left");
  assert.equal(statusOf(item({ loaded: 0 })), "0 B of 100 MB");
  assert.equal(statusOf(item({ loaded: 25 * MB, waitSeconds: 40, speed: 1 })), "Telegram asks to wait 40s");
  assert.equal(statusOf(item({ state: "paused", loaded: 25 * MB })), "Paused at 25 MB of 100 MB");
  assert.equal(statusOf(item({ state: "failed", error: "No connection." })), "No connection.");
  assert.equal(statusOf(item({ loaded: 100 * MB, speed: 1 })), "Finishing…");
});

test("a finished file says where it is now", () => {
  assert.equal(statusOf(item({ state: "done" })), "In Telegram, 100 MB");
  assert.equal(statusOf(item({ state: "done", kind: "download" })), "Downloaded, 100 MB");
  assert.equal(statusOf(item({ state: "done", kind: "download", note: "2 files are missing." })), "2 files are missing.");
});

test("downloads whose size was only a guess don't show more than there is", () => {
  assert.equal(statusOf(item({ kind: "download", loaded: 120 * MB, size: 100 * MB })), "Finishing…");
  assert.equal(overviewOf([item({ kind: "download", loaded: 120 * MB, size: 100 * MB })]).fraction, 1);
});

test("real transfers fit", () => {
  const transfer = new Transfer({ kind: "upload", name: "a", size: 10 }, () => 0);
  assert.equal(statusOf(transfer), "Waiting, 10 B");
  assert.equal(overviewOf([transfer]).title, "Uploading 1 file");
});

import test from "node:test";
import assert from "node:assert/strict";
import { TransferQueue } from "../js/transfers.js";

const tick = () => new Promise((r) => setTimeout(r));

/** A queue with jobs that run until the test ends them. */
function start(options) {
  let time = 0;
  const jobs = {}, queue = new TransferQueue({ limits: { upload: 2, download: 2 }, now: () => time, ...options });
  const add = (name, extra = {}) => queue.add({
    kind: "download", name, size: 100, ...extra,
    run: (context) => new Promise((resolve, reject) => { jobs[name] = { ...context, resolve, reject, runs: (jobs[name]?.runs || 0) + 1 }; }),
  });
  const states = () => Object.fromEntries(queue.items.map((item) => [item.name, item.state]));
  return { queue, jobs, add, states, pass: (ms) => { time += ms; } };
}

test("only a few transfers run at once, the others follow in order", async () => {
  const { jobs, add, states } = start();
  for (const name of ["a", "b", "c", "d"]) add(name);
  await tick();
  assert.deepEqual(states(), { a: "running", b: "running", c: "waiting", d: "waiting" });
  jobs.a.resolve();
  await tick();
  assert.deepEqual(states(), { a: "done", b: "running", c: "running", d: "waiting" });
});

test("downloads don't have to wait for uploads", async () => {
  const { add, states } = start({ limits: { upload: 1, download: 1 } });
  add("up", { kind: "upload" });
  add("down");
  await tick();
  assert.deepEqual(states(), { up: "running", down: "running" });
});

test("a paused transfer lets the next one start, and continues where it was", async () => {
  const { queue, jobs, add, states } = start({ limits: { download: 1 } });
  const a = add("a");
  add("b");
  await tick();
  jobs.a.onProgress(40);
  queue.pause(a);
  await tick();
  assert.deepEqual(states(), { a: "paused", b: "running" });
  assert.equal(jobs.a.gate.isClosed, true);
  queue.resume(a);
  await tick();
  assert.deepEqual(states(), { a: "waiting", b: "running" }, "no free place yet");
  jobs.b.resolve();
  await tick();
  assert.deepEqual(states(), { a: "running", b: "done" });
  assert.equal(jobs.a.gate.isClosed, false);
  assert.equal(jobs.a.runs, 1);
  assert.equal(a.loaded, 40);
});

test("a transfer that hasn't started can be paused as well", async () => {
  const { queue, jobs, add, states } = start({ limits: { download: 1 } });
  add("a");
  const b = add("b");
  queue.pause(b);
  jobs.a?.resolve();
  await tick();
  jobs.a.resolve();
  await tick();
  assert.deepEqual(states(), { a: "done", b: "paused" });
  queue.resume(b);
  await tick();
  assert.equal(b.state, "running");
});

test("cancelling takes effect at once, even if the job hangs", async () => {
  const { queue, jobs, add, states } = start({ limits: { download: 1 } });
  const a = add("a");
  add("b");
  await tick();
  queue.cancel(a);
  assert.equal(jobs.a.signal.aborted, true);
  await tick();
  assert.deepEqual(states(), { b: "running" });
});

test("a failed transfer stays with its reason and can be tried again from the start", async () => {
  const { queue, jobs, add } = start();
  const a = add("a");
  await tick();
  jobs.a.onProgress(60);
  jobs.a.reject(Object.assign(new Error("x"), { errorMessage: "CHAT_WRITE_FORBIDDEN", code: 403 }));
  await tick();
  assert.equal(a.state, "failed");
  assert.match(a.error, /can't post/);
  queue.retry(a);
  await tick();
  assert.deepEqual([a.state, a.loaded, a.error, jobs.a.runs], ["running", 0, null, 2]);
});

test("the late end of a cancelled attempt doesn't disturb the next one", async () => {
  const { queue, jobs, add } = start();
  const a = add("a");
  await tick();
  const first = jobs.a;
  first.reject(new Error("broken"));
  await tick();
  queue.retry(a);
  await tick();
  first.onProgress(99);
  assert.equal(a.loaded, 0);
  assert.equal(a.state, "running");
});

test("a download cancelled in the browser disappears, a file that is gone is a failure", async () => {
  const { jobs, add, states } = start();
  add("cancelled");
  add("gone");
  await tick();
  jobs.cancelled.reject(new DOMException("The download was cancelled.", "AbortError"));
  jobs.gone.reject(Object.assign(new Error("This file no longer exists in Telegram."), { name: "AbortError", code: "FILE_GONE" }));
  await tick();
  assert.deepEqual(states(), { gone: "failed" });
});

test("speed and remaining time follow the last seconds, not the whole transfer", async () => {
  const { jobs, add, pass } = start();
  const a = add("a", { size: 10_000 });
  await tick();
  assert.equal(a.speed, 0);
  for (let i = 1; i <= 10; i++) { pass(1000); jobs.a.onProgress(i * 10); }          // 10 bytes/s
  for (let i = 1; i <= 10; i++) { pass(1000); jobs.a.onProgress(100 + i * 100); }   // then 100 bytes/s
  assert.equal(Math.round(a.speed), 100);
  assert.equal(Math.round(a.secondsLeft), 89);
});

test("the speed falls when nothing arrives any more", async () => {
  const { jobs, add, pass } = start();
  const a = add("a", { size: 10_000 });
  await tick();
  for (let i = 1; i <= 5; i++) { pass(1000); jobs.a.onProgress(i * 100); }
  pass(60_000);
  assert.equal(a.speed, 0);
  assert.equal(a.secondsLeft, null);
});

test("a wait that Telegram asks for is shown until data moves again", async () => {
  const { jobs, add, pass } = start();
  const a = add("a");
  await tick();
  jobs.a.onWait(30);
  assert.equal(a.waitSeconds, 30);
  pass(12_000);
  assert.equal(a.waitSeconds, 18);
  jobs.a.onProgress(1);
  assert.equal(a.waitSeconds, 0);
});

test("the queue knows whether closing the page would lose something", async () => {
  const { queue, jobs, add } = start();
  assert.equal(queue.isBusy, false);
  const a = add("a");
  await tick();
  assert.equal(queue.isBusy, true);
  queue.pause(a);
  assert.equal(queue.isBusy, true);
  queue.resume(a);
  jobs.a.reject(new Error("x"));
  await tick();
  assert.equal(queue.isBusy, false);
});

test("clearing removes what is over and keeps the rest", async () => {
  const { queue, jobs, add, states } = start({ limits: { download: 3 } });
  add("done"); add("failed"); add("running");
  await tick();
  jobs.done.resolve();
  jobs.failed.reject(new Error("x"));
  await tick();
  queue.clearFinished();
  assert.deepEqual(states(), { running: "running" });
});

test("cancelling everything leaves nothing running", async () => {
  const { queue, jobs, add } = start();
  for (const name of ["a", "b", "c"]) add(name);
  await tick();
  queue.cancelAll();
  await tick();
  assert.deepEqual(queue.items, []);
  assert.deepEqual([jobs.a.signal.aborted, jobs.b.signal.aborted, jobs.c], [true, true, undefined]);
});

test("every change is announced", async () => {
  let changes = 0;
  const { queue, jobs, add } = start({ onChange: () => changes++ });
  const seen = (action) => { const before = changes; action(); return changes > before; };
  let a;
  assert.ok(seen(() => { a = add("a"); }));
  await tick();
  assert.ok(seen(() => jobs.a.onProgress(1)));
  assert.ok(seen(() => jobs.a.onWait(5)));
  assert.ok(seen(() => queue.pause(a)));
  assert.ok(seen(() => queue.resume(a)));
  assert.ok(seen(() => queue.cancel(a)));
});

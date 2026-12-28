import test from "node:test";
import assert from "node:assert/strict";
import { Api } from "telegram";
import { createLimiter, invokeFile } from "../js/transport.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";

const tick = () => new Promise((r) => setImmediate(r));

async function connected(server) {
  const client = createFakeClient(server);
  await client.connect();
  return client;
}
const anyRequest = () => new Api.updates.GetState();

test("a limiter never runs more jobs than it allows, and runs them all", async () => {
  const run = createLimiter(3);
  let active = 0, peak = 0;
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => run(async () => {
    peak = Math.max(peak, ++active);
    await tick();
    active--;
    return i;
  })));
  assert.equal(peak, 3);
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("a failing job frees its place", async () => {
  const run = createLimiter(1);
  await assert.rejects(run(async () => { throw new Error("no"); }), /no/);
  assert.equal(await run(async () => "next"), "next");
});

test("a connection that died without a sign is reopened, and the request still succeeds", async () => {
  const server = new FakeTelegram();
  const client = await connected(server);
  server.stall(1);
  const result = await invokeFile(client, anyRequest(), 2, { stallMs: 30 });
  assert.equal(result.className, "updates.State");
  assert.equal(server.reconnects, 1);
});

test("a slow request is left alone while others on the same connection still arrive", async () => {
  const server = new FakeTelegram();
  const client = await connected(server);
  server.latency = 90;
  const slow = invokeFile(client, anyRequest(), 2, { stallMs: 60 });
  server.latency = 0;
  const others = setInterval(() => invokeFile(client, anyRequest(), 2, { stallMs: 60 }), 15);
  await slow;
  clearInterval(others);
  assert.equal(server.reconnects, 0);
});

test("cancelling rejects at once, without waiting for the answer", async () => {
  const server = new FakeTelegram();
  const client = await connected(server);
  server.stall(1);
  const controller = new AbortController();
  const pending = invokeFile(client, anyRequest(), 2, { signal: controller.signal });
  await tick();
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("a request that fails after it was cancelled does not surface as an unhandled error", async () => {
  const server = new FakeTelegram();
  const client = await connected(server);
  server.offline = true;
  const unhandled = [];
  const listener = (error) => unhandled.push(error);
  process.on("unhandledRejection", listener);
  await assert.rejects(invokeFile(client, anyRequest(), 2, { signal: AbortSignal.abort() }), { name: "AbortError" });
  await tick(); await tick();
  process.off("unhandledRejection", listener);
  assert.deepEqual(unhandled, []);
});

test("a limiter can prefer the newest job", async () => {
  const run = createLimiter(1, { newestFirst: true }), order = [];
  await Promise.all(["a", "b", "c"].map((name) => run(async () => { order.push(name); })));
  assert.deepEqual(order, ["a", "c", "b"]);
});

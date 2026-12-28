import test from "node:test";
import assert from "node:assert/strict";
import { errors } from "telegram";
import { floodSeconds, isSessionLost, isTransient, explainError, withRetry, sleep } from "../js/retry.js";

// Real GramJS errors, built the way the library builds them from a server answer.
const rpc = (errorMessage, errorCode = 400) => errors.RPCMessageToError({ errorMessage, errorCode }, { className: "test.Request" });

/** withRetry with a clock that never really waits; `waits` records the seconds asked for. */
function recorder(options = {}) {
  const waits = [];
  return { waits, run: (fn) => withRetry(fn, { ...options, sleep: async (ms) => { waits.push(ms / 1000); } }) };
}

test("a flood wait is recognised although GramJS drops the code from the message", () => {
  assert.equal(floodSeconds(rpc("FLOOD_WAIT_97", 420)), 97);
  assert.equal(floodSeconds(rpc("FLOOD_PREMIUM_WAIT_5", 420)), 5);
  assert.equal(floodSeconds(rpc("SLOWMODE_WAIT_30", 420)), 30);
  assert.equal(floodSeconds({ errorMessage: "FLOOD_WAIT_12" }), 12);
  assert.equal(floodSeconds(rpc("PHONE_CODE_INVALID")), null);
  assert.equal(floodSeconds(new Error("Connection closed")), null);
  assert.equal(floodSeconds(undefined), null);
});

test("withRetry waits as long as Telegram asks and does not count that as a failure", async () => {
  const { waits, run } = recorder({ attempts: 1 });
  let calls = 0;
  const result = await run(async () => {
    calls++;
    if (calls <= 3) throw rpc("FLOOD_WAIT_97", 420);
    return "done";
  });
  assert.equal(result, "done");
  assert.deepEqual(waits, [98, 98, 98]);
});

test("withRetry reports the wait, and gives up when it is unreasonably long", async () => {
  const seen = [];
  const { run } = recorder({ onWait: (s) => seen.push(s), maxWait: 100 });
  let calls = 0;
  await run(async () => { if (!calls++) throw rpc("FLOOD_WAIT_60", 420); });
  assert.deepEqual(seen, [60]);
  await assert.rejects(run(async () => { throw rpc("FLOOD_WAIT_5000", 420); }), (e) => e.seconds === 5000);
});

test("withRetry repeats after connection problems and server faults, with growing pauses", async () => {
  const { waits, run } = recorder({ attempts: 4 });
  const failures = [new Error("Connection closed"), rpc("Timeout", -503), rpc("RPC_CALL_FAIL", 500)];
  assert.equal(await run(async () => { if (failures.length) throw failures.shift(); return 7; }), 7);
  assert.deepEqual(waits, [1, 2, 4]);
});

test("withRetry does not repeat what can only fail again", async () => {
  for (const error of [rpc("CHAT_WRITE_FORBIDDEN", 403), rpc("AUTH_KEY_UNREGISTERED", 401), new TypeError("x is not a function")]) {
    const { waits, run } = recorder();
    let calls = 0;
    await assert.rejects(run(async () => { calls++; throw error; }), error);
    assert.equal(calls, 1, String(error));
    assert.deepEqual(waits, []);
  }
});

test("withRetry gives the last error back after the final attempt", async () => {
  const { run } = recorder({ attempts: 3 });
  let calls = 0;
  await assert.rejects(run(async () => { throw new Error(`try ${++calls}`); }), /try 3/);
});

test("cancelling ends a wait at once", async () => {
  const controller = new AbortController();
  const started = Date.now();
  const running = withRetry(async () => { throw rpc("FLOOD_WAIT_60", 420); }, { signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(running, { name: "AbortError" });
  assert.ok(Date.now() - started < 2000);
  await assert.rejects(sleep(60_000, AbortSignal.abort()), { name: "AbortError" });
});

test("only a dead session logs the user out, never a lost connection", () => {
  for (const code of ["AUTH_KEY_UNREGISTERED", "SESSION_REVOKED", "SESSION_EXPIRED", "USER_DEACTIVATED_BAN", "AUTH_KEY_DUPLICATED"]) {
    assert.equal(isSessionLost(rpc(code, 401)), true, code);
  }
  for (const error of [new Error("Connection closed"), new Error("Cannot send requests while disconnected. Please reconnect."), rpc("FLOOD_WAIT_5", 420), rpc("Timeout", -503), undefined]) {
    assert.equal(isSessionLost(error), false, String(error));
  }
});

test("isTransient separates bad luck from refusals", () => {
  assert.equal(isTransient(new Error("WebSocket closed")), true);
  assert.equal(isTransient(rpc("Timeout", -503)), true);
  assert.equal(isTransient(rpc("MEDIA_EMPTY")), false);
  assert.equal(isTransient(new DOMException("stopped", "AbortError")), false);
});

test("explainError turns codes into sentences a person can act on", () => {
  assert.match(explainError(rpc("PHONE_CODE_INVALID")), /code/i);
  assert.match(explainError(rpc("FLOOD_WAIT_3700", 420)), /1h 1m/);
  assert.match(explainError(rpc("CHAT_ADMIN_REQUIRED")), /admin/i);
  assert.match(explainError(rpc("ACCESS_TOKEN_INVALID")), /bot token/i);
  assert.match(explainError(new Error("WebSocket connection failed")), /connection/i);
  // an unknown code is still shown, without the library's request details
  const unknown = explainError(rpc("SOMETHING_NEW"));
  assert.match(unknown, /SOMETHING_NEW/);
  assert.doesNotMatch(unknown, /caused by|test\.Request/i);
  assert.match(explainError(new DOMException("The requested file could not be read, typically due to permission problems", "NotReadableError")), /moved, changed or deleted/);
  // our own sentences pass through unchanged
  assert.equal(explainError(new Error("This doesn't look like a channel.")), "This doesn't look like a channel.");
});

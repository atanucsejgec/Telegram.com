import test from "node:test";
import assert from "node:assert/strict";
import { RemoteFile, download } from "../js/downloader.js";
import { Gate } from "../js/transport.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";

const MB = 1024 * 1024;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Bytes that differ from piece to piece, so that a wrong order shows. */
function content(length) {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 997) bytes[i] = (i / 997) % 251;
  return bytes;
}

async function remote(server, file, options) {
  const id = server.addFile("me", { name: "file.bin", ...file });
  const client = createFakeClient(server);
  await client.connect();
  const [message] = await client.getMessages("me", { ids: [id] });
  return new RemoteFile(client, "me", message, options);
}

const blobBytes = async (blob) => new Uint8Array(await blob.arrayBuffer());

class MemorySink {
  chunks = []; closed = 0; aborted = null;
  async write(bytes) { this.chunks.push(bytes); }
  async close() { this.closed++; }
  async abort(reason) { this.aborted = reason; }
  get bytes() { return Buffer.concat(this.chunks); }
}

for (const size of [1, 1000, MB, MB + 1, 10.5 * MB]) {
  test(`a file of ${size} bytes arrives complete`, async () => {
    const server = new FakeTelegram();
    server.latency = () => Math.random() * 5;
    const bytes = content(size), sink = new MemorySink(), progress = [];
    await download(await remote(server, { bytes }), sink, { onProgress: (n) => progress.push(n) });
    assert.equal(Buffer.compare(sink.bytes, bytes), 0);
    assert.equal(sink.closed, 1);
    assert.equal(progress.at(-1), size);
    assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
  });
}

test("a few requests run at a time, not one by one and not all at once", async () => {
  const server = new FakeTelegram();
  const file = await remote(server, { bytes: content(20 * MB) });
  server.latency = 3;
  server.maxInFlight = 0;
  await download(file, new MemorySink());
  assert.equal(server.maxInFlight, 4);
});

test("a slow disk stops the download from filling the memory", async () => {
  const server = new FakeTelegram();
  const file = await remote(server, { bytes: content(60 * MB) });
  const sink = new MemorySink();
  let release;
  sink.write = () => new Promise((r) => { release = r; });
  const controller = new AbortController();
  const running = download(file, sink, { signal: controller.signal });
  while (!release) await tick();
  await tick(60);
  assert.ok(server.count("upload.GetFile") <= 33, `${server.count("upload.GetFile")} pieces were fetched`);
  controller.abort();
  await assert.rejects(running, { name: "AbortError" });
});

test("a file in another data centre is fetched from there", async () => {
  const server = new FakeTelegram();
  const bytes = content(3 * MB), sink = new MemorySink();
  await download(await remote(server, { bytes, dcId: 4 }), sink);
  assert.equal(Buffer.compare(sink.bytes, bytes), 0);
  assert.ok(server.calls.filter((c) => c.name === "upload.GetFile").every((c) => c.dcId === 4));
});

test("a file that has moved to another data centre is followed", async () => {
  const server = new FakeTelegram();
  const bytes = content(2 * MB), sink = new MemorySink();
  const file = await remote(server, { bytes });
  Object.values(server.state.files)[0].dcId = 5;
  await download(file, sink);
  assert.equal(Buffer.compare(sink.bytes, bytes), 0);
});

test("an expired file reference is renewed once, and nothing is fetched again", async () => {
  const server = new FakeTelegram();
  const bytes = content(8 * MB), sink = new MemorySink();
  const file = await remote(server, { bytes });
  const before = server.count("messages.GetMessages");
  let written = 0;
  sink.write = async (chunk) => { sink.chunks.push(chunk); if (++written === 2) server.expireFileReferences(); };
  server.latency = 2;
  await download(file, sink);
  assert.equal(Buffer.compare(sink.bytes, bytes), 0);
  assert.equal(server.count("messages.GetMessages") - before, 1);
});

test("a file whose message is gone gives a clear error", async () => {
  const server = new FakeTelegram();
  const file = await remote(server, { bytes: content(10) });
  server.expireFileReferences();
  server.chat("me").messages = {};
  await assert.rejects(download(file, new MemorySink()), /no longer exists/);
});

test("a flood wait is waited for and reported", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const server = new FakeTelegram();
  const bytes = content(100), sink = new MemorySink(), waits = [];
  const file = await remote(server, { bytes });
  server.failNext("upload.GetFile", "FLOOD_WAIT_120", { code: 420 });
  const running = download(file, sink, { onWait: (s) => { waits.push(s); setImmediate(() => t.mock.timers.tick(121_000)); } });
  await running;
  assert.deepEqual(waits, [120]);
  assert.equal(sink.bytes.length, 100);
});

test("a paused download sends no requests, and continues where it stopped", async () => {
  const server = new FakeTelegram();
  const bytes = content(20 * MB), sink = new MemorySink(), gate = new Gate();
  const file = await remote(server, { bytes });
  server.latency = 2;
  const running = download(file, sink, { gate, onProgress: (n) => { if (n === 2 * MB) gate.close(); } });
  while (!gate.isClosed) await tick();
  await tick(20);
  const sent = server.count("upload.GetFile");
  await tick(30);
  assert.equal(server.count("upload.GetFile"), sent);
  assert.ok(sent < 20);
  gate.open();
  await running;
  assert.equal(Buffer.compare(sink.bytes, bytes), 0);
  assert.equal(server.count("upload.GetFile"), 20);
});

test("cancelling works at once, also while paused, and discards the output", async () => {
  for (const paused of [false, true]) {
    const server = new FakeTelegram();
    const file = await remote(server, { bytes: content(20 * MB) });
    server.latency = paused ? 2 : 1_000;
    const controller = new AbortController(), gate = new Gate(), sink = new MemorySink();
    if (paused) gate.close();
    const running = download(file, sink, { signal: controller.signal, gate });
    await tick(10);
    const sent = server.count("upload.GetFile");
    controller.abort();
    await assert.rejects(running, { name: "AbortError" });
    assert.equal(sink.aborted?.name, "AbortError");
    assert.equal(sink.closed, 0);
    await tick(10);
    assert.equal(server.count("upload.GetFile"), sent);
    server.latency = 0;
  }
});

test("a refusal by Telegram ends the download at once", async () => {
  const server = new FakeTelegram();
  const file = await remote(server, { bytes: content(20 * MB) });
  server.failNext((r) => r.className === "upload.GetFile" && Number(r.offset) === 3 * MB, "LOCATION_INVALID");
  const sink = new MemorySink();
  await assert.rejects(download(file, sink), { errorMessage: "LOCATION_INVALID" });
  assert.equal(sink.aborted.errorMessage, "LOCATION_INVALID");
  assert.ok(server.count("upload.GetFile") < 12);
});

test("a full disk ends the download with the disk's error", async () => {
  const server = new FakeTelegram();
  const file = await remote(server, { bytes: content(20 * MB) });
  const sink = new MemorySink();
  sink.write = async () => { throw new DOMException("No space left", "QuotaExceededError"); };
  await assert.rejects(download(file, sink), { name: "QuotaExceededError" });
  assert.ok(sink.aborted);
});

test("if only the last step fails, the file is not thrown away", async () => {
  // Chrome refuses to finish a file that OneDrive touched meanwhile, but everything is on the disk.
  const server = new FakeTelegram();
  const file = await remote(server, { bytes: content(2 * MB) });
  const sink = new MemorySink();
  sink.close = async () => { throw new DOMException("state had changed", "InvalidStateError"); };
  await assert.rejects(download(file, sink), { name: "InvalidStateError", isComplete: true });
  assert.equal(sink.aborted, null);
});

test("an incomplete answer is asked for again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const server = new FakeTelegram();
  const bytes = content(1000), sink = new MemorySink();
  const file = await remote(server, { bytes });
  const real = server.upload_GetFile;
  let first = true;
  server.upload_GetFile = function (r, dcId) {
    const answer = real.call(this, r, dcId);
    if (first) { first = false; answer.bytes = answer.bytes.subarray(0, 10); setImmediate(() => t.mock.timers.tick(2000)); }
    return answer;
  };
  await download(file, sink);
  assert.equal(Buffer.compare(sink.bytes, bytes), 0);
});

test("photos are downloaded in full size", async () => {
  const server = new FakeTelegram();
  const bytes = content(200_000), sink = new MemorySink();
  const file = await remote(server, { photo: true, bytes, thumbs: [{ type: "m", w: 320, h: 240, bytes: content(50) }] });
  await download(file, sink);
  assert.equal(Buffer.compare(sink.bytes, bytes), 0);
});

test("a thumbnail can be read instead of the file", async () => {
  const server = new FakeTelegram();
  const small = content(5000);
  const file = await remote(server, { bytes: content(3 * MB), thumbs: [{ type: "m", w: 320, h: 240, bytes: small }] }, { thumb: true });
  const blob = await file.blob("image/jpeg");
  assert.equal(blob.type, "image/jpeg");
  assert.equal(Buffer.compare(await blobBytes(blob), small), 0);
});

test("a file can be read whole into memory", async () => {
  const server = new FakeTelegram();
  const bytes = content(2.5 * MB);
  const file = await remote(server, { bytes });
  assert.equal(Buffer.compare(await blobBytes(await file.blob()), bytes), 0);
});

test("a player can read any range, and pieces are not fetched twice", async () => {
  const server = new FakeTelegram();
  const bytes = content(5 * MB);
  const file = await remote(server, { bytes });
  const read = async (start, end) => Buffer.compare(await file.range(start, end), bytes.subarray(start, end));
  assert.equal(await read(0, 2), 0);
  assert.equal(await read(100, 5000), 0);
  assert.equal(await read(MB + 7, MB + 9), 0);
  assert.equal((await file.range(MB - 10, 3 * MB)).length, 10, "a range ends with the piece it starts in");
  assert.equal((await file.range(5 * MB - 3, 9 * MB)).length, 3);
  const offsets = server.calls.filter((c) => c.name === "upload.GetFile").map((c) => Number(c.request.offset));
  assert.equal(new Set(offsets).size, offsets.length);
});

test("a range that failed once can be read again", async () => {
  const server = new FakeTelegram();
  const file = await remote(server, { bytes: content(MB) });
  server.failNext("upload.GetFile", "LOCATION_INVALID");
  await assert.rejects(file.range(0, 10));
  assert.equal((await file.range(0, 10)).length, 10);
});

test("progress is right even if the sink hands the memory over to another thread", async () => {
  const server = new FakeTelegram();
  const file = await remote(server, { bytes: content(2 * MB + 5) });
  const sink = new MemorySink(), progress = [];
  sink.write = async (bytes) => { structuredClone(bytes, { transfer: [bytes.buffer] }); };
  await download(file, sink, { onProgress: (n) => progress.push(n) });
  assert.deepEqual(progress, [MB, 2 * MB, 2 * MB + 5]);
});

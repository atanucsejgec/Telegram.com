import test from "node:test";
import assert from "node:assert/strict";
import { Thumbnails } from "../js/thumbnails.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";

const TINY = { stripped: true, bytes: new Uint8Array([1, 40, 40, 1, 2, 3]) };
const GOOD = { type: "m", w: 320, h: 240, bytes: new Uint8Array(500).fill(7) };

class MemoryCache {
  map = new Map();
  async get(key) { return this.map.get(key); }
  async set(key, blob) { this.map.set(key, blob); }
  async clear() { this.map.clear(); }
}

async function start({ server = new FakeTelegram(), cache = new MemoryCache(), account = "1", makePicture = async () => null } = {}) {
  const client = createFakeClient(server);
  await client.connect();
  return { server, cache, thumbnails: new Thumbnails({ client, account, cache, makePicture }) };
}

const mine = (messageId) => ({ peer: "me", chat: "me", messageId });
const bytesAt = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());

test("a card gets the real preview, not the tiny one inside the message", async () => {
  const { server, thumbnails } = await start();
  const id = server.addFile("me", { name: "a.jpg", mimeType: "image/jpeg", thumbs: [TINY, GOOD] });
  assert.deepEqual(await bytesAt(await thumbnails.get(mine(id))), GOOD.bytes);
});

test("a page full of cards needs few requests, and few downloads run at once", async () => {
  const { server, thumbnails } = await start();
  const ids = Array.from({ length: 150 }, () => server.addFile("me", { name: "a.jpg", mimeType: "image/jpeg", thumbs: [GOOD] }));
  server.latency = 2;
  const urls = await Promise.all(ids.map((id) => thumbnails.get(mine(id))));
  assert.equal(new Set(urls).size, 150);
  assert.equal(server.count("messages.GetMessages"), 2);
  assert.ok(server.maxInFlight <= 4, `${server.maxInFlight} at once`);
});

test("the cards that were asked for last come first", async () => {
  const { server, thumbnails } = await start();
  const ids = Array.from({ length: 20 }, () => server.addFile("me", { name: "a.jpg", mimeType: "image/jpeg", thumbs: [GOOD] }));
  server.latency = 2;
  const order = [];
  await Promise.all(ids.map((id) => thumbnails.get(mine(id)).then(() => order.push(id))));
  assert.ok(order.indexOf(ids[19]) < order.indexOf(ids[10]), order.join());
});

test("pictures are kept for the next visit, but only for the same account and chat", async () => {
  const { server, cache, thumbnails } = await start();
  const id = server.addFile("me", { name: "a.jpg", mimeType: "image/jpeg", thumbs: [GOOD] });
  await thumbnails.get(mine(id));
  const requests = server.requests.length;
  const later = await start({ server, cache });
  assert.ok(await later.thumbnails.get(mine(id)));
  assert.equal(server.requests.length, requests);

  const other = new FakeTelegram();
  other.addText("me", "the other account has a text under this number");
  const stranger = await start({ server: other, cache, account: "2" });
  assert.equal(await stranger.thumbnails.get(mine(id)), null);
  assert.equal(await thumbnails.get({ peer: "me", chat: "-1001", messageId: 999 }), null);
});

test("files without a picture are asked for only once", async () => {
  const { server, thumbnails } = await start();
  const id = server.addFile("me", { name: "notes.txt", mimeType: "text/plain", bytes: new Uint8Array(9) });
  assert.equal(await thumbnails.get(mine(id)), null);
  const requests = server.requests.length;
  assert.equal(await thumbnails.get(mine(id)), null);
  assert.equal(server.requests.length, requests);
});

test("a small image without a preview is scaled down here, a large one is left alone", async () => {
  const seen = [];
  const { server, thumbnails } = await start({ makePicture: async (blob, type) => { seen.push([blob.size, type]); return new Blob(["small"]); } });
  const small = server.addFile("me", { name: "a.webp", mimeType: "image/webp", bytes: new Uint8Array(2000) });
  const large = server.addFile("me", { name: "b.webp", mimeType: "image/webp", bytes: new Uint8Array(4 * 1024 * 1024) });
  assert.ok(await thumbnails.get(mine(small)));
  assert.equal(await thumbnails.get(mine(large)), null);
  assert.deepEqual(seen, [[2000, "image/webp"]]);
});

test("after a failure the next look tries again", async () => {
  const { server, thumbnails } = await start();
  const id = server.addFile("me", { name: "a.jpg", mimeType: "image/jpeg", thumbs: [GOOD] });
  server.failNext("messages.GetMessages", "MSG_ID_INVALID");
  await assert.rejects(thumbnails.get(mine(id)));
  assert.ok(await thumbnails.get(mine(id)));
});

test("a message that is already here isn't looked up again", async () => {
  const server = new FakeTelegram();
  const { thumbnails } = await start({ server });
  const id = server.addFile("me", { name: "a.jpg", mimeType: "image/jpeg", thumbs: [GOOD] });
  const client = createFakeClient(server);
  await client.connect();
  const [message] = await client.getMessages("me", { ids: [id] });
  const before = server.count("messages.GetMessages");
  assert.ok(await thumbnails.get({ ...mine(id), message }));
  assert.equal(server.count("messages.GetMessages"), before);
});

test("a full or broken browser cache doesn't stop the pictures", async () => {
  const broken = { get: async () => { throw new Error("no access"); }, set: async () => { throw new Error("full"); }, clear: async () => {} };
  const { server, thumbnails } = await start({ cache: broken });
  const id = server.addFile("me", { name: "a.jpg", mimeType: "image/jpeg", thumbs: [GOOD] });
  assert.ok(await thumbnails.get(mine(id)));
});

test("logging out removes the pictures from the computer", async () => {
  const { server, cache, thumbnails } = await start();
  const id = server.addFile("me", { name: "a.jpg", mimeType: "image/jpeg", thumbs: [GOOD] });
  const url = await thumbnails.get(mine(id));
  await thumbnails.clear();
  assert.equal(cache.map.size, 0);
  await assert.rejects(fetch(url));
});

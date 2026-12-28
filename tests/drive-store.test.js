import test from "node:test";
import assert from "node:assert/strict";
import { DriveStore, INDEX_TAG, isIndexMessage } from "../js/drive-store.js";
import * as model from "../js/drive-model.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";
import { MemoryStorage } from "./support/memory-storage.js";

const NOW = "2026-12-28T10:00:00.000Z";
const file = (id, messageId, extra = {}) => ({ id, name: `${id}.txt`, size: 3, mimeType: "text/plain", folderId: "root", messageId, chatId: "me", uploadDate: NOW, starred: false, trashed: false, type: "text", ...extra });
const drive = (files = [], folders = [], extra = {}) => ({ files, folders: [{ id: "root", name: "My Drive", parentId: null, createdDate: NOW, color: "#0088cc" }, ...folders], ...extra });
const names = (store) => store.data.files.map((f) => f.name).sort();

const memoryStorage = () => new MemoryStorage();

/** Posts an index the way the old version of the app did. */
function postIndex(server, chat, data, extra = {}) {
  const id = server.addFile(chat, {
    name: "filedb.json", mimeType: "application/json",
    bytes: new TextEncoder().encode(typeof data === "string" ? data : JSON.stringify(data, null, 2)),
    caption: `${INDEX_TAG}\nThis message stores your Telegram Drive database. Do not delete it.`,
    ...extra,
  });
  if (chat !== "me" && extra.pin !== false) server.chat(chat).pinned = id;
  return id;
}

const indexesIn = (server, chat = "me") => server.messagesOf(chat).filter((m) => m.text.startsWith(INDEX_TAG));
const savedData = (server, message) => JSON.parse(new TextDecoder().decode(server.fileBytes(message.documentId)));

async function open(t, server, { chat = "me", load = true, ...options } = {}) {
  const client = createFakeClient(server);
  await client.connect();
  let peer = "me";
  if (chat !== "me") {
    if (!server.state.me.bot) await client.getDialogs();
    peer = await client.getEntity(chat);
  }
  const statuses = [];
  const store = new DriveStore({
    client, peer, account: String(server.state.me.id), chat, isBot: server.state.me.bot, storage: memoryStorage(),
    saveDelay: 60_000, retryDelays: [60_000], sleep: async () => {}, onStatus: (status) => statuses.push(status), ...options,
  });
  store.statuses = statuses;
  t.after(() => store.close());
  if (load) await store.load();
  return store;
}

const addNamed = (name) => (data) => data.files.push(file(name, null, { name }));

// ---------------------------------------------------------------- finding the index

test("the index is found however many messages came after it", async (t) => {
  const server = new FakeTelegram();
  postIndex(server, "me", drive([file("f1", 77)]));
  for (let i = 0; i < 300; i++) server.addText("me", `note ${i}`);
  const store = await open(t, server);
  assert.deepEqual(names(store), ["f1.txt"]);
  assert.equal(server.count("messages.SendMedia"), 0, "nothing may be posted just by opening the app");
});

for (const [step, request] of [["reading the chat", "messages.GetHistory"], ["searching", "messages.Search"], ["downloading the index", "upload.GetFile"]]) {
  test(`when ${step} fails, loading fails and the drive is not replaced by an empty one`, async (t) => {
    const server = new FakeTelegram();
    postIndex(server, "me", drive([file("f1", 77)]));
    if (request === "messages.Search") for (let i = 0; i < 120; i++) server.addText("me", "note");
    server.failNext(request, "FLOOD_WAIT_5000", { code: 420, times: 99 });
    const store = await open(t, server, { load: false });
    await assert.rejects(store.load());
    assert.throws(() => store.update(addNamed("x")), /loaded/);
    await store.flush();
    assert.equal(server.count("messages.SendMedia"), 0);
    assert.equal(server.count("messages.DeleteMessages"), 0);

    server.failures.length = 0;
    await store.load();
    assert.deepEqual(names(store), ["f1.txt"], "trying again works");
  });
}

test("a chat without an index gives an empty drive, which is stored with the first change", async (t) => {
  const server = new FakeTelegram();
  server.addText("me", "hello");
  const store = await open(t, server);
  assert.deepEqual([store.data.files.length, store.data.folders.length], [0, 1]);
  assert.equal(server.count("messages.SendMedia"), 0);
  store.update(addNamed("first"));
  await store.flush();
  assert.equal(indexesIn(server).length, 1);
});

test("only the app's own index message counts: no notes, no forwarded copies, no other files", async (t) => {
  const server = new FakeTelegram();
  postIndex(server, "me", drive([file("mine", 77)]));
  server.addText("me", `The app keeps ${INDEX_TAG} in this chat`);
  server.addText("me", `${INDEX_TAG} is a tag`);
  postIndex(server, "me", drive([file("stranger", 78)]), { forwarded: true });
  server.addFile("me", { name: "other.json", caption: INDEX_TAG, bytes: new Uint8Array(3) });
  assert.deepEqual(names(await open(t, server)), ["mine.txt"]);
});

test("a damaged index is skipped in favour of an older one", async (t) => {
  const server = new FakeTelegram();
  postIndex(server, "me", drive([file("f1", 77)]));
  for (let i = 0; i < 150; i++) server.addText("me", "note");
  postIndex(server, "me", `{"files": [`);
  assert.deepEqual(names(await open(t, server)), ["f1.txt"]);
});

test("if the only index is damaged, loading fails and it is left alone", async (t) => {
  const server = new FakeTelegram();
  postIndex(server, "me", "not json");
  const store = await open(t, server, { load: false });
  await assert.rejects(store.load(), /damaged/);
  assert.equal(indexesIn(server).length, 1);
  assert.equal(server.count("messages.SendMedia"), 0);
});

// ---------------------------------------------------------------- saving

test("changes are saved in one message, which another device and the old version can read", async (t) => {
  const server = new FakeTelegram();
  const old = postIndex(server, "me", drive([file("f1", 77)], [], { custom: "kept" }));
  const store = await open(t, server);
  store.update((data) => { data.files[0].starred = true; });
  assert.equal(store.isDirty, true);
  await store.flush();
  assert.equal(store.isDirty, false);
  const [index, ...others] = indexesIn(server);
  assert.deepEqual(others, []);
  assert.ok(index.id > old);
  assert.match(index.text, /^#TelegramDriveDatabase\nThis message stores/);
  const saved = savedData(server, index);
  assert.deepEqual([saved.files[0].starred, saved.custom], [true, "kept"]);
  assert.equal((await open(t, server)).data.files[0].starred, true);
  assert.deepEqual(store.statuses, ["saving", "saved"]);
});

test("a change is saved by itself after a short delay", async (t) => {
  const server = new FakeTelegram();
  let saved;
  const done = new Promise((resolve) => { saved = resolve; });
  const store = await open(t, server, { saveDelay: 5, onStatus: (s) => s === "saved" && saved() });
  store.update(addNamed("a"));
  store.update(addNamed("b"));
  await done;
  assert.equal(server.count("messages.SendMedia"), 1);
});

test("a refused change is not saved", async (t) => {
  const store = await open(t, new FakeTelegram());
  assert.throws(() => store.update((data) => model.addFolder(data, { name: "", parentId: "root" })), /name/);
  assert.equal(store.isDirty, false);
});

test("changes made during a save are saved as well, one save after the other", async (t) => {
  const server = new FakeTelegram();
  const store = await open(t, server);
  server.latency = 2;
  store.update(addNamed("a"));
  const first = store.flush();
  while (!server.requests.includes("messages.SendMedia")) await new Promise((r) => setTimeout(r));
  store.update(addNamed("b"));
  await Promise.all([first, store.flush()]);
  assert.equal(server.count("messages.SendMedia"), 2);
  const all = indexesIn(server);
  assert.equal(all.length, 1);
  assert.deepEqual(savedData(server, all[0]).files.map((f) => f.name), ["a", "b"]);
});

test("a failed save keeps the old index, is reported and can be repeated", async (t) => {
  const server = new FakeTelegram();
  const old = postIndex(server, "me", drive([file("f1", 77)]));
  const store = await open(t, server);
  server.failNext("messages.SendMedia", "CHAT_WRITE_FORBIDDEN", { code: 403 });
  store.update(addNamed("new"));
  await assert.rejects(store.flush(), { errorMessage: "CHAT_WRITE_FORBIDDEN" });
  assert.deepEqual(store.statuses, ["saving", "unsaved"]);
  assert.equal(store.isDirty, true);
  assert.deepEqual(indexesIn(server).map((m) => m.id), [old]);
  await store.flush();
  assert.deepEqual(names(await open(t, server)), ["f1.txt", "new"]);
});

test("a failed save is tried again by itself", async (t) => {
  const server = new FakeTelegram();
  let saved;
  const done = new Promise((resolve) => { saved = resolve; });
  const store = await open(t, server, { saveDelay: 1, retryDelays: [1], onStatus: (s) => s === "saved" && saved() });
  server.failNext("messages.SendMedia", "CHAT_WRITE_FORBIDDEN", { code: 403, times: 2 });
  store.update(addNamed("new"));
  await done;
  assert.deepEqual(names(await open(t, server)), ["new"]);
});

test("an index larger than 20 MB is saved and read", async (t) => {
  const server = new FakeTelegram();
  const store = await open(t, server);
  store.update((data) => { data.files = Array.from({ length: 11_000 }, (_, i) => file(`f${i}`, i + 1, { name: `${"x".repeat(1900)}${i}` })); });
  await store.flush();
  assert.ok(server.fileBytes(indexesIn(server)[0].documentId).length > 20 * 1024 * 1024);
  assert.equal((await open(t, server)).data.files.length, 11_000);
});

// ---------------------------------------------------------------- several devices

test("a device with an old copy adds its change instead of overwriting the others'", async (t) => {
  const server = new FakeTelegram();
  postIndex(server, "me", drive([file("f1", 77), file("f2", 78)]));
  const phone = await open(t, server), laptop = await open(t, server);
  phone.update((data) => { data.files.push(file("photo", 79)); data.files = data.files.filter((f) => f.id !== "f2"); });
  await phone.flush();
  laptop.update((data) => { data.files[0].starred = true; });
  await laptop.flush();
  assert.deepEqual(names(laptop), ["f1.txt", "photo.txt"]);
  const fresh = await open(t, server);
  assert.deepEqual(names(fresh), ["f1.txt", "photo.txt"]);
  assert.equal(fresh.data.files.find((f) => f.id === "f1").starred, true);
  assert.equal(indexesIn(server).length, 1);
});

test("refresh fetches what another device changed, and keeps changes that aren't saved yet", async (t) => {
  const server = new FakeTelegram();
  const phone = await open(t, server), laptop = await open(t, server);
  assert.equal(await laptop.refresh(), false);
  phone.update(addNamed("from phone"));
  await phone.flush();
  laptop.update(addNamed("from laptop"));
  assert.equal(await laptop.refresh(), true);
  assert.deepEqual(names(laptop), ["from laptop", "from phone"]);
  await laptop.flush();
  assert.equal(await phone.refresh(), true);
  assert.deepEqual(names(phone), ["from laptop", "from phone"]);
  assert.equal(phone.isDirty, false);
});

test("devices that save at the same moment lose nothing", async (t) => {
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let round = 0; round < 12; round++) {
    const server = new FakeTelegram();
    const devices = [];
    for (let i = 0; i < 4; i++) devices.push(await open(t, server));
    server.latency = () => random() * 6;
    const expected = [];
    await Promise.all(devices.map(async (store, d) => {
      for (let n = 0; n < 3; n++) {
        const name = `device${d}-${n}`;
        expected.push(name);
        store.update(addNamed(name));
        await store.flush();
      }
    }));
    server.latency = 0;
    assert.deepEqual(names(await open(t, server)), expected.sort(), `round ${round}`);
    assert.equal(indexesIn(server).length, 1, `round ${round}: one index is left`);
  }
});

test("deletions and renames survive when devices save at the same moment", async (t) => {
  let seed = 11;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let round = 0; round < 12; round++) {
    const server = new FakeTelegram();
    postIndex(server, "me", drive([0, 1, 2].flatMap((d) => [file(`keep${d}`, 100 + d), file(`drop${d}`, 200 + d)])));
    const devices = [];
    for (let i = 0; i < 3; i++) devices.push(await open(t, server));
    server.latency = () => random() * 6;
    await Promise.all(devices.map(async (store, d) => {
      store.update((data) => { data.files = data.files.filter((f) => f.id !== `drop${d}`); });
      await store.flush();
      store.update((data) => { data.files.find((f) => f.id === `keep${d}`).name = `renamed${d}`; });
      await store.flush();
    }));
    server.latency = 0;
    assert.deepEqual(names(await open(t, server)), ["renamed0", "renamed1", "renamed2"], `round ${round}`);
  }
});

test("a device that was away for many saves still learns what was deleted", async (t) => {
  const server = new FakeTelegram();
  postIndex(server, "me", drive([file("f1", 77), file("f2", 78)]));
  const away = await open(t, server), active = await open(t, server);
  active.update((data) => { data.files = data.files.filter((f) => f.id !== "f2"); });
  for (let i = 0; i < 20; i++) { active.update(addNamed(`n${i}`)); await active.flush(); }
  await away.refresh();
  assert.equal(away.data.files.some((f) => f.id === "f2"), false);
  assert.equal(away.isDirty, false);
  away.update((data) => { data.files[0].starred = true; });
  await away.flush();
  assert.equal((await open(t, server)).data.files.some((f) => f.id === "f2"), false);
});

test("a file that was deleted on one device doesn't come back from an old index that couldn't be removed", async (t) => {
  const server = new FakeTelegram();
  postIndex(server, "me", drive([file("f1", 77)]));
  const laptop = await open(t, server), phone = await open(t, server);
  phone.update(addNamed("temporary"));
  await phone.flush();
  server.keepOnDelete.add(indexesIn(server)[0].id); // the index that lists "temporary" stays
  phone.update((data) => { data.files = data.files.filter((f) => f.name !== "temporary"); });
  await phone.flush();
  assert.equal(indexesIn(server).length, 2);
  laptop.update(addNamed("other"));
  await laptop.flush();
  assert.deepEqual(names(laptop), ["f1.txt", "other"]);
  assert.deepEqual(names(await open(t, server)), ["f1.txt", "other"]);
});

test("if the index message was deleted by hand, the drive in memory is stored again in full", async (t) => {
  const server = new FakeTelegram();
  postIndex(server, "me", drive([file("ancient", 5)]));
  const current = postIndex(server, "me", drive([file("f1", 77), file("f2", 78)]));
  const store = await open(t, server);
  delete server.chat("me").messages[current];
  store.update(addNamed("new"));
  await store.flush();
  assert.deepEqual(names(await open(t, server)), ["f1.txt", "f2.txt", "new"]);
});

test("other tabs take over a saved change", async (t) => {
  const server = new FakeTelegram();
  const channels = [new BroadcastChannel("drive-test"), new BroadcastChannel("drive-test")];
  t.after(() => channels.forEach((c) => c.close()));
  let changed;
  const first = await open(t, server, { broadcast: channels[0] });
  const second = await open(t, server, { broadcast: channels[1], onChange: () => changed?.() });
  const seen = new Promise((resolve) => { changed = resolve; });
  first.update(addNamed("a"));
  await first.flush();
  await seen;
  assert.deepEqual(names(second), ["a"]);
});

// ---------------------------------------------------------------- channels and bots

test("in a channel the index is pinned and no service messages stay behind", async (t) => {
  const server = new FakeTelegram();
  const chat = server.addChannel();
  postIndex(server, chat, drive([file("f1", 77)]));
  const store = await open(t, server, { chat });
  for (const name of ["a", "b"]) { store.update(addNamed(name)); await store.flush(); }
  const [index, ...others] = server.messagesOf(chat);
  assert.deepEqual(others, []);
  assert.ok(index.text.startsWith(INDEX_TAG));
  assert.equal(server.chat(chat).pinned, index.id);
});

test("a bot finds the pinned index", async (t) => {
  const server = new FakeTelegram({ me: { bot: true } });
  const chat = server.addChannel();
  postIndex(server, chat, drive([file("f1", 77)]));
  for (let i = 0; i < 150; i++) server.addText(chat, "x");
  assert.deepEqual(names(await open(t, server, { chat })), ["f1.txt"]);
});

test("a bot without the right to pin still finds its index, in this browser and in another", async (t) => {
  const server = new FakeTelegram({ me: { bot: true } });
  const chat = server.addChannel();
  server.addText(chat, "welcome");
  server.failNext("messages.UpdatePinnedMessage", "CHAT_ADMIN_REQUIRED", { times: 99 });
  const storage = memoryStorage();
  const store = await open(t, server, { chat, storage });
  store.update(addNamed("a"));
  await store.flush();
  for (let i = 0; i < 250; i++) server.addText(chat, "x");
  const before = server.messagesOf(chat).length;
  assert.deepEqual(names(await open(t, server, { chat, storage })), ["a"]);
  assert.deepEqual(names(await open(t, server, { chat })), ["a"]);
  assert.equal(server.messagesOf(chat).length, before, "looking for it leaves no messages behind");
});

test("a message that somebody else pinned doesn't hide the drive from a bot", async (t) => {
  const server = new FakeTelegram({ me: { bot: true } });
  const chat = server.addChannel();
  postIndex(server, chat, drive([file("f1", 77)]));
  server.chat(chat).pinned = server.addText(chat, "Read the rules");
  assert.deepEqual(names(await open(t, server, { chat })), ["f1.txt"]);
});

test("a bot uses the newest index when an old one is still pinned", async (t) => {
  const server = new FakeTelegram({ me: { bot: true } });
  const chat = server.addChannel();
  const old = postIndex(server, chat, drive([file("f1", 77)]));
  for (let i = 0; i < 40; i++) server.addText(chat, "x");
  postIndex(server, chat, drive([file("f1", 77), file("f2", 78)]), { pin: false });
  assert.equal(server.chat(chat).pinned, old);
  assert.deepEqual(names(await open(t, server, { chat })), ["f1.txt", "f2.txt"]);
});

test("in a long channel without an index a bot asks before it starts a new drive", async (t) => {
  const server = new FakeTelegram({ me: { bot: true } });
  const chat = server.addChannel();
  for (let i = 0; i < 700; i++) server.addText(chat, "x");
  const store = await open(t, server, { chat, load: false, maxScan: 300 });
  await assert.rejects(store.load(), { code: "INDEX_NOT_FOUND" });
  await store.load({ create: true });
  store.update(addNamed("a"));
  await store.flush();
  assert.deepEqual(names(await open(t, server, { chat, maxScan: 300 })), ["a"]);
});

// ---------------------------------------------------------------- files from lost indexes

test("files that only a forgotten index lists are found and can be restored", async (t) => {
  // What the old version left behind: it overlooked the real index and started an empty one.
  const server = new FakeTelegram();
  const alive = server.addFile("me", { name: "alive.txt", bytes: new Uint8Array(3) });
  const gone = server.addFile("me", { name: "gone.txt", bytes: new Uint8Array(3) });
  delete server.chat("me").messages[gone];
  const folder = { id: "a", name: "Work", parentId: "root", createdDate: NOW, color: "#ffab00" };
  postIndex(server, "me", drive([file("alive", alive, { folderId: "a" }), file("gone", gone), file("f1", 77)], [folder]));
  for (let i = 0; i < 60; i++) server.addText("me", "note");
  postIndex(server, "me", drive([file("f1", 77)]));

  const store = await open(t, server);
  const lost = await store.findLost();
  assert.deepEqual(lost.files.map((f) => f.name), ["alive.txt"], "only files whose message still exists");
  store.restoreLost(lost);
  await store.flush();
  const fresh = await open(t, server);
  assert.deepEqual(names(fresh), ["alive.txt", "f1.txt"]);
  assert.deepEqual(model.pathOf(fresh.data, "a").map((f) => f.name), ["My Drive", "Work"]);
  assert.equal(await fresh.findLost(), null);
  assert.equal(indexesIn(server).length, 1);
});

test("lost files that the user doesn't want are not offered again", async (t) => {
  const server = new FakeTelegram();
  const alive = server.addFile("me", { name: "alive.txt", bytes: new Uint8Array(3) });
  postIndex(server, "me", drive([file("alive", alive)]));
  postIndex(server, "me", drive());
  const store = await open(t, server);
  store.forgetLost(await store.findLost());
  await store.flush();
  assert.equal(await (await open(t, server)).findLost(), null);
  assert.ok(server.chat("me").messages[alive], "the file itself stays in Telegram");
});

test("an index that this drive replaced is never taken for lost files", async (t) => {
  const server = new FakeTelegram();
  const doc = server.addFile("me", { name: "doc.txt", bytes: new Uint8Array(3) });
  const old = postIndex(server, "me", drive([file("doc", doc)]));
  server.keepOnDelete.add(old);
  const store = await open(t, server);
  store.update((data) => { data.files = []; });
  await store.flush();
  assert.equal(await store.findLost(), null);
  assert.equal(await (await open(t, server)).findLost(), null);
});

test("a crafted index can't make the app delete other messages", async (t) => {
  const server = new FakeTelegram();
  const friend = server.addUser({ id: 501, firstName: "Ann" });
  const theirs = server.addText(friend, "hi");
  const note = server.addText("me", "my note");
  postIndex(server, "me", drive([], [], { supersedes: [theirs, note, "x", -1, null] }));
  const store = await open(t, server);
  store.update(addNamed("a"));
  await store.flush();
  assert.ok(server.chat(friend).messages[theirs]);
  assert.ok(server.chat("me").messages[note]);
});

test("isIndexMessage recognises the messages of the app", async () => {
  const document = { attributes: [{ fileName: "filedb.json" }] };
  assert.equal(isIndexMessage({ message: `${INDEX_TAG}\nx`, media: { document } }), true);
  assert.equal(isIndexMessage({ message: `see ${INDEX_TAG}`, media: { document } }), false);
  assert.equal(isIndexMessage({ message: `${INDEX_TAG}\nx`, media: { document }, fwdFrom: {} }), false);
  assert.equal(isIndexMessage({ message: INDEX_TAG }), false);
  assert.equal(isIndexMessage(undefined), false);
});

// ---------------------------------------------------------------- small groups of the old kind

for (const bot of [false, true]) {
  test(`a drive in a basic group works for a ${bot ? "bot" : "user"}`, async (t) => {
    const server = new FakeTelegram({ me: { bot } });
    const chat = server.addBasicGroup();
    server.addText(chat, "hello");
    const first = await open(t, server, { chat });
    first.update(addNamed("a.txt"));
    await first.flush();
    server.addText(chat, "more");
    assert.deepEqual(names(await open(t, server, { chat })), ["a.txt"]);
    assert.equal(indexesIn(server, chat).length, 1);
  });
}

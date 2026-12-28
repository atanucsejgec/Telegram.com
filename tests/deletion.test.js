import test from "node:test";
import assert from "node:assert/strict";
import { deleteForever, deleteFromTelegram } from "../js/deletion.js";
import { DriveStore, INDEX_TAG } from "../js/drive-store.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";
import { MemoryStorage } from "./support/memory-storage.js";

const bytes = new Uint8Array(3);
const noWait = { sleep: async () => {} };

/** A drive with one file per name. `trashed` and `folderId` come from the options of each file. */
async function drive(t, server, files, folders = [], chat = "me") {
  const client = createFakeClient(server);
  await client.connect();
  const peer = chat === "me" ? "me" : await client.getEntity(chat);
  const open = async () => {
    const store = new DriveStore({ client, peer, account: "1", chat, isBot: server.state.me.bot, storage: new MemoryStorage(), saveDelay: 60_000, sleep: async () => {} });
    t.after(() => store.close());
    await store.load();
    return store;
  };
  const store = await open();
  store.update((data) => {
    data.folders.push(...folders.map((f) => ({ parentId: "root", createdDate: "", color: "#ffab00", name: f.id, ...f })));
    for (const [name, extra] of Object.entries(files)) {
      const messageId = extra.messageId === undefined ? server.addFile(chat, { name, bytes, date: extra.date }) : extra.messageId;
      data.files.push({ id: name, name, size: 3, mimeType: "", folderId: "root", chatId: chat, uploadDate: "", starred: false, trashed: false, type: "file", ...extra, messageId });
    }
  });
  await store.flush();
  return { context: { store, client, peer, isBot: server.state.me.bot }, open };
}

const filesIn = (server, chat = "me") => server.messagesOf(chat).filter((m) => m.documentId && !m.text.startsWith(INDEX_TAG)).map((m) => server.state.files[m.documentId].name);
const listed = ({ store }) => store.data.files.map((f) => f.name).sort();

test("deleting for good removes the message and the entry, and saves it", async (t) => {
  const server = new FakeTelegram();
  const { context, open } = await drive(t, server, { a: { trashed: true }, b: {} });
  assert.deepEqual(await deleteForever(context, ["a"], noWait), { deleted: 1, failed: [] });
  assert.deepEqual(filesIn(server), ["b"]);
  assert.deepEqual(listed({ store: await open() }), ["b"]);
});

test("only what is in the trash can be deleted for good", async (t) => {
  // Another device may have restored the file while the question was on the screen.
  const server = new FakeTelegram();
  const { context, open } = await drive(t, server, { a: { trashed: true }, b: { trashed: true } });
  const other = await open();
  other.update((data) => { data.files.find((f) => f.id === "a").trashed = false; });
  await other.flush();
  assert.deepEqual(await deleteForever(context, ["a", "b"], noWait), { deleted: 1, failed: [] });
  assert.deepEqual(filesIn(server), ["a"]);
  assert.deepEqual(listed(context), ["a"]);
});

test("a folder goes with everything in it", async (t) => {
  const server = new FakeTelegram();
  const { context } = await drive(t, server, { in: { folderId: "work" }, deep: { folderId: "sub" }, out: {} }, [{ id: "work", trashed: true }, { id: "sub", parentId: "work" }]);
  assert.equal((await deleteForever(context, ["work"], noWait)).deleted, 2);
  assert.deepEqual(listed(context), ["out"]);
  assert.deepEqual(context.store.data.folders.map((f) => f.id), ["root"]);
});

test("the message stays as long as a copy needs it", async (t) => {
  const server = new FakeTelegram();
  const { context } = await drive(t, server, { a: { trashed: true } });
  const { messageId } = context.store.data.files[0];
  context.store.update((data) => data.files.push({ ...data.files[0], id: "copy", name: "copy", trashed: false }));
  await deleteForever(context, ["a"], noWait);
  assert.deepEqual(listed(context), ["copy"]);
  assert.ok(server.chat("me").messages[messageId]);
});

test("empty files have no message and simply disappear", async (t) => {
  const server = new FakeTelegram();
  const { context } = await drive(t, server, { empty: { trashed: true, size: 0, messageId: null } });
  assert.deepEqual(await deleteForever(context, ["empty"], noWait), { deleted: 1, failed: [] });
  assert.deepEqual(listed(context), []);
});

test("what Telegram refuses to delete stays in the drive, with its folder", async (t) => {
  const server = new FakeTelegram({ me: { bot: true } });
  const channel = server.addChannel();
  const { context } = await drive(t, server, { old: { folderId: "sub", date: 1 }, fresh: { folderId: "work" } }, [{ id: "work", trashed: true }, { id: "sub", parentId: "work" }, { id: "other", parentId: "work" }], channel);
  const { deleted, failed } = await deleteForever(context, ["work"], noWait);
  assert.equal(deleted, 1);
  assert.deepEqual(failed.map((f) => f.name), ["old"]);
  assert.match(failed[0].reason, /48 hours/);
  assert.deepEqual(listed(context), ["old"]);
  assert.deepEqual(context.store.data.folders.map((f) => f.id), ["root", "work", "sub"]);
});

test("without a connection nothing is lost from the list", async (t) => {
  const server = new FakeTelegram();
  const { context } = await drive(t, server, { a: { trashed: true } });
  server.offline = true;
  await assert.rejects(deleteForever(context, ["a"], noWait));
  assert.deepEqual(listed(context), ["a"]);
});

test("deleting a file from Telegram also removes all its entries", async (t) => {
  const server = new FakeTelegram();
  const { context } = await drive(t, server, { a: {}, b: {} });
  const { messageId } = context.store.data.files[0];
  context.store.update((data) => data.files.push({ ...data.files[0], id: "copy", name: "copy", trashed: true }));
  const result = await deleteFromTelegram(context, [{ messageId, name: "a" }], noWait);
  assert.deepEqual(result, { deletedIds: [messageId], failed: [] });
  assert.deepEqual(filesIn(server), ["b"]);
  assert.deepEqual(listed(context), ["b"]);
});

test("the drive index can't be deleted that way", async (t) => {
  const server = new FakeTelegram();
  const { context } = await drive(t, server, { a: {} });
  const index = server.messagesOf("me").find((m) => m.text.startsWith(INDEX_TAG));
  await deleteFromTelegram(context, [{ messageId: index.id, name: "filedb.json" }], noWait);
  assert.ok(server.chat("me").messages[index.id]);
});

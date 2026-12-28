import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DriveStore } from "../js/drive-store.js";
import { Jobs, archiveOf, archiveOfFiles } from "../js/jobs.js";
import { emptyIndex, normalizeIndex } from "../js/drive-model.js";
import { TransferQueue } from "../js/transfers.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";
import { MemoryStorage } from "./support/memory-storage.js";

const text = (value) => new TextEncoder().encode(value);
const upload = (name, content, folder = [], type = "") => ({ file: new File([content], name, { type }), folder });

async function start(t, { server = new FakeTelegram(), makePicture = async () => null, cancelDialog = false } = {}) {
  const client = createFakeClient(server);
  await client.connect();
  const store = new DriveStore({ client, peer: "me", account: "1", chat: "me", storage: new MemoryStorage(), saveDelay: 60_000, sleep: async () => {} });
  t.after(() => store.close());
  await store.load();
  const queue = new TransferQueue({ limits: { upload: 1, download: 1 } });
  const saved = {}; // name -> { bytes, state, options }
  const chooseTarget = async ({ name, size, ask }) => {
    if (cancelDialog) throw new DOMException("Closed.", "AbortError");
    return async (options) => {
      const target = saved[name] = { chunks: [], state: "open", size, ask, options };
      return {
        write: async (bytes) => { if (target.breaks) throw new Error("The disk is full."); target.chunks.push(bytes.slice()); },
        close: async () => { target.state = "saved"; },
        abort: async () => { target.state = "aborted"; },
      };
    };
  };
  const jobs = new Jobs({ queue, drive: { client, peer: "me", chat: "me", store, isPremium: false }, makePicture, chooseTarget });
  const idle = async () => { while (queue.isBusy) await new Promise((r) => setTimeout(r, 2)); };
  const content = (name) => Buffer.concat(saved[name].chunks);
  const paths = () => store.data.files.map((f) => {
    const folder = store.data.folders.find((x) => x.id === f.folderId);
    return `${folder.id === "root" ? "" : `${folder.name}/`}${f.name}`;
  }).sort();
  return { server, client, store, queue, jobs, saved, content, idle, paths };
}

// ---------------------------------------------------------------- uploads

test("an uploaded file is in Telegram, in the drive, and saved", async (t) => {
  const { server, store, jobs, idle, paths } = await start(t);
  jobs.upload({ files: [upload("a.txt", "hello", [], "text/plain")], folders: [] }, "root");
  await idle();
  assert.deepEqual(paths(), ["a.txt"]);
  const [file] = store.data.files;
  assert.deepEqual({ size: file.size, type: file.type, chatId: file.chatId, starred: file.starred, trashed: file.trashed }, { size: 5, type: "text", chatId: "me", starred: false, trashed: false });
  const message = server.chat("me").messages[file.messageId];
  assert.equal(message.text, "🗂 TG-Drive | a.txt");
  assert.deepEqual([...server.fileBytes(message.documentId)], [...text("hello")]);
  await store.flush();
  assert.equal(store.isDirty, false);
});

test("the drive is saved without being asked as soon as the last upload is done", async (t) => {
  const { store, jobs, idle } = await start(t);
  jobs.upload({ files: [upload("a", "1"), upload("b", "2")], folders: [] }, "root");
  await idle();
  for (let i = 0; i < 100 && store.isDirty; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(store.isDirty, false);
});

test("folders are created once, before the files, and empty ones too", async (t) => {
  const { server, store, jobs, idle, paths } = await start(t);
  jobs.upload({ files: [upload("a", "1", ["work"]), upload("b", "2", ["work", "deep"]), upload("c", "3", ["work"])], folders: [["work", "empty"]] }, "root");
  assert.deepEqual(store.data.folders.map((f) => f.name), ["My Drive", "work", "deep", "empty"]);
  await idle();
  assert.deepEqual(paths(), ["deep/b", "work/a", "work/c"]);
  assert.equal(server.messagesOf("me").filter((m) => m.text.includes("TG-Drive |")).map((m) => m.text)[1], "🗂 TG-Drive | work/deep/b");
});

test("a second file with the same name keeps both", async (t) => {
  const { jobs, idle, paths } = await start(t);
  jobs.upload({ files: [upload("a.txt", "1"), upload("a.txt", "2")], folders: [] }, "root");
  await idle();
  assert.deepEqual(paths(), ["a (2).txt", "a.txt"]);
});

test("an empty file gets an entry, although Telegram can't store it", async (t) => {
  const { server, store, jobs, idle } = await start(t);
  jobs.upload({ files: [upload("empty.txt", "")], folders: [] }, "root");
  await idle();
  assert.deepEqual([store.data.files[0].messageId, store.data.files[0].size], [null, 0]);
  assert.equal(Object.values(server.state.files).some((f) => f.name === "empty.txt"), false);
});

test("if the folder was deleted during the upload, the file goes to My Drive", async (t) => {
  const { store, jobs, idle, paths } = await start(t);
  jobs.upload({ files: [upload("a", "1", ["work"])], folders: [] }, "root");
  store.update((data) => { data.folders = data.folders.filter((f) => f.name !== "work"); });
  await idle();
  assert.deepEqual(paths(), ["a"]);
});

test("a video brings its own preview picture, a photo lets Telegram make one", async (t) => {
  const asked = [];
  const { jobs, server, idle } = await start(t, { makePicture: async (file, type) => { asked.push(type); return new Blob(["jpeg"]); } });
  jobs.upload({ files: [upload("a.mp4", "1", [], "video/mp4"), upload("b.jpg", "2", [], "image/jpeg"), upload("c.webp", "3"), upload("d.zip", "4")], folders: [] }, "root");
  await idle();
  assert.deepEqual(asked, ["video/mp4", "image/webp"]);
  const media = server.calls.filter((c) => c.name === "messages.SendMedia").map((c) => Boolean(c.request.media.thumb));
  assert.deepEqual(media.slice(0, 4), [true, false, true, false]);
});

test("a preview that can't be made doesn't stop the upload", async (t) => {
  const { jobs, idle, paths } = await start(t, { makePicture: async () => { throw new Error("no codec"); } });
  jobs.upload({ files: [upload("a.mkv", "1")], folders: [] }, "root");
  await idle();
  assert.deepEqual(paths(), ["a.mkv"]);
});

test("a failed upload can be tried again and lists the file once", async (t) => {
  const { server, queue, jobs, idle, paths } = await start(t);
  server.failNext("messages.SendMedia", "MEDIA_EMPTY");
  jobs.upload({ files: [upload("a", "1")], folders: [] }, "root");
  await idle();
  assert.equal(queue.items[0].state, "failed");
  assert.deepEqual(paths(), []);
  queue.retry(queue.items[0]);
  await idle();
  assert.deepEqual(paths(), ["a"]);
});

// ---------------------------------------------------------------- downloads

test("a file is downloaded byte by byte as it was uploaded", async (t) => {
  const { jobs, idle, store, content, saved } = await start(t);
  jobs.upload({ files: [upload("a.txt", "hello")], folders: [] }, "root");
  await idle();
  await jobs.download(store.data.files[0]);
  await idle();
  assert.equal(content("a.txt").toString(), "hello");
  assert.equal(saved["a.txt"].state, "saved");
  assert.equal(saved["a.txt"].options.exactSize, 5);
});

test("photos announce no exact size, because Telegram doesn't know it", async (t) => {
  const { server, jobs, idle, saved } = await start(t);
  const messageId = server.addFile("me", { photo: true, bytes: text("jpeg") });
  await jobs.download({ name: "p.jpg", size: 4, mimeType: "image/jpeg", messageId });
  await idle();
  assert.equal(saved["p.jpg"].options.exactSize, 0);
});

test("a file that is gone from Telegram fails with a reason and writes nothing", async (t) => {
  const { queue, jobs, idle, saved } = await start(t);
  await jobs.download({ name: "a", size: 4, mimeType: "", messageId: 99 });
  await idle();
  assert.equal(queue.items[0].state, "failed");
  assert.match(queue.items[0].error, /no longer exists in Telegram/);
  assert.deepEqual(saved, {});
});

test("an empty file can be downloaded as well", async (t) => {
  const { jobs, idle, saved } = await start(t);
  await jobs.download({ name: "empty.txt", size: 0, mimeType: "text/plain", messageId: null });
  await idle();
  assert.equal(saved["empty.txt"].state, "saved");
});

test("closing the save dialog adds nothing to the list", async (t) => {
  const { queue, jobs } = await start(t, { cancelDialog: true });
  await jobs.download({ name: "a", size: 4, mimeType: "", messageId: 1 });
  assert.equal(queue.items.length, 0);
});

test("cancelling in the browser's list removes the transfer here too", async (t) => {
  const { server, queue, jobs, saved } = await start(t);
  const messageId = server.addFile("me", { name: "a", bytes: new Uint8Array(3 * 1024 * 1024) });
  server.latency = (name) => (name === "upload.GetFile" ? 30 : 0);
  await jobs.download({ name: "a", size: 3 * 1024 * 1024, mimeType: "", messageId });
  while (!saved.a) await new Promise((r) => setTimeout(r, 2));
  saved.a.options.onCancel();
  assert.equal(queue.items.length, 0);
});

// ---------------------------------------------------------------- ZIP

const drive = normalizeIndex({
  files: [
    { id: "a", name: "a.txt", size: 1, messageId: 1, folderId: "root", uploadDate: "2026-01-01T00:00:00Z" },
    { id: "b", name: "b/c.txt", size: 2, messageId: 2, folderId: "work" },
    { id: "d", name: "d.txt", size: 3, messageId: 3, folderId: "deep" },
    { id: "x", name: "x.txt", size: 9, messageId: 4, folderId: "work", trashed: true },
  ],
  folders: [...emptyIndex().folders, { id: "work", name: "work", parentId: "root" }, { id: "deep", name: "deep", parentId: "work" }, { id: "empty", name: "empty", parentId: "work" }, { id: "old", name: "old", parentId: "work", trashed: true }],
});

test("an archive holds the folder with everything live in it", () => {
  const { name, files, folders, size } = archiveOf(drive, ["work"]);
  assert.equal(name, "work.zip");
  assert.deepEqual(files.map((f) => f.path), ["work/b_c.txt", "work/deep/d.txt"]);
  assert.deepEqual(folders, ["work", "work/deep", "work/empty"]);
  assert.equal(size, 5);
});

test("several items share an archive, and nothing is in it twice", () => {
  const { name, files } = archiveOf(drive, ["a", "work", "d"]);
  assert.equal(name, "Telegram Drive.zip");
  assert.deepEqual(files.map((f) => f.path), ["a.txt", "work/b_c.txt", "work/deep/d.txt"]);
});

test("a ZIP can be opened, and names what couldn't be loaded", async (t) => {
  const { server, queue, jobs, idle, content } = await start(t);
  const one = server.addFile("me", { name: "one", bytes: text("first") }), two = server.addFile("me", { name: "two", bytes: text("second") });
  const file = (name, messageId, size) => ({ path: `work/${name}`, file: { name, messageId, size, mimeType: "", uploadDate: "2026-05-04T10:20:30Z" } });
  await jobs.downloadZip({ name: "work.zip", size: 20, files: [file("one", one, 5), file("gone", 999, 9), file("two", two, 6), file("empty", null, 0)], folders: ["work", "work/leer"] });
  await idle();
  const [item] = queue.items;
  assert.equal(item.state, "done");
  assert.match(item.note, /1 file is missing/);
  const folder = mkdtempSync(join(tmpdir(), "tg-zip-"));
  writeFileSync(join(folder, "work.zip"), content("work.zip"));
  execFileSync("unzip", ["-q", "work.zip"], { cwd: folder });
  const read = (path) => readFileSync(join(folder, path), "utf8");
  assert.equal(read("work/one"), "first");
  assert.equal(read("work/two"), "second");
  assert.equal(read("work/empty"), "");
  assert.match(read("Missing files.txt"), /work\/gone: This file no longer exists in Telegram/);
});

test("a ZIP that can't be written fails as a whole", async (t) => {
  const { server, queue, jobs, idle, saved } = await start(t);
  const one = server.addFile("me", { name: "one", bytes: new Uint8Array(4 * 1024 * 1024) });
  server.latency = (name) => (name === "upload.GetFile" ? 15 : 0);
  await jobs.downloadZip({ name: "a.zip", size: 5, files: [{ path: "one", file: { name: "one", messageId: one, size: 4 * 1024 * 1024 } }], folders: [] });
  while (!saved["a.zip"]) await new Promise((r) => setTimeout(r, 1));
  saved["a.zip"].breaks = true;
  await idle();
  assert.equal(queue.items[0].state, "failed");
  assert.match(queue.items[0].error, /disk is full/);
  assert.equal(saved["a.zip"].state, "aborted");
});

test("if nothing at all could be loaded there is no archive", async (t) => {
  const { queue, jobs, idle, saved } = await start(t);
  await jobs.downloadZip({ name: "a.zip", size: 5, files: [{ path: "one", file: { name: "one", messageId: 99, size: 5 } }], folders: [] });
  await idle();
  assert.equal(queue.items[0].state, "failed");
  assert.equal(saved["a.zip"].state, "aborted");
});

test("files that aren't in the drive can go into an archive, too", () => {
  const files = [{ name: "a.txt", size: 3, messageId: 1 }, { name: "../b?.txt", size: 4, messageId: 2 }];
  assert.deepEqual(archiveOfFiles(files), {
    name: "Telegram Drive.zip", size: 7, folders: [], files: [{ path: "a.txt", file: files[0] }, { path: ".._b_.txt", file: files[1] }],
  });
});

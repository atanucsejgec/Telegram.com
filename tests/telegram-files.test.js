import test from "node:test";
import assert from "node:assert/strict";
import { ChatFiles } from "../js/telegram-files.js";
import { INDEX_TAG } from "../js/drive-store.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";

const bytes = new Uint8Array(3);

async function scanner(server, chat = "me") {
  const client = createFakeClient(server);
  await client.connect();
  if (chat !== "me" && !server.state.me.bot) await client.getDialogs();
  const peer = chat === "me" ? "me" : await client.getEntity(chat);
  return new ChatFiles({ client, peer, isBot: server.state.me.bot });
}

const names = (scan) => scan.files.map((f) => f.name);

test("finds every file of the chat, newest first, and nothing else", async () => {
  const server = new FakeTelegram();
  server.addFile("me", { name: "old.pdf", mimeType: "application/pdf", bytes });
  server.addText("me", "just a note");
  server.addFile("me", { name: "filedb.json", bytes, caption: `${INDEX_TAG}\nThis message stores…` });
  server.addFile("me", { photo: true, bytes });
  const scan = await scanner(server);
  await scan.more();
  assert.deepEqual(names(scan), ["photo_4.jpg", "old.pdf"]);
  assert.equal(scan.hasMore, false);
  const [photo, pdf] = scan.files;
  assert.equal(photo.type, "image");
  assert.deepEqual({ id: pdf.id, messageId: pdf.messageId, size: pdf.size, type: pdf.type, isRemote: pdf.isRemote }, { id: "tg_1", messageId: 1, size: 3, type: "pdf", isRemote: true });
});

test("a long stretch of messages without files doesn't end the list", async () => {
  const server = new FakeTelegram();
  server.addFile("me", { name: "first.txt", bytes });
  for (let i = 0; i < 350; i++) server.addText("me", "chatter");
  const scan = await scanner(server);
  await scan.more();
  assert.deepEqual(names(scan), ["first.txt"]);
});

test("many files come in parts", async () => {
  const server = new FakeTelegram();
  for (let i = 0; i < 230; i++) server.addFile("me", { name: `${i}.txt`, bytes });
  const scan = await scanner(server);
  await scan.more();
  assert.equal(scan.files.length, 100);
  assert.equal(scan.hasMore, true);
  await scan.more();
  await scan.more();
  assert.equal(scan.files.length, 230);
  assert.equal(new Set(names(scan)).size, 230);
  assert.equal(scan.hasMore, false);
});

test("asking twice at the same time loads only once", async () => {
  const server = new FakeTelegram();
  for (let i = 0; i < 150; i++) server.addFile("me", { name: `${i}.txt`, bytes });
  const scan = await scanner(server);
  await Promise.all([scan.more(), scan.more()]);
  assert.equal(scan.files.length, 100);
  assert.equal(server.count("messages.GetHistory"), 1);
});

test("after a failure the list goes on where it stopped", async () => {
  const server = new FakeTelegram();
  for (let i = 0; i < 150; i++) server.addFile("me", { name: `${i}.txt`, bytes });
  const scan = await scanner(server);
  await scan.more();
  server.failNext("messages.GetHistory", "CHANNEL_PRIVATE");
  await assert.rejects(scan.more(), { errorMessage: "CHANNEL_PRIVATE" });
  assert.equal(scan.files.length, 100);
  assert.equal(scan.hasMore, true);
  await scan.more();
  assert.equal(scan.files.length, 150);
});

test("a bot finds the files too, and leaves no trace", async () => {
  const server = new FakeTelegram({ me: { bot: true } });
  const channel = server.addChannel();
  for (let i = 0; i < 130; i++) server.addFile(channel, { name: `${i}.txt`, bytes });
  for (let i = 0; i < 250; i++) server.addText(channel, "chatter");
  const before = server.messagesOf(channel).length;
  const scan = await scanner(server, channel);
  await scan.more();
  while (scan.hasMore) await scan.more();
  assert.equal(scan.files.length, 130);
  assert.equal(scan.files[0].name, "129.txt");
  assert.equal(server.messagesOf(channel).length, before);
});

test("deleted files leave the list", async () => {
  const server = new FakeTelegram();
  const ids = ["a", "b", "c"].map((name) => server.addFile("me", { name, bytes }));
  const scan = await scanner(server);
  await scan.more();
  scan.remove([ids[1]]);
  assert.deepEqual(names(scan), ["c", "a"]);
});

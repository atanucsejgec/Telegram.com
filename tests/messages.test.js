import test from "node:test";
import assert from "node:assert/strict";
import { deleteMessages, existingMessages } from "../js/messages.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";

const noWait = { sleep: async () => {} };

async function connected(server) {
  const client = createFakeClient(server);
  await client.connect();
  return client;
}

test("existingMessages finds what is there, also for more than 100 numbers", async () => {
  const server = new FakeTelegram();
  const ids = Array.from({ length: 250 }, (_, i) => server.addText("me", `note ${i}`));
  delete server.chat("me").messages[ids[120]];
  const found = await existingMessages(await connected(server), "me", ids);
  assert.equal(found.size, 249);
  assert.equal(found.has(ids[120]), false);
  assert.equal(found.get(ids[249]).message, "note 249");
  assert.equal(server.count("messages.GetMessages"), 3);
});

test("messages with the same numbers in other private chats are never deleted", async () => {
  // Telegram deletes private messages by number alone, whatever chat they are in.
  const server = new FakeTelegram();
  const friend = server.addUser({ id: 501, firstName: "Ann" });
  const theirs = server.addText(friend, "a message from Ann");
  const mine = server.addText("me", "a note of mine");
  const result = await deleteMessages(await connected(server), "me", [theirs, mine]);
  assert.deepEqual(server.messagesOf(friend).map((m) => m.id), [theirs]);
  assert.deepEqual(server.messagesOf("me"), []);
  assert.deepEqual(result.failed, new Map());
});

test("messages that are gone already count as deleted", async () => {
  const server = new FakeTelegram();
  const result = await deleteMessages(await connected(server), "me", [41, 42]);
  assert.equal(result.failed.size, 0);
  assert.equal(server.count("messages.DeleteMessages"), 0);
});

test("many messages are deleted in batches of 100", async () => {
  const server = new FakeTelegram();
  const ids = Array.from({ length: 230 }, () => server.addText("me", "x"));
  await deleteMessages(await connected(server), "me", ids);
  assert.equal(server.messagesOf("me").length, 0);
  assert.equal(server.count("messages.DeleteMessages"), 3);
});

test("a bot deletes what it may and names the old messages it may not", async () => {
  const server = new FakeTelegram({ me: { bot: true } });
  const channel = server.addChannel();
  const old = [1, 2].map(() => server.addText(channel, "old"));
  server.tick(49 * 3600);
  const fresh = [1, 2, 3].map(() => server.addText(channel, "new"));
  const client = await connected(server);
  const peer = await client.getEntity(channel);
  const { failed } = await deleteMessages(client, peer, [fresh[0], old[0], fresh[1], old[1], fresh[2]]);
  assert.deepEqual([...failed.keys()].sort(), old);
  assert.equal(failed.get(old[0]).errorMessage, "MESSAGE_DELETE_FORBIDDEN");
  assert.deepEqual(server.messagesOf(channel).map((m) => m.id), old);
});

test("messages that Telegram silently keeps are reported", async () => {
  const server = new FakeTelegram();
  const ids = [server.addText("me", "a"), server.addText("me", "b")];
  server.keepOnDelete = new Set([ids[1]]);
  const { failed } = await deleteMessages(await connected(server), "me", ids);
  assert.deepEqual([...failed.keys()], [ids[1]]);
});

test("a flood wait is waited for, and a lost connection leaves the rest undeleted", async () => {
  const server = new FakeTelegram();
  const client = await connected(server);
  const first = server.addText("me", "a");
  server.failNext("messages.DeleteMessages", "FLOOD_WAIT_120", { code: 420 });
  const waits = [];
  await deleteMessages(client, "me", [first], { ...noWait, onWait: (s) => waits.push(s) });
  assert.deepEqual(waits, [120]);
  assert.equal(server.messagesOf("me").length, 0);

  const second = server.addText("me", "b");
  server.failNext("messages.DeleteMessages", new Error("Connection closed"), { times: 9 });
  const { failed } = await deleteMessages(client, "me", [second], noWait);
  assert.deepEqual([...failed.keys()], [second]);
});

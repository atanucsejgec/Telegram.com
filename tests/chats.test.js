import test from "node:test";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "telegram";
import { ChatHistory, ChatList, chatFromLink, chatOf, forwardFile, listenForMessages, rowsOf, searchTelegram, summaryOf } from "../js/chats.js";
import { parseTgLink } from "../js/helpers.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";

const bytes = new Uint8Array(3);

async function connected(server) {
  const client = createFakeClient(server);
  await client.connect();
  return client;
}

async function open(server, chat, options) {
  const client = await connected(server);
  const list = new ChatList(client);
  await list.more();
  const history = new ChatHistory(client, list.chats.find((c) => c.id === chat));
  await history.open(options);
  return history;
}

const texts = (history) => history.messages.map((m) => m.message);

// ---------------------------------------------------------------- the list

test("the list shows every kind of chat with its last message", async () => {
  const server = new FakeTelegram();
  server.addText("me", "a note");
  server.addText(server.addUser({ id: 501, firstName: "Ann", lastName: "Lee" }), "hello");
  server.addText(server.addBasicGroup(), "dinner?");
  server.addText(server.addChannel({ title: "News" }), "today");
  server.addFile(server.addChannel({ id: 1234567899, title: "Team", megagroup: true }), { name: "plan.pdf", mimeType: "application/pdf", bytes });
  const list = new ChatList(await connected(server));
  await list.more();
  assert.deepEqual(list.chats.map((c) => [c.title, c.type, summaryOf(c.lastMessage)]), [
    ["Team", "group", "plan.pdf"], ["News", "channel", "today"], ["Family", "group", "dinner?"], ["Ann Lee", "user", "hello"], ["Saved Messages", "saved", "a note"],
  ]);
  assert.deepEqual(list.chats.map((c) => c.id), ["-1001234567899", "-1001234567890", "-4567", "501", "7000001"]);
  assert.equal(list.hasMore, false);
});

test("a long list of chats comes in parts, without repeating any", async () => {
  const server = new FakeTelegram();
  for (let i = 0; i < 130; i++) server.addText(server.addUser({ id: 1000 + i, firstName: `U${i}` }), "hi");
  const list = new ChatList(await connected(server));
  await list.more();
  assert.equal(list.chats.length, 50);
  assert.equal(list.hasMore, true);
  await Promise.all([list.more(), list.more()]);
  assert.equal(list.chats.length, 100);
  await list.more();
  assert.equal(new Set(list.chats.map((c) => c.id)).size, 130);
  assert.equal(list.hasMore, false);
});

test("a chat whose history was cleared doesn't break the list", async () => {
  const server = new FakeTelegram();
  server.addText(server.addUser({ id: 501, firstName: "Ann" }), "hello");
  server.addText(server.addUser({ id: 502, firstName: "Bob" }), "cleared");
  server.withoutTopMessage = "502";
  const list = new ChatList(await connected(server));
  await list.more();
  assert.deepEqual(list.chats.map((c) => [c.title, summaryOf(c.lastMessage)]), [["Bob", ""], ["Ann", "hello"]]);
});

test("the list goes on when the last chat of a part has no last message", async () => {
  const server = new FakeTelegram();
  for (let i = 0; i < 60; i++) server.addText(server.addUser({ id: 1000 + i, firstName: `U${i}` }), "hi");
  server.withoutTopMessage = "1010"; // the 50th from the top
  const list = new ChatList(await connected(server));
  await list.more();
  assert.equal(list.chats.at(-1).lastMessage, null);
  await list.more();
  assert.equal(new Set(list.chats.map((c) => c.id)).size, 60);
});

test("after a failure the list goes on where it stopped", async () => {
  const server = new FakeTelegram();
  for (let i = 0; i < 80; i++) server.addText(server.addUser({ id: 1000 + i, firstName: `U${i}` }), "hi");
  const list = new ChatList(await connected(server));
  await list.more();
  server.failNext("messages.GetDialogs", "AUTH_KEY_UNREGISTERED", { code: 401 });
  await assert.rejects(list.more());
  await list.more();
  assert.equal(list.chats.length, 80);
});

test("only chats that take messages offer to write", async () => {
  const server = new FakeTelegram();
  for (const [title, options] of Object.entries({
    mine: {}, news: { creator: false }, admin: { creator: false, adminRights: { postMessages: true } },
    group: { creator: false, megagroup: true }, quiet: { creator: false, megagroup: true, defaultBannedRights: { sendMessages: true } },
  })) server.addText(server.addChannel({ id: 1234567000 + title.length * 10 + title.charCodeAt(0), title, ...options }), "x");
  const list = new ChatList(await connected(server));
  await list.more();
  assert.deepEqual(Object.fromEntries(list.chats.map((c) => [c.title, c.canWrite])), { quiet: false, group: true, admin: true, news: false, mine: true });
});

test("a new message moves its chat to the top and counts as unread", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" }), bob = server.addUser({ id: 502, firstName: "Bob" });
  server.addText(ann, "old");
  server.addText(bob, "new");
  const list = new ChatList(await connected(server));
  await list.more();
  const chat = list.chats[1];
  list.received(chat, { id: 9, message: "again", date: 1, out: false }, { isOpen: false });
  assert.deepEqual(list.chats.map((c) => c.title), ["Ann", "Bob"]);
  assert.equal(list.chats[0].unread, 1);
  list.received(chat, { id: 10, message: "mine", date: 2, out: true }, { isOpen: false });
  list.received(chat, { id: 11, message: "seen", date: 3, out: false }, { isOpen: true });
  assert.equal(list.chats[0].unread, 1);
  assert.equal(summaryOf(list.chats[0].lastMessage), "seen");
});

test("a chat that wasn't in the list yet appears with its first message", async () => {
  const server = new FakeTelegram();
  const list = new ChatList(await connected(server));
  await list.more();
  const chat = chatOf(new Api.User({ id: BigInt(9), firstName: "New" }));
  list.received(chat, { id: 1, message: "hi", date: 1 }, { isOpen: false });
  assert.deepEqual(list.chats.map((c) => c.title), ["New"]);
});

test("deleted accounts and people without a last name have a readable title", () => {
  assert.equal(chatOf(new Api.User({ id: BigInt(1), deleted: true })).title, "Deleted account");
  assert.equal(chatOf(new Api.User({ id: BigInt(1), firstName: "Ann" })).title, "Ann");
  assert.equal(chatOf(new Api.User({ id: BigInt(1), firstName: "Helper", bot: true })).type, "bot");
});

// ---------------------------------------------------------------- one chat

test("a chat opens at its end and loads older messages on request", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  for (let i = 1; i <= 120; i++) server.addText(ann, `m${i}`);
  const history = await open(server, "501");
  assert.equal(history.messages.length, 50);
  assert.deepEqual([texts(history)[0], texts(history).at(-1)], ["m71", "m120"]);
  assert.deepEqual([history.hasOlder, history.hasNewer], [true, false]);
  await history.older();
  await history.older();
  assert.equal(texts(history)[0], "m1");
  assert.equal(history.messages.length, 120);
  assert.equal(history.hasOlder, false);
});

test("a chat with exactly one page has no older messages to offer", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  for (let i = 1; i <= 50; i++) server.addText(ann, `m${i}`);
  const history = await open(server, "501");
  await history.older();
  assert.equal(history.messages.length, 50);
  assert.equal(history.hasOlder, false);
});

test("a chat can open around a message and load in both directions", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  const ids = Array.from({ length: 200 }, (_, i) => server.addText(ann, `m${i + 1}`));
  const history = await open(server, "501", { at: ids[99] });
  assert.ok(texts(history).includes("m100"));
  assert.deepEqual([history.hasOlder, history.hasNewer], [true, true]);
  const before = history.messages.length;
  await history.newer();
  assert.ok(history.messages.length > before);
  while (history.hasNewer) await history.newer();
  while (history.hasOlder) await history.older();
  assert.deepEqual(texts(history), Array.from({ length: 200 }, (_, i) => `m${i + 1}`));
});

test("opening at the newest message shows that there is nothing newer", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  const ids = Array.from({ length: 60 }, (_, i) => server.addText(ann, `m${i + 1}`));
  const history = await open(server, "501", { at: ids.at(-1) });
  assert.equal(texts(history).at(-1), "m60");
  if (history.hasNewer) await history.newer();
  assert.equal(history.hasNewer, false);
});

test("a message that was deleted opens the place where it was, and says so", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  const ids = Array.from({ length: 60 }, (_, i) => server.addText(ann, `m${i + 1}`));
  delete server.chat(ann).messages[ids[29]];
  const history = await open(server, "501", { at: ids[29] });
  assert.equal(history.has(ids[29]), false);
  assert.ok(texts(history).includes("m29") && texts(history).includes("m31"));
});

test("a new message is added at the end, once, and only if the end is loaded", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  const ids = Array.from({ length: 200 }, (_, i) => server.addText(ann, `m${i + 1}`));
  const atEnd = await open(server, "501"), inside = await open(server, "501", { at: ids[50] });
  const message = { id: 999, message: "new", date: 1 };
  for (const history of [atEnd, inside]) { history.add(message); history.add(message); }
  assert.equal(texts(atEnd).filter((x) => x === "new").length, 1);
  assert.equal(texts(inside).includes("new"), false, "it would stand next to much older messages");
});

test("sent text arrives exactly as typed", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  server.addText(ann, "hi");
  const history = await open(server, "501");
  await history.send("use **two** stars and __this__");
  assert.equal(server.messagesOf(ann).at(-1).text, "use **two** stars and __this__");
  assert.equal(texts(history).at(-1), "use **two** stars and __this__");
});

// ---------------------------------------------------------------- rows

const message = (id, extra = {}) => ({ id, message: `m${id}`, date: Date.UTC(2026, 11, 28, 9, id) / 1000, ...extra });
const now = new Date(Date.UTC(2026, 11, 28, 12));

test("messages of one album share a row, and every day has a heading", () => {
  const yesterday = Date.UTC(2026, 11, 27, 9) / 1000;
  const rows = rowsOf([message(1, { date: yesterday }), message(2, { groupedId: 7n }), message(3, { groupedId: 7n }), message(4, { groupedId: 8n }), message(5)], now);
  assert.deepEqual(rows.map((r) => (r.kind === "day" ? r.text : r.messages.map((m) => m.id).join("+"))), ["Yesterday", "1", "Today", "2+3", "4", "5"]);
});

test("service messages are told in words", () => {
  const joined = new Api.MessageService({ id: 1, date: message(1).date, action: new Api.MessageActionChatJoinedByLink({ inviterId: BigInt(1) }), peerId: new Api.PeerChat({ chatId: BigInt(1) }) });
  const [, row] = rowsOf([joined], now);
  assert.deepEqual([row.kind, row.text], ["event", "Somebody joined with an invite link"]);
  joined.action = { className: "MessageActionSomethingNew" };
  assert.equal(rowsOf([joined], now)[1].text, "Service message");
});

test("the last message is summed up in one line", () => {
  const media = (className, extra) => ({ id: 1, message: "", media: { className, ...extra } });
  assert.equal(summaryOf({ message: "two\nlines" }), "two lines");
  assert.equal(summaryOf({ message: "#TelegramDriveDatabase\nThis message stores your Telegram Drive database. Do not delete it." }), "The list of your drive's files");
  assert.equal(summaryOf(media("MessageMediaPoll")), "Poll");
  assert.equal(summaryOf(media("MessageMediaGeo")), "Location");
  assert.equal(summaryOf(media("MessageMediaUnknown")), "Message");
  assert.equal(summaryOf(null), "");
});

// ---------------------------------------------------------------- search and links

test("a search finds files in all chats and names the chat each one is in", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  server.addFile(ann, { name: "holiday plan.pdf", mimeType: "application/pdf", bytes });
  server.addFile(server.addChannel({ title: "Team" }), { name: "plan B.docx", bytes });
  const { files, chats } = await searchTelegram(await connected(server), "plan");
  assert.deepEqual(files.map(({ media, chat }) => [media.name, chat.title]), [["plan B.docx", "Team"], ["holiday plan.pdf", "Ann"]]);
  assert.deepEqual(chats, []);
});

test("a search also finds chats that aren't in the list", async () => {
  const server = new FakeTelegram();
  server.addChannel({ id: 1234567801, title: "Photography daily", username: "photodaily", member: false });
  const { chats } = await searchTelegram(await connected(server), "photo");
  assert.deepEqual(chats.map((c) => c.title), ["Photography daily"]);
});

test("a link opens public chats by name and private ones by number", async () => {
  const server = new FakeTelegram();
  server.addUser({ id: 501, firstName: "Ann", username: "ann_lee" });
  server.addText(server.addChannel({ title: "Private" }), "x");
  const client = await connected(server);
  assert.equal((await chatFromLink(client, parseTgLink("t.me/ann_lee"))).title, "Ann");
  assert.equal((await chatFromLink(client, parseTgLink("t.me/c/1234567890/1"))).title, "Private");
});

test("a link to a chat that isn't there explains why", async () => {
  const client = await connected(new FakeTelegram());
  await assert.rejects(chatFromLink(client, parseTgLink("t.me/nobody_here")), /no chat with the name @nobody_here/);
  await assert.rejects(chatFromLink(client, parseTgLink("t.me/c/1999999999/1")), /not a member/);
});

test("a file is sent to a chat as it is, without the drive's caption or sender", async () => {
  const server = new FakeTelegram();
  const ann = server.addUser({ id: 501, firstName: "Ann" });
  server.addText(ann, "hi");
  const id = server.addFile("me", { name: "a.pdf", bytes, caption: "🗂 TG-Drive | private/a.pdf" });
  const client = await connected(server);
  const list = new ChatList(client);
  await list.more();
  await forwardFile(client, "me", id, list.chats.find((c) => c.title === "Ann"));
  const sent = server.messagesOf(ann).at(-1);
  assert.equal(server.state.files[sent.documentId].name, "a.pdf");
  assert.deepEqual([sent.text, sent.forwarded], ["", false]);
});

test("new messages arrive by themselves, with the chat they belong to", async () => {
  const server = new FakeTelegram();
  const ana = server.addUser({ id: 42, firstName: "Ana" }), channel = server.addChannel({ title: "News" });
  const client = await connected(server);
  const heard = [];
  const stop = listenForMessages(client, () => null, (chat, message) => heard.push([chat.id, chat.title, message.message]));
  server.receive(ana, "hello", { fromUserId: 42 });
  server.receive(channel, "big news");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(heard.sort(), [["42", "Ana", "hello"], [channel, "News", "big news"]].sort());
  stop();
  server.receive(ana, "still there?", { fromUserId: 42 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(heard.length, 2);
});

test("a short update names no chat, so the one from the list is used", async () => {
  const server = new FakeTelegram();
  const ana = server.addUser({ id: 42, firstName: "Ana" });
  server.addText(ana, "before");
  const client = await connected(server);
  await client.getMe();
  const list = new ChatList(client);
  await list.more();
  const requests = server.requests.length, heard = [];
  listenForMessages(client, (id) => list.chats.find((c) => c.id === id), (chat, message) => heard.push([chat, message.message]));
  client.hear(new Api.UpdateShortMessage({ id: 90, userId: bigInt(42), message: "short", pts: 1, ptsCount: 1, date: 5 }));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(heard, [[list.chats[0], "short"]]);
  assert.equal(server.requests.length, requests, "nothing had to be asked");
});

test("a message from a chat that nobody can identify is ignored", async () => {
  const client = await connected(new FakeTelegram());
  const heard = [];
  listenForMessages(client, () => null, (chat) => heard.push(chat));
  client.hear(new Api.UpdateShortMessage({ id: 90, userId: bigInt(43), message: "who?", pts: 1, ptsCount: 1, date: 5 }));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(heard, []);
});

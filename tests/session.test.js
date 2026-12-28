import test from "node:test";
import assert from "node:assert/strict";
import { UpdateConnectionState } from "telegram/network/index.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";
import { MemoryStorage } from "./support/memory-storage.js";
import { isSessionLost } from "../js/retry.js";
import { PhoneLogin, connect, forgetLogin, loadLogin, openStorage, parseCredentials, parsePhone, readCredentials, saveLogin, reach, signInBot, signOut, watchConnection } from "../js/session.js";

const CREDENTIALS = { apiId: 1234, apiHash: "0123456789abcdef0123456789abcdef" };

function start(setUp = () => {}, options) {
  const server = new FakeTelegram(options);
  setUp(server);
  return { server, client: createFakeClient(server) };
}

async function phoneLogin(setUp) {
  const { server, client } = start(setUp);
  await client.connect();
  return { server, client, login: new PhoneLogin(client, CREDENTIALS) };
}

// ---------------------------------------------------------------- what people type

test("API ID and hash are checked before anything is sent", () => {
  assert.deepEqual(parseCredentials(" 1234567 ", " 0123456789ABCDEF0123456789abcdef "), { apiId: 1234567, apiHash: "0123456789abcdef0123456789abcdef" });
  assert.throws(() => parseCredentials("", ""), /API ID/);
  assert.throws(() => parseCredentials("0123456789abcdef0123456789abcdef", "1234567"), /API ID is a number/);
  assert.throws(() => parseCredentials("1234567", "too short"), /API hash/);
});

test("phone numbers may be written in any usual way", () => {
  assert.equal(parsePhone(" +1 (555) 000-11 11 "), "+15550001111");
  assert.equal(parsePhone("0091 98765 43210"), "+919876543210", "00 is the same as +");
  assert.throws(() => parsePhone("12345"), /country code/);
});

test("credentials built into the page win over the ones in the browser", () => {
  const storage = new MemoryStorage({ tgDriveApiId: "5", tgDriveApiHash: "h" });
  assert.deepEqual(readCredentials(storage), { apiId: 5, apiHash: "h", isBuiltIn: false });
  assert.deepEqual(readCredentials(storage, { VITE_TELEGRAM_API_ID: "7", VITE_TELEGRAM_API_HASH: "x" }), { apiId: 7, apiHash: "x", isBuiltIn: true });
  assert.deepEqual(readCredentials(new MemoryStorage()), { apiId: null, apiHash: null, isBuiltIn: false });
});

// ---------------------------------------------------------------- phone login

test("the code from the Telegram app logs in", async () => {
  const { client, login } = await phoneLogin();
  const sent = await login.sendCode("+15550001111");
  assert.equal(sent.length, 5);
  assert.match(sent.text, /Telegram app/);
  assert.deepEqual(await login.submitCode("12345"), { needsPassword: false });
  assert.equal((await connect(client)).name, "Test User");
});

test("a wrong code can be corrected, and spaces in it don't matter", async () => {
  const { login } = await phoneLogin();
  await login.sendCode("+15550001111");
  await assert.rejects(login.submitCode("99999"), { errorMessage: "PHONE_CODE_INVALID" });
  assert.deepEqual(await login.submitCode(" 123 45 "), { needsPassword: false });
});

test("two-step verification shows the hint and checks the password", async () => {
  const { client, login } = await phoneLogin((s) => { s.state.password = "correct horse"; s.state.passwordHint = "an animal"; });
  await login.sendCode("+15550001111");
  assert.deepEqual(await login.submitCode("12345"), { needsPassword: true, hint: "an animal" });
  await assert.rejects(login.submitPassword("wrong horse"), { errorMessage: "PASSWORD_HASH_INVALID" });
  await login.submitPassword("correct horse");
  assert.equal((await connect(client)).id, "7000001");
});

test("a code that Telegram mails is sent back as an e-mail code", async () => {
  const { login } = await phoneLogin((s) => { s.state.codeType = "EmailCode"; });
  assert.match((await login.sendCode("+15550001111")).text, /t\*\*\*@example\.com/);
  assert.deepEqual(await login.submitCode("12345"), { needsPassword: false });
});

test("an account that must add a login e-mail first is told so", async () => {
  const { login } = await phoneLogin((s) => { s.state.codeType = "SetUpEmailRequired"; });
  await assert.rejects(login.sendCode("+15550001111"), /e-mail address.*Telegram app/);
});

test("the code can be sent another way", async () => {
  const { login } = await phoneLogin();
  assert.equal((await login.sendCode("+15550001111")).canResend, true);
  assert.match((await login.resend()).text, /SMS/);
  assert.deepEqual(await login.submitCode("12345"), { needsPassword: false });
});

test("Telegram may ask to start over once", async () => {
  const { server, login } = await phoneLogin((s) => s.failNext("auth.SendCode", "AUTH_RESTART", { code: 500 }));
  await login.sendCode("+15550001111");
  assert.equal(server.count("auth.SendCode"), 2);
});

test("a login step gives up when no answer comes", async () => {
  const { server, client } = await phoneLogin();
  server.stall(1);
  const login = new PhoneLogin(client, CREDENTIALS, { timeout: 20 });
  await assert.rejects(login.sendCode("+15550001111"), /connection/);
});

test("a number without an account is told so", async () => {
  const { server, login } = await phoneLogin();
  await login.sendCode("+15550001111");
  server.state.noAccount = true;
  await assert.rejects(login.submitCode("12345"), { errorMessage: "PHONE_NUMBER_UNOCCUPIED" });
});

// ---------------------------------------------------------------- connection

test("connecting returns the account", async () => {
  const { client } = start(undefined, { me: { premium: true } });
  assert.deepEqual(await connect(client), { id: "7000001", name: "Test User", phone: "+15550001111", isBot: false, isPremium: true });
  const bot = start(undefined, { me: { bot: true, lastName: "", username: "drive_bot" } });
  assert.deepEqual(await connect(bot.client), { id: "7000001", name: "Test", phone: "@drive_bot", isBot: true, isPremium: false });
});

test("a session that was ended elsewhere is recognised, a dead network is not mistaken for it", async () => {
  const { server, client } = start();
  server.authorized = false;
  await assert.rejects(connect(client), (error) => isSessionLost(error));
  server.authorized = true;
  server.stall(1);
  await assert.rejects(connect(client, { timeout: 20 }), (error) => !isSessionLost(error) && /connection/.test(error.message));
});

test("a login that is ended on another device is noticed at the next request, and told once", async () => {
  const { server, client } = start(), states = [];
  await connect(client);
  watchConnection(client, (state) => states.push(state));
  server.authorized = false;
  await Promise.all([1, 2, 3].map(() => assert.rejects(client.getMessages("me", { limit: 1 }), isSessionLost)));
  await assert.rejects(client.getMessages("me", { limit: 1 }), isSessionLost);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(states, ["expired"]);
});

test("one refusal, for example by a data centre that only has files, doesn't end the login", async () => {
  const { server, client } = start(), states = [];
  await connect(client);
  watchConnection(client, (state) => states.push(state));
  server.failNext("messages.GetHistory", "AUTH_KEY_UNREGISTERED", { code: 401 });
  await assert.rejects(client.getMessages("me", { limit: 1 }), isSessionLost);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(states, []);
  assert.equal((await client.getMessages("me", { limit: 1 })).length, 0);
});

test("a bot logs in with its token only", async () => {
  const { client } = start();
  await client.connect();
  await assert.rejects(signInBot(client, CREDENTIALS, "nonsense"), /BotFather/);
  await signInBot(client, CREDENTIALS, "123456789:AAExampleTokenExampleTokenExample12");
  assert.equal((await connect(client)).isBot, true);
});

test("logging out ends the session at Telegram", async () => {
  const { server, client } = start();
  await client.connect();
  await signOut(client);
  assert.equal(server.authorized, false);
  assert.equal(client._destroyed, true);
});

test("logging out also works without a connection", async () => {
  const { server, client } = start();
  await client.connect();
  server.stall(1);
  await signOut(client, { timeout: 20 });
  assert.equal(client._destroyed, true);
});

// ---------------------------------------------------------------- storage chat

const open = async (setUp, options, me) => {
  const { server, client } = start(setUp, { me });
  await client.connect();
  return { server, client, storage: await openStorage(client, { isBot: Boolean(me?.bot), ...options }) };
};

test("without a channel the files are in Saved Messages", async () => {
  const { storage } = await open(undefined, { channel: "" });
  assert.deepEqual(storage, { peer: "me", chat: "me", title: "Saved Messages", access: null, canPost: true, warnings: [] });
});

test("a channel is found by its number, even if it isn't among the latest 100 chats", async () => {
  const { storage, client } = await open((s) => {
    s.addText(s.addChannel({ title: "Vault" }), "old");
    for (let i = 1; i <= 120; i++) s.addText(s.addUser({ id: 100 + i, firstName: `Friend ${i}` }), "hi");
  }, { channel: "-1001234567890" });
  assert.equal(storage.title, "Vault");
  assert.equal(storage.chat, "-1001234567890");
  await client.sendMessage(storage.peer, { message: "works" });
});

test("the next start needs no search", async () => {
  const setUp = (s) => s.addText(s.addChannel(), "x");
  const { storage } = await open(setUp, { channel: "1234567890" });
  const again = await open(setUp, { channel: storage.chat, access: storage.access });
  assert.equal(again.storage.title, "Storage");
  assert.equal(again.server.count("messages.GetDialogs"), 0);
});

test("a remembered channel is searched again if its access code no longer works", async () => {
  const { storage } = await open((s) => s.addText(s.addChannel(), "x"), { channel: "-1001234567890", access: "1" });
  assert.equal(storage.title, "Storage");
});

test("a channel is found by its username or link, and remembered by its number", async () => {
  for (const channel of ["@my_vault", "https://t.me/my_vault"]) {
    const { storage } = await open((s) => s.addChannel({ username: "my_vault" }), { channel });
    assert.equal(storage.chat, "-1001234567890");
    assert.match(storage.warnings.join(), /public/);
  }
});

test("a person or a bot can't be the storage", async () => {
  const people = (s) => s.addUser({ id: 55, firstName: "Alice", username: "alice_smith" });
  await assert.rejects(open(people, { channel: "@alice_smith" }), /belongs to a person or a bot/);
  await assert.rejects(open(people, { channel: "@nobody_here" }), /no channel/i);
});

test("a channel this account can't see is explained", async () => {
  await assert.rejects(open(undefined, { channel: "-1009999999999" }), /can't find/);
  await assert.rejects(open((s) => s.addChannel({ member: false }), { channel: "-1001234567890" }, { bot: true }), /add the bot/i);
});

test("missing rights are found before the first upload", async () => {
  const reader = await open((s) => s.addText(s.addChannel({ creator: false }), "x"), { channel: "-1001234567890" });
  assert.equal(reader.storage.canPost, false);
  assert.match(reader.storage.warnings.join(), /only look/, "says why there is no upload button");
  const writer = await open((s) => s.addText(s.addChannel({ creator: false, adminRights: { postMessages: true } }), "x"), { channel: "-1001234567890" });
  assert.equal(writer.storage.canPost, true);
  assert.match(writer.storage.warnings.join(), /edit and delete/);
  const admin = await open((s) => s.addText(s.addChannel({ creator: false, adminRights: { postMessages: true, editMessages: true, deleteMessages: true } }), "x"), { channel: "-1001234567890" });
  assert.deepEqual(admin.storage.warnings, []);
});

test("in groups every member may post, unless it was forbidden", async () => {
  const group = (rights) => open((s) => s.addText(s.addChannel({ megagroup: true, creator: false, ...rights }), "x"), { channel: "-1001234567890" });
  assert.equal((await group({})).storage.canPost, true);
  assert.equal((await group({ defaultBannedRights: { sendDocs: true } })).storage.canPost, false);
  assert.equal((await group({ bannedRights: { sendMessages: true } })).storage.canPost, false);
  assert.equal((await group({ defaultBannedRights: { sendMessages: true }, adminRights: { deleteMessages: true, pinMessages: true } })).storage.canPost, true);
});

test("small groups of the old kind keep working", async () => {
  const { storage, client } = await open((s) => s.addBasicGroup({ id: 4567 }), { channel: "-4567" });
  assert.deepEqual([storage.chat, storage.title, storage.canPost], ["-4567", "Family", true]);
  await client.sendMessage(storage.peer, { message: "works" });
});

test("a bot always needs a channel, and finds it by number", async () => {
  await assert.rejects(open(undefined, { channel: " " }, { bot: true }), /bot needs a channel/i);
  const { storage } = await open((s) => s.addChannel({ title: "Vault" }), { channel: "-1001234567890" }, { bot: true });
  assert.equal(storage.title, "Vault");
});

// ---------------------------------------------------------------- what stays in the browser

test("a saved login comes back as it was, and logging out leaves nothing private", () => {
  const storage = new MemoryStorage({ tgDriveBotToken: "from an old version", tgDriveTheme: "dark", tgDriveApiId: "5", "tgDriveIndex:1:me": "{}" });
  assert.equal(loadLogin(storage), null);
  saveLogin(storage, { session: "s", isBot: true, channel: "-1001", access: "77" });
  assert.deepEqual(loadLogin(storage), { session: "s", isBot: true, channel: "-1001", access: "77" });
  assert.equal(storage.getItem("tgDriveBotToken"), null, "the token isn't needed after the login");
  saveLogin(storage, { session: "s", isBot: false, channel: null, access: null });
  assert.deepEqual(loadLogin(storage), { session: "s", isBot: false, channel: null, access: null });
  forgetLogin(storage);
  assert.deepEqual(storage.keys().sort(), ["tgDriveApiId", "tgDriveTheme"]);
});

test("a chat with a cleared history doesn't keep the storage channel from being found", async () => {
  const server = new FakeTelegram();
  server.addText(server.addUser({ id: 502, firstName: "Bob" }), "cleared");
  server.addText(server.addChannel({ title: "Storage" }), "x");
  server.withoutTopMessage = "502";
  const client = createFakeClient(server);
  await client.connect();
  assert.equal((await openStorage(client, { channel: "-1001234567890" })).title, "Storage");
});

test("the page hears when the connection breaks, comes back, or isn't accepted any more", async () => {
  const client = createFakeClient(new FakeTelegram());
  await connect(client);
  const states = [];
  watchConnection(client, (state) => states.push(state));
  for (const state of [-1, 1, 0]) {
    client.hear(new UpdateConnectionState(state));
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.deepEqual(states, ["offline", "online", "expired"]);
});

test("reaching Telegram has a time limit", async () => {
  const { client } = start();
  client.connect = () => new Promise(() => {});
  await assert.rejects(reach(client, { timeout: 10 }), /timed out/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { choicesFor, messageLink } from "../js/choices.js";

const file = (extra = {}) => ({ id: "f", name: "a.txt", type: "text", size: 5, messageId: 7, starred: false, trashed: false, ...extra });
const folder = (extra = {}) => ({ id: "d", name: "work", parentId: "root", ...extra });
const drive = { isBot: false, canPost: true, hasMessageLinks: true };
const names = (items, context) => choicesFor(items, { ...drive, ...context }).filter((c) => c !== "line").map((c) => c.name);

test("everything that can be done with one file", () => {
  assert.deepEqual(names([file()]), ["open", "download", "send", "copyLink", "copyMessageLink", "rename", "move", "duplicate", "star", "details", "trash"]);
});

test("a starred file offers to remove the star", () => {
  assert.equal(names([file({ starred: true })]).includes("unstar"), true);
  assert.equal(names([file({ starred: true })]).includes("star"), false);
});

test("without a message there is nothing to send or to link to", () => {
  const all = names([file({ size: 0, messageId: null })]);
  assert.deepEqual([all.includes("send"), all.includes("copyMessageLink"), all.includes("download")], [false, false, true]);
});

test("Saved Messages have no links, and bots can't see any chats", () => {
  assert.equal(names([file()], { hasMessageLinks: false }).includes("copyMessageLink"), false);
  assert.equal(names([file()], { isBot: true }).includes("send"), false);
});

test("everything that can be done with one folder", () => {
  assert.deepEqual(names([folder()]), ["open", "download", "rename", "colour", "move", "details", "trash"]);
});

test("several items share fewer choices", () => {
  assert.deepEqual(names([file(), folder()]), ["download", "move", "trash"]);
  assert.deepEqual(names([file(), file({ id: "g" })]), ["download", "move", "star", "trash"]);
  assert.deepEqual(names([file({ starred: true }), file({ id: "g" })]), ["download", "move", "star", "trash"], "one without a star is enough");
  assert.deepEqual(names([file({ starred: true }), file({ id: "g", starred: true })]), ["download", "move", "unstar", "trash"]);
});

test("in the trash an item can only come back or go for good", () => {
  assert.deepEqual(names([file({ trashed: true })]), ["restore", "deleteForever"]);
  assert.deepEqual(names([folder({ trashed: true }), file({ trashed: true })]), ["restore", "deleteForever"]);
});

test("files of the storage chat can be added to the drive", () => {
  const remote = (extra) => file({ isRemote: true, ...extra });
  assert.deepEqual(names([remote()]), ["open", "download", "import", "send", "copyMessageLink", "details", "deleteFromTelegram"]);
  assert.deepEqual(names([remote({ isListed: true })]), ["open", "download", "send", "copyMessageLink", "details", "deleteFromTelegram"]);
  assert.deepEqual(names([remote({ isListed: true }), remote()]), ["download", "import", "deleteFromTelegram"]);
});

test("without the right to post nothing in the drive can be changed", () => {
  assert.deepEqual(names([file()], { canPost: false }), ["open", "download", "send", "copyLink", "copyMessageLink", "details"]);
  assert.deepEqual(names([folder()], { canPost: false }), ["open", "download", "details"]);
  assert.deepEqual(names([file({ trashed: true })], { canPost: false }), []);
  assert.deepEqual(names([file({ isRemote: true })], { canPost: false }), ["open", "download", "send", "copyMessageLink", "details"]);
});

test("nothing selected gives no choices", () => {
  assert.deepEqual(choicesFor([], drive), []);
});

test("lines separate groups and never stand at the edge or in pairs", () => {
  for (const items of [[file()], [folder()], [file(), folder()], [file({ trashed: true })], [file({ isRemote: true })]]) {
    for (const canPost of [true, false]) {
      const choices = choicesFor(items, { ...drive, canPost });
      assert.notEqual(choices[0], "line");
      assert.notEqual(choices.at(-1), "line");
      assert.equal(choices.some((c, i) => c === "line" && choices[i + 1] === "line"), false);
    }
  }
});

test("only what destroys something for good is marked as dangerous", () => {
  const dangerous = (items) => choicesFor(items, drive).filter((c) => c.isDangerous).map((c) => c.name);
  assert.deepEqual(dangerous([file()]), []);
  assert.deepEqual(dangerous([file({ trashed: true })]), ["deleteForever"]);
  assert.deepEqual(dangerous([file({ isRemote: true })]), ["deleteFromTelegram"]);
});

test("links to messages follow Telegram's rules", () => {
  assert.equal(messageLink({ chat: "-1001234567890", peer: { username: "files" } }, 7), "https://t.me/files/7");
  assert.equal(messageLink({ chat: "-1001234567890", peer: {} }, 7), "https://t.me/c/1234567890/7");
  assert.equal(messageLink({ chat: "me", peer: "me" }, 7), null);
  assert.equal(messageLink({ chat: "-4567", peer: {} }, 7), null, "small groups have no links");
  assert.equal(messageLink({ chat: "-1001234567890", peer: {} }, null), null);
});

test("where files of many folders are shown, one of them can be found in its own folder", () => {
  assert.equal(names([file()], { isAcross: true }).includes("locate"), true);
  assert.equal(names([folder()], { isAcross: true }).includes("locate"), true);
  assert.equal(names([file(), folder()], { isAcross: true }).includes("locate"), false);
  assert.equal(names([file({ trashed: true })], { isAcross: true }).includes("locate"), false);
  assert.equal(names([file({ isRemote: true })], { isAcross: true }).includes("locate"), false);
});

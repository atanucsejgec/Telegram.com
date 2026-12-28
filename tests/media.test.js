import test from "node:test";
import assert from "node:assert/strict";
import { mediaOf, thumbOf } from "../js/media.js";
import { extensionFor } from "../js/helpers.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";

async function messageWith(file) {
  const server = new FakeTelegram();
  const id = server.addFile("me", file);
  const client = createFakeClient(server);
  await client.connect();
  return (await client.getMessages("me", { ids: [id] }))[0];
}
const picture = (type, w, h, length = 10) => ({ type, w, h, bytes: new Uint8Array(length).fill(w % 251) });

test("a document gives its name, size, type and date", async () => {
  const media = mediaOf(await messageWith({ name: "Plan.pdf", mimeType: "application/pdf", bytes: new Uint8Array(1234) }));
  assert.deepEqual([media.name, media.size, media.mimeType, media.type, media.isPhoto], ["Plan.pdf", 1234, "application/pdf", "pdf", false]);
  assert.match(media.date, /^\d{4}-\d\d-\d\dT/);
});

test("a wrong or missing MIME type is corrected from the name", async () => {
  const media = mediaOf(await messageWith({ name: "movie.mkv", mimeType: "application/octet-stream", bytes: new Uint8Array(5) }));
  assert.deepEqual([media.mimeType, media.type], ["video/x-matroska", "video"]);
});

test("a photo gives the size of its largest version", async () => {
  const message = await messageWith({ photo: true, name: "", bytes: new Uint8Array(5000), thumbs: [picture("m", 320, 240, 100)], attributes: { w: 1280, h: 960 } });
  const media = mediaOf(message);
  assert.deepEqual([media.name, media.size, media.type, media.isPhoto, media.width, media.height], [`photo_${message.id}.jpg`, 5000, "image", true, 1280, 960]);
});

test("a file without a name gets one with a fitting extension", async () => {
  const message = await messageWith({ name: "", mimeType: "video/mp4", bytes: new Uint8Array(5), attributes: { duration: 12 } });
  const media = mediaOf(message);
  assert.equal(media.name, `video_${message.id}.mp4`);
  assert.equal(media.duration, 12);
});

test("messages without a file give null", async () => {
  const server = new FakeTelegram();
  const client = createFakeClient(server);
  await client.connect();
  const [message] = await client.getMessages("me", { ids: [server.addText("me", "hi")] });
  assert.equal(mediaOf(message), null);
  assert.equal(mediaOf(undefined), null);
});

test("extensionFor knows the usual types", () => {
  assert.deepEqual(["image/jpeg", "audio/ogg", "video/mp4", "application/x-unknown", ""].map(extensionFor), ["jpg", "ogg", "mp4", "bin", "bin"]);
});

test("thumbOf picks the smallest picture that is sharp enough", async () => {
  const thumbs = [picture("s", 100, 75), picture("m", 320, 240), picture("x", 800, 600)];
  assert.equal(thumbOf(await messageWith({ photo: true, bytes: new Uint8Array(9000), thumbs })).type, "m");
  assert.equal(thumbOf(await messageWith({ name: "a.mp4", bytes: new Uint8Array(9), thumbs: [picture("s", 100, 75)] })).type, "s");
  assert.equal(thumbOf(await messageWith({ name: "a.mp4", bytes: new Uint8Array(9) })), null);
  assert.equal(thumbOf(await messageWith({ name: "a.mp4", bytes: new Uint8Array(9), thumbs: [{ stripped: true, bytes: [1, 2, 3] }] })), null, "the tiny inline picture is no thumbnail");
});

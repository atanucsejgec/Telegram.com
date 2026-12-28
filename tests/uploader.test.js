import test from "node:test";
import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { sendDocument, captionFor, maxFileSize } from "../js/uploader.js";
import { Gate } from "../js/transport.js";
import { FakeTelegram, createFakeClient } from "./support/fake-telegram.js";

const MB = 1024 * 1024;
const noise = (size) => randomFillSync(new Uint8Array(size));

async function setup(options) {
  const server = new FakeTelegram(options);
  const client = createFakeClient(server);
  await client.connect();
  return { server, client };
}

/** The one file stored in Saved Messages. */
function storedFile(server) {
  const messages = server.messagesOf("me");
  assert.equal(messages.length, 1);
  return { message: messages[0], file: server.state.files[messages[0].documentId] };
}

test("files of every size arrive complete, also at and above 20 MB", async (t) => {
  for (const size of [1, 512 * 1024, 512 * 1024 + 1, 10 * MB, 10 * MB + 1, 20 * MB - 1, 20 * MB, 45 * MB + 12345]) {
    await t.test(`${size} bytes`, async () => {
      const { server, client } = await setup();
      const bytes = noise(size);
      const id = await sendDocument(client, "me", new File([bytes], "data.bin"), { name: "data.bin", mimeType: "application/octet-stream", caption: "c" });
      const { message, file } = storedFile(server);
      assert.equal(message.id, id);
      assert.equal(Buffer.compare(file.bytes, bytes), 0);
    });
  }
});

test("a file is read in small pieces and never as a whole", async () => {
  class Watched extends File {
    arrayBuffer() { throw new Error("the whole file was read into memory"); }
  }
  const { server, client } = await setup();
  await sendDocument(client, "me", new Watched([noise(30 * MB)], "big.iso"), { name: "big.iso", mimeType: "", caption: "" });
  assert.equal(storedFile(server).file.bytes.length, 30 * MB);
  assert.ok(server.maxInFlight <= 6, `${server.maxInFlight} pieces at once`);
});

test("several uploads together respect one limit", async () => {
  const { server, client } = await setup();
  server.latency = 1;
  await Promise.all([1, 2, 3, 4].map((n) => sendDocument(client, "me", new File([noise(6 * MB)], `${n}`), { name: `${n}`, mimeType: "", caption: "" })));
  assert.equal(server.messagesOf("me").length, 4);
  assert.ok(server.maxInFlight <= 6 + 4, `${server.maxInFlight} requests at once`);
});

test("name, MIME type and caption arrive exactly as given", async () => {
  const { server, client } = await setup();
  const name = "my__cool__file **v2** `x`.mkv";
  await sendDocument(client, "me", new File(["x"], name), { name, mimeType: "video/x-matroska", caption: captionFor(`dir_a/${name}`) });
  const { message, file } = storedFile(server);
  assert.equal(message.text, `🗂 TG-Drive | dir_a/${name}`);
  assert.equal(file.name, name);
  assert.equal(file.mimeType, "video/x-matroska");
});

test("images may get a thumbnail from Telegram, everything else stays a plain file", async () => {
  const { server, client } = await setup();
  const forced = async (name, mimeType) => {
    await sendDocument(client, "me", new File(["x"], name), { name, mimeType, caption: "" });
    return Boolean(server.calls.at(-1).request.media.forceFile);
  };
  assert.equal(await forced("a.png", "image/png"), false);
  assert.equal(await forced("a.mp4", "video/mp4"), true);
  assert.equal(await forced("a.gif", "image/gif"), true, "a GIF would be turned into a video");
});

test("a very long path is shortened to what Telegram accepts and keeps the file name", async () => {
  const { server, client } = await setup();
  const caption = captionFor(`${"very long folder/".repeat(100)}report.pdf`);
  assert.ok(caption.length <= 1024);
  assert.ok(caption.startsWith("🗂 TG-Drive | "));
  assert.ok(caption.endsWith("report.pdf"));
  await sendDocument(client, "me", new File(["x"], "report.pdf"), { name: "report.pdf", mimeType: "application/pdf", caption });
  assert.equal(storedFile(server).message.text, caption);
});

test("empty and too large files are refused before anything is sent", async () => {
  const { server, client } = await setup();
  await assert.rejects(sendDocument(client, "me", new File([], "a.txt"), { name: "a.txt" }), /empty/i);
  const huge = { size: maxFileSize(false) + 1, slice() { throw new Error("must not be read"); } };
  await assert.rejects(sendDocument(client, "me", huge, { name: "a.iso" }), /2 GB/);
  await assert.rejects(sendDocument(client, "me", { ...huge, size: maxFileSize(true) + 1 }, { name: "a.iso", premium: true }), /4 GB/);
  assert.deepEqual(server.requests, []);
});

test("the size limit is the number of pieces Telegram takes", () => {
  assert.equal(maxFileSize(false), 2_097_152_000);
  assert.equal(maxFileSize(true), 4_194_304_000);
});

test("progress grows to exactly the file size", async () => {
  const { client } = await setup();
  const seen = [];
  await sendDocument(client, "me", new File([noise(3 * MB + 7)], "a"), { name: "a", mimeType: "", caption: "", onProgress: (sent) => seen.push(sent) });
  assert.equal(seen.at(-1), 3 * MB + 7);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
});

test("a piece that fails is sent again", async () => {
  const { server, client } = await setup();
  server.failNext("upload.SaveBigFilePart", new Error("Connection closed"));
  const bytes = noise(12 * MB);
  await sendDocument(client, "me", new File([bytes], "a"), { name: "a", mimeType: "", caption: "" });
  assert.equal(Buffer.compare(storedFile(server).file.bytes, bytes), 0);
});

test("a rate limit pauses the upload, tells the user and does not fail it", async () => {
  const { server, client } = await setup();
  client.floodSleepThreshold = -1; // GramJS hides short waits; act as for a long one
  server.failNext("upload.SaveFilePart", "FLOOD_WAIT_0", { code: 420 });
  const waits = [];
  await sendDocument(client, "me", new File(["abc"], "a"), { name: "a", mimeType: "", caption: "", onWait: (s) => waits.push(s) });
  assert.deepEqual(waits, [0]);
  assert.equal(storedFile(server).file.bytes.length, 3);
});

test("a refused piece fails the upload and stops the remaining ones", async () => {
  const { server, client } = await setup();
  server.latency = 1;
  server.failNext("upload.SaveBigFilePart", "FILE_PART_INVALID");
  await assert.rejects(sendDocument(client, "me", new File([noise(40 * MB)], "a"), { name: "a" }), (e) => e.errorMessage === "FILE_PART_INVALID");
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(server.count("upload.SaveBigFilePart") <= 12, `${server.count("upload.SaveBigFilePart")} of 80 pieces were sent`);
  assert.equal(server.messagesOf("me").length, 0);
});

test("cancelling stops the traffic and leaves no message", async () => {
  const { server, client } = await setup();
  server.latency = 2;
  const controller = new AbortController();
  const upload = sendDocument(client, "me", new File([noise(40 * MB)], "a"), {
    name: "a", signal: controller.signal, onProgress: (sent) => { if (sent >= 2 * MB) controller.abort(); },
  });
  await assert.rejects(upload, { name: "AbortError" });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(server.count("upload.SaveBigFilePart") <= 16, `${server.count("upload.SaveBigFilePart")} of 80 pieces were sent`);
  assert.equal(server.messagesOf("me").length, 0);
});

test("cancelling while the message is being sent removes that message again", async () => {
  const { server, client } = await setup();
  const controller = new AbortController();
  server.latency = (name) => { if (name === "messages.SendMedia") controller.abort(); return 1; };
  await assert.rejects(sendDocument(client, "me", new File(["x"], "a"), { name: "a", signal: controller.signal }), { name: "AbortError" });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(server.count("messages.SendMedia"), 1);
  assert.equal(server.messagesOf("me").length, 0);
});

test("when only the answer is lost, the file is not sent twice", async () => {
  const { server, client } = await setup();
  server.addText("me", "something else");
  server.failNext("messages.SendMedia", new Error("Connection closed"), { afterwards: true });
  const id = await sendDocument(client, "me", new File(["hello"], "once.txt"), { name: "once.txt", mimeType: "text/plain", caption: "c" });
  const files = server.messagesOf("me").filter((m) => m.documentId);
  assert.equal(files.length, 1);
  assert.equal(files[0].id, id);
});

test("uploading to a channel works the same way", async () => {
  const { server, client } = await setup();
  const key = server.addChannel({ username: "my_vault" });
  const channel = await client.getEntity("my_vault");
  const id = await sendDocument(client, channel, new File(["hello"], "a.txt"), { name: "a.txt", mimeType: "text/plain", caption: "c" });
  assert.equal(server.messagesOf(key).at(-1).id, id);
});

test("a paused upload sends nothing until it is resumed", async () => {
  const { server, client } = await setup();
  const gate = new Gate(), bytes = noise(4 * MB);
  gate.close();
  const upload = sendDocument(client, "me", new Blob([bytes]), { name: "a.bin", gate });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(server.requests.filter((name) => name.startsWith("upload.")).length, 0);
  gate.open();
  await upload;
  assert.equal(Buffer.compare(storedFile(server).file.bytes, bytes), 0);
});

test("a preview picture travels with the file, and doesn't count as progress", async () => {
  const { server, client } = await setup();
  const progress = [];
  const thumb = new Blob([noise(3000)], { type: "image/jpeg" });
  await sendDocument(client, "me", new Blob([noise(1000)]), { name: "clip.mp4", mimeType: "video/mp4", thumb, onProgress: (n) => progress.push(n) });
  const { media } = server.calls.find((c) => c.name === "messages.SendMedia").request;
  assert.equal(media.thumb.name, "preview.jpg");
  assert.deepEqual(progress, [1000]);
});

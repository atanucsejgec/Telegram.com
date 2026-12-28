import test from "node:test";
import assert from "node:assert/strict";
import { chooseTarget } from "../js/saving.js";

const MB = 1024 * 1024;

/** A browser that can do what the test asks for, and notes what it was asked. */
function browser({ picker, worker = true, startsDownloads = true } = {}) {
  const log = [];
  const sink = (kind) => ({ kind, write: async () => {}, close: async () => {}, abort: async () => {} });
  return {
    log,
    env: {
      picker: picker && (async (options) => {
        log.push(`ask for ${options.suggestedName}`);
        if (picker === "cancel") throw new DOMException("Cancelled.", "AbortError");
        if (picker === "broken") throw new DOMException("Not allowed.", "SecurityError");
        return { createWritable: async () => { log.push("open file"); return sink("file"); } };
      }),
      getWorker: async () => (worker ? "worker" : null),
      openWorkerDownload: async ({ name }, { worker }) => {
        log.push(`${worker} download ${name}`);
        if (!startsDownloads) throw new Error("The browser didn't start the download.");
        return sink("worker");
      },
      saveBlob: (blob, name) => { log.push(`save ${name}: ${blob.size} bytes, ${blob.type}`); },
    },
  };
}

test("a normal file becomes a download of the browser, without questions", async () => {
  const { env, log } = browser({ picker: "ok" });
  const open = await chooseTarget({ name: "a.pdf", mimeType: "application/pdf", size: 5 * MB }, env);
  assert.equal((await open()).kind, "worker");
  assert.deepEqual(log, ["worker download a.pdf"]);
});

test("for a big file the user chooses the place, and a retry doesn't ask again", async () => {
  const { env, log } = browser({ picker: "ok" });
  const open = await chooseTarget({ name: "film.mkv", mimeType: "", size: 900 * MB }, env);
  assert.equal((await open()).kind, "file");
  assert.equal((await open()).kind, "file");
  assert.deepEqual(log, ["ask for film.mkv", "open file", "open file"]);
});

test("the suggested name is one that every system accepts", async () => {
  const { env, log } = browser({ picker: "ok" });
  await chooseTarget({ name: "a/b:c.mkv", mimeType: "", size: 900 * MB }, env);
  assert.deepEqual(log, ["ask for a_b_c.mkv"]);
});

test("closing the save dialog cancels the download", async () => {
  const { env } = browser({ picker: "cancel" });
  await assert.rejects(chooseTarget({ name: "film.mkv", mimeType: "", size: 900 * MB }, env), { name: "AbortError" });
});

test("a big file is downloaded without a dialog if the browser refuses to show one", async () => {
  const { env, log } = browser({ picker: "broken" });
  const open = await chooseTarget({ name: "film.mkv", mimeType: "", size: 900 * MB }, env);
  assert.equal((await open()).kind, "worker");
  assert.deepEqual(log, ["ask for film.mkv", "worker download film.mkv"]);
});

test("several files at once never ask", async () => {
  const { env, log } = browser({ picker: "ok" });
  await (await chooseTarget({ name: "film.mkv", mimeType: "", size: 900 * MB, ask: false }, env))();
  assert.deepEqual(log, ["worker download film.mkv"]);
});

test("without a service worker the file is collected in memory", async () => {
  const { env, log } = browser({ worker: false });
  const sink = await (await chooseTarget({ name: "a.txt", mimeType: "text/plain", size: 3 }, env))();
  await sink.write(new Uint8Array(2));
  await sink.write(new Uint8Array(1));
  await sink.close();
  assert.deepEqual(log, ["save a.txt: 3 bytes, text/plain"]);
});

test("memory is also the way out if the browser doesn't start the download", async () => {
  const { env, log } = browser({ startsDownloads: false });
  const sink = await (await chooseTarget({ name: "a.txt", mimeType: "text/plain", size: 3 }, env))();
  await sink.write(new Uint8Array(3));
  await sink.close();
  assert.deepEqual(log, ["worker download a.txt", "save a.txt: 3 bytes, text/plain"]);
});

test("a file that doesn't fit into memory fails with an explanation", async () => {
  const { env } = browser({ worker: false });
  const open = await chooseTarget({ name: "film.mkv", mimeType: "", size: 900 * MB, ask: false }, env);
  await assert.rejects(open(), /too large.*Chrome or Edge/s);
});

test("a download that was given up leaves nothing behind in memory", async () => {
  const { env, log } = browser({ worker: false });
  const sink = await (await chooseTarget({ name: "a.txt", mimeType: "text/plain", size: 3 }, env))();
  await sink.write(new Uint8Array(3));
  await sink.abort();
  assert.deepEqual(log, []);
});

test("cancelling in the browser's own list is passed on", async () => {
  let cancel;
  const { env } = browser();
  env.openWorkerDownload = async ({ onCancel }) => { cancel = onCancel; return {}; };
  let cancelled = 0;
  await (await chooseTarget({ name: "a", mimeType: "", size: 1 }, env))({ onCancel: () => cancelled++ });
  cancel();
  assert.equal(cancelled, 1);
});

test("the browser hears a size only if it is exact", async () => {
  const sizes = [];
  const { env } = browser();
  env.openWorkerDownload = async ({ size }) => { sizes.push(size); return {}; };
  const open = await chooseTarget({ name: "photo.jpg", mimeType: "image/jpeg", size: 900 }, env);
  await open();
  await open({ exactSize: 900 });
  assert.deepEqual(sizes, [0, 900]);
});

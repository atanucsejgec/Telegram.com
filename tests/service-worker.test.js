import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fillServiceWorker } from "../build/precache.js";
import { openWorkerDownload, serveMedia } from "../js/streams.js";

const SCOPE = "https://host.example/app/";
const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Runs sw.js with stand-ins for the parts of a browser that Node doesn't have. */
function startWorker({ assets = ["./", "./assets/app-1.js"], build = "b2", online = true, page } = {}) {
  const handlers = {}, stores = new Map([["tg-drive-old", new Map()], ["other-app", new Map()]]);
  const network = { online, requests: [], respond: (url) => new Response(`network ${url}`) };
  const fetch = async (request) => {
    network.requests.push(request.url ?? String(request));
    if (!network.online) throw new TypeError("Failed to fetch");
    return network.respond(request.url ?? String(request));
  };
  const keyOf = (request) => new URL(request.url ?? request, SCOPE).href.split("?")[0];
  const caches = {
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        addAll: async (requests) => {
          for (const request of requests) {
            const response = await fetch(new Request(keyOf(request)));
            if (!response.ok) throw new TypeError(`Request failed: ${keyOf(request)}`);
            store.set(keyOf(request), response);
          }
        },
        match: async (request) => store.get(keyOf(request))?.clone(),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  let hasSkipped = false;
  const clients = { claim: async () => {}, get: async (id) => (id === "page" ? page : undefined), matchAll: async () => (page ? [page] : []) };
  const self = { addEventListener: (type, handler) => { handlers[type] = handler; }, skipWaiting: async () => { hasSkipped = true; }, registration: { scope: SCOPE }, location: new URL("sw.js", SCOPE), clients };
  new Function("self", "caches", "clients", "fetch", "Request", fillServiceWorker(source, { build, assets }))(self, caches, clients, fetch, class extends Request { constructor(url, init) { super(new URL(url, SCOPE), init); } });

  const run = async (type, event = {}) => { const waits = []; handlers[type]({ waitUntil: (p) => waits.push(p), ...event }); await Promise.all(waits); };
  return {
    stores, network, run, get hasSkipped() { return hasSkipped; },
    postMessage: (data, ports = []) => handlers.message({ data, ports, waitUntil() {} }),
    async request(path, { headers, mode, clientId = "page", method = "GET" } = {}) {
      let answer;
      const request = new Request(new URL(path, SCOPE), { headers, method });
      Object.defineProperty(request, "mode", { value: mode || "no-cors" });
      handlers.fetch({ request, clientId, respondWith: (p) => { answer = p; }, waitUntil() {} });
      return answer && await answer;
    },
  };
}

// ---------------------------------------------------------------- app shell

test("everything the build produced is stored, and only old caches of this app are removed", async () => {
  const worker = startWorker();
  await worker.run("install");
  await worker.run("activate");
  assert.deepEqual([...worker.stores.keys()].sort(), ["other-app", "tg-drive-b2"]);
  assert.deepEqual([...worker.stores.get("tg-drive-b2").keys()], [SCOPE, `${SCOPE}assets/app-1.js`]);
});

test("a new version takes over at once, although tabs with the old one are open", async () => {
  const worker = startWorker();
  assert.equal(worker.hasSkipped, false);
  await worker.run("install");
  assert.equal(worker.hasSkipped, true);
});

test("the app opens offline, also from a link with parameters", async () => {
  const worker = startWorker();
  await worker.run("install");
  worker.network.online = false;
  const page = await worker.request("./?file=abc", { mode: "navigate" });
  assert.equal(await page.text(), `network ${SCOPE}`);
  assert.equal(await (await worker.request("./assets/app-1.js")).text(), `network ${SCOPE}assets/app-1.js`);
});

test("online, the page comes from the network so that updates arrive, and stored files don't", async () => {
  const worker = startWorker();
  await worker.run("install");
  worker.network.requests.length = 0;
  await worker.request("./", { mode: "navigate" });
  await worker.request("./assets/app-1.js");
  assert.deepEqual(worker.network.requests, [SCOPE]);
});

test("requests to other servers, POST requests and unknown files are left to the browser", async () => {
  const worker = startWorker();
  await worker.run("install");
  assert.equal(await worker.request("https://elsewhere.example/x.js"), undefined);
  assert.equal(await worker.request("./assets/app-1.js", { method: "POST" }), undefined);
  assert.equal(await worker.request("./unknown.txt"), undefined);
});

test("while developing nothing is stored, so changes show at once", async () => {
  const worker = startWorker({ build: "dev", assets: [] });
  await worker.run("install");
  assert.equal(await worker.request("./", { mode: "navigate" }), undefined);
});

test("filling in the list fails loudly if the file has changed", () => {
  assert.throws(() => fillServiceWorker("const X = 1;", { build: "a", assets: [] }), /sw\.js/);
});

// ---------------------------------------------------------------- downloads

/** Opens a download the way the page does, and returns both ends. */
async function startDownload(worker, file, options = {}) {
  let response;
  const sink = await openWorkerDownload(file, {
    worker, timeout: 200, open: (url) => { response = worker.request(url, { mode: "navigate" }); return () => {}; }, ...options,
  });
  return { sink, response: await response };
}

test("a download arrives complete, under its own name in any script", async () => {
  const { sink, response } = await startDownload(startWorker(), { name: `отчёт "1"'(a).pdf`, mimeType: "application/pdf", size: 6 });
  const reading = response.arrayBuffer();
  await sink.write(new Uint8Array([1, 2, 3]));
  await sink.write(new Uint8Array([4, 5, 6]));
  await sink.close();
  assert.deepEqual([...new Uint8Array(await reading)], [1, 2, 3, 4, 5, 6]);
  assert.equal(response.headers.get("content-length"), "6");
  assert.equal(response.headers.get("content-type"), "application/pdf");
  const disposition = response.headers.get("content-disposition");
  assert.match(disposition, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
  assert.equal(decodeURIComponent(disposition.split("UTF-8''")[1]), `отчёт _1_'(a).pdf`);
  assert.doesNotMatch(disposition.split("UTF-8''")[1], /['()*]/);
});

test("only the bytes that belong to a piece are sent", async () => {
  const { sink, response } = await startDownload(startWorker(), { name: "a.bin", size: 2 });
  const reading = response.arrayBuffer();
  await sink.write(new Uint8Array([9, 9, 1, 2, 9]).subarray(2, 4));
  await sink.close();
  assert.deepEqual([...new Uint8Array(await reading)], [1, 2]);
});

test("the page waits while the browser is busy writing", async () => {
  const { sink, response } = await startDownload(startWorker(), { name: "a.bin", size: 100 });
  let written = 0;
  const writing = (async () => { for (let i = 0; i < 100; i++) { await sink.write(new Uint8Array([i])); written++; } await sink.close(); })();
  await tick(30);
  assert.ok(written < 6, `${written} pieces were sent before anything was read`);
  assert.equal((await response.arrayBuffer()).byteLength, 100);
  await writing;
});

test("cancelling in the browser's download list stops the transfer", async () => {
  let cancelled = 0;
  const { sink, response } = await startDownload(startWorker(), { name: "a.bin", size: 100, onCancel: () => cancelled++ });
  await sink.write(new Uint8Array([1]));
  await response.body.cancel();
  await tick(10);
  assert.equal(cancelled, 1);
  await assert.rejects(sink.write(new Uint8Array([2])), { name: "AbortError" });
});

test("a failed transfer makes the browser's download fail as well", async () => {
  const { sink, response } = await startDownload(startWorker(), { name: "a.bin", size: 100 });
  const reading = response.arrayBuffer();
  await sink.write(new Uint8Array([1]));
  await sink.abort(new Error("lost"));
  await assert.rejects(reading);
});

test("if the browser doesn't start the download, the page learns it soon", async () => {
  await assert.rejects(openWorkerDownload({ name: "a.bin", size: 1 }, { worker: startWorker(), timeout: 20, open: () => () => {} }), /didn't start/);
});

test("a download address works only once", async () => {
  const worker = startWorker();
  let address;
  const sink = await openWorkerDownload({ name: "a.bin", size: 1 }, { worker, timeout: 200, open: (url) => { address = url; worker.request(url); return () => {}; } });
  assert.equal((await worker.request(address)).status, 404);
  await sink.close();
});

// ---------------------------------------------------------------- playing while loading

/** A page that plays `bytes`, connected to a worker. */
function startPlayer(bytes, { mimeType = "video/mp4" } = {}) {
  const listeners = [];
  const container = { addEventListener: (type, f) => listeners.push(f), controller: { postMessage() {} } };
  const page = { postMessage: (data, ports) => listeners.forEach((f) => f({ data, ports })) };
  const worker = startWorker({ page });
  const reads = [];
  const file = { size: bytes.length, range: async (start, end) => { reads.push([start, end]); return bytes.subarray(start, Math.min(end, start + 4)); } };
  const media = serveMedia(file, mimeType, { container });
  return { worker, media, reads };
}

test("a player gets the part it asks for", async () => {
  const { worker, media } = startPlayer(Uint8Array.from({ length: 10 }, (_, i) => i));
  const answer = await worker.request(media.url, { headers: { range: "bytes=3-" } });
  assert.equal(answer.status, 206);
  assert.equal(answer.headers.get("content-range"), "bytes 3-6/10");
  assert.equal(answer.headers.get("content-type"), "video/mp4");
  assert.deepEqual([...new Uint8Array(await answer.arrayBuffer())], [3, 4, 5, 6]);
  const exact = await worker.request(media.url, { headers: { range: "bytes=0-1" } });
  assert.equal(exact.headers.get("content-range"), "bytes 0-1/10");
});

test("a request without a range gets the whole file", async () => {
  const bytes = Uint8Array.from({ length: 10 }, (_, i) => i);
  const { worker, media } = startPlayer(bytes);
  const answer = await worker.request(media.url);
  assert.equal(answer.status, 200);
  assert.deepEqual([...new Uint8Array(await answer.arrayBuffer())], [...bytes]);
});

test("a range outside the file is refused properly", async () => {
  const { worker, media } = startPlayer(new Uint8Array(10));
  const answer = await worker.request(media.url, { headers: { range: "bytes=10-" } });
  assert.equal(answer.status, 416);
  assert.equal(answer.headers.get("content-range"), "bytes */10");
});

test("nothing but audio and video is served under its own type", async () => {
  const { worker, media } = startPlayer(new Uint8Array(4), { mimeType: "text/html" });
  const answer = await worker.request(media.url, { headers: { range: "bytes=0-" } });
  assert.equal(answer.headers.get("content-type"), "application/octet-stream");
  assert.equal(answer.headers.get("x-content-type-options"), "nosniff");
});

test("after closing the player its address is dead", async () => {
  const { worker, media } = startPlayer(new Uint8Array(4));
  media.close();
  assert.equal((await worker.request(media.url, { headers: { range: "bytes=0-" } })).status, 404);
});

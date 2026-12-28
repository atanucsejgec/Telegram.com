// Service worker. It keeps the app available offline, and it turns data that the page fetches from
// Telegram into real browser downloads and into videos that play while they load.

// The build fills in these two lines (see build/precache.js). While developing nothing is stored.
const BUILD = "3c84df733028";
const ASSETS = ["./apple-touch-icon.png","./assets/bricolage-grotesque-latin-ext-wght-normal-DXDYb96W.woff2","./assets/bricolage-grotesque-latin-wght-normal-BxCaGILC.woff2","./assets/index-CXQLtz83.js","./assets/index-bAC0aTAm.css","./assets/instrument-sans-latin-ext-wght-normal-8NMZjYNS.woff2","./assets/instrument-sans-latin-wght-normal-C3if3YWj.woff2","./favicon-32.png","./icon-192.png","./icon-512.png","./icon-maskable-512.png","./icons.svg","./","./licenses.txt","./logo.png","./manifest.json","./theme.js"];

const CACHE = `tg-drive-${BUILD}`;
const SCOPE = self.registration.scope;
const PAGE_PATIENCE = 60_000; // ms to wait for data from the page

// ==================== APP SHELL ====================

self.addEventListener("install", (event) => {
  self.skipWaiting();
  // "no-cache" makes sure that the page and its files belong to the same build.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: "no-cache" })))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const outdated = (await caches.keys()).filter((name) => name.startsWith("tg-drive-") && name !== CACHE);
    await Promise.all(outdated.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

const STORED = new Set(ASSETS.map((url) => new URL(url, SCOPE).href));

const fromCache = async (url) => (await caches.open(CACHE)).match(url);

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(SCOPE)) return;
  const [kind, id] = request.url.slice(SCOPE.length).split(/[/?#]/);

  if (kind === "sw-download") event.respondWith(startDownload(id));
  else if (kind === "sw-media") event.respondWith(playMedia(id, request.headers.get("range"), event.clientId));
  else if (request.mode === "navigate" && STORED.has(SCOPE)) event.respondWith(fetch(request).catch(() => fromCache(SCOPE)));
  else if (STORED.has(request.url)) event.respondWith(fromCache(request.url).then((stored) => stored || fetch(request)));
});

// ==================== DOWNLOADS ====================
// The page announces a download and sends the pieces through a port. The browser saves what it gets
// here like any other download. The worker asks for a piece only when the browser is ready for it.

const downloads = new Map();

self.addEventListener("message", (event) => {
  // Other messages only keep the worker awake while a download runs.
  if (event.data?.type === "download") downloads.set(event.data.id, { ...event.data, port: event.ports[0] });
});

const notFound = () => new Response("This address is no longer valid.", { status: 404 });

/** Names in headers must be plain ASCII. Browsers prefer the encoded one, which can hold any script. */
function attachment(name) {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

async function startDownload(id) {
  const download = downloads.get(id);
  if (!download) return notFound();
  downloads.delete(id);
  const { name, mimeType, size, port } = download;

  let delivered;
  const body = new ReadableStream({
    start(controller) {
      port.onmessage = ({ data }) => {
        if (ArrayBuffer.isView(data)) {
          controller.enqueue(data);
          delivered();
          return;
        }
        if (data.done) controller.close();
        else controller.error(new Error(data.error));
        port.close();
      };
      port.postMessage("started");
    },
    pull() {
      port.postMessage("pull");
      return new Promise((resolve) => { delivered = resolve; });
    },
    cancel() {
      port.postMessage("cancel");
      port.close();
    },
  }, { highWaterMark: 2 });

  const headers = {
    "Content-Type": /^[\w.+-]+\/[\w.+-]+$/.test(mimeType) ? mimeType : "application/octet-stream",
    "Content-Disposition": attachment(name),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
  if (size) headers["Content-Length"] = String(size);
  return new Response(body, { headers });
}

// ==================== PLAYING WHILE LOADING ====================
// Players ask for the range they need. The page that shows the player fetches it from Telegram.

/** Bytes of a file from the page: { bytes, size, mimeType }. Rejects if this page doesn't know the file. */
function askPage(page, question) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => { port1.close(); reject(new Error("The page didn't answer.")); }, PAGE_PATIENCE);
    port1.onmessage = ({ data }) => {
      clearTimeout(timer);
      port1.close();
      if (data.unknown) reject(new Error("Unknown file."));
      else resolve(data);
    };
    page.postMessage({ type: "media", ...question }, [port2]);
  });
}

async function playMedia(id, rangeHeader, clientId) {
  const owner = clientId && await self.clients.get(clientId);
  const pages = owner ? [owner] : await self.clients.matchAll({ type: "window" });
  const read = (start, end) => Promise.any(pages.map((page) => askPage(page, { id, start, end })));

  const range = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader || "");
  const start = range ? Number(range[1]) : 0;
  const first = await read(start, range?.[2] ? Number(range[2]) + 1 : Infinity).catch(() => null);
  if (!first) return notFound();
  if (first.error) return new Response(first.error, { status: 502 });

  const { size } = first;
  const headers = {
    // Anything else could run as a page of this app if somebody opened the address directly.
    "Content-Type": /^(audio|video)\/[\w.+-]+$/.test(first.mimeType) ? first.mimeType : "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  if (start >= size) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  if (range) {
    return new Response(first.bytes, {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${start + first.bytes.length - 1}/${size}`, "Content-Length": String(first.bytes.length) },
    });
  }

  let next = 0;
  const body = new ReadableStream({
    async pull(controller) {
      const { bytes, error } = next ? await read(next, Infinity) : first;
      if (error) return controller.error(new Error(error));
      controller.enqueue(bytes);
      next += bytes.length;
      if (next >= size) controller.close();
    },
  });
  return new Response(body, { headers: { ...headers, "Content-Length": String(size) } });
}

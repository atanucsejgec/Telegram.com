// The page's side of the service worker (public/sw.js): saving files through the browser's own
// download list, and playing videos while they load.
import { safeFileName } from "./helpers.js";

const KEEP_AWAKE = 10_000; // browsers stop a service worker that hears nothing for about 30 s

const cancelled = () => new DOMException("The download was cancelled.", "AbortError");

/** Loads an address in the background, which starts a download. Returns a function that cleans up. */
function openFrame(url) {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.src = url;
  document.body.append(frame);
  return () => setTimeout(() => frame.remove(), 60_000); // the browser may still be writing the end
}

/** Hands a file to the service worker, one piece whenever the browser is ready for it. */
class WorkerSink {
  #port; #finish; #cancelled = null;
  #pulled; #pull;

  constructor(port, { onStart, onCancel, onFinish }) {
    this.#port = port;
    this.#finish = () => { onFinish(); port.close(); globalThis.removeEventListener?.("pagehide", this.#leave); };
    this.#waitForPull();
    port.onmessage = ({ data }) => {
      if (data === "started") onStart();
      else if (data === "pull") this.#pull();
      else if (data === "cancel") {
        this.#cancelled = cancelled();
        this.#pull();
        this.#finish();
        onCancel?.();
      }
    };
    globalThis.addEventListener?.("pagehide", this.#leave);
  }

  #waitForPull() { this.#pulled = new Promise((resolve) => { this.#pull = resolve; }); }

  #leave = () => this.abort(new Error("The page was closed."));

  async write(bytes) {
    await this.#pulled;
    if (this.#cancelled) throw this.#cancelled;
    this.#waitForPull();
    // Send exactly these bytes: a view can sit in a larger buffer that holds something else.
    const exact = bytes.length === bytes.buffer.byteLength ? bytes : bytes.slice();
    this.#port.postMessage(exact, [exact.buffer]);
  }

  async close() {
    this.#port.postMessage({ done: true });
    this.#finish();
  }

  async abort(reason) {
    this.#port.postMessage({ error: String(reason?.message || "Cancelled") });
    this.#finish();
  }
}

/**
 * Starts a download in the browser's own list and resolves to a sink for its content.
 * @param {object} file
 * @param {string} file.name
 * @param {string} [file.mimeType]
 * @param {number} [file.size] lets the browser show the progress
 * @param {() => void} [file.onCancel] the user cancelled it in the browser's list
 */
export async function openWorkerDownload({ name, mimeType = "", size = 0, onCancel }, { worker = navigator.serviceWorker?.controller, open = openFrame, timeout = 5000 } = {}) {
  if (!worker) throw new Error("The service worker isn't running.");
  const id = crypto.randomUUID();
  const { port1, port2 } = new MessageChannel();
  let close = () => {}, awake;
  const started = new Promise((onStart, reject) => {
    const timer = setTimeout(() => { sink.abort(); reject(new Error("The browser didn't start the download.")); }, timeout);
    const sink = new WorkerSink(port1, {
      onCancel,
      onStart: () => { clearTimeout(timer); onStart(sink); },
      onFinish: () => { clearTimeout(timer); clearInterval(awake); close(); },
    });
  });
  worker.postMessage({ type: "download", id, name: safeFileName(name), mimeType, size }, [port2]);
  awake = setInterval(() => worker.postMessage({ type: "ping" }), KEEP_AWAKE);
  close = open(`./sw-download/${id}`);
  return started;
}

// ==================== PLAYING WHILE LOADING ====================

const served = new Map();
const listening = new WeakSet();

async function answer({ data, ports }) {
  if (data?.type !== "media") return;
  const [port] = ports;
  const media = served.get(data.id);
  if (!media) return port.postMessage({ unknown: true });
  const { file, mimeType } = media, { size } = file;
  if (data.start >= size) return port.postMessage({ size, mimeType });
  try {
    port.postMessage({ size, mimeType, bytes: await file.range(data.start, Math.min(data.end, size)) });
  } catch (error) {
    port.postMessage({ error: String(error?.message || error) });
  }
}

/**
 * Gives a file an address that a <video> or <audio> element can play from, also while it loads.
 * @param {import("./downloader.js").RemoteFile} file
 * @returns {{ url: string, close(): void }}
 */
export function serveMedia(file, mimeType, { container = navigator.serviceWorker } = {}) {
  if (!listening.has(container)) {
    listening.add(container);
    container.addEventListener("message", answer);
  }
  const id = crypto.randomUUID();
  served.set(id, { file, mimeType });
  return { url: `./sw-media/${id}`, close: () => served.delete(id) };
}

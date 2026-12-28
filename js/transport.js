// Shared plumbing for file transfers: a limit on parallel requests, pausing, and a guard against dead connections.

/**
 * Returns `run(job)`. It never has more than `max` jobs running, and starts the others in order,
 * or with `newestFirst` the latest one first.
 */
export function createLimiter(max, { newestFirst = false } = {}) {
  const waiting = [];
  let active = 0;
  return async function run(job) {
    if (active >= max) await new Promise((start) => waiting.push(start));
    else active++;
    try {
      return await job();
    } finally {
      // Hand the place over directly, so that nobody else can take it in between.
      if (waiting.length) (newestFirst ? waiting.pop() : waiting.shift())();
      else active--;
    }
  };
}

/** The result of `promise`, or a rejection as soon as `signal` is aborted. */
export function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Holds a transfer back while it is paused. */
export class Gate {
  #opened = Promise.resolve();
  #open = null;

  get isClosed() { return this.#open !== null; }

  close() {
    if (!this.isClosed) this.#opened = new Promise((resolve) => { this.#open = resolve; });
  }

  open() {
    this.#open?.();
    this.#open = null;
  }

  pass(signal) { return abortable(this.#opened, signal); }
}

const lastAnswer = new Map(); // data centre -> time of its last answer to a file request

/**
 * Sends a file request over the connection to data centre `dcId`.
 * After sleep or a network change a connection can be dead without any error. GramJS checks only its
 * main connection for that, so if nothing at all arrives for `stallMs`, the connection is reopened here.
 * GramJS then sends the waiting requests again by itself.
 */
export function invokeFile(client, request, dcId, { signal, stallMs = 90_000 } = {}) {
  const started = Date.now();
  let timer;
  const watch = (ms) => {
    timer = setTimeout(async () => {
      const quiet = Date.now() - Math.max(started, lastAnswer.get(dcId) || 0);
      if (quiet < stallMs) return watch(stallMs - quiet);
      lastAnswer.set(dcId, Date.now()); // the other waiting requests need not do the same
      watch(stallMs);
      try { (await client.getSender(dcId)).reconnect(); } catch { /* the next check tries again */ }
    }, ms);
  };
  watch(stallMs);

  const answer = client.invoke(request, dcId).then((result) => { lastAnswer.set(dcId, Date.now()); return result; });
  return abortable(answer, signal).finally(() => clearTimeout(timer));
}

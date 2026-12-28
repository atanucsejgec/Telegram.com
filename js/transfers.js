// The list of uploads and downloads: which may run now, how fast they are, and what became of them.
import { explainError } from "./retry.js";
import { Gate } from "./transport.js";

const SPEED_WINDOW = 6000; // ms

export class Transfer {
  state = "waiting"; // waiting, running, paused, done, failed
  loaded = 0;
  error = null;
  #now; #samples = []; #waitUntil = 0;

  constructor(details, now) {
    Object.assign(this, details);
    this.#now = now;
  }

  begin() {
    this.loaded = 0;
    this.error = null;
    this.moved();
  }

  /** Starts measuring afresh, because a pause is not slowness. */
  moved() {
    this.#samples = [[this.#now(), this.loaded]];
    this.#waitUntil = 0;
  }

  progress(loaded) {
    const time = this.#now();
    this.loaded = loaded;
    this.#waitUntil = 0;
    this.#samples.push([time, loaded]);
    while (this.#samples.length > 2 && this.#samples[1][0] <= time - SPEED_WINDOW) this.#samples.shift();
  }

  wait(seconds) { this.#waitUntil = this.#now() + seconds * 1000; }

  /** Seconds that Telegram still wants us to wait. */
  get waitSeconds() { return Math.max(0, Math.ceil((this.#waitUntil - this.#now()) / 1000)); }

  /** Bytes per second lately. */
  get speed() {
    const time = this.#now(), recent = this.#samples.filter(([at]) => at >= time - SPEED_WINDOW);
    if (!recent.length) return 0;
    const [startTime, startBytes] = recent[0];
    return time > startTime ? (this.loaded - startBytes) * 1000 / (time - startTime) : 0;
  }

  get secondsLeft() { return this.speed ? (this.size - this.loaded) / this.speed : null; }

  get isOver() { return this.state === "done" || this.state === "failed"; }
}

// A file that is gone from Telegram also ends the browser's download, but the user should hear about it.
const isCancel = (error) => error?.name === "AbortError" && error.code !== "FILE_GONE";

export class TransferQueue {
  /** @type {Transfer[]} */
  items = [];
  #limits; #onChange; #now;
  #attempts = new Map(); // transfer -> { stop, gate } of the job that is running or paused
  #planned = false;

  /**
   * @param {object} options
   * @param {Record<string, number>} options.limits how many transfers of a kind run at once
   * @param {() => void} [options.onChange]
   */
  constructor({ limits, onChange = () => {}, now = Date.now }) {
    this.#limits = limits;
    this.#onChange = onChange;
    this.#now = now;
  }

  /** Something would be lost if the page closed now. */
  get isBusy() { return this.items.some((item) => !item.isOver); }

  /**
   * @param {object} details also kept on the transfer for whoever shows it
   * @param {string} details.kind one of the limits
   * @param {string} details.name
   * @param {number} details.size
   * @param {(context: { signal: AbortSignal, gate: Gate, onProgress(bytes: number): void, onWait(seconds: number): void }) => Promise} details.run
   */
  add(details) {
    const item = new Transfer(details, this.#now);
    this.items.push(item);
    this.#changed();
    return item;
  }

  pause(item) {
    if (item.state !== "running" && item.state !== "waiting") return;
    item.state = "paused";
    this.#attempts.get(item)?.gate.close();
    this.#changed();
  }

  resume(item) {
    if (item.state !== "paused") return;
    item.state = "waiting";
    this.#changed();
  }

  retry(item) {
    if (item.state !== "failed") return;
    item.begin();
    item.state = "waiting";
    this.#changed();
  }

  /** Cancels the transfer, or removes it from the list if it is over. */
  cancel(item) {
    const attempt = this.#attempts.get(item);
    this.#attempts.delete(item);
    this.items = this.items.filter((other) => other !== item);
    attempt?.stop.abort(new DOMException("Cancelled.", "AbortError"));
    this.#changed();
  }

  cancelAll() { for (const item of [...this.items]) this.cancel(item); }

  clearFinished() {
    this.items = this.items.filter((item) => !item.isOver);
    this.#changed();
  }

  #changed() {
    this.#onChange();
    if (this.#planned) return;
    this.#planned = true;
    queueMicrotask(() => { this.#planned = false; this.#startNext(); });
  }

  #startNext() {
    for (const [kind, limit] of Object.entries(this.#limits)) {
      const own = this.items.filter((item) => item.kind === kind);
      let free = limit - own.filter((item) => item.state === "running").length;
      for (const item of own) {
        if (free <= 0) break;
        if (item.state !== "waiting") continue;
        free--;
        item.state = "running";
        const attempt = this.#attempts.get(item);
        if (attempt) {
          item.moved();
          attempt.gate.open();
        } else {
          this.#run(item);
        }
        this.#onChange();
      }
    }
  }

  async #run(item) {
    const attempt = { stop: new AbortController(), gate: new Gate() };
    this.#attempts.set(item, attempt);
    item.begin();
    const isCurrent = () => this.#attempts.get(item) === attempt;
    try {
      await item.run({
        signal: attempt.stop.signal,
        gate: attempt.gate,
        onProgress: (loaded) => { if (isCurrent()) { item.progress(loaded); this.#onChange(); } },
        onWait: (seconds) => { if (isCurrent()) { item.wait(seconds); this.#onChange(); } },
      });
      if (!isCurrent()) return;
      item.loaded = item.size;
      item.state = "done";
    } catch (error) {
      if (!isCurrent()) return;
      if (isCancel(error)) return this.cancel(item);
      console.error(`${item.name}:`, error);
      item.error = explainError(error);
      item.state = "failed";
    }
    this.#attempts.delete(item);
    this.#changed();
  }
}

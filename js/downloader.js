// Fetches files from Telegram in pieces, several at a time, and hands them on in the right order.
import { Api, helpers } from "telegram";
import { sourceOf } from "./media.js";
import { withRetry } from "./retry.js";
import { abortable, createLimiter, invokeFile } from "./transport.js";

const PIECE = 1024 * 1024;  // the most Telegram sends in one answer
const PARALLEL = 4;         // requests for one file
const PARALLEL_TOTAL = 8;   // requests for all files together
const MAX_AHEAD = 32;       // pieces in memory while a slow disk catches up
const MAX_REMEMBERED = 8;   // pieces kept for a player that reads a bit at a time

const runRequest = createLimiter(PARALLEL_TOTAL);

/** The file in a message, or its thumbnail, as something that can be read piece by piece. */
export class RemoteFile {
  #client; #peer; #messageId; #thumb;
  #source;
  #renewing = null;
  #recent = new Map();

  constructor(client, peer, message, { thumb = false } = {}) {
    this.#client = client;
    this.#peer = peer;
    this.#messageId = message.id;
    this.#thumb = thumb;
    this.#source = sourceOf(message, thumb);
    if (!this.#source) throw new Error("This message has no file.");
    this.size = this.#source.size;
    this.isExact = this.#source.isExact; // false for photos, whose size is only announced
  }

  /** One megabyte of the file, or less at its end. */
  piece(index, { signal, onWait } = {}) {
    const expected = Math.min(PIECE, this.size - index * PIECE);
    return withRetry(async () => {
      const bytes = await this.#request(index * PIECE, signal);
      if (this.#source.isExact && bytes.length !== expected) throw new Error("Telegram sent an incomplete piece of the file.");
      return bytes;
    }, { attempts: 6, signal, onWait });
  }

  async #request(offset, signal) {
    for (let tries = 1; ; tries++) {
      const source = this.#source;
      const request = new Api.upload.GetFile({ location: source.location, offset: helpers.returnBigInt(offset), limit: PIECE, precise: true });
      try {
        const answer = await invokeFile(this.#client, request, source.dcId, { signal });
        return Uint8Array.from(answer.bytes); // a copy: GramJS hands out views of its receive buffer
      } catch (error) {
        if (tries === 3) throw error;
        if (error.newDc) source.dcId = error.newDc;
        else if (/^FILE_REFERENCE_/.test(error.errorMessage)) await this.#renew(source);
        else throw error;
      }
    }
  }

  /** References to files expire after a while. The message always has a fresh one. */
  async #renew(expired) {
    if (this.#source !== expired) return; // another request was faster
    this.#renewing ??= (async () => {
      const [message] = await withRetry(() => this.#client.getMessages(this.#peer, { ids: [this.#messageId] }));
      const source = message && sourceOf(message, this.#thumb);
      if (!source) throw Object.assign(new Error("This file no longer exists in Telegram."), { code: "FILE_GONE", name: "AbortError" });
      this.#source = source;
    })().finally(() => { this.#renewing = null; });
    await this.#renewing;
  }

  /** Bytes from `start` to `end`, but only up to the end of the piece that holds `start`. */
  async range(start, end) {
    const index = Math.floor(start / PIECE), offset = index * PIECE;
    const bytes = await this.#remember(index);
    if (offset + PIECE < this.size) this.#remember(index + 1).catch(() => {}); // a player will want it next
    return bytes.subarray(start - offset, end - offset);
  }

  #remember(index) {
    let piece = this.#recent.get(index);
    if (!piece) {
      piece = this.piece(index);
      piece.catch(() => this.#recent.delete(index));
    }
    this.#recent.delete(index);
    this.#recent.set(index, piece); // the last one used stays longest
    if (this.#recent.size > MAX_REMEMBERED) this.#recent.delete(this.#recent.keys().next().value);
    return piece;
  }

  /** The whole file in memory. */
  async blob(type, options) {
    const pieces = [];
    await download(this, { write: async (piece) => { pieces.push(piece); }, close: async () => {}, abort: async () => {} }, options);
    return new Blob(pieces, { type });
  }
}

/**
 * Writes a file into `sink`, from the first byte to the last.
 * If only closing the sink fails, the error has `isComplete` set: the content was written completely.
 * @param {RemoteFile} file
 * @param {{ write(bytes: Uint8Array): Promise, close(): Promise, abort(reason): Promise }} sink
 * @param {object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {Gate} [options.gate]
 * @param {(bytes: number) => void} [options.onProgress]
 * @param {(seconds: number) => void} [options.onWait] Telegram asks to slow down
 */
export async function download(file, sink, { signal, gate, onProgress, onWait } = {}) {
  const stop = new AbortController(); // ends all requests as soon as one of them fails
  const cancel = () => stop.abort(signal.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });

  const runOwn = createLimiter(PARALLEL);
  const fetchPiece = (index) => runOwn(async () => {
    await gate?.pass(stop.signal);
    return runRequest(() => {
      stop.signal.throwIfAborted();
      return file.piece(index, { signal: stop.signal, onWait });
    });
  });

  try {
    const count = Math.ceil(file.size / PIECE);
    const ahead = []; // promises of the pieces that come next, in order
    let next = 0, written = 0;
    while (next < count || ahead.length) {
      while (next < count && ahead.length < MAX_AHEAD) {
        const piece = fetchPiece(next++);
        piece.catch((error) => stop.abort(error));
        ahead.push(piece);
      }
      const bytes = await ahead.shift();
      written += bytes.length; // before writing: a sink may pass the memory on, which leaves 0 here
      await abortable(sink.write(bytes), stop.signal);
      onProgress?.(written);
    }
    stop.signal.throwIfAborted();
  } catch (error) {
    stop.abort(error);
    await sink.abort(error).catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }

  try {
    await sink.close();
  } catch (error) {
    error.isComplete = true;
    throw error;
  }
}

// Writes a ZIP archive piece by piece, so that a folder of any size can be saved without loading it.
// Files are stored without compression: photos, videos and archives don't get smaller anyway.
// Archives above 4 GB use the ZIP64 format, which all current systems can open.
import { uniqueName } from "./helpers.js";

const MAX_16 = 0xffff, MAX_32 = 0xffffffff;
const UTF8_NAME = 0x0800, SIZE_FOLLOWS_DATA = 0x0008;

/** Joins numbers, given as [bytes, value], and byte arrays. ZIP is little-endian. */
function pack(...fields) {
  const length = fields.reduce((sum, field) => sum + (field instanceof Uint8Array ? field.length : field[0]), 0);
  const bytes = new Uint8Array(length), view = new DataView(bytes.buffer);
  let at = 0;
  for (const field of fields) {
    if (field instanceof Uint8Array) {
      bytes.set(field, at);
      at += field.length;
      continue;
    }
    const [size, value] = field;
    if (size === 2) view.setUint16(at, value, true);
    else if (size === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += size;
  }
  return bytes;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

/** Checksum of `bytes`. Pass the checksum of what came before to continue it. */
export function crc32(bytes, previous = 0) {
  let crc = ~previous;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}

/** Date and time in the format of MS-DOS, which starts in 1980 and counts in steps of two seconds. */
function dosTime(date) {
  if (Number.isNaN(date.getTime()) || date.getFullYear() < 1980) return { time: 0, day: 0x21 };
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

export function directoryEntry({ name, crc, size, offset, time, day, flags }) {
  const isFar = offset >= MAX_32;
  const extra = isFar ? pack([2, 1], [2, 8], [8, offset]) : new Uint8Array(0);
  const version = isFar ? 45 : 20;
  return pack(
    [4, 0x02014b50], [2, version], [2, version], [2, flags], [2, 0], [2, time], [2, day], [4, crc], [4, size], [4, size],
    [2, name.length], [2, extra.length], [2, 0], [2, 0], [2, 0], [4, 0], [4, isFar ? MAX_32 : offset], name, extra,
  );
}

export function endOfDirectory({ count, size, offset }) {
  const classic = pack(
    [4, 0x06054b50], [2, 0], [2, 0], [2, Math.min(count, MAX_16)], [2, Math.min(count, MAX_16)],
    [4, size], [4, Math.min(offset, MAX_32)], [2, 0],
  );
  if (count < MAX_16 && offset < MAX_32) return classic;
  return pack(
    [4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, size], [8, offset],
    [4, 0x07064b50], [4, 0], [8, offset + size], [4, 1],
    classic,
  );
}

export class ZipWriter {
  #sink;
  #offset = 0;
  #directory = [];
  #names = new Map(); // folder -> lower-case names in it

  /** @param {{ write(bytes: Uint8Array): Promise, close(): Promise }} sink */
  constructor(sink) { this.#sink = sink; }

  async #write(bytes) {
    this.#offset += bytes.length;
    await this.#sink.write(bytes);
  }

  async #start(path, date, flags) {
    const entry = { name: new TextEncoder().encode(path), crc: 0, size: 0, offset: this.#offset, flags, ...dosTime(date) };
    await this.#write(pack(
      [4, 0x04034b50], [2, 20], [2, flags], [2, 0], [2, entry.time], [2, entry.day], [4, 0], [4, 0], [4, 0],
      [2, entry.name.length], [2, 0], entry.name,
    ));
    return entry;
  }

  async addFolder(path, date = new Date()) {
    this.#directory.push(directoryEntry(await this.#start(`${path}/`, date, UTF8_NAME)));
  }

  /**
   * Starts a file. Its content goes into the returned sink, which must be closed or aborted before
   * the next file starts. An aborted file doesn't show up in the archive.
   */
  async addFile(path, date = new Date()) {
    const slash = path.lastIndexOf("/") + 1, folder = path.slice(0, slash);
    if (!this.#names.has(folder)) this.#names.set(folder, new Set());
    const entry = await this.#start(folder + uniqueName(path.slice(slash), this.#names.get(folder)), date, UTF8_NAME | SIZE_FOLLOWS_DATA);
    return {
      write: async (bytes) => {
        entry.crc = crc32(bytes, entry.crc);
        entry.size += bytes.length;
        await this.#write(bytes);
      },
      close: async () => {
        await this.#write(pack([4, 0x08074b50], [4, entry.crc], [4, entry.size], [4, entry.size]));
        this.#directory.push(directoryEntry(entry));
      },
      abort: async () => {},
    };
  }

  /** Writes the directory and closes the sink. */
  async close() {
    const offset = this.#offset;
    for (const entry of this.#directory) await this.#write(entry);
    await this.#write(endOfDirectory({ count: this.#directory.length, size: this.#offset - offset, offset }));
    await this.#sink.close();
  }
}

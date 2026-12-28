import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { ZipWriter, crc32, directoryEntry, endOfDirectory } from "../js/zip.js";
import { safeFileName } from "../js/helpers.js";

class MemorySink {
  chunks = []; closed = 0; aborted = null;
  async write(bytes) { this.chunks.push(Buffer.from(bytes)); }
  async close() { this.closed++; }
  async abort(reason) { this.aborted = reason; }
  get bytes() { return Buffer.concat(this.chunks); }
}

/** Reads an archive the way unpackers do: from the directory at its end. */
function readZip(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50);
    const [crc, size] = [bytes.readUInt32LE(at + 16), bytes.readUInt32LE(at + 24)];
    const [nameLength, extraLength, offset] = [bytes.readUInt16LE(at + 28), bytes.readUInt16LE(at + 30), bytes.readUInt32LE(at + 42)];
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    assert.equal(bytes.readUInt32LE(offset), 0x04034b50);
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
    const data = bytes.subarray(start, start + size);
    assert.equal(zlib.crc32(data), crc, name);
    files[name] = data.toString("latin1");
    at += 46 + nameLength + extraLength;
  }
  return files;
}

const text = (s) => new TextEncoder().encode(s);

test("crc32 matches a known implementation, also when fed in pieces", () => {
  const data = Uint8Array.from({ length: 5000 }, (_, i) => (i * 31) % 256);
  assert.equal(crc32(data), zlib.crc32(data));
  assert.equal(crc32(data.subarray(1234), crc32(data.subarray(0, 1234))), zlib.crc32(data));
});

test("files come out as they went in, with folders and names in any script", async () => {
  const sink = new MemorySink(), zip = new ZipWriter(sink);
  const first = await zip.addFile("Work/отчёт.txt", new Date("2026-12-28T10:20:30"));
  await first.write(text("hello "));
  await first.write(text("world"));
  await first.close();
  await zip.addFolder("Empty");
  const second = await zip.addFile("b.bin");
  await second.close();
  await zip.close();
  assert.deepEqual(readZip(sink.bytes), { "Work/отчёт.txt": "hello world", "Empty/": "", "b.bin": "" });
  assert.equal(sink.closed, 1);
});

test("a file that failed half way is left out and the rest stays readable", async () => {
  const sink = new MemorySink(), zip = new ZipWriter(sink);
  const broken = await zip.addFile("broken.bin");
  await broken.write(text("half a fi"));
  await broken.abort(new Error("lost"));
  const good = await zip.addFile("good.txt");
  await good.write(text("ok"));
  await good.close();
  await zip.close();
  assert.deepEqual(readZip(sink.bytes), { "good.txt": "ok" });
});

test("equal names in one folder are told apart, whatever their case", async () => {
  const sink = new MemorySink(), zip = new ZipWriter(sink);
  for (const name of ["a/x.txt", "a/X.txt", "b/x.txt"]) await (await zip.addFile(name)).close();
  await zip.close();
  assert.deepEqual(Object.keys(readZip(sink.bytes)), ["a/x.txt", "a/X (2).txt", "b/x.txt"]);
});

test("positions beyond 4 GB are written in the ZIP64 format", () => {
  const entry = Buffer.from(directoryEntry({ name: text("a"), crc: 1, size: 10, offset: 5_000_000_000, time: 0, day: 0, flags: 0 }));
  assert.equal(entry.readUInt32LE(42), 0xffffffff);
  const extra = entry.subarray(46 + 1);
  assert.deepEqual([extra.readUInt16LE(0), extra.readUInt16LE(2), Number(extra.readBigUInt64LE(4))], [1, 8, 5_000_000_000]);
  assert.equal(entry.readUInt16LE(6), 45, "version needed to unpack");

  const small = Buffer.from(directoryEntry({ name: text("a"), crc: 1, size: 10, offset: 4_000_000_000, time: 0, day: 0, flags: 0 }));
  assert.equal(small.length, 47);
  assert.equal(small.readUInt32LE(42), 4_000_000_000);
});

test("the end of a large archive points to its directory with 64-bit numbers", () => {
  const end = Buffer.from(endOfDirectory({ count: 70_000, size: 5000, offset: 6_000_000_000 }));
  assert.equal(end.readUInt32LE(0), 0x06064b50);
  assert.deepEqual([24, 32, 40, 48].map((at) => Number(end.readBigUInt64LE(at))), [70_000, 70_000, 5000, 6_000_000_000]);
  const locator = end.subarray(56);
  assert.equal(locator.readUInt32LE(0), 0x07064b50);
  assert.equal(Number(locator.readBigUInt64LE(8)), 6_000_005_000);
  const classic = locator.subarray(20);
  assert.deepEqual([classic.readUInt32LE(0), classic.readUInt16LE(10), classic.readUInt32LE(16)], [0x06054b50, 0xffff, 0xffffffff]);
  assert.equal(endOfDirectory({ count: 3, size: 100, offset: 200 }).length, 22, "small archives stay in the classic format");
});

test("safeFileName removes what file systems refuse or misread", () => {
  assert.equal(safeFileName("a/b\\c:d*e?.txt"), "a_b_c_d_e_.txt");
  assert.equal(safeFileName("../../etc/passwd"), ".._.._etc_passwd");
  assert.equal(safeFileName(".."), "_");
  assert.equal(safeFileName("report. "), "report");
  assert.equal(safeFileName("  "), "_");
  assert.equal(safeFileName("line\nbreak\u202Egnp.exe"), "line_breakgnp.exe", "no hidden characters that reverse the extension");
  assert.equal(safeFileName("отчёт (1).pdf"), "отчёт (1).pdf");
});

import test from "node:test";
import assert from "node:assert/strict";
import { neighbour, previewOf, textOf } from "../js/previews.js";

const MB = 1024 * 1024;
const kind = (file, options = { canStream: true }) => previewOf({ messageId: 7, size: 5 * MB, mimeType: "", ...file }, options).kind;

test("each kind of file gets the preview that fits", () => {
  assert.equal(kind({ type: "image", mimeType: "image/png" }), "image");
  assert.equal(kind({ type: "video", mimeType: "video/mp4" }), "video");
  assert.equal(kind({ type: "audio", mimeType: "audio/mpeg" }), "audio");
  assert.equal(kind({ type: "pdf", mimeType: "application/pdf" }), "pdf");
  assert.equal(kind({ type: "text", mimeType: "text/plain" }), "text");
  for (const type of ["document", "archive", "file"]) assert.equal(kind({ type }), "none", type);
});

test("an empty file has nothing to load", () => {
  assert.equal(kind({ type: "text", size: 0, messageId: null }), "empty");
});

test("what has to fit into memory has a limit, what is played while it loads has none", () => {
  assert.equal(kind({ type: "video", size: 3000 * MB }), "video");
  assert.equal(kind({ type: "video", size: 3000 * MB }, { canStream: false }), "large");
  assert.equal(kind({ type: "audio", size: 40 * MB }, { canStream: false }), "audio");
  assert.equal(kind({ type: "image", size: 400 * MB }), "large");
  assert.equal(kind({ type: "pdf", size: 900 * MB }), "large");
  assert.equal(kind({ type: "text", size: 900 * MB }), "text", "only its beginning is loaded");
});

test("the browser is never told a type that it would run as a page", () => {
  const type = (file) => previewOf({ messageId: 7, size: MB, ...file }, { canStream: true }).mimeType;
  assert.equal(type({ type: "image", mimeType: "image/svg+xml" }), "image/svg+xml");
  assert.equal(type({ type: "image", mimeType: "text/html" }), "image/jpeg");
  assert.equal(type({ type: "video", mimeType: "video/webm" }), "video/webm");
  assert.equal(type({ type: "video", mimeType: "application/octet-stream" }), "video/mp4");
  assert.equal(type({ type: "audio", mimeType: "text/html" }), "audio/mpeg");
  assert.equal(type({ type: "pdf", mimeType: "text/html" }), "application/pdf");
  assert.equal(type({ type: "video", mimeType: "video/mp4<script>" }), "video/mp4");
});

test("next and previous go round in a circle", () => {
  const files = ["a", "b", "c"].map((id) => ({ id }));
  assert.equal(neighbour(files, "a", 1).id, "b");
  assert.equal(neighbour(files, "c", 1).id, "a");
  assert.equal(neighbour(files, "a", -1).id, "c");
  assert.equal(neighbour(files, "deleted in the meantime", 1).id, "a");
  assert.equal(neighbour([{ id: "a" }], "a", 1), null, "there is no other file");
  assert.equal(neighbour([], "a", 1), null);
});

test("texts are read in the encoding they were written in", () => {
  const utf8 = (text) => new TextEncoder().encode(text);
  assert.equal(textOf(utf8("Grüße, আতানু")), "Grüße, আতানু");
  assert.equal(textOf(Uint8Array.of(0xef, 0xbb, 0xbf, 0x61)), "a", "without the mark at the start");
  assert.equal(textOf(Uint8Array.of(0xff, 0xfe, 0x61, 0x00, 0xe4, 0x00)), "aä", "Windows calls this one Unicode");
  assert.equal(textOf(Uint8Array.of(0xfe, 0xff, 0x00, 0x61)), "a");
  assert.equal(textOf(Uint8Array.of(0x47, 0x72, 0xfc, 0xdf, 0x65)), "Grüße", "old files without UTF-8");
  assert.equal(textOf(new Uint8Array()), "");
});

test("a letter that is cut in two at the end doesn't change the encoding", () => {
  const bytes = new TextEncoder().encode("Größe ä");
  assert.equal(textOf(bytes.subarray(0, bytes.length - 1)), "Größe ");
});

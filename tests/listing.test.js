import test from "node:test";
import assert from "node:assert/strict";
import { emptyIndex, normalizeIndex } from "../js/drive-model.js";
import { arrange, folderTree, largest, list, piecesOf, storageByType, tileCells } from "../js/listing.js";

const file = (id, extra = {}) => ({ id, name: `${id}.txt`, size: 10, mimeType: "text/plain", folderId: "root", messageId: 1, chatId: "me", uploadDate: "2026-01-01T00:00:00Z", starred: false, trashed: false, type: "text", ...extra });
const folder = (id, extra = {}) => ({ id, name: id, parentId: "root", createdDate: "2026-01-01T00:00:00Z", color: "#ffab00", ...extra });
const drive = (files, folders = []) => normalizeIndex({ ...emptyIndex(), files, folders: [...emptyIndex().folders, ...folders] });
const show = (data, options) => {
  const { folders, files } = list(data, { view: "files", folder: "root", search: "", sort: { by: "name", descending: false }, ...options });
  return [...folders.map((f) => `${f.id}/`), ...files.map((f) => f.id)].join(" ");
};

test("a folder lists its own folders and files", () => {
  const data = drive([file("a"), file("b", { folderId: "work" })], [folder("work"), folder("deep", { parentId: "work" })]);
  assert.equal(show(data), "work/ a");
  assert.equal(show(data, { folder: "work" }), "deep/ b");
});

test("searching My Drive finds files and folders everywhere, but nothing from the trash", () => {
  const data = drive([file("report"), file("b", { name: "Old Report.pdf", folderId: "work" }), file("c", { name: "report 3", trashed: true })], [folder("work"), folder("r", { name: "Reports", parentId: "work" })]);
  assert.equal(show(data, { search: " REPORT " }), "r/ b report");
});

test("all words of a search must occur, in any order", () => {
  const data = drive([file("a", { name: "Invoice March 2026.pdf" }), file("b", { name: "Invoice April 2026.pdf" })]);
  assert.equal(show(data, { search: "2026 march" }), "a");
});

test("searching in another view stays inside that view", () => {
  const data = drive([file("live", { name: "x1" }), file("gone", { name: "x2", trashed: true }), file("star", { name: "x3", starred: true })]);
  assert.equal(show(data, { view: "trash", search: "x" }), "gone");
  assert.equal(show(data, { view: "starred", search: "x" }), "star");
});

test("every kind of file can be found in a view of its own", () => {
  const data = drive([
    file("i", { name: "i.png", mimeType: "image/png" }), file("v", { name: "v.mp4", mimeType: "video/mp4" }), file("m", { name: "m.mp3", mimeType: "audio/mpeg" }),
    file("p", { name: "p.pdf", mimeType: "application/pdf" }), file("t"), file("w", { name: "w.docx", mimeType: "" }), file("s", { starred: true, folderId: "work", name: "s.png", mimeType: "image/png" }),
  ], [folder("work")]);
  assert.equal(show(data, { view: "images" }), "i s");
  assert.equal(show(data, { view: "videos" }), "v");
  assert.equal(show(data, { view: "audio" }), "m");
  assert.equal(show(data, { view: "documents" }), "p t w");
  assert.equal(show(data, { view: "starred" }), "s");
});

test("the trash shows folders as one item each", () => {
  const data = drive([file("in", { folderId: "work" }), file("own", { trashed: true })], [folder("work", { trashed: true })]);
  assert.equal(show(data, { view: "trash" }), "work/ own");
  assert.equal(show(data), "");
});

test("names are sorted the way people count, whatever their case", () => {
  const data = drive(["IMG_10.jpg", "img_2.jpg", "IMG_1.jpg"].map((name) => file(name, { name })));
  assert.equal(show(data), "IMG_1.jpg img_2.jpg IMG_10.jpg");
  assert.equal(show(data, { sort: { by: "name", descending: true } }), "IMG_10.jpg img_2.jpg IMG_1.jpg");
});

test("sorting by size, date and type falls back to the name", () => {
  const data = drive([
    file("c", { size: 5, uploadDate: "2026-03-01T00:00:00Z" }), file("a", { size: 5, uploadDate: "2026-01-01T00:00:00Z" }),
    file("b", { size: 900, uploadDate: "2026-02-01T00:00:00Z", name: "b.zip", mimeType: "application/zip" }),
  ]);
  assert.equal(show(data, { sort: { by: "size", descending: true } }), "b a c");
  assert.equal(show(data, { sort: { by: "date", descending: true } }), "c b a");
  assert.equal(show(data, { sort: { by: "type", descending: false } }), "b a c");
});

test("Recent always starts with the newest", () => {
  const data = drive(Array.from({ length: 150 }, (_, i) => file(`f${i}`, { uploadDate: new Date(2026, 0, 1, 0, i).toISOString() })));
  const ids = show(data, { view: "recent" }).split(" ");
  assert.equal(ids[0], "f149");
  assert.equal(ids.length, 100);
});

test("the storage is summed up by type, largest first", () => {
  const data = drive([file("v", { name: "v.mp4", mimeType: "video/mp4", size: 700 }), file("p", { name: "p.pdf", mimeType: "application/pdf", size: 100 }), file("d", { name: "d.docx", mimeType: "", size: 100 }), file("t", { size: 100, trashed: true })]);
  assert.deepEqual(storageByType(data), [{ type: "video", size: 700, count: 1 }, { type: "document", size: 200, count: 2 }]);
});

test("a file's pieces are the parts Telegram stores it in", () => {
  assert.equal(piecesOf(0), 0);
  assert.equal(piecesOf(1), 1);
  assert.equal(piecesOf(512 * 1024), 1);
  assert.equal(piecesOf(512 * 1024 + 1), 2);
});

test("the tile of a file fills up with its size, and never overflows", () => {
  const sizes = [0, 1, 3e6, 30e6, 300e6, 2000 * 1024 * 1024, 4000 * 1024 * 1024];
  const cells = sizes.map((size) => tileCells(size, 60));
  assert.deepEqual(cells, [...cells].sort((a, b) => a - b));
  assert.equal(cells[0], 0);
  assert.equal(cells[1], 1);
  assert.equal(cells.at(-2), 60);
  assert.equal(cells.at(-1), 60);
});

test("files that aren't in the drive are searched and sorted the same way", () => {
  const files = [{ name: "b.txt", size: 1, uploadDate: "2026-01-02" }, { name: "a.txt", size: 9, uploadDate: "2026-01-01" }, { name: "c.jpg", size: 5, uploadDate: "2026-01-03" }];
  const names = (options) => arrange(files, options).map((f) => f.name);
  assert.deepEqual(names({ search: "", sort: { by: "date", descending: true } }), ["c.jpg", "b.txt", "a.txt"]);
  assert.deepEqual(names({ search: "TXT", sort: { by: "size", descending: false } }), ["b.txt", "a.txt"]);
});

test("the largest files can be narrowed down by kind and size", () => {
  const data = normalizeIndex({ folders: [], files: [
    { id: "a", name: "a.pdf", size: 5 }, { id: "b", name: "b.docx", size: 50 }, { id: "c", name: "c.mp4", size: 500 }, { id: "d", name: "d.mp4", size: 900, trashed: true }, { id: "e", name: "e.xyz", size: 70 },
  ] });
  const names = (options) => largest(data, options).map((f) => f.name);
  assert.deepEqual(names({ type: "all", atLeast: 0 }), ["c.mp4", "e.xyz", "b.docx", "a.pdf"]);
  assert.deepEqual(names({ type: "document", atLeast: 0 }), ["b.docx", "a.pdf"]);
  assert.deepEqual(names({ type: "all", atLeast: 60 }), ["c.mp4", "e.xyz"]);
  assert.deepEqual(names({ type: "other", atLeast: 0 }), ["e.xyz"]);
});

test("folders are listed as a tree, for choosing one", () => {
  const folder = (id, name, parentId, more) => ({ id, name, parentId, ...more });
  const data = drive([], [folder("b", "Beta", "root"), folder("a", "Alpha", "root"), folder("b2", "part 10", "b"), folder("b1", "part 2", "b"), folder("deep", "Deep", "b1"), folder("t", "Thrown", "root", { trashed: true }), folder("in", "Inside", "t")]);
  const tree = (options) => folderTree(data, options).map(({ folder: { name }, depth }) => `${depth} ${name}`);
  assert.deepEqual(tree(), ["0 My Drive", "1 Alpha", "1 Beta", "2 part 2", "3 Deep", "2 part 10"]);
  assert.deepEqual(tree({ without: ["b1", "a"] }), ["0 My Drive", "1 Beta", "2 part 10"], "a folder can't go into itself");
});

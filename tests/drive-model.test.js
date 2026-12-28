import test from "node:test";
import assert from "node:assert/strict";
import * as model from "../js/drive-model.js";

const NOW = "2026-12-28T10:00:00.000Z";
const file = (id, extra = {}) => ({ id, name: `${id}.txt`, size: 10, mimeType: "text/plain", folderId: "root", messageId: Number(id.replace(/\D/g, "")) || 1, chatId: "me", uploadDate: NOW, starred: false, trashed: false, type: "text", ...extra });
const folder = (id, parentId = "root", extra = {}) => ({ id, name: id, parentId, createdDate: NOW, color: "#ffab00", ...extra });
const drive = (files = [], folders = []) => ({ files, folders: [{ id: "root", name: "My Drive", parentId: null, createdDate: NOW, color: "#0088cc" }, ...folders] });
const ids = (list) => list.map((x) => x.id).sort();

// ---------------------------------------------------------------- reading

test("an index written by the old version is read unchanged", () => {
  const old = drive([file("f1", { starred: true, folderId: "a" })], [folder("a")]);
  assert.deepEqual(model.normalizeIndex(JSON.parse(JSON.stringify(old))), old);
});

test("something that is not an index is refused instead of being taken for an empty drive", () => {
  for (const broken of [null, [], "x", {}, { files: [] }, { files: {}, folders: [] }]) {
    assert.throws(() => model.normalizeIndex(broken), /index/i, JSON.stringify(broken));
  }
});

test("damaged entries are repaired and nothing is dropped", () => {
  const data = model.normalizeIndex({
    files: [
      file("f1", { name: undefined, size: "abc", mimeType: null }),
      file("f2", { folderId: "gone" }),
      file("f3", { folderId: "gone", trashed: true, originalFolderId: "gone" }),
      { ...file("f4"), id: 42 },
    ],
    folders: [folder("a", "gone"), folder("b", "root", { color: `red" onmouseover="alert(1)`, name: 7 })],
    note: "kept",
  });
  assert.equal(data.files.length, 4);
  assert.deepEqual([data.files[0].name, data.files[0].size, data.files[0].type], ["Untitled", 0, "file"]);
  assert.equal(data.files[1].folderId, "root", "a file in a missing folder would be invisible");
  assert.equal(data.files[3].id, "42");
  assert.ok(data.folders.some((f) => f.id === "root"), "My Drive always exists");
  assert.equal(data.folders.find((f) => f.id === "a").parentId, "root");
  assert.match(data.folders.find((f) => f.id === "b").color, /^#[0-9a-f]{6}$/i);
  assert.equal(data.folders.find((f) => f.id === "b").name, "7");
  assert.equal(data.note, "kept");
});

test("folders that contain each other are put back under My Drive", () => {
  const data = model.normalizeIndex(drive([], [folder("a", "b"), folder("b", "a"), folder("c", "c"), folder("ok", "a")]));
  for (const id of ["a", "b", "c", "ok"]) assert.equal(model.pathOf(data, id)[0].id, "root", id);
});

test("types are derived again, so office files stored as plain files become documents", () => {
  const data = model.normalizeIndex(drive([file("f1", { name: "cv.docx", mimeType: "", type: "file" })]));
  assert.equal(data.files[0].type, "document");
});

// ---------------------------------------------------------------- merging

test("changes from two devices are combined", () => {
  const base = drive([file("f1"), file("f2"), file("f3")], [folder("a")]);
  const local = structuredClone(base), remote = structuredClone(base);
  local.files[0].name = "renamed here.txt";
  local.files.push(file("f10"));
  local.files = local.files.filter((f) => f.id !== "f2");
  remote.files[0].starred = true;
  remote.files.push(file("f20"));
  remote.files = remote.files.filter((f) => f.id !== "f3");
  remote.folders.push(folder("b"));

  const merged = model.mergeIndexes(base, local, remote);
  assert.deepEqual(ids(merged.files), ["f1", "f10", "f20"]);
  assert.deepEqual(ids(merged.folders), ["a", "b", "root"]);
  const f1 = merged.files.find((f) => f.id === "f1");
  assert.equal(f1.name, "renamed here.txt");
  assert.equal(f1.starred, true);
});

test("when both devices changed the same field, this device wins", () => {
  const base = drive([file("f1")]), local = structuredClone(base), remote = structuredClone(base);
  local.files[0].name = "here"; remote.files[0].name = "there";
  assert.equal(model.mergeIndexes(base, local, remote).files[0].name, "here");
});

test("a field that was removed stays removed", () => {
  const base = drive([file("f1", { trashed: true, trashedDate: NOW, originalFolderId: "root" })]);
  const local = structuredClone(base), remote = structuredClone(base);
  model.restoreItems(local, ["f1"]);
  remote.files[0].starred = true;
  const merged = model.mergeIndexes(base, local, remote).files[0];
  assert.equal(merged.trashed, false);
  assert.equal("trashedDate" in merged, false);
  assert.equal(merged.starred, true);
});

test("a file moved here into a folder that was deleted elsewhere stays reachable", () => {
  const base = drive([file("f1")], [folder("a")]), local = structuredClone(base), remote = structuredClone(base);
  local.files[0].folderId = "a";
  remote.folders = remote.folders.filter((f) => f.id !== "a");
  assert.equal(model.mergeIndexes(base, local, remote).files[0].folderId, "root");
});

test("unknown top-level data survives a merge", () => {
  const base = { ...drive(), v: 1, x: "old" }, local = { ...drive(), v: 1, x: "mine" }, remote = { ...drive(), v: 2, x: "old", y: true };
  const merged = model.mergeIndexes(base, local, remote);
  assert.deepEqual([merged.v, merged.x, merged.y], [2, "mine", true]);
});

// ---------------------------------------------------------------- tree

test("pathOf and subtreeIds follow the folder tree", () => {
  const data = drive([], [folder("a"), folder("b", "a"), folder("c", "b"), folder("z")]);
  assert.deepEqual(model.pathOf(data, "c").map((f) => f.id), ["root", "a", "b", "c"]);
  assert.deepEqual(model.pathOf(data, "missing").map((f) => f.id), ["root"]);
  assert.deepEqual([...model.subtreeIds(data, "a")].sort(), ["a", "b", "c"]);
});

test("folder totals include everything below, but nothing from the trash", () => {
  const data = drive(
    [file("f1", { folderId: "a" }), file("f2", { folderId: "b", size: 5 }), file("f3", { folderId: "b", trashed: true }), file("f4", { folderId: "t" })],
    [folder("a"), folder("b", "a"), folder("t", "a", { trashed: true })],
  );
  const totals = model.folderTotals(data);
  assert.deepEqual(totals.get("a"), { files: 2, bytes: 15 });
  assert.deepEqual(totals.get("b"), { files: 1, bytes: 5 });
});

test("ensureFolderPath reuses folders whatever the case and creates missing ones", () => {
  const data = drive([], [folder("a", "root", { name: "Photos" })]);
  const id = model.ensureFolderPath(data, ["photos", "2026", " "], "root");
  assert.deepEqual(model.pathOf(data, id).map((f) => f.name), ["My Drive", "Photos", "2026"]);
  assert.equal(model.ensureFolderPath(data, ["PHOTOS", "2026"], "root"), id);
  assert.equal(data.folders.length, 3);
});

test("ensureFolderPath does not put files into a folder that is in the trash", () => {
  const data = drive([], [folder("a", "root", { name: "Photos", trashed: true })]);
  assert.notEqual(model.ensureFolderPath(data, ["Photos"], "root"), "a");
});

test("addFolder refuses empty and duplicate names", () => {
  const data = drive([], [folder("a", "root", { name: "Work" })]);
  assert.throws(() => model.addFolder(data, { name: "  ", parentId: "root" }), /name/i);
  assert.throws(() => model.addFolder(data, { name: "work", parentId: "root" }), /already/i);
  assert.equal(model.addFolder(data, { name: "work", parentId: "a", color: "#111111" }).parentId, "a");
});

// ---------------------------------------------------------------- changes

test("moving skips what is already there and never puts a folder into itself", () => {
  const data = drive([file("f1"), file("f2", { folderId: "b" })], [folder("a"), folder("b", "a")]);
  assert.deepEqual(model.moveItems(data, ["f1", "f2", "a"], "b"), { moved: [{ id: "f1", from: "root" }], refused: ["a"] });
  assert.equal(data.files[0].folderId, "b");
  assert.equal(data.folders.find((f) => f.id === "a").parentId, "root");
});

test("a trashed folder disappears with its content and comes back exactly as it was", () => {
  const data = drive([file("f1", { folderId: "b" }), file("f2", { folderId: "b", trashed: true }), file("f3")], [folder("a"), folder("b", "a")]);
  const before = structuredClone(data);
  model.trashItems(data, ["a"], NOW);
  assert.deepEqual(ids(model.liveFiles(data)), ["f3"]);
  assert.deepEqual(ids(model.liveFolders(data)), ["root"]);
  assert.deepEqual(model.trashContents(data), { files: [data.files[1]], folders: [data.folders.find((f) => f.id === "a")] });
  model.restoreItems(data, ["a"]);
  assert.deepEqual(data, before);
});

test("a restored file goes back to its folder, or to My Drive when that is gone or in the trash", () => {
  const data = drive([file("f1", { folderId: "a" }), file("f2", { folderId: "b" }), file("f3", { folderId: "a" })], [folder("a"), folder("b")]);
  model.trashItems(data, ["f1", "f2", "f3"], NOW);
  data.folders = data.folders.filter((f) => f.id !== "b");
  model.restoreItems(data, ["f1", "f2"]);
  model.trashItems(data, ["a"], NOW);
  model.restoreItems(data, ["f3"]);
  assert.deepEqual(data.files.map((f) => f.folderId), ["a", "root", "root"]);
  assert.ok(data.files.every((f) => !f.trashed && !("trashedDate" in f) && !("originalFolderId" in f)));
});

test("files trashed by the old version, whose folder it threw away, can be restored", () => {
  const data = drive([file("f1", { folderId: "old", trashed: true, originalFolderId: "old" })]);
  model.restoreItems(data, ["f1"]);
  assert.equal(data.files[0].folderId, "root");
});

test("deleting a file and its copy together also deletes the message", () => {
  const data = drive([file("f7"), file("f8", { messageId: 7 }), file("f9", { messageId: 7 })]);
  assert.deepEqual(model.planDeletion(data, ["f7"]).messageIds, [], "a copy still needs the message");
  const plan = model.planDeletion(data, ["f7", "f8", "f9"]);
  assert.deepEqual(plan.messageIds, [7]);
  model.removeItems(data, plan);
  assert.deepEqual(data.files, []);
});

test("deleting a folder takes everything in it, but leaves files that were trashed on their own", () => {
  const data = drive([file("f1", { folderId: "b" }), file("f2", { folderId: "b", trashed: true }), file("f3")], [folder("a"), folder("b", "a")]);
  const plan = model.planDeletion(data, ["a"]);
  assert.deepEqual([plan.fileIds, [...plan.folderIds].sort(), plan.messageIds], [["f1"], ["a", "b"], [1]]);
  model.removeItems(data, plan);
  assert.deepEqual(ids(data.files), ["f2", "f3"]);
  assert.deepEqual(ids(data.folders), ["root"]);
});

test("My Drive itself can't be moved, trashed or deleted", () => {
  const data = drive([file("f1")], [folder("a")]);
  const before = structuredClone(data);
  model.moveItems(data, ["root"], "a");
  model.trashItems(data, ["root"], NOW);
  model.removeItems(data, model.planDeletion(data, ["root"]));
  assert.deepEqual(data, before);
});

test("a copy shares the message, gets its own id and a free name", () => {
  const data = drive([file("f1", { name: "a.txt", starred: true })]);
  const first = model.copyFile(data, "f1", NOW), second = model.copyFile(data, "f1", NOW);
  assert.deepEqual([first.name, second.name], ["Copy of a.txt", "Copy of a (2).txt"]);
  assert.equal(first.messageId, 1);
  assert.equal(first.starred, false);
  assert.equal(new Set(data.files.map((f) => f.id)).size, 3);
});

test("renaming refuses empty names and a folder name that is taken", () => {
  const data = drive([file("f1")], [folder("a", "root", { name: "One" }), folder("b", "root", { name: "Two" })]);
  assert.throws(() => model.renameItem(data, "f1", "  "), /name/i);
  assert.throws(() => model.renameItem(data, "b", "ONE"), /already/i);
  model.renameItem(data, "b", "two");
  model.renameItem(data, "f1", " new.txt ");
  assert.equal(data.folders.find((f) => f.id === "b").name, "two");
  assert.equal(data.files[0].name, "new.txt");
});

test("files that only an older index knows are found, together with their folders", () => {
  const current = drive([file("f1"), file("f2")]);
  const older = drive([file("f1"), file("f3", { folderId: "b" }), file("f4", { trashed: true }), file("f5", { messageId: 2 })], [folder("a"), folder("b", "a"), folder("empty")]);
  const missing = model.missingFrom(current, older);
  assert.deepEqual(ids(missing.files), ["f3"], "trashed files and messages that are listed already don't count");
  model.addMissing(current, missing);
  assert.deepEqual(model.pathOf(current, "b").map((f) => f.id), ["root", "a", "b"]);
  assert.equal(current.folders.some((f) => f.id === "empty"), false);
  assert.deepEqual(ids(current.files), ["f1", "f2", "f3"]);
});

test("adding missing files twice doesn't duplicate them", () => {
  const current = drive(), older = drive([file("f3", { folderId: "a" })], [folder("a")]);
  const missing = model.missingFrom(current, older);
  model.addMissing(current, missing);
  model.addMissing(current, missing);
  assert.deepEqual([ids(current.files), ids(current.folders)], [["f3"], ["a", "root"]]);
});

test("importing lists files of the chat once, and brings nothing in twice", () => {
  const data = model.normalizeIndex({ ...model.emptyIndex(), files: [{ id: "known", name: "known", messageId: 5, folderId: "root" }] });
  const remote = [5, 6].map((messageId) => ({ id: `tg_${messageId}`, messageId, name: `${messageId}.pdf`, size: 9, mimeType: "application/pdf", type: "pdf", uploadDate: "2026-01-01T00:00:00.000Z", isRemote: true, message: {} }));
  assert.equal(model.importFiles(data, remote, { chatId: "me" }), 1);
  assert.equal(model.importFiles(data, remote, { chatId: "me" }), 0);
  const [, added] = data.files;
  assert.match(added.id, /^[a-z0-9]{10,}$/);
  assert.deepEqual({ ...added, id: "" }, {
    id: "", name: "6.pdf", size: 9, mimeType: "application/pdf", folderId: "root", messageId: 6, chatId: "me",
    uploadDate: "2026-01-01T00:00:00.000Z", starred: false, trashed: false, type: "pdf",
  });
});

test("a file that lies in the trash can be imported again", () => {
  const data = model.normalizeIndex({ ...model.emptyIndex(), files: [{ id: "gone", name: "a", messageId: 5, folderId: "root", trashed: true }] });
  assert.equal(model.importFiles(data, [{ messageId: 5, name: "a", size: 1, mimeType: "", type: "file", uploadDate: "" }], { chatId: "me" }), 1);
});

test("a new file gets a free name and a folder that exists", () => {
  const data = model.normalizeIndex({ ...model.emptyIndex(), files: [{ id: "a", name: "A.txt", messageId: 1, folderId: "root" }] });
  const added = model.addFile(data, { name: "a.txt", size: 4, mimeType: "text/plain", folderId: "gone", messageId: 2, chatId: "me" });
  assert.deepEqual([added.name, added.folderId, added.type, added.starred, added.trashed], ["a (2).txt", "root", "text", false, false]);
  assert.equal(data.files.at(-1), added);
});

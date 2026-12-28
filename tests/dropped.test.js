import test from "node:test";
import assert from "node:assert/strict";
import { readDrop, readPicked } from "../js/dropped.js";

const fileEntry = (name) => ({ isFile: true, name, file: (resolve) => resolve({ name, size: 1 }) });
const lockedEntry = (name) => ({ isFile: true, name, file: (_, reject) => reject(new Error("locked")) });
const folderEntry = (name, children, batch = 100) => ({
  isDirectory: true, name,
  createReader() {
    let at = 0;
    return { readEntries(resolve) { resolve(children.slice(at, at += batch)); } };
  },
});
const drop = (entries) => ({ items: entries.map((entry) => ({ kind: "file", webkitGetAsEntry: () => entry, getAsFile: () => null })) });
const names = ({ files }) => files.map(({ file, folder }) => [...folder, file.name].join("/"));

test("dropped files and folders keep their structure", async () => {
  const result = await readDrop(drop([fileEntry("a.txt"), folderEntry("work", [fileEntry("b.txt"), folderEntry("deep", [fileEntry("c.txt")])])]));
  assert.deepEqual(names(result), ["a.txt", "work/b.txt", "work/deep/c.txt"]);
});

test("empty folders are kept too", async () => {
  const { folders } = await readDrop(drop([folderEntry("empty", []), folderEntry("work", [folderEntry("also empty", [])])]));
  assert.deepEqual(folders, [["empty"], ["work", "also empty"]]);
});

test("a large folder is read to its end, although browsers give it out in parts", async () => {
  const many = Array.from({ length: 250 }, (_, i) => fileEntry(`${i}.jpg`));
  assert.equal((await readDrop(drop([folderEntry("photos", many)]))).files.length, 250);
});

test("files that can't be read are named instead of being skipped silently", async () => {
  const result = await readDrop(drop([folderEntry("work", [fileEntry("a.txt"), lockedEntry("b.txt")])]));
  assert.deepEqual(names(result), ["work/a.txt"]);
  assert.deepEqual(result.unreadable, ["work/b.txt"]);
});

test("the browser empties a drop as soon as the event is over, so everything is taken at once", async () => {
  const transfer = drop([fileEntry("a.txt"), fileEntry("b.txt")]);
  const reading = readDrop(transfer);
  transfer.items.length = 0;
  assert.deepEqual(names(await reading), ["a.txt", "b.txt"]);
});

test("things that aren't files are ignored", async () => {
  const transfer = { items: [{ kind: "string", webkitGetAsEntry: () => null, getAsFile: () => null }] };
  assert.deepEqual(await readDrop(transfer), { files: [], folders: [], unreadable: [] });
});

test("browsers without folder support still give the files", async () => {
  const transfer = { items: [{ kind: "file", getAsFile: () => ({ name: "a.txt" }) }] };
  assert.deepEqual(names(await readDrop(transfer)), ["a.txt"]);
});

test("files from the folder picker know where they were", () => {
  const picked = [{ name: "a.txt", webkitRelativePath: "work/deep/a.txt" }, { name: "b.txt", webkitRelativePath: "" }];
  assert.deepEqual(names(readPicked(picked)), ["work/deep/a.txt", "b.txt"]);
});

test("a file that lies in no folder of this computer, like a picture from another page, is taken as well", async () => {
  const picture = new File(["x"], "picture.png");
  const items = [{ kind: "file", webkitGetAsEntry: () => null, getAsFile: () => picture }];
  assert.deepEqual(await readDrop({ items }), { files: [{ file: picture, folder: [] }], folders: [], unreadable: [] });
});

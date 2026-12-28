// Reads what the user drops on the page or picks in a dialog, including folders with everything in them.
//
// The result: { files: [{ file, folder: ["work", "deep"] }], folders: [["work", "empty"]], unreadable: ["work/x.txt"] }

const readFile = (entry) => new Promise((resolve, reject) => { entry.file(resolve, reject); });

/** Browsers give out the content of a folder in parts, and an empty part marks the end. */
async function readFolder(entry) {
  const reader = entry.createReader();
  const children = [];
  for (;;) {
    const part = await new Promise((resolve, reject) => { reader.readEntries(resolve, reject); });
    if (!part.length) return children;
    children.push(...part);
  }
}

/** @param {DataTransfer} transfer of a "drop" event. Call this in the event itself: afterwards it is empty. */
export async function readDrop(transfer) {
  // What comes from another page or a mail lies in no folder of this computer, and is a file without an entry.
  const items = [...transfer.items].filter((item) => item.kind === "file").map((item) => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  const result = { files: [], folders: [], unreadable: [] };

  async function visit(entry, folder) {
    try {
      if (entry.isFile) {
        result.files.push({ file: await readFile(entry), folder });
        return;
      }
      const path = [...folder, entry.name], children = await readFolder(entry);
      if (!children.length) result.folders.push(path);
      for (const child of children) await visit(child, path);
    } catch (error) {
      console.warn(`Can't read ${entry.name}:`, error);
      result.unreadable.push([...folder, entry.name].join("/"));
    }
  }

  for (const { entry, file } of items) {
    if (entry) await visit(entry, []);
    else result.files.push({ file, folder: [] });
  }
  return result;
}

/** @param {Iterable<File>} files from a file or folder input */
export const readPicked = (files) => ({
  files: [...files].map((file) => ({ file, folder: (file.webkitRelativePath || "").split("/").slice(0, -1).filter(Boolean) })),
  folders: [],
  unreadable: [],
});

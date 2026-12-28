// What each view of the drive shows, in which order. Pure functions without a page.
import { liveFiles, liveFolders, trashContents } from "./drive-model.js";

export const PIECE = 512 * 1024; // Telegram stores files in pieces of this size
const MOST_PIECES = 4000;        // a file of 2 GB
const RECENT = 100;

const TYPES_OF_VIEW = { images: ["image"], videos: ["video"], audio: ["audio"], documents: ["document", "pdf", "text"] };

// Numeric, so that "photo 2" comes before "photo 10".
const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a, b) => compare(a.name, b.name);
const ORDERS = {
  name: byName,
  size: (a, b) => a.size - b.size,
  date: (a, b) => new Date(a.uploadDate) - new Date(b.uploadDate),
  type: (a, b) => compare(a.type, b.type),
};

function sorted(files, { by, descending }) {
  const direction = descending ? -1 : 1;
  return [...files].sort((a, b) => direction * ORDERS[by](a, b) || byName(a, b));
}

function matcher(search) {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return ({ name }) => { const text = name.toLowerCase(); return words.every((word) => text.includes(word)); };
}

/** Files that match a search, in the wanted order. */
export const arrange = (files, { search, sort }) => sorted(files.filter(matcher(search)), sort);

/**
 * Folders and files of a view. A search in My Drive looks into all folders, elsewhere it narrows the view.
 * @param {object} options
 * @param {string} options.view
 * @param {string} options.folder the open folder of My Drive
 * @param {string} options.search
 * @param {{ by: "name" | "date" | "size" | "type", descending: boolean }} options.sort
 */
export function list(data, { view, folder, search, sort }) {
  const matches = matcher(search), isSearch = Boolean(search.trim());
  let folders = [], files;
  if (view === "trash") {
    ({ folders, files } = trashContents(data));
  } else {
    files = liveFiles(data);
    if (view === "files") {
      folders = liveFolders(data).filter((f) => (isSearch ? f.parentId : f.parentId === folder));
      if (!isSearch) files = files.filter((f) => f.folderId === folder);
    } else if (view === "starred") {
      files = files.filter((f) => f.starred);
    } else if (view in TYPES_OF_VIEW) {
      files = files.filter((f) => TYPES_OF_VIEW[view].includes(f.type));
    }
  }
  return {
    folders: folders.filter(matches).sort(byName),
    files: view === "recent" ? arrange(files, { search, sort: { by: "date", descending: true } }).slice(0, RECENT) : arrange(files, { search, sort }),
  };
}

/**
 * All live folders from top to bottom as an indented list.
 * @param {{ without?: string[] }} [options] folders that are left out together with everything in them
 * @returns {{ folder, depth: number }[]}
 */
export function folderTree(data, { without = [] } = {}) {
  const skipped = new Set(without), children = Map.groupBy(liveFolders(data).sort(byName), (f) => f.parentId);
  const visit = (folder, depth) => (skipped.has(folder.id) ? [] : [{ folder, depth }, ...(children.get(folder.id) || []).flatMap((child) => visit(child, depth + 1))]);
  return children.get(null).flatMap((top) => visit(top, 0));
}

/** The groups people think in: a PDF is a document. */
export const groupOf = (type) => (type === "pdf" ? "document" : type === "file" ? "other" : type);

/** Size and number of the live files of each group, largest first. */
export function storageByType(data) {
  const groups = new Map();
  for (const file of liveFiles(data)) {
    const type = groupOf(file.type), group = groups.get(type) || { type, size: 0, count: 0 };
    group.size += file.size;
    group.count++;
    groups.set(type, group);
  }
  return [...groups.values()].sort((a, b) => b.size - a.size);
}

/** Live files of one kind ("all" for every kind) from a size on, the largest first. */
export const largest = (data, { type, atLeast }) => sorted(
  liveFiles(data).filter((file) => file.size >= atLeast && (type === "all" || groupOf(file.type) === type)),
  { by: "size", descending: true },
);

export const piecesOf = (size) => Math.ceil(size / PIECE);

/** How many of `max` cells a file's tile shows. Logarithmic: otherwise only films would show any. */
export function tileCells(size, max) {
  const pieces = piecesOf(size);
  if (!pieces) return 0;
  return Math.min(max, 1 + Math.round((max - 1) * Math.log(pieces) / Math.log(MOST_PIECES)));
}

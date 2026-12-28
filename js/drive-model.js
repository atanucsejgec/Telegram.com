// The content of a drive as plain data, and the rules for changing it. No DOM, no network.
//
// { files:   [{ id, name, size, mimeType, folderId, messageId, chatId, uploadDate, starred, trashed, type,
//               trashedDate?, originalFolderId? }],
//   folders: [{ id, name, parentId, createdDate, color, trashed?, trashedDate? }] }
//
// Only the top folder of a deleted tree is marked as trashed. What it contains is hidden with it
// and comes back with it. An empty file has no message, because Telegram can't store one.
import { fileType, uniqueName } from "./helpers.js";

export const ROOT = "root";
export const FOLDER_COLORS = ["#ffab00", "#ff4466", "#e91e63", "#9c27b0", "#673ab7", "#3f51b5", "#2196f3", "#0088cc", "#009688", "#00d68f", "#8bc34a", "#ff9800", "#795548", "#607d8b"];

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 11);

const rootFolder = () => ({ id: ROOT, name: "My Drive", parentId: null, createdDate: new Date().toISOString(), color: "#0088cc" });
export const emptyIndex = () => ({ files: [], folders: [rootFolder()] });

const byId = (list) => new Map(list.map((item) => [item.id, item]));
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

// ==================== READING ====================

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value, fallback) => (value === undefined || value === null || value === "" ? fallback : String(value));

/**
 * Checks an index that comes from Telegram and repairs what would break the app.
 * Other people can write to a shared channel, so nothing in it may be trusted.
 * Unknown fields are kept, and no file is dropped.
 */
export function normalizeIndex(raw) {
  if (!isRecord(raw) || !Array.isArray(raw.files) || !Array.isArray(raw.folders)) {
    throw new Error("The drive index is damaged.");
  }

  const folders = raw.folders.filter(isRecord).map((folder) => ({
    ...folder,
    id: text(folder.id, newId()),
    name: text(folder.name, "Untitled folder"),
    color: /^#[0-9a-f]{6}$/i.test(folder.color) ? folder.color : FOLDER_COLORS[0],
  }));
  if (!folders.some((f) => f.id === ROOT)) folders.unshift(rootFolder());
  repairTree(folders);

  const folderIds = new Set(folders.map((f) => f.id));
  const files = raw.files.filter(isRecord).map((file) => {
    const name = text(file.name, "Untitled");
    const messageId = Number(file.messageId);
    return {
      ...file,
      id: text(file.id, newId()),
      name,
      size: Number.isFinite(file.size) && file.size > 0 ? file.size : 0,
      mimeType: text(file.mimeType, "application/octet-stream"),
      messageId: Number.isSafeInteger(messageId) && messageId > 0 ? messageId : null,
      // A live file in a folder that no longer exists could never be seen again.
      folderId: file.trashed || folderIds.has(file.folderId) ? file.folderId : ROOT,
      type: fileType(file.mimeType, name),
    };
  });
  return { ...raw, files, folders };
}

/** Gives every folder a way up to My Drive: replaces missing parents and cuts circles. */
function repairTree(folders) {
  const all = byId(folders);
  for (const folder of folders) {
    if (folder.id === ROOT) folder.parentId = null;
    else if (!all.has(folder.parentId)) folder.parentId = ROOT;
  }
  for (const folder of folders) {
    const seen = new Set();
    let above = all.get(folder.parentId);
    while (above && above !== folder && !seen.has(above)) {
      seen.add(above);
      above = all.get(above.parentId);
    }
    if (above === folder) folder.parentId = ROOT;
  }
}

// ==================== MERGING ====================

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** `theirs`, with every field that was changed here since `base`. */
function mergeFields(base, ours, theirs) {
  const merged = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(ours)])) {
    if (same(ours[key], base[key])) continue;
    if (key in ours) merged[key] = ours[key];
    else delete merged[key];
  }
  return merged;
}

function mergeLists(base, ours, theirs) {
  const before = byId(base), here = byId(ours), there = byId(theirs);
  const merged = [];
  for (const their of theirs) {
    const our = here.get(their.id), old = before.get(their.id);
    if (our) merged.push(old ? mergeFields(old, our, their) : our);
    else if (!old) merged.push(their); // new on the other side; otherwise it was deleted here
  }
  for (const our of ours) {
    if (!there.has(our.id) && !before.has(our.id)) merged.push(our); // new here; otherwise it was deleted there
  }
  return merged;
}

/** Combines the changes made here and on another device since both had `base`. */
export function mergeIndexes(base, local, remote) {
  const rest = ({ files, folders, ...others }) => others;
  return normalizeIndex({
    ...mergeFields(rest(base), rest(local), rest(remote)),
    files: mergeLists(base.files, local.files, remote.files),
    folders: mergeLists(base.folders, local.folders, remote.folders),
  });
}

/** Files (and the folders they need) that `older` lists and `current` doesn't know at all. */
export function missingFrom(current, older) {
  const knownIds = new Set(current.files.map((f) => f.id));
  const knownMessages = new Set(current.files.map((f) => f.messageId));
  const files = liveFiles(older).filter((f) => f.messageId && !knownIds.has(f.id) && !knownMessages.has(f.messageId));
  const present = byId(current.folders);
  const needed = new Map();
  for (const file of files) for (const folder of pathOf(older, file.folderId)) if (!present.has(folder.id)) needed.set(folder.id, folder);
  return { files, folders: [...needed.values()] };
}

export function addMissing(data, { files, folders }) {
  const added = (list, known) => { const ids = new Set(known.map((x) => x.id)); return structuredClone(list.filter((x) => !ids.has(x.id))); };
  data.folders.push(...added(folders, data.folders));
  repairTree(data.folders);
  const live = new Set(liveFolders(data).map((f) => f.id));
  for (const file of added(files, data.files)) data.files.push({ ...file, folderId: live.has(file.folderId) ? file.folderId : ROOT });
}

// ==================== TREE ====================

/** The given folders and everything below them. */
function withSubfolders(data, startIds) {
  const children = new Map();
  for (const folder of data.folders) {
    if (!children.has(folder.parentId)) children.set(folder.parentId, []);
    children.get(folder.parentId).push(folder.id);
  }
  const ids = new Set(startIds);
  for (const id of ids) for (const child of children.get(id) || []) ids.add(child); // a Set also visits what is added on the way
  return ids;
}

export const subtreeIds = (data, folderId) => withSubfolders(data, [folderId]);

/** Folders from My Drive down to the given one. An unknown folder gives My Drive alone. */
export function pathOf(data, folderId) {
  const all = byId(data.folders);
  const path = [];
  for (let folder = all.get(folderId) || all.get(ROOT); folder; folder = all.get(folder.parentId)) path.unshift(folder);
  return path;
}

const hiddenFolderIds = (data) => withSubfolders(data, data.folders.filter((f) => f.trashed).map((f) => f.id));

export function liveFolders(data) {
  const hidden = hiddenFolderIds(data);
  return data.folders.filter((f) => !hidden.has(f.id));
}

export function liveFiles(data) {
  const hidden = hiddenFolderIds(data);
  return data.files.filter((f) => !f.trashed && !hidden.has(f.folderId));
}

/** What the Trash lists: files and folders that were thrown away themselves. */
export const trashContents = (data) => ({
  files: data.files.filter((f) => f.trashed),
  folders: data.folders.filter((f) => f.trashed),
});

/** All files below a folder, without those that were thrown away on their own. */
export function filesInside(data, folderId) {
  const ids = subtreeIds(data, folderId);
  return data.files.filter((f) => !f.trashed && ids.has(f.folderId));
}

/** Number and size of the live files below each folder. */
export function folderTotals(data) {
  const parents = new Map(data.folders.map((f) => [f.id, f.parentId]));
  const totals = new Map(data.folders.map((f) => [f.id, { files: 0, bytes: 0 }]));
  for (const file of liveFiles(data)) {
    for (let id = file.folderId; totals.has(id); id = parents.get(id)) {
      totals.get(id).files++;
      totals.get(id).bytes += file.size;
    }
  }
  return totals;
}

// ==================== CHANGES ====================

const findFolder = (data, name, parentId) => data.folders.find((f) => f.parentId === parentId && !f.trashed && sameName(f.name, name));

export function addFolder(data, { name, parentId, color = FOLDER_COLORS[0] }) {
  const clean = name.trim();
  if (!clean) throw new Error("Enter a folder name.");
  if (findFolder(data, clean, parentId)) throw new Error(`A folder named "${clean}" already exists here.`);
  const folder = { id: newId(), name: clean, parentId, createdDate: new Date().toISOString(), color };
  data.folders.push(folder);
  return folder;
}

/** Id of the folder at `parts` below `parentId`. Missing folders are created. */
export function ensureFolderPath(data, parts, parentId) {
  for (const part of parts) {
    const name = part.trim();
    if (!name) continue;
    const color = FOLDER_COLORS[Math.floor(Math.random() * FOLDER_COLORS.length)];
    parentId = (findFolder(data, name, parentId) || addFolder(data, { name, parentId, color })).id;
  }
  return parentId;
}

/** Moves files and folders. A folder is refused when the target lies inside it. */
export function moveItems(data, ids, targetId) {
  if (!liveFolders(data).some((f) => f.id === targetId)) throw new Error("That folder no longer exists.");
  const wanted = new Set(ids);
  const moved = [], refused = [];
  for (const file of data.files) {
    if (!wanted.has(file.id) || file.folderId === targetId) continue;
    moved.push({ id: file.id, from: file.folderId });
    file.folderId = targetId;
  }
  for (const folder of data.folders) {
    if (!wanted.has(folder.id) || folder.id === ROOT || folder.parentId === targetId) continue;
    if (subtreeIds(data, folder.id).has(targetId)) {
      refused.push(folder.id);
    } else {
      moved.push({ id: folder.id, from: folder.parentId });
      folder.parentId = targetId;
    }
  }
  return { moved, refused };
}

export function trashItems(data, ids, now = new Date().toISOString()) {
  const wanted = new Set(ids);
  for (const file of data.files) {
    if (wanted.has(file.id) && !file.trashed) Object.assign(file, { trashed: true, trashedDate: now, originalFolderId: file.folderId });
  }
  for (const folder of data.folders) {
    if (wanted.has(folder.id) && folder.id !== ROOT && !folder.trashed) Object.assign(folder, { trashed: true, trashedDate: now });
  }
}

/** Puts items back where they were, or into My Drive if that place is gone or in the trash itself. */
export function restoreItems(data, ids) {
  const wanted = new Set(ids);
  const restored = data.folders.filter((f) => wanted.has(f.id) && f.trashed);
  for (const folder of restored) {
    delete folder.trashed;
    delete folder.trashedDate;
  }
  const isLive = () => { const live = new Set(liveFolders(data).map((f) => f.id)); return (id) => live.has(id); };
  const hasParent = isLive();
  for (const folder of restored) if (!hasParent(folder.parentId)) folder.parentId = ROOT;

  const canHold = isLive();
  for (const file of data.files) {
    if (!wanted.has(file.id) || !file.trashed) continue;
    const home = file.originalFolderId ?? file.folderId;
    file.trashed = false;
    file.folderId = canHold(home) ? home : ROOT;
    delete file.trashedDate;
    delete file.originalFolderId;
  }
}

/**
 * Lists what goes when `ids` are deleted for good, without changing anything.
 * `messageIds` leaves out messages that a remaining copy still needs.
 */
export function planDeletion(data, ids) {
  const wanted = new Set(ids);
  const folderIds = withSubfolders(data, data.folders.filter((f) => wanted.has(f.id) && f.id !== ROOT).map((f) => f.id));
  const isDoomed = (file) => wanted.has(file.id) || (!file.trashed && folderIds.has(file.folderId));
  const needed = new Set(data.files.filter((f) => !isDoomed(f)).map((f) => f.messageId));
  const doomed = data.files.filter(isDoomed);
  return {
    fileIds: doomed.map((f) => f.id),
    folderIds: [...folderIds],
    messageIds: [...new Set(doomed.map((f) => f.messageId))].filter((id) => id && !needed.has(id)),
  };
}

export function removeItems(data, { fileIds, folderIds }) {
  const files = new Set(fileIds), folders = new Set(folderIds);
  data.files = data.files.filter((f) => !files.has(f.id));
  data.folders = data.folders.filter((f) => !folders.has(f.id));
}

const namesIn = (data, folderId) => new Set(data.files.filter((f) => f.folderId === folderId && !f.trashed).map((f) => f.name.toLowerCase()));

/** Lists a file that was just uploaded. Its folder may have been deleted in the meantime. */
export function addFile(data, { name, size, mimeType, folderId, messageId, chatId }) {
  const home = liveFolders(data).some((f) => f.id === folderId) ? folderId : ROOT;
  const file = {
    id: newId(), name: uniqueName(name, namesIn(data, home)), size, mimeType, folderId: home, messageId, chatId,
    uploadDate: new Date().toISOString(), starred: false, trashed: false, type: fileType(mimeType, name),
  };
  data.files.push(file);
  return file;
}

/** Adds a second entry for the same Telegram message. */
export function copyFile(data, id, now = new Date().toISOString()) {
  const original = data.files.find((f) => f.id === id);
  const copy = { ...original, id: newId(), name: uniqueName(`Copy of ${original.name}`, namesIn(data, original.folderId)), uploadDate: now, starred: false };
  data.files.push(copy);
  return copy;
}

/** Lists files that are in the storage chat already. Returns how many were new. */
export function importFiles(data, files, { chatId, folderId = ROOT }) {
  const listed = new Set(liveFiles(data).map((f) => f.messageId));
  const added = files.filter((f) => !listed.has(f.messageId));
  for (const { name, size, mimeType, type, messageId, uploadDate } of added) {
    data.files.push({ id: newId(), name, size, mimeType, folderId, messageId, chatId, uploadDate, starred: false, trashed: false, type });
  }
  return added.length;
}

export function renameItem(data, id, name) {
  const clean = name.trim();
  if (!clean) throw new Error("Enter a name.");
  const folder = data.folders.find((f) => f.id === id);
  if (folder) {
    const twin = findFolder(data, clean, folder.parentId);
    if (twin && twin !== folder) throw new Error(`A folder named "${clean}" already exists here.`);
  }
  const item = folder || data.files.find((f) => f.id === id);
  if (!item) throw new Error("This item no longer exists.");
  item.name = clean;
  if (!folder) item.type = fileType(item.mimeType, clean);
}

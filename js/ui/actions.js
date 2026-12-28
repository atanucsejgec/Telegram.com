// What happens when the user chooses something for files and folders.
import { messageLink } from "../choices.js";
import { forwardFile } from "../chats.js";
import { deleteForever, deleteFromTelegram } from "../deletion.js";
import {
  ROOT, addFolder, copyFile, filesInside, folderTotals, importFiles, liveFolders, moveItems, pathOf, planDeletion, renameItem, restoreItems, trashItems,
} from "../drive-model.js";
import { readPicked } from "../dropped.js";
import { fmtBytes, splitName } from "../helpers.js";
import { archiveOf, archiveOfFiles } from "../jobs.js";
import { piecesOf } from "../listing.js";
import { explainError } from "../retry.js";
import { $, html, onAction } from "./dom.js";
import { ask, askText, openDialog, openMenu, tell, toast } from "./layers.js";
import { chooseChat, chooseFolder, colorFields } from "./pickers.js";
import { kindOf } from "./kinds.js";

const isFolder = (item) => !("messageId" in item);
const idsOf = (items) => items.map((item) => item.id);
const count = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** “name” for one item, otherwise a number. */
function named(items) {
  if (items.length === 1) return `“${items[0].name}”`;
  const folders = items.filter(isFolder).length;
  return count(items.length, !folders ? "file" : folders === items.length ? "folder" : "item");
}

const fullDate = (value) => new Date(value).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });

export class Actions {
  #drive; #jobs; #places; #files; #openFile; #onSent;

  /**
   * @param {object} options
   * @param {object} options.drive
   * @param {import("../jobs.js").Jobs} options.jobs
   * @param {import("../navigator.js").Navigator} options.places
   * @param {import("./files.js").FilesScreen} options.files
   * @param {(file: object) => void} options.openFile shows a preview
   * @param {() => void} options.onSent a file was sent to a chat
   */
  constructor({ drive, jobs, places, files, openFile, onSent }) {
    this.#drive = drive;
    this.#jobs = jobs;
    this.#places = places;
    this.#files = files;
    this.#openFile = openFile;
    this.#onSent = onSent;

    onAction({
      openUpload: (button) => openMenu(this.#uploadEntries(), { below: button, label: "Upload" }),
      openAdd: (button) => openMenu([...this.#uploadEntries(), this.#newFolderEntry()], { below: button, label: "Add" }),
      newFolder: () => this.newFolder(),
    });
    for (const input of [$("#pick-files"), $("#pick-folder")]) {
      input.addEventListener("change", () => {
        const picked = readPicked(input.files);
        input.value = ""; // so that the same file can be chosen again
        this.upload(picked);
      });
    }
  }

  /** Does what the user has chosen, by its name in choices.js. */
  run(name, items, options) { return this.#attempt(name, () => this[name](items, options)); }

  async #attempt(name, action) {
    try {
      await action();
    } catch (error) {
      console.error(`${name}:`, error);
      toast(explainError(error), { kind: "error" });
    }
  }

  get #data() { return this.#drive.store.data; }

  // ==================== ADDING ====================

  /** The folder that new files and folders go into. */
  get target() {
    const { view, folder } = this.#files.place;
    return view === "files" && liveFolders(this.#data).some((f) => f.id === folder) ? folder : ROOT;
  }

  get targetName() { return pathOf(this.#data, this.target).at(-1).name; }

  #uploadEntries() {
    const hint = `into “${this.targetName}”`;
    return [
      { icon: "file", label: "Upload files", hint, keys: "Ctrl U", run: () => this.pickFiles() },
      { icon: "folder-up", label: "Upload a folder", hint, run: () => $("#pick-folder").click() },
    ];
  }

  #newFolderEntry() { return { icon: "new-folder", label: "New folder", run: () => this.newFolder() }; }

  pickFiles() { $("#pick-files").click(); }

  /** @param {{ files, folders, unreadable }} dropped comes from dropped.js */
  upload({ files, folders, unreadable }, folderId = this.target) {
    if (files.length || folders.length) this.#jobs.upload({ files, folders }, folderId);
    if (unreadable.length) {
      tell({
        title: `${count(unreadable.length, "file")} couldn't be read`,
        body: html`<p>The browser wasn't allowed to open ${unreadable.length === 1 ? "it" : "them"}, or ${unreadable.length === 1 ? "it was" : "they were"} moved. Everything else is being uploaded.</p>
          <ul class="names">${unreadable.slice(0, 50).map((path) => html`<li>${path}</li>`)}</ul>`,
      });
    }
  }

  newFolder() {
    const { store } = this.#drive, parentId = this.target;
    let folder;
    askText({
      title: parentId === ROOT ? "New folder" : `New folder in “${this.targetName}”`, label: "Name", yes: "Create", extra: colorFields(),
      submit: (name, form) => {
        folder = store.update((data) => addFolder(data, { name, parentId, color: form.get("color") }));
        this.#files.toReveal = folder.id;
        this.#places.go({ view: "files", folder: parentId });
      },
    });
  }

  /** The menu of the empty space between the files. */
  background(_, { at }) {
    const { canPost } = this.#drive;
    openMenu([
      ...(canPost && this.#files.place.view !== "trash" ? [this.#newFolderEntry(), ...this.#uploadEntries(), "line"] : []),
      { icon: "checks", label: "Select all", keys: "Ctrl A", run: () => this.#files.selection.all() },
    ], { at, label: "Actions" });
  }

  // ==================== OPENING AND GETTING ====================

  open([item]) {
    if (!isFolder(item)) return this.#openFile(item);
    if (item.trashed) return toast("Restore this folder to open it.", { action: { label: "Restore", run: () => this.run("restore", [item]) } });
    this.#places.go({ view: "files", folder: item.id });
  }

  /** Opens the folder that an item is in, and marks the item there. */
  locate([item]) {
    this.#files.toReveal = item.id;
    this.#places.go({ view: "files", folder: isFolder(item) ? item.parentId : item.folderId });
  }

  download(items) {
    if (items.length === 1 && !isFolder(items[0])) return this.#jobs.download(items[0]);
    const zip = () => this.#jobs.downloadZip(items[0].isRemote ? archiveOfFiles(items) : archiveOf(this.#data, idsOf(items)));
    if (items.some(isFolder)) return zip();
    const { close } = openDialog({
      title: `Download ${count(items.length, "file")}`,
      body: html`<div class="big-choices">
        <button class="big-choice" value="zip" autofocus><b>As one ZIP file</b><small>All of them in one archive, ${fmtBytes(items.reduce((sum, file) => sum + file.size, 0))}</small></button>
        <button class="big-choice" value="files"><b>As separate files</b><small>The browser may ask whether this page may download several files</small></button></div>`,
      onSubmit: (_, button) => {
        close();
        if (button.value === "zip") this.#attempt("download", zip);
        else for (const file of items) this.#attempt("download", () => this.#jobs.download(file, { ask: false }));
      },
    });
  }

  // ==================== SHARING ====================

  async send([file]) {
    const { client, peer } = this.#drive;
    const chat = await chooseChat(client, { title: `Send “${file.name}”`, yes: "Send" });
    if (!chat) return;
    await forwardFile(client, peer, file.messageId, chat);
    this.#onSent();
    toast(`“${file.name}” was sent to ${chat.title}.`, { kind: "success", action: { label: "Open the chat", run: () => this.#places.go({ view: "messenger", chat: chat.id }) } });
  }

  copyLink([file]) {
    const link = new URL(location.pathname, location.href);
    link.searchParams.set("file", file.id);
    return this.#copy(link.href, this.#drive.chat === "me" ? "Link copied. It opens the file in browsers that are logged in to your account." : "Link copied. It opens the file for everybody who uses this drive.");
  }

  copyMessageLink([file]) {
    const isPublic = Boolean(this.#drive.peer.username);
    return this.#copy(messageLink(this.#drive, file.messageId), isPublic ? "Link copied. Anybody can open it in Telegram." : "Link copied. Members of the channel can open it in Telegram.");
  }

  async #copy(text, message) {
    try {
      await navigator.clipboard.writeText(text);
      toast(message, { kind: "success" });
    } catch {
      askText({ title: "Copy this link", label: "The browser didn't allow copying it for you", value: text, yes: "Done", submit: () => {} });
    }
  }

  // ==================== CHANGING ====================

  rename([item]) {
    const base = isFolder(item) ? item.name : splitName(item.name)[0];
    askText({
      title: `Rename ${isFolder(item) ? "folder" : "file"}`, label: "Name", value: item.name, yes: "Rename", selection: [0, base.length],
      submit: (name) => this.#drive.store.update((data) => renameItem(data, item.id, name)),
    });
  }

  colour([folder]) {
    const { close } = openDialog({
      title: `Colour of “${folder.name}”`, body: colorFields(folder.color),
      buttons: html`<button type="button" class="button quiet" data-close>Cancel</button><button class="button main">Save</button>`,
      onSubmit: (form) => {
        close();
        this.#drive.store.update((data) => { for (const f of data.folders) if (f.id === folder.id) f.color = form.get("color"); });
      },
    });
  }

  async move(items) {
    const homes = new Set(items.map((item) => (isFolder(item) ? item.parentId : item.folderId)));
    const target = await chooseFolder(this.#data, {
      title: `Move ${named(items)}`, yes: "Move here", without: idsOf(items.filter(isFolder)), current: homes.size === 1 ? [...homes][0] : null,
    });
    if (target) this.moveTo(items, target);
  }

  /** Moves items, also after they were dragged onto a folder. */
  moveTo(items, target) {
    const { store } = this.#drive;
    const { moved, refused } = store.update((data) => moveItems(data, idsOf(items), target));
    const { name } = pathOf(this.#data, target).at(-1);
    if (refused.length) toast("A folder can't be moved into itself.", { kind: "warning" });
    if (!moved.length) return;
    const movedIds = new Set(moved.map((m) => m.id));
    toast(`${named(items.filter((item) => movedIds.has(item.id)))} moved to “${name}”.`, {
      kind: "success",
      action: { label: "Undo", run: () => this.run("moveBack", moved) },
    });
  }

  moveBack(moved) {
    this.#drive.store.update((data) => {
      const live = new Set(liveFolders(data).map((f) => f.id));
      for (const { id, from } of moved) if (live.has(from)) moveItems(data, [id], from);
    });
  }

  duplicate([file]) {
    const copy = this.#drive.store.update((data) => copyFile(data, file.id));
    this.#files.reveal(copy.id);
    toast(`“${copy.name}” was made. Both share one file in Telegram, so the copy takes no space.`, { kind: "success" });
  }

  star(items) { this.#setStar(items, true); }
  unstar(items) { this.#setStar(items, false); }

  #setStar(items, starred) {
    const ids = new Set(idsOf(items));
    this.#drive.store.update((data) => { for (const file of data.files) if (ids.has(file.id)) file.starred = starred; });
  }

  import(files) {
    const { store, chat } = this.#drive;
    const fresh = files.filter((file) => !file.isListed);
    const added = store.update((data) => importFiles(data, fresh, { chatId: chat }));
    toast(`${added === 1 ? named(fresh) : count(added, "file")} added to My Drive.`, { kind: "success", action: { label: "Show", run: () => this.#places.go({ view: "files", folder: ROOT }) } });
  }

  details([item]) {
    const { title } = this.#drive, data = this.#data;
    const where = item.isRemote ? title : pathOf(data, isFolder(item) ? item.parentId : item.folderId).map((f) => f.name).join(" / ");
    const rows = isFolder(item) ? this.#folderRows(item) : [
      ["Kind", `${kindOf(item.type)} (${item.mimeType || "unknown type"})`],
      ["Size", item.size ? `${fmtBytes(item.size)}, ${item.size.toLocaleString("en-US")} bytes` : "Empty"],
      item.size && ["Pieces", `${count(piecesOf(item.size), "piece")} of up to 512 KB`],
      ["Added", fullDate(item.uploadDate)],
      item.messageId && ["Message", `Number ${item.messageId} in ${title}`],
    ];
    tell({
      title: item.name,
      body: html`<dl class="details">${[["Place", where], ...rows].filter(Boolean).map(([term, value]) => html`<div><dt>${term}</dt><dd>${value}</dd></div>`)}</dl>`,
    });
  }

  #folderRows(folder) {
    const { files, bytes } = folderTotals(this.#data).get(folder.id) || { files: 0, bytes: 0 };
    return [["Contains", files ? `${count(files, "file")}, ${fmtBytes(bytes)}` : "No files"], ["Created", fullDate(folder.createdDate)]];
  }

  // ==================== THROWING AWAY ====================

  trash(items) {
    const { store } = this.#drive, ids = idsOf(items);
    store.update((data) => trashItems(data, ids));
    toast(`${named(items)} moved to the trash.`, { action: { label: "Undo", run: () => this.run("putBack", ids) } });
  }

  putBack(ids) { this.#drive.store.update((data) => restoreItems(data, ids)); }

  restore(items) {
    this.putBack(idsOf(items));
    toast(`${named(items)} restored.`, { kind: "success", action: items.length === 1 && { label: "Show", run: () => this.run("showRestored", items) } });
  }

  /** The item may have gone to another folder than the one it came from. */
  showRestored([{ id }]) {
    const item = [...this.#data.files, ...this.#data.folders].find((i) => i.id === id);
    if (item) this.locate([item]);
  }

  async deleteForever(items) {
    const { store, client, peer, isBot } = this.#drive;
    const files = items.flatMap((item) => (isFolder(item) ? filesInside(this.#data, item.id) : [item]));
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    const { messageIds } = planDeletion(this.#data, idsOf(items));
    const isSure = await ask({
      title: `Delete ${named(items)} for good?`,
      text: messageIds.length ? `This deletes ${count(files.length, "file")} (${fmtBytes(bytes)}) from Telegram. It can't be undone.` : "It can't be undone.",
      yes: "Delete for good", isDangerous: true,
    });
    if (!isSure) return;
    if (messageIds.length > 100) toast(`Deleting ${count(files.length, "file")}…`);
    const { failed } = await deleteForever({ store, client, peer, isBot }, idsOf(items));
    this.#reportDeletion(items, failed);
  }

  async deleteFromTelegram(files) {
    const { store, client, peer, isBot, title } = this.#drive, listed = files.filter((file) => file.isListed).length;
    const isSure = await ask({
      title: `Delete ${named(files)} from Telegram?`,
      text: `${files.length === 1 ? "It disappears" : "They disappear"} from the chat “${title}”${listed ? " and from your drive" : ""}. This can't be undone.`,
      yes: "Delete", isDangerous: true,
    });
    if (!isSure) return;
    const { deletedIds, failed } = await deleteFromTelegram({ store, client, peer, isBot }, files);
    this.#files.forgetChatFiles(deletedIds);
    this.#reportDeletion(files, failed);
  }

  #reportDeletion(items, failed) {
    if (!failed.length) return toast(`${named(items)} deleted.`, { kind: "success" });
    tell({
      title: `${count(failed.length, "file")} couldn't be deleted`,
      body: html`<ul class="names">${failed.slice(0, 100).map(({ name, reason }) => html`<li><b>${name}</b><small>${reason}</small></li>`)}</ul>`,
    });
  }
}

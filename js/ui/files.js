// The files of the drive or of the storage chat, as tiles or as a list, with everything that selects them.
import { choicesFor } from "../choices.js";
import { filesInside, folderTotals, liveFiles, pathOf } from "../drive-model.js";
import { fmtBytes, fmtDate, splitName } from "../helpers.js";
import { arrange, list, tileCells } from "../listing.js";
import { explainError } from "../retry.js";
import { Selection } from "../selection.js";
import { ChatFiles } from "../telegram-files.js";
import { $, $$, html, icon, onAction, patchList, render } from "./dom.js";
import { colourOf } from "./kinds.js";
import { openMenu } from "./layers.js";
import { nameOfView } from "./shell.js";

const STEP = 120;             // items that are added whenever the end comes near
const LINGER = 120;           // ms that an item must be on the screen before its picture is loaded
const LONG_PRESS = 450;       // ms
const CELLS = 60, COLUMNS = 12;
const WITH_PICTURE = new Set(["image", "video", "audio", "pdf", "document"]); // Telegram may have a preview of these

const SORTS = [
  ["name", false, "Name, A to Z"], ["name", true, "Name, Z to A"], ["date", true, "Newest first"], ["date", false, "Oldest first"],
  ["size", true, "Largest first"], ["size", false, "Smallest first"], ["type", false, "Kind of file"],
];

const OR_DROP = matchMedia("(pointer: fine)").matches ? ", or drop them anywhere on this page" : "";
const EMPTY = {
  files: ["drive", "Nothing here yet", `Upload files or whole folders${OR_DROP}.`],
  folder: ["folder-line", "This folder is empty", `Upload files${OR_DROP}.`],
  recent: ["recent", "Nothing here yet", "The files you add last appear here."],
  starred: ["starred", "No stars yet", "Give a star to files you need often. They stay in their folders and appear here as well."],
  images: ["images", "No images", "Pictures from all folders appear here."],
  videos: ["videos", "No videos", "Videos from all folders appear here."],
  audio: ["audio", "No audio", "Music and recordings from all folders appear here."],
  documents: ["documents", "No documents", "PDFs, office files and texts from all folders appear here."],
  trash: ["trash", "The trash is empty", "What you move to the trash waits here until you restore it or delete it for good."],
  telegram: ["telegram", "No files in this chat", "Files that you send to your storage chat with any Telegram app appear here."],
};

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const isFolder = (item) => !("messageId" in item);

/** Letters for the tile of a file that has no picture. */
function extensionOf(name) {
  const extension = splitName(name)[1].slice(1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(extension) ? extension : "file";
}

export class FilesScreen {
  selection = new Selection(() => this.#showSelection());
  /** Id of an item that is marked as soon as the next place is shown. */
  toReveal = null;
  #drive; #thumbnails; #navigator; #run;
  #place = { view: "files", folder: "root" };
  #search = "";
  #layout = localStorage.getItem("tgDriveLayout") === "rows" ? "rows" : "tiles";
  #sorts = { drive: { by: "name", descending: false }, telegram: { by: "date", descending: true } };
  #items = new Map();   // what is on the screen: id -> file or folder
  #visible = STEP;      // how many of them are drawn
  #focused = null;      // id of the item that the arrow keys start from
  #chatFiles = null; #isSearchingChat = false; #hasFoundNone = false; #chatError = null;
  #totals = null; #paths = new Map();       // sizes of folders and names of folders, for one drawing
  #pictures; #end;                          // watch what comes onto the screen
  #title = $("#title-line"); #content = $("#content");

  /**
   * @param {object} options
   * @param {object} options.drive
   * @param {import("../thumbnails.js").Thumbnails} options.thumbnails
   * @param {import("../navigator.js").Navigator} options.places
   * @param {(name: string, items: object[]) => void} options.run does what the user has chosen
   */
  constructor({ drive, thumbnails, places, run }) {
    this.#drive = drive;
    this.#thumbnails = thumbnails;
    this.#navigator = places;
    this.#run = run;
    this.#build();
    this.#listen();
  }

  get place() { return this.#place; }
  get isAcross() { return this.#place.view !== "files" || Boolean(this.#search); }
  get selected() { return this.selection.ids.map((id) => this.#items.get(id)); }

  /** The files on the screen in their order, for going through them in the preview. */
  get files() { return [...this.#items.values()].filter((item) => !isFolder(item)); }

  // ==================== STRUCTURE ====================

  #build() {
    render(this.#content, html`
      <div class="tools">
        <p class="count" role="status"></p>
        <button class="button quiet" data-do="chooseSort" aria-haspopup="menu"></button>
        <div class="layouts" role="group" aria-label="Layout">
          <button class="icon-button" data-do="setLayout" data-layout="tiles" title="Tiles">${icon("grid", "Tiles")}</button>
          <button class="icon-button" data-do="setLayout" data-layout="rows" title="List">${icon("rows", "List")}</button>
        </div>
      </div>
      <div class="head" role="group" aria-label="Sort by">
        <button data-do="sortBy" data-by="name">Name</button><span class="head-place">Folder</span>
        <button data-do="sortBy" data-by="size">Size</button><button data-do="sortBy" data-by="date">Added</button>
      </div>
      <section class="folders"><h2 id="folders-title">Folders</h2><div class="items" role="grid" aria-labelledby="folders-title" aria-multiselectable="true"></div></section>
      <section class="files"><h2 id="files-title">Files</h2><div class="items" role="grid" aria-labelledby="files-title" aria-multiselectable="true"></div></section>
      <div class="empty"></div>
      <div class="end"></div>`);
    this.#pictures = new IntersectionObserver((entries) => entries.forEach((entry) => this.#lingers(entry)), { root: this.#content, rootMargin: "150px" });
    this.#end = new IntersectionObserver((entries) => { if (entries.at(-1).isIntersecting) this.#showMore(); }, { root: this.#content, rootMargin: "900px" });
  }

  // ==================== SHOWING ====================

  /** Shows another place, or another search in the same one. */
  show(place, search) {
    const isNew = place.view !== this.#place.view || place.folder !== this.#place.folder;
    if (isNew || search !== this.#search) {
      this.#visible = STEP;
      this.#content.scrollTop = 0;
      this.#focused = null;
      this.selection.clear();
    }
    this.#place = place;
    this.#search = search;
    if (place.view === "telegram" && !this.#chatFiles) this.reloadChat();
    this.draw();
    if (this.toReveal) this.reveal(this.toReveal);
    this.toReveal = null;
  }

  /** Draws again after the drive has changed. */
  draw() {
    const { view } = this.#place, { folders, files } = this.#listed();
    const all = [...folders, ...files];
    this.#items = new Map(all.map((item) => [item.id, item]));
    this.#totals = folders.length ? folderTotals(this.#drive.store.data) : null;
    this.#paths = new Map();

    const drawn = all.slice(0, this.#visible), row = (item) => ({ key: item.id, markup: isFolder(item) ? this.#folder(item) : this.#file(item) });
    const parts = [$(".folders", this.#content), $(".files", this.#content)];
    const focused = document.activeElement?.closest(".item")?.dataset.key;
    patchList($(".items", parts[0]), drawn.filter(isFolder).map(row));
    patchList($(".items", parts[1]), drawn.filter((item) => !isFolder(item)).map(row));
    parts[0].hidden = !folders.length;
    parts[1].hidden = !files.length;
    parts[1].classList.toggle("alone", !folders.length);
    for (const grid of $$(".items", this.#content)) grid.dataset.layout = this.#layout;
    this.#content.dataset.layout = this.#layout;
    this.#content.classList.toggle("across", this.isAcross && view !== "telegram");

    this.#drawTools(folders, files);
    this.#drawEmpty(all.length === 0);
    this.selection.show(all.map((item) => item.id));
    this.#showSelection();
    if (focused && !document.activeElement?.closest(".item")) this.#elementOf(focused)?.focus({ preventScroll: true });
    this.#watchPictures();
    const end = $(".end", this.#content);
    this.#end.unobserve(end); // starting afresh tells whether the end is still in sight
    this.#end.observe(end);
  }

  #listed() {
    const { view } = this.#place, search = this.#search;
    if (view !== "telegram") return list(this.#drive.store.data, { ...this.#place, search, sort: this.#sort });
    const { data } = this.#drive.store, idsOf = (files) => new Set(files.map((f) => f.messageId)), listed = idsOf(liveFiles(data)), known = idsOf(data.files);
    const files = (this.#chatFiles?.files || []).map((file) => ({ ...file, isListed: listed.has(file.messageId), isInTrash: known.has(file.messageId) && !listed.has(file.messageId) }));
    return { folders: [], files: arrange(files, { search, sort: this.#sort }) };
  }

  get #sort() { return this.#sorts[this.#place.view === "telegram" ? "telegram" : "drive"]; }

  #folder(folder) {
    const { files, bytes } = this.#totals.get(folder.id) || { files: 0, bytes: 0 };
    const inFolder = folder.trashed ? filesInside(this.#drive.store.data, folder.id).length : files;
    const inside = inFolder ? plural(inFolder, "file") : "Empty";
    return html`<div class="item folder" role="row" tabindex="-1" draggable="true" ${!folder.trashed && html`data-drop="${folder.id}"`} title="${folder.name}">
      <span class="picture" role="gridcell" style="color:${folder.color}">${icon("folder")}</span>
      <span class="name" role="gridcell"><b>${folder.name}</b><small>${this.#pathNote(folder.parentId)}${inside}</small></span>
      <span class="where" role="gridcell">${this.#folderName(folder.parentId)}</span>
      <span class="size" role="gridcell">${bytes ? fmtBytes(bytes) : ""}</span>
      <span class="date" role="gridcell">${fmtDate(folder.trashedDate || folder.createdDate)}</span>
      ${this.#moreButton(folder)}</div>`;
  }

  #file(file) {
    const cells = tileCells(file.size, CELLS), date = fmtDate(file.trashedDate || file.uploadDate);
    const size = file.size ? fmtBytes(file.size) : "Empty", path = this.#pathNote(file.folderId);
    const isMissing = file.isRemote && !file.isListed;
    const facts = path ? (this.#place.view === "recent" ? date : size) : isMissing ? size : `${size} · ${date}`; // more would be cut off
    return html`<div class="item file" role="row" tabindex="-1" draggable="${String(!file.isRemote && !file.trashed)}" title="${file.name}">
      <span class="picture" role="gridcell" style="--kind:${colourOf(file.type)};--full:${Math.floor(cells / COLUMNS)};--rest:${cells % COLUMNS}">
        <span class="extension">${extensionOf(file.name)}</span><span class="pieces" aria-hidden="true"></span>${file.type === "video" && html`<span class="play-sign">${icon("play")}</span>`}</span>
      <span class="name" role="gridcell"><b>${file.name}</b><small>${file.isListed && html`<span class="listed">${icon("check", "In My Drive")}</span>`}${isMissing && html`<span class="missing">${file.isInTrash ? "In the trash" : "Not in drive"}</span> · `}${path}${facts}</small></span>
      <span class="where" role="gridcell">${file.isRemote ? "" : this.#folderName(file.folderId)}</span>
      <span class="size" role="gridcell">${size}</span>
      <span class="date" role="gridcell">${date}</span>
      ${file.starred && html`<span class="star">${icon("starred-on", "Starred")}</span>`}
      ${this.#moreButton(file)}</div>`;
  }

  #moreButton(item) {
    return html`<span class="more" role="gridcell"><button class="icon-button small" data-do="itemMenu" tabindex="-1" aria-haspopup="menu" aria-label="Actions for ${item.name}">${icon("more")}</button></span>`;
  }

  #folderName(folderId) {
    if (!this.#paths.has(folderId)) this.#paths.set(folderId, pathOf(this.#drive.store.data, folderId).at(-1).name);
    return this.#paths.get(folderId);
  }

  /** Where files of many folders stand side by side, each one says which folder it is in. */
  #pathNote(folderId) {
    return this.isAcross && this.#place.view !== "telegram" && folderId && html`<span class="path-note">${this.#folderName(folderId)} · </span>`;
  }

  #drawTools(folders, files) {
    const bytes = files.reduce((sum, file) => sum + file.size, 0), { view } = this.#place;
    $(".tools", this.#content).hidden = !this.#items.size && view !== "telegram";
    const count = [folders.length && plural(folders.length, "folder"), files.length && plural(files.length, "file")].filter(Boolean).join(" and ");
    render($(".count", this.#content), html`${count}${bytes > 0 && html`<span class="count-size">, ${fmtBytes(bytes)}</span>`}${view === "telegram" && this.#chatStatus()}`);
    const { by, descending } = this.#sort;
    const button = $("[data-do=chooseSort]", this.#content);
    button.hidden = view === "recent";
    render(button, html`${SORTS.find((s) => s[0] === by && s[1] === descending)?.[2] || "Kind of file"}${icon("down")}`);
    for (const option of $$("[data-do=setLayout]", this.#content)) option.setAttribute("aria-pressed", String(option.dataset.layout === this.#layout));
    $(".head", this.#content).hidden = this.#layout !== "rows" || !this.#items.size;
    for (const column of $$(".head button", this.#content)) {
      const isActive = column.dataset.by === by && view !== "recent";
      column.disabled = view === "recent";
      render(column, html`${{ name: "Name", size: "Size", date: "Added" }[column.dataset.by]}${isActive && icon(descending ? "arrow-down" : "arrow-up", descending ? "descending" : "ascending")}`);
    }
  }

  #drawEmpty(isEmpty) {
    const place = $(".empty", this.#content), { view, folder } = this.#place;
    const isSearching = view === "telegram" && this.#isSearchingChat, failed = view === "telegram" && this.#chatError;
    place.hidden = !isEmpty;
    if (!isEmpty) return;
    if (isSearching) return render(place, html`<p class="waiting">Looking for files in ${this.#drive.title}…</p>`);
    if (failed) return render(place, html`${icon("warning")}<h2>The files couldn't be loaded</h2><p>${failed}</p><button class="button" data-do="moreChatFiles">Try again</button>`);
    if (this.#search) {
      return render(place, html`${icon("search")}<h2>Nothing found for “${this.#search}”</h2><p>${view === "files" ? "The search looked at the names in all folders." : `The search looked at the names in ${nameOfView(view)}.`}</p>
        <button class="button" data-do="clearSearch">Clear the search</button>`);
    }
    const [symbol, title, text] = EMPTY[view === "files" && folder !== "root" ? "folder" : view];
    render(place, html`${icon(symbol)}<h2>${title}</h2><p>${text}</p>${view === "files" && this.#drive.canPost && html`<button class="button outline" data-do="openUpload" aria-haspopup="menu">${icon("upload")}Choose files</button>`}`);
  }

  // ==================== TITLE LINE AND SELECTION ====================

  #drawTitle() {
    const { view, folder } = this.#place, { data } = this.#drive.store, { canPost } = this.#drive;
    if (this.selection.size) return this.#drawSelectionBar();
    const path = view === "files" && !this.#search ? pathOf(data, folder) : [];
    const title = this.#search ? `Search in ${nameOfView(view)}` : path.at(-1)?.name || nameOfView(view);
    render(this.#title, html`
      ${path.length > 1 && html`<button class="icon-button up" data-do="goFolder" data-folder="${path.at(-2).id}" title="Back to ${path.at(-2).name}">${icon("back", `Back to ${path.at(-2).name}`)}</button>`}
      <nav class="crumbs" aria-label="Path"><ol>
        ${path.slice(0, -1).map((step) => html`<li><button data-do="goFolder" data-folder="${step.id}" data-drop="${step.id}">${step.name}</button>${icon("right")}</li>`)}
        <li class="here"><h1>${title}</h1></li></ol></nav>
      ${canPost && ["files", "recent", "starred", "images", "videos", "audio", "documents"].includes(view) && html`
        <button class="button outline desk-only" data-do="newFolder">${icon("new-folder")}New folder</button>
        <button class="button main desk-only" data-do="openUpload" aria-haspopup="menu">${icon("upload")}Upload${icon("down")}</button>`}
      ${canPost && view === "trash" && this.#items.size > 0 && html`<button class="button outline" data-do="emptyTrash">${icon("trash")}Empty the trash</button>`}`);
  }

  get #context() {
    const { isBot, canPost, chat, peer } = this.#drive;
    return { isBot, canPost, hasMessageLinks: chat.startsWith("-100") || Boolean(peer?.username), isAcross: this.isAcross && this.#place.view !== "telegram" };
  }

  #drawSelectionBar() {
    const items = this.selected, bytes = items.reduce((sum, item) => sum + (isFolder(item) ? this.#totals?.get(item.id)?.bytes || 0 : item.size), 0);
    const all = choicesFor(items, this.#context).filter((choice) => choice !== "line");
    const inBar = ["download", "import", "move", "star", "unstar", "restore", "trash", "deleteForever", "deleteFromTelegram"];
    render(this.#title, html`<div class="selection" role="toolbar" aria-label="Selected items">
      <button class="icon-button" data-do="clearSelection" title="Clear the selection">${icon("close", "Clear the selection")}</button>
      <p class="selection-count"><b>${items.length} selected</b>${bytes > 0 && html`<small>${fmtBytes(bytes)}</small>`}</p>
      ${inBar.map((name) => all.find((choice) => choice.name === name)).filter(Boolean).map(({ name, label, icon: symbol, isDangerous }) => html`
        <button class="button quiet ${isDangerous && "dangerous"}" data-do="choose" data-choice="${name}" title="${label}">${icon(symbol)}<span>${label}</span></button>`)}
      <button class="icon-button" data-do="selectionMenu" aria-haspopup="menu" title="More actions">${icon("more", "More actions")}</button></div>`);
  }

  /** Marks the selected items without drawing all of them again. */
  #showSelection() {
    for (const element of this.#elements()) element.setAttribute("aria-selected", String(this.selection.has(element.dataset.key)));
    this.#content.classList.toggle("selecting", this.selection.size > 0);
    this.#drawTitle();
    this.#placeTabStop();
  }

  #elements() { return $$(".item", this.#content); }
  #elementOf(id) { return this.#elements().find((element) => element.dataset.key === id); }

  /** Exactly one item can be reached with Tab. The arrow keys lead to the others. */
  #placeTabStop() {
    const elements = this.#elements(), current = elements.find((e) => e.dataset.key === this.#focused) || elements[0];
    for (const element of elements) element.tabIndex = element === current ? 0 : -1;
  }

  /** Entries of a menu with everything that can be done with the items. */
  entriesFor(items) {
    return choicesFor(items, this.#context).map((choice) => (choice === "line" ? choice : { ...choice, run: () => this.#run(choice.name, items) }));
  }

  #menu(items, place) { openMenu(this.entriesFor(items), { ...place, label: "Actions" }); }

  // ==================== MOUSE, TOUCH AND KEYBOARD ====================

  #listen() {
    onAction({
      goFolder: (button) => this.#navigator.go({ view: "files", folder: button.dataset.folder }),
      clearSelection: () => this.selection.clear(),
      choose: (button) => this.#run(button.dataset.choice, this.selected),
      selectionMenu: (button) => this.#menu(this.selected, { below: button }),
      itemMenu: (button) => {
        const { key } = button.closest(".item").dataset;
        if (!this.selection.has(key)) this.selection.only(key);
        this.#menu(this.selected, { below: button });
      },
      chooseSort: (button) => openMenu(SORTS.map(([by, descending, label]) => ({
        label, isChecked: this.#sort.by === by && this.#sort.descending === descending, run: () => this.#setSort({ by, descending }),
      })), { below: button, label: "Sort" }),
      sortBy: ({ dataset: { by } }) => this.#setSort({ by, descending: this.#sort.by === by ? !this.#sort.descending : by !== "name" }),
      setLayout: ({ dataset: { layout } }) => {
        this.#layout = layout;
        localStorage.setItem("tgDriveLayout", layout);
        this.draw();
      },
      moreChatFiles: () => this.#loadChat(),
      emptyTrash: () => this.#run("deleteForever", [...this.#items.values()]),
    });

    const content = this.#content;
    let pointer = "mouse", press = null, wasLongPress = false;
    const endPress = () => { clearTimeout(press?.timer); press = null; };
    content.addEventListener("pointerdown", (event) => {
      pointer = event.pointerType;
      wasLongPress = false;
      const item = event.target.closest(".item");
      if (!item) return;
      item.draggable = pointer === "mouse" && item.draggable; // a finger that rests on an item selects it
      if (pointer === "mouse" || event.target.closest("button")) return;
      press = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
        wasLongPress = true;
        navigator.vibrate?.(10);
        this.selection.toggle(item.dataset.key);
      }, LONG_PRESS) };
    });
    content.addEventListener("pointermove", ({ clientX, clientY }) => { if (press && Math.hypot(clientX - press.x, clientY - press.y) > 10) endPress(); });
    for (const event of ["pointerup", "pointercancel"]) content.addEventListener(event, endPress);

    content.addEventListener("click", (event) => {
      if (event.target.closest("button, a")) return;
      const id = event.target.closest(".item")?.dataset.key;
      if (wasLongPress) wasLongPress = false;
      else if (!id) this.selection.clear();
      else if (pointer !== "mouse" && !this.selection.size) this.#run("open", [this.#items.get(id)]);
      else if (pointer !== "mouse" || event.ctrlKey || event.metaKey) this.selection.toggle(id);
      else if (event.shiftKey) this.selection.extendTo(id);
      else this.selection.only(id);
      if (id) this.#focus(id);
    });
    content.addEventListener("dblclick", (event) => {
      const id = event.target.closest(".item")?.dataset.key;
      if (id && pointer === "mouse" && !event.target.closest("button")) this.#run("open", [this.#items.get(id)]);
    });
    content.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if (pointer !== "mouse" && event.button === 0) return; // the long press has selected the item already
      const item = event.target.closest(".item");
      if (item && !this.selection.has(item.dataset.key)) this.selection.only(item.dataset.key);
      const box = item?.getBoundingClientRect(), isKeyboard = !event.clientX && !event.clientY;
      const at = isKeyboard && box ? { x: box.left + 24, y: box.top + 24 } : { x: event.clientX, y: event.clientY };
      if (item) this.#menu(this.selected, { at });
      else this.#run("background", [], { at });
    });
    content.addEventListener("focusin", (event) => {
      const item = event.target.closest(".item");
      if (item) { this.#focused = item.dataset.key; this.#placeTabStop(); }
    });
  }

  #setSort(sort) {
    this.#sorts[this.#place.view === "telegram" ? "telegram" : "drive"] = sort;
    this.draw();
  }

  #focus(id) {
    this.#focused = id;
    const element = this.#elementOf(id);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest" });
  }

  /** Handles a key for the files. Returns true if it did. */
  key(event) {
    const { key, shiftKey } = event, isCommand = event.ctrlKey || event.metaKey;
    const inFiles = Boolean(document.activeElement?.closest?.(".item")), choices = () => choicesFor(this.selected, this.#context).map((c) => c.name);
    const runIfOffered = (...names) => {
      const name = names.find((n) => choices().includes(n));
      if (name) this.#run(name, this.selected);
      return Boolean(name);
    };
    if (isCommand) {
      if (key.toLowerCase() !== "a" || !this.#items.size) return false;
      this.selection.all();
      return true;
    }
    if (key === "Delete") return runIfOffered("trash", "deleteForever", "deleteFromTelegram");
    if (key === "F2") return runIfOffered("rename");
    if (key === "Escape" && this.selection.size) { this.selection.clear(); return true; }
    if (key === "Enter" && inFiles) { this.#run("open", [this.#items.get(this.#focused)]); return true; }
    if (key === " " && inFiles) { this.selection.toggle(this.#focused); return true; }
    if (key === "Backspace") {
      const path = this.#place.view === "files" && !this.#search ? pathOf(this.#drive.store.data, this.#place.folder) : [];
      if (path.length > 1) this.#navigator.go({ view: "files", folder: path.at(-2).id });
      return path.length > 1;
    }
    if (/^Arrow|^Home$|^End$/.test(key) && this.#items.size) {
      const next = this.#neighbour(key);
      if (next) {
        if (shiftKey) { if (!this.selection.size && this.#focused) this.selection.only(this.#focused); this.selection.extendTo(next); }
        this.#focus(next);
      }
      return true;
    }
    return false;
  }

  /** The item that lies in the direction of an arrow key, across both groups. */
  #neighbour(key) {
    const elements = this.#elements(), current = elements.findIndex((e) => e.dataset.key === this.#focused);
    if (current < 0 || key === "Home") return elements[0]?.dataset.key;
    if (key === "End") return elements.at(-1).dataset.key;
    if (key === "ArrowLeft" || key === "ArrowRight") return elements[current + (key === "ArrowLeft" ? -1 : 1)]?.dataset.key;
    const here = elements[current].getBoundingClientRect(), isDown = key === "ArrowDown";
    const candidates = (isDown ? elements.slice(current + 1) : elements.slice(0, current).reverse()).map((element) => ({ element, box: element.getBoundingClientRect() }));
    const line = candidates.find(({ box }) => (isDown ? box.top >= here.bottom - 4 : box.bottom <= here.top + 4))?.box.top;
    const inLine = candidates.filter(({ box }) => Math.abs(box.top - line) < 4).sort((a, b) => Math.abs(a.box.left - here.left) - Math.abs(b.box.left - here.left));
    return inLine[0]?.element.dataset.key;
  }

  /** Shows a file or folder of the current place: selects it and brings it into view. */
  reveal(id) {
    const index = [...this.#items.keys()].indexOf(id);
    if (index < 0) return;
    if (index >= this.#visible) { this.#visible = index + STEP; this.draw(); }
    this.selection.only(id);
    this.#focus(id);
    this.#elementOf(id)?.scrollIntoView({ block: "center" });
  }

  // ==================== MORE ITEMS AND PICTURES ====================

  #showMore() {
    if (this.#visible < this.#items.size) {
      this.#visible += STEP;
      this.draw();
    } else if (this.#place.view === "telegram" && this.#chatFiles?.hasMore && !this.#isSearchingChat && !this.#chatError && !this.#hasFoundNone && !$("#files-screen").hidden) {
      this.#loadChat();
    }
  }

  #timers = new Map();

  #watchPictures() {
    for (const element of this.#elements()) {
      if (element.isWatched || !element.matches(".file")) continue;
      element.isWatched = true;
      const file = this.#items.get(element.dataset.key);
      if (file.messageId && WITH_PICTURE.has(file.type)) this.#pictures.observe(element);
    }
  }

  /** Loads the picture of an item that stays on the screen, not of those that only fly past. */
  #lingers({ target, isIntersecting }) {
    clearTimeout(this.#timers.get(target));
    this.#timers.delete(target);
    if (!isIntersecting) return;
    this.#timers.set(target, setTimeout(async () => {
      this.#timers.delete(target);
      this.#pictures.unobserve(target);
      const file = this.#items.get(target.dataset.key);
      if (!file) return;
      const { peer, chat } = this.#drive;
      const url = await this.#thumbnails.get({ peer, chat, messageId: file.messageId, message: file.message }).catch(() => null);
      if (!url || !target.isConnected) return;
      const image = Object.assign(new Image(), { src: url, alt: "", draggable: false });
      image.addEventListener("load", () => { $(".picture", target).append(image); target.classList.add("has-picture"); });
    }, LINGER));
  }

  // ==================== FILES OF THE STORAGE CHAT ====================

  /** Reads the storage chat from the start, for example because another app has sent a file. */
  reloadChat() {
    this.#chatFiles = new ChatFiles(this.#drive);
    return this.#loadChat();
  }

  forgetChatFiles(messageIds) {
    this.#chatFiles?.remove(messageIds);
    this.draw();
  }

  async #loadChat() {
    const files = this.#chatFiles, before = files.files.length;
    this.#isSearchingChat = true;
    this.#chatError = null;
    if (this.#place.view === "telegram") this.draw();
    try {
      await files.more();
    } catch (error) {
      console.error("Reading the storage chat:", error);
      if (files === this.#chatFiles) this.#chatError = explainError(error);
    }
    if (files !== this.#chatFiles) return;
    this.#isSearchingChat = false;
    this.#hasFoundNone = files.files.length === before; // then the user decides whether to go on
    if (this.#place.view === "telegram") this.draw();
  }

  #chatStatus() {
    if (!this.#items.size && !this.#search) return "";
    if (this.#isSearchingChat) return html` <span class="chat-status">Looking for more…</span>`;
    if (this.#chatError) return html` <span class="chat-status">${this.#chatError} <button class="link" data-do="moreChatFiles">Try again</button></span>`;
    return this.#chatFiles?.hasMore && html` <button class="link" data-do="moreChatFiles">Look for more</button>`;
  }
}

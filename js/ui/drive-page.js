// The page of an open drive: creates its parts and tells each of them what the others do.
import { liveFiles, liveFolders, pathOf } from "../drive-model.js";
import { ThumbCache } from "../idb-cache.js";
import { Jobs } from "../jobs.js";
import { makePicture } from "../pictures.js";
import { explainError, isSessionLost } from "../retry.js";
import { chooseTarget } from "../saving.js";
import { watchConnection } from "../session.js";
import { Thumbnails } from "../thumbnails.js";
import { TransferQueue } from "../transfers.js";
import { Actions } from "./actions.js";
import { $, html } from "./dom.js";
import { listenForDrops } from "./dropping.js";
import { FilesScreen } from "./files.js";
import { hasSeenTour, startTour } from "./guide.js";
import { listenForKeys } from "./keyboard.js";
import { ask, openDialog, openMenu, toast } from "./layers.js";
import { Messenger } from "./messenger.js";
import { Preview } from "./preview.js";
import { Shell, nameOfView, placeOf } from "./shell.js";
import { StorageScreen } from "./storage.js";
import { TransferPanel } from "./transfers.js";

const AT_ONCE = { upload: 2, download: 3 };
const LOOK_AGAIN = 60_000;   // ms after which a tab that comes to the front asks for changes of other devices
const LOOK_FOR_LOST = 3000;  // ms after opening, when the first pictures have loaded

export class DrivePage {
  #drive; #places; #leave;
  #queue; #thumbnails; #shell; #files; #storage; #messenger; #preview; #actions; #panel;
  #view = null;
  #isUnsaved = false;
  #isLeaving = false;
  #lastLook = Date.now();
  #release = null;   // ends the lock that keeps the browser from putting this tab to sleep

  /**
   * @param {object} options
   * @param {{ client, peer, chat, title, account, isBot, isPremium, canPost, store }} options.drive
   * @param {import("../navigator.js").Navigator} options.places
   * @param {() => Promise} options.leave forgets the login and starts over
   */
  constructor({ drive, places, leave }) {
    const { client, peer, account, store } = drive;
    this.#drive = drive;
    this.#places = places;
    this.#leave = leave;

    this.#thumbnails = new Thumbnails({ client, account: account.id, cache: new ThumbCache(), makePicture });
    this.#queue = new TransferQueue({ limits: AT_ONCE, onChange: () => this.#transfersChanged() });
    this.#panel = new TransferPanel({ queue: this.#queue, isSaved: () => !store.isDirty });
    const jobs = new Jobs({ queue: this.#queue, drive, makePicture, chooseTarget });
    const download = (file) => jobs.download(file).catch((error) => toast(explainError(error), { kind: "error" }));

    $(".app").toggleAttribute("data-readonly", !drive.canPost);
    this.#shell = new Shell({
      places, drive,
      onSearch: (text) => this.#search(text),
      onEnter: () => { if (this.#view === "messenger") this.#messenger.enter(); },
      onRefresh: () => this.#refresh(),
      onSave: () => store.flush().catch(() => {}),
      onLogOut: () => this.#logOut(),
    });
    this.#preview = new Preview({ client, thumbnails: this.#thumbnails, download });
    this.#files = new FilesScreen({ drive, thumbnails: this.#thumbnails, places, run: (...choice) => this.#actions.run(...choice) });
    this.#storage = new StorageScreen({ drive, run: (...choice) => this.#actions.run(...choice) });
    this.#actions = new Actions({
      drive, jobs, places, files: this.#files, onSent: () => { this.#messenger.isOutdated = true; },
      openFile: (file) => this.#preview.open(file, {
        files: () => (this.#view === "analytics" ? this.#storage.files : this.#files.files), peer, chat: drive.chat,
        menu: (current, place) => openMenu(this.#files.entriesFor([current]), { ...place, label: "Actions" }),
      }),
    });
    if (!drive.isBot) {
      this.#messenger = new Messenger({
        client, thumbnails: this.#thumbnails, places, download,
        openFile: (file, source) => this.#preview.open(file, source),
        clearSearch: () => this.#shell.clearSearch(),
      });
    }

    listenForKeys({ places, shell: this.#shell, filesKey: (event) => this.#hasFiles && this.#files.key(event), pickFiles: () => drive.canPost && this.#actions.pickFiles() });
    listenForDrops({
      isBlocked: () => places.isCovered || !drive.canPost,
      files: this.#files,
      nameOfFolder: (id = this.#actions.target) => pathOf(store.data, id).at(-1).name,
      upload: (...dropped) => this.#actions.upload(...dropped),
      move: (items, target) => this.#attempt(() => this.#actions.moveTo(items, target)),
      trash: (items) => this.#actions.run("trash", items),
    });
    this.#watch();
  }

  /** Shows the drive for the first time. */
  open() {
    this.#shell.open();
    this.#shell.refresh();
    this.#places.start(placeOf("files"));
  }

  /** Nothing covers the page any more. */
  greet() {
    if (!this.#openLinkedFile() && !hasSeenTour()) startTour();
    if (this.#drive.canPost) setTimeout(() => this.#lookForLostFiles(), LOOK_FOR_LOST);
  }

  // ==================== PLACES ====================

  get #hasFiles() { return this.#view !== "analytics" && this.#view !== "messenger"; }

  /** Shows a place of the menu, or a folder. Comes from the navigator. */
  show(place) {
    const { view } = place;
    if (!nameOfView(view) || (view === "messenger" && !this.#messenger)) return this.#places.replace(placeOf("files"));
    if (view === "files" && !this.#isLive(place.folder)) return this.#places.replace(placeOf("files"));

    // What was searched in one place means nothing in another, but it can be looked up in the chats.
    const isMove = this.#view !== null && (view !== this.#view || view === "files") && view !== "messenger";
    if (isMove) this.#shell.search = "";
    this.#view = view;
    $("#app").dataset.view = view;
    $("#files-screen").hidden = !this.#hasFiles;
    $("#storage-screen").hidden = view !== "analytics";
    $("#chats-screen").hidden = view !== "messenger";
    this.#shell.show(place);

    if (view === "analytics") this.#storage.draw();
    else if (view === "messenger") { this.#messenger.search(this.#shell.search); this.#messenger.show(place); }
    else this.#files.show(place, this.#shell.search);
  }

  #isLive(folderId) { return liveFolders(this.#drive.store.data).some((folder) => folder.id === folderId); }

  #search(text) {
    if (this.#view === "messenger") this.#messenger.search(text);
    else if (this.#hasFiles) this.#files.show(this.#places.place, text);
  }

  // ==================== THE DRIVE CHANGES ====================

  /** The files have changed, here or on another device. */
  changed() {
    if (this.#view === null) return;
    this.#shell.refresh();
    const { place } = this.#places;
    if (place.view === "files" && !this.#isLive(place.folder)) return this.#places.replace(placeOf("files"));
    if (this.#view === "analytics") this.#storage.draw();
    else if (this.#hasFiles) this.#files.draw();
    this.#preview.update();
  }

  /** @param {"saving"|"saved"|"unsaved"} status */
  saved(status, error) {
    this.#shell.setSync(status, error);
    this.#panel.changed(); // the ticks of new files
    if (status === "unsaved" && !this.#isUnsaved && !isSessionLost(error)) { // an ended login has a dialog of its own
      toast(`The last changes aren't saved yet. ${explainError(error)} They will be sent again by themselves. Keep this tab open.`, { kind: "error" });
    }
    if (status !== "saving") this.#isUnsaved = status === "unsaved";
  }

  async #refresh() {
    this.#shell.isRefreshing = true;
    this.#lastLook = Date.now();
    try {
      await Promise.all([
        this.#drive.store.refresh(),
        this.#view === "telegram" && this.#files.reloadChat(),
        this.#view === "messenger" && this.#messenger.refresh(),
      ]);
    } catch (error) {
      toast(explainError(error), { kind: "error" });
    }
    this.#shell.isRefreshing = false;
  }

  #attempt(action) {
    try {
      action();
    } catch (error) {
      toast(explainError(error), { kind: "error" });
    }
  }

  // ==================== WATCHING ====================

  #watch() {
    const { client, store } = this.#drive;
    watchConnection(client, (state) => {
      if (state === "expired") this.#ended();
      else this.#shell.isOnline = state === "online";
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || Date.now() - this.#lastLook < LOOK_AGAIN) return;
      this.#lastLook = Date.now();
      store.refresh().catch(() => {}); // the next change or the refresh button will tell
    });
    window.addEventListener("beforeunload", this.#warn);
  }

  #warn = (event) => { if (this.#queue.isBusy || this.#drive.store.isDirty) event.preventDefault(); };

  /** Browsers put tabs in the background to sleep, except those that hold a lock. */
  #transfersChanged() {
    this.#panel.changed();
    const { isBusy } = this.#queue;
    if (isBusy && !this.#release) {
      navigator.locks?.request("tg-drive-transfer", { mode: "shared" }, () => new Promise((resolve) => { this.#release = resolve; }));
      this.#release ??= () => {};
    } else if (!isBusy && this.#release) {
      this.#release();
      this.#release = null;
    }
  }

  // ==================== LINKS AND LOST FILES ====================

  /** Opens the file of an address like …/?file=abc. */
  #openLinkedFile() {
    const address = new URL(location.href), id = address.searchParams.get("file");
    if (!id) return false;
    address.searchParams.delete("file");
    history.replaceState(history.state, "", address);
    const file = liveFiles(this.#drive.store.data).find((f) => f.id === id);
    if (!file) {
      toast("The file of this link isn't in this drive. It was deleted, or it belongs to another account.", { kind: "warning" });
      return true;
    }
    this.#actions.locate([file]);
    this.#actions.run("open", [file]);
    return true;
  }

  /** An older version of this app could lose sight of files. They are still in Telegram, with their old index. */
  async #lookForLostFiles() {
    const { store } = this.#drive;
    const lost = await store.findLost().catch((error) => { console.warn("Looking for lost files:", error); return null; });
    if (!lost) return;
    const n = lost.files.length;
    const { close } = openDialog({
      title: n === 1 ? "A file was missing from your drive" : `${n.toLocaleString("en-US")} files were missing from your drive`,
      body: html`<p>An older version of this app lost sight of ${n === 1 ? "it" : "them"}. ${n === 1 ? "It is" : "They are"} still in Telegram and can go back into the drive, in the same folders.</p>
        <ul class="names">${lost.files.slice(0, 100).map((file) => html`<li>${file.name}</li>`)}</ul>`,
      buttons: html`<button class="button quiet" value="forget">Leave ${n === 1 ? "it" : "them"} out</button><button class="button main" value="restore">Put ${n === 1 ? "it" : "them"} back</button>`,
      onSubmit: (_, button) => {
        close();
        if (button.value === "restore") store.restoreLost(lost);
        else store.forgetLost(lost);
      },
    });
  }

  // ==================== LEAVING ====================

  /** Telegram no longer accepts this login, for example because it was ended on another device. */
  async #ended() {
    if (this.#isLeaving) return; // logging out ends the login too
    this.#isLeaving = true;
    window.removeEventListener("beforeunload", this.#warn);
    this.#queue.cancelAll();
    await ask({
      title: "This login has ended",
      text: `Telegram has logged this browser out. ${this.#drive.store.isDirty ? "The very last changes couldn't be saved. " : ""}Your files are safe. Log in again to see them.`,
      yes: "Log in", no: "Close",
    });
    this.#leave();
  }

  async #logOut() {
    const { store } = this.#drive;
    const isSure = await ask({
      title: "Log out?",
      text: `${this.#queue.isBusy ? "The uploads and downloads that are still running will stop. " : ""}Your files stay in Telegram. To see them here again you need a new code from Telegram.`,
      yes: "Log out",
    });
    if (!isSure) return;
    this.#queue.cancelAll();
    try {
      await store.flush();
    } catch (error) {
      const isStillSure = await ask({ title: "The last changes aren't saved", text: `${explainError(error)} If you log out now, they are lost.`, yes: "Log out anyway", isDangerous: true });
      if (!isStillSure) return;
    }
    this.#isLeaving = true;
    window.removeEventListener("beforeunload", this.#warn);
    store.close();
    await this.#thumbnails.clear().catch(() => {});
    await this.#leave();
  }
}

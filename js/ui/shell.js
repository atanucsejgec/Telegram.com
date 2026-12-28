// The frame around the files: places, search, storage, account, and whether everything is saved.
import { fmtBytes } from "../helpers.js";
import { storageByType } from "../listing.js";
import { trashContents } from "../drive-model.js";
import { $, $$, html, icon, onAction, render } from "./dom.js";
import { helpEntries, openGuide, startTour } from "./guide.js";
import { offerInstalling } from "./install.js";
import { cellsOf, colourOf, nameOf } from "./kinds.js";
import { openMenu, tell } from "./layers.js";
import { initialsOf } from "./people.js";

const PLACES = [
  [["files", "My Drive", "drive"], ["recent", "Recent"], ["starred", "Starred"]],
  [["images", "Images"], ["videos", "Videos"], ["audio", "Audio"], ["documents", "Documents"]],
  [["telegram", "Drive All Files"], ["messenger", "Chats & Channels"]],
  [["analytics", "Storage Analytics"], ["trash", "Trash"]],
];
const NAMES = new Map(PLACES.flat().map(([view, name]) => [view, name]));
const STORAGE_CELLS = 72;

export const nameOfView = (view) => NAMES.get(view);

export class Shell {
  #app = $("#app"); #nav = $("#places"); #search = $("#search");
  #navigator; #onSearch; #closeSide = null;
  #sync = { status: "saved", error: null };
  #isOnline = navigator.onLine;

  /**
   * @param {object} options
   * @param {import("../navigator.js").Navigator} options.places
   * @param {{ account, title: string, chat: string, isBot: boolean, canPost: boolean, store }} options.drive
   * @param {(text: string) => void} options.onSearch
   * @param {() => void} options.onEnter Enter was pressed in the search field
   * @param {() => void} options.onRefresh
   * @param {() => void} options.onSave the user wants to save again
   * @param {() => void} options.onLogOut
   */
  constructor({ places, drive, onSearch, onEnter, onRefresh, onSave, onLogOut }) {
    this.#navigator = places;
    this.#onSearch = onSearch;
    this.drive = drive;
    this.#drawPlaces();
    this.#drawAccount(onLogOut);
    this.#drawTheme();
    this.#drawSync();
    this.#listenToSearch(onEnter);
    offerInstalling($("#install"));
    for (const event of ["online", "offline"]) window.addEventListener(event, () => { this.isOnline = navigator.onLine; });

    onAction({
      openSide: () => this.#openSide(),
      closeSide: () => this.#closeSide?.(),
      clearSearch: () => { this.clearSearch(); this.#search.focus(); },
      refresh: () => onRefresh(),
      chooseTheme: (button) => this.#chooseTheme(button),
      openHelp: (button) => openMenu(helpEntries(), { below: button, label: "Help" }),
      showSync: () => { if (this.#sync.status === "unsaved") onSave(); },
    });
  }

  open() { this.#app.hidden = false; }

  // ==================== PLACES ====================

  #drawPlaces() {
    const groups = PLACES.map((group) => group.filter(([view]) => view !== "messenger" || !this.drive.isBot));
    render(this.#nav, groups.map((group) => html`<ul>${group.map(([view, name, symbol = view]) => html`
      <li><a class="place" href="#${view}" data-view="${view}" ${view === "files" && html`data-drop="root"`} ${view === "trash" && html`data-drop="trash"`}>
        ${icon(symbol)}<span>${name}</span>${view === "trash" && html`<small id="trash-count"></small>`}</a></li>`)}</ul>`));
    this.#app.addEventListener("click", (event) => {
      const link = event.target.closest("a[data-view]");
      if (!link || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      this.#navigator.go(placeOf(link.dataset.view));
      if (event.detail) link.blur(); // after a click with the mouse, Tab goes on to the next place
    });
    this.#nav.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      this.step(step);
      $("[aria-current]", this.#nav).focus();
    });
  }

  /** Goes to the next or previous place of the menu. */
  step(direction) {
    const links = $$("a", this.#nav), current = links.findIndex((link) => link.ariaCurrent);
    this.#navigator.go(placeOf(links.at((current + direction) % links.length).dataset.view));
  }

  show({ view }) {
    for (const link of $$("a", this.#nav)) {
      const isCurrent = link.dataset.view === view, symbol = link.dataset.view === "files" ? "drive" : link.dataset.view;
      if (isCurrent) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
      link.tabIndex = isCurrent ? 0 : -1;
      $("use", link).setAttribute("href", `icons.svg#${symbol}${isCurrent ? "-on" : ""}`);
    }
    document.title = `${nameOfView(view)} · Telegram Drive`;
    const isNarrow = innerWidth < 820, where = view === "messenger" ? "files in all chats, or paste a t.me link" : `in ${nameOfView(view)}`;
    this.#search.placeholder = isNarrow ? "Search" : `Search ${where}`;
    $(".search").hidden = view === "analytics";
  }

  #openSide() {
    this.#app.dataset.side = "open";
    this.#closeSide = this.#navigator.open(() => { delete this.#app.dataset.side; this.#closeSide = null; });
    $("[aria-current]", this.#nav)?.focus();
  }

  // ==================== SEARCH ====================

  /** Shows that the drive is being read again. */
  set isRefreshing(value) { $("[data-do=refresh]").ariaBusy = String(value); }

  get search() { return this.#search.value; }
  set search(text) {
    this.#search.value = text;
    $("#search-clear").hidden = !text;
  }

  focusSearch() { this.#search.focus(); this.#search.select(); }

  clearSearch() { this.search = ""; this.#onSearch(""); }

  #listenToSearch(onEnter) {
    let timer;
    this.#search.addEventListener("input", () => {
      $("#search-clear").hidden = !this.search;
      clearTimeout(timer);
      timer = setTimeout(() => this.#onSearch(this.search), 120);
    });
    this.#search.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) { clearTimeout(timer); this.#onSearch(this.search); onEnter(); }
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (this.search) this.clearSearch();
      else this.#search.blur();
    });
  }

  // ==================== STORAGE AND ACCOUNT ====================

  /** Draws what depends on the content of the drive. */
  refresh() {
    const { data } = this.drive.store;
    const groups = storageByType(data), total = groups.reduce((sum, g) => sum + g.size, 0), count = groups.reduce((sum, g) => sum + g.count, 0);
    const cells = cellsOf(groups.map((g) => g.size), STORAGE_CELLS);
    render($("#storage"), html`
      <span class="storage-cells" aria-hidden="true">${groups.map((group, i) => Array.from({ length: cells[i] }, () => html`<i style="color:${colourOf(group.type)}"></i>`))}</span>
      <span class="storage-size"><b>${fmtBytes(total)}</b> in ${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}</span>
      ${groups[0]?.size > 0 && groups[0].type !== "other" && html`<span class="storage-most">Mostly ${nameOf(groups[0].type).toLowerCase()}</span>`}`);
    const { files, folders } = trashContents(data), thrown = files.length + folders.length;
    $("#trash-count").textContent = thrown || "";
  }

  #drawAccount(onLogOut) {
    const { account, canPost } = this.drive, title = canPost ? this.drive.title : `${this.drive.title}, read only`;
    render($("#account"), html`<button class="account-button" aria-haspopup="menu" aria-expanded="false">
      <span class="avatar" aria-hidden="true">${initialsOf(account.name)}</span>
      <span class="account-text"><b>${account.name}</b><small>${title}</small></span>${icon("up")}</button>`);
    const rows = [
      [account.isBot ? "Bot" : "Name", account.name], account.phone && ["Phone", account.phone], ["Telegram Premium", account.isPremium ? "Yes, files can have up to 4 GB" : "No, files can have up to 2 GB"],
      ["Files are stored in", title], ["This login", "Is kept in this browser until you log out"],
    ];
    $("#account button").addEventListener("click", ({ currentTarget }) => openMenu([
      { icon: "info", label: "Account details", run: () => tell({ title: "Account", body: html`<dl class="details">${rows.filter(Boolean).map(([term, value]) => html`<div><dt>${term}</dt><dd>${value}</dd></div>`)}</dl>` }) },
      "line",
      { icon: "logout", label: "Log out", run: onLogOut },
    ], { below: currentTarget, label: "Account" }));
  }

  // ==================== SAVED OR NOT ====================

  /** @param {"saving"|"saved"|"unsaved"} status */
  setSync(status, error = null) {
    this.#sync = { status, error };
    this.#drawSync();
  }

  set isOnline(value) {
    this.#isOnline = value;
    this.#drawSync();
  }

  // Telegram's own signs: a clock while something waits, two ticks when it has arrived for good.
  #drawSync() {
    const { status } = this.#sync;
    const [symbol, text, hint] = status === "unsaved" ? ["warning", "Not saved", "The last changes aren't in Telegram yet. Click to save again."]
      : !this.#isOnline ? ["offline", "Offline", "There is no connection to Telegram. The drive goes on as soon as it is back."]
      : status === "saving" ? ["recent", "Saving…", "Your changes are on their way to Telegram."]
      : ["checks", "Saved", "Everything is stored in Telegram."];
    const button = $("#sync");
    button.dataset.status = status === "unsaved" ? "unsaved" : this.#isOnline ? status : "offline";
    button.title = hint;
    render(button, html`${icon(symbol)}<span>${text}</span>`);
  }

  // ==================== APPEARANCE ====================

  #drawTheme() {
    const { mode = "system" } = document.documentElement.dataset;
    render($("#theme"), icon(mode, "Appearance"));
  }

  #chooseTheme(button) {
    const { mode = "system" } = document.documentElement.dataset;
    const choose = (chosen) => () => {
      if (chosen === "system") {
        delete document.documentElement.dataset.mode;
        localStorage.removeItem("tgDriveTheme");
      } else {
        document.documentElement.dataset.mode = chosen;
        localStorage.setItem("tgDriveTheme", chosen);
      }
      this.#drawTheme();
    };
    openMenu([["system", "Like the system"], ["light", "Light"], ["dark", "Dark"]].map(([name, label]) => ({ label, icon: name, isChecked: name === mode, run: choose(name) })), { below: button, label: "Appearance" });
  }
}

/** The place that a view starts with. */
export const placeOf = (view) => (view === "files" ? { view, folder: "root" } : { view });

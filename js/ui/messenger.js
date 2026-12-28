// Chats & Channels: the list of chats, the search in all of Telegram, and links to messages.
import { ChatList, chatFromLink, listenForMessages, searchTelegram, summaryOf } from "../chats.js";
import { calendarDaysAgo, fmtBytes, fmtDate, fmtTime, parseTgLink } from "../helpers.js";
import { explainError } from "../retry.js";
import { ChatView, fileOf } from "./chat-view.js";
import { $, html, icon, onAction, patchList, render } from "./dom.js";
import { toast } from "./layers.js";
import { avatar, signFor, wordFor } from "./people.js";

const SEARCH_FROM = 3;       // letters
const SEARCH_DELAY = 400;    // ms after the last key
const PAGES_TO_FIND = 6;     // how far to look for a chat after a reload

function timeOf(message) {
  if (!message?.date) return "";
  const date = new Date(message.date * 1000);
  return calendarDaysAgo(date) === 0 ? fmtTime(date) : fmtDate(date);
}

export class Messenger {
  #client; #places; #openFile; #download; #clearSearch;
  #element = $("#chats-screen"); #view; #list;
  #others = new Map();   // chats that were found by a search or a link and may not be in the list
  #error = null; #stopListening = null;
  #text = ""; #timer = null; #found = null;   // the search: { files, chats } | { error } | null while it runs
  #target = null;        // the message to show when its chat opens: { chat, message }
  #hasList = false;      // whether the browser's Back button leads to the list

  /** Set when something was sent to a chat from elsewhere: the chats are then loaded again when they are shown next. */
  isOutdated = false;

  /**
   * @param {object} options
   * @param {import("../navigator.js").Navigator} options.places
   * @param {(file, source) => void} options.openFile shows a preview
   * @param {(file) => void} options.download
   * @param {() => void} options.clearSearch empties the search field of the page
   */
  constructor({ client, thumbnails, places, openFile, download, clearSearch }) {
    this.#client = client;
    this.#places = places;
    this.#openFile = openFile;
    this.#download = download;
    this.#clearSearch = clearSearch;
    this.#list = new ChatList(client);
    render(this.#element, html`<section class="chat-list" aria-label="Chats"><h1>Chats & Channels</h1><div class="chat-rows"></div><div class="chat-results"></div><p class="chat-status" role="status"></p></section><section id="chat" class="chat" aria-label="Chat"></section>`);
    this.#view = new ChatView({
      client, thumbnails, openFile, download,
      goBack: () => (this.#hasList ? history.back() : places.go({ view: "messenger" })),
      onSent: (chat, message) => { this.#list.received(chat, message, { isOpen: true }); this.#draw(); },
    });

    onAction({
      openChat: (button) => this.#openChat(this.#chatWith(button.dataset.id)),
      moreChats: () => this.#more(),
      openFoundLink: () => this.openLink(this.#text),
      searchAgain: () => this.#search(this.#text),
      foundFile: (button) => { const { chat, ...file } = this.#foundFile(button); openFile(file, { files: () => this.#found.files.map(({ message, media }) => fileOf(message, media)), peer: chat.peer, chat: chat.id }); },
      foundDownload: (button) => { const { chat, ...file } = this.#foundFile(button); download({ ...file, peer: chat.peer }); },
      foundChat: (button) => { const { chat, messageId } = this.#foundFile(button); this.#openChat(chat, messageId); },
    });
    this.#element.addEventListener("click", (event) => {
      const link = event.target.closest("a[data-tg-link]");
      if (!link || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      this.openLink(link.dataset.tgLink);
    });
  }

  // ==================== SHOWING ====================

  /** @param {{ chat?: string }} place */
  async show({ chat: id }) {
    this.#element.dataset.pane = id ? "chat" : "list";
    this.#hasList = !id || this.#hasList;
    this.#stopListening ??= listenForMessages(this.#client, (chatId) => this.#chatWith(chatId), (chat, message) => this.#received(chat, message));
    if (this.isOutdated) this.refresh();
    else if (!this.#list.chats.length && this.#list.hasMore) this.#more();
    if (!id) this.#view.close();
    else if (id !== this.#view.chatId || this.#target) await this.#showChat(id);
    this.#draw();
  }

  async #showChat(id) {
    const chat = this.#chatWith(id) || await this.#lookFor(id);
    if (this.#places.place.chat !== id) return; // the user went on in the meantime
    if (!chat) return this.#places.replace({ view: "messenger" });
    const at = this.#target?.chat === id ? this.#target.message : undefined;
    this.#target = null;
    this.#view.open(chat, { at });
  }

  #chatWith(id) { return this.#list.chats.find((chat) => chat.id === id) || this.#others.get(id); }

  /** After a reload only the number of the open chat is known. */
  async #lookFor(id) {
    for (let page = 0; page < PAGES_TO_FIND && !this.#chatWith(id) && this.#list.hasMore && !this.#error; page++) await this.#more();
    return this.#chatWith(id);
  }

  #openChat(chat, message = null) {
    this.#others.set(chat.id, chat);
    this.#hasList = this.#places.place.view === "messenger" && !this.#places.place.chat;
    if (message) this.#target = { chat: chat.id, message };
    this.#places.go({ view: "messenger", chat: chat.id });
  }

  refresh() {
    this.isOutdated = false;
    this.#list = new ChatList(this.#client);
    this.#more();
    const chat = this.#chatWith(this.#view.chatId);
    if (chat) this.#view.open(chat, { isAfresh: true });
    if (this.#text.trim().length >= SEARCH_FROM) this.#search(this.#text);
  }

  async #more() {
    const list = this.#list;
    this.#error = null;
    const loading = list.more();
    this.#draw(true);
    try {
      await loading;
    } catch (error) {
      console.error("Loading chats:", error);
      if (list === this.#list) this.#error = explainError(error);
    }
    if (list === this.#list) this.#draw();
  }

  #received(chat, message) {
    const isOpen = chat.id === this.#view.chatId;
    this.#list.received(chat, message, { isOpen });
    if (isOpen) this.#view.received(message);
    this.#draw();
  }

  // ==================== THE LIST ====================

  #draw(isLoading = false) {
    const text = this.#text.trim().toLowerCase(), isLink = Boolean(parseTgLink(text));
    const chats = isLink ? [] : this.#list.chats.filter((chat) => chat.title.toLowerCase().includes(text));
    patchList($(".chat-rows", this.#element), chats.map((chat) => ({ key: chat.id, markup: this.#row(chat) })));
    this.#drawResults(text, isLink, new Set(chats.map((chat) => chat.id)));
    render($(".chat-status", this.#element), isLoading ? "Loading chats…"
      : this.#error ? html`${this.#error} <button class="link" data-do="moreChats">Try again</button>`
      : isLink || (text && !chats.length) ? "" : this.#list.hasMore ? html`<button class="link" data-do="moreChats">Load more chats</button>` : !this.#list.chats.length && "This account has no chats yet.");
  }

  #row(chat) {
    const { id, title, type, unread, lastMessage } = chat;
    return html`<button class="chat-row" data-do="openChat" data-id="${id}" ${id === this.#view.chatId && html`aria-current="true"`}>
      ${avatar(chat)}<span class="chat-row-text"><span><b>${title}</b>${signFor(type)}<time>${timeOf(lastMessage)}</time></span>
      <span><small>${lastMessage ? summaryOf(lastMessage) : wordFor(type)}</small>${unread > 0 && html`<span class="unread" aria-label="${unread} unread">${unread > 999 ? "999+" : unread}</span>`}</span></span></button>`;
  }

  // ==================== SEARCHING ====================

  /** The text in the search field has changed. */
  search(text) {
    this.#text = text;
    clearTimeout(this.#timer);
    this.#found = null;
    if (text.trim().length >= SEARCH_FROM && !parseTgLink(text)) this.#timer = setTimeout(() => this.#search(text), SEARCH_DELAY);
    this.#draw();
  }

  /** Enter was pressed in the search field. */
  enter() {
    if (parseTgLink(this.#text)) this.openLink(this.#text);
    else if (this.#text.trim().length >= SEARCH_FROM) { clearTimeout(this.#timer); this.#search(this.#text); }
  }

  async #search(text) {
    this.#found = null;
    this.#draw();
    let found;
    try {
      found = await searchTelegram(this.#client, text);
    } catch (error) {
      console.error("Searching:", error);
      found = { error: explainError(error) };
    }
    if (text !== this.#text) return; // the user typed on
    this.#found = found;
    this.#draw();
  }

  #drawResults(text, isLink, shown) {
    const place = $(".chat-results", this.#element), found = this.#found;
    if (isLink) return render(place, html`<div class="link-card"><p>${icon("link")}This is a link to Telegram.</p><button class="button main" data-do="openFoundLink">Open it here</button><small>Or press Enter.</small></div>`);
    if (!text) return render(place, "");
    if (text.length < SEARCH_FROM) return render(place, html`<p class="chat-hint">With ${SEARCH_FROM} letters or more, files in all chats are found as well.</p>`);
    if (!found) return render(place, html`<p class="chat-hint">Looking in all chats…</p>`);
    if (found.error) return render(place, html`<p class="chat-hint">${found.error} <button class="link" data-do="searchAgain">Try again</button></p>`);
    const others = found.chats.filter((chat) => !shown.has(chat.id));
    for (const chat of others) this.#others.set(chat.id, chat);
    render(place, html`
      ${others.length > 0 && html`<h2>More chats</h2>${others.map((chat) => this.#row(chat))}`}
      <h2>Files</h2>${found.files.length ? found.files.map(({ message, media, chat }, i) => html`<div class="found">
        <button class="found-name" data-do="foundFile" data-index="${i}" title="${media.name}">${media.name}</button>
        <small>${fmtBytes(media.size)} · ${chat.title} · ${fmtDate(media.date)}</small>
        <span class="found-actions"><button class="icon-button small" data-do="foundDownload" data-index="${i}" title="Download">${icon("download", `Download ${media.name}`)}</button>
          <button class="icon-button small" data-do="foundChat" data-index="${i}" title="Show in the chat">${icon("messenger", `Show ${media.name} in the chat`)}</button></span></div>`) : html`<p class="chat-hint">No file has “${text}” in its name.</p>`}`);
  }

  #foundFile(button) {
    const { message, media, chat } = this.#found.files[button.dataset.index];
    return { ...fileOf(message, media), chat };
  }

  // ==================== LINKS ====================

  /** Opens a t.me address inside the app. */
  async openLink(address) {
    const link = parseTgLink(address);
    const slow = setTimeout(() => toast("Looking for the chat…"), 800);
    try {
      const chat = await chatFromLink(this.#client, link);
      this.#clearSearch();
      this.#openChat(this.#chatWith(chat.id) || chat, link.msgId);
    } catch (error) {
      console.error("Opening a link:", error);
      toast(explainError(error), { kind: "error" });
    } finally {
      clearTimeout(slow);
    }
  }
}

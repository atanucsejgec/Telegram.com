// One chat: its messages, and the field for writing a new one.
import { ChatHistory, otherMediaOf, rowsOf, senderOf } from "../chats.js";
import { fmtBytes, fmtDuration, fmtTime, linkify, splitName } from "../helpers.js";
import { mediaOf } from "../media.js";
import { explainError } from "../retry.js";
import { $, $$, html, icon, onAction, patchList, render, trusted } from "./dom.js";
import { colourOf } from "./kinds.js";
import { toast } from "./layers.js";
import { avatar, wordFor } from "./people.js";

const NEAR_EDGE = 600;     // pixels from the first or last message at which more are loaded
const MARKED_FOR = 5000;   // ms

const timeOf = (message) => fmtTime(new Date(message.date * 1000));

/** The file of a message as the preview and the downloads want it. */
export function fileOf(message, media = mediaOf(message)) {
  const { name, size, mimeType, type, date } = media;
  return { id: `m${message.id}`, messageId: message.id, name, size, mimeType, type, uploadDate: date, message };
}

export class ChatView {
  #client; #thumbnails; #openFile; #download; #goBack; #onSent;
  #element = $("#chat"); #box; #pictures;
  #chat = null; #history = null;
  #error = null; #isLoading = null;
  #retry = null;         // does again what has failed
  #drafts = new Map();   // chat id -> text that wasn't sent
  #outbox = [];          // messages on their way, or refused: { chat, key, text, failed }
  #marked = null;
  #keys = 0;

  /**
   * @param {object} options
   * @param {(file: object, source: object) => void} options.openFile shows a preview
   * @param {(file: object) => void} options.download
   * @param {() => void} options.goBack from the chat to the list, on phones
   * @param {(chat: object, message: object) => void} options.onSent Telegram doesn't report the messages of this tab
   */
  constructor({ client, thumbnails, openFile, download, goBack, onSent }) {
    this.#client = client;
    this.#thumbnails = thumbnails;
    this.#openFile = openFile;
    this.#download = download;
    this.#goBack = goBack;
    this.#onSent = onSent;
    this.#drawNothing();
    onAction({
      chatBack: () => this.#goBack(),
      chatRetry: () => this.#retry(),
      chatLatest: () => (this.#history.hasNewer ? this.open(this.#chat, { isAfresh: true }) : this.#scrollToEnd(this.#isLoading ? "instant" : "smooth")),
      chatFile: (button) => this.#openFile(this.#fileWith(button.dataset.id), { files: () => this.#files, peer: this.#chat.peer, chat: this.#chat.id }),
      chatDownload: (button) => this.#download({ ...this.#fileWith(button.dataset.id), peer: this.#chat.peer }),
      sendAgain: (button) => this.#sendAgain(button.dataset.key),
      dropMessage: (button) => { this.#outbox = this.#outbox.filter((m) => m.key !== button.dataset.key); this.#draw(); },
    });
  }

  get chatId() { return this.#chat?.id; }

  // ==================== OPENING ====================

  #drawNothing() {
    render(this.#element, html`<div class="empty">${icon("messenger")}<h2>Choose a chat</h2><p>Read it here, open its files, or write a message. Your other devices don't notice that you have read something here.</p></div>`);
  }

  close() {
    this.#keepDraft();
    this.#chat = this.#history = this.#box = null;
    this.#drawNothing();
  }

  /**
   * Shows a chat from its end, or around message number `at`.
   * @param {{ at?: number, isAfresh?: boolean }} [options]
   */
  async open(chat, { at, isAfresh = false } = {}) {
    if (this.#chat?.id === chat.id && !at && !isAfresh) return;
    this.#keepDraft();
    this.#chat = chat;
    chat.unread = 0;
    this.#build();
    const history = this.#history = new ChatHistory(this.#client, chat);
    this.#retry = () => this.open(chat, { at, isAfresh: true });
    await this.#load(at);
    if (history !== this.#history || this.#error) return;
    if (!at) return this.#scrollToEnd();
    if (!history.has(at)) return toast("That message was deleted. This is the place where it was.", { kind: "warning" });
    this.#marked = at;
    this.#draw();
    $(".marked", this.#box)?.scrollIntoView({ block: "center" });
    setTimeout(() => { if (this.#marked === at) { this.#marked = null; this.#draw(); } }, MARKED_FOR);
  }

  #build() {
    const chat = this.#chat;
    render(this.#element, html`
      <header class="chat-head">
        <button class="icon-button phone-only" data-do="chatBack" aria-label="Back to the chats">${icon("back")}</button>
        ${avatar(chat)}<div class="chat-title"><h2>${chat.title}</h2><small>${wordFor(chat.type)}</small></div></header>
      <div class="messages" tabindex="0" role="log" aria-label="Messages"><div class="messages-top"></div><div class="messages-list"></div><div class="messages-end"></div></div>
      <button class="icon-button latest" data-do="chatLatest" title="Latest messages" hidden>${icon("latest", "Latest messages")}</button>
      ${chat.canWrite ? html`<form class="composer"><textarea rows="1" placeholder="Write a message" aria-label="Message"></textarea>
        <button class="icon-button send" aria-label="Send">${icon("send")}</button></form>` : html`<p class="composer-note">${chat.type === "channel" ? "Only admins can write in this channel." : "You can't write here."}</p>`}`);
    this.#box = $(".messages", this.#element);
    this.#box.addEventListener("scroll", () => this.#scrolled(), { passive: true });
    this.#pictures?.disconnect();
    this.#pictures = new IntersectionObserver((entries) => entries.forEach((entry) => { if (entry.isIntersecting) this.#loadPicture(entry.target); }), { root: this.#box, rootMargin: "300px" });
    if (chat.canWrite) this.#prepareComposer();
  }

  // ==================== LOADING ====================

  /** Loads the first messages, older ones, or newer ones. */
  async #load(at, direction = "older") {
    const history = this.#history;
    if (this.#isLoading === history) return;
    this.#isLoading = history;
    this.#error = null;
    this.#draw();
    try {
      if (!history.messages.length) await history.open({ at });
      else await history[direction]();
    } catch (error) {
      console.error("Loading messages:", error);
      if (history === this.#history) this.#error = explainError(error);
    }
    if (this.#isLoading === history) this.#isLoading = null;
    if (history !== this.#history) return;
    const fromEnd = this.#box.scrollHeight - this.#box.scrollTop;
    this.#draw();
    if (direction === "older") this.#box.scrollTop = this.#box.scrollHeight - fromEnd; // what was read stays where it was
    this.#scrolled();
  }

  #scrolled() {
    if (!this.#history) return;
    const { scrollTop, scrollHeight, clientHeight } = this.#box, toEnd = scrollHeight - scrollTop - clientHeight;
    $(".latest", this.#element).hidden = toEnd < 300 && !this.#history.hasNewer;
    if (this.#isLoading || this.#error || !this.#history.messages.length) return;
    if (scrollTop < NEAR_EDGE && this.#history.hasOlder) this.#loadMore("older");
    else if (toEnd < NEAR_EDGE && this.#history.hasNewer) this.#loadMore("newer");
  }

  #loadMore(direction) {
    this.#retry = () => this.#loadMore(direction);
    this.#load(undefined, direction);
  }

  #scrollToEnd(behavior = "instant") { this.#box?.scrollTo({ top: this.#box.scrollHeight, behavior }); }

  /** Shows a message that has just been written in this chat, here or by somebody else. */
  received(message) {
    const { scrollTop, scrollHeight, clientHeight } = this.#box, isAtEnd = scrollHeight - scrollTop - clientHeight < 120;
    this.#history.add(message);
    this.#draw();
    if (isAtEnd) this.#scrollToEnd();
    else this.#scrolled();
  }

  // ==================== DRAWING ====================

  get #files() {
    return this.#history.messages.flatMap((message) => { const media = mediaOf(message); return media ? [fileOf(message, media)] : []; });
  }

  #fileWith(id) { return fileOf(this.#history.messages.find((message) => message.id === Number(id))); }

  #draw() {
    if (!this.#box) return;
    const { messages, hasOlder } = this.#history;
    let lastSender = null;
    const rows = rowsOf(messages).map((row) => {
      if (row.kind === "message") {
        const sender = this.#chat.type === "group" && !row.messages[0].out ? senderOf(row.messages[0]) : null;
        const markup = this.#message(row.messages, sender !== lastSender && sender);
        lastSender = sender;
        return { key: `m${row.messages[0].id}`, markup };
      }
      lastSender = null;
      return row.kind === "day" ? { key: `d${row.text}`, markup: html`<p class="day"><span>${row.text}</span></p>` } : { key: `e${row.id}`, markup: html`<p class="event">${row.text}</p>` };
    });
    const waiting = this.#outbox.filter((m) => m.chat === this.#chat.id).map(({ key, text, failed }) => ({
      key, markup: html`<div class="message out ${failed && "failed"}"><p dir="auto">${text}</p>
        <small>${failed ? html`${failed} <button class="link" data-do="sendAgain" data-key="${key}">Send again</button> <button class="link" data-do="dropMessage" data-key="${key}">Discard</button>` : icon("recent", "On its way")}</small></div>`,
    }));
    patchList($(".messages-list", this.#box), [...rows, ...waiting]);
    render($(".messages-top", this.#box), this.#error ? html`<p>${this.#error} <button class="link" data-do="chatRetry">Try again</button></p>`
      : this.#isLoading ? html`<p>Loading messages…</p>` : !messages.length && !waiting.length ? html`<p>No messages yet.</p>` : !hasOlder && html`<p>This is where the chat begins.</p>`);
    for (const tile of $$(".tile", this.#box)) if (!tile.isWatched) { tile.isWatched = true; this.#pictures.observe(tile); }
  }

  #message(messages, sender) {
    const [first] = messages, text = messages.map((m) => m.message).filter(Boolean).join("\n\n");
    const media = messages.map((message) => ({ message, media: mediaOf(message) })).filter((m) => m.media);
    const isTile = ({ media: { type } }) => type === "image" || type === "video";
    const tiles = media.filter(isTile), files = media.filter((m) => !isTile(m)), other = otherMediaOf(first);
    return html`<div class="message ${first.out ? "out" : "in"} ${messages.some((m) => m.id === this.#marked) && "marked"}">
      ${sender && html`<b class="sender">${sender}</b>`}
      ${tiles.length > 0 && html`<div class="tiles" data-count="${Math.min(tiles.length, 3)}">${tiles.map((m) => this.#tile(m))}</div>`}
      ${files.map((m) => this.#fileRow(m))}
      ${other && html`<p class="other-media">${other}. Open it in a Telegram app.</p>`}
      ${text && html`<p dir="auto">${trusted(linkify(text))}</p>`}
      <small><time>${timeOf(messages.at(-1))}</time></small></div>`;
  }

  #tile({ message, media }) {
    const shape = media.width && media.height ? Math.min(2, Math.max(.6, media.width / media.height)) : 4 / 3;
    return html`<button class="tile" data-do="chatFile" data-id="${message.id}" style="--shape:${shape.toFixed(3)};--kind:${colourOf(media.type)}" aria-label="Open ${media.name}">
      <span class="extension">${splitName(media.name)[1].slice(1)}</span>
      ${media.type === "video" && html`<span class="tile-note">${icon("play")}${fmtDuration(media.duration) || fmtBytes(media.size)}</span>`}</button>`;
  }

  #fileRow({ message, media }) {
    return html`<div class="chat-file"><button class="chat-file-open" data-do="chatFile" data-id="${message.id}">
        <span class="extension" style="--kind:${colourOf(media.type)}">${splitName(media.name)[1].slice(1, 5) || "file"}</span>
        <span><b>${media.name}</b><small>${[fmtBytes(media.size), fmtDuration(media.duration)].filter(Boolean).join(", ")}</small></span></button>
      <button class="icon-button" data-do="chatDownload" data-id="${message.id}" title="Download">${icon("download", `Download ${media.name}`)}</button></div>`;
  }

  async #loadPicture(tile) {
    this.#pictures.unobserve(tile);
    const id = Number(tile.dataset.id), { peer, id: chat } = this.#chat, message = this.#history.messages.find((m) => m.id === id);
    const url = await this.#thumbnails.get({ peer, chat, messageId: id, message }).catch(() => null);
    if (!url || !tile.isConnected) return;
    const image = Object.assign(new Image(), { src: url, alt: "", draggable: false });
    image.addEventListener("load", () => tile.prepend(image));
  }

  // ==================== WRITING ====================

  #keepDraft() {
    const field = $(".composer textarea", this.#element);
    if (this.#chat && field) this.#drafts.set(this.#chat.id, field.value);
  }

  #prepareComposer() {
    const form = $(".composer", this.#element), field = $("textarea", form);
    const fit = () => { field.style.height = "auto"; field.style.height = `${Math.min(field.scrollHeight + 2, 140)}px`; };
    field.value = this.#drafts.get(this.#chat.id) || "";
    fit();
    field.addEventListener("input", fit);
    field.addEventListener("keydown", (event) => {
      // On a touch keyboard there is no Shift+Enter, so Enter has to make the new line there.
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || matchMedia("(pointer: coarse)").matches) return;
      event.preventDefault();
      form.requestSubmit();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const text = field.value.trim();
      if (!text) return;
      field.value = "";
      fit();
      field.focus();
      this.#send(text);
    });
  }

  #send(text) {
    const entry = { chat: this.#chat.id, key: `w${++this.#keys}`, text, failed: null };
    this.#outbox.push(entry);
    this.#deliver(entry, this.#history);
    this.#scrollToEnd();
  }

  #sendAgain(key) {
    const entry = this.#outbox.find((m) => m.key === key);
    entry.failed = null;
    this.#deliver(entry, this.#history);
  }

  async #deliver(entry, history) {
    this.#draw();
    try {
      this.#onSent(history.chat, await history.send(entry.text));
      this.#outbox = this.#outbox.filter((m) => m !== entry);
      if (history === this.#history && history.hasNewer) return this.open(history.chat, { isAfresh: true }); // the message is far below
    } catch (error) {
      console.error("Sending a message:", error);
      entry.failed = `Not sent. ${explainError(error)}`;
    }
    if (history !== this.#history) {
      if (entry.failed) toast(`Your message to ${history.chat.title} wasn't sent. ${entry.failed.slice(10)}`, { kind: "error" });
      return;
    }
    this.#draw();
    this.#scrollToEnd();
  }
}

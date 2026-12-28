// Shows a file large, with the files before and after it one key away.
import { fmtBytes, fmtDate, splitName } from "../helpers.js";
import { existingMessages } from "../messages.js";
import { TEXT_LIMIT, neighbour, previewOf, textOf } from "../previews.js";
import { RemoteFile } from "../downloader.js";
import { explainError } from "../retry.js";
import { serveMedia } from "../streams.js";
import { $, html, icon, render, toElement } from "./dom.js";
import { colourOf, kindOf } from "./kinds.js";
import { showLayer } from "./layers.js";

const SWIPE = 60;  // pixels
const METER = { cells: 48, columns: 12 };

const until = (element, event) => new Promise((resolve, reject) => {
  element.addEventListener(event, resolve, { once: true });
  element.addEventListener("error", () => reject(new Error("unplayable")), { once: true });
});

export class Preview {
  #client; #thumbnails; #download;
  #element = null; #close = null; #source = null; #file = null;
  #index = 0;
  #stop = null;      // ends what loads for the current file
  #cleanUp = [];     // what to give back when it is left

  /**
   * @param {object} options
   * @param {import("../thumbnails.js").Thumbnails} options.thumbnails
   * @param {(file: object) => void} options.download
   */
  constructor({ client, thumbnails, download }) {
    this.#client = client;
    this.#thumbnails = thumbnails;
    this.#download = download;
  }

  /**
   * @param {object} file one of `source.files()`
   * @param {object} source
   * @param {() => object[]} source.files the files that can be looked through, as they are now
   * @param source.peer the chat with these files
   * @param {string} source.chat the same chat as text
   * @param {(file, place) => void} [source.menu] opens a menu with everything else that can be done
   */
  open(file, source) {
    this.#source = source;
    if (!this.#element) this.#build();
    this.#show(file);
  }

  /** The files may have changed: follows a new name, and goes on if the file is no longer among them. */
  update() {
    if (!this.#element) return;
    const files = this.#source.files(), file = files.find((f) => f.id === this.#file.id);
    if (file) {
      this.#file = file;
      this.#drawHead();
    } else if (files.length) {
      this.#show(files[Math.min(this.#index, files.length - 1)]);
    } else {
      this.#close();
    }
  }

  #build() {
    this.#element = toElement(html`<dialog class="preview" aria-label="Preview" tabindex="-1">
      <header class="preview-head"></header>
      <div class="preview-stage" tabindex="-1"></div>
      <button class="icon-button preview-step before" data-step="-1" title="Previous file">${icon("left", "Previous file")}</button>
      <button class="icon-button preview-step after" data-step="1" title="Next file">${icon("right", "Next file")}</button></dialog>`);
    this.#close = showLayer(this.#element, () => { this.#leave(); this.#element = null; });
    this.#element.focus();

    this.#element.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (button?.dataset.step) this.#step(Number(button.dataset.step));
      else if (button?.dataset.preview === "retry") this.#show(this.#file);
      else if (button?.dataset.preview === "close") this.#close();
      else if (button?.dataset.preview === "download") this.#download(this.#file);
      else if (button?.dataset.preview === "menu") this.#source.menu(this.#file, { below: button });
      else if (event.target.matches(".preview-stage img")) this.#zoom(event.target, event);
    });
    this.#element.addEventListener("keydown", (event) => {
      const image = $(".preview-stage > img", this.#element);
      if (event.key === " " && image && !event.target.closest("button")) {
        event.preventDefault();
        return this.#zoom(image);
      }
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step || event.target.closest("video, audio, pre, .menu") || event.altKey) return; // those use the arrow keys themselves
      event.preventDefault();
      this.#step(step);
    });
    this.#listenForSwipes($(".preview-stage", this.#element));
  }

  #listenForSwipes(stage) {
    let start = null;
    stage.addEventListener("touchstart", ({ touches }) => {
      const isZoomed = stage.classList.contains("zoomed") || window.visualViewport?.scale > 1.01; // then a finger moves the picture
      start = touches.length === 1 && !isZoomed ? touches[0] : null;
    }, { passive: true });
    stage.addEventListener("touchend", ({ changedTouches: [end] }) => {
      if (!start) return;
      const x = end.clientX - start.clientX, y = end.clientY - start.clientY;
      if (Math.abs(x) > SWIPE && Math.abs(x) > 2 * Math.abs(y)) this.#step(x < 0 ? 1 : -1);
    }, { passive: true });
  }

  #step(step) {
    const next = neighbour(this.#source.files(), this.#file.id, step);
    if (next) this.#show(next);
  }

  // ==================== ONE FILE ====================

  #drawHead() {
    const files = this.#source.files(), { name, size, type, uploadDate } = this.#file;
    this.#index = files.findIndex((f) => f.id === this.#file.id);
    render($(".preview-head", this.#element), html`
      <div class="preview-name"><b title="${name}">${name}</b>
        <small>${[size ? fmtBytes(size) : "Empty", kindOf(type), fmtDate(uploadDate)].filter(Boolean).join(" · ")}</small></div>
      ${files.length > 1 && html`<span class="preview-count">${this.#index + 1} of ${files.length}</span>`}
      <button class="icon-button" data-preview="download" title="Download">${icon("download", "Download")}</button>
      ${this.#source.menu && html`<button class="icon-button" data-preview="menu" aria-haspopup="menu" title="More actions">${icon("more", "More actions")}</button>`}
      <button class="icon-button" data-preview="close" title="Close">${icon("close", "Close")}</button>`);
    for (const button of this.#element.querySelectorAll(".preview-step")) button.hidden = files.length < 2;
  }

  /** Gives back everything the last file has used. */
  #leave() {
    this.#stop?.abort(new DOMException("Another file is shown.", "AbortError"));
    for (const action of this.#cleanUp.splice(0)) action();
  }

  async #show(file) {
    this.#leave();
    this.#file = file;
    this.#drawHead();
    const stop = this.#stop = new AbortController(), { signal } = stop;
    const stage = $(".preview-stage", this.#element);
    stage.classList.remove("zoomed");
    const canStream = Boolean(navigator.serviceWorker?.controller);
    const { kind, mimeType } = previewOf(file, { canStream });
    stage.dataset.kind = kind;

    if (kind === "empty") return this.#say(stage, "This file is empty", "It has a name, but nothing in it.");
    this.#drawWaiting(stage, file);
    this.#showThumbnail(stage, file, signal);
    if (kind === "none") return this.#say(stage, "No preview for this kind of file", "Download it to open it with another app.");
    if (kind === "large") return this.#say(stage, "Too large for a preview", `${fmtBytes(file.size)} don't fit into this page. Download the file to open it.`);

    try {
      const message = file.message || (await existingMessages(this.#client, this.#source.peer, [file.messageId], { signal })).get(file.messageId);
      signal.throwIfAborted();
      if (!message?.media) throw new Error("This file no longer exists in Telegram.");
      const remote = new RemoteFile(this.#client, this.#source.peer, message);
      const load = () => remote.blob(mimeType, { signal, onProgress: (bytes) => this.#setProgress(stage, bytes / remote.size) }).then((blob) => {
        const url = URL.createObjectURL(blob);
        this.#cleanUp.push(() => URL.revokeObjectURL(url));
        return url;
      });
      const content = await this.#make[kind]({ file, remote, mimeType, signal, load, canStream });
      signal.throwIfAborted();
      stage.replaceChildren(content);
      if (kind === "video" || kind === "audio") content.querySelector("video, audio").play().catch(() => {}); // some browsers want a click first
    } catch (error) {
      if (signal.aborted) return;
      if (error.message === "unplayable" || error.name === "EncodingError") {
        return this.#say(stage, `This browser can't ${kind === "video" || kind === "audio" ? "play" : "show"} this file`, "Download it to open it with another app.");
      }
      console.error("Preview:", error);
      this.#say(stage, "The preview couldn't be loaded", explainError(error), true);
    }
  }

  #make = {
    image: async ({ file, load }) => {
      const image = Object.assign(new Image(), { src: await load(), alt: file.name, draggable: false });
      await image.decode();
      return image;
    },

    pdf: async ({ file, load }) => {
      if (navigator.pdfViewerEnabled === false) throw new Error("unplayable");
      return Object.assign(document.createElement("iframe"), { src: await load(), title: file.name });
    },

    text: async ({ file, remote, signal }) => {
      const text = textOf(await remote.piece(0, { signal }));
      return toElement(html`<div class="preview-text">${file.size > TEXT_LIMIT && html`<p class="notice">${icon("info")}<span>This is the first megabyte of ${fmtBytes(file.size)}. Download the file to read all of it.</span></p>`}<pre tabindex="0">${text}</pre></div>`);
    },

    video: (options) => this.#player("video", options),
    audio: (options) => this.#player("audio", options),
  };

  async #player(kind, { file, remote, mimeType, signal, load, canStream }) {
    const player = Object.assign(document.createElement(kind), { controls: true, playsInline: true, preload: "auto" });
    this.#cleanUp.push(() => { player.pause(); player.removeAttribute("src"); player.load(); });
    if (canStream) {
      const { url, close } = serveMedia(remote, mimeType);
      this.#cleanUp.push(close);
      player.src = url;
    } else {
      player.src = await load();
    }
    await until(player, "loadedmetadata").catch(async (error) => {
      await remote.piece(0, { signal }); // to the player, a broken connection looks the same as a file it can't play
      throw error;
    });
    const box = toElement(html`<div class="preview-player" style="--kind:${colourOf(file.type)}">${kind === "audio" && html`<span class="extension">${splitName(file.name)[1].slice(1) || "audio"}</span>`}</div>`);
    box.append(player);
    return box;
  }

  // ==================== WAITING AND FAILING ====================

  #drawWaiting(stage, file) {
    render(stage, html`<div class="preview-wait" style="--kind:${colourOf(file.type)}">
      <span class="extension">${splitName(file.name)[1].slice(1) || kindOf(file.type)}</span>
      <span class="meter" style="--columns:${METER.columns};--rows:${METER.cells / METER.columns};--full:0;--rest:0" role="progressbar" aria-label="Loading"></span></div>`);
  }

  #setProgress(stage, fraction) {
    const meter = $(".meter", stage), cells = Math.round(Math.min(1, fraction) * METER.cells);
    meter?.style.setProperty("--full", Math.floor(cells / METER.columns));
    meter?.style.setProperty("--rest", cells % METER.columns);
    meter?.setAttribute("aria-valuenow", Math.round(fraction * 100));
  }

  /** The small picture is usually there at once and stands in until the file has loaded. */
  async #showThumbnail(stage, file, signal) {
    const { peer, chat } = this.#source;
    const url = await this.#thumbnails.get({ peer, chat, messageId: file.messageId, message: file.message }).catch(() => null);
    const wait = $(".preview-wait", stage);
    if (!url || signal.aborted || !wait) return;
    wait.classList.add("has-picture");
    wait.prepend(Object.assign(new Image(), { src: url, alt: "", className: "preview-thumb", draggable: false }));
  }

  #say(stage, title, text, canRetry = false) {
    let wait = $(".preview-wait", stage);
    if (!wait) {
      render(stage, html`<div class="preview-wait"></div>`);
      wait = $(".preview-wait", stage);
    }
    $(".meter", wait)?.remove();
    wait.append(toElement(html`<div class="preview-note"><h2>${title}</h2><p>${text}</p>
      ${canRetry ? html`<button class="button" data-preview="retry">Try again</button>` : this.#file.size > 0 && html`<button class="button main" data-preview="download">${icon("download")}Download</button>`}</div>`));
  }

  /** Shows an image in its real size and back, around the point that was clicked, or its middle. */
  #zoom(image, click) {
    const stage = image.parentElement, box = image.getBoundingClientRect();
    const x = click ? (click.clientX - box.left) / box.width : .5, y = click ? (click.clientY - box.top) / box.height : .5;
    const isZoomed = stage.classList.toggle("zoomed");
    if (!isZoomed) return image.style.removeProperty("width");
    image.style.width = `${Math.max(image.naturalWidth, box.width * 2)}px`;
    stage.scrollLeft = image.offsetWidth * x - stage.clientWidth / 2;
    stage.scrollTop = image.offsetHeight * y - stage.clientHeight / 2;
  }
}

// The panel with the uploads and downloads.
import { fmtDuration } from "../helpers.js";
import { overviewOf, statusOf } from "../progress.js";
import { $, $$, html, icon, onAction, render, toElement } from "./dom.js";

const EVERY = 200;           // ms between two drawings
const MOST = 60;             // rows; nobody reads more, and each costs time
const LEAVE_AFTER = 8000;    // ms until a list where everything went well goes away
const SQUARES = 40;          // in a strip, see app.css

/** Only whole squares light up. */
const fill = (strip, fraction) => strip?.style.setProperty("--filled", Math.floor(Math.min(1, fraction) * SQUARES));

// What needs attention or moves stands on top.
const ORDER = { running: 0, paused: 1, failed: 2, waiting: 3, done: 4 };

export class TransferPanel {
  #queue; #isSaved;
  #element = $("#transfers");
  #rows = new Map();  // transfer -> its row
  #timer = null; #leaving = null;
  #known = 0;

  /**
   * @param {object} options
   * @param {import("../transfers.js").TransferQueue} options.queue
   * @param {() => boolean} options.isSaved whether the drive with the new files is stored in Telegram
   */
  constructor({ queue, isSaved }) {
    this.#queue = queue;
    this.#isSaved = isSaved;
    const of = (button) => [...this.#rows].find(([, row]) => row.contains(button))[0];
    onAction({
      foldTransfers: () => { this.#isFolded = !this.#isFolded; this.#draw(); },
      closeTransfers: () => queue.clearFinished(),
      pauseTransfer: (button) => queue.pause(of(button)),
      resumeTransfer: (button) => queue.resume(of(button)),
      retryTransfer: (button) => queue.retry(of(button)),
      cancelTransfer: (button) => queue.cancel(of(button)),
      pauseAll: () => queue.items.forEach((item) => queue.pause(item)),
      resumeAll: () => queue.items.forEach((item) => queue.resume(item)),
      retryAll: () => queue.items.forEach((item) => queue.retry(item)),
      cancelAll: () => queue.items.filter((item) => !item.isOver).forEach((item) => queue.cancel(item)),
    });
    render(this.#element, html`<header class="transfers-head">
        <button class="transfers-title" data-do="foldTransfers"><b></b><small></small></button>
        <button class="icon-button small" data-do="foldTransfers"></button>
        <button class="icon-button small" data-do="closeTransfers" aria-label="Close" title="Close">${icon("close")}</button>
      </header>
      <div class="strip" role="progressbar" aria-label="All transfers" aria-valuemin="0" aria-valuemax="100"></div>
      <ul class="transfer-list"></ul><footer class="transfers-foot"></footer>`);
  }

  get #isFolded() { return this.#element.dataset.folded === "true"; }
  set #isFolded(value) { this.#element.dataset.folded = String(value); }

  /** Something has changed. Many changes in a short time are drawn once. */
  changed() {
    this.#timer ??= setTimeout(() => { this.#timer = null; this.#draw(); }, EVERY);
  }

  #draw() {
    const { items, isBusy } = this.#queue;
    clearTimeout(this.#leaving);
    this.#element.hidden = !items.length;
    if (!items.length) { this.#rows.clear(); this.#known = 0; return render($(".transfer-list", this.#element), ""); }
    if (!this.#known) this.#isFolded = matchMedia("(max-width: 819px)").matches; // a phone has no room for it at first
    this.#known = items.length;

    this.#drawHead(items, isBusy);
    this.#drawRows(items);
    this.#drawFoot(items);
    if (!isBusy && items.every((item) => item.state === "done" && !item.note)) this.#leaving = setTimeout(() => this.#leave(), LEAVE_AFTER);
  }

  #leave() {
    if (this.#element.matches(":hover, :focus-within")) this.#leaving = setTimeout(() => this.#leave(), 2000);
    else this.#queue.clearFinished();
  }

  #drawHead(items, isBusy) {
    const { title, fraction, secondsLeft } = overviewOf(items);
    $("b", this.#element).textContent = title;
    $(".transfers-title small", this.#element).textContent = [isBusy && `${Math.floor(fraction * 100)}%`, secondsLeft !== null && isBusy && `${fmtDuration(secondsLeft)} left`].filter(Boolean).join(", ");
    const [, fold, close] = $$("header button", this.#element);
    fold.title = this.#isFolded ? "Show the list" : "Hide the list";
    render(fold, icon(this.#isFolded ? "up" : "down", fold.title));
    for (const button of $$("[data-do=foldTransfers]", this.#element)) button.setAttribute("aria-expanded", String(!this.#isFolded));
    close.hidden = isBusy;
    const strip = $(".strip", this.#element);
    fill(strip, fraction);
    strip.setAttribute("aria-valuenow", Math.floor(fraction * 100));
  }

  #drawRows(items) {
    const list = $(".transfer-list", this.#element);
    const shown = items.map((item, i) => [item, i]).sort(([a, i], [b, j]) => ORDER[a.state] - ORDER[b.state] || i - j).slice(0, MOST).map(([item]) => item);
    for (const [item, row] of this.#rows) if (!shown.includes(item)) { row.remove(); this.#rows.delete(item); }
    shown.forEach((item, i) => {
      let row = this.#rows.get(item);
      if (!row) this.#rows.set(item, row = toElement(html`<li class="transfer"></li>`));
      this.#drawRow(item, row);
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] || null);
    });
  }

  /** The buttons are made anew only when the state changes, so that they can be clicked while the numbers run. */
  #drawRow(item, row) {
    if (row.dataset.state !== item.state) {
      row.dataset.state = item.state;
      const button = (action, symbol, label) => html`<button class="icon-button small" data-do="${action}" title="${label}">${icon(symbol, `${label}: ${item.name}`)}</button>`;
      render(row, html`<span class="transfer-sign"></span>
        <span class="transfer-text"><b title="${item.name}">${item.name}</b><small></small></span>
        <span class="transfer-buttons">
          ${(item.state === "running" || item.state === "waiting") && button("pauseTransfer", "pause", "Pause")}
          ${item.state === "paused" && button("resumeTransfer", "play", "Go on")}
          ${item.state === "failed" && button("retryTransfer", "retry", "Try again")}
          ${item.state !== "done" && button("cancelTransfer", "close", item.state === "failed" ? "Remove from the list" : "Cancel")}</span>
        ${(item.state === "running" || item.state === "paused") && html`<span class="strip" aria-hidden="true"></span>`}`);
    }
    const sign = this.#signFor(item);
    if (row.dataset.sign !== sign) {
      row.dataset.sign = sign;
      render($(".transfer-sign", row), icon(sign));
    }
    const text = statusOf(item), line = $("small", row);
    if (line.textContent !== text) line.textContent = text;
    fill($(".strip", row), item.size ? item.loaded / item.size : 0);
  }

  /** One tick: the file has arrived. Two ticks: the drive that lists it is saved as well. */
  #signFor({ state, kind }) {
    if (state === "failed") return "warning";
    if (state === "waiting") return "recent";
    if (state === "done") return kind === "upload" && this.#isSaved() ? "checks" : "check";
    return kind === "upload" ? "upload" : "download";
  }

  #drawFoot(items) {
    const has = (state) => items.some((item) => item.state === state), active = items.filter((item) => !item.isOver).length;
    const button = (action, label) => html`<button class="link" data-do="${action}">${label}</button>`;
    const markup = html`${items.length > MOST && html`<span>${(items.length - MOST).toLocaleString("en-US")} more</span>`}
      ${active > 1 && (has("running") || has("waiting") ? button("pauseAll", "Pause all") : button("resumeAll", "Resume all"))}
      ${items.filter((item) => item.state === "failed").length > 1 && button("retryAll", "Try all again")}
      ${active > 1 && button("cancelAll", "Cancel all")}`;
    const foot = $(".transfers-foot", this.#element);
    if (foot.source === markup.text) return;
    foot.source = markup.text;
    render(foot, markup);
    foot.hidden = !foot.children.length;
  }
}

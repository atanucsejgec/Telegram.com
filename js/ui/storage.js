// The storage page: what the drive consists of, and which files take the most room.
import { liveFolders, pathOf } from "../drive-model.js";
import { fmtBytes, fmtDate } from "../helpers.js";
import { largest, storageByType } from "../listing.js";
import { $, $$, html, icon, onAction, render } from "./dom.js";
import { cellsOf, colourOf, kindOf, nameOf } from "./kinds.js";

const CELLS = 200;
const STEP = 50; // rows that are added at a time
const MB = 1024 * 1024;
const SIZES = [[0, "Any size"], [10 * MB, "Over 10 MB"], [100 * MB, "Over 100 MB"], [500 * MB, "Over 500 MB"], [1024 * MB, "Over 1 GB"]];

const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const percent = (part, all) => (all ? (part / all < 0.01 ? "under 1%" : `${Math.round((part / all) * 100)}%`) : "0%");

export class StorageScreen {
  #drive; #run; #element = $("#storage-screen");
  #type = "all"; #atLeast = 0; #rows = STEP;
  #files = [];

  /**
   * @param {object} options
   * @param {(name: string, items: object[]) => void} options.run does what the user has chosen
   */
  constructor({ drive, run }) {
    this.#drive = drive;
    this.#run = run;
    onAction({
      storageType: (button) => this.#filter({ type: button.dataset.type === this.#type ? "all" : button.dataset.type }),
      storageMore: () => { this.#rows += STEP; this.draw(); },
      storageRow: (button) => this.#run(button.dataset.choice, [this.#files.find((file) => file.id === button.closest("tr").dataset.key)]),
    });
    this.#element.addEventListener("change", ({ target }) => { if (target.name === "atLeast") this.#filter({ atLeast: Number(target.value) }); });
  }

  /** The files of the table in their order, for going through them in the preview. */
  get files() { return this.#files; }

  #filter({ type = this.#type, atLeast = this.#atLeast }) {
    this.#type = type;
    this.#atLeast = atLeast;
    this.#rows = STEP;
    this.draw();
  }

  draw() {
    const { store: { data }, canPost } = this.#drive;
    const groups = storageByType(data), total = groups.reduce((sum, g) => sum + g.size, 0), count = groups.reduce((sum, g) => sum + g.count, 0);
    const cells = cellsOf(groups.map((g) => g.size), CELLS);
    if (!groups.some((g) => g.type === this.#type)) this.#type = "all";
    this.#files = largest(data, { type: this.#type, atLeast: this.#atLeast });
    const isOther = (group) => this.#type !== "all" && group.type !== this.#type;

    // The page keeps its place while the drive changes, and so does the focus: after a file has gone, the next one has it.
    const controls = () => $$("button, input", this.#element);
    const top = this.#element.scrollTop, focused = controls().indexOf(document.activeElement);
    render(this.#element, html`
      <div class="title-line"><h1>Storage Analytics</h1></div>
      ${count === 0 ? html`<div class="empty">${icon("analytics")}<h2>Nothing stored yet</h2><p>As soon as there are files, this page shows what takes the most room.</p></div>` : html`
      <div class="storage-page">
        <p class="storage-sum"><b>${fmtBytes(total)}</b> in ${plural(count, "file")} and ${plural(liveFolders(data).length - 1, "folder")}. A file has ${fmtBytes(total / count)} on average. Telegram sets no limit on the total.</p>
        <div class="storage-wall" aria-hidden="true">${groups.map((group, i) => Array.from({ length: cells[i] }, () => html`<i style="color:${colourOf(group.type)}" ${isOther(group) && html`class="dim"`}></i>`))}</div>
        <div class="storage-kinds" role="group" aria-label="Show only one kind of file">${groups.map((group) => html`
          <button class="storage-kind" data-do="storageType" data-type="${group.type}" aria-pressed="${String(group.type === this.#type)}" style="--kind:${colourOf(group.type)}">
            <span class="storage-kind-name">${nameOf(group.type)}</span><b>${fmtBytes(group.size)}</b><small>${plural(group.count, "file")}, ${percent(group.size, total)}</small></button>`)}</div>
        <div class="storage-files-head">
          <h2>Largest ${this.#type === "all" ? "files" : nameOf(this.#type).toLowerCase()}</h2>
          <div class="tabs" role="radiogroup" aria-label="Size">${SIZES.map(([size, label]) => html`<label><input type="radio" name="atLeast" value="${size}" ${size === this.#atLeast && html`checked`}><span>${label}</span></label>`)}</div>
        </div>
        ${this.#files.length ? html`<table class="storage-table">
          <thead><tr><th>Name</th><th class="num">Size</th><th class="wide">Kind</th><th class="wide">Folder</th><th class="wide num">Added</th><th><span class="hidden-text">Actions</span></th></tr></thead>
          <tbody>${this.#files.slice(0, this.#rows).map((file) => html`<tr data-key="${file.id}">
            <td><button class="storage-name" data-do="storageRow" data-choice="open" title="${file.name}">${file.name}</button></td>
            <td class="num">${file.size ? fmtBytes(file.size) : "Empty"}</td>
            <td class="wide">${kindOf(file.type)}</td>
            <td class="wide"><button class="storage-folder" data-do="storageRow" data-choice="locate" title="Show in its folder">${pathOf(data, file.folderId).at(-1).name}</button></td>
            <td class="wide num">${fmtDate(file.uploadDate)}</td>
            <td class="storage-actions">
              <button class="icon-button small" data-do="storageRow" data-choice="download" title="Download">${icon("download", `Download ${file.name}`)}</button>
              ${canPost && html`<button class="icon-button small" data-do="storageRow" data-choice="trash" title="Move to trash">${icon("trash", `Move ${file.name} to trash`)}</button>`}</td></tr>`)}</tbody></table>`
        : html`<p class="storage-none">No ${this.#type === "all" ? "file" : `${nameOf(this.#type).toLowerCase()}`} of that size.</p>`}
        ${this.#files.length > this.#rows && html`<button class="button wide" data-do="storageMore">Show ${Math.min(STEP, this.#files.length - this.#rows)} more of ${(this.#files.length - this.#rows).toLocaleString("en-US")}</button>`}
      </div>`}`);
    this.#element.scrollTop = top;
    if (focused >= 0) (controls()[focused] || controls().at(-1))?.focus({ preventScroll: true });
  }
}

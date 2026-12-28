// Dragging: files from the computer onto the page, and items of the drive into folders or the trash.
import { readDrop } from "../dropped.js";
import { $, $$, html, render, toElement } from "./dom.js";

const ITEMS = "application/x-telegram-drive"; // marks what comes from this page

/**
 * @param {object} options
 * @param {() => boolean} options.isBlocked something lies on top of the page, or nothing may be added
 * @param {import("./files.js").FilesScreen} options.files
 * @param {(folderId?: string) => string} options.nameOfFolder of the folder that files would go into
 * @param {(dropped: object, folderId?: string) => void} options.upload
 * @param {(items: object[], folderId: string) => void} options.move
 * @param {(items: object[]) => void} options.trash
 */
export function listenForDrops({ isBlocked, files, nameOfFolder, upload, move, trash }) {
  const overlay = $("#drop");
  let dragged = null; // items of the drive that are being dragged

  const targetOf = (event) => event.target.closest?.("[data-drop]") || null;
  const mark = (target) => { for (const element of $$(".over")) if (element !== target) element.classList.remove("over"); target?.classList.add("over"); };
  const end = () => { dragged = null; mark(null); overlay.hidden = true; };

  document.addEventListener("dragstart", (event) => {
    const id = event.target.closest?.(".item")?.dataset.key;
    if (!id) return;
    if (!files.selection.has(id)) files.selection.only(id);
    dragged = files.selected;
    event.dataTransfer.setData(ITEMS, "");
    event.dataTransfer.effectAllowed = "move";
    if (dragged.length > 1) {
      const badge = toElement(html`<div class="drag-badge">${dragged.length} items</div>`);
      document.body.append(badge);
      event.dataTransfer.setDragImage(badge, 12, 12);
      setTimeout(() => badge.remove());
    }
  });
  document.addEventListener("dragend", end);

  document.addEventListener("dragover", (event) => {
    const hasFiles = event.dataTransfer.types.includes("Files");
    if (!dragged && !hasFiles) return;
    if (hasFiles) event.preventDefault(); // otherwise the browser would open the file in place of this page
    if (isBlocked()) { event.dataTransfer.dropEffect = "none"; return; }
    const target = targetOf(event), folderId = target?.dataset.drop;
    if (dragged) {
      const isAllowed = folderId && !dragged.some((item) => item.id === folderId);
      mark(isAllowed ? target : null);
      if (isAllowed) event.preventDefault();
      return;
    }
    const isFolder = folderId && folderId !== "trash";
    event.dataTransfer.dropEffect = "copy";
    mark(isFolder ? target : null);
    overlay.hidden = false;
    render($("span", overlay), `Drop to upload into “${nameOfFolder(isFolder ? folderId : undefined)}”`);
  });

  document.addEventListener("dragleave", (event) => { if (!event.relatedTarget) { mark(null); overlay.hidden = true; } });

  document.addEventListener("drop", async (event) => {
    const { types } = event.dataTransfer, items = dragged, folderId = targetOf(event)?.dataset.drop;
    end();
    if (types.includes("Files")) event.preventDefault();
    if (isBlocked()) return;
    if (items) {
      event.preventDefault();
      if (folderId === "trash") trash(items);
      else if (folderId) move(items, folderId);
    } else if (types.includes("Files")) {
      upload(await readDrop(event.dataTransfer), folderId === "trash" ? undefined : folderId);
    }
  });
}

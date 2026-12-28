// Everything that lies on top of the page: dialogs, menus and short messages.
// Each layer has an entry in the browser's history, so that the Back button closes it.
import { $, $$, html, icon, toElement } from "./dom.js";

/** @type {import("../navigator.js").Navigator} */
let navigator;
export function useNavigator(value) { navigator = value; }

const FADE = 200; // ms, as in base.css

/** New layers must live inside an open dialog, because the rest of the page doesn't react while one is open. */
const topOfPage = () => $$("dialog[open]").at(-1) || document.body;

/** Keeps the short messages above whatever is open. Moving them hides them, so they are shown again. */
function liftToasts() {
  const list = $("#toasts"), home = topOfPage();
  if (list.matches(":popover-open")) list.hidePopover();
  if (list.parentElement !== home) home.append(list);
  if (list.children.length) list.showPopover();
}

/** Gives the focus back. A tile that was drawn anew meanwhile, for example with another name, gets it all the same. */
function focusAgain(element) {
  if (!element || element.isConnected) return element?.focus?.({ preventScroll: true });
  const key = element.closest("[data-key]")?.dataset.key;
  const again = key && $$(`[data-key="${CSS.escape(key)}"]`).find((e) => e.checkVisibility());
  if (again) (again.hasAttribute("tabindex") ? again : $("button", again))?.focus();
}

// ==================== DIALOGS ====================

let count = 0;

/**
 * Shows a <dialog> above everything else.
 * @param {HTMLDialogElement} element
 * @param {() => void} [onClose] runs once, whichever way it is closed
 * @returns {() => void} closes it
 */
export function showLayer(element, onClose) {
  const before = document.activeElement;
  const close = navigator.open(() => {
    element.close();
    liftToasts();
    setTimeout(() => element.remove(), FADE);
    focusAgain(before);
    onClose?.();
  });
  element.addEventListener("cancel", (event) => { event.preventDefault(); close(); }); // the Escape key
  document.body.append(element);
  element.showModal();
  liftToasts();
  return close;
}

/**
 * Opens a dialog in the middle of the page.
 * @param {object} options
 * @param {string} [options.title]
 * @param {Markup} options.body
 * @param {Markup} [options.buttons] the row at the bottom
 * @param {string} [options.className]
 * @param {(form: FormData, submitter: HTMLElement|null) => void} [options.onSubmit]
 * @param {() => void} [options.onClose]
 * @returns {{ element: HTMLDialogElement, close: () => void }}
 */
export function openDialog({ title, body, buttons, className = "", onSubmit, onClose }) {
  const id = `dialog-${++count}`;
  const element = toElement(html`
    <dialog class="dialog ${className}" ${title ? html`aria-labelledby="${id}"` : ""}>
      <form class="dialog-form">
        ${title && html`<header class="dialog-head"><h2 id="${id}">${title}</h2>
          <button type="button" class="icon-button" data-close aria-label="Close">${icon("close")}</button></header>`}
        <div class="dialog-body">${body}</div>
        ${buttons && html`<footer class="dialog-buttons">${buttons}</footer>`}
      </form>
    </dialog>`);
  const close = showLayer(element, onClose);
  element.addEventListener("click", (event) => {
    if (event.target === element || event.target.closest("[data-close]")) close();
  });
  $("form", element).addEventListener("submit", (event) => {
    event.preventDefault();
    onSubmit?.(new FormData(event.target, event.submitter), event.submitter);
  });
  return { element, close };
}

const cancelButton = (text = "Cancel", isFirst = false) => html`<button type="button" class="button quiet" data-close ${isFirst && html`autofocus`}>${text}</button>`;

/** Asks a yes or no question. If a yes can't be undone, the Enter key says no. */
export function ask({ title, text, yes, no, isDangerous = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const { close } = openDialog({
      title,
      body: html`<p>${text}</p>`,
      buttons: html`${cancelButton(no, isDangerous)}<button class="button ${isDangerous ? "danger" : "main"}" ${!isDangerous && html`autofocus`}>${yes}</button>`,
      onSubmit: () => { answer = true; close(); },
      onClose: () => resolve(answer),
    });
  });
}

/** Tells something that needs to be read. */
export function tell({ title, text, body = html`<p>${text}</p>` }) {
  openDialog({ title, body, buttons: html`<button type="button" class="button main" data-close autofocus>OK</button>` });
}

/** Shows a problem at the end of a dialog's content, or above the button of a form. */
export function showFormError(form, message) {
  let line = $(".form-error", form);
  if (!line) {
    line = toElement(html`<p class="form-error" role="alert"></p>`);
    const body = $(".dialog-body", form);
    if (body) body.append(line);
    else $("[type=submit]", form).before(line);
  }
  line.textContent = message;
}

/**
 * Asks for a line of text. `submit` may throw: the dialog then stays open and shows why.
 * @param {{ title, label, value?, yes, selection?: [number, number], extra?: Markup, submit: (text: string, form: FormData) => void }} options
 */
export function askText({ title, label, value = "", yes, selection, extra, submit }) {
  const { element, close } = openDialog({
    title,
    body: html`<label class="field"><span>${label}</span><input name="text" value="${value}" autocomplete="off" autofocus></label>${extra}`,
    buttons: html`${cancelButton()}<button class="button main">${yes}</button>`,
    onSubmit: (form) => {
      try {
        submit(form.get("text"), form);
        close();
      } catch (error) {
        showFormError(element, error.message);
        $("input", element).focus();
      }
    },
  });
  $("input", element).setSelectionRange(...(selection || [0, value.length]));
}

// ==================== MENUS ====================

const LINE = "line"; // separates groups of a menu

/**
 * Opens a menu at a point or below a button. On phones it comes from the bottom of the screen.
 * @param {(null | false | "line" | { label: string, icon?: string, keys?: string, hint?: string, isDangerous?: boolean, isChecked?: boolean, run: () => void })[]} entries
 * @param {{ at?: { x: number, y: number }, below?: Element, label: string }} place
 */
export function openMenu(entries, { at, below, label }) {
  const visible = entries.filter(Boolean);
  const items = visible.filter((entry) => entry !== LINE);
  const layer = toElement(html`
    <div class="menu-layer" popover="manual">
      <div class="menu" role="menu" aria-label="${label}">
        ${visible.map((entry, i) => {
          if (entry === LINE) return i > 0 && i < visible.length - 1 && visible[i - 1] !== LINE && html`<hr>`;
          const role = entry.isChecked === undefined ? "menuitem" : "menuitemradio";
          return html`<button type="button" class="menu-item ${entry.isDangerous && "dangerous"}" role="${role}" ${entry.isChecked !== undefined && html`aria-checked="${String(entry.isChecked)}"`} tabindex="-1">
            ${icon(entry.icon || (entry.isChecked ? "check" : "none"))}
            <span>${entry.label}${entry.hint && html`<small>${entry.hint}</small>`}</span>
            ${entry.keys && html`<kbd>${entry.keys}</kbd>`}</button>`;
        })}
      </div>
    </div>`);
  const menu = $(".menu", layer), buttons = $$("button", layer);
  const before = document.activeElement;
  const close = navigator.open(() => {
    layer.hidePopover();
    setTimeout(() => layer.remove(), FADE);
    below?.setAttribute("aria-expanded", "false");
    if (layer.contains(document.activeElement) || document.activeElement === document.body) focusAgain(before);
  });

  buttons.forEach((button, i) => button.addEventListener("click", () => { close(); items[i].run(); }));
  layer.addEventListener("click", (event) => { if (event.target === layer) close(); });
  layer.addEventListener("contextmenu", (event) => { event.preventDefault(); if (event.target === layer) close(); });
  layer.addEventListener("keydown", (event) => {
    const index = buttons.indexOf(document.activeElement);
    const next = { ArrowDown: index + 1, ArrowUp: index < 0 ? -1 : index - 1, Home: 0, End: -1 }[event.key];
    if (next !== undefined) buttons.at(next % buttons.length).focus();
    else if (event.key === "Escape" || event.key === "Tab") close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  topOfPage().append(layer);
  layer.showPopover();
  below?.setAttribute("aria-expanded", "true");
  const from = below?.getBoundingClientRect() || { left: at.x, right: at.x, top: at.y, bottom: at.y };
  const { offsetWidth: width, offsetHeight: height } = menu;
  const gap = below ? 4 : 0, edge = 8;
  const left = below && from.left + width > innerWidth - edge ? from.right - width : from.left;
  const top = from.bottom + gap + height > innerHeight - edge ? from.top - gap - height : from.bottom + gap;
  menu.style.left = `${Math.max(edge, Math.min(left, innerWidth - width - edge))}px`;
  menu.style.top = `${Math.max(edge, Math.min(top, innerHeight - height - edge))}px`;
  buttons[0]?.focus({ preventScroll: true });
}

// ==================== SHORT MESSAGES ====================

const ICONS = { success: "done", error: "alert", warning: "warning", info: "info" };
const MOST = 4;

/**
 * Shows a message at the bottom of the page for a few seconds.
 * @param {string} text
 * @param {{ kind?: "success"|"error"|"warning"|"info", action?: { label: string, run: () => void } }} [options]
 */
export function toast(text, { kind = "info", action } = {}) {
  const list = $("#toasts");
  const element = toElement(html`
    <div class="toast ${kind}" ${kind === "error" && html`role="alert"`}>${icon(ICONS[kind])}<span>${text}</span>
      ${action && html`<button type="button" class="toast-action">${action.label}</button>`}
      <button type="button" class="icon-button small" aria-label="Close">${icon("close")}</button></div>`);
  let timer;
  const close = () => { clearTimeout(timer); element.remove(); if (!list.children.length && list.matches(":popover-open")) list.hidePopover(); };
  const wait = () => { timer = setTimeout(close, kind === "error" || action ? 8000 : 4500); };
  $(".icon-button", element).addEventListener("click", close);
  $(".toast-action", element)?.addEventListener("click", () => { close(); action.run(); });
  element.addEventListener("pointerenter", () => clearTimeout(timer));
  element.addEventListener("pointerleave", wait);

  list.append(element);
  while (list.children.length > MOST) list.firstElementChild.remove();
  liftToasts();
  wait();
}

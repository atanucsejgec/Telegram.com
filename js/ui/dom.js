// Small helpers for the page.
import { esc } from "../helpers.js";

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// ==================== TEMPLATES ====================

class Markup {
  constructor(text) { this.text = text; }
}

function textOf(value) {
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(textOf).join("");
  return value === null || value === undefined || typeof value === "boolean" ? "" : esc(value);
}

/**
 * Template for markup: html`<b>${name}</b>`. Everything that is put in is escaped, except other
 * templates, so names, messages and errors can never become markup. Attributes need quotes.
 */
export const html = (strings, ...values) => new Markup(strings.reduce((text, part, i) => text + textOf(values[i - 1]) + part));

/** Text that is markup already. Only for the output of functions that escape by themselves. */
export const trusted = (text) => new Markup(text);

export function render(element, markup) { element.innerHTML = textOf(markup); }

export function toElement(markup) {
  const template = document.createElement("template");
  template.innerHTML = textOf(markup);
  return template.content.firstElementChild;
}

/** An icon from public/icons.svg. It needs a label only if no words stand beside it. */
export const icon = (name, label) => html`<svg class="icon" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}><use href="icons.svg#${name}"></use></svg>`;

/**
 * Makes the children of `container` match `items` and touches only what differs, so that pictures
 * don't flicker and the focus stays where it is.
 * @param {{ key: string, markup: Markup }[]} items
 */
export function patchList(container, items) {
  const present = new Map([...container.children].map((node) => [node.dataset.key, node]));
  let place = container.firstElementChild;
  for (const { key, markup } of items) {
    let node = present.get(key);
    present.delete(key);
    if (node?.source !== markup.text) {
      const fresh = toElement(markup);
      fresh.dataset.key = key;
      fresh.source = markup.text;
      if (node) {
        if (node === place) place = node.nextElementSibling;
        node.remove();
      }
      node = fresh;
    }
    if (node === place) place = place.nextElementSibling;
    else container.insertBefore(node, place);
  }
  for (const node of present.values()) node.remove();
}

// ==================== CLICKS ====================

const actions = {};

/** Announces what elements with data-do="name" do. The function gets the element and the event. */
export function onAction(handlers) { Object.assign(actions, handlers); }

export function listenForActions(root = document) {
  root.addEventListener("click", (event) => {
    const element = event.target.closest?.("[data-do]");
    if (!element || element.disabled) return;
    if (element.tagName === "A") event.preventDefault();
    actions[element.dataset.do](element, event);
  });
}

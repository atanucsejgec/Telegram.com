// Dialogs that ask for a folder, a chat or a colour.
import { ChatList } from "../chats.js";
import { FOLDER_COLORS } from "../drive-model.js";
import { folderTree } from "../listing.js";
import { explainError } from "../retry.js";
import { $, $$, html, icon, render } from "./dom.js";
import { openDialog } from "./layers.js";
import { avatar, wordFor } from "./people.js";

const FILTER_FROM = 10; // entries; shorter lists are read faster than searched

const cancelButton = html`<button type="button" class="button quiet" data-close>Cancel</button>`;

/** Hides the entries whose name doesn't contain what is typed. */
function filterChoices(element) {
  const field = $(".filter", element);
  field?.addEventListener("input", () => {
    const text = field.value.trim().toLowerCase();
    for (const choice of $$(".choice", element)) choice.hidden = !choice.dataset.name.includes(text);
    $(".choices", element).classList.toggle("flat", Boolean(text)); // without the folders above it, an indent says nothing
  });
}

/** Where typing opens no keyboard over half of the screen, it is what to start with. */
const filterField = (label) => html`<input type="search" class="filter" placeholder="${label}" aria-label="${label}" autocomplete="off" spellcheck="false" ${matchMedia("(pointer: fine)").matches && html`autofocus`}>`;

/**
 * Asks for a folder.
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.yes
 * @param {string[]} options.without folders that can't be chosen, together with everything in them
 * @param {string|null} options.current the folder where the items are now
 * @returns {Promise<string|null>} its id
 */
export function chooseFolder(data, { title, yes, without, current }) {
  return new Promise((resolve) => {
    let chosen = null;
    const tree = folderTree(data, { without }), first = tree.find(({ folder }) => folder.id !== current);
    const { element, close } = openDialog({
      title,
      className: "picker",
      body: html`${tree.length > FILTER_FROM && filterField("Find a folder")}
        <div class="choices" role="radiogroup" aria-label="Folders">${tree.map((entry) => { const { folder, depth } = entry; return html`
          <label class="choice" style="--depth:${depth}" data-name="${folder.name.toLowerCase()}">
            <input type="radio" name="id" value="${folder.id}" ${folder.id === current && html`disabled`} ${entry === first && html`autofocus`}>
            <span class="choice-icon" style="color:${folder.color}">${icon("folder")}</span>
            <span class="choice-text">${folder.name}</span>${folder.id === current && html`<small>now here</small>`}</label>`; })}</div>`,
      buttons: html`${cancelButton}<button class="button main" disabled>${yes}</button>`,
      onSubmit: (form) => { chosen = form.get("id"); close(); },
      onClose: () => resolve(chosen),
    });
    filterChoices(element);
    element.addEventListener("change", () => { $(".button.main", element).disabled = false; });
  });
}

/**
 * Asks for a chat that this account can write to.
 * @returns {Promise<object|null>} as made by chatOf()
 */
export function chooseChat(client, { title, yes }) {
  return new Promise((resolve) => {
    let chosen = null;
    const list = new ChatList(client);
    const { element, close } = openDialog({
      title,
      className: "picker",
      body: html`${filterField("Find a chat")}<div class="choices" role="radiogroup" aria-label="Chats"></div><p class="picker-status" role="status"></p>`,
      buttons: html`${cancelButton}<button class="button main" disabled>${yes}</button>`,
      onSubmit: (form) => { chosen = list.chats.find((chat) => chat.id === form.get("id")); close(); },
      onClose: () => resolve(chosen),
    });
    const status = $(".picker-status", element), choices = $(".choices", element);
    const more = async () => {
      render(status, "Loading chats…");
      const known = new Set(list.chats.map((chat) => chat.id));
      try {
        await list.more();
      } catch (error) {
        console.error("Loading chats:", error);
        return render(status, html`${explainError(error)} <button type="button" class="link">Try again</button>`);
      }
      const rows = document.createElement("div");
      render(rows, list.chats.filter((chat) => chat.canWrite && !known.has(chat.id)).map((chat) => html`
        <label class="choice" data-name="${chat.title.toLowerCase()}"><input type="radio" name="id" value="${chat.id}">
          ${avatar(chat)}<span class="choice-text">${chat.title}<small>${wordFor(chat.type)}</small></span></label>`));
      choices.append(...rows.children);
      $(".filter", element).dispatchEvent(new Event("input"));
      render(status, list.hasMore ? html`<button type="button" class="link">Load more chats</button>` : choices.children.length ? "" : "There is no chat that you can write to.");
    };
    status.addEventListener("click", (event) => { if (event.target.closest("button")) more(); });
    element.addEventListener("change", () => { $(".button.main", element).disabled = false; });
    filterChoices(element);
    more();
  });
}

/** Fields for choosing the colour of a folder, for use in a form. The value is called "color". */
export const colorFields = (current = FOLDER_COLORS[0]) => html`
  <fieldset class="colors"><legend>Colour</legend>
    ${[...new Set([...FOLDER_COLORS, current])].map((color) => html`<label style="color:${color}"><input type="radio" name="color" value="${color}" ${color === current && html`checked`} aria-label="${color}"><span></span></label>`)}
  </fieldset>`;

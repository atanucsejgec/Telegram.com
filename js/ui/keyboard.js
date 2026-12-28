// Shortcuts of the page. Dialogs, menus and the preview handle their own keys.
import { openShortcuts } from "./guide.js";

/**
 * @param {object} options
 * @param {import("../navigator.js").Navigator} options.places
 * @param {import("./shell.js").Shell} options.shell
 * @param {(event: KeyboardEvent) => boolean} options.filesKey handles a key for the files on the screen
 * @param {() => void} options.pickFiles
 */
export function listenForKeys({ places, shell, filesKey, pickFiles }) {
  const handle = (event) => {
    const { key, shiftKey } = event, isCommand = event.ctrlKey || event.metaKey;
    if (isCommand && key.toLowerCase() === "u" && !shiftKey) return pickFiles();
    if (!isCommand && key === "/") return shell.focusSearch();
    if (!isCommand && key === "?") return openShortcuts();
    // With nothing in focus, Tab goes through the places. Otherwise it does what it does everywhere.
    if (!isCommand && key === "Tab" && document.activeElement === document.body) return shell.step(shiftKey ? -1 : 1);
    if (filesKey(event)) return;
    if (key === "Escape" && shell.search) return shell.clearSearch();
    return false;
  };

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || places.isCovered) return;
    if (event.target.matches?.("input, textarea, select, [contenteditable]")) return;
    if ((event.key === "Enter" || event.key === " ") && event.target.closest?.("button, a, summary, label")) return;
    if (handle(event) !== false) event.preventDefault();
  });
}

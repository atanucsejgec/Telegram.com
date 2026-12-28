// Decides where a download is written: a place that the user chooses, the browser's own download list,
// or, if neither is possible, the memory of this tab.
import { safeFileName } from "./helpers.js";
import { openWorkerDownload } from "./streams.js";

const ASK_ABOVE = 100 * 1024 * 1024;    // files that people may want on another drive
const MEMORY_LIMIT = 500 * 1024 * 1024;

function saveBlob(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000); // the browser may still be reading it
}

const browser = () => ({
  picker: globalThis.showSaveFilePicker?.bind(globalThis),
  // The active worker, not the one that controls this page: after a forced reload there is no such.
  getWorker: async () => (await navigator.serviceWorker?.getRegistration())?.active,
  openWorkerDownload,
  saveBlob,
});

/** Collects a file in memory and saves it at the end. */
function memorySink({ name, mimeType, size }, save) {
  if (size > MEMORY_LIMIT) throw new Error("This file is too large for this browser to save. Use Chrome or Edge.");
  let pieces = [];
  return {
    write: async (bytes) => { pieces.push(bytes); },
    close: async () => { save(new Blob(pieces, { type: mimeType }), name); },
    abort: async () => { pieces = []; },
  };
}

/**
 * Prepares a download. Call it directly from a click, because browsers show the save dialog only then.
 * @param {object} file
 * @param {string} file.name
 * @param {string} file.mimeType
 * @param {number} file.size
 * @param {boolean} [file.ask] false: never show a dialog, for example with several files at once
 * @returns {Promise<(options?: { onCancel?: () => void, exactSize?: number }) => Promise<{ write, close, abort }>>}
 *   opens the target, and opens it afresh for another attempt. The browser shows the progress if it is told the
 *   exact size; a wrong one would break the download. Rejects with an AbortError if the user closes the dialog.
 */
export async function chooseTarget({ name, mimeType, size, ask = true }, { picker, getWorker, openWorkerDownload: openDownload, saveBlob: save } = browser()) {
  const file = { name: safeFileName(name), mimeType, size };
  if (ask && picker && size >= ASK_ABOVE) {
    try {
      const handle = await picker({ suggestedName: file.name });
      return () => handle.createWritable();
    } catch (error) {
      if (error.name === "AbortError") throw error;
      console.warn("The browser didn't show the save dialog:", error);
    }
  }
  return async ({ onCancel, exactSize = 0 } = {}) => {
    const worker = await getWorker();
    if (worker) {
      try {
        return await openDownload({ name: file.name, mimeType, size: exactSize, onCancel }, { worker });
      } catch (error) {
        console.warn("Downloading through the service worker failed:", error);
      }
    }
    return memorySink(file, save);
  };
}

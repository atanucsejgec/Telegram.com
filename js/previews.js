// Decides how a file can be shown in the browser. No DOM.

const MB = 1024 * 1024;
const LIMITS = { image: 60 * MB, pdf: 150 * MB, video: 300 * MB, audio: 300 * MB }; // what is loaded into memory
export const TEXT_LIMIT = MB; // of a text only this much is shown

// The browser gets one of these names for the content. Under others, like text/html, a file could run as a page.
const TYPES = {
  image: [/^image\/[\w.+-]+$/, "image/jpeg"], video: [/^video\/[\w.+-]+$/, "video/mp4"], audio: [/^audio\/[\w.+-]+$/, "audio/mpeg"],
  pdf: [/^application\/pdf$/, "application/pdf"], text: [/^text\/plain$/, "text/plain"],
};

/**
 * @param {{ type: string, mimeType: string, size: number, messageId: number|null }} file
 * @param {{ canStream: boolean }} options videos can be played while they load
 * @returns {{ kind: "image"|"video"|"audio"|"pdf"|"text"|"empty"|"large"|"none", mimeType: string }}
 */
export function previewOf({ type, mimeType, size, messageId }, { canStream }) {
  const [allowed, fallback] = TYPES[type] || [/(?!)/, "application/octet-stream"];
  const isStreamed = canStream && (type === "video" || type === "audio");
  const kind = !messageId || !size ? "empty" : !TYPES[type] ? "none" : !isStreamed && size > LIMITS[type] ? "large" : type;
  return { kind, mimeType: allowed.test(mimeType) ? mimeType : fallback };
}

/** The file before (-1) or after (1) the one with this id, round in a circle. Null if there is no other. */
export function neighbour(files, id, step) {
  const index = files.findIndex((file) => file.id === id);
  if (index < 0) return files[0] || null;
  return files.length > 1 ? files.at((index + step) % files.length) : null;
}

const MARKS = [[[0xef, 0xbb, 0xbf], "utf-8"], [[0xff, 0xfe], "utf-16le"], [[0xfe, 0xff], "utf-16be"]];

/** The text in the first bytes of a file. The last letter may be incomplete. */
export function textOf(bytes) {
  const marked = MARKS.find(([mark]) => mark.every((byte, i) => bytes[i] === byte));
  try {
    return new TextDecoder(marked?.[1] || "utf-8", { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return new TextDecoder("windows-1252").decode(bytes); // every byte means something here
  }
}

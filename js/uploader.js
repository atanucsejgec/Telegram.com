// Sends files to a Telegram chat, piece by piece, without loading them into memory.
import { Buffer } from "buffer";
import { Api, helpers } from "telegram";
import { withRetry } from "./retry.js";
import { abortable, createLimiter, invokeFile } from "./transport.js";

const PART_SIZE = 512 * 1024;       // the largest piece Telegram accepts
const MAX_PARTS = 4000;             // Telegram Premium accounts may send twice as many
const BIG_FILE = 10 * 1024 * 1024;  // larger files need Telegram's "big file" method
const PARALLEL_PARTS = 6;
const MAX_CAPTION = 1024;
const CAPTION_PREFIX = "🗂 TG-Drive | ";

// One limit for all uploads together: at most 6 x 512 KB are in memory, however many files are waiting.
const runPart = createLimiter(PARALLEL_PARTS);

export const maxFileSize = (premium) => PART_SIZE * MAX_PARTS * (premium ? 2 : 1);

/** Caption that shows where a file belongs. Long paths lose their beginning, not the file name. */
export function captionFor(path) {
  const room = MAX_CAPTION - CAPTION_PREFIX.length;
  if (path.length <= room) return CAPTION_PREFIX + path;
  const end = path.slice(1 - room).replace(/^[\udc00-\udfff]/, ""); // no half emoji at the cut
  return `${CAPTION_PREFIX}…${end}`;
}

// Signed, because Telegram sends ids back as signed 64-bit numbers.
export const randomId = () => helpers.readBigIntFromBuffer(helpers.generateRandomBytes(8), true, true);

async function uploadParts(client, file, name, { signal, gate, onProgress, onWait }) {
  const fileId = randomId();
  const parts = Math.ceil(file.size / PART_SIZE);
  const isBig = file.size > BIG_FILE;
  let next = 0, sent = 0, failed = false;

  const sendPart = async (index) => {
    const bytes = Buffer.from(await file.slice(index * PART_SIZE, (index + 1) * PART_SIZE).arrayBuffer());
    const request = isBig
      ? new Api.upload.SaveBigFilePart({ fileId, filePart: index, fileTotalParts: parts, bytes })
      : new Api.upload.SaveFilePart({ fileId, filePart: index, bytes });
    await withRetry(() => invokeFile(client, request, client.session.dcId, { signal }), { signal, onWait });
    sent += bytes.length;
    onProgress?.(sent);
  };

  const worker = async () => {
    while (next < parts && !failed) {
      const index = next++;
      try {
        await gate?.pass(signal);
        await runPart(async () => {
          signal?.throwIfAborted();
          if (!failed) await sendPart(index);
        });
      } catch (error) {
        failed = true; // stops the other workers
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, parts) }, worker));

  return isBig
    ? new Api.InputFileBig({ id: fileId, parts, name })
    : new Api.InputFile({ id: fileId, parts, name, md5Checksum: "" });
}

function confirmedId(result, id) {
  const update = result.updates?.find((u) => u instanceof Api.UpdateMessageID && u.randomId.equals(id));
  if (!update) throw new Error("Telegram didn't confirm the message.");
  return update.id;
}

/** Finds a message that did arrive although its confirmation was lost. */
async function findSent(client, peer, name, size) {
  const recent = await client.getMessages(peer, { limit: 30 }).catch(() => []); // bots can't read the history
  const match = recent.find((m) => {
    const doc = m.media?.document;
    return doc && Number(doc.size) === size && doc.attributes.some((a) => a.fileName === name);
  });
  if (!match) throw new Error("The file arrived, but Telegram didn't confirm it. Look for it in Drive All Files.");
  return match.id;
}

/**
 * Uploads a file and posts it as a document.
 * @param {import("telegram").TelegramClient} client
 * @param peer the chat, "me" for Saved Messages
 * @param {Blob} file
 * @param {object} options
 * @param {string} options.name
 * @param {string} [options.mimeType]
 * @param {string} [options.caption] used as it is, never read as Markdown
 * @param {boolean} [options.premium] the account has Telegram Premium
 * @param {boolean} [options.silent] don't notify the members of a channel
 * @param {Blob} [options.thumb] preview picture: a JPEG of at most 320 x 320 pixels and 200 KB
 * @param {import("./transport.js").Gate} [options.gate] pauses the upload while it is closed
 * @param {AbortSignal} [options.signal]
 * @param {(bytes: number) => void} [options.onProgress]
 * @param {(seconds: number) => void} [options.onWait] called when Telegram asks to slow down
 * @returns {Promise<number>} id of the new message
 */
export async function sendDocument(client, peer, file, { name, mimeType, caption = "", premium = false, silent, thumb, gate, signal, onProgress, onWait }) {
  if (!file.size) throw new Error("Telegram can't store empty files.");
  if (file.size > maxFileSize(premium)) {
    throw new Error(premium ? "Telegram takes files up to 4 GB (4000 MB)." : "Telegram takes files up to 2 GB (2000 MB).");
  }

  const uploaded = await uploadParts(client, file, name, { signal, gate, onProgress, onWait });
  const preview = thumb && await uploadParts(client, thumb, "preview.jpg", { signal, onWait });
  const id = randomId();
  const request = new Api.messages.SendMedia({
    peer: await client.getInputEntity(peer),
    media: new Api.InputMediaUploadedDocument({
      file: uploaded,
      thumb: preview,
      mimeType: mimeType || "application/octet-stream",
      attributes: [new Api.DocumentAttributeFilename({ fileName: name })],
      // Telegram makes thumbnails for these. Other types must be forced to stay files:
      // it would turn a GIF into a video and a WebP into a sticker.
      forceFile: !/^image\/(png|jpeg)$/.test(mimeType),
    }),
    message: caption,
    randomId: id,
    silent,
  });

  // Every try carries the same random id, so Telegram never posts the file twice.
  const sending = withRetry(async () => {
    signal?.throwIfAborted();
    try {
      return confirmedId(await client.invoke(request), id);
    } catch (error) {
      if (error.errorMessage !== "RANDOM_ID_DUPLICATE") throw error;
      return findSent(client, peer, name, file.size);
    }
  }, { onWait });

  try {
    return await abortable(sending, signal);
  } catch (error) {
    // Cancelled too late to take the request back: remove the message once it has arrived.
    if (signal?.aborted) sending.then((sent) => client.deleteMessages(peer, [sent], { revoke: true })).catch(() => {});
    throw error;
  }
}

// What uploads and downloads do, step by step. The queue decides when they run.
import { RemoteFile, download } from "./downloader.js";
import { addFile, ensureFolderPath, filesInside, liveFiles, liveFolders, pathOf, subtreeIds } from "./drive-model.js";
import { guessMime, safeFileName } from "./helpers.js";
import { existingMessages } from "./messages.js";
import { explainError } from "./retry.js";
import { captionFor, sendDocument } from "./uploader.js";
import { ZipWriter } from "./zip.js";

const SAVE_DELAY = 5000;  // ms; during many uploads the drive is saved now and then instead of after each file
const BATCH = 100;

// Telegram makes previews of these by itself.
const needsPicture = (mimeType) => /^(video|image)\//.test(mimeType) && !/^image\/(png|jpeg)$/.test(mimeType);

/**
 * What an archive of files and folders contains.
 * @returns {{ name: string, size: number, files: { path: string, file }[], folders: string[] }}
 */
export function archiveOf(data, ids) {
  const wanted = new Set(ids);
  const live = liveFolders(data), liveIds = new Set(live.map((f) => f.id));
  const chosen = live.filter((f) => wanted.has(f.id));
  const inside = new Set(chosen.flatMap((folder) => filesInside(data, folder.id)));
  const folders = live.filter((folder) => chosen.some((top) => subtreeIds(data, top.id).has(folder.id)));

  // Paths start at the chosen folder, or at the topmost one if they lie inside each other.
  const pathTo = (folderId) => {
    const path = pathOf(data, folderId);
    return path.slice(path.findIndex((folder) => wanted.has(folder.id))).map((folder) => safeFileName(folder.name)).join("/");
  };
  const files = liveFiles(data).filter((file) => inside.has(file) && liveIds.has(file.folderId)).map((file) => ({ file, path: `${pathTo(file.folderId)}/${safeFileName(file.name)}` }));
  const single = liveFiles(data).filter((file) => wanted.has(file.id) && !inside.has(file)).map((file) => ({ file, path: safeFileName(file.name) }));
  const name = ids.length === 1 && chosen.length === 1 ? safeFileName(chosen[0].name) : undefined;
  return archive([...single, ...files], folders.map((folder) => pathTo(folder.id)), name);
}

/** The same for files that aren't in the drive. */
export const archiveOfFiles = (files) => archive(files.map((file) => ({ file, path: safeFileName(file.name) })), []);

const archive = (files, folders, name = "Telegram Drive") => ({ name: `${name}.zip`, size: files.reduce((sum, { file }) => sum + file.size, 0), files, folders });

const gone = () => new Error("This file no longer exists in Telegram.");

export class Jobs {
  #queue; #drive; #makePicture; #chooseTarget;

  /**
   * @param {object} options
   * @param {import("./transfers.js").TransferQueue} options.queue
   * @param {{ client, peer, chat: string, store: import("./drive-store.js").DriveStore, isPremium: boolean }} options.drive
   * @param {(file: Blob, mimeType: string) => Promise<Blob|null>} options.makePicture
   * @param {typeof import("./saving.js").chooseTarget} options.chooseTarget
   */
  constructor({ queue, drive, makePicture, chooseTarget }) {
    this.#queue = queue;
    this.#drive = drive;
    this.#makePicture = makePicture;
    this.#chooseTarget = chooseTarget;
  }

  // ==================== UPLOADS ====================

  /** Creates the folders at once and puts the files into the queue. The arguments come from dropped.js. */
  upload({ files, folders }, folderId) {
    const folderIds = new Map([["", folderId]]);
    const paths = [...files.map((f) => f.folder), ...folders].filter((path) => path.length);
    if (paths.length) {
      this.#drive.store.update((data) => {
        for (const path of paths) {
          const key = path.join("/");
          if (!folderIds.has(key)) folderIds.set(key, ensureFolderPath(data, path, folderId));
        }
      }, { delay: SAVE_DELAY });
    }
    for (const { file, folder } of files) this.#uploadFile(file, folder, folderIds.get(folder.join("/")));
  }

  #uploadFile(file, folder, folderId) {
    const { client, peer, chat, store, isPremium } = this.#drive;
    const { name, size } = file, mimeType = guessMime(name, file.type);
    const item = this.#queue.add({
      kind: "upload", name, size, mimeType,
      run: async (context) => {
        const caption = captionFor([...folder, name].join("/"));
        const thumb = size && needsPicture(mimeType) ? await this.#makePicture(file, mimeType).catch(() => null) : null;
        const messageId = size
          ? await sendDocument(client, peer, file, { name, mimeType, caption, premium: isPremium, silent: true, thumb, ...context })
          : null;
        store.update((data) => addFile(data, { name, size, mimeType, folderId, messageId, chatId: chat }), { delay: SAVE_DELAY });
        const isLast = !this.#queue.items.some((other) => other.kind === "upload" && other !== item && !other.isOver);
        if (isLast) store.flush().catch(() => {}); // the store tells the page about it and tries again by itself
      },
    });
  }

  // ==================== DOWNLOADS ====================

  /**
   * Downloads one file. Call it directly from a click, see chooseTarget.
   * @param {{ name, size, mimeType, messageId, peer? }} file `peer` only for files of other chats
   * @param {{ ask?: boolean }} [options]
   */
  async download({ name, size, mimeType, messageId, peer = this.#drive.peer }, { ask } = {}) {
    const { client } = this.#drive;
    const open = await this.#choose({ name, size, mimeType, ask });
    if (!open) return;
    const item = this.#queue.add({
      kind: "download", name, size, mimeType,
      run: async (context) => {
        const onCancel = () => this.#queue.cancel(item);
        if (!messageId) return (await open({ onCancel, exactSize: 0 })).close();
        const message = (await existingMessages(client, peer, [messageId], context)).get(messageId);
        if (!message?.media) throw gone();
        const file = new RemoteFile(client, peer, message);
        context.signal.throwIfAborted();
        await download(file, await open({ onCancel, exactSize: file.isExact ? file.size : 0 }), context);
      },
    });
  }

  /** The way to open the target, or null if the user closed the save dialog. */
  async #choose(file) {
    try {
      return await this.#chooseTarget(file);
    } catch (error) {
      if (error.name === "AbortError") return null;
      throw error;
    }
  }

  /** Downloads files and folders as one archive. The description comes from archiveOf(). */
  async downloadZip({ name, size, files, folders }) {
    const open = await this.#choose({ name, size, mimeType: "application/zip" });
    if (!open) return;
    const item = this.#queue.add({
      kind: "download", name, size, mimeType: "application/zip",
      run: async (context) => {
        const sink = await open({ onCancel: () => this.#queue.cancel(item), exactSize: 0 });
        try {
          const missing = await this.#fillZip(sink, { files, folders }, context);
          if (missing) item.note = `${missing} ${missing === 1 ? "file is" : "files are"} missing. The archive has a list with the reasons.`;
        } catch (error) {
          await sink.abort(error).catch(() => {});
          throw error;
        }
      },
    });
  }

  /** Writes the archive and returns how many files had to be left out. */
  async #fillZip(sink, { files, folders }, context) {
    const { client, peer } = this.#drive;
    let broken = null;
    const zip = new ZipWriter({
      write: (bytes) => sink.write(bytes).catch((error) => { broken = error; throw error; }),
      close: () => sink.close(),
    });
    for (const path of folders) await zip.addFolder(path);

    const failures = [];
    let done = 0;
    for (let i = 0; i < files.length; i += BATCH) {
      const batch = files.slice(i, i + BATCH);
      const messages = await existingMessages(client, peer, batch.map(({ file }) => file.messageId).filter(Boolean), context);
      for (const { file, path } of batch) {
        try {
          const message = messages.get(file.messageId);
          if (file.messageId && !message?.media) throw gone();
          const entry = await zip.addFile(path, new Date(file.uploadDate));
          if (message) await download(new RemoteFile(client, peer, message), entry, { ...context, onProgress: (bytes) => context.onProgress(done + bytes) });
          else await entry.close();
        } catch (error) {
          context.signal.throwIfAborted();
          if (broken) throw broken;
          failures.push({ path, error });
        }
        done += file.size;
        context.onProgress(done);
      }
    }
    if (failures.length && failures.length === files.length) throw failures[0].error;
    if (failures.length) {
      const list = await zip.addFile("Missing files.txt");
      await list.write(new TextEncoder().encode(failures.map(({ path, error }) => `${path}: ${explainError(error)}\r\n`).join("")));
      await list.close();
    }
    await zip.close();
    return failures.length;
  }
}

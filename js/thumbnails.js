// Preview pictures of files: from the browser's cache if possible, otherwise from Telegram.
import { mediaOf, thumbOf } from "./media.js";
import { existingMessages } from "./messages.js";
import { RemoteFile } from "./downloader.js";
import { createLimiter } from "./transport.js";

const PARALLEL = 4;
const COLLECT = 30;                       // ms to wait for more cards before asking Telegram
const SMALL_IMAGE = 3 * 1024 * 1024;      // images up to this size are loaded if they have no preview
const MAX_IN_MEMORY = 600;

export class Thumbnails {
  #client; #account; #cache; #makePicture;
  #urls = new Map();    // key -> promise of an object URL or null, the most recently used last
  #lookups = new Map(); // chat -> { peer, waiting: Map(message id -> { resolve, reject }) }
  #run = createLimiter(PARALLEL, { newestFirst: true }); // what is on the screen now, not what was scrolled past

  /**
   * @param {object} options
   * @param {string} options.account id of the logged-in account; pictures are never shared between accounts
   * @param {{ get(key): Promise<Blob>, set(key, blob): Promise, clear(): Promise }} options.cache
   * @param {(file: Blob, type: string) => Promise<Blob|null>} options.makePicture scales an image down
   */
  constructor({ client, account, cache, makePicture }) {
    this.#client = client;
    this.#account = account;
    this.#cache = cache;
    this.#makePicture = makePicture;
  }

  /**
   * Object URL of a preview picture, or null if the file has none.
   * @param {object} source
   * @param source.peer the chat, as GramJS wants it
   * @param {string} source.chat the same chat as text
   * @param {number} source.messageId
   * @param [source.message] saves a request if it is already at hand
   * @returns {Promise<string|null>}
   */
  get({ peer, chat, messageId, message }) {
    const key = `${this.#account}:${chat}:${messageId}`;
    let url = this.#urls.get(key);
    if (!url) {
      url = this.#load(key, peer, chat, messageId, message);
      url.catch(() => this.#urls.delete(key));
    }
    this.#urls.delete(key);
    this.#urls.set(key, url);
    if (this.#urls.size > MAX_IN_MEMORY) this.#drop(this.#urls.keys().next().value);
    return url;
  }

  /** Forgets all pictures, also those stored on this computer. */
  async clear() {
    for (const key of [...this.#urls.keys()]) this.#drop(key);
    await this.#cache.clear();
  }

  #drop(key) {
    this.#urls.get(key).then((url) => url && URL.revokeObjectURL(url), () => {});
    this.#urls.delete(key);
  }

  async #load(key, peer, chat, messageId, known) {
    const cached = await this.#cache.get(key).catch(() => null);
    if (cached) return URL.createObjectURL(cached);
    const message = known || await this.#lookUp(peer, chat, messageId);
    const picture = message && await this.#run(() => this.#fetch(peer, message));
    if (!picture) return null;
    this.#cache.set(key, picture).catch(() => {}); // a full disk is no reason to show nothing
    return URL.createObjectURL(picture);
  }

  /** Collects the messages that many cards ask for at the same time into one request. */
  #lookUp(peer, chat, messageId) {
    return new Promise((resolve, reject) => {
      if (!this.#lookups.has(chat)) {
        this.#lookups.set(chat, { peer, waiting: new Map() });
        setTimeout(() => this.#answer(chat), COLLECT);
      }
      this.#lookups.get(chat).waiting.set(messageId, { resolve, reject });
    });
  }

  async #answer(chat) {
    const { peer, waiting } = this.#lookups.get(chat);
    this.#lookups.delete(chat);
    try {
      const messages = await existingMessages(this.#client, peer, [...waiting.keys()]);
      for (const [id, { resolve }] of waiting) resolve(messages.get(id));
    } catch (error) {
      for (const { reject } of waiting.values()) reject(error);
    }
  }

  async #fetch(peer, message) {
    if (thumbOf(message)) return new RemoteFile(this.#client, peer, message, { thumb: true }).blob("image/jpeg");
    const media = mediaOf(message);
    if (media?.type !== "image" || media.size > SMALL_IMAGE) return null;
    return this.#makePicture(await new RemoteFile(this.#client, peer, message).blob(media.mimeType), media.mimeType);
  }
}

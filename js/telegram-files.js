// Every file in the storage chat, whether the drive lists it or not. Read page by page, newest first.
import { isIndexMessage } from "./drive-store.js";
import { mediaOf } from "./media.js";
import { existingMessages } from "./messages.js";
import { withRetry } from "./retry.js";

const PAGE = 100;             // messages per request
const ENOUGH = 60;            // files that one call of more() tries to find
const MAX_MESSAGES = 3000;    // that one call reads through before it lets the user decide

export class ChatFiles {
  files = [];
  hasMore = true;
  #client; #peer; #isBot;
  #next = 0;        // user: read messages below this number, 0 for the newest; bot: the next number to look at
  #loading = null;

  constructor({ client, peer, isBot }) {
    this.#client = client;
    this.#peer = peer;
    this.#isBot = isBot;
  }

  /** Adds the next files. Calls at the same time share one search. */
  more() {
    this.#loading ??= this.#load().finally(() => { this.#loading = null; });
    return this.#loading;
  }

  /** Forgets files that were deleted. */
  remove(messageIds) {
    const gone = new Set(messageIds);
    this.files = this.files.filter((f) => !gone.has(f.messageId));
  }

  async #load() {
    const goal = this.files.length + ENOUGH;
    for (let read = 0; this.hasMore && this.files.length < goal && read < MAX_MESSAGES; read += PAGE) {
      const messages = this.#isBot ? await this.#pageForBot() : await this.#page();
      for (const message of messages) {
        const media = !isIndexMessage(message) && mediaOf(message);
        if (!media) continue;
        const { name, size, mimeType, type, date } = media;
        this.files.push({ id: `tg_${message.id}`, messageId: message.id, name, size, mimeType, type, uploadDate: date, isRemote: true, message });
      }
    }
  }

  async #page() {
    const messages = await withRetry(() => this.#client.getMessages(this.#peer, { limit: PAGE, offsetId: this.#next }));
    this.hasMore = messages.length === PAGE;
    if (messages.length) this.#next = messages.at(-1).id;
    return messages;
  }

  /** Bots can't read a chat, only fetch messages by number. A short message shows how far the numbers go. */
  async #pageForBot() {
    if (!this.#next) {
      const probe = await withRetry(() => this.#client.sendMessage(this.#peer, { message: "Looking for files…", silent: true, parseMode: false }), { attempts: 1 });
      await this.#client.deleteMessages(this.#peer, [probe.id], { revoke: true }).catch(() => {});
      this.#next = probe.id - 1;
    }
    const first = Math.max(1, this.#next - PAGE + 1);
    const ids = Array.from({ length: this.#next - first + 1 }, (_, i) => first + i);
    const found = await existingMessages(this.#client, this.#peer, ids);
    this.#next = first - 1;
    this.hasMore = this.#next > 0;
    return [...found.values()].sort((a, b) => b.id - a.id);
  }
}

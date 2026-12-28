// Keeps the index of the drive in Telegram: finds it, loads it, and saves every change.
//
// The index is a JSON file in the storage chat. Each save posts a new message and only then removes
// the one it replaces, so the chat always holds a complete copy. Several devices can use the drive at
// once: before and after posting, the store looks for indexes that others have posted and merges them.
//
// `supersedes` in the file lists the index messages whose content it contains. It tells which version
// two devices both started from, and which messages may be removed.
import { Api } from "telegram";
import { addMissing, emptyIndex, mergeIndexes, missingFrom, normalizeIndex } from "./drive-model.js";
import { deleteMessages, existingMessages } from "./messages.js";
import { withRetry } from "./retry.js";
import { sendDocument } from "./uploader.js";

export const INDEX_TAG = "#TelegramDriveDatabase";
const INDEX_FILE = "filedb.json";
const CAPTION = `${INDEX_TAG}\nThis message stores your Telegram Drive database. Do not delete it.`;

/** Notes that mention the tag and indexes forwarded from other chats don't count. */
export const isIndexMessage = (message) =>
  Boolean(message?.message?.startsWith(INDEX_TAG)) && !message.fwdFrom
  && Boolean(message.media?.document?.attributes.some((a) => a.fileName === INDEX_FILE));

/** The index messages among `messages`, newest first. */
const indexesAmong = (messages) =>
  [...new Map(messages.filter(isIndexMessage).map((m) => [m.id, m])).values()].sort((a, b) => b.id - a.id);

const messageIds = (list) => (Array.isArray(list) ? list.filter((id) => Number.isSafeInteger(id) && id > 0) : []);
const MAX_ANCESTORS = 99; // with the notice about pinning, one request can look all of them up
const MAX_HISTORY = 4;
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

export class DriveStore {
  #client; #peer; #chat; #isBot; #key;
  #storage; #locks; #broadcast; #onChange; #onStatus; #onWait; #sleep;
  #saveDelay; #retryDelays; #maxScan;

  #data = null;
  #messageId = null;        // message with the newest index we know; null while a new drive isn't saved
  #since = 0;               // newer indexes can only be found after this message
  #contained = new Set();   // index messages whose content is part of #data
  #history = new Map();     // content of the last few of them, to tell our changes from those of others
  #undeletable = new Set(); // old index messages that Telegram refused to delete
  #version = 0;
  #savedVersion = 0;

  #queue = Promise.resolve();
  #timer = null;
  #due = 0;
  #failures = 0;

  /**
   * @param {object} options
   * @param {import("telegram").TelegramClient} options.client
   * @param options.peer the storage chat: "me", a channel or a group
   * @param {string} options.account id of the logged-in account
   * @param {string} options.chat "me", "-100…" for a channel, "-…" for a small group
   * @param {boolean} [options.isBot] bots can neither read nor search the history of a chat
   * @param {Storage} [options.storage] remembers the last index message
   * @param {LockManager} [options.locks] lets one tab save at a time
   * @param {BroadcastChannel} [options.broadcast] tells other tabs about saves
   * @param {() => void} [options.onChange] the data has changed, here or on another device
   * @param {(status: "saving" | "saved" | "unsaved", error?: Error) => void} [options.onStatus]
   * @param {(seconds: number) => void} [options.onWait] Telegram asks to slow down
   */
  constructor({
    client, peer, account, chat, isBot = false, storage, locks, broadcast,
    onChange = () => {}, onStatus = () => {}, onWait, sleep,
    saveDelay = 400, retryDelays = [5_000, 15_000, 60_000], maxScan = 5000,
  }) {
    this.#client = client;
    this.#peer = peer;
    this.#chat = chat;
    this.#isBot = isBot;
    this.#key = `tgDriveIndex:${account}:${chat}`;
    this.#storage = storage;
    this.#locks = locks;
    this.#broadcast = broadcast;
    this.#onChange = onChange;
    this.#onStatus = onStatus;
    this.#onWait = onWait;
    this.#sleep = sleep;
    this.#saveDelay = saveDelay;
    this.#retryDelays = retryDelays;
    this.#maxScan = maxScan;
    broadcast?.addEventListener("message", this.#hearOtherTab);
  }

  /** The current index, or null until it has loaded. It is replaced by merges, so don't hold on to it. */
  get data() { return this.#data; }

  get isDirty() { return this.#version !== this.#savedVersion; }

  close() {
    clearTimeout(this.#timer);
    this.#broadcast?.removeEventListener("message", this.#hearOtherTab);
  }

  // ==================== LOADING ====================

  /**
   * Loads the newest index. A chat that surely has none gives an empty drive, which is stored with the
   * first change. If that is not certain this fails, because an empty index would hide all files.
   * @param {boolean} [options.create] start a new drive after an INDEX_NOT_FOUND error
   */
  load({ create = false } = {}) {
    return this.#exclusive(async () => {
      let damaged = false;
      for await (const message of this.#isBot ? this.#findAsBot(create) : this.#find()) {
        const index = await this.#read(message);
        if (index) return this.#start(index, message.id);
        damaged = true;
      }
      if (damaged) throw new Error("The drive index in this chat is damaged and can't be read.");
      this.#start(emptyIndex(), null);
    });
  }

  #start(index, messageId) {
    this.#data = index;
    this.#contained = new Set(messageIds(index.supersedes));
    this.#history.clear();
    if (messageId) this.#setCurrent(messageId, JSON.stringify(index));
    this.#onChange();
  }

  #setCurrent(messageId, json) {
    this.#messageId = this.#since = messageId;
    this.#contained.add(messageId);
    this.#contained = new Set([...this.#contained].sort((a, b) => b - a).slice(0, MAX_ANCESTORS));
    this.#history.set(messageId, json);
    if (this.#history.size > MAX_HISTORY) this.#history.delete(this.#history.keys().next().value);
    this.#storage?.setItem(this.#key, messageId);
  }

  /** Yields index messages, newest first. Every lookup must succeed: an error is not "nothing there". */
  async *#find() {
    const recent = await this.#ask(() => this.#client.getMessages(this.#peer, { limit: 100 }));
    this.#since = recent[0]?.id ?? 0;
    const near = indexesAmong(recent);
    yield* near;
    const known = new Set(near.map((m) => m.id));
    yield* (await this.#search()).filter((m) => !known.has(m.id));
  }

  async #search() {
    const found = [];
    for (const search of [INDEX_TAG, INDEX_FILE]) {
      found.push(...await this.#ask(() => this.#client.getMessages(this.#peer, { search, limit: 100 })));
    }
    const pinned = await this.#pinnedId();
    if (pinned) found.push(...(await this.#existing([pinned])).values());
    return indexesAmong(found);
  }

  async #pinnedId() {
    if (this.#chat === "me") return null;
    const request = this.#peer.className === "Chat"
      ? new Api.messages.GetFullChat({ chatId: this.#peer.id })
      : new Api.channels.GetFullChannel({ channel: this.#peer });
    const { fullChat } = await this.#ask(() => this.#client.invoke(request));
    return fullChat.pinnedMsgId || null;
  }

  /** Bots can only fetch messages by number, so the pinned and the last known index are the way in. */
  async *#findAsBot(create) {
    const remembered = Number(this.#storage?.getItem(this.#key)) || null;
    const hints = [await this.#pinnedId(), remembered].filter(Boolean);
    const known = indexesAmong([...(await this.#existing(hints)).values()]);
    const from = known[0]?.id ?? remembered;
    const newer = from && await this.#messagesAfter(from, this.#maxScan);
    if (newer) {
      const found = [...indexesAmong(newer), ...known];
      if (found.length) return yield* found;
    }

    // Only a new message tells where the chat ends. From there the search goes back.
    const probe = await withRetry(() => this.#client.sendMessage(this.#peer, { message: "Looking for the drive index…", silent: true, parseMode: false }), { attempts: 1, onWait: this.#onWait, sleep: this.#sleep });
    await this.#client.deleteMessages(this.#peer, [probe.id], { revoke: true }).catch(() => {});
    this.#since = probe.id;
    for (let end = probe.id - 1; end > 0; end -= 100) {
      if (probe.id - end > this.#maxScan) {
        if (create) return;
        throw Object.assign(new Error(`There is no drive index in the last ${this.#maxScan} messages of this channel.`), { code: "INDEX_NOT_FOUND" });
      }
      const found = indexesAmong([...(await this.#existing(range(Math.max(1, end - 99), end))).values()]);
      if (found.length) return yield* found;
    }
  }

  /** All messages after number `id`, or null if there are more than `max`. */
  async #messagesAfter(id, max = Infinity) {
    if (!this.#isBot) return this.#ask(() => this.#client.getMessages(this.#peer, { minId: id, limit: 3000 }));
    const messages = [];
    for (let start = id + 1; start <= id + max; start += 100) {
      const batch = await this.#existing(range(start, start + 99));
      if (!batch.size) return messages;
      messages.push(...batch.values());
    }
    return null;
  }

  /** Content of an index message, or null if it is damaged. */
  async #read(message) {
    const bytes = await this.#ask(() => this.#client.downloadMedia(message, {}));
    if (bytes?.length !== Number(message.media.document.size)) throw new Error("The drive index couldn't be downloaded completely.");
    try {
      return normalizeIndex(JSON.parse(new TextDecoder().decode(bytes)));
    } catch (error) {
      console.warn(`Skipping the damaged drive index in message ${message.id}:`, error);
      return null;
    }
  }

  // ==================== CHANGING AND SAVING ====================

  /**
   * Applies a change at once and saves it after `delay` ms. Changes that follow are saved with it.
   * @param {(data) => T} change throws if it is not possible, before it has changed anything
   * @returns {T} what `change` returns
   * @template T
   */
  update(change, { delay = this.#saveDelay } = {}) {
    if (!this.#data) throw new Error("The drive hasn't loaded yet.");
    const result = change(this.#data);
    this.#version++;
    this.#schedule(delay);
    this.#onChange();
    return result;
  }

  /** Resolves when everything is saved, and rejects if that fails. */
  async flush() {
    while (this.isDirty) {
      clearTimeout(this.#timer);
      this.#timer = null;
      await this.#save();
    }
  }

  /** Fetches what other devices have changed. Resolves to true if there was anything. */
  async refresh() {
    const changed = await this.#exclusive(() => this.#takeNewer());
    if (this.isDirty) this.#schedule(this.#saveDelay);
    return changed;
  }

  #hearOtherTab = ({ data }) => {
    if (data?.type === "index-saved" && data.key === this.#key && this.#data) this.refresh().catch(() => {});
  };

  #schedule(delay) {
    const due = Date.now() + delay;
    if (this.#timer && this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#save().catch(() => {}); // reported through onStatus
    }, delay);
  }

  #save() {
    return this.#exclusive(async () => {
      if (!this.isDirty) return;
      this.#onStatus("saving");
      try {
        await this.#write();
      } catch (error) {
        this.#schedule(this.#retryDelays[Math.min(this.#failures++, this.#retryDelays.length - 1)]);
        this.#onStatus("unsaved", error);
        throw error;
      }
      this.#failures = 0;
      this.#broadcast?.postMessage({ type: "index-saved", key: this.#key });
      if (this.isDirty) this.#schedule(this.#saveDelay);
      else this.#onStatus("saved");
    });
  }

  async #write() {
    let isAlone;
    do {
      await this.#takeNewer();
      if (!this.isDirty) return;
      const version = this.#version;
      const json = JSON.stringify({ ...this.#data, supersedes: [...this.#contained] });
      const id = await sendDocument(this.#client, this.#peer, new Blob([json]), {
        name: INDEX_FILE, mimeType: "application/json", caption: CAPTION, silent: true, onWait: this.#onWait,
      });
      this.#contained.add(id);

      // Another device may have posted its index just before ours, without knowing of our changes.
      // Whoever posted last sees the other one here and combines both.
      const others = indexesAmong(await this.#messagesAfter(this.#since)).filter((m) => m.id < id);
      const taken = await this.#take(others);
      this.#savedVersion = version;
      this.#setCurrent(id, json);
      isAlone = !taken.length;
      if (!isAlone) this.#changedByMerge();
    } while (!isAlone);

    try {
      await this.#removeReplaced(await this.#pin());
    } catch (error) {
      console.warn("The previous drive index couldn't be removed yet:", error);
    }
  }

  #changedByMerge() {
    this.#version++;
    this.#onChange();
  }

  /** Merges indexes that were posted after ours. Resolves to true if there were any. */
  async #takeNewer() {
    const previous = this.#messageId;
    const newer = await this.#take(indexesAmong(await this.#messagesAfter(this.#since)));
    if (!newer.length) return false;
    const [{ id, index }] = newer;
    // Without changes of our own, an index that was made from ours is taken as it is.
    const isPlainUpdate = !this.isDirty && newer.length === 1 && (!previous || index.supersedes?.includes(previous));
    this.#setCurrent(id, JSON.stringify(index));
    this.#changedByMerge();
    if (isPlainUpdate) this.#savedVersion = this.#version;
    return true;
  }

  /** Merges `messages`, newest first, except those that are contained in another one. */
  async #take(messages) {
    const taken = [];
    for (const message of messages) {
      if (this.#contained.has(message.id)) continue;
      const index = await this.#read(message);
      if (!index) continue;
      this.#data = mergeIndexes(this.#commonVersion(index), this.#data, index);
      for (const id of [message.id, ...messageIds(index.supersedes)]) this.#contained.add(id);
      taken.push({ id: message.id, index });
    }
    return taken;
  }

  /**
   * The newest version that both our data and `index` were made from. If none is known, an empty one:
   * then nothing counts as deleted, and a file too many is better than one too few.
   */
  #commonVersion(index) {
    const common = messageIds(index.supersedes).filter((id) => this.#history.has(id));
    return common.length ? JSON.parse(this.#history.get(Math.max(...common))) : emptyIndex();
  }

  /** Bots find the index through the pinned message. Returns the "pinned a message" notice, which only clutters the chat. */
  async #pin() {
    if (this.#chat === "me") return null;
    try {
      return (await this.#ask(() => this.#client.pinMessage(this.#peer, this.#messageId, { notify: false })))?.id;
    } catch (error) {
      console.warn("The drive index couldn't be pinned:", error);
      return null;
    }
  }

  async #removeReplaced(noticeId) {
    const replaced = [...this.#contained].filter((id) => id !== this.#messageId && !this.#undeletable.has(id));
    const { failed } = await deleteMessages(this.#client, this.#peer, noticeId ? [...replaced, noticeId] : replaced, {
      only: (message) => isIndexMessage(message) || message.id === noticeId, onWait: this.#onWait, sleep: this.#sleep,
    });
    for (const [id, error] of failed) if (error.errorMessage) this.#undeletable.add(id);
  }

  // ==================== LOST FILES ====================

  /**
   * Looks for files that only a forgotten index lists. The old version of the app left such indexes behind
   * when it overlooked them and started an empty drive.
   * @returns {Promise<{files, folders, indexIds} | null>}
   */
  async findLost() {
    if (this.#isBot || !this.#messageId) return null;
    const forgotten = (await this.#search()).filter((m) => m.id < this.#messageId && !this.#contained.has(m.id));
    const known = structuredClone(this.#data);
    const lost = { files: [], folders: [], indexIds: [] };
    for (const message of forgotten) {
      const older = await this.#read(message);
      if (!older) continue;
      const candidates = missingFrom(known, older).files;
      const existing = await this.#existing(candidates.map((f) => f.messageId));
      const missing = missingFrom(known, { ...older, files: candidates.filter((f) => existing.get(f.messageId)?.media) });
      addMissing(known, missing);
      lost.files.push(...missing.files);
      lost.folders.push(...missing.folders);
      lost.indexIds.push(message.id);
    }
    if (lost.files.length) return lost;
    for (const id of lost.indexIds) this.#contained.add(id); // nothing in them is news
    return null;
  }

  restoreLost(lost) {
    this.update((data) => addMissing(data, lost));
    for (const id of lost.indexIds) this.#contained.add(id);
  }

  forgetLost(lost) {
    this.update(() => {});
    for (const id of lost.indexIds) this.#contained.add(id);
  }

  // ==================== PLUMBING ====================

  #ask(request) { return withRetry(request, { onWait: this.#onWait, sleep: this.#sleep }); }

  #existing(ids) { return existingMessages(this.#client, this.#peer, ids, { onWait: this.#onWait, sleep: this.#sleep }); }

  /** Runs one job after the other, across all tabs of this browser. */
  #exclusive(job) {
    const start = () => (this.#locks ? this.#locks.request(this.#key, job) : job());
    const result = this.#queue.then(start);
    this.#queue = result.catch(() => {});
    return result;
  }
}

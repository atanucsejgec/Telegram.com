// The account's chats: the list, the messages of one chat, and finding both. No DOM.
import { Api, utils } from "telegram";
import { NewMessage } from "telegram/events/index.js";
import { INDEX_TAG } from "./drive-store.js";
import { calendarDaysAgo } from "./helpers.js";
import { mediaOf } from "./media.js";
import { withRetry } from "./retry.js";
import { randomId } from "./uploader.js";

// ==================== WHAT A CHAT IS ====================

const isForbidden = (entity) => /Forbidden|Empty/.test(entity.className);

function typeOf(entity) {
  if (entity.className === "User") return entity.self ? "saved" : entity.bot ? "bot" : "user";
  return entity.className === "Channel" && !entity.megagroup ? "channel" : "group";
}

function titleOf(entity) {
  if (entity.self) return "Saved Messages";
  if (entity.deleted) return "Deleted account";
  return entity.title || [entity.firstName, entity.lastName].filter(Boolean).join(" ") || entity.username || "No name";
}

function canWriteTo(entity) {
  if (entity.className === "User") return !entity.deleted;
  if (entity.creator) return true;
  if (typeOf(entity) === "channel") return Boolean(entity.adminRights?.postMessages);
  if (entity.left || entity.deactivated) return false;
  return Boolean(entity.adminRights) || !(entity.bannedRights?.sendMessages || entity.defaultBannedRights?.sendMessages);
}

/** Telegram leaves the access code out of some answers. GramJS then uses the one it has seen before. */
function peerOf(entity) {
  try {
    return utils.getInputPeer(entity);
  } catch {
    return utils.getPeer(entity);
  }
}

/** @returns {{ id: string, title: string, type: "saved"|"user"|"bot"|"group"|"channel", canWrite: boolean, peer, entity, unread, lastMessage }} */
export const chatOf = (entity) => ({
  id: utils.getPeerId(entity), title: titleOf(entity), type: typeOf(entity), canWrite: canWriteTo(entity), peer: peerOf(entity),
  unread: 0, lastMessage: null, entity,
});

const entitiesById = ({ users = [], chats = [] }) => new Map([...users, ...chats].filter((e) => !isForbidden(e)).map((e) => [utils.getPeerId(e), e]));

// ==================== THE LIST ====================

/**
 * Reads the chats page by page, the latest first.
 * GramJS has an iterator for this too, but one chat without a last message makes it fail for all of them.
 */
class ChatPages {
  isAtEnd = false;
  #client; #size;
  #seen = new Set();
  #offset = { offsetDate: 0, offsetId: 0, offsetPeer: new Api.InputPeerEmpty() };

  constructor(client, size) {
    this.#client = client;
    this.#size = size;
  }

  async next() {
    const answer = await withRetry(() => this.#client.invoke(new Api.messages.GetDialogs({
      ...this.#offset, limit: this.#size, hash: BigInt(0), excludePinned: this.#seen.size > 0,
    })));
    const entities = entitiesById(answer);
    // Channels number their messages themselves, so a number alone can stand for several messages.
    const messages = new Map(answer.messages.map((m) => [`${m.peerId && utils.getPeerId(m.peerId)}/${m.id}`, m]));
    const page = [];
    for (const { peer, topMessage, unreadCount } of answer.dialogs) {
      const id = peer && utils.getPeerId(peer), entity = entities.get(id);
      if (!entity || this.#seen.has(id)) continue;
      this.#seen.add(id);
      page.push({ ...chatOf(entity), unread: unreadCount || 0, lastMessage: messages.get(`${id}/${topMessage}`) || null });
    }
    const last = page.findLast((chat) => chat.lastMessage?.date);
    this.isAtEnd = answer.className !== "messages.DialogsSlice" || !last;
    if (last) this.#offset = { offsetDate: last.lastMessage.date, offsetId: last.lastMessage.id, offsetPeer: last.peer };
    return page;
  }
}

/** All chats of the account, one after the other. */
export async function* allChats(client) {
  const pages = new ChatPages(client, 100);
  while (!pages.isAtEnd) yield* await pages.next();
}

export class ChatList {
  chats = [];
  #pages; #loading = null;

  constructor(client) { this.#pages = new ChatPages(client, 50); }

  get hasMore() { return !this.#pages.isAtEnd; }

  /** Loads the next chats. Calls at the same time share one request. */
  more() {
    this.#loading ??= this.#load().finally(() => { this.#loading = null; });
    return this.#loading;
  }

  async #load() {
    const page = await this.#pages.next();
    const known = new Set(this.chats.map((c) => c.id));
    this.chats.push(...page.filter((c) => !known.has(c.id)));
  }

  /** Brings a chat to the top because of a new message. */
  received(chat, message, { isOpen }) {
    const known = this.chats.find((c) => c.id === chat.id) || chat;
    known.lastMessage = message;
    if (!message.out && !isOpen) known.unread++;
    this.chats = [known, ...this.chats.filter((c) => c !== known)];
  }
}

// ==================== ONE CHAT ====================

const PAGE = 50;

export class ChatHistory {
  messages = []; // oldest first
  hasOlder = true;
  hasNewer = false;
  #client; #loading = null;

  constructor(client, chat) {
    this.#client = client;
    this.chat = chat;
  }

  has(id) { return this.messages.some((m) => m.id === id); }

  /** Loads the end of the chat, or the messages around number `at`. */
  async open({ at } = {}) {
    if (!at) return this.older();
    const half = PAGE / 2;
    const messages = await this.#get({ limit: PAGE, offsetId: at, addOffset: -half });
    this.hasNewer = messages.filter((m) => m.id >= at).length >= half;
    this.hasOlder = messages.filter((m) => m.id < at).length >= half;
    this.#insert(messages);
  }

  older() {
    return this.#once(async () => {
      const messages = await this.#get({ limit: PAGE, offsetId: this.messages[0]?.id || 0 });
      this.hasOlder = messages.length === PAGE;
      this.#insert(messages);
    });
  }

  newer() {
    return this.#once(async () => {
      const last = this.messages.at(-1).id;
      const messages = (await this.#get({ limit: PAGE, offsetId: last + 1, addOffset: -PAGE })).filter((m) => m.id > last);
      this.hasNewer = messages.length === PAGE;
      this.#insert(messages);
    });
  }

  /** Adds a message that has just been written, unless there is a gap before it. */
  add(message) { if (!this.hasNewer) this.#insert([message]); }

  async send(text) {
    const message = await this.#client.sendMessage(this.chat.peer, { message: text, parseMode: false });
    this.add(message);
    return message;
  }

  #get(options) { return withRetry(() => this.#client.getMessages(this.chat.peer, options)); }

  #once(load) {
    this.#loading ??= load().finally(() => { this.#loading = null; });
    return this.#loading;
  }

  #insert(messages) {
    this.messages = [...this.messages, ...messages.filter((m) => m && !this.has(m.id))].sort((a, b) => a.id - b.id);
  }
}

/**
 * Reports new messages of all chats, also those that the account writes on other devices.
 * @param {(id: string) => object | undefined} findChat a chat that is known already
 * @param {(chat, message) => void} onMessage
 * @returns {() => void} stops listening
 */
export function listenForMessages(client, findChat, onMessage) {
  const event = new NewMessage({});
  const hear = async ({ message, originalUpdate }) => {
    const id = utils.getPeerId(message.peerId);
    let chat = findChat(id);
    if (!chat) {
      // Short updates don't describe the chat. Somebody this account has never seen can't be looked up.
      const entity = originalUpdate._entities?.get(id) || await client.getEntity(message.peerId).catch(() => null);
      if (!entity) return;
      chat = chatOf(entity);
    }
    onMessage(chat, message);
  };
  client.addEventHandler(hear, event);
  return () => client.removeEventHandler(hear, event);
}

// ==================== MESSAGES AS TEXT ====================

const OTHER_MEDIA = {
  MessageMediaPoll: "Poll", MessageMediaGeo: "Location", MessageMediaGeoLive: "Live location", MessageMediaVenue: "Place",
  MessageMediaContact: "Contact", MessageMediaDice: "Dice", MessageMediaGame: "Game", MessageMediaInvoice: "Invoice", MessageMediaStory: "Story",
  MessageMediaGiveaway: "Giveaway", MessageMediaGiveawayResults: "Giveaway results", MessageMediaPaidMedia: "Paid media", MessageMediaUnsupported: "Unsupported message",
};

/** Name of content that isn't a file, like a poll. Null if there is none. Link previews don't count. */
export const otherMediaOf = (message) => OTHER_MEDIA[message?.media?.className] || null;

const EVENTS = {
  ChatCreate: "The group was created", ChannelCreate: "The channel was created", ChatEditTitle: "The name was changed",
  ChatEditPhoto: "The picture was changed", ChatDeletePhoto: "The picture was removed", ChatAddUser: "Somebody joined", ChatDeleteUser: "Somebody left",
  ChatJoinedByLink: "Somebody joined with an invite link", ChatJoinedByRequest: "Somebody was let in", ChatMigrateTo: "The group became a supergroup",
  ChannelMigrateFrom: "The group became a supergroup", PinMessage: "A message was pinned", HistoryClear: "The history was cleared", PhoneCall: "Call",
  ScreenshotTaken: "A screenshot was taken", ContactSignUp: "Joined Telegram", GroupCall: "Group call", GroupCallScheduled: "A group call was planned",
  SetMessagesTTL: "The timer for deleting messages was changed", TopicCreate: "A topic was created", TopicEdit: "A topic was changed",
};

const eventText = (action) => EVENTS[action.className.replace("MessageAction", "")] || "Service message";

/** A message in one line, for the list of chats. */
export function summaryOf(message) {
  if (!message) return "";
  if (message.message?.startsWith(INDEX_TAG)) return "The list of your drive's files";
  if (message.message) return message.message.replace(/\s+/g, " ").trim();
  if (message.action) return eventText(message.action);
  const media = mediaOf(message);
  return media ? (media.isPhoto ? "Photo" : media.name) : otherMediaOf(message) || "Message";
}

function dayHeading(date, now) {
  const days = calendarDaysAgo(date, now);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

/**
 * What a chat shows from top to bottom: headings for days, events, and messages, with albums joined.
 * @returns {({ kind: "day", text } | { kind: "event", text, id } | { kind: "message", messages })[]}
 */
export function rowsOf(messages, now = new Date()) {
  const rows = [];
  let day = null, album = null;
  for (const message of messages) {
    const heading = dayHeading(new Date(message.date * 1000), now);
    if (heading !== day) rows.push({ kind: "day", text: day = heading });
    if (message.action) {
      rows.push({ kind: "event", text: eventText(message.action), id: message.id });
      album = null;
      continue;
    }
    const group = message.groupedId ? String(message.groupedId) : null;
    if (group && group === album) {
      rows.at(-1).messages.push(message);
    } else {
      rows.push({ kind: "message", messages: [message] });
    }
    album = group;
  }
  return rows;
}

/** Who wrote a message in a group. Empty if Telegram didn't say. */
export const senderOf = (message) => (message.sender ? titleOf(message.sender) : message.postAuthor || "");

// ==================== FINDING ====================

const isRefusal = (error) => Boolean(error?.errorMessage) && Math.abs(error.code) < 500;

/** Files and chats that match `query`, in all of Telegram that this account can see. */
export async function searchTelegram(client, query) {
  const q = query.trim();
  const [found, contacts] = await Promise.all([
    withRetry(() => client.invoke(new Api.messages.SearchGlobal({
      q, filter: new Api.InputMessagesFilterDocument(), minDate: 0, maxDate: 0, offsetRate: 0, offsetPeer: new Api.InputPeerEmpty(), offsetId: 0, limit: 50,
    }))),
    withRetry(() => client.invoke(new Api.contacts.Search({ q, limit: 20 }))).catch((error) => {
      if (isRefusal(error)) return null; // for example because the text is too short
      throw error;
    }),
  ]);
  const chatsOfFiles = entitiesById(found);
  const files = found.messages.flatMap((message) => {
    const entity = message.peerId && chatsOfFiles.get(utils.getPeerId(message.peerId)), media = mediaOf(message);
    return entity && media ? [{ message, media, chat: chatOf(entity) }] : [];
  });
  const people = contacts ? entitiesById(contacts) : new Map();
  const peers = contacts ? [...contacts.myResults, ...contacts.results] : [];
  return { files, chats: peers.map((peer) => people.get(utils.getPeerId(peer))).filter(Boolean).map(chatOf) };
}

/** The chat that a link leads to. `link` comes from parseTgLink. */
export async function chatFromLink(client, { isPrivate, username, peerKey }) {
  if (isPrivate) {
    for await (const chat of allChats(client)) if (chat.id === peerKey) return chat;
    throw new Error("This link leads to a private chat, and this account is not a member of it.");
  }
  const answer = await withRetry(() => client.invoke(new Api.contacts.ResolveUsername({ username }))).catch((error) => {
    if (isRefusal(error)) throw new Error(`There is no chat with the name @${username}.`);
    throw error;
  });
  return chatOf(entitiesById(answer).get(utils.getPeerId(answer.peer)));
}

/** Sends a file of the drive to a chat: only the file, without the drive's caption and without saying where it is from. */
export async function forwardFile(client, fromPeer, messageId, chat) {
  const request = new Api.messages.ForwardMessages({ fromPeer, id: [messageId], toPeer: chat.peer, randomId: [randomId()], dropAuthor: true, dropMediaCaptions: true });
  await withRetry(() => client.invoke(request)).catch((error) => {
    if (error.errorMessage !== "RANDOM_ID_DUPLICATE") throw error; // it had arrived, only the answer was lost
  });
}

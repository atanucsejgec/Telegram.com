// An in-memory Telegram server for tests and for `npm run demo`.
//
// The app keeps using the real GramJS client. Only the network layer is replaced:
// every raw MTProto request the library produces is answered here, with the same
// rules Telegram applies (part sizes, data centres, file references, bot limits…).
// That way the tests exercise the library calls the app really makes.
import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import bigInt from "big-integer";
import { Api, TelegramClient, errors, utils } from "telegram";
import { _handleUpdate } from "telegram/client/updates.js";
import { StringSession } from "telegram/sessions/index.js";

export const MAX_FREE_PARTS = 4000;
const PART_LIMIT = 512 * 1024;
const SMALL_FILE_LIMIT = 10 * 1024 * 1024;

const rpc = (message, code = 400) => ({ rpcError: message, code });

/** The real client turns every request into bytes. Doing that here as well finds values that GramJS can't write. */
function checkBytes(request) {
  const copy = Object.assign(Object.create(Object.getPrototypeOf(request)), request);
  for (const [name, value] of Object.entries(copy)) {
    if (/^(peer|fromPeer|toPeer)$/.test(name) && typeof value === "string") copy[name] = new Api.InputPeerSelf(); // the real client looks names up
    if (name === "channel" && typeof value === "string") copy[name] = new Api.InputChannelEmpty();
  }
  copy.getBytes();
}

export class FakeTelegram {
  /**
   * @param {object} [options]
   * @param {object} [options.me] account data; `bot: true` makes it a bot session
   * @param {number} [options.dcId] data centre of the account
   */
  constructor({ me = {}, dcId = 2, state = null } = {}) {
    this.state = state || {
      me: { id: 7000001, firstName: "Test", lastName: "User", phone: "15550001111", bot: false, premium: false, ...me },
      dcId,
      clock: 1_760_000_000,
      nextDocumentId: 1,
      files: {},
      chats: {}, // "me" and "-100…" -> { id, title, username, kind, creator, nextId, pinned, messages }
      password: null, // two-step verification
      passwordHint: "",
      code: "12345",
      codeType: "App", // how the login code is sent: App, Sms, EmailCode, SetUpEmailRequired…
    };
    if (!this.state.chats.me) this.state.chats.me = { id: "me", kind: "self", title: "Saved Messages", nextId: 1, pinned: null, messages: {} };
    this.uploads = new Map(); // fileId -> { parts: Map, total, big }
    this.requests = [];       // class names, in order
    this.calls = [];          // { name, request, dcId }
    this.failures = [];       // { match, error, code, times, afterwards }
    this.stalled = [];        // requests swallowed by a dead connection
    this.stallNext = 0;
    this.reconnects = 0;
    this.randomIds = new Set();
    this.latency = 0;
    this.offline = false;
    this.authorized = true;
    this.inFlight = 0;
    this.maxInFlight = 0;
    this.keepOnDelete = new Set(); // messages that a delete request leaves in place without an error
    this.onChange = null;
    this.clients = new Set();      // connected clients, which hear about new messages
  }

  // ---------------------------------------------------------------- seeding
  addChannel({ id = 1234567890, title = "Storage", username = null, creator = true, megagroup = false, member = true, ...rights } = {}) {
    const key = `-100${id}`;
    this.state.chats[key] = { id: key, channelId: id, kind: megagroup ? "group" : "channel", title, username, creator, member, rights, nextId: 1, pinned: null, messages: {} };
    return key;
  }

  /** A small group of the old kind. Its messages share the numbers of the private chats. */
  addBasicGroup({ id = 4567, title = "Family", creator = true, ...rights } = {}) {
    const key = `-${id}`;
    this.state.chats[key] = { id: key, groupId: id, kind: "basic", title, creator, rights, pinned: null, messages: {} };
    return key;
  }

  addUser({ id, firstName, lastName = "", username = null }) {
    this.state.chats[String(id)] = { id: String(id), userId: id, kind: "user", title: `${firstName} ${lastName}`.trim(), firstName, lastName, username, nextId: 1, pinned: null, messages: {} };
    return String(id);
  }

  tick(seconds = 1) { this.state.clock += seconds; return this.state.clock; }

  addText(chatKey, text, extra = {}) {
    return this._store(chatKey, { text, ...extra });
  }

  /** Puts a file message in a chat as if another Telegram app had sent it. */
  addFile(chatKey, { name = "file.bin", mimeType = "application/octet-stream", bytes = new Uint8Array(0), caption = "", dcId = this.state.dcId, thumbs = [], photo = false, attributes = {}, ...extra } = {}) {
    const documentId = this._addDocument({ name, mimeType, bytes, dcId, thumbs, photo, attributes });
    return this._store(chatKey, { text: caption, documentId, ...extra });
  }

  /** A message from somebody else arrives while the clients are online. */
  receive(chatKey, text, extra = {}) {
    const chat = this.state.chats[chatKey], id = this._store(chatKey, { text, out: false, ...extra });
    const Update = chat.channelId ? Api.UpdateNewChannelMessage : Api.UpdateNewMessage;
    const updates = this._updates([new Update({ message: this._message(chat, chat.messages[id]), pts: 1, ptsCount: 1 })], chat);
    for (const client of this.clients) client.hear(updates);
    return id;
  }

  expireFileReferences() {
    for (const file of Object.values(this.state.files)) file.refVersion++;
  }

  /**
   * Makes the next matching requests fail with a Telegram error (or a thrown network error).
   * With `afterwards` the server does the work first, as when only the answer gets lost.
   */
  failNext(match, error, { code = 400, times = 1, afterwards = false } = {}) {
    this.failures.push({ match, error, code, times, afterwards });
  }

  /** The next requests get no answer until the client reopens the connection. */
  stall(requests) { this.stallNext = requests; }

  reconnect() {
    this.reconnects++;
    for (const resend of this.stalled.splice(0)) resend();
  }

  chat(key) { return this.state.chats[key]; }
  messagesOf(key) { return Object.values(this.state.chats[key].messages).sort((a, b) => a.id - b.id); }
  fileBytes(documentId) { return this.state.files[documentId].bytes; }
  count(name) { return this.requests.filter((r) => r === name).length; }

  _addDocument({ name, mimeType, bytes, dcId, thumbs = [], photo = false, attributes = {} }) {
    const id = this.state.nextDocumentId++;
    this.state.files[id] = { id, name, mimeType, bytes, dcId, thumbs, photo, attributes, refVersion: 1 };
    return id;
  }

  _store(chatKey, message) {
    const chat = this.state.chats[chatKey];
    // Telegram numbers private messages per account, and channel messages per channel.
    const counter = chat.channelId ? chat : this.state.chats.me;
    const id = counter.nextId++;
    chat.messages[id] = { id, date: message.date ?? this.tick(), out: message.out ?? chatKey === "me", text: "", documentId: null, groupedId: null, fromUserId: null, action: null, ...message, id };
    this.onChange?.();
    return id;
  }

  // ---------------------------------------------------------------- transport
  async dispatch(request, dcId = this.state.dcId) {
    const name = request.className;
    checkBytes(request);
    this.requests.push(name);
    this.calls.push({ name, request, dcId });
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.latency) await new Promise((r) => setTimeout(r, typeof this.latency === "function" ? this.latency(name) : this.latency));
      else await null;
      if (this.stallNext > 0) {
        this.stallNext--;
        await new Promise((resend) => this.stalled.push(resend));
      }
      if (this.offline) throw new Error("Connection closed");
      const failure = this.failures.find((f) => f.times > 0 && (typeof f.match === "function" ? f.match(request, dcId) : f.match === name));
      const fail = () => {
        failure.times--;
        throw failure.error instanceof Error ? failure.error : this._error(rpc(failure.error, failure.code), request);
      };
      if (failure && !failure.afterwards) fail();
      if (!this.authorized && !/^(auth|help|account)\./.test(name)) throw this._error(rpc("AUTH_KEY_UNREGISTERED", 401), request);
      const handler = this[name.replace(".", "_")];
      if (!handler) throw this._error(rpc(`FAKE_NOT_IMPLEMENTED ${name}`), request);
      const result = await handler.call(this, request, dcId);
      if (result && result.rpcError) throw this._error(result, request);
      if (failure) fail();
      return result;
    } finally {
      this.inFlight--;
    }
  }

  _error({ rpcError, code }, request) {
    return errors.RPCMessageToError({ errorMessage: rpcError, errorCode: code }, request);
  }

  // ---------------------------------------------------------------- TL objects
  _me() {
    const me = this.state.me;
    return new Api.User({ id: bigInt(me.id), self: true, firstName: me.firstName, lastName: me.lastName || undefined, phone: me.bot ? undefined : me.phone, username: me.username, bot: me.bot, premium: me.premium, accessHash: bigInt(99) });
  }

  _entity(chat) {
    if (chat.kind === "self") return this._me();
    if (chat.kind === "user") return new Api.User({ id: bigInt(chat.userId), firstName: chat.firstName, lastName: chat.lastName || undefined, username: chat.username || undefined, accessHash: bigInt(5000).add(chat.userId) });
    const { left, adminRights, bannedRights, defaultBannedRights } = chat.rights || {};
    const rights = {
      left,
      adminRights: adminRights && new Api.ChatAdminRights(adminRights),
      defaultBannedRights: defaultBannedRights && new Api.ChatBannedRights({ untilDate: 0, ...defaultBannedRights }),
    };
    const common = { title: chat.title, creator: chat.creator, photo: new Api.ChatPhotoEmpty(), date: 0, ...rights };
    if (chat.kind === "basic") return new Api.Chat({ id: bigInt(chat.groupId), participantsCount: 2, version: 1, ...common });
    return new Api.Channel({ id: bigInt(chat.channelId), username: chat.username || undefined, broadcast: chat.kind === "channel", megagroup: chat.kind === "group", accessHash: this._accessHash(chat), bannedRights: bannedRights && new Api.ChatBannedRights({ untilDate: 0, ...bannedRights }), ...common });
  }

  _accessHash(chat) { return bigInt(chat.channelId).add(77); }

  _peer(chat) {
    if (chat.kind === "self") return new Api.PeerUser({ userId: bigInt(this.state.me.id) });
    if (chat.kind === "user") return new Api.PeerUser({ userId: bigInt(chat.userId) });
    if (chat.kind === "basic") return new Api.PeerChat({ chatId: bigInt(chat.groupId) });
    return new Api.PeerChannel({ channelId: bigInt(chat.channelId) });
  }

  _chatFromInput(peer) {
    if (peer instanceof Api.InputPeerSelf) return this.state.chats.me;
    if (peer instanceof Api.InputPeerUser) return peer.userId.toString() === String(this.state.me.id) ? this.state.chats.me : this.state.chats[peer.userId.toString()];
    if (peer instanceof Api.InputPeerChat) return this.state.chats[`-${peer.chatId}`];
    if (peer instanceof Api.InputPeerChannel || peer instanceof Api.InputChannel) {
      const chat = this.state.chats[`-100${peer.channelId}`];
      if (!chat || !chat.member) return null;
      // Bots may use access hash 0; a user account must know the real one.
      if (!this.state.me.bot && !this._accessHash(chat).equals(peer.accessHash)) return null;
      return chat;
    }
    return null;
  }

  _message(chat, m) {
    if (m.action) return new Api.MessageService({ id: m.id, peerId: this._peer(chat), date: m.date, out: m.out, action: new Api[m.action]({ title: "x", users: [], userId: bigInt(1), photo: undefined }) });
    return new Api.Message({
      id: m.id,
      peerId: this._peer(chat),
      fromId: m.fromUserId ? new Api.PeerUser({ userId: bigInt(m.fromUserId) }) : undefined,
      date: m.date,
      out: m.out,
      fwdFrom: m.forwarded ? new Api.MessageFwdHeader({ date: m.date, fromName: "Somebody" }) : undefined,
      message: m.text || "",
      groupedId: m.groupedId ? bigInt(m.groupedId) : undefined,
      media: m.documentId ? this._media(this.state.files[m.documentId]) : undefined,
      entities: m.entities?.length ? m.entities : undefined,
    });
  }

  _thumbSizes(file) {
    return file.thumbs.map((t) => t.stripped
      ? new Api.PhotoStrippedSize({ type: "i", bytes: Buffer.from(t.bytes) })
      : new Api.PhotoSize({ type: t.type, w: t.w, h: t.h, size: t.bytes.length }));
  }

  _reference(file) { return Buffer.from(`ref-${file.id}-${file.refVersion}`); }

  _media(file) {
    const common = { id: bigInt(file.id), accessHash: bigInt(file.id).add(1000), fileReference: this._reference(file), date: 0, dcId: file.dcId };
    if (file.photo) {
      return new Api.MessageMediaPhoto({ photo: new Api.Photo({ ...common, sizes: [...this._thumbSizes(file), new Api.PhotoSize({ type: "y", w: file.attributes.w || 1280, h: file.attributes.h || 960, size: file.bytes.length })] }) });
    }
    const attributes = [];
    if (file.name) attributes.push(new Api.DocumentAttributeFilename({ fileName: file.name }));
    if (file.attributes.w) attributes.unshift(new Api.DocumentAttributeImageSize({ w: file.attributes.w, h: file.attributes.h }));
    if (file.attributes.duration) attributes.unshift(new Api.DocumentAttributeVideo({ duration: file.attributes.duration, w: 1280, h: 720, supportsStreaming: true }));
    const thumbs = this._thumbSizes(file);
    return new Api.MessageMediaDocument({ document: new Api.Document({ ...common, mimeType: file.mimeType, size: bigInt(file.bytes.length), attributes, thumbs: thumbs.length ? thumbs : undefined }) });
  }

  _messages(chat, list, total = list.length) {
    const people = new Set(list.map((m) => m.fromUserId).filter(Boolean).map(String));
    const users = [this._me(), ...[...people].map((id) => this.state.chats[id]).filter(Boolean).map((c) => this._entity(c))];
    const chats = chat && (chat.channelId || chat.groupId) ? [this._entity(chat)] : [];
    if (chat?.kind === "user") users.push(this._entity(chat));
    const messages = list.map((m) => this._message(chat, m));
    if (chat?.channelId) return new Api.messages.ChannelMessages({ pts: 1, count: total, messages, topics: [], chats, users });
    if (total > list.length) return new Api.messages.MessagesSlice({ count: total, messages, topics: [], chats, users });
    return new Api.messages.Messages({ messages, topics: [], chats, users });
  }

  /** Telegram's offset rules: newest first, `offsetId` is exclusive, a negative `addOffset` reaches newer messages. */
  _page(list, { offsetId = 0, addOffset = 0, limit = 100, maxId = 0, minId = 0 }) {
    const sorted = [...list].sort((a, b) => b.id - a.id);
    let start = offsetId ? sorted.findIndex((m) => m.id < offsetId) : 0;
    if (start === -1) start = sorted.length;
    const from = start + (addOffset || 0);
    return sorted.slice(Math.max(0, from), Math.max(0, from + limit)).filter((m) => (!maxId || m.id < maxId) && (!minId || m.id > minId));
  }

  _updates(updates, chat) {
    const users = [this._me(), ...(chat?.kind === "user" ? [this._entity(chat)] : [])];
    return new Api.Updates({ updates, users, chats: chat?.channelId ? [this._entity(chat)] : [], date: this.state.clock, seq: 0 });
  }

  _newMessage(chat, id, randomId) {
    const message = this._message(chat, chat.messages[id]);
    const Update = chat.channelId ? Api.UpdateNewChannelMessage : Api.UpdateNewMessage;
    // Ids travel as signed 64-bit numbers, whatever the client generated.
    const signed = bigInt(BigInt.asIntN(64, BigInt(randomId.toString())).toString());
    return this._updates([new Api.UpdateMessageID({ id, randomId: signed }), new Update({ message, pts: 1, ptsCount: 1 })], chat);
  }

  // ---------------------------------------------------------------- requests: account
  users_GetUsers(r) {
    return r.id.flatMap((input) => {
      if (input instanceof Api.InputUserSelf || input.userId?.toString() === String(this.state.me.id)) return [this._me()];
      const entity = this.state.chats[input.userId?.toString()] && this._entity(this.state.chats[input.userId.toString()]);
      return entity && (this.state.me.bot || entity.accessHash.equals(input.accessHash)) ? [entity] : [];
    });
  }
  updates_GetState() { return new Api.updates.State({ pts: 1, qts: 0, date: this.state.clock, seq: 0, unreadCount: 0 }); }
  help_GetConfig() { return { dcOptions: [], chats: [], users: [] }; }

  _sentCode(type) {
    const length = this.state.code.length;
    return new Api.auth.SentCode({
      type: new Api.auth[`SentCodeType${type}`]({ length, emailPattern: "t***@example.com", url: "https://fragment.example", pattern: "", prefix: "" }),
      phoneCodeHash: "hash", nextType: new Api.auth.CodeTypeSms(), timeout: 60,
    });
  }

  auth_SendCode(r) {
    this.authorized = false;
    this.state.me.phone = r.phoneNumber.replace(/\D/g, "");
    return this._sentCode(this.state.codeType);
  }

  auth_ResendCode(r) { return r.phoneCodeHash === "hash" ? this._sentCode("Sms") : rpc("PHONE_CODE_HASH_EMPTY"); }

  auth_SignIn(r) {
    if (r.phoneCodeHash !== "hash") return rpc("PHONE_CODE_EXPIRED");
    const code = this.state.codeType === "EmailCode" ? r.emailVerification?.code : r.phoneCode;
    if (code !== this.state.code) return rpc("PHONE_CODE_INVALID");
    if (this.state.noAccount) return new Api.auth.AuthorizationSignUpRequired({});
    if (this.state.password) return rpc("SESSION_PASSWORD_NEEDED", 401);
    this.authorized = true;
    return new Api.auth.Authorization({ user: this._me() });
  }

  account_GetPassword() {
    this.srp = this.state.password ? new PasswordCheck(this.state.password) : null;
    const newSecureAlgo = new Api.SecurePasswordKdfAlgoUnknown(), newAlgo = new Api.PasswordKdfAlgoUnknown();
    return new Api.account.Password({
      hasPassword: Boolean(this.srp), hint: this.state.passwordHint || undefined, newAlgo, newSecureAlgo, secureRandom: randomBytes(16), ...this.srp?.challenge,
    });
  }

  auth_CheckPassword(r) {
    if (!this.srp?.accepts(r.password)) return rpc("PASSWORD_HASH_INVALID");
    this.authorized = true;
    return new Api.auth.Authorization({ user: this._me() });
  }

  auth_ImportBotAuthorization(r) {
    if (!/^\d+:[\w-]+$/.test(r.botAuthToken)) return rpc("ACCESS_TOKEN_INVALID");
    this.state.me.bot = true;
    this.authorized = true;
    return new Api.auth.Authorization({ user: this._me() });
  }

  auth_LogOut() { this.authorized = false; return new Api.auth.LoggedOut({}); }

  // ---------------------------------------------------------------- requests: chats
  channels_GetChannels(r) {
    const chats = r.id.map((c) => this._chatFromInput(c)).filter(Boolean);
    if (!chats.length) return rpc("CHANNEL_INVALID");
    return new Api.messages.Chats({ chats: chats.map((c) => this._entity(c)) });
  }

  channels_GetFullChannel(r) {
    const chat = this._chatFromInput(r.channel);
    if (!chat) return rpc("CHANNEL_INVALID");
    return { className: "messages.ChatFull", fullChat: { className: "ChannelFull", id: bigInt(chat.channelId), pinnedMsgId: chat.pinned || undefined }, chats: [this._entity(chat)], users: [] };
  }

  messages_GetChats(r) {
    const chats = r.id.map((id) => this.state.chats[`-${id}`]).filter(Boolean);
    return chats.length ? new Api.messages.Chats({ chats: chats.map((c) => this._entity(c)) }) : rpc("CHAT_ID_INVALID");
  }

  messages_GetFullChat(r) {
    const chat = this.state.chats[`-${r.chatId}`];
    if (!chat) return rpc("CHAT_ID_INVALID");
    return { className: "messages.ChatFull", fullChat: { className: "ChatFull", id: bigInt(chat.groupId), pinnedMsgId: chat.pinned || undefined }, chats: [this._entity(chat)], users: [] };
  }

  contacts_ResolveUsername(r) {
    const chat = Object.values(this.state.chats).find((c) => c.username && c.username.toLowerCase() === r.username.toLowerCase());
    if (!chat) return rpc("USERNAME_NOT_OCCUPIED");
    const entity = this._entity(chat);
    return new Api.contacts.ResolvedPeer({ peer: this._peer(chat), chats: chat.channelId ? [entity] : [], users: chat.channelId ? [] : [entity] });
  }

  contacts_Search(r) {
    if (this.state.me.bot) return rpc("BOT_METHOD_INVALID");
    if (r.q.length < 3) return rpc("SEARCH_QUERY_EMPTY");
    const q = r.q.toLowerCase();
    const hits = Object.values(this.state.chats).filter((c) => c.kind !== "self" && (c.title.toLowerCase().includes(q) || c.username?.toLowerCase().includes(q)));
    const entities = hits.map((c) => this._entity(c));
    return new Api.contacts.Found({
      myResults: hits.filter((c) => c.member !== false).map((c) => this._peer(c)), results: hits.filter((c) => c.member === false).map((c) => this._peer(c)),
      chats: entities.filter((e) => !(e instanceof Api.User)), users: entities.filter((e) => e instanceof Api.User),
    });
  }

  messages_GetDialogs(r) {
    if (this.state.me.bot) return rpc("BOT_METHOD_INVALID");
    const last = (c) => this.messagesOf(c.id).at(-1);
    const all = Object.values(this.state.chats).filter((c) => (c.kind !== "channel" && c.kind !== "group") || c.member).filter(last)
      .sort((a, b) => last(b).date - last(a).date)
      .filter((c) => !r.offsetDate || last(c).date < r.offsetDate || (last(c).date === r.offsetDate && last(c).id < r.offsetId));
    const page = all.slice(0, r.limit);
    const entities = page.map((c) => this._entity(c));
    const notify = new Api.PeerNotifySettings({});
    const dialogs = page.map((c) => new Api.Dialog({ peer: this._peer(c), topMessage: last(c).id, readInboxMaxId: 0, readOutboxMaxId: 0, unreadCount: c.unread || 0, unreadMentionsCount: 0, unreadReactionsCount: 0, notifySettings: notify }));
    const data = { dialogs, messages: page.filter((c) => c.id !== this.withoutTopMessage).map((c) => this._message(c, last(c))), chats: entities.filter((e) => !(e instanceof Api.User)), users: entities.filter((e) => e instanceof Api.User) };
    return all.length > page.length ? new Api.messages.DialogsSlice({ count: Object.keys(this.state.chats).length, ...data }) : new Api.messages.Dialogs(data);
  }

  // ---------------------------------------------------------------- requests: messages
  messages_GetHistory(r) {
    if (this.state.me.bot) return rpc("BOT_METHOD_INVALID");
    const chat = this._chatFromInput(r.peer);
    if (!chat) return rpc("PEER_ID_INVALID");
    const list = Object.values(chat.messages);
    return this._messages(chat, this._page(list, r), list.length);
  }

  messages_Search(r) {
    if (this.state.me.bot) return rpc("BOT_METHOD_INVALID");
    const chat = this._chatFromInput(r.peer);
    if (!chat) return rpc("PEER_ID_INVALID");
    const q = r.q.toLowerCase();
    const hits = Object.values(chat.messages).filter((m) => (m.text || "").toLowerCase().includes(q) || (m.documentId && this.state.files[m.documentId].name.toLowerCase().includes(q)));
    return this._messages(chat, this._page(hits, r), hits.length);
  }

  messages_SearchGlobal(r) {
    if (this.state.me.bot) return rpc("BOT_METHOD_INVALID");
    const q = r.q.toLowerCase();
    const found = [];
    for (const chat of Object.values(this.state.chats)) {
      for (const m of Object.values(chat.messages)) {
        if (m.documentId && this.state.files[m.documentId].name.toLowerCase().includes(q)) found.push({ chat, m });
      }
    }
    found.sort((a, b) => b.m.date - a.m.date);
    const page = found.slice(0, r.limit);
    const entities = [...new Set(page.map((f) => f.chat))].map((c) => this._entity(c));
    return new Api.messages.Messages({ messages: page.map(({ chat, m }) => this._message(chat, m)), topics: [], chats: entities.filter((e) => e instanceof Api.Channel), users: entities.filter((e) => e instanceof Api.User) });
  }

  _byIds(chat, ids) {
    if (ids.length > 100) return rpc("MSG_ID_INVALID");
    const found = ids.map((x) => chat.messages[x.id]);
    const response = this._messages(chat, found.filter(Boolean));
    response.messages = ids.map((x) => (chat.messages[x.id] ? this._message(chat, chat.messages[x.id]) : new Api.MessageEmpty({ id: x.id })));
    return response;
  }

  channels_GetMessages(r) {
    const chat = this._chatFromInput(r.channel);
    return chat ? this._byIds(chat, r.id) : rpc("CHANNEL_INVALID");
  }

  /** Private chats share one id space, so the server looks through all of them. */
  messages_GetMessages(r) {
    const result = this._byIds(this.state.chats.me, r.id);
    if (result.rpcError) return result;
    result.messages = r.id.map((x) => {
      const chat = Object.values(this.state.chats).find((c) => !c.channelId && c.messages[x.id]);
      return chat ? this._message(chat, chat.messages[x.id]) : new Api.MessageEmpty({ id: x.id });
    });
    return result;
  }

  /** Deletes by number in every private chat: the request doesn't say which chat is meant. */
  messages_DeleteMessages(r) {
    let deleted = 0;
    for (const chat of Object.values(this.state.chats)) if (!chat.channelId) deleted += this._forget(chat, r.id);
    this.onChange?.();
    return new Api.messages.AffectedMessages({ pts: 1, ptsCount: deleted });
  }

  channels_DeleteMessages(r) {
    const chat = this._chatFromInput(r.channel);
    if (!chat) return rpc("CHANNEL_INVALID");
    if (this.state.me.bot && r.id.some((id) => chat.messages[id] && this.state.clock - chat.messages[id].date > 48 * 3600)) return rpc("MESSAGE_DELETE_FORBIDDEN", 403);
    const deleted = this._forget(chat, r.id);
    this.onChange?.();
    return new Api.messages.AffectedMessages({ pts: 1, ptsCount: deleted });
  }

  /** Removes messages and returns how many of them existed, which is what Telegram reports as ptsCount. */
  _forget(chat, ids) {
    const present = ids.filter((id) => chat.messages[id] && !this.keepOnDelete.has(id));
    for (const id of present) { delete chat.messages[id]; if (chat.pinned === id) chat.pinned = null; }
    return present.length;
  }

  messages_UpdatePinnedMessage(r) {
    const chat = this._chatFromInput(r.peer);
    if (!chat.messages[r.id]) return rpc("MESSAGE_ID_INVALID");
    chat.pinned = r.unpin ? null : r.id;
    if (!r.unpin && chat.channelId) {
      const id = this._store(chat.id, { action: "MessageActionPinMessage" });
      return this._updates([new Api.UpdateNewChannelMessage({ message: this._message(chat, chat.messages[id]), pts: 1, ptsCount: 1 })], chat);
    }
    this.onChange?.();
    return this._updates([], chat);
  }

  messages_SendMessage(r) {
    const chat = this._chatFromInput(r.peer);
    if (!chat) return rpc("PEER_ID_INVALID");
    if (!r.message) return rpc("MESSAGE_EMPTY");
    return this._newMessage(chat, this._store(chat.id, { text: r.message, entities: r.entities, out: true }), r.randomId);
  }

  messages_SendMedia(r) {
    const chat = this._chatFromInput(r.peer);
    if (!chat) return rpc("PEER_ID_INVALID");
    if ((r.message || "").length > 1024) return rpc("MEDIA_CAPTION_TOO_LONG");
    if (this.randomIds.has(r.randomId.toString())) return rpc("RANDOM_ID_DUPLICATE", 500);
    this.randomIds.add(r.randomId.toString());
    let documentId;
    if (r.media instanceof Api.InputMediaUploadedDocument) {
      const bytes = this._assemble(r.media.file);
      if (bytes.rpcError) return bytes;
      const name = r.media.attributes.find((a) => a instanceof Api.DocumentAttributeFilename)?.fileName || "";
      const picture = r.media.thumb && this._assemble(r.media.thumb);
      if (picture?.rpcError) return picture;
      const thumbs = picture ? [{ type: "m", w: 320, h: 180, bytes: picture }] : [];
      documentId = this._addDocument({ name, mimeType: r.media.mimeType, bytes, dcId: this.state.dcId, thumbs });
    } else if (r.media instanceof Api.InputMediaDocument) {
      documentId = Number(r.media.id.id);
      if (!this.state.files[documentId]) return rpc("MEDIA_EMPTY");
    } else {
      return rpc("MEDIA_INVALID");
    }
    return this._newMessage(chat, this._store(chat.id, { text: r.message || "", entities: r.entities, documentId, out: true }), r.randomId);
  }

  messages_ForwardMessages(r) {
    const from = this._chatFromInput(r.fromPeer), to = this._chatFromInput(r.toPeer);
    if (!from || !to) return rpc("PEER_ID_INVALID");
    if (to.rights?.adminRights === null) return rpc("CHAT_WRITE_FORBIDDEN", 403);
    const originals = r.id.map((id) => from.messages[id]).filter(Boolean);
    if (!originals.length) return rpc("MESSAGE_ID_INVALID");
    const updates = originals.flatMap((m, i) => {
      const id = this._store(to.id, { text: r.dropMediaCaptions ? "" : m.text, documentId: m.documentId, forwarded: !r.dropAuthor, out: true });
      return this._newMessage(to, id, r.randomId[i]).updates;
    });
    return this._updates(updates, to);
  }

  // ---------------------------------------------------------------- requests: files
  _savePart(r, big, total) {
    if (!r.bytes.length) return rpc("FILE_PART_EMPTY");
    if (r.bytes.length > PART_LIMIT) return rpc("FILE_PART_TOO_BIG");
    if (r.filePart >= MAX_FREE_PARTS * (this.state.me.premium ? 2 : 1)) return rpc("FILE_PART_INVALID");
    const key = r.fileId.toString();
    if (!this.uploads.has(key)) this.uploads.set(key, { parts: new Map(), total, big });
    this.uploads.get(key).parts.set(r.filePart, Uint8Array.from(r.bytes));
    return true;
  }

  upload_SaveFilePart(r) { return this._savePart(r, false); }
  upload_SaveBigFilePart(r) {
    if (r.fileTotalParts > MAX_FREE_PARTS * (this.state.me.premium ? 2 : 1)) return rpc("FILE_PARTS_INVALID");
    return this._savePart(r, true, r.fileTotalParts);
  }

  _assemble(file) {
    const upload = this.uploads.get(file.id.toString());
    if (!upload) return rpc("FILE_PARTS_INVALID");
    const isBig = file instanceof Api.InputFileBig;
    if (isBig !== upload.big || (isBig && upload.total !== file.parts)) return rpc("FILE_PARTS_INVALID");
    const parts = [];
    for (let i = 0; i < file.parts; i++) {
      const part = upload.parts.get(i);
      if (!part) return rpc(`FILE_PART_${i}_MISSING`);
      parts.push(part);
    }
    const size = parts[0].length;
    if (parts.length > 1 && (size % 1024 || PART_LIMIT % size)) return rpc("FILE_PART_SIZE_INVALID");
    if (parts.slice(0, -1).some((p) => p.length !== size) || parts.at(-1).length > size) return rpc("FILE_PART_SIZE_CHANGED");
    const total = parts.reduce((sum, p) => sum + p.length, 0);
    if (!isBig && total > SMALL_FILE_LIMIT) return rpc("FILE_PARTS_INVALID");
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) { bytes.set(p, offset); offset += p.length; }
    this.uploads.delete(file.id.toString());
    return bytes;
  }

  upload_GetFile(r, dcId) {
    const location = r.location;
    const file = this.state.files[Number(location.id)];
    if (!file) return rpc("LOCATION_INVALID");
    if (dcId !== file.dcId) return rpc(`FILE_MIGRATE_${file.dcId}`, 303);
    if (Buffer.compare(Buffer.from(location.fileReference), this._reference(file))) return rpc("FILE_REFERENCE_EXPIRED");
    const offset = Number(r.offset), limit = r.limit;
    if (limit <= 0 || limit > 1024 * 1024 || limit % 1024) return rpc("LIMIT_INVALID");
    if (offset % 1024 || Math.floor(offset / 1048576) !== Math.floor((offset + limit - 1) / 1048576)) return rpc("OFFSET_INVALID");
    let source = file.bytes;
    if (location.thumbSize && !(file.photo && location.thumbSize === "y")) {
      const thumb = file.thumbs.find((t) => t.type === location.thumbSize);
      if (!thumb) return rpc("LOCATION_INVALID");
      source = thumb.bytes;
    }
    return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 0, bytes: Buffer.from(source.subarray(offset, offset + limit)) });
  }
}

// ---------------------------------------------------------------- two-step verification
// The server's side of SRP (https://core.telegram.org/api/srp): it can check a password without seeing it.
const PRIME = BigInt(`0x${(
  "c71caeb9c6b1c9048e6c522f70f13f73980d40238e3e21c14934d037563d930f48198a0aa7c14058229493d22530f4dbfa336f6e0ac925139543aed44cce7c3720fd51f69458705ac68cd4fe6b6b13abdc9746512969328454f18faf8c595f642477fe96bb2a941d5bcd1d4ac8cc49880708fa9b378e3c4f3a9060bee67cf9a4a4a695811051907e162753b56b0f6b410dba74d8a84b2a14b3144e0ef1284754fd17ed950d5965b4b9dd46582db1178d169c6bc465b0d6ff9ca3928fef5b9ae4e418fc15e83ebea0f87fa9ff5eed70050ded2849f47bf959d956850ce929851f0d8115f635b105ee2e4e15d04b2454bf6f4fadf034b10403119cd8e3b92fcc5b"
)}`);
const GENERATOR = 3n;
const bytesOf = (n) => Buffer.from(n.toString(16).padStart(512, "0"), "hex");
const numberOf = (bytes) => BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();

function power(base, exponent) {
  let result = 1n;
  for (base %= PRIME; exponent > 0n; exponent >>= 1n, base = (base * base) % PRIME) if (exponent & 1n) result = (result * base) % PRIME;
  return result;
}

class PasswordCheck {
  constructor(password) {
    this.salt1 = randomBytes(8);
    this.salt2 = randomBytes(16);
    const salted = (data, salt) => sha256(salt, data, salt);
    const first = salted(salted(Buffer.from(password), this.salt1), this.salt2);
    this.verifier = power(GENERATOR, numberOf(salted(pbkdf2Sync(first, this.salt1, 100_000, 64, "sha512"), this.salt2)));
    this.secret = numberOf(randomBytes(256));
    this.id = bigInt(Math.floor(Math.random() * 1e9));
    this.b = (numberOf(sha256(bytesOf(PRIME), bytesOf(GENERATOR))) * this.verifier + power(GENERATOR, this.secret)) % PRIME;
  }

  get challenge() {
    const { salt1, salt2 } = this;
    const currentAlgo = new Api.PasswordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow({ salt1, salt2, g: Number(GENERATOR), p: bytesOf(PRIME) });
    return { currentAlgo, srp_B: bytesOf(this.b), srpId: this.id };
  }

  accepts({ srpId, A, M1 }) {
    if (!srpId?.equals(this.id)) return false;
    const [a, b] = [Buffer.from(A), bytesOf(this.b)];
    const shared = power(numberOf(a) * power(this.verifier, numberOf(sha256(a, b))), this.secret);
    const [p, g] = [sha256(bytesOf(PRIME)), sha256(bytesOf(GENERATOR))];
    return sha256(p.map((byte, i) => byte ^ g[i]), sha256(this.salt1), sha256(this.salt2), a, b, sha256(bytesOf(shared))).equals(Buffer.from(M1));
  }
}

/** Forward lookups need Telegram ids as strings; this keeps the tests readable. */
export const peerIdOf = (entity) => utils.getPeerId(entity);

/** A real GramJS client whose connection ends in `server`. */
export function createFakeClient(server, { session = "", apiId = 1, apiHash = "hash" } = {}) {
  const client = new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 1, retryDelay: 1 });
  client.setLogLevel("none");
  const senderFor = (dcId) => ({
    dcId,
    userDisconnected: false,
    isConnected: () => !server.offline,
    addStateToQueue(state) { server.dispatch(state.request, dcId).then(state.resolve, state.reject); },
    send(request) { request.getBytes(); return server.dispatch(request, dcId); },
    reconnect: () => server.reconnect(),
    disconnect: async () => {},
  });
  client.connect = async () => {
    if (server.offline) return false;
    client.session.setDC(server.state.dcId, "127.0.0.1", 443);
    client._sender = senderFor(server.state.dcId);
    client._connectedDeferred.resolve();
    server.clients.add(client);
    return true;
  };
  client.getSender = async (dcId) => senderFor(dcId || server.state.dcId);
  client.disconnect = async () => { server.clients.delete(client); if (client._sender) client._sender.userDisconnected = true; client._sender = undefined; };
  client.destroy = async () => { client._destroyed = true; await client.disconnect(); };
  client._switchDC = async () => true;
  client.session.save = () => "fake-session";
  client.hear = (update) => _handleUpdate(client, update); // as if it came from the server
  return client;
}

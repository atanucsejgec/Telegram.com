// Logging in, coming back later, finding the storage chat, and logging out.
import { Api, helpers } from "telegram";
import { computeCheck } from "telegram/Password.js";
import { Raw } from "telegram/events/index.js";
import { UpdateConnectionState } from "telegram/network/index.js";
import { allChats } from "./chats.js";
import { parseChannelInput } from "./helpers.js";
import { isSessionLost, withRetry } from "./retry.js";

// ==================== WHAT PEOPLE TYPE ====================

export function parseCredentials(apiId, apiHash) {
  const id = String(apiId ?? "").trim(), hash = String(apiHash ?? "").trim().toLowerCase();
  if (!id || !hash) throw new Error("Enter your API ID and API hash.");
  if (!/^\d{1,10}$/.test(id)) throw new Error("The API ID is a number. The long code belongs in the API hash field.");
  if (!/^[0-9a-f]{32}$/.test(hash)) throw new Error("The API hash has 32 characters: digits and the letters a to f.");
  return { apiId: Number(id), apiHash: hash };
}

export function parsePhone(input) {
  const digits = String(input ?? "").replace(/\D/g, "").replace(/^00/, "");
  if (digits.length < 7) throw new Error("Enter your phone number with the country code, for example +91 98765 43210.");
  return `+${digits}`;
}

// ==================== WHAT STAYS IN THE BROWSER ====================

const KEYS = { session: "tgDriveSession", type: "tgDriveSessionType", channel: "tgDriveChannelId", access: "tgDriveChannelAccess" };
const OLD_KEYS = ["tgDriveBotToken"]; // stored by earlier versions; a bot's session doesn't need its token
const INDEX_COPIES = "tgDriveIndex:";

export function readCredentials(storage, env = {}) {
  const { VITE_TELEGRAM_API_ID: builtInId, VITE_TELEGRAM_API_HASH: builtInHash } = env;
  if (builtInId && builtInHash) return { apiId: Number(builtInId), apiHash: builtInHash, isBuiltIn: true };
  return { apiId: Number(storage.getItem("tgDriveApiId")) || null, apiHash: storage.getItem("tgDriveApiHash"), isBuiltIn: false };
}

export function saveCredentials(storage, { apiId, apiHash }) {
  storage.setItem("tgDriveApiId", String(apiId));
  storage.setItem("tgDriveApiHash", apiHash);
}

export function loadLogin(storage) {
  const session = storage.getItem(KEYS.session);
  if (!session) return null;
  return {
    session,
    isBot: storage.getItem(KEYS.type) === "bot",
    channel: storage.getItem(KEYS.channel) || null,
    access: storage.getItem(KEYS.access) || null,
  };
}

export function saveLogin(storage, { session, isBot, channel, access }) {
  const values = { session, type: isBot ? "bot" : "user", channel, access };
  for (const [name, key] of Object.entries(KEYS)) {
    if (values[name]) storage.setItem(key, values[name]);
    else storage.removeItem(key);
  }
  for (const key of OLD_KEYS) storage.removeItem(key);
}

/** Removes everything that belongs to the account. The API ID and hash stay for the next login. */
export function forgetLogin(storage) {
  const all = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  const copies = all.filter((key) => key.startsWith(INDEX_COPIES));
  for (const key of [...Object.values(KEYS), ...OLD_KEYS, ...copies]) storage.removeItem(key);
}

// ==================== CONNECTION ====================

/** GramJS waits forever for answers while the connection is down, so every step gets a time limit. */
function withinTime(promise, ms) {
  if (!ms) return promise;
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("The connection to Telegram timed out.")), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** Opens the connection for a new login. */
export const reach = (client, { timeout = 20_000 } = {}) => withinTime(client.connect(), timeout);

/**
 * Connects and returns the account. Without a `timeout` this waits until there is a connection.
 * An ended session gives an error that `isSessionLost` recognises.
 */
export async function connect(client, { timeout } = {}) {
  const me = await withinTime((async () => {
    await client.connect();
    return withRetry(() => client.getMe());
  })(), timeout);
  return {
    id: me.id.toString(),
    name: [me.firstName, me.lastName].filter(Boolean).join(" ") || "Telegram user",
    phone: me.phone ? `+${me.phone}` : me.username ? `@${me.username}` : "",
    isBot: Boolean(me.bot),
    isPremium: Boolean(me.premium),
  };
}

const STATES = { [UpdateConnectionState.connected]: "online", [UpdateConnectionState.disconnected]: "offline", [UpdateConnectionState.broken]: "expired" };

/**
 * Tells when the connection breaks and comes back. "expired" means that Telegram doesn't know this login any more, and
 * is the last thing it tells. GramJS reports nothing before `connect` has resolved.
 * @param {(state: "online" | "offline" | "expired") => void} onChange
 */
export function watchConnection(client, onChange) {
  let isExpired = false, isAsking = false;
  const tell = (state) => {
    if (isExpired) return;
    isExpired = state === "expired";
    onChange(state);
  };
  client.addEventHandler(({ state }) => tell(STATES[state]), new Raw({ types: [UpdateConnectionState] }));

  // GramJS is silent about a login that was ended on another device: only the requests fail from then on. A data centre
  // that just has files can refuse one as well, so a request to the main one has the last word.
  const invoke = client.invoke.bind(client);
  const ask = async () => {
    isAsking = true;
    await invoke(new Api.users.GetUsers({ id: [new Api.InputUserSelf()] })).catch((error) => { if (isSessionLost(error)) tell("expired"); });
    isAsking = false;
  };
  client.invoke = async (...request) => {
    try {
      return await invoke(...request);
    } catch (error) {
      if (isSessionLost(error) && !isExpired && !isAsking) ask();
      throw error;
    }
  };
}

/** Ends the session at Telegram as well: a copy of it would otherwise keep working. */
export async function signOut(client, { timeout = 5000 } = {}) {
  await withinTime(client.invoke(new Api.auth.LogOut()), timeout).catch(() => {});
  await client.destroy().catch(() => {});
}

// ==================== LOGIN ====================

const WAYS = {
  "auth.SentCodeTypeApp": () => "We sent a code to your Telegram app. Look for the chat named Telegram.",
  "auth.SentCodeTypeEmailCode": (type) => `We sent a code to ${type.emailPattern}.`,
  "auth.SentCodeTypeCall": () => "Telegram is calling you to tell you the code.",
  "auth.SentCodeTypeFragmentSms": () => "Your code is waiting on fragment.com, where you got this number.",
  "auth.SentCodeTypeSmsWord": () => "We sent a word by SMS. Enter it as the code.",
  "auth.SentCodeTypeSmsPhrase": () => "We sent a phrase by SMS. Enter it as the code.",
  "auth.SentCodeTypeMissedCall": (type) => `Telegram is calling you from ${type.prefix}… The last ${type.length} digits of that number are the code.`,
};

export class PhoneLogin {
  #client; #credentials; #timeout;
  #phone = ""; #hash = ""; #isEmail = false; #isText = false;

  constructor(client, credentials, { timeout = 30_000 } = {}) {
    this.#client = client;
    this.#credentials = credentials;
    this.#timeout = timeout;
  }

  #ask(request) { return withinTime(this.#client.invoke(request), this.#timeout); }

  /** Asks Telegram for a login code. Returns { text, length, canResend, isText }. */
  async sendCode(phone) {
    this.#phone = phone;
    const request = () => this.#ask(new Api.auth.SendCode({ phoneNumber: phone, ...this.#credentials, settings: new Api.CodeSettings({}) }));
    return this.#sent(await request().catch((error) => {
      if (error?.errorMessage === "AUTH_RESTART") return request();
      throw error;
    }));
  }

  /** Has the code sent another way, for example by SMS instead of the app. */
  async resend() {
    return this.#sent(await this.#ask(new Api.auth.ResendCode({ phoneNumber: this.#phone, phoneCodeHash: this.#hash })));
  }

  #sent({ type, phoneCodeHash, nextType }) {
    const way = type.className;
    if (way === "auth.SentCodeTypeSetUpEmailRequired") {
      throw new Error("Telegram wants you to add an e-mail address for logins first. Log in once with the Telegram app, then come back.");
    }
    this.#hash = phoneCodeHash;
    this.#isEmail = way === "auth.SentCodeTypeEmailCode";
    this.#isText = way === "auth.SentCodeTypeSmsWord" || way === "auth.SentCodeTypeSmsPhrase";
    return {
      text: (WAYS[way] || (() => "We sent a code by SMS."))(type),
      length: type.length || null,
      canResend: Boolean(nextType),
      isText: this.#isText,
    };
  }

  /** Returns { needsPassword, hint }. */
  async submitCode(input) {
    const code = this.#isText ? input.trim() : input.replace(/\s/g, "");
    const answer = this.#isEmail ? { emailVerification: new Api.EmailVerificationCode({ code }) } : { phoneCode: code };
    try {
      const result = await this.#ask(new Api.auth.SignIn({ phoneNumber: this.#phone, phoneCodeHash: this.#hash, ...answer }));
      if (result.className === "auth.AuthorizationSignUpRequired") {
        throw Object.assign(new Error("There is no account with this number."), { errorMessage: "PHONE_NUMBER_UNOCCUPIED" });
      }
      return { needsPassword: false };
    } catch (error) {
      if (error?.errorMessage !== "SESSION_PASSWORD_NEEDED") throw error;
      const { hint = "" } = await this.#ask(new Api.account.GetPassword());
      return { needsPassword: true, hint };
    }
  }

  async submitPassword(password) {
    const challenge = await this.#ask(new Api.account.GetPassword());
    await this.#ask(new Api.auth.CheckPassword({ password: await computeCheck(challenge, password) }));
  }
}

export async function signInBot(client, credentials, token, { timeout = 30_000 } = {}) {
  const botAuthToken = token.trim();
  if (!/^\d+:[\w-]{30,}$/.test(botAuthToken)) throw new Error("This isn't a bot token. Copy it from @BotFather; it looks like 123456789:AAE…");
  await withinTime(client.invoke(new Api.auth.ImportBotAuthorization({ ...credentials, botAuthToken })), timeout);
}

// ==================== STORAGE CHAT ====================

const long = (value) => helpers.returnBigInt(value);

async function channelByAccess(client, id, access) {
  const { chats } = await withRetry(() => client.invoke(new Api.channels.GetChannels({
    id: [new Api.InputChannel({ channelId: long(id), accessHash: long(access) })],
  })));
  return chats[0];
}

const isRefusal = (error) => Boolean(error?.errorMessage) && Math.abs(error.code) < 500;
const orNothing = (error) => { if (isRefusal(error)) return null; throw error; };

/** The chat behind "-100…", "-…" or a username. Null if this account can't see it. */
async function findChat(client, key, { access, isBot }) {
  const [, group] = /^-(\d+)$/.exec(key) || [];
  if (!group) {
    const answer = await withRetry(() => client.invoke(new Api.contacts.ResolveUsername({ username: key }))).catch(orNothing);
    if (!answer) throw new Error(`There is no channel with the name @${key}.`);
    if (answer.peer.className === "PeerUser") throw new Error(`@${key} belongs to a person or a bot. Files can only be stored in a channel or group.`);
    return answer.chats[0];
  }
  const [, channel] = /^-100(\d{9,})$/.exec(key) || [];
  if (!channel) {
    const answer = await withRetry(() => client.invoke(new Api.messages.GetChats({ id: [long(group)] }))).catch(orNothing);
    return answer?.chats[0] ?? null;
  }
  if (isBot) return channelByAccess(client, channel, 0).catch(orNothing);
  const known = access && await channelByAccess(client, channel, access).catch(orNothing);
  if (known) return known;
  // Telegram gives a channel out by number only to accounts that have its access code. The chat list has it.
  for await (const { id, entity } of allChats(client)) if (id === key) return entity;
  return null;
}

const forbidsFiles = (rights) => Boolean(rights && (rights.sendMessages || rights.sendMedia || rights.sendDocs));

function rightsIn(chat) {
  const { creator, adminRights: admin } = chat;
  if (creator) return { canPost: true, canManage: true };
  if (chat.broadcast) return { canPost: Boolean(admin?.postMessages), canManage: Boolean(admin?.editMessages && admin?.deleteMessages) };
  const isMember = !chat.left && !chat.deactivated;
  return {
    canPost: isMember && (Boolean(admin) || !(forbidsFiles(chat.bannedRights) || forbidsFiles(chat.defaultBannedRights))),
    canManage: Boolean(admin?.deleteMessages && admin?.pinMessages),
  };
}

/**
 * Finds the chat that holds the files.
 * @param {object} options
 * @param {string|null} options.channel what the user entered, or the remembered "-100…"; empty for Saved Messages
 * @param {string|null} [options.access] the remembered access code, which saves a search
 * @param {boolean} [options.isBot]
 * @returns {Promise<{ peer, chat: string, title: string, access: string|null, canPost: boolean, warnings: string[] }>}
 */
export async function openStorage(client, { channel, access = null, isBot = false }) {
  const key = parseChannelInput(channel);
  if (!key) {
    if (isBot) throw new Error("A bot needs a channel to store files in. Enter the channel's ID or @username.");
    return { peer: "me", chat: "me", title: "Saved Messages", access: null, canPost: true, warnings: [] };
  }
  const peer = await findChat(client, key, { access, isBot });
  if (!peer) {
    throw new Error(isBot
      ? "The bot can't open this channel. Check the ID and add the bot to the channel as an administrator."
      : "This account can't find the channel. Check the ID and make sure you are a member of it.");
  }
  const { canPost, canManage } = rightsIn(peer);
  const warnings = [];
  if (peer.username) warnings.push(`@${peer.username} is a public channel: everyone can see the files you store there.`);
  if (!canPost) {
    warnings.push(`You can only look at the files in “${peer.title}”. To add or change something, you need the right to post there.`);
  } else if (!canManage) {
    warnings.push("Without the right to edit and delete messages in this channel, some files can't be deleted.");
  }
  const isBasicGroup = peer.className === "Chat";
  return {
    peer, chat: `${isBasicGroup ? "-" : "-100"}${peer.id}`, title: peer.title, access: peer.accessHash?.toString() ?? null, canPost, warnings,
  };
}

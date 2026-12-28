// Creates the connection to Telegram. The demo and the tests replace this file with an offline one.
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { speedUpConnection } from "./ciphers.js";

speedUpConnection();

/** @param {string} [session] a saved login; empty for a new one */
export function createClient({ apiId, apiHash }, session = "") {
  // GramJS stops for good after `connectionRetries` failed attempts, and every request then waits forever.
  return new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: Infinity, useWSS: true });
}

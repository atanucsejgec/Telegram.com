// What to do when Telegram or the network says no: wait, try again, or explain.
import { fmtDuration } from "./helpers.js";

const SESSION_LOST = new Set([
  "AUTH_KEY_UNREGISTERED", "AUTH_KEY_INVALID", "AUTH_KEY_DUPLICATED",
  "SESSION_REVOKED", "SESSION_EXPIRED", "USER_DEACTIVATED", "USER_DEACTIVATED_BAN",
]);

/** True only when the saved login itself is dead. Being offline must never log anyone out. */
export const isSessionLost = (error) => SESSION_LOST.has(error?.errorMessage);

/**
 * Seconds Telegram asks to wait, or null if this is another kind of error.
 * GramJS turns "FLOOD_WAIT_97" into errorMessage "FLOOD" and puts the 97 in `seconds`.
 */
export function floodSeconds(error) {
  if (typeof error?.seconds === "number") return error.seconds;
  const match = /(?:FLOOD_WAIT|FLOOD_PREMIUM_WAIT|SLOWMODE_WAIT)_(\d+)/.exec(error?.errorMessage || error?.message || "");
  return match ? Number(match[1]) : null;
}

/** Worth trying again: connection problems and server faults, but not refusals or our own bugs. */
export function isTransient(error) {
  if (error?.errorMessage) return Math.abs(error.code) >= 500;
  const isBug = error instanceof TypeError || error instanceof ReferenceError || error instanceof SyntaxError || error instanceof RangeError;
  return error?.name !== "AbortError" && !isBug;
}

/** Resolves after `ms`. Rejects at once when `signal` is aborted. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Runs `fn` until it succeeds. Waits that Telegram asks for don't count as attempts.
 * @param {object} [options]
 * @param {number} [options.attempts] tries for connection and server problems
 * @param {number} [options.maxWait] longest flood wait in seconds that is still waited for
 * @param {AbortSignal} [options.signal]
 * @param {(seconds: number) => void} [options.onWait] called before a flood wait
 */
export async function withRetry(fn, { attempts = 4, maxWait = 900, signal, onWait, sleep: pause = sleep } = {}) {
  let failures = 0;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await fn();
    } catch (error) {
      const wait = floodSeconds(error);
      if (wait !== null) {
        if (wait > maxWait) throw error;
        onWait?.(wait);
        await pause((wait + 1) * 1000, signal);
        continue;
      }
      if (!isTransient(error) || ++failures >= attempts) throw error;
      await pause(2 ** (failures - 1) * 1000, signal);
    }
  }
}

const EXPLANATIONS = {
  PHONE_NUMBER_INVALID: "This phone number isn't valid. Include the country code.",
  PHONE_NUMBER_BANNED: "Telegram has banned this phone number.",
  PHONE_NUMBER_UNOCCUPIED: "There is no Telegram account with this number. Sign up in the Telegram app first.",
  PHONE_CODE_INVALID: "That code isn't right. Check it and try again.",
  PHONE_CODE_EMPTY: "Enter the code Telegram sent you.",
  PHONE_CODE_EXPIRED: "This code has expired. Request a new one.",
  PHONE_PASSWORD_FLOOD: "Too many wrong passwords. Try again later.",
  PHONE_NUMBER_FLOOD: "Too many codes were requested for this number. Try again later.",
  PASSWORD_HASH_INVALID: "That isn't your 2-step verification password. Try again.",
  API_ID_INVALID: "The API ID and API hash don't match. Copy both again from my.telegram.org.",
  API_ID_PUBLISHED_FLOOD: "Telegram has blocked this API ID because it was made public. Create your own at my.telegram.org.",
  ACCESS_TOKEN_INVALID: "The bot token isn't valid. Copy it again from @BotFather.",
  ACCESS_TOKEN_EXPIRED: "This bot token was revoked. Get the new one from @BotFather.",
  CHANNEL_INVALID: "This account can't open the storage channel. Check the channel and your membership.",
  CHANNEL_PRIVATE: "This account no longer has access to the storage channel.",
  CHAT_ADMIN_REQUIRED: "This needs admin rights in the storage channel.",
  CHAT_WRITE_FORBIDDEN: "This account can't post in the storage channel. Make it an admin with posting rights.",
  CHAT_SEND_DOCS_FORBIDDEN: "Sending files isn't allowed in this chat.",
  MESSAGE_DELETE_FORBIDDEN: "Telegram doesn't let this account delete that message.",
  FILE_PARTS_INVALID: "Telegram refused the file. It may be too large for this account.",
  MEDIA_EMPTY: "Telegram refused the file.",
};
const CONNECTION_PROBLEM = /websocket|connect|network|failed to fetch|timed? ?out|unsuccessful/i;

/** A sentence for people. Codes without a sentence of their own are shown as they are. */
export function explainError(error) {
  if (isSessionLost(error)) return "This session has ended. Log in again.";
  const wait = floodSeconds(error);
  if (wait !== null) return `Telegram asks to wait ${fmtDuration(wait)} before trying again.`;
  const code = error?.errorMessage;
  if (code) return EXPLANATIONS[code] || (isTransient(error) ? "Telegram has a temporary problem. Try again in a moment." : `Telegram refused this (${code}).`);
  if (error?.name === "NotReadableError" || error?.name === "NotFoundError") return "The file was moved, changed or deleted while it was being read.";
  const message = typeof error === "string" ? error : error?.message;
  if (!message) return "Something went wrong. Try again.";
  return CONNECTION_PROBLEM.test(message) ? "The connection to Telegram was lost. Check your internet connection and try again." : message;
}

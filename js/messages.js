// Looking up and deleting messages of one chat by their numbers.
import { floodSeconds, isTransient, withRetry } from "./retry.js";

const BATCH = 100; // the most Telegram takes in one request

function* batches(ids) {
  for (let i = 0; i < ids.length; i += BATCH) yield ids.slice(i, i + BATCH);
}

/** Which of these messages the chat holds: Map of number -> message. */
export async function existingMessages(client, peer, ids, options) {
  const found = new Map();
  for (const batch of batches([...new Set(ids)])) {
    const messages = await withRetry(() => client.getMessages(peer, { ids: batch }), options);
    for (const message of messages) if (message) found.set(message.id, message);
  }
  return found;
}

/**
 * Deletes messages for everyone.
 * Telegram deletes private messages by number alone, whatever chat they are in, so only numbers
 * that were seen in this chat are sent. Messages that are already gone count as deleted.
 * @param {(message) => boolean} [options.only] leaves the other messages alone; the rest are options of withRetry
 * @returns {Promise<{ failed: Map<number, Error> }>} the messages that are still there, and why
 */
export async function deleteMessages(client, peer, ids, { only = () => true, ...options } = {}) {
  const failed = new Map();
  let halted = null; // no connection, or a wait that is too long: trying the rest would be pointless

  const remove = async (batch) => {
    if (halted) return batch.forEach((id) => failed.set(id, halted));
    let answer;
    try {
      [answer] = await withRetry(() => client.deleteMessages(peer, batch, { revoke: true }), options);
    } catch (error) {
      const refused = !isTransient(error) && floodSeconds(error) === null;
      if (!refused) halted = error;
      if (refused && batch.length > 1) {
        // One message that may not be deleted makes Telegram refuse the whole request.
        const middle = Math.ceil(batch.length / 2);
        await remove(batch.slice(0, middle));
        await remove(batch.slice(middle));
      } else {
        batch.forEach((id) => failed.set(id, error));
      }
      return;
    }
    if (answer.ptsCount < batch.length) {
      const left = await existingMessages(client, peer, batch, options);
      for (const id of left.keys()) failed.set(id, new Error("Telegram kept this message."));
    }
  };

  const present = [...(await existingMessages(client, peer, ids, options)).values()].filter(only);
  for (const batch of batches(present.map((m) => m.id))) await remove(batch);
  return { failed };
}

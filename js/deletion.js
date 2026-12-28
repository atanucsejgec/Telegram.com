// Deleting files for good: first the messages in Telegram, then the entries in the drive.
// An entry stays as long as its message does, so that nothing gets lost out of sight.
import { isIndexMessage } from "./drive-store.js";
import { pathOf, planDeletion, removeItems, trashContents } from "./drive-model.js";
import { deleteMessages } from "./messages.js";
import { explainError } from "./retry.js";

const reasonFor = (error, isBot) => (isBot && error.errorMessage === "MESSAGE_DELETE_FORBIDDEN"
  ? "Bots can't delete messages that are older than 48 hours. Delete it in the Telegram app, or log in with your phone number."
  : explainError(error));

/**
 * Deletes items of the trash. Whatever was restored in the meantime, here or on another device, stays.
 * @param {{ store: import("./drive-store.js").DriveStore, client, peer, isBot: boolean }} context
 * @returns {Promise<{ deleted: number, failed: { name: string, reason: string }[] }>}
 */
export async function deleteForever({ store, client, peer, isBot }, ids, options) {
  await store.refresh();
  const { files, folders } = trashContents(store.data);
  const inTrash = new Set([...files, ...folders].map((item) => item.id));
  const plan = planDeletion(store.data, ids.filter((id) => inTrash.has(id)));
  const { failed } = await deleteMessages(client, peer, plan.messageIds, options);

  const kept = store.update((data) => {
    const doomed = new Set(plan.fileIds);
    const left = data.files.filter((file) => doomed.has(file.id) && failed.has(file.messageId));
    const leftIds = new Set(left.map((file) => file.id));
    const needed = new Set(left.flatMap((file) => pathOf(data, file.folderId)).map((folder) => folder.id));
    removeItems(data, {
      fileIds: plan.fileIds.filter((id) => !leftIds.has(id)),
      folderIds: plan.folderIds.filter((id) => !needed.has(id)),
    });
    return left;
  });
  await store.flush();
  return {
    deleted: plan.fileIds.length - kept.length,
    failed: kept.map((file) => ({ name: file.name, reason: reasonFor(failed.get(file.messageId), isBot) })),
  };
}

/**
 * Deletes messages of the storage chat, and all entries of the drive that belong to them.
 * @param {{ messageId: number, name: string }[]} files
 * @returns {Promise<{ deletedIds: number[], failed: { name: string, reason: string }[] }>}
 */
export async function deleteFromTelegram({ store, client, peer, isBot }, files, options) {
  const { failed } = await deleteMessages(client, peer, files.map((f) => f.messageId), { ...options, only: (message) => !isIndexMessage(message) });
  const deletedIds = files.map((f) => f.messageId).filter((id) => !failed.has(id));
  const gone = new Set(deletedIds);
  if (store.data.files.some((f) => gone.has(f.messageId))) {
    store.update((data) => removeItems(data, { fileIds: data.files.filter((f) => gone.has(f.messageId)).map((f) => f.id), folderIds: [] }));
    await store.flush();
  }
  return {
    deletedIds,
    failed: files.filter((f) => failed.has(f.messageId)).map((f) => ({ name: f.name, reason: reasonFor(failed.get(f.messageId), isBot) })),
  };
}

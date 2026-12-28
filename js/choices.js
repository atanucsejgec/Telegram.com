// What can be done with files and folders. The menu and the bar for selected items both ask here,
// so that they never offer something that doesn't apply.

const CHOICES = {
  open: ["Open", "eye", "Enter"],
  openFolder: ["Open", "folder", "Enter"],
  locate: ["Show in its folder", "folder-line"],
  download: ["Download", "download"],
  import: ["Add to My Drive", "import"],
  send: ["Send to a chat", "telegram"],
  copyLink: ["Copy drive link", "link"],
  copyMessageLink: ["Copy Telegram link", "telegram"],
  rename: ["Rename", "rename", "F2"],
  colour: ["Change colour", "folder"],
  move: ["Move to…", "move"],
  duplicate: ["Make a copy", "copy"],
  star: ["Add star", "starred"],
  unstar: ["Remove star", "starred-on"],
  details: ["Details", "info"],
  trash: ["Move to trash", "trash", "Del"],
  restore: ["Restore", "retry"],
  deleteForever: ["Delete for good", "trash", "Del"],
  deleteFromTelegram: ["Delete from Telegram", "trash", "Del"],
};
const DANGEROUS = new Set(["deleteForever", "deleteFromTelegram"]);

const isFolder = (item) => !("messageId" in item);

/**
 * @param {object[]} items files and folders of the drive, or files of Drive All Files (`isRemote`)
 * @param {object} context
 * @param {boolean} context.isBot
 * @param {boolean} context.canPost
 * @param {boolean} context.hasMessageLinks
 * @param {boolean} [context.isAcross] the screen shows items of many folders
 * @returns {("line" | { name: string, label: string, icon: string, keys?: string, isDangerous: boolean })[]}
 */
export function choicesFor(items, { isBot, canPost, hasMessageLinks, isAcross = false }) {
  if (!items.length) return [];
  const [first] = items, isOne = items.length === 1;
  const files = items.filter((item) => !isFolder(item)), onlyFiles = files.length === items.length;
  const oneFile = isOne && onlyFiles, oneFolder = isOne && !onlyFiles;
  const hasMessage = oneFile && Boolean(first.messageId);

  const groups = first.trashed ? [[canPost && "restore"], [canPost && "deleteForever"]]
    : first.isRemote ? [
      [oneFile && "open", "download", canPost && files.some((f) => !f.isListed) && "import"],
      [hasMessage && !isBot && "send", hasMessage && hasMessageLinks && "copyMessageLink"],
      [oneFile && "details"],
      [canPost && "deleteFromTelegram"],
    ] : [
      [isOne && "open", isOne && isAcross && "locate", "download"],
      [hasMessage && !isBot && "send", oneFile && "copyLink", hasMessage && hasMessageLinks && "copyMessageLink"],
      canPost && [isOne && "rename", oneFolder && "colour", "move", oneFile && "duplicate", onlyFiles && (files.every((f) => f.starred) ? "unstar" : "star")],
      [isOne && "details"],
      [canPost && "trash"],
    ];

  return groups.map((group) => (group || []).filter(Boolean)).filter((group) => group.length).flatMap((group, i) => [
    ...(i ? ["line"] : []),
    ...group.map((name) => {
      const [label, icon, keys] = CHOICES[name === "open" && oneFolder ? "openFolder" : name];
      return { name, label, icon, keys, isDangerous: DANGEROUS.has(name) };
    }),
  ]);
}

/** Address of a message for other people's Telegram apps. Null for chats that have no such addresses. */
export function messageLink({ chat, peer }, messageId) {
  if (!messageId) return null;
  if (peer?.username) return `https://t.me/${peer.username}/${messageId}`;
  const [, channel] = /^-100(\d{9,})$/.exec(chat) || [];
  return channel ? `https://t.me/c/${channel}/${messageId}` : null;
}

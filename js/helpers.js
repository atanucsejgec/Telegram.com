// Small pure functions shared by the drive and the messenger. No DOM, no network.

// ==================== TEXT ====================

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/**
 * Escapes text for HTML content and for quoted attribute values.
 * It does NOT make text safe inside an inline handler such as onclick="f('…')":
 * the browser decodes the entities before it runs the script. Use data-* attributes there.
 */
export function esc(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** "photo.final.jpg" -> ["photo.final", ".jpg"]. A leading dot belongs to the name. */
export function splitName(name) {
  const text = String(name ?? "");
  const dot = text.lastIndexOf(".");
  return dot > 0 ? [text.slice(0, dot), text.slice(dot)] : [text, ""];
}

/** Returns `name`, or "name (2).ext" and so on when it is taken. `taken` holds lower-case names and is updated. */
export function uniqueName(name, taken) {
  const [stem, ext] = splitName(name);
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/**
 * A name that every system accepts, for saving and for ZIP archives. Path separators go, and so do
 * invisible characters that can make "exe.png" look like "gnp.exe".
 */
export function safeFileName(name) {
  const clean = String(name ?? "")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_")
    .replace(/[. ]+$/, "")
    .trimStart();
  return clean || "_";
}

// ==================== NUMBERS AND DATES ====================

export function fmtBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.min(Math.max(Math.floor(Math.log2(n) / 10), 0), units.length - 1);
  return `${parseFloat((n / 1024 ** i).toFixed(1))} ${units[i]}`;
}

/** Whole calendar days from `date` to `now`. Rounding absorbs the 23 and 25 hour days of clock changes. */
export function calendarDaysAgo(date, now = new Date()) {
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((midnight(now) - midnight(date)) / 864e5);
}

export function fmtDate(value, now = new Date()) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const days = calendarDaysAgo(date, now);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return `${days}d ago`;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

/** The time of day, as this browser's language writes it. */
export const fmtTime = (date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Seconds as "42s", "3m 5s" or "2h 10m". Unknown durations give an empty string. */
export function fmtDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

// ==================== FILE TYPES ====================

// One table for everything that depends on the extension: [extensions, type, MIME type].
const KNOWN_FILES = [
  ["jpg jpeg jfif", "image", "image/jpeg"], ["png", "image", "image/png"], ["gif", "image", "image/gif"],
  ["webp", "image", "image/webp"], ["avif", "image", "image/avif"], ["svg", "image", "image/svg+xml"],
  ["bmp", "image", "image/bmp"], ["ico", "image", "image/x-icon"], ["tif tiff", "image", "image/tiff"],
  ["heic", "image", "image/heic"], ["heif", "image", "image/heif"],

  ["mp4 m4v", "video", "video/mp4"], ["webm", "video", "video/webm"], ["ogv", "video", "video/ogg"],
  ["mov", "video", "video/quicktime"], ["mkv", "video", "video/x-matroska"], ["avi", "video", "video/x-msvideo"],
  ["wmv", "video", "video/x-ms-wmv"], ["flv", "video", "video/x-flv"], ["3gp", "video", "video/3gpp"],
  ["mpg mpeg", "video", "video/mpeg"],

  ["mp3", "audio", "audio/mpeg"], ["wav", "audio", "audio/wav"], ["flac", "audio", "audio/flac"],
  ["aac", "audio", "audio/aac"], ["ogg oga", "audio", "audio/ogg"], ["m4a", "audio", "audio/mp4"],
  ["opus", "audio", "audio/opus"], ["wma", "audio", "audio/x-ms-wma"],

  ["pdf", "pdf", "application/pdf"],

  ["doc", "document", "application/msword"],
  ["docx", "document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xls", "document", "application/vnd.ms-excel"],
  ["xlsx", "document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["ppt", "document", "application/vnd.ms-powerpoint"],
  ["pptx", "document", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["odt", "document", "application/vnd.oasis.opendocument.text"],
  ["ods", "document", "application/vnd.oasis.opendocument.spreadsheet"],
  ["odp", "document", "application/vnd.oasis.opendocument.presentation"],
  ["rtf", "document", "application/rtf"], ["epub", "document", "application/epub+zip"],
  ["mobi azw3", "document", "application/x-mobipocket-ebook"],

  ["zip", "archive", "application/zip"], ["rar", "archive", "application/vnd.rar"],
  ["7z", "archive", "application/x-7z-compressed"], ["tar", "archive", "application/x-tar"],
  ["gz tgz", "archive", "application/gzip"], ["bz2", "archive", "application/x-bzip2"],
  ["xz", "archive", "application/x-xz"], ["zst", "archive", "application/zstd"],
  ["apk", "archive", "application/vnd.android.package-archive"],

  ["txt log cfg ini conf env toml gitignore properties", "text", "text/plain"], ["md markdown", "text", "text/markdown"],
  ["json", "text", "application/json"], ["csv", "text", "text/csv"], ["tsv", "text", "text/tab-separated-values"],
  ["js mjs cjs jsx", "text", "text/javascript"], ["ts tsx", "text", "text/typescript"], ["vue svelte", "text", "text/plain"],
  ["html htm", "text", "text/html"], ["css scss less", "text", "text/css"], ["xml", "text", "text/xml"],
  ["yml yaml", "text", "text/yaml"], ["sql", "text", "text/x-sql"], ["sh bash zsh bat ps1", "text", "text/x-shellscript"],
  ["py", "text", "text/x-python"], ["java", "text", "text/x-java"], ["c h", "text", "text/x-c"], ["cpp hpp cc", "text", "text/x-c++"],
  ["cs", "text", "text/x-csharp"], ["go", "text", "text/x-go"], ["rb", "text", "text/x-ruby"], ["php", "text", "text/x-php"],
  ["rs", "text", "text/x-rust"], ["kt", "text", "text/x-kotlin"], ["swift", "text", "text/x-swift"],
  ["dart", "text", "text/x-dart"], ["r", "text", "text/x-r"], ["lua", "text", "text/x-lua"],
  ["srt vtt", "text", "text/plain"],
];
const BY_EXTENSION = new Map(KNOWN_FILES.flatMap(([exts, type, mime]) => exts.split(" ").map((ext) => [ext, { type, mime }])));
const TEXT_NAMES = new Set(["dockerfile", "makefile", "license", "readme", "changelog", "procfile", "gemfile", "jenkinsfile"]);

function lookup(name) {
  const text = String(name ?? "").toLowerCase();
  const dot = text.lastIndexOf(".");
  if (dot === -1) return TEXT_NAMES.has(text) ? { type: "text", mime: "text/plain" } : undefined;
  return BY_EXTENSION.get(text.slice(dot + 1));
}

// Systems report ".ts" as an MPEG transport stream, but in a drive it is nearly always TypeScript.
const isMislabelled = (mime, known) => mime === "video/mp2t" && known?.type === "text";

export function guessMime(name, given) {
  const mime = (given || "").toLowerCase();
  const known = lookup(name);
  if (mime && mime !== "application/octet-stream" && !isMislabelled(mime, known)) return mime;
  return known?.mime || "application/octet-stream";
}

/** "video/mp4" -> "mp4", for files that come without a name. */
export const extensionFor = (mimeType) => KNOWN_FILES.find(([, , mime]) => mime === mimeType)?.[0].split(" ")[0] || "bin";

/** One of: image, video, audio, pdf, document, archive, text, file. */
export function fileType(mimeType, name) {
  const mime = (mimeType || "").toLowerCase();
  const known = lookup(name);
  if (!isMislabelled(mime, known)) {
    const major = mime.split("/")[0];
    if (major === "image" || major === "video" || major === "audio") return major;
  }
  if (mime === "application/pdf" || mime === "application/x-pdf") return "pdf";
  // Before archives and text: "epub+zip" and "opendocument.text" would match those too.
  if (/officedocument|opendocument|msword|ms-excel|ms-powerpoint|ms-word|epub|rtf|mobipocket/.test(mime)) return "document";
  if (/zip|rar\b|7z|x-tar|compressed|archive|x-xz|zstd/.test(mime)) return "archive";
  if (mime.startsWith("text/") || /json|javascript|typescript|xml|yaml|x-sh\b|sql/.test(mime)) return "text";
  return known?.type || "file";
}

// ==================== TELEGRAM LINKS ====================

const TG_HOSTS = new Set(["t.me", "www.t.me", "telegram.me", "telegram.dog"]);
const TG_USERNAME = /^[a-z]\w{3,31}$/i;
// First path segments that are Telegram features and never a chat.
const TG_RESERVED = new Set(["joinchat", "share", "addstickers", "addemoji", "addtheme", "addlist", "proxy", "socks", "setlanguage", "login", "confirmphone", "invoice", "giftcode", "boost", "contact"]);
const MAX_MESSAGE_ID = 2 ** 31 - 1;

/** Reads a link to a chat or a message. Returns null for anything else, including invite links. */
export function parseTgLink(link) {
  const text = String(link ?? "").trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!TG_HOSTS.has(url.hostname)) return null;

  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] === "s") parts.shift(); // t.me/s/… is the web preview of the same chat
  const [first, ...numbers] = parts;
  if (!first || numbers.some((n) => !/^\d+$/.test(n))) return null;

  const isPrivate = first.toLowerCase() === "c";
  const channelId = isPrivate ? numbers.shift() : undefined;
  if (isPrivate ? !channelId : !TG_USERNAME.test(first) || TG_RESERVED.has(first.toLowerCase())) return null;
  if (numbers.length > 2) return null;
  // In a forum the link is …/topic/message, so the message is always the last number.
  const msgId = numbers.length ? Number(numbers.at(-1)) : null;
  if (msgId !== null && (msgId < 1 || msgId > MAX_MESSAGE_ID)) return null;

  return isPrivate
    ? { isPrivate, channelId, peerKey: `-100${channelId}`, msgId }
    : { isPrivate, username: first, peerKey: first, msgId };
}

/** Cuts the punctuation that ends a sentence off a URL, but keeps brackets that belong to it. */
function trimUrl(url) {
  for (;;) {
    const last = url.at(-1);
    const unbalanced = last === ")" && url.split(")").length > url.split("(").length;
    if (!/[.,;:!?']/.test(last) && !unbalanced) return url;
    url = url.slice(0, -1);
  }
}

/** Message text as safe HTML, with links. Telegram message links carry data-tg-link for in-app opening. */
export function linkify(text) {
  const source = String(text ?? "");
  let html = "", end = 0;
  for (const match of source.matchAll(/https?:\/\/[^\s<>"]+/gi)) {
    const url = trimUrl(match[0]);
    const safe = esc(url);
    const inApp = parseTgLink(url) ? ` data-tg-link="${safe}"` : "";
    html += `${esc(source.slice(end, match.index))}<a href="${safe}"${inApp} target="_blank" rel="noopener noreferrer">${safe}</a>`;
    end = match.index + url.length;
  }
  return html + esc(source.slice(end));
}

/**
 * Turns what people paste as a storage channel into "-100…" or a username.
 * Returns null for empty input and throws an error with a clear message for anything unusable.
 */
export function parseChannelInput(input) {
  const text = String(input ?? "").trim();
  if (!text) return null;
  if (/^-\d+$/.test(text)) return text;
  // Channel ids have at most 12 digits, so 13 digits starting with 100 only lack the minus sign.
  if (/^100\d{10,}$/.test(text)) return `-${text}`;
  if (/^\d+$/.test(text)) return `-100${text}`;
  if (/(?:t|telegram)\.me\/(?:\+|joinchat\/)/i.test(text)) {
    throw new Error("An invite link can't be used here. Enter the channel's @username or its ID, which starts with -100.");
  }
  const link = parseTgLink(text);
  if (link) return link.peerKey;
  const username = text.replace(/^@/, "");
  if (TG_USERNAME.test(username)) return username;
  throw new Error("This doesn't look like a channel. Enter its @username or its ID, which starts with -100.");
}

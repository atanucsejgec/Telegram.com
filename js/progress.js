// Puts uploads and downloads into words. No DOM.
import { fmtBytes, fmtDuration } from "./helpers.js";

const files = (n) => `${n.toLocaleString("en-US")} ${n === 1 ? "file" : "files"}`;
const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

function titleOf(items) {
  const active = items.filter((item) => item.state === "running" || item.state === "waiting");
  const uploads = active.filter((item) => item.kind === "upload").length, downloads = active.length - uploads;
  if (uploads && downloads) return `${plural(uploads, "upload")}, ${plural(downloads, "download")}`;
  if (uploads) return `Uploading ${files(uploads)}`;
  if (downloads) return `Downloading ${files(downloads)}`;
  const count = (state) => items.filter((item) => item.state === state).length;
  if (count("paused")) return `${files(count("paused"))} paused`;
  if (count("failed")) return items.length === count("failed") ? `${files(items.length)} failed` : `${count("failed")} of ${files(items.length)} failed`;
  return `${files(items.length)} done`;
}

const loadedOf = ({ loaded, size }) => Math.min(loaded, size); // the size of a photo is only a guess

/**
 * All transfers as one: what to write above the list.
 * @param {import("./transfers.js").Transfer[]} items
 * @returns {{ title: string, fraction: number, secondsLeft: number|null }}
 */
export function overviewOf(items) {
  const counted = items.filter((item) => item.state !== "failed");
  const sum = (value) => counted.reduce((total, item) => total + value(item), 0);
  const size = sum((item) => item.size), loaded = sum(loadedOf), speed = sum((item) => (item.state === "running" ? item.speed : 0));
  const isDone = counted.length > 0 && counted.every((item) => item.state === "done");
  return { title: titleOf(items), fraction: isDone ? 1 : size ? loaded / size : 0, secondsLeft: speed > 0 ? (size - loaded) / speed : null };
}

/** One transfer in a line. */
export function statusOf(item) {
  const { kind, state, size, loaded, speed, secondsLeft, waitSeconds, error, note } = item;
  const amount = `${fmtBytes(loaded)} of ${fmtBytes(size)}`;
  if (state === "waiting") return `Waiting, ${fmtBytes(size)}`;
  if (state === "paused") return `Paused at ${amount}`;
  if (state === "failed") return error;
  if (state === "done") return note || `${kind === "upload" ? "In Telegram" : "Downloaded"}, ${fmtBytes(size)}`;
  if (waitSeconds) return `Telegram asks to wait ${fmtDuration(waitSeconds)}`;
  if (size && loaded >= size) return "Finishing…";
  return [amount, speed > 0 && `${fmtBytes(speed)}/s`, speed > 0 && secondsLeft !== null && `${fmtDuration(secondsLeft)} left`].filter(Boolean).join(", ");
}

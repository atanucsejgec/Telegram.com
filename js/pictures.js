// Makes small preview pictures of images and videos that this browser can show.

const QUALITIES = [0.8, 0.6, 0.4];
const MAX_BYTES = 200 * 1024;   // what Telegram accepts as a preview
const TIME_LIMIT = 5000;        // ms; some videos never answer

/** Waits for an event of an element, or for its error. */
const until = (element, event) => new Promise((resolve, reject) => {
  element.addEventListener(event, resolve, { once: true });
  element.addEventListener("error", () => reject(new Error("The browser can't show this file.")), { once: true });
});

async function openImage(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return { source: image, width: image.naturalWidth, height: image.naturalHeight };
}

/** The first moment is often black, so this takes one a little later. */
async function openVideo(url) {
  const video = document.createElement("video");
  Object.assign(video, { muted: true, playsInline: true, preload: "auto" });
  const loaded = until(video, "loadeddata");
  video.src = url;
  await loaded;
  const moved = until(video, "seeked");
  video.currentTime = Math.min(1, (video.duration || 0) / 4);
  await moved;
  return { source: video, width: video.videoWidth, height: video.videoHeight, close: () => { video.removeAttribute("src"); video.load(); } };
}

async function draw({ source, width, height }, max) {
  if (!width || !height) return null;
  const scale = Math.min(1, max / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff"; // JPEG has no transparency
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  for (const quality of QUALITIES) {
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, "image/jpeg", quality); });
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  return null;
}

/**
 * @param {Blob} file
 * @param {string} mimeType
 * @param {number} [max] pixels on the longer side
 * @returns {Promise<Blob|null>} a JPEG, or null if the browser can't show the file
 */
export async function makePicture(file, mimeType, max = 320) {
  const url = URL.createObjectURL(new Blob([file], { type: mimeType }));
  let opened, timer;
  try {
    opened = (mimeType.startsWith("video/") ? openVideo : openImage)(url);
    const limit = new Promise((resolve) => { timer = setTimeout(resolve, TIME_LIMIT); });
    const picture = await Promise.race([opened, limit]);
    return picture ? await draw(picture, max) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    opened.then((picture) => picture.close?.(), () => {});
    URL.revokeObjectURL(url);
  }
}

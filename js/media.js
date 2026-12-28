// Reads the file out of a Telegram message: what it is, and where it can be downloaded.
import { Api } from "telegram";
import { extensionFor, fileType, guessMime } from "./helpers.js";

const SHARP_ENOUGH = 240; // pixels on the longer side that a card needs

const longerSide = (picture) => Math.max(picture.w, picture.h);
const byteSize = (picture) => picture.size ?? Math.max(...picture.sizes);

/** The versions of a picture that can be downloaded, small ones first. Tiny inline previews are left out. */
const pictures = (sizes) => (sizes || [])
  .filter((s) => s.className === "PhotoSize" || s.className === "PhotoSizeProgressive")
  .sort((a, b) => longerSide(a) - longerSide(b));

const filesIn = (message) => {
  const document = message?.media?.document, photo = message?.media?.photo;
  return {
    document: document?.className === "Document" ? document : null,
    photo: photo?.className === "Photo" && pictures(photo.sizes).length ? photo : null,
  };
};

/** Name, size, type and so on of the file in a message, or null if there is none. */
export function mediaOf(message) {
  const { document, photo } = filesIn(message);
  const date = () => new Date(message.date * 1000).toISOString();
  if (photo) {
    const largest = pictures(photo.sizes).at(-1);
    return {
      name: `photo_${message.id}.jpg`, size: byteSize(largest), mimeType: "image/jpeg", type: "image",
      date: date(), isPhoto: true, width: largest.w, height: largest.h,
    };
  }
  if (!document) return null;

  const attribute = (name) => document.attributes.find((a) => a.className === name);
  const video = attribute("DocumentAttributeVideo"), audio = attribute("DocumentAttributeAudio");
  const image = attribute("DocumentAttributeImageSize");
  const kind = audio?.voice ? "voice" : video ? "video" : audio ? "audio" : "file";
  const name = attribute("DocumentAttributeFilename")?.fileName || `${kind}_${message.id}.${extensionFor(document.mimeType)}`;
  const mimeType = guessMime(name, document.mimeType);
  return {
    name, size: Number(document.size), mimeType, type: fileType(mimeType, name),
    date: date(), isPhoto: false, width: (video || image)?.w, height: (video || image)?.h, duration: (video || audio)?.duration,
  };
}

/** The smallest picture of a file that still looks sharp on a card, or null if Telegram has none. */
export function thumbOf(message) {
  const { document, photo } = filesIn(message);
  const all = pictures((photo?.sizes || document?.thumbs));
  return all.find((p) => longerSide(p) >= SHARP_ENOUGH) || all.at(-1) || null;
}

/** What upload.GetFile needs for the file of a message, or for its thumbnail. */
export function sourceOf(message, thumb = false) {
  const { document, photo } = filesIn(message);
  const file = document || photo;
  const picture = thumb ? thumbOf(message) : photo && pictures(photo.sizes).at(-1);
  if (!file || (thumb && !picture)) return null;
  const Location = photo ? Api.InputPhotoFileLocation : Api.InputDocumentFileLocation;
  return {
    size: picture ? byteSize(picture) : Number(document.size),
    isExact: !picture, // photo sizes are only announced
    dcId: file.dcId,
    location: new Location({ id: file.id, accessHash: file.accessHash, fileReference: file.fileReference, thumbSize: picture ? picture.type : "" }),
  };
}

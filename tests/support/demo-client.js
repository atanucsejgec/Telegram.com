// `npm run demo` uses this file instead of js/client.js. The app then talks to a small Telegram inside
// the page: nothing leaves the computer, and no account is needed. Log in with any phone number, the
// code 12345 and the password "demo". Everything survives a reload; "Log out" keeps the files.
import { FakeTelegram, createFakeClient } from "./fake-telegram.js";

const options = new URLSearchParams(location.search);

// ==================== CONTENT ====================

/** Bytes that are made when they are read, so that a film doesn't need any memory. */
class MadeUpBytes {
  constructor(size) { this.length = size; }
  subarray(start, end) { return new Uint8Array(Math.max(0, Math.min(end, this.length) - start)).fill(start >> 19 & 255); }
}

async function drawPicture(seed, width = 960, height = 640) {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d");
  const hue = (seed * 67) % 360;
  const sky = context.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, `hsl(${hue} 55% 72%)`);
  sky.addColorStop(1, `hsl(${(hue + 40) % 360} 60% 88%)`);
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  context.fillStyle = `hsl(${(hue + 30) % 360} 80% 94%)`;
  context.beginPath();
  context.arc(width * (0.2 + (seed % 5) * 0.14), height * 0.3, height * 0.09, 0, 7);
  context.fill();
  for (let layer = 0; layer < 4; layer++) {
    context.fillStyle = `hsl(${(hue + 170 + layer * 12) % 360} ${28 + layer * 6}% ${58 - layer * 13}%)`;
    context.beginPath();
    context.moveTo(0, height);
    for (let x = 0; x <= width; x += 16) {
      const y = height * (0.45 + layer * 0.13) + Math.sin(x / (90 + layer * 40) + seed * 3 + layer) * height * 0.07 + Math.sin(x / 37 + seed) * height * 0.02;
      context.lineTo(x, y);
    }
    context.lineTo(width, height);
    context.fill();
  }
  const encode = (target, quality) => new Promise((resolve) => { target.toBlob(async (blob) => resolve(new Uint8Array(await blob.arrayBuffer())), "image/jpeg", quality); });
  const small = Object.assign(document.createElement("canvas"), { width: 320, height: Math.round(320 * height / width) });
  small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
  return { bytes: await encode(canvas, 0.85), thumbs: [{ type: "m", w: small.width, h: small.height, bytes: await encode(small, 0.8) }] };
}

const MB = 1024 * 1024, DAY = 86400;
const TYPES = { pdf: "application/pdf", zip: "application/zip", mp4: "video/mp4", mkv: "video/x-matroska", mp3: "audio/mpeg", flac: "audio/flac", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", txt: "text/plain", md: "text/markdown", csv: "text/csv", js: "text/javascript", iso: "application/octet-stream", epub: "application/epub+zip", jpg: "image/jpeg" };
const NOTES = "Packing list\n============\n\n- passport, two copies\n- power adapter\n- rain jacket\n- the blue notebook\n\nTrains leave at 07:42 and 09:12. Seats are in coach B.\n";

// [path, size in MB or a text, days ago, starred]
const FILES = [
  ["Lisbon 2025/Alfama from above.jpg", "picture", 200, true], ["Lisbon 2025/Tram 28.jpg", "picture", 200], ["Lisbon 2025/Beach at dusk.jpg", "picture", 199],
  ["Lisbon 2025/Train to Sintra.mp4", 412, 198], ["Lisbon 2025/Tickets/Boarding pass.pdf", 0.3, 215], ["Lisbon 2025/Tickets/Museum.pdf", 0.6, 201],
  ["House/Lease 2026.pdf", 2.4, 40, true], ["House/Floor plan.pdf", 7.9, 300], ["House/Boiler manual.pdf", 18, 410], ["House/Insurance/Policy.pdf", 1.1, 90],
  ["Work/Q3 report.docx", 0.9, 12], ["Work/Budget 2026.xlsx", 0.4, 3], ["Work/Interview with Meera.mp3", 38, 25], ["Work/Site backup 2026-12-01.zip", 1310, 27],
  ["Workshop recording, day one, with questions from the audience and the long discussion at the end.mp4", 1874, 6],
  ["Sunrise over the ridge.jpg", "picture", 0], ["Garden in May.jpg", "picture", 1], ["Harbour.jpg", "picture", 4], ["Old bridge.jpg", "picture", 8],
  ["Mountain hut.jpg", "picture", 16], ["Field recording.flac", 212, 9], ["Packing list.txt", NOTES, 2, true], ["readme.md", "# Notes\n\nNothing here yet.\n", 33],
  ["contacts.csv", "name,city\nAna,Porto\nMeera,Pune\nJonas,Kiel\n", 61], ["linux-mint-22.iso", 2790, 120], ["The Salt Road.epub", 3.2, 75], ["render.js", "export const area = (w, h) => w * h;\n", 14], ["empty.txt", "", 5],
];
const COLORS = { "Lisbon 2025": "#ff9800", House: "#009688", Work: "#3f51b5", Tickets: "#ffab00", Insurance: "#8bc34a", Old: "#795548" };

async function fill(server) {
  const now = server.state.clock = Math.floor(Date.now() / 1000);
  const index = { files: [], folders: [{ id: "root", name: "My Drive", parentId: null, createdDate: new Date().toISOString(), color: "#0088cc" }] };
  const folderFor = (names) => names.reduce((parentId, name) => {
    const known = index.folders.find((f) => f.name === name && f.parentId === parentId);
    if (known) return known.id;
    const folder = { id: `d${index.folders.length}`, name, parentId, createdDate: new Date().toISOString(), color: COLORS[name] || "#ffab00" };
    index.folders.push(folder);
    return folder.id;
  }, "root");
  folderFor(["Old"]);

  const pictures = await Promise.all(FILES.map(([, content], i) => content === "picture" && drawPicture(i + 1)));
  for (const [i, [path, content, days, starred = false]] of FILES.entries()) {
    const parts = path.split("/"), name = parts.pop(), mimeType = TYPES[name.split(".").at(-1)];
    const date = now - days * DAY - 5000;
    const made = pictures[i] || { bytes: typeof content === "number" ? new MadeUpBytes(Math.round(content * MB)) : new TextEncoder().encode(content) };
    const size = made.bytes.length;
    const messageId = size ? server.addFile("me", { name, mimeType, caption: `🗂 TG-Drive | ${path}`, date, ...made }) : null;
    index.files.push({ id: `f${index.files.length}`, name, size, mimeType, folderId: folderFor(parts), messageId, chatId: "me", uploadDate: new Date(date * 1000).toISOString(), starred, trashed: false, type: "file" });
  }
  index.files.push({ ...index.files.at(-3), id: "gone", name: "Draft (old).txt", mimeType: "text/plain", size: 3, messageId: server.addFile("me", { name: "Draft (old).txt", mimeType: "text/plain", bytes: new TextEncoder().encode("old") }), trashed: true, trashedDate: new Date().toISOString() });
  server.addFile("me", { ...(await drawPicture(30)), photo: true, date: now - 3 * DAY });
  server.addFile("me", { name: "Voice memo.mp3", mimeType: "audio/mpeg", bytes: new MadeUpBytes(3 * MB), date: now - 2 * DAY });

  const ana = server.addUser({ id: 501, firstName: "Ana", lastName: "Duarte" }), jonas = server.addUser({ id: 502, firstName: "Jonas", lastName: "Petersen", username: "jonas_example" });
  const hikers = server.addChannel({ id: 1500000001, title: "Sunday hikers", creator: false, megagroup: true }), news = server.addChannel({ id: 1500000002, title: "Harbour news", username: "harbour_news_example", creator: false });
  for (let i = 60; i > 0; i--) server.addText(news, `Ferry update ${61 - i}: the ${i % 2 ? "morning" : "evening"} boat leaves on time.`, { date: now - i * 7000 });
  server.addText(ana, "Did you find the pictures from Lisbon?", { fromUserId: 501, date: now - 2 * DAY });
  server.addText(ana, "Yes, all of them. I'll send you the best ones.", { out: true, date: now - 2 * DAY + 300 });
  server.addFile(ana, { ...(await drawPicture(41)), photo: true, caption: "This one is my favourite", date: now - DAY, fromUserId: 501, groupedId: 9 });
  server.addFile(ana, { ...(await drawPicture(42)), photo: true, date: now - DAY, fromUserId: 501, groupedId: 9 });
  server.addText(ana, "The guide is here: https://t.me/harbour_news_example/12 and the map on https://example.com/map.", { fromUserId: 501, date: now - 4000 });
  server.addText(jonas, "Contract attached. Please check page 3 <before> you sign & send it back.", { fromUserId: 502, date: now - 9000 });
  server.addFile(jonas, { name: "Contract, final version.pdf", mimeType: "application/pdf", bytes: new MadeUpBytes(Math.round(1.6 * MB)), date: now - 8900, fromUserId: 502 });
  server.addText(hikers, "Meeting point is the north gate, 8:30.", { fromUserId: 501, date: now - 3 * DAY });
  server.addText(hikers, "I'll bring the map.", { fromUserId: 502, date: now - 3 * DAY + 60 });
  server.chat(ana).unread = 1;
  server.chat(news).unread = 14;

  server.addFile("me", { name: "filedb.json", mimeType: "application/json", caption: "#TelegramDriveDatabase\nThis message stores your Telegram Drive database. Do not delete it.", bytes: new TextEncoder().encode(JSON.stringify(index)) });
}

// ==================== KEEPING IT ====================

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("tg-drive-demo", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("state");
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const withStore = async (mode, action) => {
  const request = action((await database).transaction("state", mode).objectStore("state"));
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
};

const server = new FakeTelegram({ me: { firstName: "Demo", lastName: "Account", phone: "15550001111" } });

async function prepare() {
  const saved = options.has("fresh") ? null : await withStore("readonly", (store) => store.get("state"));
  for (const file of Object.values(saved?.files || {})) if (!(file.bytes instanceof Uint8Array)) file.bytes = new MadeUpBytes(file.bytes.length);
  if (saved) server.state = saved;
  else {
    if (!options.has("empty")) await fill(server);
    server.state.password = "demo";
    server.state.passwordHint = "it is demo";
  }
  let timer;
  server.onChange = () => {
    clearTimeout(timer);
    timer = setTimeout(() => withStore("readwrite", (store) => store.put(server.state, "state")), 200);
  };
  server.onChange();
  const slow = Number(options.get("slow")) || 1;
  server.latency = (name) => slow * (/^upload/.test(name) ? 90 : 60);
  server.offline = options.has("offline");
  window.demo = server; // for trying things out in the console
}

const ready = prepare();

export function createClient() {
  const client = createFakeClient(server), { connect } = client;
  client.connect = () => ready.then(connect);
  return client;
}

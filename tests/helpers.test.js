import test from "node:test";
import assert from "node:assert/strict";
import { esc, fmtBytes, fmtDate, fmtDuration, fileType, guessMime, splitName, uniqueName, parseTgLink, linkify, parseChannelInput } from "../js/helpers.js";

test("esc neutralises every character that can leave an attribute, a string or a tag", () => {
  assert.equal(esc(`<img src=x onerror="a('1')">&`), "&lt;img src=x onerror=&quot;a(&#39;1&#39;)&quot;&gt;&amp;");
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
  assert.equal(esc(0), "0");
});

test("fmtBytes handles zero, broken and very large values", () => {
  assert.equal(fmtBytes(0), "0 B");
  assert.equal(fmtBytes(undefined), "0 B");
  assert.equal(fmtBytes(-5), "0 B");
  assert.equal(fmtBytes(1023), "1023 B");
  assert.equal(fmtBytes(1536), "1.5 KB");
  assert.equal(fmtBytes(5 * 1024 ** 4), "5 TB");
  assert.equal(fmtBytes(3 * 1024 ** 5), "3 PB");
});

test("fmtDate compares calendar days, not 24-hour spans", () => {
  const now = new Date(2026, 11, 28, 9, 0);
  assert.equal(fmtDate(new Date(2026, 11, 28, 0, 5), now), "Today");
  assert.equal(fmtDate(new Date(2026, 11, 27, 23, 55), now), "Yesterday");
  assert.equal(fmtDate(new Date(2026, 11, 25, 12, 0), now), "3d ago");
  assert.equal(fmtDate(new Date(2026, 5, 1, 12, 0), now), "Jun 1");
  assert.equal(fmtDate(new Date(2024, 5, 1, 12, 0), now), "Jun 1, 2024");
  assert.equal(fmtDate("not a date", now), "");
  assert.equal(fmtDate("", now), "");
});

test("fmtDuration", () => {
  assert.equal(fmtDuration(0), "0s");
  assert.equal(fmtDuration(59.4), "59s");
  assert.equal(fmtDuration(61), "1m 1s");
  assert.equal(fmtDuration(3 * 3600 + 120), "3h 2m");
  assert.equal(fmtDuration(Infinity), "");
});

test("office files are documents, so the Documents view has something to show", () => {
  assert.equal(fileType("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "cv.docx"), "document");
  assert.equal(fileType("", "budget.XLSX"), "document");
  assert.equal(fileType("application/msword", "old.doc"), "document");
  assert.equal(fileType("application/vnd.ms-powerpoint", "talk.ppt"), "document");
  assert.equal(fileType("", "book.epub"), "document");
  assert.equal(fileType("", "notes.odt"), "document");
});

test("fileType recognises the other kinds by MIME type first and by extension second", () => {
  assert.equal(fileType("image/png", "x"), "image");
  assert.equal(fileType("video/mp4", "clip"), "video");
  assert.equal(fileType("audio/mpeg", "song"), "audio");
  assert.equal(fileType("application/pdf", "x"), "pdf");
  assert.equal(fileType("application/x-7z-compressed", "a.7z"), "archive");
  assert.equal(fileType("application/gzip", "a.tar.gz"), "archive");
  assert.equal(fileType("text/plain", "x"), "text");
  assert.equal(fileType("", "main.rs"), "text");
  assert.equal(fileType("", "Dockerfile"), "text");
  assert.equal(fileType("application/octet-stream", "movie.mkv"), "video");
  assert.equal(fileType("application/octet-stream", "blob"), "file");
  assert.equal(fileType(undefined, undefined), "file");
  // .ts is a MIME-level video type (MPEG transport stream) but nearly always TypeScript here
  assert.equal(fileType("video/mp2t", "index.ts"), "text");
});

test("guessMime fills in what the browser does not know", () => {
  assert.equal(guessMime("a.mkv", ""), "video/x-matroska");
  assert.equal(guessMime("a.png", "image/png"), "image/png");
  assert.equal(guessMime("a.unknownext", ""), "application/octet-stream");
  assert.equal(guessMime("a.unknownext", "application/x-thing"), "application/x-thing");
});

test("splitName and uniqueName", () => {
  assert.deepEqual(splitName("photo.final.jpg"), ["photo.final", ".jpg"]);
  assert.deepEqual(splitName(".gitignore"), [".gitignore", ""]);
  assert.deepEqual(splitName("README"), ["README", ""]);
  const taken = new Set(["a.txt", "a (2).txt"]);
  assert.equal(uniqueName("A.txt", taken), "A (3).txt");
  assert.equal(uniqueName("b.txt", taken), "b.txt");
  assert.ok(taken.has("b.txt"), "a name that was handed out is taken from then on");
});

test("parseTgLink reads public, private, topic and embedded links", () => {
  assert.deepEqual(parseTgLink("https://t.me/durov/43"), { isPrivate: false, username: "durov", peerKey: "durov", msgId: 43 });
  assert.deepEqual(parseTgLink("t.me/durov"), { isPrivate: false, username: "durov", peerKey: "durov", msgId: null });
  assert.deepEqual(parseTgLink("https://t.me/s/durov/43"), { isPrivate: false, username: "durov", peerKey: "durov", msgId: 43 });
  assert.deepEqual(parseTgLink("https://t.me/c/1234567890/42?single"), { isPrivate: true, channelId: "1234567890", peerKey: "-1001234567890", msgId: 42 });
  // the last number is the message; the one before it is the forum topic
  assert.equal(parseTgLink("https://t.me/c/1234567890/7/42").msgId, 42);
  assert.equal(parseTgLink("https://t.me/groupname/7/42").msgId, 42);
  for (const bad of ["https://t.me/+AbCdEf", "https://t.me/joinchat/AbCdEf", "https://t.me/share/url?url=x", "https://t.me/addstickers/Cats", "https://nott.me/durov/1", "https://t.me/ab", "hello", "", null]) {
    assert.equal(parseTgLink(bad), null, String(bad));
  }
});

test("linkify never lets message text become markup or script", () => {
  const attack = linkify(`https://t.me/x');alert(1);//`);
  assert.ok(!/onclick/i.test(attack));
  assert.ok(!attack.includes("'"), attack);
  assert.equal(linkify(`<b>hi</b>`), "&lt;b&gt;hi&lt;/b&gt;");
  assert.ok(linkify(`https://a.b/"onmouseover="x`).includes("&quot;onmouseover"));
});

test("linkify keeps query strings intact and leaves the full stop outside", () => {
  assert.equal(
    linkify("see https://example.com/?a=1&b=2."),
    `see <a href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">https://example.com/?a=1&amp;b=2</a>.`,
  );
  assert.equal(
    linkify("(https://en.wikipedia.org/wiki/Foo_(bar))"),
    `(<a href="https://en.wikipedia.org/wiki/Foo_(bar)" target="_blank" rel="noopener noreferrer">https://en.wikipedia.org/wiki/Foo_(bar)</a>)`,
  );
});

test("linkify marks Telegram message links for in-app opening", () => {
  assert.equal(linkify("https://t.me/durov/43"), `<a href="https://t.me/durov/43" data-tg-link="https://t.me/durov/43" target="_blank" rel="noopener noreferrer">https://t.me/durov/43</a>`);
});

test("parseChannelInput accepts what people paste", () => {
  assert.equal(parseChannelInput("  -1001234567890 "), "-1001234567890");
  assert.equal(parseChannelInput("1234567890"), "-1001234567890");
  assert.equal(parseChannelInput("https://t.me/c/1234567890/5"), "-1001234567890");
  assert.equal(parseChannelInput("@my_channel"), "my_channel");
  assert.equal(parseChannelInput("https://t.me/my_channel"), "my_channel");
  assert.equal(parseChannelInput("my_channel"), "my_channel");
  assert.equal(parseChannelInput(""), null);
  assert.equal(parseChannelInput("   "), null);
  assert.throws(() => parseChannelInput("https://t.me/+AbCdEfGh"), /invite link/i);
  assert.throws(() => parseChannelInput("not a channel!"), /channel/i);
});

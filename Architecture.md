# Telegram Drive: Architecture

Telegram Drive is a web page without a server of its own. The browser talks to Telegram directly, over WebSockets and with
Telegram's own protocol MTProto ([GramJS](https://gram.js.org/)). Files are messages in a chat, and the folders are a small
JSON file in the same chat.

```mermaid
flowchart LR
    subgraph Browser["Browser"]
        UI["Screens<br/>js/ui/"]
        Store["DriveStore<br/>list of files"]
        Jobs["Jobs, TransferQueue<br/>uploads, downloads, ZIP"]
        Chats["Chats<br/>messages, search"]
        Gram["GramJS"]
        SW["Service Worker<br/>public/sw.js"]
    end
    subgraph Telegram["Telegram"]
        Home["Storage chat:<br/>files and filedb.json"]
        Others["Other chats"]
    end
    UI --> Store & Jobs & Chats
    Store & Jobs & Chats --> Gram
    Jobs --> SW
    Gram <--> Home & Others
```

## 1. What is kept where

| What | Where |
|---|---|
| Your files | One message each, in Saved Messages or in a channel or group that you choose |
| Folders, names, stars, trash | `filedb.json`, a file in the same chat with the caption `#TelegramDriveDatabase` |
| Login (session), API ID and hash | `localStorage` of the browser |
| A copy of the list with changes that aren't in Telegram yet | `localStorage`, one per account and chat |
| Thumbnails | IndexedDB, `TG_Drive_Cache` |
| The app itself | Cache of the service worker, so that it starts without a connection |

## 2. The list of files (`js/drive-store.js`, `js/drive-model.js`)

```json
{
  "files": [{ "id": "…", "name": "a.pdf", "size": 1234, "mimeType": "application/pdf", "folderId": "root",
              "messageId": 42, "chatId": "me", "uploadDate": "…", "starred": false, "trashed": false, "type": "pdf" }],
  "folders": [{ "id": "root", "name": "My Drive", "parentId": null, "createdDate": "…", "color": "#0088cc" }],
  "supersedes": [40, 41]
}
```

- **Saving:** every change goes to the browser's own copy at once, and to Telegram a moment later. A save sends a new
  message and deletes the old one only when the new one has arrived. There is always at least one complete list.
- **Two devices or tabs:** before a save the store looks for a newer list. If there is one, both are merged against the last
  common state (`mergeIndexes`), so no side loses its changes. Tabs of one browser take turns with a Web Lock.
- **`supersedes`** names older lists whose content is already included. Older versions of the app ignore it.
- **Lost files:** early versions could overlook the list and start an empty one. A few seconds after opening, the store looks
  for such forgotten lists and offers to put their files back.
- `drive-model.js` has the rules (names, moving, trash, merging) as plain functions without any network.

## 3. Uploads (`js/uploader.js`, `js/jobs.js`, `js/transfers.js`)

1. A dropped folder is read with all its subfolders (`dropped.js`).
2. The file is cut into pieces of 512 KB. Six travel at a time. Files above 10 MB use `upload.saveBigFilePart`.
3. `messages.sendMedia` turns the pieces into a document. The random number of the message stays the same when it is sent
   again, so Telegram never stores it twice.
4. The file goes into the list, and the store saves it.

`TransferQueue` runs two uploads and three downloads at a time and can pause, resume, cancel and retry each of them.
Telegram's limit is 4000 pieces (2 GB), or twice that with Telegram Premium.

## 4. Downloads, videos and ZIP (`js/downloader.js`, `js/saving.js`, `js/streams.js`, `js/zip.js`)

`RemoteFile` fetches pieces of 1 MB, four at a time, from the data centre that has the file. It renews file references that
have expired. `chooseTarget` picks the way to the disk:

| Way | When |
|---|---|
| Save dialog, straight to the disk | Files from 100 MB on, in browsers with `showSaveFilePicker` |
| Service worker, as a normal download | Everything else |
| Memory | Only without a service worker, up to 500 MB |

A video in the preview plays through the service worker as well: it answers the player's range requests with the pieces that
the page fetches. Folders become a ZIP that is written while its files arrive, with ZIP64 above 4 GB.

## 5. Chats (`js/chats.js`, `js/ui/messenger.js`, `js/ui/chat-view.js`)

The list of chats, one chat with older and newer messages, a search for files in all chats, and links to messages
(`t.me/…`, `tg://…`). New messages arrive as updates over the same connection. Reading here doesn't mark anything as read.
Bots have no chats, so the page is missing for them.

## 6. When Telegram says no (`js/retry.js`, `js/transport.js`)

| Answer | What happens |
|---|---|
| "Wait n seconds" (`FLOOD_WAIT`, `SLOWMODE_WAIT`) | The app waits as long as asked, up to 15 minutes, and shows it |
| Lost connection, error of the server | Another try after a growing pause |
| File is in another data centre | The request goes there |
| Login has ended | A message, then the login page |
| Everything else | The reason in plain words. Failed transfers stay in the list with "Try again" |

## 7. Security

- A Content Security Policy allows scripts only from the app itself and connections only to Telegram. Fonts, icons and all
  code are part of the build.
- Texts from Telegram are always escaped (`html` in `js/ui/dom.js`). There are no inline handlers, and no global objects that
  give access to the account.
- The login lies unencrypted in `localStorage`. All pages of a domain can read that, so give the app a domain or subdomain
  of its own if you host other pages beside it. Logging out deletes the login here and ends it at Telegram.

## 8. Files

| File | Job |
|---|---|
| `js/app.js` | Start: login, storage, list, page |
| `js/session.js`, `js/client.js` | Login, logout, finding the storage chat; the GramJS client |
| `js/ciphers.js` | A faster AES-CTR loop for the connection |
| `js/drive-model.js`, `js/drive-store.js` | The list of files and how it is saved |
| `js/uploader.js`, `js/downloader.js`, `js/transport.js` | Pieces of files, up and down |
| `js/transfers.js`, `js/jobs.js`, `js/progress.js` | Queue, whole jobs, progress in words |
| `js/saving.js`, `js/streams.js`, `js/zip.js`, `js/dropped.js` | Ways to the disk, ZIP, dropped folders |
| `js/thumbnails.js`, `js/pictures.js`, `js/idb-cache.js`, `js/media.js` | Thumbnails |
| `js/telegram-files.js`, `js/deletion.js`, `js/messages.js` | Files of the storage chat, deleting for good |
| `js/chats.js` | Chats, messages, search, links |
| `js/listing.js`, `js/selection.js`, `js/choices.js`, `js/previews.js`, `js/navigator.js` | Sorting, selecting, menus, preview, Back button: logic without a screen |
| `js/ui/drive-page.js` | Puts all screens together |
| `js/ui/*.js` | One file per screen or part of it |
| `css/tokens.css` | All colours and sizes, light and dark. The other style sheets use only these |
| `public/sw.js`, `build/precache.js` | Service worker; the build writes the list of files into it |
| `docs/DESIGN.md` | Why it looks the way it does |

## 9. Tests and demo

`npm test` runs all tests with Node's own test runner. `tests/support/fake-telegram.js` is a small Telegram in memory: it
answers the requests of the real GramJS client with Telegram's rules, such as piece sizes, data centres, expired references,
waiting times and the rights of bots. `npm run demo` opens the whole app on top of it, with sample files. Extra options in the
address: `?fresh` (start over), `?empty`, `?slow=5`, `?offline`.

**When GramJS is updated:** `js/ciphers.js`, `js/client.js` and the alias for `crypto` in `vite.config.js` rely on its inner
files. The tests notice when these change.

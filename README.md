<p align="center">
  <img src="docs/hero.svg" alt="Telegram Drive on a laptop: a dropped video uploads from the browser straight to Telegram over MTProto and shows up in My Drive; the file list filedb.json is sent to Telegram and the old copy deleted; then a folder is zipped in the browser and saved to Downloads" width="100%">
</p>

<div align="center">

[![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white)](https://developer.mozilla.org/en-US/docs/Web/HTML)
[![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=for-the-badge&logo=css3&logoColor=white)](https://developer.mozilla.org/en-US/docs/Web/CSS)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![Vite](https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vitejs.dev/)
[![GramJS](https://img.shields.io/badge/GramJS-MTProto-0088cc?style=for-the-badge&logo=telegram&logoColor=white)](https://gram.js.org/)
[![PWA](https://img.shields.io/badge/PWA-installable-5A0FC8?style=for-the-badge&logo=pwa&logoColor=white)](https://atanu.tech/Telegram.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)](LICENSE)

**Telegram Drive: a Google Drive–style cloud drive that keeps your files in your own Telegram. Unlimited, free, and 100% in your browser with no server of its own**

<a href="https://atanu.tech/Telegram.com/"><img src="docs/website.svg" alt="Visit the Telegram Drive website" width="266"></a>

[🌐 Visit Website](https://atanu.tech/Telegram.com/) • [📖 Technical Architecture](Architecture.md) • [📝 Changelog](CHANGELOG.md) • [🐛 Report Bug](https://github.com/atanucsejgec/Telegram.com/issues/new) • [💡 Request Feature](https://github.com/atanucsejgec/Telegram.com/issues/new)

</div>

---

## 🎯 Why Telegram Drive?

The app talks to Telegram's data centers directly over MTProto WebSockets ([GramJS](https://gram.js.org/)). Your files, login and session stay between your browser and Telegram: no middleman server, no tracking.

<table>
  <tr>
    <td align="center">🔒</td>
    <td><b>100% Private & Serverless</b></td>
    <td>Your credentials and files never pass through third-party servers. All transmissions occur directly between browser WebSockets and Telegram MTProto servers.</td>
  </tr>
  <tr>
    <td align="center">☁️</td>
    <td><b>Unlimited Free Storage</b></td>
    <td>As many files as you like, without a subscription. One file can have up to 2 GB, or 4 GB with Telegram Premium.</td>
  </tr>
  <tr>
    <td align="center">⚡</td>
    <td><b>Zero Backend Required</b></td>
    <td>No custom server, no database instance, no API relay. Hosted as a static single-page application (SPA).</td>
  </tr>
  <tr>
    <td align="center">🗂️</td>
    <td><b>Full Drive Hierarchy</b></td>
    <td>Create nested folder trees, assign folder color tags, move, copy, star, rename, and manage files just like Google Drive.</td>
  </tr>
  <tr>
    <td align="center">👁️</td>
    <td><b>Rich Media Previews</b></td>
    <td>Images, video, audio, PDFs, texts and code open in the app. Videos play while they load. Thumbnails are kept in the browser.</td>
  </tr>
  <tr>
    <td align="center">🔐</td>
    <td><b>Dual Login Modes</b></td>
    <td>Log in via <b>User Phone Number</b> (Saved Messages, 2FA support) or <b>Bot Token</b> (Private Channel storage).</td>
  </tr>
  <tr>
    <td align="center">📦</td>
    <td><b>ZIP Export & Bulk Download</b></td>
    <td>Download whole folders with everything in them as a <code>.zip</code>, written piece by piece in the browser, even when it is larger than 4 GB.</td>
  </tr>
  <tr>
    <td align="center">📱</td>
    <td><b>PWA Offline Support</b></td>
    <td>Install it on a computer or phone like any other app. The app itself also starts without a connection.</td>
  </tr>
</table>

---

## 📸 Screenshots

All pictures show the demo with sample files (`npm run demo`).

<p align="center"><img src="docs/screenshots/drive.webp" alt="My Drive in the light theme: folders in different colours, pictures with thumbnails, and other files with their type and small squares that show how big they are" width="100%"></p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/chats.webp" alt="Chats and Channels in the dark theme: the list of chats, and a chat with two pictures and links"></td>
    <td width="50%"><img src="docs/screenshots/storage.webp" alt="Storage Analytics: how much every kind of file takes up, and a table of the largest files"></td>
  </tr>
</table>

<p align="center"><img src="docs/screenshots/phone.webp" alt="Three phone screens: tiles in the light theme, a list in the dark theme, and the menu of a file" width="82%"></p>

---

## ✨ Features

### 🔐 Log in your way

<p align="center"><img src="docs/login.svg" alt="Two ways to log in: a user account (phone number, login code, 2FA password; files go to Saved Messages) or a bot account (bot token and a channel ID where the bot is an admin; files go to that private channel with the pinned filedb.json). The session stays in the browser's localStorage" width="100%"></p>

### 📥 Big files stream straight to disk

<p align="center"><img src="docs/download.svg" alt="A file arrives in pieces of 1 MB, four at a time. In Chrome and Edge, files from 100 MB go straight to the disk. Smaller files and other browsers use the Service Worker, which makes a normal download of them. Only without it are files up to 500 MB collected in memory" width="100%"></p>

### 🧰 Everything else

<table>
  <tr>
    <td>📤 <b>Folder & File Upload</b></td>
    <td>Choose or drop files and whole folders. Six pieces travel at a time, and every transfer can be paused, resumed and tried again. If you close the page too early, it warns you first</td>
  </tr>
  <tr>
    <td>🗂 <b>Complete File Management</b></td>
    <td>Nested folders with colours, stars, copies, moving by drag and drop, trash with undo, a bar for many files at once, and a menu on right-click or long press</td>
  </tr>
  <tr>
    <td>🔁 <b>Several Tabs and Devices</b></td>
    <td>Changes made in another tab or on another device are merged, not overwritten. A sign at the top tells when everything is saved in Telegram</td>
  </tr>
  <tr>
    <td>✈️ <b>Drive All Files</b></td>
    <td>Every file in your storage chat, also those you sent there with another Telegram app, with <b>Add to My Drive</b></td>
  </tr>
  <tr>
    <td>💬 <b>Chats & Channels</b></td>
    <td>Read and write in your chats, open albums and files, send a file from the drive to a chat, and open <code>t.me</code> links at the right message</td>
  </tr>
  <tr>
    <td>🔎 <b>Search & Sort</b></td>
    <td>The search looks through all folders. In the chats the same field finds files in every chat</td>
  </tr>
  <tr>
    <td>📊 <b>Storage Analytics</b></td>
    <td>How much every kind of file takes up, and the largest files with their folders</td>
  </tr>
  <tr>
    <td>🔗 <b>Drive Links</b></td>
    <td>Copy a link to a file of your drive and open it later in your own browser. It works only for people who can open the same storage</td>
  </tr>
  <tr>
    <td>⌨️ <b>Keyboard</b></td>
    <td>Everything works without a mouse. <code>?</code> shows all keys</td>
  </tr>
  <tr>
    <td>🌗 <b>Light & Dark</b></td>
    <td>Like the system, or as you choose. Made for computers, tablets and phones</td>
  </tr>
  <tr>
    <td>🎯 <b>Tour & Setup Guide</b></td>
    <td>A short tour at the first start, and a guide to the API ID, bots and storage channels</td>
  </tr>
</table>

---

## ⚙️ Setup

Just open the [website](https://atanu.tech/Telegram.com/) and log in. To run it yourself:

**Prerequisites**

- Node.js 22 or newer and `npm`
- Telegram API credentials (`api_id` and `api_hash`) from [my.telegram.org](https://my.telegram.org)

```bash
git clone https://github.com/atanucsejgec/Telegram.com.git
cd Telegram.com
npm install
```

Optional: a `.env` file in the project root, so you don't type the credentials on the login screen:

```env
VITE_TELEGRAM_API_ID=1234567
VITE_TELEGRAM_API_HASH=your_api_hash_here
```

---

## 🛠️ Build / Run

```bash
npm run demo       # try everything with sample files at http://localhost:3900, without a Telegram account
npm run dev        # dev server, then open http://localhost:3000
npm test           # all tests, against a small Telegram that runs in memory
npm run build      # production build into dist/
npm run preview    # preview the build
npm run deploy     # build and publish dist/ to GitHub Pages
```

In the demo any phone number works. The login code is `12345`, the password `demo`. It can't reach the real Telegram.

**Browsers:** Chrome and Edge 123, Firefox 125, Safari 17.5, or newer.

---

## 🏗️ Tech Stack

<div align="center">

[![My Skills](https://skillicons.dev/icons?i=html,css,js,vite,git,github&theme=dark)](https://skillicons.dev)

</div>

| Category | Technology |
|---|---|
| 🏗️ Structure | HTML5 (Semantic Single-Page Application) |
| 🎨 Styling | Vanilla CSS3 (Custom Properties, Flexbox, CSS Grid) |
| ⚡ Application Logic | Vanilla JavaScript (ES Modules, no heavy frameworks) |
| ✈️ Telegram API | [GramJS (`telegram`)](https://gram.js.org/) MTProto Client |
| 📦 Build Tool | [Vite](https://vitejs.dev/) + `vite-plugin-node-polyfills` |
| 📦 ZIP | Own streaming writer with ZIP64 (`js/zip.js`) |
| 💾 Thumbnails | `IndexedDB` (`js/idb-cache.js`) |
| 📱 PWA, Offline, Downloads | Web App Manifest & Service Worker (`public/sw.js`) |
| 🧪 Tests | Node's own test runner, no extra packages |

---

## 🗺️ Architecture

Telegram Drive uses a client-side architecture with zero intermediary servers. More detail in [Architecture.md](Architecture.md).

### 📐 Application Flow

```mermaid
graph TB
    subgraph Browser["🌐 Your browser"]
        UI["🎨 Screens (js/ui/)<br/>drive, chats, preview, storage"]
        STORE["🗂 DriveStore<br/>list of files and folders"]
        JOBS["⚡ Jobs and TransferQueue<br/>uploads, downloads, ZIP"]
        CHATS["💬 Chats"]
        GRAMJS["✈️ GramJS (MTProto)"]
        SW["📥 Service Worker<br/>downloads, video, offline"]
        IDB["💾 IndexedDB<br/>thumbnails"]
        LS["🔑 localStorage<br/>login, copy of the list"]
    end

    subgraph Telegram["☁️ Telegram"]
        FILES["Saved Messages or a channel:<br/>your files"]
        INDEX["filedb.json<br/>#TelegramDriveDatabase"]
        DIALOGS["Your chats"]
    end

    UI --> STORE
    UI --> JOBS
    UI --> CHATS
    UI --> IDB
    STORE --> LS
    STORE --> GRAMJS
    JOBS --> GRAMJS
    CHATS --> GRAMJS
    JOBS --> SW
    GRAMJS <-->|WebSocket| FILES
    GRAMJS <-->|WebSocket| INDEX
    GRAMJS <-->|WebSocket| DIALOGS
```

### 🔄 Opening the Drive and Uploading

```mermaid
sequenceDiagram
    participant User as 👤 You
    participant App as ⚡ Telegram Drive
    participant Telegram as ☁️ Telegram

    User->>App: Open the app
    App->>Telegram: Look for the newest #TelegramDriveDatabase message
    Telegram-->>App: filedb.json
    App->>User: Folders and files

    User->>App: Drop a file
    App->>Telegram: Six pieces of 512 KB at a time
    App->>Telegram: Send them as one document
    Telegram-->>App: Number of the message (one tick)
    App->>Telegram: New filedb.json
    App->>Telegram: Delete the old one
    App->>User: Saved (two ticks)
```

---

## 📁 Project Structure

```
Telegram.com/
│
├── 📄 index.html              # The page
├── 📄 vite.config.js          # Build settings
├── 📄 Architecture.md         # How it works inside
├── 📄 CHANGELOG.md            # What changed when
│
├── 📂 js/                     # Logic, without any screen
│   ├── ⚡ app.js              # Start: login, storage, list of files, page
│   ├── 🗂 drive-store.js      # Loads, merges and saves filedb.json
│   ├── 📤 uploader.js         # Uploads (with transfers.js, jobs.js)
│   ├── 📥 downloader.js       # Downloads (with streams.js, saving.js, zip.js)
│   ├── 💬 chats.js            # Chats, messages, search
│   └── 📂 ui/                 # Screens, menus, dialogs, keyboard
│
├── 📂 css/                    # tokens.css has all colours and sizes
├── 📂 public/                 # Icons, manifest, service worker
├── 📂 build/                  # Two small Vite plugins: offline list, demo
├── 📂 tests/                  # Tests, and the Telegram that runs in memory
└── 📂 docs/                   # Pictures, design notes
```

---

## 🚀 How to Use

1. Open the [website](https://atanu.tech/Telegram.com/) (or `npm run dev`)
2. Log in with your **phone number** (files go to Saved Messages, or to a channel of your choice) or a **bot token + Channel ID** (files go to that channel; add the bot as an admin who may post, edit and delete messages)
3. Drag files or whole folders into My Drive, or press `Ctrl+U`
4. Right-click a file or folder (long press on a phone) to rename, move, star, color, or download it; folders arrive as `.zip`
5. **Drive All Files** shows everything in your storage chat, also what is not in My Drive yet
6. **Chats & Channels** has your chats, with a search for files in all of them
7. Install it as an app from the browser's install button (PWA)

**Keyboard:** `Ctrl+U` upload · `/` search · `Enter` open · `Space` select · `F2` rename · `Delete` to the trash · `Backspace` one folder up · `Tab` next place · `Esc` close · `?` all keys

---

## 📌 Roadmap

| | |
|---|---|
| ✅ Done | 100% Client-side serverless MTProto connection via GramJS |
| ✅ Done | Saved Messages (User) & Channel (Bot) storage backends |
| ✅ Done | Full folder management (create, nested trees, rename, move, color tags) |
| ✅ Done | Rich media previews (Images, Video, Audio player, PDF, Text and code) |
| ✅ Done | IndexedDB local thumbnail caching engine |
| ✅ Done | Client-side ZIP export of whole folders, streamed |
| ✅ Done | Parallel multi-part uploads and downloads with pause and resume |
| ✅ Done | Telegram chat scanner ("Drive All Files") & album rendering |
| ✅ Done | Progressive Web App (PWA) installation support |
| ✅ Done | Keyboard navigation shortcuts & context-aware header search |
| 📋 Planned | Client-side AES-256 file encryption before transmission |
| 📋 Planned | WebDAV server bridge integration |
| 📋 Planned | Built-in PDF annotation and doc editor |

---

## ❓ FAQ

**Q: Where are my files stored?**
In your own Telegram: Saved Messages (user login) or your private channel (bot login). The folder tree is the `filedb.json` file in a message with the `#TelegramDriveDatabase` caption. Don't delete that message.

**Q: Does any server see my login?**
No. The app talks to Telegram directly. The session is kept in your browser's `localStorage` and is not encrypted there, so log out on computers that you share.

**Q: What happens if two tabs or devices change the drive at the same time?**
Both changes are kept. Before it saves, the app looks for a newer list in Telegram and merges the two.

**Q: Why is Chats & Channels missing with a bot login?**
It reads your chats, which needs a user (phone) session.

**Q: Is it really unlimited?**
Telegram sets no limit on the total. One file can have up to 2 GB, or 4 GB with Telegram Premium.

---

## 🤝 Contributing

Contributions, issues and feature requests are welcome! Fork the repo, create a branch (`git checkout -b feature/AmazingFeature`), commit, push and open a Pull Request.

- Use clean **Vanilla JavaScript (ES Modules)**; avoid heavy frontend frameworks.
- Run `npm test` and `npm run build` before a PR. `npm run demo` shows your change with sample files.
- Use conventional commits (`feat:`, `fix:`, `docs:`, `style:`).

---

## 👨‍💻 Developer

<div align="center">

**Atanu Biswas**

[![GitHub](https://img.shields.io/badge/GitHub-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/atanucsejgec)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-0A66C2?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/atanu-biswas-58aa0b28b/)
[![Instagram](https://img.shields.io/badge/Instagram-E4405F?style=for-the-badge&logo=instagram&logoColor=white)](https://www.instagram.com/atanubiswas7450/)

</div>

---

## 👥 Contributors

<div align="center">

[![Contributors](https://contrib.rocks/image?repo=atanucsejgec/Telegram.com)](https://github.com/atanucsejgec/Telegram.com/graphs/contributors)

</div>

---

## 📄 License

Released under the [MIT License](LICENSE).

The built web app (the deployed bundle) also includes third-party code under its own licenses — notably [`@cryptography/aes`](https://www.npmjs.com/package/@cryptography/aes) (GPL-3.0-or-later), pulled in by GramJS — so the bundle as a whole follows those terms.

---

## 🙏 Acknowledgements

* [GramJS](https://gram.js.org/), the MTProto client for JavaScript
* [Phosphor Icons](https://phosphoricons.com/), and the typefaces Bricolage Grotesque and Instrument Sans
* [Vite](https://vitejs.dev/)
* Telegram, for the cloud

---

<div align="center">

⭐ If Telegram Drive helps you, please star the repository! ⭐

[🌐 Visit Website](https://atanu.tech/Telegram.com/) • [📖 Technical Architecture](Architecture.md) • [📝 Changelog](CHANGELOG.md)

</div>

<p align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:2AABEE,100:6CF7FF&height=120&section=footer&animation=fadeIn" width="100%"/>
</p>

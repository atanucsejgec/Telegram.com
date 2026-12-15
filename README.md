<p align="center">
  <img src="docs/hero.svg" alt="Telegram Drive on a laptop: a dropped video uploads from the browser straight to Telegram over MTProto and shows up in My Drive; the file list filedb.json is sent to Telegram, pinned and the old copy deleted; then a folder is zipped in the browser and saved to Downloads" width="100%">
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
    <td>Store unlimited files, documents, and media back-ended by Telegram's distributed cloud infrastructure without subscription fees.</td>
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
    <td>Instant in-app previewing for images, video, audio playback, PDF documents, and code files with IndexedDB thumbnail caching.</td>
  </tr>
  <tr>
    <td align="center">🔐</td>
    <td><b>Dual Login Modes</b></td>
    <td>Log in via <b>User Phone Number</b> (Saved Messages, 2FA support) or <b>Bot Token</b> (Private Channel storage).</td>
  </tr>
  <tr>
    <td align="center">📦</td>
    <td><b>ZIP Export & Bulk Download</b></td>
    <td>Export entire nested folder structures as <code>.zip</code> archives client-side via <code>fflate</code> or queue multi-file batch downloads.</td>
  </tr>
  <tr>
    <td align="center">📱</td>
    <td><b>PWA Offline Support</b></td>
    <td>Install as a native desktop/mobile web app with Web App Manifest and ServiceWorker app-shell caching.</td>
  </tr>
</table>

---

## ✨ Features

### 🔐 Log in your way

<p align="center"><img src="docs/login.svg" alt="Two ways to log in: a user account (phone number, login code, 2FA password; files go to Saved Messages) or a bot account (bot token and a channel ID where the bot is an admin; files go to that private channel with the pinned filedb.json). The session stays in the browser's localStorage" width="100%"></p>

### 📥 Big files stream straight to disk

<p align="center"><img src="docs/download.svg" alt="GramJS iterDownload brings a file in 1 MB chunks; with showSaveFilePicker they stream straight to disk, otherwise the Service Worker streams it as a download, and only as a last resort is it loaded into memory, with a warning over 500 MB" width="100%"></p>

### 🧰 Everything else

<table>
  <tr>
    <td>📤 <b>Folder & File Upload</b></td>
    <td>Upload individual files or full directory trees with drag-and-drop support; folder hierarchy is recreated automatically</td>
  </tr>
  <tr>
    <td>🗂 <b>Complete File Management</b></td>
    <td>Nested folders, color coding, star items, trash/restore, batch selection bar, and right-click context menu actions</td>
  </tr>
  <tr>
    <td>👁 <b>Rich Media Previews</b></td>
    <td>In-app viewers for photos, video streaming, audio player, PDF rendering, and syntax-highlighted code files</td>
  </tr>
  <tr>
    <td>✈️ <b>Telegram Chat Scanner</b></td>
    <td>Flat view of all attachments in Telegram chats with one-click <b>Import</b> into Drive, deep link jumping, and message highlighting</td>
  </tr>
  <tr>
    <td>🖼️ <b>Grouped Album Displays</b></td>
    <td>Message bubbles with multiple attachments (Telegram albums) group automatically with individual download actions</td>
  </tr>
  <tr>
    <td>📥 <b>Bulk Queue & ZIP Export</b></td>
    <td>Queue batch downloads or compress complex folder structures into <code>.zip</code> archives in real time using <code>fflate</code></td>
  </tr>
  <tr>
    <td>🔎 <b>Context Search & Sort</b></td>
    <td>Header search bar dynamically switches between Drive file filtering and Messenger chat scanning</td>
  </tr>
  <tr>
    <td>⌨️ <b>Keyboard Shortcuts</b></td>
    <td>Fast keyboard navigation: <code>Ctrl+U</code> Upload, <code>F2</code> Rename, <code>Backspace</code> Go back, <code>Tab</code> Switch view, <code>Esc</code> Close modal</td>
  </tr>
  <tr>
    <td>💾 <b>IndexedDB Caching</b></td>
    <td>High-speed local thumbnail and blob caching via HTML5 <code>IndexedDB</code> engine for instant loading</td>
  </tr>
  <tr>
    <td>🚀 <b>User & Bot Login Modes</b></td>
    <td>Flexibility to store files in Telegram <b>Saved Messages</b> (User) or a <b>Private Channel</b> (Bot Token)</td>
  </tr>
  <tr>
    <td>📱 <b>Progressive Web App (PWA)</b></td>
    <td>ServiceWorker app-shell caching, offline capabilities, and one-click native PWA installation banner</td>
  </tr>
  <tr>
    <td>📊 <b>Storage Analytics Modal</b></td>
    <td>Interactive storage breakdown charts detailing file types, total items, and channel statistics</td>
  </tr>
  <tr>
    <td>🎯 <b>Interactive Onboarding Tour</b></td>
    <td>Guided spotlight tour for first-time users highlighting key features and controls</td>
  </tr>
</table>

---

## ⚙️ Setup

Just open the [website](https://atanu.tech/Telegram.com/) and log in. To run it yourself:

**Prerequisites**

- Node.js 18+ and `npm`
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
npm run dev        # dev server, then open http://localhost:3000
npm run build      # production build into dist/
npm run preview    # preview the build
npm run deploy     # build and publish dist/ to GitHub Pages
```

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
| 📦 Compression | [fflate](https://github.com/101arrowz/fflate) for client-side ZIP packaging |
| 💾 Local Caching | HTML5 `IndexedDB` Engine (`idb-cache.js`) |
| 📱 PWA & Offline | Web App Manifest & ServiceWorker Shell (`sw.js`) |

---

## 🗺️ Architecture

Telegram Drive uses a client-side architecture with zero intermediary servers. More detail in [Architecture.md](Architecture.md).

### 📐 Application Flow

```mermaid
graph TB
    subgraph UI["🎨 UI Layer (index.html)"]
        SIDEBAR[Sidebar Navigation]
        GRID[Drive File Grid & List]
        PREVIEW[Media Preview Modal]
        MESSENGER[Messenger Attachment View]
    end

    subgraph Logic["⚡ Application Engine (js/app.js & js/messenger.js)"]
        STATE[State & Metadata Manager]
        AUTH[Auth Manager - User / Bot]
        MTPROTO[GramJS MTProto Client]
        ZIP[fflate ZIP Compressor]
    end

    subgraph Storage["💾 Client Cache (js/idb-cache.js)"]
        IDB[IndexedDB Cache]
        LS[localStorage Credentials]
    end

    subgraph Telegram["☁️ Telegram Data Centers"]
        SAVED[Saved Messages / Private Channel]
        DBMSG[Pinned filedb.json Database Message]
    end

    UI --> Logic
    STATE -->|Store session / keys| LS
    AUTH -->|Direct WebSocket WSS| MTPROTO
    MTPROTO -->|Upload / Download| SAVED
    MTPROTO -->|Sync Database JSON| DBMSG
    MTPROTO -->|Cache Thumbnails| IDB
    ZIP -->|Folder Export| GRID
```

### 🔄 Database Hydration & File Upload Pipeline

```mermaid
sequenceDiagram
    participant User as 👤 User
    participant App as ⚡ Telegram Drive App
    participant GramJS as ✈️ GramJS MTProto
    participant Telegram as ☁️ Telegram DC

    User->>App: Open Web Application
    App->>GramJS: Initialize MTProto Client session
    GramJS->>Telegram: Fetch pinned #TelegramDriveDatabase message
    Telegram-->>GramJS: Return filedb.json
    GramJS-->>App: Parse JSON & hydrate folder state
    App->>User: Display hydrated Drive & files

    User->>App: Drag & Drop File / Folder
    App->>GramJS: Send File as Document Message
    Telegram-->>GramJS: Document Message Created (msgId)
    App->>App: Update in-memory filedb.json tree
    App->>GramJS: Update & re-pin #TelegramDriveDatabase message
    App->>User: Show Upload Complete Toast
```

---

## 📁 Project Structure

```
Telegram Drive Serverless/
│
├── 📄 index.html              # Main SPA HTML structure (modals, drive grid, players)
├── 📄 Architecture.md         # Comprehensive technical architecture & file matrix
├── 📄 CHANGELOG.md            # Project release logs and features history
├── 📄 README.md               # Application documentation
├── 📄 package.json            # Dependencies & npm build scripts
├── 📄 vite.config.js          # Vite bundler & Node polyfill configuration
│
├── 📂 docs/                # README pictures (animated SVG)
│
├── 📂 public/
│   ├── 📱 manifest.json       # Web App Manifest for PWA installation
│   ├── ⚡ sw.js               # ServiceWorker offline app-shell cache
│   ├── 📥 sw-download.js      # ServiceWorker download stream for big files
│   └── 🖼️ favicon2.png        # Telegram Drive custom icon
│
├── 📂 css/
│   ├── 🎨 style.css           # Main application styles, themes, modals & grid
│   └── 🎨 messenger.css       # Messenger view, chat bubbles & album attachment styles
│
└── 📂 js/
    ├── ⚡ app.js              # Core SPA logic, auth, drive state & GramJS upload/download
    ├── ✈️ messenger.js        # Messenger view engine, Telegram chat scanner & deep links
    └── 💾 idb-cache.js        # IndexedDB thumbnail & media caching engine
```

---

## 🚀 How to Use

1. Open the [website](https://atanu.tech/Telegram.com/) (or `npm run dev`)
2. Log in with your **phone number** (files go to Saved Messages) or a **bot token + Channel ID** (files go to a private channel; add the bot as an admin with posting rights)
3. Drag files or whole folders into My Drive, or press `Ctrl+U`
4. Right-click a file or folder to rename, move, star, color, download, or download a folder as `.zip`
5. Open **Messenger** to see every attachment in your chats and import it into Drive
6. Install it as an app from the browser's install button (PWA)

**Keyboard:** `Ctrl+U` upload · `F2` rename · `Backspace` go back · `Tab` switch view · `Esc` close

---

## 📌 Roadmap

| ✅ Done | 100% Client-side serverless MTProto connection via GramJS |
| ✅ Done | Saved Messages (User) & Channel (Bot) storage backends |
| ✅ Done | Full folder management (create, nested trees, rename, move, color tags) |
| ✅ Done | Rich media previews (Images, Video, Audio player, PDF, Code syntax) |
| ✅ Done | IndexedDB local thumbnail caching engine |
| ✅ Done | Client-side ZIP folder export via `fflate` |
| ✅ Done | Telegram chat scanner ("Drive All Files") & album rendering |
| ✅ Done | Progressive Web App (PWA) installation support |
| ✅ Done | Keyboard navigation shortcuts & context-aware header search |
| 📋 Planned | Parallel multi-part chunked uploads for faster transfer |
| 📋 Planned | Client-side AES-256 file encryption before transmission |
| 📋 Planned | WebDAV server bridge integration |
| 📋 Planned | Built-in PDF annotation and doc editor |

---

## ❓ FAQ

**Q: Where are my files stored?**
In your own Telegram: Saved Messages (user login) or your private channel (bot login). The folder tree is the `filedb.json` file in a message with the `#TelegramDriveDatabase` caption. Don't delete that message.

**Q: Does any server see my login?**
No. The session is kept in your browser's `localStorage` and the app talks to Telegram directly.

**Q: Why can't I use Messenger with a bot login?**
The Messenger view reads your chats, which needs a user (phone) session.

**Q: Is it really unlimited?**
It uses Telegram's normal cloud storage, so Telegram's own per-file limits apply.

---

## 🤝 Contributing

Contributions, issues and feature requests are welcome! Fork the repo, create a branch (`git checkout -b feature/AmazingFeature`), commit, push and open a Pull Request.

- Use clean **Vanilla JavaScript (ES Modules)**; avoid heavy frontend frameworks.
- Run `npm run build` before a PR to check the bundle builds.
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
* [fflate](https://github.com/101arrowz/fflate), for ZIP in the browser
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

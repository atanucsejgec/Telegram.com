// Help: the setup guide, the tour through the drive, and the list of shortcuts.
import { $, $$, html, render, toElement } from "./dom.js";
import { openDialog } from "./layers.js";

const link = (url, text) => html`<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;

// ==================== SETUP GUIDE ====================

const STEPS = [
  ["What you need", html`
    <p>Telegram Drive keeps your files in your own Telegram account. There is no other server, and no extra cost.</p>
    <ul>
      <li>A <strong>Telegram account</strong>. You can create one with the app from ${link("https://telegram.org", "telegram.org")}.</li>
      <li>The <strong>phone number</strong> of that account, or a bot of your own.</li>
      <li>An <strong>API ID</strong> and an <strong>API hash</strong>. The next step shows where to get them.</li>
    </ul>`],
  ["Get your API ID and hash", html`
    <p>They tell Telegram which app is connecting. They are free, and you need them only once.</p>
    <ol>
      <li>Open ${link("https://my.telegram.org", "my.telegram.org")} and enter your phone number with the country code.</li>
      <li>Enter the code that Telegram sends to your Telegram app.</li>
      <li>Choose <strong>API development tools</strong>.</li>
      <li>Fill in any <strong>App title</strong> and <strong>Short name</strong>, for example “MyDrive”.</li>
      <li>Choose <strong>Create application</strong>.</li>
      <li>Copy the <strong>App api_id</strong> (a number) and the <strong>App api_hash</strong> (a long code).</li>
    </ol>
    <p>Keep the hash to yourself, like a password.</p>`],
  ["Choose how to log in", html`
    <dl>
      <dt>Phone number</dt>
      <dd>Best for yourself. Files go to your <strong>Saved Messages</strong>, or to a channel of your choice. You can also read your chats here.</dd>
      <dt>Bot token</dt>
      <dd>Best for a drive that is separate from your account. Files go to a <strong>channel</strong>, which takes two more steps to set up. Telegram doesn't let bots delete messages that are older than 48 hours.</dd>
    </dl>`],
  ["Log in with your phone number", html`
    <ol>
      <li>Enter your <strong>API ID</strong>, your <strong>API hash</strong> and your <strong>phone number</strong> with the country code.</li>
      <li>Choose <strong>Send code</strong>. Telegram sends the code to your Telegram app, not by SMS.</li>
      <li>Enter the code.</li>
      <li>If your account has <strong>2-step verification</strong>, enter that password too.</li>
    </ol>
    <p>That's all. You can skip the two steps about bots.</p>`],
  ["Create a bot", html`
    <p>Only if you log in with a bot token.</p>
    <ol>
      <li>Open a chat with <strong>@BotFather</strong> in Telegram.</li>
      <li>Send <code>/newbot</code>.</li>
      <li>Choose a <strong>name</strong>, for example “My Drive Bot”.</li>
      <li>Choose a <strong>username</strong> that ends in “bot”, for example <code>mydrive_bot</code>.</li>
      <li>Copy the <strong>token</strong> from the answer. It looks like <code>123456789:AAE…</code></li>
    </ol>
    <p>Whoever has the token can use the bot. If it ever gets out, send <code>/revoke</code> to @BotFather.</p>`],
  ["Set up a storage channel", html`
    <p>A bot needs a channel for the files. With a phone number a channel is optional.</p>
    <ol>
      <li>Choose <strong>New Channel</strong> in Telegram, give it any name, and make it <strong>private</strong>.</li>
      <li>Open the channel's settings, then <strong>Administrators</strong>, then <strong>Add Admin</strong>.</li>
      <li>Add your bot, with the rights to <strong>post, edit and delete messages</strong>.</li>
      <li>Find the <strong>channel ID</strong>: forward a message of the channel to <strong>@userinfobot</strong>. It answers with a number that starts with <code>-100</code>.</li>
    </ol>
    <p>Enter the token and the channel ID in the login form.</p>`],
  ["Use your drive", html`
    <ul>
      <li><strong>Upload</strong> files and folders with the button, or drop them on the page.</li>
      <li><strong>Open</strong> a file or folder with a double click.</li>
      <li><strong>Right-click</strong> anything to see what you can do with it. On a phone, use the three dots.</li>
      <li><strong>Select</strong> several files with <kbd>Ctrl</kbd> or <kbd>Shift</kbd>. On a phone, press and hold.</li>
      <li>Your drive is the same on every device where you log in to the same account.</li>
    </ul>
    <p>Files stay as they are in the Telegram chat. Don't delete the message named <code>filedb.json</code> there: it is the list of your files and folders.</p>`],
];

/** @param {number} [first] index of the step to start with */
export function openGuide(first = 0) {
  let current = first;
  const { element } = openDialog({
    title: "Setup guide",
    className: "guide",
    body: html`<ol class="guide-steps">${STEPS.map(([title], i) => html`<li><button type="button" data-step="${i}">${title}</button></li>`)}</ol><div class="guide-page"></div>`,
    buttons: html`<span class="guide-count"></span><button type="button" class="button" data-move="-1">Back</button><button type="button" class="button main" data-move="1" autofocus>Next</button>`,
  });
  const show = (step) => {
    current = step;
    const [title, text] = STEPS[step];
    render($(".guide-page", element), html`<h3>${title}</h3>${text}`);
    $(".guide-page", element).scrollTop = 0;
    $$("[data-step]", element).forEach((button, i) => (i === step ? button.setAttribute("aria-current", "step") : button.removeAttribute("aria-current")));
    $(".guide-count", element).textContent = `Step ${step + 1} of ${STEPS.length}`;
    $('[data-move="-1"]', element).disabled = step === 0;
    $('[data-move="1"]', element).textContent = step === STEPS.length - 1 ? "Done" : "Next";
  };
  element.addEventListener("click", ({ target }) => {
    const button = target.closest("[data-step], [data-move]");
    if (!button) return;
    const next = button.dataset.step ? Number(button.dataset.step) : current + Number(button.dataset.move);
    if (next < STEPS.length) show(next);
    else $("[data-close]", element).click();
  });
  show(current);
}

// ==================== SHORTCUTS ====================

const SHORTCUTS = [
  ["Files", [
    ["Open", "Enter"], ["Select, or select more", "Space"], ["Move between files", "↑ ↓ ← →"], ["Select everything", "Ctrl A"], ["Rename", "F2"],
    ["Move to the trash", "Delete"], ["Up one folder", "Backspace"],
  ]],
  ["Anywhere", [
    ["Upload files", "Ctrl U"], ["Search", "/"], ["Next place in the menu", "Tab"], ["Close, or clear the selection", "Esc"], ["This list", "?"],
  ]],
  ["Preview", [["Previous or next file", "← →"], ["Zoom a picture", "Space"]]],
];

const isApple = /Mac|iPhone|iPad/.test(navigator.platform);
const keyName = (key) => (isApple && key === "Ctrl" ? "⌘" : key);

export function openShortcuts() {
  openDialog({
    title: "Keyboard shortcuts",
    className: "shortcuts",
    body: SHORTCUTS.map(([title, keys]) => html`<h3>${title}</h3><dl>${keys.map(([what, combination]) => html`
      <div><dt>${what}</dt><dd>${combination.split(" ").map((key) => html`<kbd>${keyName(key)}</kbd>`)}</dd></div>`)}</dl>`),
  });
}

// ==================== TOUR ====================

const STOPS = [
  ["[data-do=openUpload], #add", "Put files in", "Upload files or whole folders here, or drop them anywhere on the page. New folder is next to it."],
  ["#content", "Work with them", "Double-click to open. Right-click for everything else, like renaming, moving and sending a file to a chat."],
  ["#search", "Find them again", "The search looks through all folders. In the chats it finds files in every chat, and it opens Telegram links."],
  ["#places [data-view=messenger], #storage", "Your chats, and your storage", "Read your chats without leaving the drive, and see which files take up the most space."],
];

const SEEN = "tg_drive_tour_seen";
export const hasSeenTour = () => Boolean(localStorage.getItem(SEEN));

const isVisible = (element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.right > 0 && box.left < innerWidth; };

export function startTour() {
  localStorage.setItem(SEEN, "true"); // however it ends, it doesn't come back by itself
  const stops = STOPS.map(([selector, ...text]) => [$$(selector).find(isVisible), ...text]).filter(([target]) => target);
  if (!stops.length) return;
  const layer = toElement(html`<div class="tour" popover="manual"><div class="tour-spot"></div><div class="tour-card" role="dialog" aria-label="Tour"></div></div>`);
  const [spot, card] = layer.children;
  let current = 0;

  const show = () => {
    const [target, title, text] = stops[current];
    const box = target.getBoundingClientRect(), pad = 6;
    const area = { left: Math.max(4, box.left - pad), top: Math.max(4, box.top - pad), right: Math.min(innerWidth - 4, box.right + pad), bottom: Math.min(innerHeight - 4, box.bottom + pad) };
    Object.assign(spot.style, { left: `${area.left}px`, top: `${area.top}px`, width: `${area.right - area.left}px`, height: `${area.bottom - area.top}px` });
    const isLast = current === stops.length - 1;
    render(card, html`<h3>${title}</h3><p>${text}</p>
      <footer><span>${current + 1} of ${stops.length}</span>
        ${current > 0 && html`<button type="button" class="button quiet" data-move="-1">Back</button>`}
        ${!isLast && html`<button type="button" class="button quiet" data-move="end">Skip</button>`}
        <button type="button" class="button main" data-move="1">${isLast ? "Done" : "Next"}</button></footer>`);
    const { offsetWidth: width, offsetHeight: height } = card, gap = 12;
    const below = area.bottom + gap + height < innerHeight, above = area.top - gap - height > 0;
    const top = below ? area.bottom + gap : above ? area.top - gap - height : innerHeight - height - gap;
    const left = below || above ? area.left : area.left + gap;
    Object.assign(card.style, { top: `${top}px`, left: `${Math.max(gap, Math.min(left, innerWidth - width - gap))}px` });
    $(".main", card).focus({ preventScroll: true });
  };
  const end = () => { removeEventListener("resize", show); layer.hidePopover(); layer.remove(); };

  layer.addEventListener("click", ({ target }) => {
    const move = target.closest("[data-move]")?.dataset.move;
    if (!move) return;
    current += Number(move);
    if (current >= 0 && current < stops.length) show(); // "end" gives NaN
    else end();
  });
  layer.addEventListener("keydown", (event) => { event.stopPropagation(); if (event.key === "Escape") end(); });
  addEventListener("resize", show);
  document.body.append(layer);
  layer.showPopover();
  show();
}

/** Entries of the help menu. */
export const helpEntries = () => [
  { icon: "tour", label: "Take the tour", run: startTour },
  { icon: "help", label: "Setup guide", run: () => openGuide() },
  { icon: "keyboard", label: "Keyboard shortcuts", keys: "?", run: openShortcuts },
  "line",
  { icon: "info", label: "Licences", run: () => window.open("./licenses.txt", "_blank", "noopener") },
];


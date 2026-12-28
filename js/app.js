// Starts the app: logs in, finds the storage, loads the drive and opens its page.
import "./ui/install.js"; // the browser may offer the installation before anything else has happened
import { createClient } from "./client.js";
import { DriveStore } from "./drive-store.js";
import { Navigator } from "./navigator.js";
import { explainError, isSessionLost, isTransient } from "./retry.js";
import { connect, forgetLogin, loadLogin, openStorage, readCredentials, saveLogin, signOut } from "./session.js";
import { listenForActions } from "./ui/dom.js";
import { DrivePage } from "./ui/drive-page.js";
import { toast, useNavigator } from "./ui/layers.js";
import { StartScreen, askForStorage, logIn } from "./ui/start.js";

const storage = window.localStorage;
const screen = new StartScreen();
let page = null; // the open drive
const places = new Navigator({ history: window.history, listen: (hear) => window.addEventListener("popstate", hear), onPlace: (place) => page?.show(place) });
useNavigator(places);
listenForActions();

const reload = () => location.replace(location.pathname);

// Tabs of the same browser share the login and tell each other about changes.
const tabs = new BroadcastChannel("tg_drive_sync");
tabs.addEventListener("message", ({ data }) => { if (data?.type === "logged-out") reload(); });

// It turns downloads into real ones, plays videos while they load, and opens the app without a connection.
navigator.serviceWorker?.register("./sw.js").catch((error) => console.warn("The service worker didn't start:", error));

// ==================== OPENING ====================

/** What to say when Telegram is silent. A login that it has forgotten looks like that, too. */
const slow = (client) => () => (client.connected ? {
  title: "Telegram doesn't answer",
  text: "This login may have expired. Try again, or log in once more. Your files are safe either way.",
  choices: [{ label: "Try again", run: reload }, { label: "Log in again", run: () => { forgetLogin(storage); reload(); } }],
} : {
  title: "Still trying to reach Telegram",
  text: "Check your internet connection. Some networks and ad blockers keep browsers from reaching Telegram.",
  choices: [{ label: "Try again", run: reload }, { label: "Log out", run: () => leave(client) }],
});

async function leave(client) {
  forgetLogin(storage);
  tabs.postMessage({ type: "logged-out" });
  await signOut(client, { timeout: 3000 });
  reload();
}

async function begin(message) {
  let login = loadLogin(storage), client;
  const isNewLogin = !login;
  if (login) {
    client = createClient(readCredentials(storage, import.meta.env), login.session);
  } else {
    const { isBot, channel, ...result } = await logIn(screen, { storage, env: import.meta.env, message });
    client = result.client;
    login = { session: client.session.save(), isBot, channel, access: null };
    saveLogin(storage, login);
  }

  try {
    await openDrive(client, login, isNewLogin);
  } catch (error) {
    if (isSessionLost(error)) {
      forgetLogin(storage);
      client.destroy().catch(() => {});
      return begin("This login has ended. Log in again to see your files.");
    }
    console.error(error);
    screen.problem({
      title: "The drive couldn't be opened",
      text: explainError(error),
      choices: [{ label: "Try again", run: reload }, { label: "Log out", run: () => leave(client) }],
    });
  }
}

async function openDrive(client, login, isNewLogin) {
  screen.opening("Connecting to Telegram…", 0.15, slow(client));
  const account = await connect(client);

  screen.opening("Finding your storage…", 0.45, slow(client));
  const home = await findStorage(client, login);
  if (!home) return leave(client);
  const { peer, chat, title, access, canPost, warnings } = home;
  saveLogin(storage, { ...login, channel: chat === "me" ? null : chat, access });

  screen.opening("Loading your files…", 0.7, slow(client));
  const { isBot, isPremium } = account;
  const store = new DriveStore({
    client, peer, account: account.id, chat, isBot, storage, locks: navigator.locks, broadcast: tabs,
    onChange: () => page?.changed(),
    onStatus: (...status) => page?.saved(...status),
  });
  await loadIndex(store);

  screen.opening("Here is your drive.", 1);
  page = new DrivePage({ drive: { client, peer, chat, title, account, isBot, isPremium, canPost, store }, places, leave: () => leave(client) });
  page.open();
  await screen.close();
  page.greet();
  if (isNewLogin) for (const warning of warnings) toast(warning, { kind: "warning" });
}

async function findStorage(client, login) {
  try {
    return await openStorage(client, login);
  } catch (error) {
    if (isSessionLost(error) || isTransient(error)) throw error;
    return askForStorage(screen, { ...login, message: explainError(error) }, (channel) => openStorage(client, { channel, isBot: login.isBot }));
  }
}

async function loadIndex(store) {
  try {
    await store.load();
  } catch (error) {
    if (error.code !== "INDEX_NOT_FOUND") throw error;
    await new Promise((resolve) => {
      screen.problem({
        title: "No drive found in this channel",
        text: `${error.message} If you have never used this channel as a drive, start a new one. If you have, its index was deleted or is much older.`,
        choices: [{ label: "Start a new drive", run: resolve }, { label: "Try again", run: reload }],
      });
    });
    screen.opening("Starting a new drive…", 0.8);
    await store.load({ create: true });
  }
}

begin();

// Vite plugin for `npm run demo`: the app talks to a small Telegram inside the page instead of the real one.
import { fileURLToPath } from "node:url";

const pathOf = (path) => fileURLToPath(new URL(path, import.meta.url));
const REAL = pathOf("../js/client.js"), DEMO = pathOf("../tests/support/demo-client.js");
const TELEGRAM = " wss://*.web.telegram.org";

export const demo = () => ({
  name: "demo",
  enforce: "pre",
  /** The little Telegram checks passwords like the real one, and needs more of Node's crypto than the app. */
  config: () => ({ resolve: { alias: [{ find: /^node:crypto$/, replacement: "crypto-browserify" }] } }),
  /** Replaces js/client.js, however it is imported. */
  async resolveId(source, importer, options) {
    if (!source.endsWith("client.js")) return null;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    return resolved?.id === REAL ? DEMO : null;
  },
  /** The page's own rules then forbid any connection to the real Telegram. */
  transformIndexHtml(page) {
    if (!page.includes(TELEGRAM)) throw new Error("The demo couldn't cut off the connection to Telegram.");
    return page.replace(TELEGRAM, "");
  },
});

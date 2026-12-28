import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { demo } from "./build/demo.js";
import { precache } from "./build/precache.js";

// GramJS was written for Node and has its own replacement for Node's "crypto" that uses the browser's fast
// functions. The general polyfill does the same in JavaScript: it is large, and it blocks the page.
const crypto = fileURLToPath(new URL("./node_modules/telegram/crypto/crypto.js", import.meta.url));

export default defineConfig(({ mode }) => ({
  base: "./",
  plugins: [nodePolyfills({ protocolImports: true, exclude: ["crypto"] }), precache(), mode === "demo" && demo()],
  resolve: { alias: [{ find: /^crypto$/, replacement: crypto }] },
  define: { global: "globalThis" },
  server: { port: mode === "demo" ? 3900 : 3000 }, // browsers keep a login per port: the demo's must not replace a real one
}));

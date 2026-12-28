// Tells the service worker which files a build consists of. Their names change with every build,
// so the list can't be written by hand: one wrong name and the browser refuses to install the worker.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

/** Puts the version and the list of files into the source of sw.js. */
export function fillServiceWorker(source, { build, assets }) {
  const values = { BUILD: build, ASSETS: assets };
  return Object.entries(values).reduce((text, [name, value]) => {
    const line = new RegExp(`^const ${name} = .*$`, "m");
    if (!line.test(text)) throw new Error(`sw.js has no line that starts with "const ${name} ="`);
    return text.replace(line, () => `const ${name} = ${JSON.stringify(value)};`);
  }, source);
}

const filesIn = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name));

/** Vite plugin that completes sw.js once all other files are written. */
export function precache() {
  let folder;
  return {
    name: "precache",
    apply: "build",
    configResolved(config) { folder = resolve(config.root, config.build.outDir); },
    closeBundle() {
      const worker = join(folder, "sw.js");
      const files = filesIn(folder).filter((file) => file !== worker && !file.endsWith(".map")).sort();
      const hash = createHash("sha256");
      for (const file of files) hash.update(file).update(readFileSync(file));
      const urls = files.map((file) => `./${relative(folder, file).split(sep).join("/")}`.replace(/^\.\/index\.html$/, "./"));
      writeFileSync(worker, fillServiceWorker(readFileSync(worker, "utf8"), { build: hash.digest("hex").slice(0, 12), assets: urls }));
    },
  };
}

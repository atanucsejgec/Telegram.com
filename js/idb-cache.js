// Keeps preview pictures in the browser's database, so that a folder shows them at once next time.

const DB_NAME = "TG_Drive_Cache";
const STORE = "thumbnails";
const VERSION = 2; // the keys of version 1 didn't say which account a picture came from

export class ThumbCache {
  #db = null;

  get(key) { return this.#run("readonly", (store) => store.get(key)); }
  set(key, blob) { return this.#run("readwrite", (store) => store.put(blob, key)); }
  clear() { return this.#run("readwrite", (store) => store.clear()); }

  /** All methods reject if the browser has no database for us. The pictures then come from Telegram each time. */
  #open() {
    this.#db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE);
        db.createObjectStore(STORE);
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close(); // lets a newer version in another tab start
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Another tab still uses an older version of the picture cache."));
    });
    return this.#db;
  }

  async #run(mode, action) {
    const db = await this.#open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  }
}

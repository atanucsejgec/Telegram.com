/** Stands in for localStorage. */
export class MemoryStorage {
  #values;
  constructor(values = {}) { this.#values = new Map(Object.entries(values)); }
  get length() { return this.#values.size; }
  key(index) { return this.keys()[index] ?? null; }
  keys() { return [...this.#values.keys()]; }
  getItem(key) { return this.#values.get(key) ?? null; }
  setItem(key, value) { this.#values.set(key, String(value)); }
  removeItem(key) { this.#values.delete(key); }
}

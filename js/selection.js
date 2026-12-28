// Which items are selected, with the rules people know from their computer. No DOM.

export class Selection {
  #order = [];        // ids as they are shown
  #ids = new Set();
  #anchor = null;     // where Shift starts
  #range = new Set(); // what Shift selected last
  #onChange;

  constructor(onChange = () => {}) { this.#onChange = onChange; }

  get size() { return this.#ids.size; }

  /** The selected ids in the order on the screen. */
  get ids() { return this.#order.filter((id) => this.#ids.has(id)); }

  has(id) { return this.#ids.has(id); }

  /** Tells what the screen shows now. Nothing that can't be seen stays selected. */
  show(order) {
    this.#order = order;
    const shown = new Set(order);
    if (!shown.has(this.#anchor)) this.#anchor = null;
    const left = [...this.#ids].filter((id) => shown.has(id));
    if (left.length !== this.#ids.size) this.#set(left);
  }

  only(id) {
    this.#anchor = id;
    this.#set([id]);
  }

  toggle(id) {
    this.#anchor = id;
    const ids = new Set(this.#ids);
    if (!ids.delete(id)) ids.add(id);
    this.#set(ids);
  }

  /** Selects everything between the last clicked item and this one, instead of the previous range. */
  extendTo(id) {
    if (this.#anchor === null) return this.only(id);
    const from = this.#order.indexOf(this.#anchor), to = this.#order.indexOf(id);
    const range = this.#order.slice(Math.min(from, to), Math.max(from, to) + 1);
    const others = [...this.#ids].filter((other) => !this.#range.has(other));
    this.#set([...others, ...range]);
    this.#range = new Set(range);
  }

  all() { this.#set(this.#order); }
  clear() { if (this.size) this.#set([]); }

  #set(ids) {
    this.#ids = new Set(ids);
    this.#range = new Set();
    this.#onChange();
  }
}

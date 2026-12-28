// Where the user is, and which dialogs lie on top, in step with the browser's Back button.
//
// Every place and every open layer (dialog, preview, menu drawer) has its own entry in the browser's
// history: { place, depth }. `depth` is the number of open layers.

const isPlace = (place) => typeof place?.view === "string";
const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export class Navigator {
  #history; #onPlace;
  #layers = [];   // functions that close the open layers, the top one last
  #place = null;
  #leaving = 0;   // our own steps back that the browser hasn't made yet
  #after = [];    // what has to wait for these steps

  /**
   * @param {object} options
   * @param {History} options.history
   * @param {(listener: (event: PopStateEvent) => void) => void} options.listen
   * @param {(place: object) => void} options.onPlace shows a place, for example { view: "files", folder: "root" }
   */
  constructor({ history, listen, onPlace }) {
    this.#history = history;
    this.#onPlace = onPlace;
    listen(({ state }) => this.#moved(state));
  }

  get place() { return this.#place; }
  get isCovered() { return this.#layers.length > 0; }

  /** Shows the place this tab was at before a reload, or `first`. */
  start(first) {
    const { state } = this.#history;
    this.#place = isPlace(state?.place) ? state.place : first;
    const { depth = 0 } = state || {};
    // The layers are gone after a reload, and so must be their entries.
    if (depth > 0 && isPlace(state.place)) this.#stepBack(depth);
    else this.#history.replaceState({ place: this.#place, depth: 0 }, "");
    this.#onPlace(this.#place);
  }

  go(place) {
    this.#closeLayers(0);
    this.#whenSettled(() => {
      if (!isSame(place, this.#place)) this.#history.pushState({ place, depth: 0 }, "");
      this.#place = place;
      this.#onPlace(place);
    });
  }

  /** Changes the address of the current place, for example when its folder was deleted. */
  replace(place) {
    this.#whenSettled(() => {
      this.#place = place;
      this.#history.replaceState({ place, depth: this.#layers.length }, "");
      this.#onPlace(place);
    });
  }

  /**
   * Announces an open layer. `onClose` runs once, whichever way it is closed.
   * @returns {() => void} closes this layer and all layers above it
   */
  open(onClose) {
    this.#layers.push(onClose);
    this.#whenSettled(() => {
      const depth = this.#layers.indexOf(onClose) + 1;
      if (depth) this.#history.pushState({ place: this.#place, depth }, "");
    });
    return () => {
      const index = this.#layers.indexOf(onClose);
      if (index >= 0) this.#closeLayers(index);
    };
  }

  closeTop() { if (this.isCovered) this.#closeLayers(this.#layers.length - 1); }

  /** Closes layers until `count` are left, and removes their entries from the history. */
  #closeLayers(count) {
    const closed = this.#layers.splice(count).reverse();
    this.#whenSettled(() => this.#stepBack((this.#history.state?.depth || 0) - this.#layers.length));
    for (const close of closed) close();
  }

  #stepBack(steps) {
    if (steps <= 0) return;
    this.#leaving = steps;
    this.#history.back();
  }

  #whenSettled(action) {
    if (this.#leaving || this.#after.length) this.#after.push(action);
    else action();
  }

  #moved(state) {
    if (this.#leaving) {
      if (--this.#leaving) return this.#history.back();
      this.#history.replaceState({ place: this.#place, depth: state?.depth || 0 }, "");
    } else {
      const { place, depth = 0 } = isPlace(state?.place) ? state : { place: this.#place };
      if (depth > this.#layers.length) return this.#stepBack(depth - this.#layers.length); // a layer that is gone
      for (const close of this.#layers.splice(depth).reverse()) close();
      if (!isSame(place, this.#place)) {
        this.#place = place;
        this.#onPlace(place);
      }
    }
    while (this.#after.length && !this.#leaving) this.#after.shift()();
  }
}

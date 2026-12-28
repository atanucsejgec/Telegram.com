// The logo, put together from squares like a file in Telegram. It is as complete as the drive is ready.

const COLUMNS = 22;
const ARRIVE = 420; // ms that a square needs to settle

/** Always the same order, which looks accidental: spreads neighbours far apart. */
const shuffled = (list) => list.map((item, i) => [(i * 7919) % 1009, item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);

export class Mosaic {
  #canvas; #context; #cells = []; #image = new Image();
  #goal = 0;        // squares that should be there
  #frame = 0;
  #isCalm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(canvas) {
    this.#canvas = canvas;
    this.#context = canvas.getContext("2d");
    this.#image.src = "./logo.png";
    this.ready = this.#image.decode().then(() => this.#cut(), () => {});
    new ResizeObserver(() => this.#fit()).observe(canvas);
  }

  /** Part of the logo that is there, from 0 to 1. Squares that are missing now fly in one after the other. */
  set progress(value) {
    this.ready.then(() => {
      const goal = Math.round(value * this.#cells.length), now = performance.now();
      this.#cells.forEach((cell, i) => {
        if (i >= goal) cell.start = Infinity;
        else if (cell.start === Infinity) cell.start = now + (this.#isCalm ? -ARRIVE : (i - Math.min(this.#goal, i)) * 3);
      });
      this.#goal = goal;
      this.#draw();
    });
  }

  /** Finds the squares that aren't empty in the picture. */
  #cut() {
    const { naturalWidth: size } = this.#image;
    const probe = Object.assign(document.createElement("canvas"), { width: COLUMNS, height: COLUMNS }).getContext("2d");
    probe.drawImage(this.#image, 0, 0, COLUMNS, COLUMNS);
    const { data } = probe.getImageData(0, 0, COLUMNS, COLUMNS);
    const cells = [];
    for (let i = 0; i < COLUMNS ** 2; i++) {
      if (data[i * 4 + 3] > 110) cells.push({ column: i % COLUMNS, row: Math.floor(i / COLUMNS), start: Infinity });
    }
    this.#cells = shuffled(cells);
    this.step = size / COLUMNS;
    this.#fit();
  }

  #fit() {
    const size = Math.round(this.#canvas.clientWidth * devicePixelRatio);
    if (size && this.#canvas.width !== size) this.#canvas.width = this.#canvas.height = size;
    this.#draw();
  }

  #draw() {
    cancelAnimationFrame(this.#frame);
    const { width } = this.#canvas, cell = width / COLUMNS, gap = cell * 0.14, now = performance.now();
    this.#context.clearRect(0, 0, width, width);
    this.#context.fillStyle = getComputedStyle(this.#canvas).color;
    let isMoving = false;
    for (const { column, row, start } of this.#cells) {
      const x = column * cell + gap / 2, y = row * cell + gap / 2, side = cell - gap;
      const time = Math.min(1, Math.max(0, (now - start) / ARRIVE));
      if (time < 1) {
        this.#context.globalAlpha = 0.16 * (1 - time);
        this.#context.fillRect(x, y, side, side);
        if (start !== Infinity) isMoving = true;
      }
      if (time > 0) {
        const settled = 1 - (1 - time) ** 3;
        this.#context.globalAlpha = settled;
        this.#context.drawImage(this.#image, column * this.step, row * this.step, this.step, this.step, x, y - (1 - settled) * cell * 1.5, side, side);
      }
    }
    this.#context.globalAlpha = 1;
    if (isMoving) this.#frame = requestAnimationFrame(() => this.#draw());
  }
}

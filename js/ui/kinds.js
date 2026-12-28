// How the kinds of files look: their names, their colours, and their squares.
import { groupOf } from "../listing.js";

const KINDS = {
  image: ["Images", "Image"], video: ["Videos", "Video"], audio: ["Audio", "Audio"], document: ["Documents", "Document"], archive: ["Archives", "Archive"],
  text: ["Text and code", "Text"], other: ["Other files", "File"],
};

export const kinds = Object.keys(KINDS);
/** The name of all files of a type. */
export const nameOf = (type) => KINDS[groupOf(type)][0];
/** What one file of a type is. */
export const kindOf = (type) => KINDS[groupOf(type)][1];
export const colourOf = (type) => `var(--chart-${kinds.indexOf(groupOf(type)) + 1})`;

/**
 * Shares out `total` squares by size. Whatever takes any space gets at least one.
 * @param {number[]} sizes
 * @returns {number[]}
 */
export function cellsOf(sizes, total) {
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (!sum) return sizes.map(() => 0);
  const exact = sizes.map((size) => (size / sum) * total);
  const cells = exact.map((share, i) => (sizes[i] ? Math.max(1, Math.floor(share)) : 0));
  // What rounding has left over goes to those that lost the most by it.
  const order = exact.map((share, i) => [share - cells[i], i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
  for (let left = total - cells.reduce((a, b) => a + b, 0), n = 0; left > 0; left--, n++) cells[order[n % order.length]]++;
  for (let over = cells.reduce((a, b) => a + b, 0) - total; over > 0; over--) cells[cells.indexOf(Math.max(...cells))]--;
  return cells;
}

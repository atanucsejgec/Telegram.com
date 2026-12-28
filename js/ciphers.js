// Makes the encryption of the connection to Telegram faster.
//
// Every byte to and from Telegram passes through AES in counter mode. GramJS does that on the page's own
// thread, one byte at a time and with new buffers for every 16 of them. For a part of 512 KB the page then
// stands still for about 33 ms on a fast computer. Whole blocks at once give the same result in a fifth of the time.
import { CTR } from "telegram/crypto/crypto.js";

const BLOCK = 16; // bytes

/** Counts one further. The four words are one large number. */
function increment(counter) {
  for (let i = 3; i >= 0; i--) {
    counter[i]++;
    if (counter[i]) return; // 0 means that it overflowed
  }
}

/** Replaces CTR.encrypt and keeps its fields as they were, so that both can work on the same connection. */
function encrypt(plain) {
  const output = new Uint8Array(plain), { length } = output;
  let i = 0;
  const useUpBlock = () => {
    while (i < length && this._remainingCounterIndex < BLOCK) output[i++] ^= this._remainingCounter[this._remainingCounterIndex++];
  };
  useUpBlock(); // what the last call has left

  const { buffer, byteOffset } = this._counter._counter, start = new DataView(buffer, byteOffset, BLOCK);
  const counter = Uint32Array.of(start.getUint32(0), start.getUint32(4), start.getUint32(8), start.getUint32(12));
  for (; i + BLOCK <= length; i += BLOCK) {
    const key = this._aes.encrypt(counter), a = key[0], b = key[1], c = key[2], d = key[3];
    increment(counter);
    output[i] ^= a >>> 24; output[i + 1] ^= a >>> 16; output[i + 2] ^= a >>> 8; output[i + 3] ^= a;
    output[i + 4] ^= b >>> 24; output[i + 5] ^= b >>> 16; output[i + 6] ^= b >>> 8; output[i + 7] ^= b;
    output[i + 8] ^= c >>> 24; output[i + 9] ^= c >>> 16; output[i + 10] ^= c >>> 8; output[i + 11] ^= c;
    output[i + 12] ^= d >>> 24; output[i + 13] ^= d >>> 16; output[i + 14] ^= d >>> 8; output[i + 15] ^= d;
  }
  if (i < length) {
    const block = new DataView(new ArrayBuffer(BLOCK));
    this._aes.encrypt(counter).forEach((word, n) => block.setUint32(4 * n, word));
    increment(counter);
    this._remainingCounter = new Uint8Array(block.buffer);
    this._remainingCounterIndex = 0;
    useUpBlock();
  }
  counter.forEach((word, n) => start.setUint32(4 * n, word));
  return output;
}

export function speedUpConnection() { CTR.prototype.encrypt = encrypt; }

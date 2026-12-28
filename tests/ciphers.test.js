import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { CTR } from "telegram/crypto/CTR.js";
import { speedUpConnection } from "../js/ciphers.js";

const native = (key, iv) => { const cipher = createCipheriv("aes-256-ctr", key, iv); return (data) => cipher.update(data); };
const original = Object.getOwnPropertyDescriptor(new CTR(randomBytes(32), randomBytes(16)).cipher.constructor.prototype, "encrypt").value;
speedUpConnection();

test("the connection is encrypted exactly as before, however the data is cut", () => {
  for (let round = 0; round < 60; round++) {
    const key = randomBytes(32), iv = randomBytes(16);
    const ours = new CTR(key, iv), theirs = native(key, iv);
    for (const size of [1, 15, 16, 17, 0, 64, 3, 13, 4096, 31, round * 7, 100_001]) {
      const data = randomBytes(size);
      assert.deepEqual(ours.encrypt(data), theirs(data), `round ${round}, ${size} bytes`);
    }
  }
});

test("the counter carries over all of its 16 bytes", () => {
  for (const iv of ["ff".repeat(16), `00${"ff".repeat(15)}`, `${"00".repeat(12)}fffffffe`, `${"00".repeat(8)}fffffffffffffffe`, `${"00".repeat(11)}00ffffffff`]) {
    const key = randomBytes(32), start = Buffer.from(iv, "hex"), data = randomBytes(100);
    assert.deepEqual(new CTR(key, start).encrypt(data), native(key, start)(data), iv);
  }
});

test("neither the message nor the start value is changed", () => {
  const key = randomBytes(32), iv = randomBytes(16), data = randomBytes(50);
  const [ivBefore, dataBefore] = [Buffer.from(iv), Buffer.from(data)];
  new CTR(key, iv).encrypt(data);
  assert.deepEqual([iv, data], [ivBefore, dataBefore]);
});

test("a connection that is in the middle of a block goes on seamlessly", () => {
  // The start of a connection may have been encrypted before this module was loaded.
  const key = randomBytes(32), iv = randomBytes(16), cipher = new CTR(key, iv), theirs = native(key, iv);
  const first = randomBytes(21), second = randomBytes(90);
  assert.deepEqual(original.call(cipher.cipher, first), theirs(first));
  assert.deepEqual(cipher.encrypt(second), theirs(second));
});

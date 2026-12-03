import test from 'node:test';
import assert from 'node:assert/strict';
import { keyTable } from '../js/leveldb.js';
const keySet = () => keyTable(false);

test('keySet recuerda claves de bytes como un Set de cadenas', () => {
  const ks = keySet();
  const ref = new Set();
  let seed = 7;
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
  for (let i = 0; i < 300000; i++) {
    const len = [9, 13, 19, 16][rnd() % 4];
    const key = new Uint8Array(len);
    // pocas claves distintas por byte para que se repitan a menudo
    for (let j = 0; j < len; j++) key[j] = j < len - 3 ? 0 : rnd() % 50;
    const s = Buffer.from(key).toString('hex');
    assert.equal(ks.add(key), !ref.has(s));
    ref.add(s);
  }
  assert.equal(ks.size, ref.size);
  ks.clear();
  assert.equal(ks.size, 0);
  assert.equal(ks.add(new Uint8Array(9)), true);
});

test('keySet con millones de claves distintas no da falsos repetidos', () => {
  const ks = keySet();
  const key = new Uint8Array(13);
  const dv = new DataView(key.buffer);
  for (let x = 0; x < 1500; x++) {
    for (let z = 0; z < 1500; z++) {
      dv.setInt32(0, x - 750, true);
      dv.setInt32(4, z - 750, true);
      key[12] = 49;
      assert.ok(ks.add(key));
    }
  }
  assert.equal(ks.size, 2250000);
});

// latestOnly: cada clave una sola vez, en su versión actual (niveles mezclados en orden).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openZip } from '../js/zip.js';
import { scanLevelDbNewestFirst, scanLevelDb, keyToString, parseManifest } from '../js/leveldb.js';

const zip = await openZip(new Blob([readFileSync(new URL('./fixtures/test_world.mcworld', import.meta.url))]));
const db = zip.entries.filter((e) => e.name.startsWith('db/')).map((e) => ({ name: e.name.slice(3), size: e.size, read: () => zip.read(e) }));

// Referencia: todas las versiones de todas las fuentes; gana la secuencia más alta.
async function reference(files) {
  const best = new Map();
  await scanLevelDb(files, {
    onEntry: (key, seq, value) => {
      const k = keyToString(key);
      const b = best.get(k);
      if (!b || seq > b.seq) best.set(k, { seq, value: value ? Buffer.from(value).toString('base64') : null });
    },
  });
  return best;
}

async function latest(files) {
  const got = new Map();
  await scanLevelDbNewestFirst(files, {
    wantKey: () => true,
    latestOnly: true,
    onEntry: (key, seq, value) => {
      const k = keyToString(key);
      assert.ok(!got.has(k), 'clave repetida: ' + k);
      got.set(k, { seq, value: value ? Buffer.from(value).toString('base64') : null });
    },
  });
  return got;
}

test('el mundo de prueba tiene versiones repetidas en varios niveles', async () => {
  const cur = new TextDecoder().decode(await db.find((f) => f.name === 'CURRENT').read()).trim();
  const mf = parseManifest(await db.find((f) => f.name === cur).read());
  assert.ok(new Set(mf.levels.values()).size >= 2, 'más de un nivel');
  assert.equal(mf.smallest.size, mf.liveTables.size);
  let all = 0;
  await scanLevelDb(db, { onEntry: () => all++ });
  const ref = await reference(db);
  assert.ok(all > ref.size, 'hay versiones antiguas');
});

test('mezclando niveles: misma versión actual que la referencia', async () => {
  const ref = await reference(db);
  const got = await latest(db);
  assert.deepEqual(got, ref);
});

test('sin MANIFEST (tabla a tabla): mismo resultado', async () => {
  const noManifest = db.filter((f) => f.name !== 'CURRENT');
  const ref = await reference(noManifest);
  const got = await latest(noManifest);
  assert.deepEqual(got, ref);
});

// Búsqueda alrededor de un punto y salto de bloques de LevelDB.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openZip } from '../js/zip.js';
import { scanWorld, findWorlds, makeArea, inArea, chunkInArea, blockFilterFor, MAX_RADIUS } from '../js/world.js';
import { groupByPlace } from '../js/search.js';
import { itemsOf, locAt, locCount } from '../js/itemindex.js';

const zipBlob = new Blob([readFileSync(new URL('./fixtures/test_world.mcworld', import.meta.url))]);
async function files() {
  const zip = await openZip(zipBlob);
  return zip.entries.map((e) => ({ path: e.name, size: e.size, read: () => zip.read(e) }));
}
// el «padre» (shulker que lo contiene) se compara por su contenido, no por su número
const norm = (idx) => {
  const all = itemsOf(idx);
  const plain = (it) => ({ ...it, loc: locAt(idx, it.loc), parent: it.parent != null ? `${all[it.parent].id}@${JSON.stringify(locAt(idx, all[it.parent].loc))}` : undefined });
  return all.map((it) => JSON.stringify(plain(it))).sort();
};

test('zona: validación y geometría del círculo', () => {
  assert.equal(MAX_RADIUS, 8000);
  assert.equal(makeArea(null), null);
  assert.deepEqual(makeArea({ x: '10', z: -5, r: 8000, dim: '1' }), { x: 10, z: -5, r: 8000, dim: 1 });
  assert.throws(() => makeArea({ x: 0, z: 0, r: 8001, dim: 0 }), /8000/);
  assert.throws(() => makeArea({ x: 0, z: 0, r: 0, dim: 0 }), /radio/);
  const a = makeArea({ x: 0, z: 0, r: 100, dim: 0 });
  assert.ok(inArea(a, 0, 70, 70)); // 99 bloques
  assert.ok(!inArea(a, 0, 71, 71)); // 100,4
  assert.ok(!inArea(a, 1, 0, 0)); // otra dimensión
  assert.ok(chunkInArea(a, 0, 6, 0) && !chunkInArea(a, 0, 7, 0)); // el chunk 6 empieza en x=96
  assert.ok(chunkInArea(a, 0, -7, 0) && !chunkInArea(a, 0, -8, 0));
});

test('saltar bloques de LevelDB no cambia nada (todo el mundo)', async () => {
  const f = await files();
  const prefix = findWorlds(f.map((x) => x.path))[0];
  const full = await scanWorld(f, prefix, { skipBlocks: false });
  const fast = await scanWorld(f, prefix);
  assert.deepEqual(norm(fast), norm(full));
  assert.deepEqual(fast.players, full.players);
  assert.equal(fast.area, null);
});

test('alrededor de un punto: solo lo de dentro del círculo, lo más cercano primero', async () => {
  const f = await files();
  const prefix = findWorlds(f.map((x) => x.path))[0];
  const full = await scanWorld(f, prefix, { skipBlocks: false });
  for (const loc of Array.from({ length: locCount(full) }, (_, i) => locAt(full, i)).filter((l) => l.x != null)) {
    for (const r of [1, 30, 500, 8000]) {
      const area = { x: loc.x + 3, z: loc.z - 2, r, dim: loc.dim };
      const z = await scanWorld(f, prefix, { area });
      const expected = norm(full).filter((j) => { const l = JSON.parse(j).loc; return inArea(area, l.dim, l.x, l.z); });
      assert.deepEqual(norm(z), expected, `zona ${JSON.stringify(area)}`);
      assert.deepEqual(z.players.map((p) => p.id), full.players.filter((p) => inArea(area, p.dim, p.x, p.z)).map((p) => p.id));
      assert.deepEqual(z.area, area);
    }
  }
  // orden por distancia
  const z = await scanWorld(f, prefix, { area: { x: 0, z: 0, r: 8000, dim: 0 } });
  const places = groupByPlace(z, itemsOf(z)).filter((p) => p.loc.x != null);
  const d = places.map((p) => Math.hypot(p.loc.x, p.loc.z));
  assert.deepEqual(d, [...d].sort((a, b) => a - b));
});

// Claves de chunk como las de Bedrock: X Z [dim] etiqueta [subchunk]
function key(cx, cz, dim, tag, extra = []) {
  const b = new Uint8Array(8 + (dim ? 4 : 0) + 1 + extra.length);
  const v = new DataView(b.buffer);
  v.setInt32(0, cx, true);
  v.setInt32(4, cz, true);
  if (dim) v.setInt32(8, dim, true);
  b[8 + (dim ? 4 : 0)] = tag;
  b.set(extra, b.length - extra.length);
  return b;
}
const cmp = (a, b) => {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};

test('el filtro de bloques nunca salta un bloque con algo que interese', () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  for (const entities of [true, false])
  for (const raw of [null, { x: 0, z: 0, r: 40, dim: 0 }, { x: -1000, z: 300, r: 100, dim: 1 }, { x: 70000, z: -5000, r: 200, dim: 2 }]) {
    const area = makeArea(raw);
    const filter = blockFilterFor(area, entities);
    const wanted = entities ? [49, 50] : [49];
    const c = area ? [Math.floor(area.x / 16), Math.floor(area.z / 16), Math.ceil(area.r / 16) + 3] : [0, 0, 6];
    const all = [];
    const want = [];
    for (let cx = c[0] - c[2]; cx <= c[0] + c[2]; cx++) {
      for (let cz = c[1] - c[2]; cz <= c[1] + c[2]; cz++) {
        for (const dim of [0, 1, 2]) {
          for (const tag of [44, 47, 49, 50, 54]) {
            const k = key(cx, cz, dim, tag, tag === 47 ? [rnd(20)] : []);
            all.push(k);
            if (wanted.includes(tag) && (!area || chunkInArea(area, dim, cx, cz))) want.push(k);
          }
        }
      }
    }
    for (const p of ['actorprefix\x00\x00\x00\x00\x00\x00\x00\x01', 'digp\x01\x00\x00\x00\x02\x00\x00\x00', 'player_server_abc', '~local_player']) {
      const k = Uint8Array.from(p, (ch) => ch.charCodeAt(0));
      all.push(k);
      if (entities || p[0] === 'p' || p[0] === '~') want.push(k);
    }
    all.sort(cmp);
    let skipped = 0;
    for (let i = 0; i < 5000; i++) {
      const p = rnd(all.length);
      const lo = i % 40 === 0 ? null : all[p];
      const hi = all[Math.min(all.length - 1, p + rnd(30))];
      const has = want.some((k) => (!lo || cmp(lo, k) <= 0) && cmp(k, hi) <= 0);
      const read = filter(lo, hi);
      if (has) assert.ok(read, `bloque saltado por error: ${lo} … ${hi}`);
      if (!read) skipped++;
    }
    assert.ok(skipped > 100, 'el filtro debería saltar bloques');
  }
});

test('sin entidades: lo mismo menos las entidades, y saltar bloques no cambia nada', async () => {
  const f = await files();
  const prefix = findWorlds(f.map((x) => x.path))[0];
  for (const area of [null, { x: 0, z: 0, r: 300, dim: 0 }, { x: -100, z: 150, r: 500, dim: 1 }]) {
    const all = await scanWorld(f, prefix, { area, skipBlocks: false });
    const want = norm(all).filter((s) => !s.includes('"kind":"entity"'));
    const slow = await scanWorld(f, prefix, { area, skipBlocks: false, entities: false });
    const fast = await scanWorld(f, prefix, { area, entities: false });
    assert.deepEqual(norm(slow), want);
    assert.deepEqual(norm(fast), want);
    assert.equal(fast.stats.entities, 0);
    assert.deepEqual(fast.players, all.players);
    assert.equal(fast.entities, false);
  }
  const all = await scanWorld(f, prefix, {});
  assert.ok(all.stats.entities > 0, 'el mundo de prueba tiene entidades con objetos');
});

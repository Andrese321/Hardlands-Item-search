// Lectura de .log por partes (mundos de servidor con .log enormes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeLog, writeBatch, logRecords, forEachLogRecord, scanLevelDbNewestFirst, keyToString } from '../js/leveldb.js';

const enc = new TextEncoder();
function makeLog() {
  // lotes pequeños y otros enormes (partidos en varios bloques de 32 KB)
  const batches = [];
  let seq = 1;
  for (let i = 0; i < 300; i++) {
    const size = i % 37 === 0 ? 90000 + i : 50 + (i * 131) % 3000;
    const value = new Uint8Array(size).map((_, j) => (i * 7 + j) & 255);
    batches.push(writeBatch([{ key: enc.encode('k' + (i % 40)), value }], seq));
    seq += 1;
  }
  return encodeLog(batches);
}

function streamOf(bytes, piece) {
  let pos = 0;
  return new ReadableStream({
    pull(ctrl) {
      if (pos >= bytes.length) return ctrl.close();
      const n = Math.min(piece, bytes.length - pos);
      ctrl.enqueue(bytes.slice(pos, pos + n));
      pos += n;
    },
  });
}

// Flujo de bytes (como Blob.stream() en el navegador): admite el lector «byob».
function byteStreamOf(bytes, piece) {
  let pos = 0;
  return new ReadableStream({
    type: 'bytes',
    pull(ctrl) {
      if (pos >= bytes.length) {
        ctrl.close();
        ctrl.byobRequest?.respond(0);
        return;
      }
      const n = Math.min(piece, bytes.length - pos);
      ctrl.enqueue(bytes.slice(pos, pos + n));
      pos += n;
    },
  });
}

test('con lector byob no se pierde el final del .log', async () => {
  const log = makeLog();
  const whole = [...logRecords(log)].map((r) => Buffer.from(r).toString('base64'));
  for (const make of [(b) => byteStreamOf(b, 70000), (b) => byteStreamOf(b, 4096), (b) => new Blob([b]).stream()]) {
    const got = [];
    await forEachLogRecord({ stream: () => make(log) }, (r) => got.push(Buffer.from(r).toString('base64')));
    assert.equal(got.length, whole.length);
    assert.deepEqual(got, whole);
  }
});

test('un .log leído por partes da los mismos registros que entero', async () => {
  const log = makeLog();
  assert.ok(log.length > 1024 * 1024); // más de un trozo de 1 MB
  const whole = [...logRecords(log)].map((r) => Buffer.from(r).toString('base64'));
  for (const piece of [7, 1000, 32768, 65537, 5 << 20]) {
    const got = [];
    await forEachLogRecord({ stream: () => streamOf(log, piece) }, (r) => got.push(Buffer.from(r).toString('base64')));
    assert.deepEqual(got, whole, `trozos de ${piece}`);
  }
});

test('del .log solo se entrega la versión más nueva de cada clave', async () => {
  const log = makeLog();
  const seen = new Map();
  await scanLevelDbNewestFirst([{ name: '000003.log', size: log.length, stream: () => streamOf(log, 4096) }], {
    wantKey: () => true,
    onEntry: (key, seq) => {
      const k = keyToString(key);
      assert.ok(!seen.has(k), 'clave repetida');
      seen.set(k, seq);
    },
  });
  assert.equal(seen.size, 40);
  // la última escritura de cada clave (lote i → secuencia i + 1)
  for (let j = 0; j < 40; j++) {
    let last = j;
    while (last + 40 < 300) last += 40;
    assert.equal(seen.get('k' + j), last + 1, 'k' + j);
  }
});

test('con un .log grande se lee en dos pasadas y da lo mismo', async () => {
  const log = makeLog();
  const run = async (size) => {
    const got = [];
    let maxP = 0;
    await scanLevelDbNewestFirst([{ name: '000003.log', size, stream: () => streamOf(log, 70000) }], {
      wantKey: () => true,
      onEntry: (key, seq, value) => got.push([keyToString(key), seq, value.length, value[5]]),
      onProgress: (p) => (maxP = Math.max(maxP, p)),
    });
    return { got, maxP };
  };
  const small = await run(log.length);
  const big = await run(64 * 1024 * 1024); // «grande»: dos pasadas
  assert.deepEqual(big.got, small.got);
  assert.equal(big.got.length, 40);
  assert.ok(big.maxP <= 1 && small.maxP <= 1);
});

test('sin ordenar (sortLogs: false) da los mismos datos del .log, sin copias', async () => {
  const log = makeLog();
  const run = async (sortLogs) => {
    const got = [];
    await scanLevelDbNewestFirst([{ name: '000003.log', size: log.length, stream: () => streamOf(log, 70000) }], {
      wantKey: () => true,
      sortLogs,
      onEntry: (key, seq, value) => got.push([keyToString(key), seq, value.length, value[5]]),
    });
    return got.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  };
  const sorted = await run(true);
  const direct = await run(false);
  assert.equal(direct.length, 40);
  assert.deepEqual(direct, sorted);
});

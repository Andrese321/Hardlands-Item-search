// Lector (solo lectura) de la variante de LevelDB que usa Minecraft Bedrock.
//
// Mojang usa LevelDB normal pero comprime los bloques con zlib:
//   tipo 2 = zlib con cabecera, tipo 4 = zlib "raw" (deflate sin cabecera).
// También se admite snappy (tipo 1) y bloques sin comprimir (tipo 0).
//
// No hace falta toda la maquinaria de LevelDB: leemos todas las tablas
// (.ldb/.sst) y los registros (.log) vivos, y para cada clave nos quedamos
// con la versión de número de secuencia más alto (si es un borrado, la clave
// no existe).

import { inflateSync, unzlibSync } from '../vendor/fflate.js';
import { now, addTime, timeOf } from './perf.js';

// ---------- utilidades ----------

function readVarint(bytes, pos) {
  let result = 0;
  let mul = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= bytes.length) throw new Error('LevelDB: varint truncado');
    const b = bytes[pos++];
    result += (b & 0x7f) * mul;
    if (b < 0x80) return [result, pos];
    mul *= 128;
  }
  throw new Error('LevelDB: varint no válido');
}

function readLenPrefixed(bytes, pos) {
  const [len, p] = readVarint(bytes, pos);
  if (p + len > bytes.length) throw new Error('LevelDB: dato truncado');
  return [bytes.subarray(p, p + len), p + len];
}

function u32(bytes, pos) {
  return (bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16) | (bytes[pos + 3] << 24)) >>> 0;
}

// Número de 56 bits (secuencia) guardado en 7 bytes little-endian.
function u56(bytes, pos) {
  let v = 0;
  let mul = 1;
  for (let i = 0; i < 7; i++) {
    v += bytes[pos + i] * mul;
    mul *= 256;
  }
  return v;
}

export function keyToString(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

export function stringToKey(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function concat(parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------- CRC32C (para descartar registros dañados en los .log) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32c(bytes, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function unmaskCrc(masked) {
  const rot = (masked - 0xa282ead8) >>> 0;
  return ((rot >>> 17) | (rot << 15)) >>> 0;
}

// ---------- snappy ----------

function snappyDecompress(src) {
  let [len, pos] = readVarint(src, 0);
  const out = new Uint8Array(len);
  let op = 0;
  while (pos < src.length) {
    const tag = src[pos++];
    const kind = tag & 3;
    if (kind === 0) {
      let l = tag >>> 2;
      if (l >= 60) {
        const nb = l - 59;
        l = 0;
        for (let i = 0; i < nb; i++) l |= src[pos++] << (8 * i);
      }
      l += 1;
      out.set(src.subarray(pos, pos + l), op);
      pos += l;
      op += l;
    } else {
      let l;
      let off;
      if (kind === 1) {
        l = ((tag >>> 2) & 7) + 4;
        off = ((tag >>> 5) << 8) | src[pos++];
      } else if (kind === 2) {
        l = (tag >>> 2) + 1;
        off = src[pos] | (src[pos + 1] << 8);
        pos += 2;
      } else {
        l = (tag >>> 2) + 1;
        off = u32(src, pos);
        pos += 4;
      }
      if (off === 0 || off > op) throw new Error('snappy: desplazamiento no válido');
      for (let i = 0; i < l; i++, op++) out[op] = out[op - off];
    }
  }
  return out;
}

function decompressBlock(raw, type) {
  switch (type) {
    case 0: return raw;
    case 1: return snappyDecompress(raw);
    case 2: return unzlibSync(raw);
    case 4: return inflateSync(raw);
    default: throw new Error('LevelDB: compresión desconocida ' + type);
  }
}

// ---------- formato de registro (.log y MANIFEST) ----------

const LOG_BLOCK = 32768;

/**
 * Registros de un .log. `state` permite pasar el fichero por partes (cada parte
 * empezando en un bloque de 32 KB): los registros partidos entre bloques se
 * guardan en state.parts hasta completarse.
 */
export function* logRecords(bytes, state = { parts: null }) {
  let pos = 0;
  while (pos + 7 <= bytes.length) {
    const left = LOG_BLOCK - (pos % LOG_BLOCK);
    if (left < 7) {
      pos += left;
      continue;
    }
    const len = bytes[pos + 4] | (bytes[pos + 5] << 8);
    const type = bytes[pos + 6];
    const start = pos + 7;
    const end = start + len;
    if (type === 0 || end > bytes.length || len > left - 7) {
      // Relleno o registro truncado: saltar al siguiente bloque.
      state.parts = null;
      pos += left;
      continue;
    }
    const expected = unmaskCrc(u32(bytes, pos));
    // El CRC cubre el byte de tipo y los datos.
    const ok = crc32c(bytes, pos + 6, end) === expected;
    pos = end;
    if (!ok) {
      state.parts = null;
      continue;
    }
    const data = bytes.subarray(start, end);
    if (type === 1) {
      state.parts = null;
      yield data;
    } else if (type === 2) {
      state.parts = [data.slice()];
    } else if (type === 3) {
      if (state.parts) state.parts.push(data.slice());
    } else if (type === 4) {
      if (state.parts) {
        state.parts.push(data);
        yield concat(state.parts);
      }
      state.parts = null;
    } else {
      state.parts = null;
    }
  }
}

/**
 * Llama a onRecord(registro) por cada registro de un .log. Si el fichero se
 * puede leer por partes (`stream()`), no se carga entero en memoria: en mundos
 * de servidor que no se cerraron bien el .log puede ocupar cientos de MB.
 */
export async function forEachLogRecord(f, onRecord, onBytes = () => {}) {
  const stream = f.stream ? await f.stream() : null;
  if (!stream) {
    for (const rec of logRecords(await f.read())) onRecord(rec);
    return;
  }
  const state = { parts: null };
  const CHUNK = LOG_BLOCK * 32; // 1 MB
  let buf = new Uint8Array(CHUNK * 2);
  let len = 0;
  const flush = () => {
    const whole = len - (len % LOG_BLOCK);
    for (const rec of logRecords(buf.subarray(0, whole), state)) onRecord(rec);
    buf.copyWithin(0, whole, len);
    len -= whole;
  };
  let reader = null;
  try {
    reader = stream.getReader({ mode: 'byob' }); // se lee directamente en `buf` (sin basura)
  } catch {
    reader = null;
  }
  if (reader) {
    for (;;) {
      const { value, done } = await reader.read(new Uint8Array(buf.buffer, len, buf.length - len));
      // El búfer pasa al lector y vuelve en `value`, también al terminar (vacío
      // pero con los datos de antes): sin recuperarlo se perdía el final del .log.
      if (value) buf = new Uint8Array(value.buffer);
      if (buf.byteLength === 0) throw new Error('la lectura del registro se cortó');
      if (done) break;
      len += value.length;
      onBytes(value.length);
      if (len >= CHUNK) flush();
    }
  } else {
    reader = stream.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      onBytes(value.length);
      let off = 0;
      while (off < value.length) {
        const n = Math.min(value.length - off, buf.length - len);
        buf.set(value.subarray(off, off + n), len);
        len += n;
        off += n;
        if (len >= CHUNK) flush();
      }
    }
  }
  for (const rec of logRecords(buf.subarray(0, len), state)) onRecord(rec);
}

// Recorre un WriteBatch: llama a cb(key, seq, value|null).
function readWriteBatch(data, cb) {
  if (data.length < 12) return;
  const seq = u32(data, 0) + u32(data, 4) * 4294967296;
  const count = u32(data, 8);
  let pos = 12;
  for (let i = 0; i < count && pos < data.length; i++) {
    const tag = data[pos++];
    let key;
    [key, pos] = readLenPrefixed(data, pos);
    if (tag === 1) {
      let value;
      [value, pos] = readLenPrefixed(data, pos);
      cb(key, seq + i, value);
    } else if (tag === 0) {
      cb(key, seq + i, null);
    } else {
      throw new Error('LevelDB: WriteBatch no válido');
    }
  }
}

// ---------- MANIFEST ----------

export function parseManifest(bytes) {
  const live = new Map(); // número de fichero -> nivel
  const first = new Map(); // número de fichero -> clave más pequeña
  const last = new Map(); // número de fichero -> clave más grande
  let logNumber = 0;
  let prevLogNumber = 0;
  let nextFile = 0;
  let lastSequence = 0;
  for (const rec of logRecords(bytes)) {
    let pos = 0;
    while (pos < rec.length) {
      let tag;
      [tag, pos] = readVarint(rec, pos);
      switch (tag) {
        case 1: [, pos] = readLenPrefixed(rec, pos); break; // comparador
        case 2: [logNumber, pos] = readVarint(rec, pos); break;
        case 3: [nextFile, pos] = readVarint(rec, pos); break;
        case 4: [lastSequence, pos] = readVarint(rec, pos); break;
        case 5: [, pos] = readVarint(rec, pos); [, pos] = readLenPrefixed(rec, pos); break;
        case 6: {
          let num;
          [, pos] = readVarint(rec, pos);
          [num, pos] = readVarint(rec, pos);
          live.delete(num);
          first.delete(num);
          last.delete(num);
          break;
        }
        case 7: {
          let level;
          let num;
          [level, pos] = readVarint(rec, pos);
          [num, pos] = readVarint(rec, pos);
          [, pos] = readVarint(rec, pos); // tamaño
          let smallest;
          let largest;
          [smallest, pos] = readLenPrefixed(rec, pos);
          [largest, pos] = readLenPrefixed(rec, pos);
          live.set(num, level);
          // claves más pequeña y más grande de la tabla (sin los 8 bytes de secuencia y tipo)
          if (smallest.length >= 8) first.set(num, smallest.slice(0, smallest.length - 8));
          if (largest.length >= 8) last.set(num, largest.slice(0, largest.length - 8));
          break;
        }
        case 9: [prevLogNumber, pos] = readVarint(rec, pos); break;
        default:
          throw new Error('MANIFEST: etiqueta desconocida ' + tag);
      }
    }
  }
  return { liveTables: new Set(live.keys()), levels: live, smallest: first, largest: last, logNumber, prevLogNumber, nextFile, lastSequence };
}

// ---------- tablas .ldb / .sst ----------

const MAGIC = [0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb];

function readBlock(file, handle) {
  const [offset, size] = handle;
  if (offset + size + 5 > file.length) throw new Error('LevelDB: bloque fuera de rango');
  const raw = file.subarray(offset, offset + size);
  return decompressBlock(raw, file[offset + size]);
}

function* blockEntries(block) {
  if (block.length < 4) return;
  const numRestarts = u32(block, block.length - 4);
  const limit = block.length - 4 - 4 * numRestarts;
  let pos = 0;
  let prev = new Uint8Array(0);
  while (pos < limit) {
    let shared;
    let nonShared;
    let valueLen;
    [shared, pos] = readVarint(block, pos);
    [nonShared, pos] = readVarint(block, pos);
    [valueLen, pos] = readVarint(block, pos);
    if (shared > prev.length || pos + nonShared + valueLen > limit) throw new Error('LevelDB: entrada de bloque no válida');
    const key = new Uint8Array(shared + nonShared);
    key.set(prev.subarray(0, shared));
    key.set(block.subarray(pos, pos + nonShared), shared);
    pos += nonShared;
    const value = block.subarray(pos, pos + valueLen);
    pos += valueLen;
    prev = key;
    yield [key, value];
  }
}

function decodeHandle(bytes, pos = 0) {
  let offset;
  let size;
  [offset, pos] = readVarint(bytes, pos);
  [size, pos] = readVarint(bytes, pos);
  return [[offset, size], pos];
}

/**
 * Lee una tabla .ldb. Si se da `blockFilter(lo, hi)`, solo se descomprimen los
 * bloques de datos cuyo rango de claves [lo, hi] (sacado del índice, sin
 * descomprimir el bloque) le interese; `lo` es null en el primer bloque.
 */
export function readTable(file, cb, blockFilter = null) {
  for (const [key, seq, value] of tableEntries(file, blockFilter)) cb(key, seq, value);
}

/** Entradas [clave, secuencia, valor|null] de una tabla, en orden. */
function* tableEntries(file, blockFilter = null) {
  if (file.length < 48) throw new Error('LevelDB: tabla demasiado pequeña');
  const footer = file.subarray(file.length - 48);
  for (let i = 0; i < 8; i++) {
    if (footer[40 + i] !== MAGIC[i]) throw new Error('LevelDB: firma de tabla no válida');
  }
  let p = 0;
  [, p] = decodeHandle(footer, p); // metaindex
  const [indexHandle] = decodeHandle(footer, p);
  const index = readBlock(file, indexHandle);
  let lo = null;
  for (const [sep, handleBytes] of blockEntries(index)) {
    // El separador del índice es ≥ que todas las claves del bloque y < que las
    // del siguiente (clave interna: clave + 8 bytes de secuencia y tipo).
    const hi = sep.length >= 8 ? sep.subarray(0, sep.length - 8) : null;
    const skip = blockFilter && hi && !blockFilter(lo, hi);
    lo = hi;
    if (skip) continue;
    const [handle] = decodeHandle(handleBytes);
    const block = readBlock(file, handle);
    for (const [ikey, value] of blockEntries(block)) {
      if (ikey.length < 8) continue;
      const n = ikey.length - 8;
      const type = ikey[n];
      const seq = u56(ikey, n + 1);
      yield [ikey.subarray(0, n), seq, type === 1 ? value : null];
    }
  }
}

// ---------- API pública ----------

function fileNumber(name) {
  const m = /^(\d+)\.(ldb|sst|log)$/.exec(name);
  return m ? Number(m[1]) : -1;
}

/**
 * Recorre todas las entradas (tablas y registros vivos) de la base de datos
 * y llama a onEntry(keyBytes, seq, valueBytes|null) por cada una, incluidas
 * versiones antiguas y borrados (quien llama decide cuál vale).
 *
 * Con `strict`, cualquier fichero ilegible es un error (necesario al editar:
 * si faltara una tabla se podrían dejar chunks a medio borrar).
 *
 * @param {Array<{name:string,size:number,read:()=>Promise<Uint8Array>}>} files
 *        ficheros de la carpeta db/ (solo el nombre, sin ruta)
 */
export async function scanLevelDb(files, { onEntry, onProgress = () => {}, strict = false, blockFilter = null } = {}) {
  const byName = new Map(files.map((f) => [f.name, f]));
  let manifest = null;
  const warnings = [];
  const fail = (msg) => {
    if (strict) throw new Error(msg);
    warnings.push(msg);
  };

  try {
    const current = byName.get('CURRENT');
    if (current) {
      const name = new TextDecoder().decode(await current.read()).trim();
      const mf = byName.get(name);
      if (mf) manifest = parseManifest(await mf.read());
      else fail(`Falta el fichero ${name} de la base de datos.`);
    } else {
      fail('Falta el fichero CURRENT de la base de datos.');
    }
  } catch (e) {
    manifest = null;
    fail('No se pudo leer el MANIFEST (' + e.message + ').');
  }
  if (strict && !manifest) throw new Error('No se encontró el MANIFEST de la base de datos (CURRENT).');

  const tables = [];
  const logs = [];
  let maxFileNumber = 0;
  for (const f of files) {
    const num = fileNumber(f.name);
    const m = /^MANIFEST-(\d+)$/.exec(f.name);
    if (m) maxFileNumber = Math.max(maxFileNumber, Number(m[1]));
    if (num < 0) continue;
    maxFileNumber = Math.max(maxFileNumber, num);
    if (/\.log$/.test(f.name)) {
      if (!manifest || num >= manifest.logNumber || (manifest.prevLogNumber && num === manifest.prevLogNumber)) logs.push(f);
    } else if (!manifest || manifest.liveTables.has(num)) {
      tables.push(f);
    }
  }
  if (manifest) {
    const present = new Set(tables.map((f) => fileNumber(f.name)));
    const missing = [...manifest.liveTables].filter((n) => !present.has(n));
    if (missing.length) fail(`Faltan ${missing.length} ficheros .ldb: el mundo está incompleto.`);
  }
  if (tables.length + logs.length === 0) throw new Error('La carpeta db/ no contiene datos de LevelDB.');

  let maxSeq = manifest ? manifest.lastSequence : 0;
  const cb = (key, seq, value) => {
    if (seq > maxSeq) maxSeq = seq;
    onEntry(key, seq, value);
  };

  const total = [...tables, ...logs].reduce((s, f) => s + (f.size || 0), 0) || 1;
  let done = 0;
  let failed = 0;

  for (const f of tables) {
    try {
      readTable(await f.read(), cb, blockFilter);
    } catch (e) {
      failed++;
      fail(`No se pudo leer ${f.name}: ${e.message}`);
    }
    done += f.size || 0;
    onProgress(done / total);
  }
  // Orden por número para que, a igual secuencia, gane el más reciente.
  logs.sort((a, b) => fileNumber(a.name) - fileNumber(b.name));
  for (const f of logs) {
    try {
      await forEachLogRecord(f, (rec) => {
        try {
          readWriteBatch(rec, cb);
        } catch {
          // registro dañado: se ignora (LevelDB también lo descarta al abrir)
        }
      });
    } catch (e) {
      fail(`No se pudo leer ${f.name}: ${e.message}`);
    }
    done += f.size || 0;
    onProgress(done / total);
  }

  if (tables.length && failed === tables.length) throw new Error('No se pudo leer ninguna tabla de la base de datos.');
  return { warnings, maxSeq, maxFileNumber, manifest };
}

/**
 * Lee la base de datos y devuelve Map<claveComoTexto, Uint8Array> con los
 * valores actuales de las claves que acepte `wantKey(keyBytes)`.
 */
export async function readLevelDb(files, { wantKey = () => true, onProgress = () => {}, blockFilter = null } = {}) {
  const entries = new Map();
  const onEntry = (key, seq, value) => {
    if (!wantKey(key)) return;
    const k = keyToString(key);
    const prev = entries.get(k);
    if (prev && prev.seq > seq) return;
    entries.set(k, { seq, value: value ? value.slice() : null });
  };
  const { warnings } = await scanLevelDb(files, { onEntry, onProgress, blockFilter });
  const result = new Map();
  for (const [k, { value }] of entries) if (value) result.set(k, value);
  return { entries: result, warnings };
}

/**
 * Tabla de claves (bytes) → número, guardando solo una huella de 64 bits de
 * cada clave en columnas numéricas (16 bytes por clave en lugar de una cadena
 * y una entrada de Map, ~100 bytes). Dos claves distintas con la misma huella
 * son casi imposibles (≈ 1 entre un billón con 5 millones de claves).
 * Con withValues = false es solo un conjunto (8 bytes por clave).
 */
export function keyTable(withValues = true) {
  let cap = 1 << 16;
  let a;
  let b;
  let v;
  let size = 0;
  const alloc = () => {
    a = new Uint32Array(cap);
    b = new Uint32Array(cap);
    v = withValues ? new Float64Array(cap) : null;
  };
  alloc();
  let h1 = 0;
  let h2 = 0;
  const hash = (key) => {
    let x = 0x811c9dc5;
    let y = 0x9747b28c ^ key.length;
    for (let i = 0; i < key.length; i++) {
      const c = key[i];
      x = Math.imul(x ^ c, 0x01000193);
      y = Math.imul(y ^ c, 0x5bd1e995);
      y ^= y >>> 13;
    }
    x ^= x >>> 16;
    x = Math.imul(x, 0x85ebca6b);
    x ^= x >>> 13;
    x = Math.imul(x, 0xc2b2ae35);
    x ^= x >>> 16;
    h1 = x >>> 0;
    h2 = y >>> 0;
    if (h1 === 0 && h2 === 0) h2 = 1; // (0, 0) marca un hueco libre
  };
  // posición de (h1, h2): la suya o el hueco libre donde iría
  const slot = () => {
    let i = h1 & (cap - 1);
    while (a[i] !== h1 || b[i] !== h2) {
      if (a[i] === 0 && b[i] === 0) return i;
      i = (i + 1) & (cap - 1);
    }
    return i;
  };
  const grow = () => {
    const [oa, ob, ov] = [a, b, v];
    cap *= 2;
    alloc();
    for (let j = 0; j < oa.length; j++) {
      if (!oa[j] && !ob[j]) continue;
      h1 = oa[j];
      h2 = ob[j];
      const i = slot();
      a[i] = h1;
      b[i] = h2;
      if (v) v[i] = ov[j];
    }
  };
  const insert = (i, value) => {
    a[i] = h1;
    b[i] = h2;
    if (v) v[i] = value;
    if (++size * 4 > cap * 3) grow();
  };
  return {
    get size() {
      return size;
    },
    /** Valor de la clave, o undefined. */
    get(key) {
      hash(key);
      const i = slot();
      return a[i] === 0 && b[i] === 0 ? undefined : v ? v[i] : true;
    },
    set(key, value) {
      hash(key);
      const i = slot();
      if (a[i] === 0 && b[i] === 0) insert(i, value);
      else v[i] = value;
    },
    /** Añade la clave; true si no estaba. */
    add(key) {
      hash(key);
      const i = slot();
      if (!(a[i] === 0 && b[i] === 0)) return false;
      insert(i, 0);
      return true;
    },
    clear() {
      cap = 1 << 16;
      size = 0;
      alloc();
    },
  };
}

function sizeLabel(n) {
  n = n || 0;
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;
}

function compareBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/**
 * Recorre las tablas mezcladas en orden de clave (como un iterador de LevelDB):
 * un cursor por tabla de nivel 0 y uno por cada nivel superior (sus tablas no
 * se solapan, así que se abren de una en una). De cada clave se entrega solo la
 * versión con la secuencia más alta, salvo si ya llegó de los .log.
 */
async function mergeTables(tables, manifest, { wantKey, onEntry, onProgress, shouldStop, blockFilter, fail, logKeys, done, total, useless }) {
  const byLevel = new Map();
  for (const t of tables) {
    const key = t.level === 0 ? 'L0-' + t.num : 'L' + t.level;
    if (!byLevel.has(key)) byLevel.set(key, []);
    byLevel.get(key).push({ ...t, smallest: manifest.smallest.get(t.num) });
  }
  const cursors = [...byLevel.values()].map((list) => ({
    list: list.sort((a, b) => compareBytes(a.smallest, b.smallest) || a.num - b.num),
    next: 0, // siguiente tabla por abrir
    it: null,
    key: null,
    seq: 0,
    value: null,
  }));
  let opened = 0;
  let failed = 0;
  // Avanza el cursor a su siguiente entrada deseada dentro de la tabla abierta.
  const step = (c) => {
    const t0 = now();
    try {
      stepInner(c);
    } finally {
      addTime('tablas', now() - t0);
    }
  };
  const stepInner = (c) => {
    for (;;) {
      let r;
      try {
        r = c.it.next();
      } catch (e) {
        failed++;
        fail(`No se pudo leer una tabla de la base de datos: ${e.message}`, e);
        r = { done: true };
      }
      if (r.done) {
        c.it = null;
        c.key = null;
        return;
      }
      const [key, seq, value] = r.value;
      if (!wantKey(key)) continue;
      c.key = key;
      c.seq = seq;
      c.value = value;
      return;
    }
  };
  // Abre tablas hasta que el cursor tenga una entrada (o se acabe el nivel).
  const fill = async (c) => {
    while (!c.key && c.next < c.list.length) {
      if (shouldStop()) return false;
      const t = c.list[c.next++];
      opened++;
      if (useless(t)) {
        done += t.f.size || 0;
        continue;
      }
      onProgress(done / total, `tabla ${opened} de ${tables.length}: ${t.f.name} (${sizeLabel(t.f.size)}, nivel ${t.level})`);
      try {
        const file = await t.f.read();
        addTime('tablas', 0, file.length);
        c.it = tableEntries(file, blockFilter);
        step(c);
      } catch (e) {
        failed++;
        c.it = null;
        fail(`No se pudo leer ${t.f.name}: ${e.message}`, e);
      }
      done += t.f.size || 0;
    }
    return true;
  };
  for (const c of cursors) if (!(await fill(c))) return false;
  let live = cursors.filter((c) => c.key);
  while (live.length) {
    // clave más pequeña; entre iguales, la secuencia más alta
    let best = live[0];
    for (let i = 1; i < live.length; i++) {
      const c = live[i];
      const d = compareBytes(c.key, best.key);
      if (d < 0 || (d === 0 && c.seq > best.seq)) best = c;
    }
    const key = best.key;
    if (logKeys.get(key) === undefined) onEntry(key, best.seq, best.value);
    // las demás versiones de esta clave (en cualquier cursor) son antiguas
    let refill = false;
    for (const c of live) {
      while (c.key && compareBytes(c.key, key) === 0) step(c);
      if (!c.key) refill = true;
    }
    if (refill) {
      for (const c of live) if (!c.key && !(await fill(c))) return false;
      live = live.filter((c) => c.key);
    }
  }
  if (tables.length && failed >= tables.length) throw new Error('No se pudo leer ninguna tabla de la base de datos.');
  onProgress(done / total, '');
  return true;
}

/**
 * Recorre la base de datos en el orden en que LevelDB busca una clave: primero
 * los registros (.log), después las tablas de nivel 0 de la más nueva a la más
 * vieja y luego los niveles 1, 2... Así, la PRIMERA vez que aparece una clave
 * es su versión actual (o un borrado), sin tener que guardar todo en memoria.
 * Dentro de cada fuente las claves llegan ordenadas, de modo que todas las de
 * un mismo chunk van seguidas.
 *
 * Llama a onEntry(key, seq, value|null) solo para las claves que acepte
 * `wantKey`, y a onSourceEnd() al terminar cada fichero. onProgress(p, detalle)
 * dice además qué fichero se está leyendo (para saber dónde se cerró la página).
 *
 * Con sortLogs = false, los datos de los .log pueden llegar desordenados (y se
 * usa mucha menos memoria). key y value solo valen durante la llamada.
 */
export async function scanLevelDbNewestFirst(files, {
  wantKey, onEntry, onSourceEnd = () => {}, onProgress = () => {}, shouldStop = () => false,
  blockFilter = null, onWarning = null, sortLogs = true, latestOnly = false,
}) {
  if (latestOnly) sortLogs = false;
  // Sin onWarning, los problemas son errores (como antes); con él, se avisa y se sigue.
  const fail = (msg, e) => {
    if (!onWarning) throw e || new Error(msg);
    onWarning(msg);
  };
  const byName = new Map(files.map((f) => [f.name, f]));
  let manifest = null;
  const current = byName.get('CURRENT');
  try {
    if (current) {
      const name = new TextDecoder().decode(await current.read()).trim();
      const mf = byName.get(name);
      if (mf) manifest = parseManifest(await mf.read());
      else if (onWarning) onWarning(`Falta el fichero ${name} de la base de datos.`);
    } else if (onWarning) {
      onWarning('Falta el fichero CURRENT de la base de datos.');
    }
  } catch (e) {
    manifest = null;
    fail('No se pudo leer el MANIFEST (' + e.message + ').', e);
  }
  const tables = [];
  const logs = [];
  for (const f of files) {
    const num = fileNumber(f.name);
    if (num < 0) continue;
    if (/\.log$/.test(f.name)) {
      if (!manifest || num >= manifest.logNumber || (manifest.prevLogNumber && num === manifest.prevLogNumber)) logs.push(f);
    } else if (!manifest || manifest.liveTables.has(num)) {
      // sin MANIFEST: todas como nivel 0 (la de número mayor es la más nueva)
      tables.push({ f, num, level: manifest ? manifest.levels.get(num) ?? 0 : 0 });
    }
  }
  if (manifest && onWarning) {
    const present = new Set(tables.map((t) => t.num));
    const missing = [...manifest.liveTables].filter((n) => !present.has(n));
    if (missing.length) onWarning(`Faltan ${missing.length} ficheros .ldb: el mundo está incompleto.`);
  }
  if (tables.length + logs.length === 0) throw new Error('La carpeta db/ no contiene datos de LevelDB.');
  tables.sort((a, b) => a.level - b.level || (a.level === 0 ? b.num - a.num : a.num - b.num));
  // Tablas enteras sin nada que interese (según sus claves primera y última,
  // que da el MANIFEST): ni se leen. Con una zona pequeña, o sin entidades, son
  // muchas (las entidades modernas van todas juntas en tablas propias).
  const useless = (t) => {
    if (!blockFilter || !manifest) return false;
    const lo = manifest.smallest.get(t.num);
    const hi = manifest.largest.get(t.num);
    return !!(lo && hi) && !blockFilter(lo, hi);
  };

  const total = [...logs, ...tables.map((t) => t.f)].reduce((s, f) => s + (f.size || 0), 0) || 1;
  let done = 0;

  // Registros (.log): se leen por partes y de cada clave solo se guarda la
  // versión más nueva (un .log grande repite muchas veces las mismas entidades).
  // Si se puede, en dos pasadas: la primera solo anota la secuencia más nueva de
  // cada clave y la segunda copia únicamente esa versión (copiar todas, aunque
  // luego se descarten, dispara la memoria con un .log de cientos de MB).
  //
  // Con sortLogs = false (a quien llama no le importa el orden dentro del .log)
  // la segunda pasada entrega cada dato en cuanto lo lee, sin guardar copias:
  // así un .log de cientos de MB con muchos datos distintos no llena la memoria.
  const fromLogs = new Map();
  const newest = keyTable(); // clave → secuencia más nueva (huella, no copia)
  const twoPass = logs.some((f) => f.stream && ((f.size || 0) > 32 * 1024 * 1024 || !sortLogs));
  const direct = twoPass && !sortLogs;
  const logBytes = logs.reduce((n, f) => n + (f.size || 0), 0);
  const passes = twoPass ? 2 : 1;
  let logDone = 0;
  let logDetail = '';
  const logProgress = (n) => {
    logDone += n;
    onProgress((logDone / passes) / total, logDetail);
  };
  for (let pass = twoPass ? 1 : 2; pass <= 2; pass++) {
    for (const f of logs) {
      logDetail = `registro ${f.name} (${sizeLabel(f.size)})${twoPass ? `, pasada ${pass} de 2` : ''}`;
      const t0 = now();
      const o0 = timeOf('objetos');
      try {
        await forEachLogRecord(f, (rec) => {
          try {
            readWriteBatch(rec, (key, seq, value) => {
              if (!wantKey(key)) return;
              if (pass === 1) {
                if (!(newest.get(key) > seq)) newest.set(key, seq);
                return;
              }
              if (twoPass && newest.get(key) !== seq) return;
              if (direct) {
                newest.set(key, -1); // ya entregada
                onEntry(key, seq, value);
                return;
              }
              const k = keyToString(key);
              const prev = fromLogs.get(k);
              if (prev && prev.seq > seq) return;
              fromLogs.set(k, { key: key.slice(), seq, value: value ? value.slice() : null });
            });
          } catch {
            // registro dañado: se ignora
          }
        }, logProgress);
      } catch (e) {
        if (pass === 2) fail(`No se pudo leer ${f.name}: ${e.message}`, e);
      }
      addTime('registros', now() - t0 - (timeOf('objetos') - o0), f.size || 0);
    }
  }
  // Con latestOnly, `newest` sigue sirviendo: claves que ya llegaron de los .log.
  if (!latestOnly) newest.clear();
  else if (!direct) for (const e of fromLogs.values()) newest.set(e.key, -1);
  done += logBytes;
  onProgress(done / total, fromLogs.size ? `ordenando ${fromLogs.size} datos de los registros` : '');
  const sorted = [...fromLogs.values()].sort((a, b) => compareBytes(a.key, b.key));
  fromLogs.clear();
  for (const e of sorted) onEntry(e.key, e.seq, e.value);
  sorted.length = 0;
  onSourceEnd();
  onProgress(done / total, '');

  // Con latestOnly, cada clave se entrega una sola vez (su versión actual).
  // Si el MANIFEST dice dónde empieza cada tabla, se recorren los niveles a la
  // vez y en orden de clave, como hace LevelDB (memoria fija: una tabla por
  // nivel); si no, tabla a tabla recordando las claves ya vistas.
  if (latestOnly && manifest && tables.every((t) => manifest.smallest.has(t.num)) &&
      tables.filter((t) => t.level === 0).length <= 64) {
    return mergeTables(tables, manifest, {
      wantKey, onEntry, onProgress, shouldStop, blockFilter, fail, logKeys: newest, done, total, useless,
    });
  }
  const once = latestOnly ? (key) => newest.add(key) : () => true;

  let failed = 0;
  for (let i = 0; i < tables.length; i++) {
    const { f, level } = tables[i];
    if (shouldStop()) return false;
    if (useless(tables[i])) {
      done += f.size || 0;
      continue;
    }
    onProgress(done / total, `tabla ${i + 1} de ${tables.length}: ${f.name} (${sizeLabel(f.size)}, nivel ${level})`);
    try {
      const file = await f.read();
      const t0 = now();
      const o0 = timeOf('objetos');
      readTable(file, (key, seq, value) => {
        if (wantKey(key) && once(key)) onEntry(key, seq, value);
      }, blockFilter);
      addTime('tablas', now() - t0 - (timeOf('objetos') - o0), file.length);
    } catch (e) {
      failed++;
      fail(`No se pudo leer ${f.name}: ${e.message}`, e);
    }
    onSourceEnd();
    done += f.size || 0;
    onProgress(done / total);
  }
  if (tables.length && failed === tables.length) throw new Error('No se pudo leer ninguna tabla de la base de datos.');
  return true;
}

// ---------- escritura de un .log con borrados ----------

function putVarint(out, v) {
  while (v >= 0x80) {
    out.push((v % 128) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
}

function maskCrc(crc) {
  return ((((crc >>> 15) | (crc << 17)) >>> 0) + 0xa282ead8) >>> 0;
}

/** WriteBatch con borrados de `keys` (Array<Uint8Array>) empezando en `seq`. */
export function deletionBatch(keys, seq) {
  return writeBatch(keys.map((key) => ({ key, value: null })), seq);
}

/**
 * WriteBatch de LevelDB: cada registro es una escritura ({key, value}) o un
 * borrado ({key, value: null}). Las secuencias empiezan en `seq`.
 */
export function writeBatch(records, seq) {
  const head = new Uint8Array(12);
  const dv = new DataView(head.buffer);
  dv.setUint32(0, seq % 4294967296, true);
  dv.setUint32(4, Math.floor(seq / 4294967296), true);
  dv.setUint32(8, records.length, true);
  const parts = [head];
  for (const { key, value } of records) {
    const pre = [value ? 1 : 0];
    putVarint(pre, key.length);
    parts.push(Uint8Array.from(pre), key);
    if (value) {
      const len = [];
      putVarint(len, value.length);
      parts.push(Uint8Array.from(len), value);
    }
  }
  return concat(parts);
}

/** Empaqueta registros en el formato de fichero .log de LevelDB (bloques de 32 KiB). */
export function encodeLog(records) {
  const out = [];
  let blockPos = 0;
  for (const data of records) {
    let pos = 0;
    let first = true;
    do {
      const left = LOG_BLOCK - blockPos;
      if (left < 7) {
        out.push(new Uint8Array(left));
        blockPos = 0;
        continue;
      }
      const avail = left - 7;
      const len = Math.min(avail, data.length - pos);
      const last = pos + len === data.length;
      const type = first && last ? 1 : first ? 2 : last ? 4 : 3;
      const rec = new Uint8Array(7 + len);
      rec[4] = len & 0xff;
      rec[5] = len >> 8;
      rec[6] = type;
      rec.set(data.subarray(pos, pos + len), 7);
      const crc = maskCrc(crc32c(rec, 6, 7 + len));
      new DataView(rec.buffer).setUint32(0, crc, true);
      out.push(rec);
      blockPos += 7 + len;
      if (blockPos === LOG_BLOCK) blockPos = 0;
      pos += len;
      first = false;
    } while (pos < data.length);
  }
  return concat(out);
}

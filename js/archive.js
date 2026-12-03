// Abre un archivo de mundo sea cual sea su formato: .mcworld / .zip, .tar.gz /
// .tgz (copias de seguridad de muchos hostings) o .tar.
//
// El ZIP se lee bajo demanda. El tar.gz no permite saltar a un fichero, así
// que se descomprime de principio a fin en streaming y cada fichero se guarda
// como un Blob (el navegador puede mantenerlos en disco en vez de en memoria).

import { openZip } from './zip.js';
import { Gunzip } from '../vendor/fflate.js';

const BLOCK = 512;
const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');

function cstr(bytes, start, len, decoder = utf8) {
  let end = start;
  while (end < start + len && bytes[end] !== 0) end++;
  return decoder.decode(bytes.subarray(start, end));
}

function octal(bytes, start, len) {
  if (bytes[start] & 0x80) {
    // codificación base-256 (ficheros de más de 8 GB)
    let v = bytes[start] & 0x7f;
    for (let i = 1; i < len; i++) v = v * 256 + bytes[start + i];
    return v;
  }
  const s = latin1.decode(bytes.subarray(start, start + len)).replace(/\0.*$/s, '').trim();
  return s ? parseInt(s, 8) : 0;
}

function isZeroBlock(b) {
  for (let i = 0; i < BLOCK; i++) if (b[i]) return false;
  return true;
}

function checksumOk(h) {
  const stored = octal(h, 148, 8);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
  return sum === stored;
}

function cleanName(name) {
  return name.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
}

// Cabecera PAX: registros «<longitud> clave=valor\n». La longitud cuenta BYTES
// (no letras), así que se recorre en bytes para no romper nombres con tildes.
function parsePax(bytes) {
  const out = {};
  let pos = 0;
  while (pos < bytes.length) {
    let sp = pos;
    while (sp < bytes.length && bytes[sp] !== 0x20) sp++;
    const len = parseInt(latin1.decode(bytes.subarray(pos, sp)), 10);
    if (!len || sp >= bytes.length) break;
    const rec = utf8.decode(bytes.subarray(sp + 1, pos + len - 1)); // sin el «\n» final
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    pos += len;
  }
  return out;
}

// ---------------------------------------------------------------- destinos
//
// Cada fichero del tar se escribe en un «destino»:
// - memoria: un Blob (pruebas, archivos pequeños);
// - disco: el sistema de archivos privado del navegador (OPFS). Así un
//   .tar.gz de 9 GB se descomprime al almacenamiento del móvil y no a la
//   memoria: después cada fichero se lee por separado.

export function memorySink() {
  return {
    kind: 'memory',
    async start() {
      const parts = [];
      return {
        write: (c) => parts.push(c.slice()),
        close: async () => new Blob(parts),
      };
    },
    async finish() {},
  };
}

const TMP_DIR = 'hardlands-tmp';
const LOCK_PREFIX = 'hardlands-tmp-';

export function diskAvailable() {
  return typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory &&
    typeof FileSystemFileHandle !== 'undefined' && 'createSyncAccessHandle' in FileSystemFileHandle.prototype;
}

/**
 * Borra las descomprensiones de sesiones anteriores que ya no se usan (las que
 * están en uso tienen un bloqueo con navigator.locks, que se suelta solo al
 * cerrar la página o el hilo de trabajo).
 */
export async function cleanupTemp() {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return 0;
  let tmp;
  try {
    tmp = await (await navigator.storage.getDirectory()).getDirectoryHandle(TMP_DIR);
  } catch {
    return 0;
  }
  const held = new Set();
  try {
    for (const l of (await navigator.locks.query()).held || []) held.add(l.name);
  } catch {
    return 0; // sin bloqueos no se sabe qué está en uso: no se borra nada
  }
  let removed = 0;
  for await (const [name] of tmp.entries()) {
    if (held.has(LOCK_PREFIX + name)) continue;
    try {
      await tmp.removeEntry(name, { recursive: true });
      removed++;
    } catch {
      // en uso
    }
  }
  return removed;
}

async function diskSink() {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  // El bloqueo se mantiene mientras viva este hilo: así nadie borra la carpeta en uso.
  await new Promise((resolve) => {
    navigator.locks.request(LOCK_PREFIX + id, () => {
      resolve();
      return new Promise(() => {});
    });
  });
  await cleanupTemp();
  const root = await navigator.storage.getDirectory();
  const tmp = await root.getDirectoryHandle(TMP_DIR, { create: true });
  const dir = await tmp.getDirectoryHandle(id, { create: true });
  let n = 0;
  let written = 0;
  const gb = (v) => (v / 1024 ** 3).toFixed(1).replace('.', ',');
  // El espacio que da navigator.storage.estimate() no sirve para saberlo (Chrome
  // da una cifra fija por privacidad): se sabe de verdad al escribir.
  const noSpace = (e) => `Se llenó el espacio que el navegador deja usar, después de descomprimir ${gb(written)} GB` +
    (e?.name && e.name !== 'QuotaExceededError' ? ` (${e.name}: ${e.message})` : '') +
    '. Libera espacio en el móvil, no uses una pestaña de incógnito y, si puedes, usa Chrome (o la app instalada desde Chrome).';
  return {
    kind: 'disk',
    async start() {
      const fh = await dir.getFileHandle(`${n++}.bin`, { create: true });
      const h = await fh.createSyncAccessHandle();
      let at = 0;
      return {
        write(c) {
          let off = 0;
          while (off < c.length) {
            let w;
            try {
              w = h.write(off ? c.subarray(off) : c, { at });
            } catch (e) {
              throw new Error(noSpace(e));
            }
            if (!w) throw new Error(noSpace());
            off += w;
            at += w;
            written += w;
          }
        },
        async close() {
          h.flush();
          h.close();
          return fh.getFile();
        },
      };
    },
    async finish() {},
  };
}

/** Lector de tar en streaming: se le pasan trozos con push() y guarda los ficheros en `sink`. */
export class TarParser {
  constructor(sink = memorySink(), { want = () => true, stopWhen = null } = {}) {
    this.sink = sink;
    this.want = want;
    this.stopWhen = stopWhen;
    this.entries = [];
    this.buf = new Uint8Array(0); // cabecera a medio llegar
    this.cur = null; // fichero en curso: { name, size, left, type, writer, meta }
    this.pad = 0; // relleno hasta el siguiente bloque de 512
    this.longName = null;
    this.pax = null;
    this.done = false;
  }

  async push(chunk) {
    let pos = 0;
    while (pos < chunk.length && !this.done) {
      if (this.cur) {
        const n = Math.min(this.cur.left, chunk.length - pos);
        if (n) {
          const part = chunk.subarray(pos, pos + n);
          if (this.cur.meta) this.cur.meta.push(part.slice());
          else if (this.cur.writer) this.cur.writer.write(part);
        }
        this.cur.left -= n;
        pos += n;
        if (this.cur.left === 0) await this.finishEntry();
        continue;
      }
      if (this.pad) {
        const n = Math.min(this.pad, chunk.length - pos);
        this.pad -= n;
        pos += n;
        continue;
      }
      const need = BLOCK - this.buf.length;
      const take = chunk.subarray(pos, pos + need);
      const merged = new Uint8Array(this.buf.length + take.length);
      merged.set(this.buf);
      merged.set(take, this.buf.length);
      this.buf = merged;
      pos += take.length;
      if (this.buf.length === BLOCK) {
        const header = this.buf;
        this.buf = new Uint8Array(0);
        await this.header(header);
      }
    }
  }

  async header(h) {
    if (isZeroBlock(h)) {
      this.done = true; // fin del archivo (dos bloques a cero)
      return;
    }
    if (!checksumOk(h)) throw new Error('El archivo .tar está dañado o no es un .tar.');
    const type = String.fromCharCode(h[156] || 48);
    let size = octal(h, 124, 12);
    let name = cstr(h, 0, 100);
    if (latin1.decode(h.subarray(257, 262)) === 'ustar') {
      const prefix = cstr(h, 345, 155);
      if (prefix) name = prefix + '/' + name;
    }
    if (this.pax?.path) name = this.pax.path;
    if (this.pax?.size) size = Number(this.pax.size);
    if (this.longName !== null) name = this.longName;
    if (type !== 'L' && type !== 'x' && type !== 'g') {
      this.longName = null;
      this.pax = null;
    }
    name = cleanName(name);
    const isFile = (type === '0' || type === '7') && name && !name.endsWith('/');
    const cur = { name, size, left: size, type, writer: null, meta: null };
    if (type === 'L' || type === 'x') cur.meta = [];
    else if (isFile && this.want(name)) cur.writer = await this.sink.start(name, size);
    this.cur = cur;
    if (size === 0) await this.finishEntry();
  }

  async finishEntry() {
    const e = this.cur;
    this.cur = null;
    this.pad = (BLOCK - (e.size % BLOCK)) % BLOCK;
    if (e.type === 'L') {
      this.longName = cstr(concatParts(e.meta), 0, e.size);
    } else if (e.type === 'x') {
      this.pax = parsePax(concatParts(e.meta));
    } else if (e.writer) {
      this.entries.push({ name: e.name, size: e.size, blob: await e.writer.close() });
      if (this.stopWhen && this.stopWhen(this.entries)) this.done = true;
    }
  }
}
function concatParts(parts) {
  const len = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function head(blob, n) {
  return new Uint8Array(await blob.slice(0, n).arrayBuffer());
}

/**
 * Lee el Blob en trozos de 1 MB (lector «byob») y pasa cada uno a `write`,
 * esperando a que lo procese. Con los trozos pequeños del lector normal, en
 * archivos de varios GB el recolector de basura no da abasto y la memoria se
 * dispara (medido en Chrome: ~460 MB frente a ~280 MB con 5 GB).
 */
async function pumpBlob(blob, write, shouldStop) {
  let reader = null;
  try {
    reader = blob.stream().getReader({ mode: 'byob' });
  } catch {
    // sin lector byob
  }
  const byob = !!reader;
  reader ||= blob.stream().getReader();
  for (;;) {
    // búfer nuevo cada vez: quien lo recibe (p. ej. la descompresión) puede
    // seguir usándolo después de que write() termine
    const { value, done } = await (byob ? reader.read(new Uint8Array(1 << 20)) : reader.read());
    if (done || shouldStop()) break;
    await write(value);
  }
  await reader.cancel().catch(() => {});
}

async function untar(blob, gz, onProgress, parser) {
  let read = 0;
  const counted = (chunk) => {
    read += chunk.length;
    onProgress(read / (blob.size || 1));
  };
  if (!gz) {
    await pumpBlob(blob, async (c) => {
      counted(c);
      await parser.push(c);
    }, () => parser.done);
    return parser.entries;
  }
  if (typeof DecompressionStream === 'function') {
    // Descompresión nativa: se le escribe la entrada y se lee la salida a la vez.
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();
    let failed = null;
    const feeding = pumpBlob(blob, async (c) => {
      counted(c);
      await writer.write(c);
    }, () => parser.done)
      .then(() => (parser.done ? writer.abort().catch(() => {}) : writer.close()))
      .catch((e) => {
        failed = e;
        return reader.cancel(e).catch(() => {});
      });
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        await parser.push(value);
        if (parser.done) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    } catch (e) {
      await writer.abort(e).catch(() => {});
      await feeding;
      throw failed || e;
    }
    await feeding;
    if (failed && !parser.done) throw failed;
    return parser.entries;
  }
  // navegadores antiguos: descompresión en JavaScript
  const outs = [];
  const gunzip = new Gunzip((c) => outs.push(c));
  const drain = async () => {
    while (outs.length && !parser.done) await parser.push(outs.shift());
  };
  await pumpBlob(blob, async (c) => {
    counted(c);
    gunzip.push(c);
    await drain();
  }, () => parser.done);
  if (!parser.done) {
    gunzip.push(new Uint8Array(0), true);
    await drain();
  }
  return parser.entries;
}

/**
 * Abre un .mcworld/.zip, .tar.gz/.tgz o .tar (se detecta por el contenido).
 * @param opts.storage 'auto' (disco si el navegador lo permite), 'disk' o 'memory'
 * @param opts.want    (nombre) => bool: ficheros del tar que interesan (el resto se salta)
 * @param opts.stopWhen (entradas) => bool: parar de leer el tar en cuanto se cumpla
 * @returns {
 *   kind: 'zip' | 'tar', storage: 'zip' | 'disk' | 'memory',
 *   entries: Array<{ name, size }>,
 *   read(entry): Promise<Uint8Array>,
 *   editSource: fuente para crear una copia modificada (ver edit.js)
 * }
 */
export async function openArchive(blob, { onProgress = () => {}, storage = 'auto', want, stopWhen } = {}) {
  const b = await head(blob, 512);
  if (b[0] === 0x50 && b[1] === 0x4b) {
    const zip = await openZip(blob);
    return { kind: 'zip', storage: 'zip', entries: zip.entries, read: (e) => zip.read(e), stream: (e) => zip.stream(e), editSource: { kind: 'zip', zip } };
  }
  const gz = b[0] === 0x1f && b[1] === 0x8b;
  const tar = b.length >= 512 && latin1.decode(b.subarray(257, 262)) === 'ustar';
  if (!gz && !tar && !(b.length >= 512 && checksumOk(b))) {
    throw new Error('Formato de archivo no reconocido. Usa un .mcworld, .zip, .tar.gz o .tar.');
  }
  const useDisk = storage === 'disk' || (storage === 'auto' && !stopWhen && diskAvailable());
  const sink = useDisk ? await diskSink() : memorySink();
  let entries;
  try {
    entries = await untar(blob, gz, onProgress, new TarParser(sink, { want, stopWhen }));
  } catch (e) {
    const why = /espacio/.test(e?.message || '') ? e.message
      : `${e?.message ? e.message + '. ' : ''}Puede que el archivo esté incompleto o dañado (¿se descargó entero?).`;
    throw new Error((gz ? 'No se pudo leer el .tar.gz: ' : 'No se pudo leer el .tar: ') + why);
  }
  if (!entries.length) throw new Error(stopWhen ? 'No se encontró lo que se buscaba en el archivo.' : 'El archivo .tar no contiene ficheros.');
  return {
    kind: 'tar',
    storage: sink.kind,
    entries,
    read: async (e) => new Uint8Array(await e.blob.arrayBuffer()),
    stream: (e) => e.blob.stream(),
    editSource: { kind: 'folder', files: entries.map((e) => ({ path: e.name, file: e.blob })) },
  };
}

/** Nombre sin extensión de archivo de mundo, y si era un .mcworld. */
export function splitArchiveName(name) {
  const m = /^(.*?)(\.mcworld|\.zip|\.tar\.gz|\.tgz|\.tar)?$/i.exec(name || 'mundo');
  return { base: m[1] || 'mundo', ext: (m[2] || '').toLowerCase() === '.mcworld' ? '.mcworld' : '.zip' };
}

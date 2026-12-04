// Iconos de los objetos como en el inventario del juego, dibujados con las
// texturas del paquete de recursos oficial de Minecraft Bedrock que el usuario
// importa una vez (las texturas son de Mojang: no van con la página ni con la
// app). Con ellas se dibuja una sola imagen con todos los iconos de 32×32
// («atlas») que se guarda en este dispositivo (IndexedDB).
//
// data/item_icons.json dice qué imagen usa cada objeto:
//   ["i", ruta]                 icono plano (objetos)
//   ["x", ruta]                 planta, antorcha… (también plano)
//   ["b", arriba, lado, frente] bloque dibujado como un cubo

import { openZip } from './zip.js';
import { RENAMED } from './search.js';

const CELL = 32;
const COLS = 32;
const FORMAT = 1; // cambia si cambia cómo se dibuja el atlas
const DB_NAME = 'hardlands-icons';
const STORE = 'atlas';

let current = null; // { url, map: Map(id → casilla), cols, name, count }

// ---------------------------------------------------------------- guardar

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

function use(saved) {
  if (current?.url) URL.revokeObjectURL(current.url);
  current = {
    url: URL.createObjectURL(saved.blob),
    map: new Map(Object.entries(saved.map)),
    cols: saved.cols,
    rows: saved.rows,
    name: saved.name,
    count: saved.count,
  };
  const root = document.documentElement.style;
  root.setProperty('--atlas', `url("${current.url}")`);
  root.setProperty('--atlas-cols', String(saved.cols));
  root.setProperty('--atlas-rows', String(saved.rows));
  return current;
}

/** Carga el atlas guardado (o null si todavía no se han importado texturas). */
export async function loadAtlas() {
  try {
    const saved = await tx('readonly', (s) => s.get('atlas'));
    return saved && saved.format === FORMAT ? use(saved) : null;
  } catch {
    return null;
  }
}

export async function clearAtlas() {
  try {
    await tx('readwrite', (s) => s.delete('atlas'));
  } catch {
    /* sin almacenamiento */
  }
  if (current?.url) URL.revokeObjectURL(current.url);
  current = null;
  document.documentElement.style.removeProperty('--atlas');
}

export function atlasInfo() {
  return current ? { name: current.name, count: current.count, cols: current.cols, rows: current.rows } : null;
}

/** Casilla del atlas de un objeto ("minecraft:diamond"), o -1 si no tiene. */
export function iconCell(id) {
  if (!current) return -1;
  const short = id.startsWith('minecraft:') ? id.slice(10) : id.includes(':') ? null : id;
  if (short == null) return -1;
  return current.map.get(short) ?? current.map.get(RENAMED[short]) ?? -1;
}

// ---------------------------------------------------------------- leer el paquete

/** Rutas (sin extensión) que hacen falta. */
function wantedPaths(icons) {
  const s = new Set();
  for (const v of Object.values(icons)) for (const p of v.slice(1)) s.add(p);
  return s;
}

/** Busca la carpeta del paquete (la que tiene textures/) con más imágenes útiles. */
function findRoot(names, wanted) {
  const set = new Set(names);
  const roots = new Set();
  for (const n of names) {
    const i = n.indexOf('textures/');
    if (i >= 0 && (i === 0 || n[i - 1] === '/')) roots.add(n.slice(0, i));
  }
  let best = null;
  let bestScore = -1;
  let bestHits = 0;
  for (const r of roots) {
    let hits = 0;
    for (const p of wanted) if (set.has(r + p + '.png') || set.has(r + p + '.tga')) hits++;
    const score = hits * 4 + (r.includes('resource_pack') ? 1 : 0) - (r.includes('behavior') ? 2 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = r;
      bestHits = hits;
    }
  }
  return { root: best, hits: bestHits, set };
}

const NOT_A_PACK = 'Este archivo no parece el paquete de recursos de Minecraft Bedrock: no tiene las texturas de los objetos (carpeta textures/items y textures/blocks).';

/** Fuente de imágenes de un .zip/.mcpack elegido en la página. */
async function zipSource(blob, wanted, onStatus, depth = 0) {
  const zip = await openZip(blob);
  const byName = new Map(zip.entries.map((e) => [e.name, e]));
  const { root, hits, set } = findRoot([...byName.keys()], wanted);
  if (hits < 50 && depth === 0) {
    // el paquete puede venir dentro de otro zip
    const inner = zip.entries
      .filter((e) => /\.(zip|mcpack)$/i.test(e.name) && !/behavior/i.test(e.name) && e.size > 0 && e.size < 900e6)
      .sort((a, b) => (/resource/i.test(b.name) - /resource/i.test(a.name)) || b.size - a.size)
      .slice(0, 3);
    for (const e of inner) {
      onStatus(`Abriendo ${e.name.split('/').pop()}…`);
      try {
        const src = await zipSource(new Blob([await zip.read(e)]), wanted, onStatus, depth + 1);
        if (src) return src;
      } catch {
        /* no era un zip */
      }
    }
  }
  if (hits < 50) {
    if (depth) return null;
    throw new Error(NOT_A_PACK);
  }
  return {
    count: hits,
    async get(path) {
      for (const ext of ['png', 'tga']) {
        if (set.has(root + path + '.' + ext)) return { ext, bytes: await zip.read(byName.get(root + path + '.' + ext)) };
      }
      return null;
    },
  };
}

/** Fuente de imágenes del archivo que prepara la app de Android (ver TexturePack.kt). */
function packBinSource(buffer) {
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'HLPK') throw new Error('Las texturas de la app no son válidas.');
  const len = dv.getUint32(8, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + len)));
  const base = 12 + len;
  const files = new Map(head.files.map(([p, ext, off, n]) => [p, { ext, off, n }]));
  return {
    name: head.name,
    count: files.size,
    async get(path) {
      const f = files.get(path);
      return f ? { ext: f.ext, bytes: bytes.subarray(base + f.off, base + f.off + f.n) } : null;
    },
  };
}

// ---------------------------------------------------------------- imágenes

/** TGA sin comprimir o RLE, 24/32 bits → {w, h, data RGBA}. */
export function decodeTga(b) {
  const type = b[2];
  const w = b[12] | (b[13] << 8);
  const h = b[14] | (b[15] << 8);
  const bpp = b[16] >> 3;
  if (!(type === 2 || type === 10) || (bpp !== 3 && bpp !== 4) || !w || !h) throw new Error('TGA no admitido');
  const topDown = (b[17] & 0x20) !== 0;
  const out = new Uint8ClampedArray(w * h * 4);
  let p = 18 + b[0];
  let n = 0;
  const put = (q) => {
    const y = Math.floor(n / w);
    const x = n % w;
    const o = ((topDown ? y : h - 1 - y) * w + x) * 4;
    out[o] = b[q + 2];
    out[o + 1] = b[q + 1];
    out[o + 2] = b[q];
    out[o + 3] = bpp === 4 ? b[q + 3] : 255;
    n++;
  };
  while (n < w * h && p < b.length) {
    if (type === 10) {
      const c = b[p++];
      const run = (c & 127) + 1;
      if (c & 128) {
        for (let i = 0; i < run && n < w * h; i++) put(p);
        p += bpp;
      } else {
        for (let i = 0; i < run && n < w * h; i++, p += bpp) put(p);
      }
    } else {
      put(p);
      p += bpp;
    }
  }
  return { w, h, data: out };
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

async function decodePng(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const c = canvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  return { w: c.width, h: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data };
}

const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];

// Colores con los que el juego tiñe algunas texturas grises.
const TINTS = [
  [/^textures\/blocks\/grass_side$/, '#79c05a', 'block'], // el canal alfa marca la parte de hierba
  [/^textures\/items\/leather_/, '#a06540', 'item'],
  [/^textures\/items\/fireworks_charge$/, null, 'item'],
];
// Recortes de texturas de entidades (en píxeles de una textura de 64 de ancho):
// el escudo y la cara de las cabezas; el segundo recorte es el «sombrero» (capa de encima).
const FACE = [8, 8, 8, 8, 40, 8];
const CROPS = {
  'textures/entity/shield': [2, 2, 10, 20],
  'textures/entity/skeleton/skeleton': FACE,
  'textures/entity/skeleton/wither_skeleton': FACE,
  'textures/entity/zombie/zombie': FACE,
  'textures/entity/creeper/creeper': FACE,
  'textures/entity/steve': FACE,
  'textures/entity/piglin/piglin': [8, 8, 10, 8],
};

/** Imagen ya lista: recortada al primer fotograma y teñida si hace falta → canvas. */
function prepare(path, img) {
  let { w, h, data } = img;
  data = new Uint8ClampedArray(data);
  const tint = TINTS.find(([re]) => re.test(path));
  if (tint) {
    const [, color, mode] = tint;
    const c = color ? hex(color) : null;
    // en las .tga del juego el alfa dice qué se tiñe: 255 = teñir, 1-254 = dejar igual
    let mask = mode === 'block';
    if (mode === 'item') for (let i = 3; i < data.length; i += 4) if (data[i] > 0 && data[i] < 32) mask = true;
    if (mask) {
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (mode === 'item' && a === 0) continue;
        if (c && (mode === 'block' ? a > 0 : a === 255)) {
          const k = mode === 'block' ? a / 255 : 1;
          for (let j = 0; j < 3; j++) data[i + j] = data[i + j] * (1 - k) + (data[i + j] * c[j] / 255) * k;
        }
        data[i + 3] = 255;
      }
    }
  }
  const src = canvas(w, h);
  src.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0);
  // primer fotograma de las animadas (tiras verticales) o el recorte
  const crop = CROPS[path];
  if (!crop) {
    const s = Math.min(w, h);
    const c = canvas(s, s);
    c.getContext('2d').drawImage(src, 0, 0, s, s, 0, 0, s, s);
    return c;
  }
  const k = w / 64;
  const [sx, sy, sw, sh, hx, hy] = crop.map((v) => v * k);
  const c = canvas(sw, sh);
  const ctx = c.getContext('2d');
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
  if (hx != null) ctx.drawImage(src, hx, hy, sw, sh, 0, 0, sw, sh);
  return c;
}

/** Copia oscurecida de una cara del cubo. */
function shade(c, f) {
  const out = canvas(c.width, c.height);
  const ctx = out.getContext('2d');
  ctx.drawImage(c, 0, 0);
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = `rgba(0,0,0,${1 - f})`;
  ctx.fillRect(0, 0, c.width, c.height);
  return out;
}

function drawFlat(ctx, x, y, c) {
  const s = Math.max(c.width, c.height);
  const k = CELL / s;
  const w = Math.round(c.width * k);
  const h = Math.round(c.height * k);
  ctx.drawImage(c, x + (CELL - w) / 2, y + (CELL - h) / 2, w, h);
}

function drawCube(ctx, x, y, top, left, right) {
  const face = (c, a, b, cc, d, e, f) => {
    ctx.setTransform(a / c.width, b / c.width, cc / c.height, d / c.height, x + e, y + f);
    ctx.drawImage(c, 0, 0);
  };
  // cubo isométrico: arriba (1,8)-(16,1)-(31,8)-(16,15); izquierda y derecha 16 px de alto
  face(top, 15, -7, 15, 7, 1, 8.5);
  face(shade(left, 0.82), 15, 7, 0, 16, 1, 8.5);
  face(shade(right, 0.64), 15, -7, 0, 16, 16, 15.5);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/**
 * Dibuja el atlas con las imágenes de `source` y lo guarda.
 * onStatus(texto) informa de cómo va.
 */
async function build(source, name, onStatus) {
  onStatus('Leyendo la lista de iconos…');
  const icons = await (await fetch(new URL('../data/item_icons.json', import.meta.url))).json();
  const cache = new Map();
  const image = async (path) => {
    if (cache.has(path)) return cache.get(path);
    let c = null;
    try {
      const f = await source.get(path);
      if (f) c = prepare(path, f.ext === 'tga' ? decodeTga(f.bytes) : await decodePng(f.bytes));
    } catch {
      c = null;
    }
    cache.set(path, c);
    return c;
  };

  const cells = new Map(); // dibujo → casilla (varios objetos pueden compartir dibujo)
  const map = {};
  const entries = Object.entries(icons);
  const rows = Math.ceil(entries.length / COLS);
  const atlas = canvas(COLS * CELL, rows * CELL);
  const ctx = atlas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  let n = 0;
  let done = 0;
  for (const [id, spec] of entries) {
    if (++done % 100 === 0) {
      onStatus(`Dibujando iconos… ${Math.round((done / entries.length) * 100)} %`);
      await new Promise((r) => setTimeout(r, 0));
    }
    const key = spec.join('|');
    if (cells.has(key)) {
      map[id] = cells.get(key);
      continue;
    }
    const imgs = await Promise.all(spec.slice(1).map(image));
    if (imgs.some((c) => !c)) continue;
    const x = (n % COLS) * CELL;
    const y = Math.floor(n / COLS) * CELL;
    if (spec[0] === 'b') drawCube(ctx, x, y, imgs[0], imgs[1], imgs[2]);
    else drawFlat(ctx, x, y, imgs[0]);
    cells.set(key, n);
    map[id] = n;
    n++;
  }
  if (n < 50) throw new Error(NOT_A_PACK);
  // solo las filas usadas
  const used = canvas(COLS * CELL, Math.ceil(n / COLS) * CELL);
  used.getContext('2d').drawImage(atlas, 0, 0);
  onStatus('Guardando…');
  const blob = await new Promise((r) => used.toBlob(r, 'image/png'));
  if (!blob) throw new Error('No se pudo crear la imagen de los iconos.');
  const saved = { format: FORMAT, blob, map, cols: COLS, rows: Math.ceil(n / COLS), name, count: Object.keys(map).length };
  try {
    await tx('readwrite', (s) => s.put(saved, 'atlas'));
  } catch {
    /* sin almacenamiento: dura hasta cerrar */
  }
  return use(saved);
}

/** Importar desde un .zip/.mcpack elegido en la página. */
export async function importPackFile(file, onStatus = () => {}) {
  onStatus('Abriendo el paquete…');
  const icons = await (await fetch(new URL('../data/item_icons.json', import.meta.url))).json();
  const source = await zipSource(file, wantedPaths(icons), onStatus);
  return build(source, file.name, onStatus);
}

/** Importar lo que ha sacado la app de Android del paquete (url de pack.bin). */
export async function importPackBin(url, onStatus = () => {}) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('No se pudieron leer las texturas de la app.');
  const source = packBinSource(await res.arrayBuffer());
  return build(source, source.name, onStatus);
}

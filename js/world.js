// Convierte la base de datos de un mundo Bedrock en un índice de objetos:
// dónde está cada objeto (contenedor, entidad o jugador) y cuántos hay.

import { scanLevelDbNewestFirst, keyToString, keyTable } from './leveldb.js';
import { itemBuilder } from './itemindex.js';
import { readNbt, readNbtList } from './nbt.js';

const TAG_BLOCK_ENTITY = 49; // 0x31
const TAG_ENTITY = 50; // 0x32 (formato antiguo, antes de 1.18.30)

const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));
const P_ACTOR = ascii('actorprefix');
const P_DIGP = ascii('digp');
const P_PLAYER = ascii('player_');
const P_LOCAL = ascii('~local_player');

function startsWith(key, prefix) {
  if (key.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (key[i] !== prefix[i]) return false;
  return true;
}

function i32(bytes, pos) {
  return bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16) | (bytes[pos + 3] << 24);
}

function isChunkTag(key) {
  if (key.length === 9) return key[8] === TAG_BLOCK_ENTITY || key[8] === TAG_ENTITY;
  if (key.length === 13) {
    const dim = i32(key, 8);
    return (dim === 1 || dim === 2) && (key[12] === TAG_BLOCK_ENTITY || key[12] === TAG_ENTITY);
  }
  return false;
}

// ---------------------------------------------------------------- zona de búsqueda

export const MAX_RADIUS = 8000;

/**
 * Zona de búsqueda: círculo de radio `r` bloques alrededor de (x, z) en la
 * dimensión `dim` (0 mundo normal, 1 Nether, 2 End). null = todo el mundo.
 */
export function makeArea(area) {
  if (!area) return null;
  const x = Math.round(Number(area.x));
  const z = Math.round(Number(area.z));
  const r = Math.round(Number(area.r));
  const dim = Number(area.dim) || 0;
  if (![x, z, r].every(Number.isFinite)) throw new Error('Coordenadas o radio no válidos.');
  if (r < 1 || r > MAX_RADIUS) throw new Error(`El radio debe estar entre 1 y ${MAX_RADIUS} bloques.`);
  if (![0, 1, 2].includes(dim)) throw new Error('Dimensión no válida.');
  return { x, z, r, dim };
}

/** ¿Está el bloque (x, z) de la dimensión `dim` dentro de la zona? */
export function inArea(area, dim, x, z) {
  if (!area) return true;
  if (dim !== area.dim || x == null || z == null) return false;
  const dx = x + 0.5 - (area.x + 0.5);
  const dz = z + 0.5 - (area.z + 0.5);
  return dx * dx + dz * dz <= area.r * area.r;
}

/** ¿Toca el chunk (cx, cz) la zona? (distancia del centro del círculo al cuadrado del chunk) */
export function chunkInArea(area, dim, cx, cz) {
  if (!area) return true;
  if (dim !== area.dim) return false;
  const px = area.x + 0.5;
  const pz = area.z + 0.5;
  const nx = Math.max(cx * 16, Math.min(px, cx * 16 + 16));
  const nz = Math.max(cz * 16, Math.min(pz, cz * 16 + 16));
  return (nx - px) ** 2 + (nz - pz) ** 2 <= area.r * area.r;
}

/** Distancia en bloques (horizontal) desde el centro de la zona. */
export function areaDistance(area, x, z) {
  return Math.round(Math.hypot(x - area.x, z - area.z));
}

function chunkOfKey(key) {
  return { cx: i32(key, 0), cz: i32(key, 4), dim: key.length === 13 ? i32(key, 8) : 0 };
}

/** Claves que interesan al buscador (opcionalmente solo las de la zona). */
export function wantKeyIn(area) {
  if (!area) return wantKey;
  return (key) => {
    if (isChunkTag(key)) {
      const { cx, cz, dim } = chunkOfKey(key);
      return chunkInArea(area, dim, cx, cz);
    }
    return wantKey(key);
  };
}

// Prefijos de las claves que no son de chunks (ver wantKey).
const OTHER_PREFIXES = [P_ACTOR, P_DIGP, P_PLAYER, P_LOCAL].map((p) => Uint8Array.from(p));

function cmp(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** ¿Puede haber alguna clave que empiece por `p` entre lo y hi? */
function rangeHasPrefix(lo, hi, p) {
  if (cmp(hi, p) < 0) return false; // hi < p: todo el rango está antes
  if (!lo) return true;
  return cmp(lo.subarray(0, p.length), p) <= 0; // lo no está después de todas las claves «p…»
}

// Número sin signo cuyo orden es el de los 4 bytes little-endian de `v` (así
// se ordenan las claves de LevelDB, byte a byte).
const leOrder = (v) => (((v & 255) << 24) | (((v >>> 8) & 255) << 16) | (((v >>> 16) & 255) << 8) | ((v >>> 24) & 255)) >>> 0;
// Los 4 primeros bytes de `key` desde `at` como número (rellenando con ceros).
const beAt = (key, at) => (((key[at] ?? 0) << 24) | ((key[at + 1] ?? 0) << 16) | ((key[at + 2] ?? 0) << 8) | (key[at + 3] ?? 0)) >>> 0;

/**
 * Claves de contenedores y entidades de los chunks de la zona, en el orden de
 * LevelDB, para poder preguntar «¿cuál es la primera clave de la zona ≥ k?»
 * sin tener la lista entera (puede haber ~800 000 chunks con radio 8000).
 */
function areaKeys(area) {
  const cmin = Math.floor((area.x - area.r) / 16);
  const cmax = Math.floor((area.x + area.r) / 16);
  const xs = [];
  for (let cx = cmin; cx <= cmax; cx++) {
    const zs = [];
    for (let cz = Math.floor((area.z - area.r) / 16); cz <= Math.floor((area.z + area.r) / 16); cz++) {
      if (chunkInArea(area, area.dim, cx, cz)) zs.push(leOrder(cz));
    }
    if (zs.length) xs.push({ cx, key: leOrder(cx), zs: Uint32Array.from(zs).sort() });
  }
  xs.sort((a, b) => a.key - b.key);
  const suffixes = area.dim === 0
    ? [[TAG_BLOCK_ENTITY], [TAG_ENTITY]]
    : [[area.dim, 0, 0, 0, TAG_BLOCK_ENTITY], [area.dim, 0, 0, 0, TAG_ENTITY]];
  const make = (xi, zi, si) => {
    const out = new Uint8Array(8 + suffixes[si].length);
    const v = new DataView(out.buffer);
    v.setUint32(0, xs[xi].key); // key = bytes little-endian leídos como big-endian
    v.setUint32(4, xs[xi].zs[zi]);
    out.set(suffixes[si], 8);
    return out;
  };
  const firstGE = (arr, v, get = (i) => arr[i]) => {
    let a = 0;
    let b = arr.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (get(m) < v) a = m + 1;
      else b = m;
    }
    return a;
  };
  /** Primera clave de la zona ≥ lo (null = no hay). */
  return function next(lo) {
    if (!xs.length) return null;
    if (!lo) return make(0, 0, 0);
    const lx = beAt(lo, 0);
    let xi = firstGE(xs, lx, (i) => xs[i].key);
    if (xi < xs.length && xs[xi].key === lx && lo.length > 4) {
      const zs = xs[xi].zs;
      const lz = beAt(lo, 4);
      let zi = firstGE(zs, lz);
      if (zi < zs.length && zs[zi] === lz && lo.length > 8) {
        for (let si = 0; si < suffixes.length; si++) {
          const k = make(xi, zi, si);
          if (cmp(lo, k) <= 0) return k;
        }
        zi++;
      }
      if (zi < zs.length) return make(xi, zi, 0);
      xi++;
    }
    return xi < xs.length ? make(xi, 0, 0) : null;
  };
}

/**
 * Filtro de bloques para el lector de LevelDB: decide, solo con el rango de
 * claves del bloque (sin descomprimirlo), si puede contener algo que interese:
 * contenedores y entidades de un chunk (de la zona, si la hay), entidades
 * nuevas y jugadores. Con una zona se saltan todos los bloques que solo tienen
 * chunks de fuera: cuanto más pequeña sea respecto al mundo, más rápido.
 */
export function blockFilterFor(area) {
  const next = area ? areaKeys(area) : null;
  const cand = new Uint8Array(13);
  const inRange = (lo, hi, k) => (!lo || cmp(lo, k) <= 0) && cmp(k, hi) <= 0;
  return (lo, hi) => {
    for (const p of OTHER_PREFIXES) if (rangeHasPrefix(lo, hi, p)) return true;
    if (next) {
      const k = next(lo);
      return !!k && cmp(k, hi) <= 0;
    }
    if (!lo || lo.length < 8 || hi.length < 8) return true;
    for (let i = 0; i < 8; i++) if (lo[i] !== hi[i]) return true; // abarca varios chunks
    // Todas las claves del bloque son del mismo chunk (mismos 8 primeros bytes):
    // las únicas que interesan son X Z 49|50 y X Z dim 49|50 (Nether y End).
    cand.set(lo.subarray(0, 8));
    for (const dim of [0, 1, 2]) {
      let k;
      if (dim === 0) {
        k = cand.subarray(0, 9);
      } else {
        cand[8] = dim;
        cand[9] = cand[10] = cand[11] = 0;
        k = cand;
      }
      for (const tag of [TAG_BLOCK_ENTITY, TAG_ENTITY]) {
        k[k.length - 1] = tag;
        if (inRange(lo, hi, k)) return true;
      }
    }
    return false;
  };
}

export function wantKey(key) {
  if (isChunkTag(key)) return true;
  const c = key[0];
  if (c === 0x61) return key.length === 19 && startsWith(key, P_ACTOR); // a
  if (c === 0x64) return (key.length === 12 || key.length === 16) && startsWith(key, P_DIGP); // d
  if (c === 0x70) return startsWith(key, P_PLAYER); // p
  if (c === 0x7e) return startsWith(key, P_LOCAL); // ~
  return false;
}

function hex(bytes, start, end) {
  let s = '';
  for (let i = start; i < end; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

// Claves que contienen objetos que NO son posesiones reales (p. ej. las
// ofertas de comercio de los aldeanos).
const EXCLUDED_KEYS = new Set(['Offers', 'persistingOffers', 'Recipes', 'buyA', 'buyB', 'sell']);

function isItem(o) {
  return (
    typeof o.Name === 'string' &&
    o.Name !== '' &&
    o.Name !== 'minecraft:air' &&
    typeof o.Count === 'number' &&
    o.Count > 0
  );
}

function num(v) {
  return typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : undefined;
}

function itemInfo(o) {
  const tag = o.tag && typeof o.tag === 'object' ? o.tag : null;
  const info = { id: o.Name, count: o.Count };
  const dmg = num(o.Damage);
  if (dmg) info.damage = dmg;
  if (tag) {
    const custom = tag.display && typeof tag.display.Name === 'string' ? tag.display.Name : null;
    if (custom) info.name = custom;
    if (Array.isArray(tag.ench) && tag.ench.length) {
      info.ench = tag.ench
        .filter((e) => e && typeof e === 'object')
        .map((e) => [num(e.id) ?? -1, num(e.lvl) ?? 0]);
    }
  }
  return info;
}

/**
 * Recorre un NBT y llama a emit(item, via, section) por cada objeto.
 * `via` = lista de ids de los objetos que lo contienen (p. ej. una caja de
 * shulker dentro de un cofre). `section` = clave de primer nivel
 * (Inventory, Armor, EnderChestInventory, Items...).
 */
export function collectItems(node, emit, via = [], section = null, depth = 0) {
  if (depth > 64 || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const el of node) if (el && typeof el === 'object') collectItems(el, emit, via, section, depth + 1);
    return;
  }
  if (isItem(node)) {
    emit(itemInfo(node), via, section);
    const inner = [...via, node.Name];
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object' && !EXCLUDED_KEYS.has(k)) collectItems(v, emit, inner, section, depth + 1);
    }
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    if (!v || typeof v !== 'object' || EXCLUDED_KEYS.has(k)) continue;
    collectItems(v, emit, via, section ?? k, depth + 1);
  }
}

function floorPos(pos) {
  if (!Array.isArray(pos) || pos.length < 3) return null;
  const v = pos.map((n) => Math.floor(Number(n)));
  return v.every(Number.isFinite) ? v : null;
}

/** Busca mundos dentro de una lista de rutas (de un ZIP o una carpeta). */
export function findWorlds(paths) {
  const prefixes = new Map();
  for (const p of paths) {
    const m = /^(.*\/)?db\/[^/]+$/.exec(p);
    if (!m) continue;
    const prefix = m[1] || '';
    prefixes.set(prefix, (prefixes.get(prefix) || 0) + 1);
  }
  return [...prefixes.keys()];
}

/**
 * Escanea un mundo.
 * @param files Array<{path, size, read()}> rutas relativas (con "/").
 * @param prefix carpeta del mundo dentro de `files` ('' si está en la raíz).
 */
export async function scanWorld(files, prefix = '', { onProgress = () => {}, onStatus = () => {}, area = null, skipBlocks = true } = {}) {
  area = makeArea(area);
  const dbPrefix = prefix + 'db/';
  const dbFiles = files
    .filter((f) => f.path.startsWith(dbPrefix) && !f.path.slice(dbPrefix.length).includes('/'))
    .map((f) => ({ name: f.path.slice(dbPrefix.length), size: f.size, read: f.read, stream: f.stream }));
  if (!dbFiles.length) throw new Error('No se encontró la carpeta db/ del mundo.');

  let worldName = '';
  const levelname = files.find((f) => f.path === prefix + 'levelname.txt');
  if (levelname) {
    try {
      worldName = new TextDecoder().decode(await levelname.read()).trim();
    } catch {
      /* sin nombre */
    }
  }
  if (!worldName) worldName = prefix.replace(/\/$/, '').split('/').pop() || 'Mundo';

  // Se procesa cada dato según se lee y se suelta (antes se guardaban todos los
  // contenedores y entidades del mundo en memoria: en mundos de varios GB eso
  // cerraba la página). Solo se recuerdan las claves ya vistas: se lee en el
  // orden de LevelDB (lo más nuevo primero), así que la primera versión de cada
  // clave es la actual.
  onStatus('Buscando objetos en el mundo…');
  const warnings = [];
  const locations = [];
  const locIndex = new Map();
  const items = itemBuilder();
  const players = [];
  const stats = { containers: 0, entities: 0, players: 0, lootChests: 0, stacks: 0, total: 0, errors: 0 };

  const location = (key, data) => {
    let i = locIndex.get(key);
    if (i === undefined) {
      i = locations.length;
      locations.push(data);
      locIndex.set(key, i);
    }
    return i;
  };

  const add = (info, loc, via) => {
    items.add(info, loc, via);
    stats.stacks++;
    stats.total += info.count;
  };

  // Entidades con objetos: se guardan sus objetos y la posición; la lista se
  // completa con la dimensión (de las claves digp) al final.
  const entityLoc = (nbt, dim, pos) => {
    const type = typeof nbt.identifier === 'string' ? nbt.identifier : 'desconocida';
    const base = { kind: 'entity', type, dim, x: pos?.[0], y: pos?.[1], z: pos?.[2] };
    if (typeof nbt.CustomName === 'string' && nbt.CustomName) base.label = nbt.CustomName;
    return { key: `e|${nbt.UniqueID ?? Math.random()}|${type}|${pos}`, base };
  };
  const handleEntity = (nbt, dim) => {
    if (!nbt || typeof nbt !== 'object') return;
    const pos = floorPos(nbt.Pos);
    if (area && !inArea(area, dim, pos?.[0], pos?.[2])) return;
    const { key, base } = entityLoc(nbt, dim, pos);
    let found = 0;
    collectItems(nbt, (info, via) => {
      add(info, location(key + '|' + dim, base), via);
      found++;
    });
    if (found) stats.entities++;
  };
  const pendingActors = new Map(); // id → { nbt resumido, objetos }
  const actorDim = new Map(); // id → dimensión (solo Nether y End; lo demás es 0)

  const seen = keySet();
  const handle = (k, value) => {
    const len = k.length;
    const isChunk = (len === 9 || len === 13) && !k.startsWith('~') && !k.startsWith('play');
    if (isChunk) {
      const kb = Uint8Array.from(k, (c) => c.charCodeAt(0));
      const dim = len === 13 ? i32(kb, 8) : 0;
      const tag = kb[len - 1];
      const list = readNbtList(value);
      if (tag === TAG_BLOCK_ENTITY) {
        for (const be of list) {
          if (!be || typeof be !== 'object') continue;
          const type = typeof be.id === 'string' ? be.id : 'Bloque';
          const x = num(be.x);
          const y = num(be.y);
          const z = num(be.z);
          if (area && !inArea(area, dim, x, z)) continue;
          if (be.LootTable && !(Array.isArray(be.Items) && be.Items.length)) stats.lootChests++;
          const base = { kind: 'container', type, dim, x, y, z };
          if (typeof be.CustomName === 'string' && be.CustomName) base.label = be.CustomName;
          let found = 0;
          collectItems(be, (info, via) => {
            add(info, location(`c|${dim}|${x}|${y}|${z}|${type}`, base), via);
            found++;
          });
          if (found) stats.containers++;
        }
      } else {
        for (const ent of list) handleEntity(ent, dim);
      }
    } else if (k.startsWith('digp')) {
      const dim = len === 16 ? i32(Uint8Array.from(k, (c) => c.charCodeAt(0)), 12) : 0;
      if (dim) for (let p = 0; p + 8 <= value.length; p += 8) actorDim.set(hex(value, p, p + 8), dim);
    } else if (k.startsWith('actorprefix')) {
      const nbt = readNbt(value);
      if (!nbt || typeof nbt !== 'object') return;
      const found = [];
      collectItems(nbt, (info, via) => found.push([info, via]));
      if (!found.length) return; // la mayoría de las entidades no llevan nada
      const id = hex(Uint8Array.from(k.slice(11), (c) => c.charCodeAt(0)), 0, 8);
      const pos = floorPos(nbt.Pos);
      pendingActors.set(id, { ...entityLoc(nbt, 0, pos), pos, found });
    } else if (k === '~local_player' || k.startsWith('player_server_')) {
      const nbt = readNbt(value);
      if (!nbt) return;
      const pos = floorPos(nbt.Pos);
      const dim = num(nbt.DimensionId) ?? 0;
      const player = {
        id: k,
        local: k === '~local_player',
        dim,
        x: pos?.[0],
        y: pos != null ? pos[1] - 1 : undefined, // Pos es la altura de los ojos aprox.
        z: pos?.[2],
        stacks: 0,
        total: 0,
      };
      if (area && !inArea(area, dim, player.x, player.z)) return;
      players.push(player);
      stats.players++;
      collectItems(nbt, (info, via, section) => {
        const loc = location(`p|${k}|${section}`, { kind: 'player', player: k, section: section || 'Inventory', dim, x: player.x, y: player.y, z: player.z });
        add(info, loc, via);
        player.stacks++;
        player.total += info.count;
      });
    }
  };

  await scanLevelDbNewestFirst(dbFiles, {
    wantKey: wantKeyIn(area),
    blockFilter: skipBlocks ? blockFilterFor(area) : null,
    sortLogs: false,
    onWarning: (msg) => warnings.push(msg),
    onProgress: (p, detail) =>
      onProgress(p * 0.99, detail != null ? `${detail} · ${seen.size} claves · ${items.length} objetos · ${pendingActors.size} entidades` : null),
    onEntry: (key, seq, value) => {
      if (!seen.add(key)) return; // versión antigua
      if (!value) return; // borrada
      const k = keyToString(key);
      try {
        handle(k, value);
      } catch (e) {
        stats.errors++;
        if (stats.errors <= 5) warnings.push(`Dato dañado en la clave ${printable(k)}: ${e.message}`);
      }
    },
  });
  seen.clear();

  for (const [id, a] of pendingActors) {
    const dim = actorDim.get(id) ?? 0;
    if (area && !inArea(area, dim, a.pos?.[0], a.pos?.[2])) continue;
    const loc = location(a.key + '|' + dim, { ...a.base, dim });
    for (const [info, via] of a.found) add(info, loc, via);
    stats.entities++;
  }
  pendingActors.clear();
  if (stats.errors > 5) warnings.push(`${stats.errors} entradas dañadas en total se han ignorado.`);

  players.sort((a, b) => (a.local === b.local ? b.total - a.total : a.local ? -1 : 1));
  onProgress(1);

  return {
    version: 2,
    worldName,
    area,
    scannedAt: Date.now(),
    items: items.done(),
    locations,
    players,
    stats,
    warnings,
  };
}

/**
 * Conjunto de claves (bytes) ya vistas, con huellas de 64 bits en vez de
 * cadenas (ver keyTable en leveldb.js): con millones de claves, cientos de MB menos.
 */
export function keySet() {
  const t = keyTable(false);
  return {
    get size() {
      return t.size;
    },
    /** Añade la clave; true si no estaba. */
    add: (key) => t.add(key),
    clear: () => t.clear(),
  };
}

function printable(k) {
  return [...k].map((c) => (c >= ' ' && c <= '~' ? c : '·')).join('').slice(0, 40);
}

export { keyToString };

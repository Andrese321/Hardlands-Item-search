// Búsqueda por nombre exacto o parecido (tolera tildes, mayúsculas y
// pequeñas faltas de ortografía) en español, inglés o por id.

import { itemAt, locAt } from './itemindex.js';

export const DIMENSIONS = { 0: 'Mundo normal', 1: 'Nether', 2: 'End' };

export const ENCHANTS = {
  0: 'Protección', 1: 'Protección contra el fuego', 2: 'Caída de pluma', 3: 'Protección contra explosiones',
  4: 'Protección contra proyectiles', 5: 'Espinas', 6: 'Respiración', 7: 'Agilidad acuática',
  8: 'Afinidad acuática', 9: 'Filo', 10: 'Castigo', 11: 'Perdición de los artrópodos', 12: 'Empuje',
  13: 'Aspecto ígneo', 14: 'Botín', 15: 'Eficiencia', 16: 'Toque de seda', 17: 'Irrompibilidad',
  18: 'Fortuna', 19: 'Poder', 20: 'Retroceso', 21: 'Llama', 22: 'Infinidad', 23: 'Suerte marina',
  24: 'Atracción', 25: 'Paso helado', 26: 'Reparación', 27: 'Maldición de ligamiento',
  28: 'Maldición de desaparición', 29: 'Empalamiento', 30: 'Propulsión acuática', 31: 'Lealtad',
  32: 'Canalización', 33: 'Disparo múltiple', 34: 'Perforación', 35: 'Carga rápida',
  36: 'Velocidad de alma', 37: 'Sigilo rápido', 38: 'Ráfaga de viento', 39: 'Densidad', 40: 'Brecha',
  41: 'Embestida',
};

// Nombres alternativos de encantamientos (inglés y otras traducciones) para la búsqueda.
const ENCHANT_ALIASES = {
  0: 'protection', 1: 'fire protection', 2: 'feather falling', 3: 'blast protection',
  4: 'projectile protection', 5: 'thorns', 6: 'respiration', 7: 'depth strider', 8: 'aqua affinity afinidad al agua',
  9: 'sharpness afilado', 10: 'smite aporrear', 11: 'bane of arthropods', 12: 'knockback derribar', 13: 'fire aspect',
  14: 'looting saqueo', 15: 'efficiency', 16: 'silk touch toque sedoso', 17: 'unbreaking irrompible', 18: 'fortune',
  19: 'power', 20: 'punch puñetazo', 21: 'flame', 22: 'infinity', 23: 'luck of the sea', 24: 'lure',
  25: 'frost walker', 26: 'mending', 27: 'curse of binding vinculacion', 28: 'curse of vanishing desvanecimiento',
  29: 'impaling empalar', 30: 'riptide corriente', 31: 'loyalty', 32: 'channeling', 33: 'multishot',
  34: 'piercing penetrante', 35: 'quick charge', 36: 'soul speed', 37: 'swift sneak', 38: 'wind burst',
  39: 'density', 40: 'breach', 41: 'lunge',
};

export const CONTAINERS = {
  Chest: 'Cofre', Barrel: 'Barril', ShulkerBox: 'Caja de Shulker', Hopper: 'Tolva', Furnace: 'Horno',
  BlastFurnace: 'Alto horno', Smoker: 'Ahumador', Dispenser: 'Dispensador', Dropper: 'Soltador',
  BrewingStand: 'Soporte para pociones', ItemFrame: 'Marco', GlowItemFrame: 'Marco luminoso',
  Lectern: 'Atril', Jukebox: 'Tocadiscos', Campfire: 'Fogata', SoulCampfire: 'Fogata de almas',
  ChiseledBookshelf: 'Librería cincelada', DecoratedPot: 'Vasija decorada', Crafter: 'Fabricador',
  BrushableBlock: 'Bloque sospechoso', Cauldron: 'Caldero', EnderChest: 'Cofre de Ender', Beacon: 'Faro',
  Shelf: 'Estante', Vault: 'Bóveda', TrialSpawner: 'Generador de desafío',
};

export const PLAYER_SECTIONS = {
  Inventory: 'Inventario', Armor: 'Armadura', Offhand: 'Mano secundaria', Mainhand: 'Mano',
  EnderChestInventory: 'Cofre de Ender', PlayerUIItems: 'Cursor / mesa de trabajo',
};

export function normalize(s) {
  return String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/§./g, '')
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim();
}

export function shortId(id) {
  return id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
}

export function prettyId(id) {
  return shortId(id)
    .split('_')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

// Bloques «técnicos» (los que se ponen con comandos o en creativo) sin nombre en la traducción oficial.
const TECH_NAMES = {
  fire: 'Fuego', soul_fire: 'Fuego de almas', water: 'Agua', flowing_water: 'Agua', lava: 'Lava', flowing_lava: 'Lava',
  bubble_column: 'Columna de burbujas', end_gateway: 'Portal de acceso del End', end_portal: 'Portal del End',
  portal: 'Portal del Nether', redstone_wire: 'Cable de redstone', glow_stick: 'Barra luminosa',
  moving_block: 'Bloque en movimiento', piston_arm_collision: 'Brazo de pistón', sticky_piston_arm_collision: 'Brazo de pistón pegajoso',
  light_block: 'Bloque de luz', cave_vines: 'Enredaderas de cueva', cave_vines_head_with_berries: 'Enredaderas de cueva con bayas',
  cave_vines_body_with_berries: 'Enredaderas de cueva con bayas', candle_cake: 'Pastel con vela', frosted_ice: 'Hielo escarchado',
  invisible_bedrock: 'Lecho de roca invisible', border_block: 'Bloque de frontera', allow: 'Bloque Permitir', deny: 'Bloque Denegar',
  camera: 'Cámara', reeds: 'Caña de azúcar', powder_snow: 'Nieve polvo', sweet_berry_bush: 'Arbusto de bayas dulces',
  pitcher_crop: 'Planta de jarra (cultivo)', torchflower_crop: 'Flor antorcha (cultivo)', unknown: 'Bloque desconocido',
  info_update: 'Bloque de actualización', info_update2: 'Bloque de actualización', reserved6: 'Bloque reservado',
  wall_sign: 'Señal de roble', standing_sign: 'Señal de roble', wall_banner: 'Estandarte', standing_banner: 'Estandarte',
  skull: 'Cabeza', unpowered_repeater: 'Repetidor de redstone', powered_repeater: 'Repetidor de redstone',
  unpowered_comparator: 'Comparador', powered_comparator: 'Comparador', lit_pumpkin: 'Calabaza iluminada',
  unlit_redstone_torch: 'Antorcha de redstone (apagada)', daylight_detector_inverted: 'Sensor de luz solar (invertido)',
};

// Nombre de un bloque técnico a partir del objeto del que viene (p. ej.
// «item.glow_frame» → marco brillante, «spruce_wall_sign» → señal de abeto).
function techLabel(s, items) {
  if (TECH_NAMES[s]) return TECH_NAMES[s];
  let m;
  if ((m = /^item\.(.+)$/.exec(s))) return items[m[1]] ?? TECH_NAMES[m[1]];
  if ((m = /^light_block_(\d+)$/.exec(s))) return `Bloque de luz (nivel ${m[1]})`;
  if ((m = /^(.+)_candle_cake$/.exec(s)) && items[`${m[1]}_candle`]) return `Pastel con ${items[`${m[1]}_candle`].toLowerCase()}`;
  if ((m = /^(.+)_(?:wall|standing)_sign$/.exec(s))) return items[`${m[1]}_sign`];
  if ((m = /^(.+)_wall_hanging_sign$/.exec(s))) return items[`${m[1]}_hanging_sign`];
  if ((m = /^lit_(.+)$/.exec(s)) && items[m[1]]) return `${items[m[1]]} (encendido)`;
  if ((m = /^(.+)_wall_(banner|fan|torch|head|skull)$/.exec(s))) return items[`${m[1]}_${m[2]}`];
  return null;
}

// Identificadores antiguos que el juego ha cambiado de nombre (los objetos guardados
// hace tiempo pueden seguir con el viejo hasta que se vuelven a cargar).
export const RENAMED = {
  chain: 'iron_chain', scute: 'turtle_scute', grass: 'grass_block', tallgrass: 'short_grass',
  yellow_flower: 'dandelion', red_flower: 'poppy', reeds: 'sugar_cane',
};

export function itemLabel(id, names) {
  if (!id.startsWith('minecraft:')) return prettyId(id);
  const s = shortId(id);
  const items = names?.items ?? {};
  return items[s] || items[RENAMED[s]] || techLabel(s, items) || prettyId(id);
}

export function entityLabel(id, names) {
  const s = shortId(id);
  return (id.startsWith('minecraft:') && names?.entities?.[s]) || prettyId(id);
}

export function enchantLabel(id, lvl) {
  const name = ENCHANTS[id] ?? `Encantamiento ${id}`;
  const roman = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][lvl] ?? String(lvl);
  return roman ? `${name} ${roman}` : name;
}

function levenshtein(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

function wordSimilarity(q, w) {
  if (w.startsWith(q)) return 1;
  const max = q.length <= 4 ? 1 : q.length <= 7 ? 2 : 3;
  // compara con la palabra entera y con su comienzo (por si aún se está escribiendo)
  const d = Math.min(levenshtein(q, w, max), levenshtein(q, w.slice(0, q.length), max));
  if (d > max) return 0;
  return 1 - d / Math.max(q.length, 1);
}

/** Puntuación 0..1 de lo bien que `text` (normalizado) encaja con `q` (normalizado). */
export function score(q, text) {
  if (!q || !text) return 0;
  if (text === q) return 1;
  if (text.startsWith(q)) return 0.94;
  if ((' ' + text).includes(' ' + q)) return 0.9;
  if (text.includes(q)) return 0.8;
  const qw = q.split(' ');
  const tw = text.split(' ');
  if (qw.every((t) => tw.some((w) => w.startsWith(t)))) return 0.78;
  // Parecido: cada palabra de la búsqueda debe parecerse a alguna del nombre.
  let sum = 0;
  for (const t of qw) {
    if (t.length < 3) {
      if (!tw.some((w) => w.startsWith(t))) return 0;
      sum += 1;
      continue;
    }
    let best = 0;
    for (const w of tw) best = Math.max(best, wordSimilarity(t, w));
    if (best < 0.6) return 0;
    sum += best;
  }
  return 0.45 + 0.3 * (sum / qw.length);
}

export const EXACT = 0.88;
const MIN_SCORE = 0.55;

/**
 * Prepara textos de búsqueda para un índice (una vez por mundo).
 */
// Nombres que se usan al hablar aunque la traducción oficial sea otra.
const WORD_ALIASES = [[/inframundita/g, 'netherita'], [/inframundo/g, 'nether']];
function aliasesOf(label) {
  const n = normalize(label);
  const out = [];
  for (const [re, word] of WORD_ALIASES) if (re.test(n)) out.push(n.replace(re, word));
  return out.filter((t) => t !== n);
}

export function prepare(index, names) {
  const ids = new Map();
  for (const id of index.items.ids) {
    if (!ids.has(id)) {
      const label = itemLabel(id, names);
      ids.set(id, {
        label,
        texts: [...new Set([normalize(label), normalize(prettyId(id)), normalize(id), ...aliasesOf(label)])],
      });
    }
  }
  return { ids };
}

function enchantText(ench) {
  return normalize(ench.map(([id]) => `${ENCHANTS[id] ?? ''} ${ENCHANT_ALIASES[id] ?? ''}`).join(' '));
}

/**
 * @returns Array<{id,label,score,exact,reason,total,records:[número de montón...]}>
 */
/**
 * ¿Está el sitio alrededor del jugador? near = {player, dim, x, z, r, circles?}:
 * cuenta lo que lleva ese jugador (inventario, cofre de Ender…) y los
 * contenedores y entidades a r bloques o menos (en horizontal) de su última
 * posición o del centro de cualquiera de los círculos añadidos (los de los
 * jugadores que había dentro del primero). Los demás jugadores no: salen
 * aparte, en «Jugadores cerca».
 */
export function isNear(near, loc) {
  if (loc.kind === 'player') return loc.player === near.player;
  if (loc.x == null || loc.dim !== near.dim) return false;
  const r2 = near.r * near.r;
  for (const c of near.circles ?? [near]) {
    const dx = loc.x - c.x;
    const dz = loc.z - c.z;
    if (dx * dx + dz * dz <= r2) return true;
  }
  return false;
}

/** Distancia en horizontal (bloques) entre el jugador y un sitio; Infinity si no se sabe o es otra dimensión. */
export function nearDistance(near, loc) {
  if (loc.x == null || near.x == null || loc.dim !== near.dim) return Infinity;
  return Math.hypot(loc.x - near.x, loc.z - near.z);
}

/**
 * Círculos de la búsqueda: el del jugador y, si `extend`, uno igual alrededor de
 * cada jugador cuya última posición está dentro del primero (lo del principio se queda).
 */
export function nearCircles(near, players, extend = true) {
  const circles = [{ x: near.x, z: near.z, player: near.player }];
  if (!extend) return circles;
  for (const p of players) {
    if (p.id === near.player || p.x == null) continue;
    if (nearDistance(near, p) <= near.r) circles.push({ x: p.x, z: p.z, player: p.id });
  }
  return circles;
}

export function search(index, prepared, query, filters = {}) {
  // Varias cosas a la vez separadas por comas: «shulker azul, shulker negra».
  const parts = String(query).split(',').map(normalize).filter(Boolean);
  const q = parts.join(' ');
  const best = (text) => Math.max(...parts.map((p) => score(p, text)));
  const { kind = 'all', dim = 'all', player = null, near = null } = filters;
  if (!q && !player && !near) return [];

  const idScores = new Map();
  for (const [id, { texts }] of prepared.ids) {
    idScores.set(id, q ? Math.max(...texts.map(best)) : 1);
  }
  // Puntuación por número de tipo (columna `id` de la lista compacta).
  const { ids, id: idCol, loc: locCol, extra } = index.items;
  const byNum = Float64Array.from(ids, (id) => idScores.get(id) || 0);

  const groups = new Map();
  const n = idCol.length;
  for (let i = 0; i < n; i++) {
    const base = byNum[idCol[i]];
    const ex = extra.get(i);
    // Descarte rápido: ni el tipo ni su nombre/encantamientos pueden coincidir.
    if (base < MIN_SCORE && !(q && ex && (ex.name || ex.ench))) continue;
    const loc = locAt(index, locCol[i]);
    if (kind !== 'all' && loc.kind !== kind) continue;
    if (dim !== 'all' && String(loc.dim) !== String(dim)) continue;
    if (player && loc.player !== player) continue;
    if (near && !isNear(near, loc)) continue;
    let s = base;
    let reason = null;
    if (q && ex?.name) {
      const cs = best(normalize(ex.name));
      if (cs > s) {
        s = cs;
        reason = 'name';
      }
    }
    if (q && ex?.ench && s < EXACT) {
      const es = best(enchantText(ex.ench));
      if (es >= 0.78 && es * 0.95 > s) {
        s = es * 0.95;
        reason = 'ench';
      }
    }
    if (s < MIN_SCORE) continue;

    const id = ids[idCol[i]];
    let g = groups.get(id);
    if (!g) {
      g = { id, label: prepared.ids.get(id).label, score: 0, reasons: new Set(), total: 0, records: [] };
      groups.set(id, g);
    }
    g.score = Math.max(g.score, s);
    if (reason) g.reasons.add(reason);
    g.total += index.items.count[i];
    g.records.push(i); // número de montón (los objetos se crean solo al mostrarlos)
  }

  return [...groups.values()]
    .map((g) => ({ ...g, exact: g.score >= EXACT }))
    .sort((a, b) => b.score - a.score || b.total - a.total || a.label.localeCompare(b.label));
}

/** Agrupa los registros de un resultado por lugar (mismo cofre / mismo jugador). */
export function groupByPlace(index, records) {
  // records: números de montón (de search) u objetos (itemsOf). Solo se crea
  // el objeto de los montones con nombre o encantamientos (para mostrarlos).
  const places = new Map();
  const cols = index.items;
  for (const r of records) {
    const ex = typeof r === 'number' ? cols.extra.get(r) : r;
    const loc = typeof r === 'number' ? cols.loc[r] : r.loc;
    const count = typeof r === 'number' ? cols.count[r] : r.count;
    const via = ex?.via;
    const key = via ? loc + '|' + via.join('>') : loc;
    let p = places.get(key);
    if (!p) {
      p = { locId: loc, loc: locAt(index, loc), via: via || [], count: 0, items: [] };
      places.set(key, p);
    }
    p.count += count;
    if (ex && (ex.name || ex.ench)) p.items.push(typeof r === 'number' ? itemAt(index, r) : r);
  }
  const list = [...places.values()];
  // Búsqueda alrededor de un punto: primero lo más cercano.
  const a = index.area;
  if (a) {
    const d = (p) => (p.loc.x == null ? Infinity : Math.hypot(p.loc.x - a.x, p.loc.z - a.z));
    return list.sort((p, q) => d(p) - d(q) || q.count - p.count);
  }
  return list.sort((p, q) => q.count - p.count);
}

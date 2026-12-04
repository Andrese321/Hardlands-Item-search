// Lista compacta de los objetos encontrados en un mundo.
//
// Un mundo grande puede tener millones de montones de objetos. Guardados como
// un objeto de JavaScript cada uno ocupan ~150 bytes (cientos de MB en total);
// aquí cada montón son 8 bytes en columnas numéricas, y solo los que tienen
// algo especial (daño, nombre, encantamientos, dentro de una shulker) guardan
// además esos datos aparte.
//
//   ids:    nombres distintos ('minecraft:diamond', …)
//   id:     Uint16Array  posición en `ids` de cada montón
//   count:  Uint16Array  cantidad
//   loc:    Uint32Array  número de sitio (ver placeBuilder, más abajo)
//   extra:  Map(montón → { damage?, name?, ench?, via? })

export function itemBuilder() {
  const ids = [];
  const idOf = new Map();
  let cap = 1024;
  let n = 0;
  let id = new Uint16Array(cap);
  let count = new Uint16Array(cap);
  let loc = new Uint32Array(cap);
  let slot = new Uint8Array(cap);
  const extra = new Map();
  const grow = () => {
    cap *= 2;
    const g = (a, T) => {
      const b = new T(cap);
      b.set(a);
      return b;
    };
    id = g(id, Uint16Array);
    count = g(count, Uint16Array);
    loc = g(loc, Uint32Array);
    slot = g(slot, Uint8Array);
  };
  return {
    get length() {
      return n;
    },
    /** info = { id, count, damage?, name?, ench? } */
    /** Devuelve el número del montón. parent = montón que lo contiene (shulker, bolsa…) o -1. */
    add(info, location, via, parent = -1) {
      if (n === cap) grow();
      let k = idOf.get(info.id);
      if (k === undefined) {
        k = ids.length;
        if (k > 0xffff) throw new Error('Demasiados tipos de objeto distintos.');
        ids.push(info.id);
        idOf.set(info.id, k);
      }
      id[n] = k;
      count[n] = Math.min(info.count, 0xffff);
      loc[n] = location;
      // casilla del contenedor o inventario (255 = sin casilla)
      slot[n] = Number.isInteger(info.slot) && info.slot >= 0 && info.slot < 255 ? info.slot : 255;
      const inside = parent != null && parent >= 0;
      if (info.damage || info.name || info.ench || (via && via.length) || inside) {
        const e = {};
        if (info.damage) e.damage = info.damage;
        if (info.name) e.name = info.name;
        if (info.ench) e.ench = info.ench;
        if (via && via.length) e.via = via;
        if (inside) e.parent = parent;
        extra.set(n, e);
      }
      return n++;
    },
    /** Quita los montones de los sitios de `drop` (Set). Devuelve cuántos y su total. */
    dropLocs(drop) {
      let w = 0;
      let total = 0;
      const moved = new Map();
      const newIndex = new Int32Array(n).fill(-1);
      for (let r = 0; r < n; r++) {
        if (drop.has(loc[r])) {
          total += count[r];
          continue;
        }
        id[w] = id[r];
        count[w] = count[r];
        loc[w] = loc[r];
        slot[w] = slot[r];
        newIndex[r] = w;
        const e = extra.get(r);
        if (e) moved.set(w, e);
        w++;
      }
      const stacks = n - w;
      n = w;
      extra.clear();
      for (const [k, e] of moved) {
        // el contenedor está en el mismo sitio, así que se queda o se va con él
        if (e.parent != null) e.parent = newIndex[e.parent];
        extra.set(k, e);
      }
      return { stacks, total };
    },
    done() {
      return { ids, id: id.slice(0, n), count: count.slice(0, n), loc: loc.slice(0, n), slot: slot.slice(0, n), extra };
    },
  };
}

// ---------------------------------------------------------------- sitios
//
// Dónde está cada grupo de objetos (un cofre, una entidad, el inventario de un
// jugador), también en columnas: un mundo de servidor puede tener millones de
// entidades con objetos (soltados en el suelo, mobs con cosas en la mano…).
//
//   kind:  Uint8Array   0 contenedor, 1 entidad, 2 jugador
//   type:  Uint32Array  posición en `types` ('Chest', 'minecraft:zombie', …)
//   dim:   Int8Array
//   x, y, z: Int32Array (NONE = sin posición)
//   extra: Map(sitio → { label? } o { player, section })

const KINDS = ['container', 'entity', 'player'];
const NONE = -2147483648;

export function placeBuilder() {
  const types = [];
  const typeOf = new Map();
  let cap = 1024;
  let n = 0;
  let kind = new Uint8Array(cap);
  let type = new Uint32Array(cap);
  let dim = new Int8Array(cap);
  let x = new Int32Array(cap);
  let y = new Int32Array(cap);
  let z = new Int32Array(cap);
  const extra = new Map();
  const grow = () => {
    cap *= 2;
    const g = (a) => {
      const b = new a.constructor(cap);
      b.set(a);
      return b;
    };
    [kind, type, dim, x, y, z] = [kind, type, dim, x, y, z].map(g);
  };
  const coord = (v) => (v == null || !Number.isFinite(v) ? NONE : Math.max(-2147483647, Math.min(2147483647, Math.floor(v))));
  return {
    get length() {
      return n;
    },
    /** o = { kind, type?, dim, x, y, z, label?, player?, section? } → número de sitio */
    add(o) {
      if (n === cap) grow();
      kind[n] = KINDS.indexOf(o.kind);
      const t = o.type ?? '';
      let k = typeOf.get(t);
      if (k === undefined) {
        k = types.length;
        types.push(t);
        typeOf.set(t, k);
      }
      type[n] = k;
      dim[n] = o.dim || 0;
      x[n] = coord(o.x);
      y[n] = coord(o.y);
      z[n] = coord(o.z);
      if (o.kind === 'player') extra.set(n, { player: o.player, section: o.section });
      else if (o.label) extra.set(n, { label: o.label });
      return n++;
    },
    setDim(i, d) {
      dim[i] = d;
    },
    done() {
      const cut = (a) => a.slice(0, n);
      return { types, kind: cut(kind), type: cut(type), dim: cut(dim), x: cut(x), y: cut(y), z: cut(z), extra };
    },
  };
}

/** El sitio i como objeto { kind, type, dim, x, y, z, label? } o { kind: 'player', player, section, dim, x, y, z }. */
export function locAt(index, i) {
  const L = index.locations;
  const v = (a) => (a[i] === NONE ? undefined : a[i]);
  const k = KINDS[L.kind[i]];
  const e = L.extra.get(i);
  if (k === 'player') return { kind: k, player: e?.player, section: e?.section, dim: L.dim[i], x: v(L.x), y: v(L.y), z: v(L.z) };
  const o = { kind: k, type: L.types[L.type[i]], dim: L.dim[i], x: v(L.x), y: v(L.y), z: v(L.z) };
  if (e?.label) o.label = e.label;
  return o;
}

/** Número de sitios. */
export const locCount = (index) => index.locations.kind.length;

/** Número de montones. */
export const itemCount = (index) => index.items.id.length;

/** El montón i como objeto { id, count, loc, damage?, name?, ench?, via? }. */
export function itemAt(index, i) {
  const it = index.items;
  const e = it.extra.get(i);
  const o = { id: it.ids[it.id[i]], count: it.count[i], loc: it.loc[i] };
  if (it.slot && it.slot[i] !== 255) o.slot = it.slot[i];
  return e ? Object.assign(o, e) : o;
}

/**
 * Todo lo que hay en el sitio `loc` como árbol: [{ i, item, children: [...] }].
 * Lo de dentro de una shulker (o bolsa) cuelga de ella. Índices guardados con
 * versiones anteriores no tienen «parent»: entonces se agrupa por el camino
 * `via` (si hay varias shulkers iguales, su contenido sale junto).
 */
export function contentsOf(index, loc) {
  const L = index.items.loc;
  const nodes = new Map();
  const order = [];
  for (let i = 0; i < L.length; i++) {
    if (L[i] !== loc) continue;
    const node = { i, item: itemAt(index, i), children: [] };
    nodes.set(i, node);
    order.push(node);
  }
  const roots = [];
  const byPath = new Map(); // respaldo sin «parent»: camino de ids → nodo
  for (const node of order) {
    const via = node.item.via || [];
    if (!via.length) byPath.set(node.item.id, byPath.get(node.item.id) ?? node);
  }
  for (const node of order) {
    const { parent, via } = node.item;
    let up = parent != null && parent >= 0 ? nodes.get(parent) : null;
    if (!up && via && via.length) up = byPath.get(via.join('>')) ?? null;
    if (up && up !== node) up.children.push(node);
    else roots.push(node);
    if (via && via.length && !byPath.has([...via, node.item.id].join('>'))) byPath.set([...via, node.item.id].join('>'), node);
  }
  return roots;
}

/** Todos los montones como objetos (solo para pruebas y mundos pequeños). */
export function itemsOf(index) {
  const out = [];
  for (let i = 0; i < itemCount(index); i++) out.push(itemAt(index, i));
  return out;
}

/** Arrays que se pueden pasar entre hilos sin copiarlos. */
export function transferList(index) {
  const L = index.locations;
  return [index.items.id.buffer, index.items.count.buffer, index.items.loc.buffer, ...(index.items.slot ? [index.items.slot.buffer] : []), L.kind.buffer, L.type.buffer, L.dim.buffer, L.x.buffer, L.y.buffer, L.z.buffer];
}

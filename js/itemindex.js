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
//   loc:    Uint32Array  posición en `locations`
//   extra:  Map(montón → { damage?, name?, ench?, via? })

export function itemBuilder() {
  const ids = [];
  const idOf = new Map();
  let cap = 1024;
  let n = 0;
  let id = new Uint16Array(cap);
  let count = new Uint16Array(cap);
  let loc = new Uint32Array(cap);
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
  };
  return {
    get length() {
      return n;
    },
    /** info = { id, count, damage?, name?, ench? } */
    add(info, location, via) {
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
      if (info.damage || info.name || info.ench || (via && via.length)) {
        const e = {};
        if (info.damage) e.damage = info.damage;
        if (info.name) e.name = info.name;
        if (info.ench) e.ench = info.ench;
        if (via && via.length) e.via = via;
        extra.set(n, e);
      }
      n++;
    },
    done() {
      return { ids, id: id.slice(0, n), count: count.slice(0, n), loc: loc.slice(0, n), extra };
    },
  };
}

/** Número de montones. */
export const itemCount = (index) => index.items.id.length;

/** El montón i como objeto { id, count, loc, damage?, name?, ench?, via? }. */
export function itemAt(index, i) {
  const it = index.items;
  const e = it.extra.get(i);
  const o = { id: it.ids[it.id[i]], count: it.count[i], loc: it.loc[i] };
  return e ? Object.assign(o, e) : o;
}

/** Todos los montones como objetos (solo para pruebas y mundos pequeños). */
export function itemsOf(index) {
  const out = [];
  for (let i = 0; i < itemCount(index); i++) out.push(itemAt(index, i));
  return out;
}

/** Arrays que se pueden pasar entre hilos sin copiarlos. */
export function transferList(index) {
  return [index.items.id.buffer, index.items.count.buffer, index.items.loc.buffer];
}

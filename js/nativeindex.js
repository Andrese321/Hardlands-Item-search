// Lee el índice que crea la app de Android (motor nativo en Kotlin, ver
// android/engine) y lo deja igual que el que crea js/world.js (versión 3).
//
// Formato: "HLIX", versión (u32), longitud de la cabecera JSON (u32), la
// cabecera y después las columnas en little-endian, cada una alineada a 8 bytes.

export function decodeNativeIndex(buffer) {
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== 'HLIX') throw new Error('El índice de la app no es válido.');
  const format = dv.getUint32(4, true);
  if (format !== 1 && format !== 2) throw new Error('Índice de una versión distinta de la app: actualiza la app o la página.');
  const headLen = dv.getUint32(8, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + headLen)));
  let off = 12 + headLen;
  const align = () => {
    off = Math.ceil(off / 8) * 8;
  };
  align();
  // copia de cada columna en su propio ArrayBuffer (se guardan y se pasan entre hilos por separado)
  const take = (T, n) => {
    const out = new T(buffer.slice(off, off + n * T.BYTES_PER_ELEMENT));
    off += n * T.BYTES_PER_ELEMENT;
    align();
    return out;
  };
  const n = head.nItems;
  const m = head.nLocs;
  const e = head.nExtra;
  const id = take(Uint16Array, n);
  const count = take(Uint16Array, n);
  const loc = take(Uint32Array, n);
  const kind = take(Uint8Array, m);
  const type = take(Uint32Array, m);
  const dim = take(Int8Array, m);
  const x = take(Int32Array, m);
  const y = take(Int32Array, m);
  const z = take(Int32Array, m);
  const xi = take(Int32Array, e);
  const xd = take(Int32Array, e);
  const xp = take(Int32Array, e);
  const xv = take(Int32Array, e);
  const xm = take(Int32Array, e);
  const slot = format >= 2 ? take(Uint8Array, n) : null; // casilla de cada montón

  const extra = new Map();
  for (let j = 0; j < e; j++) {
    const o = {};
    if (xd[j]) o.damage = xd[j];
    if (xm[j] >= 0) {
      const meta = head.metas[xm[j]];
      if (meta.name != null) o.name = meta.name;
      if (meta.ench) o.ench = meta.ench;
    }
    if (xv[j] >= 0) o.via = head.vias[xv[j]];
    if (xp[j] >= 0) o.parent = xp[j];
    extra.set(xi[j], o);
  }
  const locExtra = new Map(head.locExtra);

  return {
    version: 3,
    entities: head.entities,
    worldName: head.worldName,
    area: head.area,
    scannedAt: head.scannedAt,
    items: { ids: head.ids, id, count, loc, ...(slot ? { slot } : {}), extra },
    locations: { types: head.types, kind, type, dim, x, y, z, extra: locExtra },
    players: head.players,
    stats: head.stats,
    warnings: head.warnings,
    timing: head.timing?.text ? head.timing : undefined,
    native: true,
  };
}

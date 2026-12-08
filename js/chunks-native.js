// En la app de Android, la página de «Borrar chunks» no usa el worker del
// navegador: lo pesado (leer el mundo, la vista satélite, crear el mundo
// modificado) lo hace el motor nativo. Este objeto se comporta como el worker
// (postMessage / onmessage) para que chunks-app.js funcione igual en los dos sitios.

export function nativeBridge() {
  const n = window.HardlandsNative;
  return n && typeof n.chunksOpen === 'function' ? n : null;
}

/** Lee chunks.bin: "HLCH", versión, largo del JSON, JSON y por dimensión Int32 [x, z, …] × stride. */
export function decodeChunks(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== 'HLCH') throw new Error('Análisis de chunks no válido.');
  const len = dv.getUint32(8, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, len)));
  let p = 12 + len;
  const dims = {};
  for (const [d, n] of head.dims) {
    dims[d] = new Int32Array(buf.slice(p, p + n * head.stride * 4));
    p += n * head.stride * 4;
  }
  return { ...head, dims };
}

/** Lee terrain-N.bin: "HLTR", nº de teselas, píxeles por lado, chunks; por tesela tx, tz y RGBA. */
export function decodeTiles(buf) {
  const dv = new DataView(buf);
  const n = dv.getInt32(4, true);
  const px = dv.getInt32(8, true);
  const tiles = [];
  let p = 16;
  for (let i = 0; i < n; i++) {
    tiles.push({ tx: dv.getInt32(p, true), tz: dv.getInt32(p + 4, true), data: new Uint8ClampedArray(buf, p + 8, px * px * 4) });
    p += 8 + px * px * 4;
  }
  return { tiles, px, chunks: dv.getInt32(12, true) };
}

export class NativeChunkWorker {
  constructor(native) {
    this.native = native;
    this.onmessage = null;
    window.hlNativeEvent = (data) => {
      this.event(data).catch((e) => this.emit({ type: 'error', message: e?.message || String(e) }));
    };
  }

  emit(data) {
    this.onmessage?.({ data });
  }

  /** Abre el selector de Android: kind = 'zip' o 'folder'. */
  open(kind) {
    this.native.chunksOpen(kind);
  }

  postMessage(msg) {
    this.native.chunks(JSON.stringify(msg));
  }

  cancel() {
    this.native.cancel();
  }

  terminate() {}

  async event(d) {
    if (d.type === 'analyzed') {
      const res = await fetch(d.url);
      if (!res.ok) throw new Error('No se pudo leer el análisis del mundo.');
      this.emit({ type: 'analyzed', ...decodeChunks(await res.arrayBuffer()) });
    } else if (d.type === 'terrain') {
      const res = await fetch(d.url);
      if (!res.ok) throw new Error('No se pudo leer la vista satélite.');
      const { tiles } = decodeTiles(await res.arrayBuffer());
      this.emit({ ...d, tiles });
    } else if (d.type === 'progress' && d.detail) {
      this.emit({ type: 'status', text: d.detail });
      this.emit({ type: 'progress', value: d.value });
    } else {
      this.emit(d);
    }
  }
}

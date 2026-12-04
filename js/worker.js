// Trabajo pesado (descomprimir y leer el mundo) fuera del hilo de la interfaz.

import { openArchive } from './archive.js';
import { findWorlds, scanWorld } from './world.js';
import { transferList } from './itemindex.js';
import { now, addTime, timeOf, resetPerf, perfSummary, perfText } from './perf.js';

// Lectura de un fichero, cronometrada (si ya la midió el lector del zip, solo se añade el resto).
function timedRead(read, size) {
  return async () => {
    const inner0 = timeOf('leer') + timeOf('zip');
    const t0 = now();
    const out = await read();
    const inner = timeOf('leer') + timeOf('zip') - inner0;
    addTime('leer', Math.max(0, now() - t0 - inner), inner ? 0 : size);
    return out;
  };
}

let files = null;

// Progreso al descomprimir un .tar.gz (que hay que leer entero antes de empezar).
let lastPct = -1;
function unpackProgress(p) {
  const pct = Math.floor(p * 100);
  if (pct === lastPct) return;
  lastPct = pct;
  postMessage({ type: 'status', text: `Descomprimiendo al almacenamiento del dispositivo… ${pct} %` });
  postMessage({ type: 'progress', value: p });
}

async function fromZip(file) {
  const t0 = now();
  const arc = await openArchive(file, { onProgress: unpackProgress });
  addTime('abrir', now() - t0, arc.kind === 'zip' ? 0 : file.size);
  return arc.entries.map((e) => ({ path: e.name, size: e.size, read: timedRead(() => arc.read(e), e.size), stream: () => arc.stream(e) }));
}

function fromFolder(list) {
  return list.map((f) => {
    // webkitRelativePath = "MiMundo/db/000005.ldb": quitamos la carpeta elegida
    // solo si con ella no se encuentra el mundo (se resuelve en findWorlds).
    const path = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
    return { path, size: f.size, read: timedRead(async () => new Uint8Array(await f.arrayBuffer()), f.size), stream: () => f.stream() };
  });
}

let area = null;
let entities = true;

async function scan(prefix) {
  // Cada segundo, cuánto se va en cada fase (se ve en la pantalla de progreso).
  const tick = setInterval(() => postMessage({ type: 'speed', text: perfText() }), 1000);
  let index;
  try {
    index = await scanWorld(files, prefix, {
      area,
      entities,
      onProgress: (p, detail) => postMessage({ type: 'progress', value: p, detail }),
      onStatus: (text) => postMessage({ type: 'status', text }),
    });
  } finally {
    clearInterval(tick);
  }
  index.timing = { ...perfSummary(), text: perfText() };
  // Las columnas de objetos se pasan sin copiarlas (en mundos grandes son muchos MB).
  postMessage({ type: 'done', index }, transferList(index));
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'open') {
      resetPerf();
      area = data.area || null;
      entities = data.entities !== false;
      postMessage({ type: 'status', text: 'Abriendo archivo…' });
      if (data.zip) {
        files = await fromZip(data.zip);
      } else {
        files = fromFolder(data.files);
      }
      const worlds = findWorlds(files.map((f) => f.path));
      if (!worlds.length) {
        throw new Error(
          'No se encontró ningún mundo. El archivo debe contener la carpeta "db" del mundo ' +
            '(un .mcworld, el .zip de una copia de seguridad o la carpeta del mundo).',
        );
      }
      if (worlds.length === 1) {
        await scan(worlds[0]);
      } else {
        postMessage({ type: 'choose', worlds });
      }
    } else if (data.type === 'scan') {
      await scan(data.prefix);
    }
  } catch (e) {
    postMessage({ type: 'error', message: e?.message || String(e) });
  }
};

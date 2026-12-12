import './version.js';
import { inZones, blocksToChunkZone } from './chunks.js';
import { TILE_CHUNKS } from './terrain.js';
import { splitArchiveName } from './archive.js';
import { checkBeforeOpen, looksLikeTar, markStart, markDone, markStatus, markProgress, checkPreviousCrash, explainError, isMobile } from './sizewarn.js';
import { DIMENSIONS, itemLabel } from './search.js';
import { nativeBridge, NativeChunkWorker } from './chunks-native.js';

// En la app de Android lo pesado lo hace el motor nativo (ver chunks-native.js).
const native = nativeBridge();

const $ = (id) => document.getElementById(id);
const fmt = new Intl.NumberFormat('es-ES');

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const state = {
  worker: null,
  fileName: 'mundo',
  ext: '.zip',
  worldName: '',
  dims: {}, // dim -> Int32Array [x, z, contenedores, objetos]...
  players: [],
  dim: 0,
  zones: { 0: [], 1: [], 2: [] }, // rectángulos en chunks: [x1, z1, x2, z2]
  painted: { 0: new Set(), 1: new Set(), 2: new Set() }, // chunks pintados "x,z"
  exists: {}, // dim -> Set("x,z") de chunks generados
  history: [], // para «Deshacer»
  mode: 'inside',
  tool: 'move',
  brush: 1,
  view: null, // { cx, cz, scale } (scale = píxeles por chunk)
  firstCorner: null, // [bx, bz] en bloques
  downloadUrl: null,
  // vista satélite: modo por dimensión y teselas ya calculadas
  viewMode: { 0: 'top', 1: 'slice', 2: 'top' },
  sliceY: { 0: 40, 1: 100, 2: 60 },
  tiles: new Map(), // "dim|modo" -> { tiles: Map("tx,tz" -> canvas), chunks }
  terrainReq: 0,
  terrainKey: null,
  // Solo en la app: 6 números por chunk [x, z, contenedores, objetos de jugadores, montones tirados, objetos tirados]
  // y los filtros de chunks «pesados». En la web son 4 (sin los del suelo) y no hay filtros.
  stride: 4,
  filters: { ground: false, player: false, terrain: false, groundMin: 50, near: 8 },
  cls: {}, // dim -> Uint8Array con las marcas de los filtros de cada chunk
  names: { items: {}, entities: {} },
  detailsReq: 0,
  detailsFor: null, // { title, zones, painted } de lo que se está mostrando
};

// ---------------------------------------------------------------- pantallas

function show(screen) {
  for (const id of ['screen-load', 'screen-progress', 'screen-choose', 'screen-edit']) $(id).hidden = id !== screen;
  $('error').hidden = true;
}

function showError(message) {
  markDone();
  show('screen-load');
  $('error-text').textContent = explainError(message);
  $('error').hidden = false;
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2500);
}

$('btn-error').addEventListener('click', () => ($('error').hidden = true));
$('btn-change').addEventListener('click', () => show('screen-load'));

// ---------------------------------------------------------------- worker

function startWorker() {
  state.worker?.terminate();
  const w = native ? new NativeChunkWorker(native) : new Worker(new URL('./chunks-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }) => {
    if (data.type === 'opened') {
      const { base, ext } = splitArchiveName(data.name || 'mundo.zip');
      state.fileName = base;
      state.ext = ext;
    } else if (data.type === 'cancelled') {
      markDone();
      show('screen-load');
    } else if (data.type === 'details') onDetails(data);
    else if (data.type === 'detailsError') onDetails(null, data.message);
    else if (data.type === 'saveProgress') onSaveProgress(data.value);
    else if (data.type === 'saved') onSaved(data);
    else if (data.type === 'saveError') onSaveError(data.message);
    else if (data.type === 'saveCancelled') onSaveError(null);
    else if (data.type === 'progress') {
      $('progress-bar').style.width = `${Math.round(data.value * 100)}%`;
      markProgress(data.value);
    } else if (data.type === 'status') {
      $('progress-status').textContent = data.text;
      markStatus(data.text);
    }
    else if (data.type === 'choose') chooseWorld(data.worlds);
    else if (data.type === 'analyzed') onAnalyzed(data);
    else if (data.type === 'built') onBuilt(data);
    else if (data.type === 'terrainProgress') onTerrainProgress(data);
    else if (data.type === 'terrain') onTerrain(data);
    else if (data.type === 'terrainError') onTerrainError(data);
    else if (data.type === 'error') {
      if (!$('screen-edit').hidden || state.building) {
        state.building = false;
        show('screen-edit');
        updateSummary();
        $('result').hidden = false;
        markDone();
        $('result').replaceChildren(h('strong', { class: 'danger' }, 'No se pudo crear el mundo: '), explainError(data.message));
      } else {
        showError(data.message);
      }
    }
  };
  if (!native) w.onerror = (e) => showError('Error interno: ' + (e.message || 'el navegador no pudo ejecutar la herramienta.'));
  state.worker = w;
  return w;
}

function progressScreen() {
  show('screen-progress');
  $('progress-bar').style.width = '0%';
  $('progress-status').textContent = 'Preparando…';
}

function open(message, name) {
  const { base, ext } = splitArchiveName(name);
  state.fileName = base;
  state.ext = ext;
  progressScreen();
  startWorker().postMessage(message);
}

// En la app: los botones abren el selector de Android y el motor nativo lee el mundo.
if (native) {
  document.body.classList.add('native');
  $('input-zip').parentElement.lastChild.textContent = ' Abrir archivo .mcworld, .zip o .tar.gz';
  document.querySelector('.size-hint').textContent = '📱 App de Android: el motor nativo lee el mundo, dibuja la vista satélite y crea el mundo modificado, mucho más rápido que el navegador. ' +
    'Un .tar.gz se descomprime primero (necesita espacio libre igual al tamaño del mundo).';
  for (const [id, kind] of [['input-zip', 'zip'], ['input-folder', 'folder']]) {
    $(id).addEventListener('click', (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      progressScreen();
      $('progress-status').textContent = 'Elige el mundo…';
      startWorker().open(kind);
    });
  }
  $('btn-cancel').hidden = false;
  $('btn-cancel').addEventListener('click', () => {
    $('progress-status').textContent = 'Cancelando…';
    state.worker?.cancel();
  });
  window.addEventListener('pagehide', () => native.chunks(JSON.stringify({ type: 'close' })));
}

$('input-zip').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !(await checkBeforeOpen(f.size, { tar: looksLikeTar(f.name), tool: 'chunks' }))) return;
  state.fileSize = f.size;
  markStart(`«${f.name}»`, f.size);
  open({ type: 'open', zip: f }, f.name);
});

$('input-folder').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  const root = (files[0].webkitRelativePath || '').split('/')[0] || 'mundo';
  const size = files.reduce((s, f) => s + f.size, 0);
  if (!(await checkBeforeOpen(size, { tool: 'chunks' }))) return;
  state.fileSize = size;
  markStart('la carpeta del mundo', size);
  open({ type: 'open', files }, root + '.zip');
});

function chooseWorld(worlds) {
  show('screen-choose');
  $('world-list').replaceChildren(
    ...worlds.map((prefix) =>
      h('button', {
        class: 'btn',
        onclick: () => {
          progressScreen();
          state.worker.postMessage({ type: 'analyze', prefix });
        },
      }, prefix.replace(/\/$/, '') || '(carpeta principal)'),
    ),
  );
}

function onAnalyzed(data) {
  markDone();
  state.worldName = data.worldName;
  state.dims = data.dims;
  state.stride = data.stride || 4;
  state.cls = {};
  state.detailsFor = null;
  state.players = data.players;
  state.zones = { 0: [], 1: [], 2: [] };
  state.painted = { 0: new Set(), 1: new Set(), 2: new Set() };
  state.history = [];
  state.tiles = new Map();
  state.terrainKey = null;
  state.exists = {};
  for (const [d, arr] of Object.entries(data.dims)) {
    const set = new Set();
    for (let i = 0; i < arr.length; i += state.stride) set.add(arr[i] + ',' + arr[i + 1]);
    state.exists[d] = set;
  }
  state.firstCorner = null;
  // Mundo enorme en el móvil: la vista satélite no se carga sola (tarda y gasta
  // memoria); se puede activar en «Vista» cuando se quiera.
  const total = Object.values(data.dims).reduce((n, a) => n + a.length / state.stride, 0);
  // en la app la vista satélite la calcula el motor nativo: se carga sola salvo en mundos gigantes
  const huge = native ? total > 600000 : isMobile() ? total > 150000 || (state.fileSize || 0) > 3 * 1024 ** 3 : total > 1500000;
  state.viewMode = huge ? { 0: 'grid', 1: 'grid', 2: 'grid' } : { 0: 'top', 1: 'slice', 2: 'top' };
  $('world-name').textContent = data.worldName;
  const counts = Object.entries(data.dims).map(([d, a]) => `${DIMENSIONS[d] ?? d}: ${fmt.format(a.length / state.stride)}`);
  $('world-stats').textContent = 'Chunks generados · ' + (counts.join(' · ') || 'ninguno');
  for (const opt of $('dim').options) opt.disabled = !data.dims[opt.value];
  state.dim = data.dims[0] ? 0 : Number(Object.keys(data.dims)[0] ?? 0);
  $('dim').value = String(state.dim);
  $('result').hidden = true;
  $('confirm').checked = false;
  $('filters-card').hidden = state.stride < 6;
  renderFilterDetails();
  show('screen-edit');
  fitView();
  syncViewControls();
  renderZones();
  updateSummary();
  requestTerrain();
  if (huge) {
    $('sat-note').hidden = false;
    $('sat-note').textContent = `Mundo enorme (${fmt.format(total)} chunks): la vista satélite no se carga sola para ir más rápido. Si la quieres, elígela en el menú de vista (puede tardar varios minutos${isMobile() ? ' en el móvil' : ''}); la cuadrícula sirve igual para elegir qué borrar.`;
  }
  if (native && data.warnings?.length) toast(data.warnings[0]);
}

// ---------------------------------------------------------------- selección

const chunkId = (x, z) => x + ',' + z;

function isMarked(x, z) {
  return state.painted[state.dim].has(chunkId(x, z)) || inZones(x, z, state.zones[state.dim]);
}

function hasSelection() {
  return state.painted[state.dim].size > 0 || state.zones[state.dim].length > 0;
}

function selection() {
  const arr = state.dims[state.dim] || new Int32Array(0);
  let chunks = 0;
  let containers = 0;
  let items = 0;
  if (hasSelection()) {
    for (let i = 0; i < arr.length; i += state.stride) {
      if ((state.mode === 'inside') === isMarked(arr[i], arr[i + 1])) {
        chunks++;
        containers += arr[i + 2];
        items += arr[i + 3];
      }
    }
  }
  return { chunks, containers, items, total: arr.length / state.stride };
}

function updateSummary() {
  const s = selection();
  const box = $('summary');
  if (!hasSelection()) {
    box.replaceChildren('Marca chunks en el mapa (Pintar o Rectángulo) o añade una zona por coordenadas.');
  } else {
    const parts = [
      h('div', {}, 'Se borrarán ', h('strong', {}, fmt.format(s.chunks)), ` de ${fmt.format(s.total)} chunks del ${DIMENSIONS[state.dim]} ` +
        `(≈ ${fmt.format(s.chunks * 256)} bloques²).`),
    ];
    if (s.containers) {
      parts.push(h('div', { class: 'danger' }, state.stride >= 6
        ? `⚠ Se perderán ${fmt.format(s.containers)} sitios con objetos de jugadores (cofres, barriles, marcos, soportes…) con ${fmt.format(s.items)} objetos.`
        : `⚠ Se perderán ${fmt.format(s.containers)} contenedores con ${fmt.format(s.items)} objetos (cofres, barriles…).`));
    } else if (s.chunks) {
      parts.push(h('div', {}, 'No hay cofres con objetos en esos chunks.'));
    }
    const playersIn = state.players.filter((p) => p.dim === state.dim &&
      (state.mode === 'inside') === isMarked(Math.floor(p.x / 16), Math.floor(p.z / 16)));
    if (playersIn.length) {
      parts.push(h('div', {}, `${playersIn.length === 1 ? 'Hay 1 jugador' : `Hay ${playersIn.length} jugadores`} desconectados en esa zona: ` +
        'al entrar aparecerán en el terreno nuevo (podrían quedar dentro de un bloque).'));
    }
    box.replaceChildren(...parts);
  }
  $('btn-build').disabled = !(s.chunks && $('confirm').checked);
  $('undo').disabled = !state.history.length;
  $('clear-sel').disabled = !hasSelection();
  scheduleSelectionDetails();
  drawMap();
}

function addZone(zone) {
  state.zones[state.dim].push(zone);
  state.history.push({ type: 'zone', dim: state.dim, zone });
  $('result').hidden = true;
  renderZones();
  updateSummary();
}

function zoneText(z) {
  const n = (z[2] - z[0] + 1) * (z[3] - z[1] + 1);
  return `X ${z[0] * 16}…${z[2] * 16 + 15} · Z ${z[1] * 16}…${z[3] * 16 + 15} (${fmt.format(n)} ${n === 1 ? 'chunk' : 'chunks'})`;
}

function renderZones() {
  const list = $('zones');
  const zones = state.zones[state.dim];
  const painted = state.painted[state.dim].size;
  list.replaceChildren(
    ...(painted ? [h('li', {},
      h('span', {}, `Chunks pintados en el mapa: ${fmt.format(painted)}`),
      h('button', {
        class: 'btn small',
        onclick: () => {
          state.history.push({ type: 'clear', dim: state.dim, painted: new Set(state.painted[state.dim]), zones: [] });
          state.painted[state.dim] = new Set();
          renderZones();
          updateSummary();
        },
      }, 'Quitar'))] : []),
    ...zones.map((z, i) =>
      h('li', {},
        h('span', {}, zoneText(z)),
        h('button', {
          class: 'btn small',
          onclick: () => {
            zones.splice(i, 1);
            renderZones();
            updateSummary();
          },
        }, 'Quitar')),
    ),
  );
}

$('form-rect').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const v = ['x1', 'z1', 'x2', 'z2'].map((k) => Math.trunc(Number(f.get(k))));
  if (v.some((n) => !Number.isFinite(n))) return;
  addZone(blocksToChunkZone(...v));
  e.target.reset();
});

$('form-radius').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const [x, z, r] = ['x', 'z', 'r'].map((k) => Math.trunc(Number(f.get(k))));
  if (![x, z, r].every(Number.isFinite) || r < 1) return;
  addZone(blocksToChunkZone(x - r, z - r, x + r, z + r));
  e.target.reset();
});

$('dim').addEventListener('change', (e) => {
  state.dim = Number(e.target.value);
  state.firstCorner = null;
  state.detailsFor = null;
  renderFilterDetails();
  $('result').hidden = true;
  fitView();
  syncViewControls();
  renderZones();
  updateSummary();
  requestTerrain();
});

for (const r of document.querySelectorAll('input[name=mode]')) {
  r.addEventListener('change', () => {
    state.mode = document.querySelector('input[name=mode]:checked').value;
    $('result').hidden = true;
    updateSummary();
  });
}
$('confirm').addEventListener('change', updateSummary);

// ---------------------------------------------------------------- herramientas

const HINTS = {
  move: 'Arrastra para moverte y pellizca con dos dedos para acercar. Elige «Pintar» para marcar chunks.',
  paint: 'Pasa el dedo por los chunks que quieres marcar. Con dos dedos te mueves y haces zoom.',
  erase: 'Pasa el dedo por los chunks que quieres desmarcar. Con dos dedos te mueves y haces zoom.',
  rect: 'Toca dos esquinas para marcar un rectángulo. Arrastra para moverte.',
};

function setTool(tool) {
  state.tool = tool;
  state.firstCorner = null;
  for (const b of $('tools').querySelectorAll('button')) {
    const on = b.dataset.tool === tool;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
  canvas.className = 'tool-' + tool;
  $('map-hint').textContent = HINTS[tool];
  drawMap();
}

$('tools').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tool]');
  if (b) setTool(b.dataset.tool);
});
$('brush').addEventListener('change', (e) => (state.brush = Number(e.target.value)));

$('undo').addEventListener('click', () => {
  const last = state.history.pop();
  if (!last) return;
  if (last.type === 'paint') {
    const set = state.painted[last.dim];
    for (const [id, was] of last.changes) {
      if (was) set.add(id);
      else set.delete(id);
    }
  } else if (last.type === 'zone') {
    const zones = state.zones[last.dim];
    const i = zones.lastIndexOf(last.zone);
    if (i >= 0) zones.splice(i, 1);
  } else if (last.type === 'clear') {
    state.painted[last.dim] = last.painted;
    state.zones[last.dim] = last.zones;
  }
  $('result').hidden = true;
  renderZones();
  updateSummary();
});

$('clear-sel').addEventListener('click', () => {
  if (!hasSelection()) return;
  state.history.push({ type: 'clear', dim: state.dim, painted: state.painted[state.dim], zones: state.zones[state.dim] });
  state.painted[state.dim] = new Set();
  state.zones[state.dim] = [];
  $('result').hidden = true;
  renderZones();
  updateSummary();
  toast('Selección borrada (puedes deshacerlo)');
});

// Pinta o borra con el pincel alrededor del chunk (cx, cz).
function brushAt(stroke, cx, cz) {
  const set = state.painted[state.dim];
  const exists = state.exists[state.dim] || new Set();
  const r = Math.floor(state.brush / 2);
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      const id = chunkId(cx + dx, cz + dz);
      if (!exists.has(id)) continue;
      const was = set.has(id);
      if (was === stroke.add) continue;
      if (!stroke.changes.has(id)) stroke.changes.set(id, was);
      if (stroke.add) set.add(id);
      else set.delete(id);
    }
  }
}

// Recorre la línea entre dos chunks para que no queden huecos al pasar el dedo deprisa.
function brushLine(stroke, x0, z0, x1, z1) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(z1 - z0));
  for (let i = 0; i <= n; i++) {
    const t = n ? i / n : 0;
    brushAt(stroke, Math.round(x0 + (x1 - x0) * t), Math.round(z0 + (z1 - z0) * t));
  }
}

// ---------------------------------------------------------------- crear

$('btn-build').addEventListener('click', () => {
  const s = selection();
  const what = state.mode === 'inside' ? 'marcados' : 'sin marcar';
  const msg = `Se borrarán ${fmt.format(s.chunks)} chunks ${what} en el ${DIMENSIONS[state.dim]}` +
    (s.containers ? `, con ${fmt.format(s.containers)} contenedores y ${fmt.format(s.items)} objetos` : '') +
    '.\n\nSe creará un archivo nuevo; el original no se toca. ¿Continuar?';
  if (!window.confirm(msg)) return;
  state.building = true;
  progressScreen();
  state.worker.postMessage({
    type: 'build',
    selection: { dim: state.dim, zones: state.zones[state.dim], painted: [...state.painted[state.dim]], mode: state.mode },
  });
});

function onBuilt(data) {
  state.building = false;
  markDone();
  show('screen-edit');
  const result = $('result');
  result.hidden = false;
  result.replaceChildren(
    h('h2', {}, data.native ? 'Borrado preparado: guarda el mundo modificado' : 'Mundo modificado listo'),
    h('p', {}, `Se ${data.native ? 'borrarán' : 'han borrado'} ${fmt.format(data.chunks)} chunks (${fmt.format(data.keys)} registros` +
      (data.actors ? `, ${fmt.format(data.actors)} entidades` : '') + '). Al abrir el mundo, Minecraft los generará de nuevo cuando alguien se acerque.'),
    ...(data.native ? saveButtons(data, `${state.fileName}-chunks-borrados`, state.ext) : downloadLinks(data, `${state.fileName}-chunks-borrados`, state.ext)),
  );
  result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  toast(data.native ? 'Borrado preparado: guarda el mundo' : 'Mundo modificado listo para descargar');
}

// Botones de descarga del mundo modificado: .mcworld (para abrir con Minecraft
// en el móvil) y .zip con la misma estructura que el original (para servidores).
function sizeText(bytes) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function downloadLinks(data, base, ext) {
  for (const u of state.downloadUrls || []) URL.revokeObjectURL(u);
  state.downloadUrls = [];
  const link = (blob, name, label, cls) => {
    const url = URL.createObjectURL(blob);
    state.downloadUrls.push(url);
    return h('a', { class: 'btn ' + cls, href: url, download: name }, label);
  };
  const out = [];
  if (data.mcworld) {
    out.push(link(data.mcworld, base + '.mcworld', `Descargar .mcworld (${sizeText(data.mcworld.size)}) · para abrir con Minecraft`, 'primary'));
  }
  if (!data.mcworld || data.nested || ext !== '.mcworld') {
    out.push(link(data.blob, base + (ext === '.mcworld' && !data.nested ? '.mcworld' : '.zip'),
      `Descargar .zip · misma estructura que el original (servidores)`, data.mcworld ? '' : 'primary'));
  }
  return [...out, ...resultSteps(data)];
}

/** Cómo usar el mundo modificado (móvil/Realm y servidor). */
function resultSteps(data) {
  const steps = [];
  if (data.mcworld) {
    steps.push(h('p', { class: 'steps-title' }, 'En el móvil (también PC y consola):'),
      h('ol', { class: 'result-steps' },
        h('li', {}, 'Descarga el .mcworld y ábrelo con Minecraft. En Android, toca la descarga y elige Minecraft; en iPhone, en la app Archivos: Compartir → Minecraft.'),
        h('li', {}, 'Se importa como un mundo nuevo en tu lista; el mundo original no se toca.'),
        h('li', {}, 'Para un Realm: en los ajustes del Realm, «Reemplazar mundo» y elige el mundo importado.')));
  }
  steps.push(h('p', { class: 'steps-title' }, 'En un servidor:'),
    h('ol', { class: 'result-steps' },
      h('li', {}, 'Con el servidor apagado, sube el .zip como copia de seguridad a restaurar (o reemplaza la carpeta del mundo con su contenido).'),
      h('li', {}, 'Enciende el servidor. Si algo no va bien, restaura tu copia original.')));
  return steps;
}

// ---------------------------------------------------------------- vista satélite

function terrainMode() {
  const m = state.viewMode[state.dim];
  return m === 'slice' ? { type: 'slice', y: state.sliceY[state.dim] } : { type: 'top' };
}

const terrainKey = (dim, mode, res) => `${dim}|${mode.type === 'slice' ? 'y' + mode.y : 'top'}|${res}`;

// En mundos enormes la vista satélite se hace con menos detalle para no agotar
// la memoria (sobre todo en el móvil): 16 = un píxel por bloque, 8 = 2×2, 4 = 4×4.
function terrainRes() {
  // ?satres=8 en la dirección fuerza la resolución (para pruebas)
  const forced = Number(new URLSearchParams(location.search).get('satres'));
  if ([4, 8, 16].includes(forced)) return forced;
  const n = (state.dims[state.dim]?.length || 0) / state.stride;
  const [full, half] = isMobile() ? [25000, 100000] : [80000, 300000];
  return n <= full ? 16 : n <= half ? 8 : 4;
}

function syncViewControls() {
  const m = state.viewMode[state.dim];
  $('view-mode').value = m;
  $('slice-field').hidden = m !== 'slice';
  const range = { 0: [-63, 319], 1: [1, 126], 2: [1, 255] }[state.dim] || [-63, 319];
  $('slice-y').min = range[0];
  $('slice-y').max = range[1];
  $('slice-y').value = state.sliceY[state.dim];
  $('slice-y-label').textContent = `Y ${state.sliceY[state.dim]}`;
}

function requestTerrain() {
  const m = state.viewMode[state.dim];
  $('map-loading').hidden = true;
  if (m === 'grid' || !state.worker || !state.dims[state.dim]) return;
  const mode = terrainMode();
  const res = terrainRes();
  const key = terrainKey(state.dim, mode, res);
  state.terrainKey = key;
  showSatNote(res);
  if (state.tiles.has(key)) {
    drawMap();
    return;
  }
  const req = ++state.terrainReq;
  $('map-loading').hidden = false;
  $('map-loading').textContent = 'Cargando vista satélite…';
  markStart(`la vista satélite de «${state.worldName}»`, state.fileSize || 0);
  state.worker.postMessage({ type: 'terrain', req, dim: state.dim, mode, res });
}

function onTerrainProgress(data) {
  if (data.req !== state.terrainReq) return;
  $('map-loading').textContent = `Cargando vista satélite… ${Math.round(data.value * 100)} %`;
}

function showSatNote(res) {
  const note = $('sat-note');
  note.hidden = res === 16 || state.viewMode[state.dim] === 'grid';
  const b = 16 / res;
  note.textContent = `Mundo muy grande: la vista satélite se muestra simplificada (1 píxel = ${b}×${b} bloques) para no agotar la memoria${isMobile() ? ' del móvil' : ''}.`;
}

function onTerrain(data) {
  markDone();
  const key = terrainKey(data.dim, data.mode, data.res);
  const px = TILE_CHUNKS * data.res;
  const tiles = new Map();
  for (const t of data.tiles) {
    const c = document.createElement('canvas');
    c.width = c.height = px;
    c.getContext('2d').putImageData(new ImageData(t.data, px, px), 0, 0);
    tiles.set(t.tx + ',' + t.tz, c);
  }
  state.tiles.set(key, { tiles, chunks: data.chunks, res: data.res });
  if (data.req === state.terrainReq) {
    $('map-loading').hidden = !!data.chunks;
    if (!data.chunks) $('map-loading').textContent = 'No hay terreno guardado en esta dimensión';
  }
  drawMap();
}

function onTerrainError(data) {
  markDone();
  if (data.req !== state.terrainReq) return;
  $('map-loading').hidden = false;
  $('map-loading').textContent = 'No se pudo cargar la vista satélite: ' + explainError(data.message) + ' Puedes usar la vista de cuadrícula.';
}

$('view-mode').addEventListener('change', (e) => {
  state.viewMode[state.dim] = e.target.value;
  $('sat-note').hidden = true;
  syncViewControls();
  requestTerrain();
  drawMap();
});

$('slice-y').addEventListener('input', (e) => {
  $('slice-y-label').textContent = `Y ${e.target.value}`;
});
$('slice-y').addEventListener('change', (e) => {
  state.sliceY[state.dim] = Number(e.target.value);
  requestTerrain();
});

// ---------------------------------------------------------------- mapa

const canvas = $('map');
const ctx = canvas.getContext('2d');

function colors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  return {
    bg: v('--map-bg'), chunk: v('--map-chunk'), chest: v('--map-chest'), del: v('--map-del'),
    zone: v('--map-zone'), player: v('--map-player'), sel: v('--map-sel'),
  };
}

function sizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h: hgt };
}

function fitView() {
  const arr = state.dims[state.dim] || new Int32Array(0);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < arr.length; i += state.stride) {
    minX = Math.min(minX, arr[i]);
    maxX = Math.max(maxX, arr[i]);
    minZ = Math.min(minZ, arr[i + 1]);
    maxZ = Math.max(maxZ, arr[i + 1]);
  }
  if (!Number.isFinite(minX)) {
    minX = maxX = minZ = maxZ = 0;
  }
  const { w, h: hgt } = sizeCanvas();
  const scale = Math.min(w / (maxX - minX + 3), hgt / (maxZ - minZ + 3));
  state.view = { cx: (minX + maxX + 1) / 2, cz: (minZ + maxZ + 1) / 2, scale: Math.max(0.02, Math.min(scale, 40)) };
}

function toScreen(cx, cz, w, hgt) {
  const v = state.view;
  return [(cx - v.cx) * v.scale + w / 2, (cz - v.cz) * v.scale + hgt / 2];
}

function toChunk(px, py) {
  const { w, h: hgt } = { w: canvas.clientWidth, h: canvas.clientHeight };
  const v = state.view;
  return [(px - w / 2) / v.scale + v.cx, (py - hgt / 2) / v.scale + v.cz];
}

let drawQueued = false;
function drawMap() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    paint();
  });
}

function paint() {
  if ($('screen-edit').hidden || !state.view) return;
  const { w, h: hgt } = sizeCanvas();
  const c = colors();
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, w, hgt);
  const arr = state.dims[state.dim] || new Int32Array(0);
  const zones = state.zones[state.dim];
  const s = state.view.scale;
  const size = Math.max(s, 1);
  const sat = state.viewMode[state.dim] !== 'grid' ? state.tiles.get(state.terrainKey) : null;
  const anySel = hasSelection();

  if (sat) {
    // base tenue para los chunks sin terreno guardado y, encima, las teselas
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = c.chunk;
    for (let i = 0; i < arr.length; i += state.stride) {
      const [x, y] = toScreen(arr[i], arr[i + 1], w, hgt);
      if (x + size < 0 || y + size < 0 || x > w || y > hgt) continue;
      ctx.fillRect(x, y, size, size);
    }
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = s < sat.res;
    const tsz = TILE_CHUNKS * s;
    for (const [k, tile] of sat.tiles) {
      const comma = k.indexOf(',');
      const [x, y] = toScreen(Number(k.slice(0, comma)) * TILE_CHUNKS, Number(k.slice(comma + 1)) * TILE_CHUNKS, w, hgt);
      if (x + tsz < 0 || y + tsz < 0 || x > w || y > hgt) continue;
      ctx.drawImage(tile, x, y, tsz, tsz);
    }
    paintFilters(arr, w, hgt, size);
    // marcas encima del terreno
    for (let i = 0; i < arr.length; i += state.stride) {
      const [x, y] = toScreen(arr[i], arr[i + 1], w, hgt);
      if (x + size < 0 || y + size < 0 || x > w || y > hgt) continue;
      const del = anySel && (state.mode === 'inside') === isMarked(arr[i], arr[i + 1]);
      if (del) {
        ctx.fillStyle = c.sel;
        ctx.fillRect(x, y, size, size);
      }
      if (arr[i + 2] && s >= 3 && !anyFilter()) {
        ctx.strokeStyle = c.chest;
        ctx.lineWidth = Math.min(3, s / 6);
        ctx.strokeRect(x + 1, y + 1, size - 2, size - 2);
      }
    }
    // cuadrícula de chunks cuando se ve de cerca
    if (s >= 20) {
      ctx.strokeStyle = 'rgba(0,0,0,0.18)';
      ctx.lineWidth = 1;
      const [x0, z0] = toChunk(0, 0);
      const [x1, z1] = toChunk(w, hgt);
      ctx.beginPath();
      for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) {
        const [sx] = toScreen(x, 0, w, hgt);
        ctx.moveTo(Math.round(sx) + 0.5, 0);
        ctx.lineTo(Math.round(sx) + 0.5, hgt);
      }
      for (let z = Math.floor(z0); z <= Math.ceil(z1); z++) {
        const [, sy] = toScreen(0, z, w, hgt);
        ctx.moveTo(0, Math.round(sy) + 0.5);
        ctx.lineTo(w, Math.round(sy) + 0.5);
      }
      ctx.stroke();
    }
  } else {
    const gap = s >= 6 ? 1 : 0;
    const filtering = anyFilter();
    for (let i = 0; i < arr.length; i += state.stride) {
      const [x, y] = toScreen(arr[i], arr[i + 1], w, hgt);
      if (x + size < 0 || y + size < 0 || x > w || y > hgt) continue;
      const del = anySel && (state.mode === 'inside') === isMarked(arr[i], arr[i + 1]);
      ctx.fillStyle = del ? c.del : arr[i + 2] && !filtering ? c.chest : c.chunk;
      ctx.fillRect(x, y, size - gap, size - gap);
    }
    paintFilters(arr, w, hgt, size, gap);
    if (filtering && anySel) {
      // lo que se borrará, por encima de los colores de los filtros
      ctx.strokeStyle = c.del;
      ctx.lineWidth = Math.max(1, Math.min(3, s / 6));
      for (let i = 0; i < arr.length; i += state.stride) {
        if ((state.mode === 'inside') !== isMarked(arr[i], arr[i + 1])) continue;
        const [x, y] = toScreen(arr[i], arr[i + 1], w, hgt);
        if (x + size < 0 || y + size < 0 || x > w || y > hgt) continue;
        if (size >= 4) ctx.strokeRect(x + 0.5, y + 0.5, size - gap - 1, size - gap - 1);
      }
    }
  }

  ctx.strokeStyle = c.zone;
  ctx.lineWidth = 2;
  for (const [x1, z1, x2, z2] of zones) {
    const [ax, ay] = toScreen(x1, z1, w, hgt);
    const [bx, by] = toScreen(x2 + 1, z2 + 1, w, hgt);
    ctx.strokeRect(ax, ay, bx - ax, by - ay);
  }
  for (const p of state.players) {
    if (p.dim !== state.dim) continue;
    const [x, y] = toScreen(p.x / 16, p.z / 16, w, hgt);
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fillStyle = c.player;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }
  if (state.firstCorner) {
    const [x, y] = toScreen(state.firstCorner[0] / 16, state.firstCorner[1] / 16, w, hgt);
    ctx.strokeStyle = c.zone;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 8, y);
    ctx.lineTo(x + 8, y);
    ctx.moveTo(x, y - 8);
    ctx.lineTo(x, y + 8);
    ctx.stroke();
  }
  // origen (0,0) como referencia
  const [ox, oy] = toScreen(0, 0, w, hgt);
  ctx.fillStyle = c.zone;
  ctx.font = '11px system-ui, sans-serif';
  if (ox > -20 && ox < w && oy > -20 && oy < hgt) ctx.fillText('0,0', ox + 3, oy - 3);
}

function zoom(factor, px = canvas.clientWidth / 2, py = canvas.clientHeight / 2) {
  const [bx, bz] = toChunk(px, py);
  const v = state.view;
  v.scale = Math.max(0.02, Math.min(160, v.scale * factor));
  // mantener el punto bajo el dedo/cursor
  const [ax, az] = toChunk(px, py);
  v.cx += bx - ax;
  v.cz += bz - az;
  drawMap();
}

$('zoom-in').addEventListener('click', () => zoom(1.6));
$('zoom-out').addEventListener('click', () => zoom(1 / 1.6));
$('zoom-fit').addEventListener('click', () => {
  fitView();
  drawMap();
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect();
  zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top);
}, { passive: false });

// Un dedo: mover, pintar o marcar esquinas según la herramienta. Dos dedos: zoom y mover.
const pointers = new Map();
let gesture = null;

function endStroke() {
  if (gesture?.type === 'stroke' && gesture.stroke.changes.size) {
    state.history.push({ type: 'paint', dim: state.dim, changes: gesture.stroke.changes });
    $('result').hidden = true;
    renderZones();
    updateSummary();
  }
}

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  const r = canvas.getBoundingClientRect();
  pointers.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
  if (pointers.size === 1) {
    const p = pointers.get(e.pointerId);
    if (state.tool === 'paint' || state.tool === 'erase') {
      const [cx, cz] = toChunk(p.x, p.y).map(Math.floor);
      gesture = { type: 'stroke', stroke: { add: state.tool === 'paint', changes: new Map() }, last: [cx, cz] };
      brushAt(gesture.stroke, cx, cz);
      drawMap();
    } else {
      gesture = { type: 'pan', startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, moved: false };
    }
  } else if (pointers.size === 2) {
    endStroke();
    const [a, b] = [...pointers.values()];
    gesture = { type: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !gesture) return;
  const r = canvas.getBoundingClientRect();
  const p = { x: e.clientX - r.left, y: e.clientY - r.top };
  pointers.set(e.pointerId, p);
  if (gesture.type === 'stroke' && pointers.size === 1) {
    const [cx, cz] = toChunk(p.x, p.y).map(Math.floor);
    if (cx !== gesture.last[0] || cz !== gesture.last[1]) {
      brushLine(gesture.stroke, gesture.last[0], gesture.last[1], cx, cz);
      gesture.last = [cx, cz];
      drawMap();
    }
  } else if (gesture.type === 'pan' && pointers.size === 1) {
    if (Math.hypot(p.x - gesture.startX, p.y - gesture.startY) > 6) gesture.moved = true;
    if (gesture.moved) {
      state.view.cx -= (p.x - gesture.lastX) / state.view.scale;
      state.view.cz -= (p.y - gesture.lastY) / state.view.scale;
      drawMap();
    }
    gesture.lastX = p.x;
    gesture.lastY = p.y;
  } else if (gesture.type === 'pinch' && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    state.view.cx -= (mx - gesture.mx) / state.view.scale;
    state.view.cz -= (my - gesture.my) / state.view.scale;
    if (gesture.dist > 0) zoom(dist / gesture.dist, mx, my);
    Object.assign(gesture, { dist, mx, my });
    drawMap();
  }
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  const p = pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  if (gesture?.type === 'stroke') {
    endStroke();
    gesture = null;
  } else if (gesture?.type === 'pan' && !gesture.moved && e.type === 'pointerup') {
    tap(p.x, p.y);
  }
  if (!pointers.size) gesture = null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

function tap(px, py) {
  const [cx, cz] = toChunk(px, py);
  const bx = Math.floor(cx * 16);
  const bz = Math.floor(cz * 16);
  if (state.tool !== 'rect') {
    $('map-hint').textContent = `Punto tocado: X ${bx} · Z ${bz} (chunk ${Math.floor(cx)}, ${Math.floor(cz)}).`;
    if (anyFilter()) showChunkDetails(Math.floor(cx), Math.floor(cz));
    return;
  }
  if (!state.firstCorner) {
    state.firstCorner = [bx, bz];
    $('map-hint').textContent = `Primera esquina: X ${bx} · Z ${bz}. Toca la otra esquina (o el mismo chunk para uno solo).`;
    drawMap();
  } else {
    const [ax, az] = state.firstCorner;
    state.firstCorner = null;
    const z = blocksToChunkZone(ax, az, bx, bz);
    $('map-hint').textContent = `Rectángulo añadido: ${zoneText(z)}. Toca de nuevo para otro.`;
    addZone(z);
  }
}

window.addEventListener('resize', drawMap);
if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', drawMap);

// ---------------------------------------------------------------- guardar (app)

// En la app el mundo modificado no se descarga: el motor nativo lo escribe
// directamente en el archivo que elijas (sin pasar por la memoria del navegador).
function saveButtons(data, base, ext) {
  const btn = (format, name, label, cls) => h('button', {
    type: 'button',
    class: 'btn ' + cls,
    onclick: () => {
      $('save-status').hidden = false;
      $('save-status').replaceChildren('Elige dónde guardar ', h('strong', {}, name), '…');
      state.worker.postMessage({ type: 'save', format, name });
    },
  }, label);
  const out = [];
  if (data.mcworld) out.push(btn('mcworld', base + '.mcworld', 'Guardar .mcworld · para abrir con Minecraft', 'primary'));
  out.push(btn('zip', base + (ext === '.mcworld' && !data.nested ? '.mcworld' : '.zip'), 'Guardar .zip · misma estructura que el original (servidores)', data.mcworld ? '' : 'primary'));
  out.push(h('div', { id: 'save-status', class: 'small save-status', hidden: true }));
  out.push(h('p', { class: 'small muted' }, 'Se escribe una copia completa del mundo (ocupa lo mismo que el original): hace falta ese espacio libre donde la guardes. Puedes guardar los dos formatos, uno detrás de otro.'));
  return [...out, ...resultSteps(data)];
}

function onSaveProgress(value) {
  const box = $('save-status');
  if (!box) return;
  box.hidden = false;
  const pct = Math.round(value * 100);
  box.replaceChildren(
    h('div', {}, `Guardando el mundo modificado… ${pct} %`),
    h('div', { class: 'bar' }, h('div', { style: `width:${pct}%` })),
    h('button', { type: 'button', class: 'btn small', onclick: () => state.worker.cancel() }, 'Cancelar'));
}

function onSaved(data) {
  const box = $('save-status');
  if (box) {
    box.hidden = false;
    box.replaceChildren(h('strong', {}, '✔ Guardado: '), data.name || (data.format === 'mcworld' ? '.mcworld' : '.zip'));
  }
  toast('Mundo modificado guardado');
}

function onSaveError(message) {
  const box = $('save-status');
  if (!box) return;
  if (!message) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.replaceChildren(h('strong', { class: 'danger' }, 'No se pudo guardar: '), message);
}

// ---------------------------------------------------------------- filtros (app)
//
// Morado: chunks con muchos objetos tirados en el suelo (cada montón tirado es
//   una entidad y lo que da lag es el número de entidades).
// Rojo: chunks con objetos puestos por jugadores (contenedores, marcos,
//   soportes de armadura, vagonetas y barcos con cofre, animales con cofre o montura).
// Azul: chunks que solo son terreno explorado (ni lo uno ni lo otro); más
//   intenso si la última posición de un jugador está cerca.
// Si un chunk cumple varios, se divide en cuadros de cada color.

const FILTER_KEY = 'hardlands-chunk-filters';
const F_GROUND = 1;
const F_PLAYER = 2;
const F_TERRAIN = 4;
const F_TERRAIN_NEAR = 8;
const FILTER_COLORS = {
  ground: 'rgba(156, 39, 176, 0.8)',
  player: 'rgba(229, 57, 53, 0.7)',
  terrain: 'rgba(110, 185, 255, 0.7)',
  terrainNear: 'rgba(16, 60, 220, 0.9)',
};

try {
  Object.assign(state.filters, JSON.parse(localStorage.getItem(FILTER_KEY)) || {});
  state.filters.ground = state.filters.player = state.filters.terrain = false; // empiezan apagados
} catch {
  /* sin almacenamiento */
}

function anyFilter() {
  const f = state.filters;
  return state.stride >= 6 && (f.ground || f.player || f.terrain);
}

/** Marcas de los filtros de cada chunk de la dimensión (se recalculan si cambian los ajustes). */
function classes(dim) {
  const f = state.filters;
  const key = `${f.groundMin}|${f.near}`;
  const cached = state.cls[dim];
  if (cached?.key === key) return cached.flags;
  const arr = state.dims[dim] || new Int32Array(0);
  const st = state.stride;
  // chunks cerca de la última posición de algún jugador (círculo de `near` chunks)
  const R = f.near;
  const near = new Set();
  const nk = (x, z) => x * 8388608 + z;
  for (const p of state.players) {
    if (p.dim !== dim) continue;
    const px = Math.floor(p.x / 16);
    const pz = Math.floor(p.z / 16);
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) if (dx * dx + dz * dz <= R * R) near.add(nk(px + dx, pz + dz));
    }
  }
  const flags = new Uint8Array(arr.length / st);
  for (let i = 0, k = 0; i < arr.length; i += st, k++) {
    let v = 0;
    const holders = arr[i + 2];
    const ground = arr[i + 4];
    if (ground >= f.groundMin) v |= F_GROUND;
    if (holders > 0) v |= F_PLAYER;
    if (holders === 0 && ground === 0) v |= near.has(nk(arr[i], arr[i + 1])) ? F_TERRAIN_NEAR : F_TERRAIN;
    flags[k] = v;
  }
  state.cls[dim] = { key, flags };
  return flags;
}

/** Colores de un chunk según los filtros activos. */
function filterColors(v) {
  const f = state.filters;
  const out = [];
  if (f.ground && v & F_GROUND) out.push(FILTER_COLORS.ground);
  if (f.player && v & F_PLAYER) out.push(FILTER_COLORS.player);
  if (f.terrain && v & F_TERRAIN_NEAR) out.push(FILTER_COLORS.terrainNear);
  else if (f.terrain && v & F_TERRAIN) out.push(FILTER_COLORS.terrain);
  return out;
}

// Un color: el chunk entero. Varios: cuadros alternos (2 × 2) de cada color.
function paintFilters(arr, w, hgt, size, gap = 0) {
  if (!anyFilter()) return;
  const flags = classes(state.dim);
  const st = state.stride;
  const inner = size - gap;
  const half = inner / 2;
  for (let i = 0, k = 0; i < arr.length; i += st, k++) {
    if (!flags[k]) continue;
    const cols = filterColors(flags[k]);
    if (!cols.length) continue;
    const [x, y] = toScreen(arr[i], arr[i + 1], w, hgt);
    if (x + size < 0 || y + size < 0 || x > w || y > hgt) continue;
    if (cols.length === 1) {
      ctx.fillStyle = cols[0];
      ctx.fillRect(x, y, inner, inner);
      continue;
    }
    // arriba-izquierda, arriba-derecha, abajo-izquierda, abajo-derecha (tablero)
    const order = [cols[0], cols[1], cols[1 + (cols.length > 2 ? 1 : 0)], cols[0]];
    ctx.fillStyle = order[0];
    ctx.fillRect(x, y, half, half);
    ctx.fillStyle = order[1];
    ctx.fillRect(x + half, y, half, half);
    ctx.fillStyle = order[2];
    ctx.fillRect(x, y + half, half, half);
    ctx.fillStyle = order[3];
    ctx.fillRect(x + half, y + half, half, half);
  }
}

function saveFilters() {
  try {
    localStorage.setItem(FILTER_KEY, JSON.stringify({ groundMin: state.filters.groundMin, near: state.filters.near }));
  } catch {
    /* sin almacenamiento */
  }
}

function syncFilterControls() {
  const f = state.filters;
  $('f-ground').checked = f.ground;
  $('f-player').checked = f.player;
  $('f-terrain').checked = f.terrain;
  $('f-ground-min').value = String(f.groundMin);
  $('f-near').value = String(f.near);
  document.querySelector('.map-legend-filters').hidden = !anyFilter();
  for (const [id, on] of [['lg-ground', f.ground], ['lg-player', f.player], ['lg-terrain', f.terrain], ['lg-terrain-near', f.terrain]]) $(id).hidden = !on;
}

for (const id of ['f-ground', 'f-player', 'f-terrain']) {
  $(id).addEventListener('change', (e) => {
    state.filters[{ 'f-ground': 'ground', 'f-player': 'player', 'f-terrain': 'terrain' }[id]] = e.target.checked;
    syncFilterControls();
    if (anyFilter() && !state.detailsFor && hasSelection()) scheduleSelectionDetails(0);
    renderFilterDetails();
    drawMap();
  });
}
$('f-ground-min').addEventListener('change', (e) => {
  const v = Math.round(Number(e.target.value));
  state.filters.groundMin = v >= 1 && v <= 100000 ? v : 50;
  saveFilters();
  syncFilterControls();
  renderFilterDetails();
  drawMap();
});
$('f-near').addEventListener('change', (e) => {
  state.filters.near = Number(e.target.value) || 8;
  saveFilters();
  renderFilterDetails();
  drawMap();
});
syncFilterControls();

// ---- detalle: lo que hay en el chunk tocado o en lo marcado

let detailsTimer;
function scheduleSelectionDetails(delay = 400) {
  if (state.stride < 6) return;
  clearTimeout(detailsTimer);
  if (!hasSelection()) {
    if (state.detailsFor?.selection) {
      state.detailsFor = null;
      renderFilterDetails();
    }
    return;
  }
  if (!anyFilter()) return;
  detailsTimer = setTimeout(() => {
    requestDetails({ selection: true, title: 'Lo marcado en el mapa', zones: state.zones[state.dim].map((z) => [...z]), painted: [...state.painted[state.dim]] });
  }, delay);
}

function showChunkDetails(cx, cz) {
  if (!(state.exists[state.dim] || new Set()).has(chunkId(cx, cz))) {
    state.detailsFor = { title: `Chunk ${cx}, ${cz}`, empty: true, zones: [], painted: [] };
    renderFilterDetails();
    return;
  }
  requestDetails({ title: `Chunk ${cx}, ${cz} · bloques X ${cx * 16}…${cx * 16 + 15}, Z ${cz * 16}…${cz * 16 + 15}`, zones: [[cx, cz, cx, cz]], painted: [] });
}

function requestDetails(what) {
  state.detailsFor = { ...what, dim: state.dim, loading: true };
  const req = ++state.detailsReq;
  state.detailsFor.req = req;
  renderFilterDetails();
  state.worker.postMessage({ type: 'details', req, dim: state.dim, zones: what.zones, painted: what.painted });
}

function onDetails(data, error) {
  const d = state.detailsFor;
  if (!d || (data && data.req !== d.req)) return;
  d.loading = false;
  d.data = data;
  d.error = error;
  renderFilterDetails();
}

/** Chunks azules (y cuántos con un jugador cerca) dentro de lo que se muestra. */
function terrainCount(d) {
  const arr = state.dims[d.dim] || new Int32Array(0);
  const flags = classes(d.dim);
  const painted = new Set(d.painted);
  let blue = 0;
  let nearN = 0;
  for (let i = 0, k = 0; i < arr.length; i += state.stride, k++) {
    if (!(inZones(arr[i], arr[i + 1], d.zones) || painted.has(chunkId(arr[i], arr[i + 1])))) continue;
    if (flags[k] & F_TERRAIN) blue++;
    if (flags[k] & F_TERRAIN_NEAR) nearN++;
  }
  return { blue, near: nearN };
}

const nChunks = (n) => `${fmt.format(n)} ${n === 1 ? 'chunk' : 'chunks'}`;

function itemList(rows, render) {
  const LIMIT = 12;
  const li = (r) => h('li', {}, ...render(r));
  const list = h('ul', { class: 'fd-list' }, rows.slice(0, LIMIT).map(li));
  if (rows.length <= LIMIT) return list;
  return h('div', {}, list, h('details', {}, h('summary', { class: 'small' }, `Ver los ${fmt.format(rows.length)} tipos`), h('ul', { class: 'fd-list' }, rows.slice(LIMIT).map(li))));
}

function renderFilterDetails() {
  const box = $('filter-details');
  if (!box) return;
  const d = state.detailsFor;
  if (!anyFilter()) {
    box.replaceChildren(h('p', { class: 'small muted' }, 'Activa un filtro para colorear el mapa y ver qué hay en cada chunk.'));
    return;
  }
  if (!d) {
    box.replaceChildren(h('p', { class: 'small muted' }, 'Toca un chunk con «Mover» para ver qué tiene, o marca una zona (Pintar, Rectángulo o coordenadas) para ver el total de la zona.'));
    return;
  }
  const f = state.filters;
  const parts = [h('div', { class: 'fd-title' }, d.title)];
  if (d.empty) {
    parts.push(h('p', { class: 'small muted' }, 'Este chunk no existe en el mundo (no se ha generado).'));
  } else if (d.loading) {
    parts.push(h('p', { class: 'small muted' }, 'Calculando…'));
  } else if (d.error) {
    parts.push(h('p', { class: 'small danger' }, 'No se pudo calcular: ' + d.error));
  } else if (d.data) {
    const x = d.data;
    if (d.selection) parts.push(h('p', { class: 'small muted' }, `${nChunks(x.chunks)} ${x.chunks === 1 ? 'generado' : 'generados'} en la zona.`));
    if (f.ground) {
      const heavy = d.selection ? null : x.groundStacks >= f.groundMin;
      parts.push(h('div', { class: 'fd-sec fd-ground' },
        h('strong', {}, h('i', { class: 'sw sw-f-ground' }), 'Tirado en el suelo: '),
        x.groundStacks
          ? `${fmt.format(x.groundStacks)} ${x.groundStacks === 1 ? 'montón' : 'montones'} (entidades) con ${fmt.format(x.groundItems)} objetos` +
            (d.selection ? ` en ${nChunks(x.groundChunks)}` : heavy ? ' · supera el límite del filtro' : ' · por debajo del límite del filtro')
          : 'nada.',
        x.ground.length ? itemList(x.ground, ([id, items, stacks]) => [h('span', {}, itemLabel(id, state.names)), h('span', { class: 'muted' }, ` ×${fmt.format(items)} · ${fmt.format(stacks)} ${stacks === 1 ? 'montón' : 'montones'}`)]) : null));
    }
    if (f.player) {
      parts.push(h('div', { class: 'fd-sec fd-player' },
        h('strong', {}, h('i', { class: 'sw sw-f-player' }), 'Puesto por jugadores: '),
        x.holders
          ? `${fmt.format(x.playerItems)} objetos en ${fmt.format(x.holders)} ${x.holders === 1 ? 'sitio' : 'sitios'} (cofres, barriles, marcos…)` + (d.selection ? ` · ${nChunks(x.playerChunks)}` : '')
          : 'nada.',
        x.player.length ? itemList(x.player, ([id, items]) => [h('span', {}, itemLabel(id, state.names)), h('span', { class: 'muted' }, ` ×${fmt.format(items)}`)]) : null));
    }
    if (f.terrain) {
      const t = terrainCount(d);
      const one = !d.selection;
      parts.push(h('div', { class: 'fd-sec fd-terrain' },
        h('strong', {}, h('i', { class: 'sw sw-f-terrain' }), 'Solo terreno: '),
        one
          ? (t.near ? `sí, y hay un jugador a ${f.near} chunks o menos.` : t.blue ? 'sí (ni objetos de jugadores ni objetos tirados).' : 'no.')
          : nChunks(t.blue + t.near) + (t.near ? `, ${fmt.format(t.near)} con un jugador cerca` : '') + '.'));
    }
  }
  if (!d.selection && hasSelection()) {
    parts.push(h('button', { type: 'button', class: 'btn small', onclick: () => scheduleSelectionDetails(0) }, 'Ver lo marcado'));
  }
  box.replaceChildren(...parts);
}

// nombres en español de los objetos (para el detalle de los filtros)
if (native) {
  fetch(new URL('../data/names_es.json', import.meta.url))
    .then((r) => (r.ok ? r.json() : null))
    .then((n) => {
      if (n) state.names = n;
    })
    .catch(() => {});
}

// En Android (navegador) se avisa de que existe la app.
if (!native && /Android/i.test(navigator.userAgent)) $('app-hint').hidden = false;

setTool('move');
checkPreviousCrash();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

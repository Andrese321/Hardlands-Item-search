import './version.js';
import {
  prepare, search, groupByPlace, itemLabel, entityLabel, enchantLabel, nearDistance, nearCircles,
  DIMENSIONS, CONTAINERS, PLAYER_SECTIONS, EXACT,
} from './search.js';
import { saveIndex, loadIndex, getAliases, setAlias, getGamertags, addGamertags } from './storage.js';
import { contentsOf, locAt, locCount } from './itemindex.js';
import { decodeNativeIndex } from './nativeindex.js';
import { mcText } from './mctext.js';
import { xuidForms } from './md5.js';
import { loadAtlas, importPackFile, importPackBin, clearAtlas, atlasInfo } from './icons.js';
import { setupInventory, inventoryGrid, itemIcon } from './inventory.js';
import { checkBeforeOpen, looksLikeTar, markStart, markDone, markStatus, markProgress, markSpeed, checkPreviousCrash, explainError } from './sizewarn.js';

const $ = (id) => document.getElementById(id);

// Dentro de la app de Android, el mundo lo lee el motor nativo (mucho más rápido).
const native = window.HardlandsNative ?? null;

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

const fmt = new Intl.NumberFormat('es-ES');

const state = {
  names: { items: {}, entities: {} },
  index: null,
  prepared: null,
  aliases: {},
  kind: 'all',
  dim: 'all',
  player: null,
  near: null, // {player, r}: buscar alrededor de un jugador
  worker: null,
};

setupInventory(h, { label: (id) => itemLabel(id, state.names), enchant: enchantLabel, fmt });

// ---------------------------------------------------------------- pantallas

function show(screen) {
  for (const id of ['screen-load', 'screen-progress', 'screen-choose', 'screen-app']) $(id).hidden = id !== screen;
  $('error').hidden = true;
}

function showError(message) {
  markDone();
  message = explainError(message);
  for (const id of ['screen-progress', 'screen-choose']) $(id).hidden = true;
  $('screen-load').hidden = false;
  $('error-text').textContent = message;
  $('error').hidden = false;
  $('error').scrollIntoView({ behavior: 'smooth' });
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2200);
}

// ---------------------------------------------------------------- escaneo

function startWorker() {
  state.worker?.terminate();
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => onScanMessage(data, worker);
  worker.onerror = (e) => {
    showError('Error interno: ' + (e.message || 'el navegador no pudo ejecutar el lector.') +
      ' Prueba con una versión reciente de Chrome, Safari o Firefox.');
  };
  state.worker = worker;
  return worker;
}

/** Mensajes del lector (el worker de la página o el motor nativo de la app). */
function onScanMessage(data, worker = null) {
  if (data.type === 'speed') {
    // tiempo que queda: lo que lleva la búsqueda × lo que falta / lo hecho
    const t = Date.now();
    if (!speedStart) speedStart = { t, p: lastProgress };
    const done = lastProgress - speedStart.p;
    const left = done > 0.01 ? ((t - speedStart.t) * (1 - lastProgress)) / done : null;
    const sp = $('progress-speed');
    sp.hidden = false;
    sp.textContent = `⏱ ${data.text}` + (left != null ? ` · queda aprox. ${leftText(left)}` : '');
    markSpeed(data.text);
  } else if (data.type === 'progress') {
    lastProgress = data.value;
    $('progress-bar').style.width = `${Math.round(data.value * 100)}%`;
    markProgress(data.value, data.detail);
  } else if (data.type === 'status') {
    $('progress-status').textContent = data.text;
    markStatus(data.text);
    speedStart = null; // fase nueva: el cálculo del tiempo que queda empieza de cero
    lastProgress = 0;
  } else if (data.type === 'choose') {
    chooseWorld(data.worlds);
  } else if (data.type === 'done') {
    markDone();
    worker?.terminate();
    state.worker = null;
    if (data.index) onIndex(data.index, true);
    else loadNativeIndex(data.url);
  } else if (data.type === 'cancelled') {
    markDone();
    show('screen-load');
  } else if (data.type === 'error') {
    worker?.terminate();
    state.worker = null;
    showError(data.message);
  }
}

async function loadNativeIndex(url) {
  $('progress-status').textContent = 'Abriendo el índice…';
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    onIndex(decodeNativeIndex(await res.arrayBuffer()), true);
  } catch (e) {
    showError('No se pudo abrir el índice creado por la app: ' + (e?.message || e));
  }
}

let speedStart = null;
let lastProgress = 0;
function leftText(ms) {
  const m = Math.round(ms / 60000);
  return m < 1 ? 'menos de 1 min' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function beginScan(message) {
  speedStart = null;
  lastProgress = 0;
  $('progress-speed').hidden = true;
  show('screen-progress');
  $('progress-bar').style.width = '0%';
  $('progress-status').textContent = 'Preparando…';
  startWorker().postMessage(message);
}

function chooseWorld(worlds) {
  show('screen-choose');
  const list = $('world-list');
  list.replaceChildren(
    ...worlds.map((prefix) =>
      h('button', {
        class: 'btn',
        onclick: () => {
          show('screen-progress');
          if (native) native.scan(prefix);
          else state.worker.postMessage({ type: 'scan', prefix });
        },
      }, prefix.replace(/\/$/, '') || '(carpeta principal)'),
    ),
  );
}

// ---------------------------------------------------------------- zona de búsqueda

const AREA_KEY = 'hardlands-zona';
const MAX_RADIUS = 8000; // igual que en world.js

function areaMode() {
  return document.querySelector('input[name=area]:checked')?.value || 'all';
}

/** Zona elegida (null = todo el mundo) o undefined si los datos no son válidos. */
function readArea() {
  const err = $('area-error');
  err.hidden = true;
  if (areaMode() !== 'point') return null;
  const nums = ['area-x', 'area-z', 'area-r'].map((id) => $(id).value.trim());
  const [x, z, r] = nums.map(Number);
  let msg = '';
  if (nums.some((v) => v === '') || ![x, z, r].every(Number.isInteger)) msg = 'Escribe X, Z y el radio como números enteros.';
  else if (r < 1 || r > MAX_RADIUS) msg = `El radio debe estar entre 1 y ${fmt.format(MAX_RADIUS)} bloques.`;
  else if (Math.abs(x) > 30000000 || Math.abs(z) > 30000000) msg = 'Esas coordenadas están fuera del mundo.';
  if (msg) {
    err.textContent = msg;
    err.hidden = false;
    err.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return undefined;
  }
  const dim = Number($('area-dim').value);
  if (dim === 1 && $('area-scale').checked) return { ...toNether(x, z, r), dim, from: { x, z, r } };
  return { x, z, r, dim };
}

// 1 bloque del Nether = 8 del mundo normal (como los portales).
function toNether(x, z, r) {
  return { x: Math.floor(x / 8), z: Math.floor(z / 8), r: Math.max(1, Math.round(r / 8)) };
}

function saveArea() {
  try {
    localStorage.setItem(AREA_KEY, JSON.stringify({
      mode: areaMode(), x: $('area-x').value, z: $('area-z').value, r: $('area-r').value, dim: $('area-dim').value,
      scale: $('area-scale').checked,
      entities: $('opt-entities').checked,
    }));
  } catch {
    /* sin almacenamiento */
  }
}

function syncArea() {
  $('area-fields').hidden = areaMode() !== 'point';
  $('area-error').hidden = true;
  const nether = $('area-dim').value === '1';
  $('area-scale-box').hidden = !nether;
  const info = $('area-scale-info');
  const [x, z, r] = ['area-x', 'area-z', 'area-r'].map((id) => Number($(id).value));
  const show = nether && $('area-scale').checked && [x, z, r].every(Number.isInteger) && r >= 1;
  info.hidden = !show;
  if (show) {
    const n = toNether(x, z, r);
    info.textContent = `En el Nether: X ${n.x} · Z ${n.z} · radio ${fmt.format(n.r)} bloques.`;
  }
}

function restoreArea() {
  try {
    const a = JSON.parse(localStorage.getItem(AREA_KEY) || 'null');
    if (a) {
      for (const id of ['x', 'z', 'r', 'dim']) if (a[id] != null && a[id] !== '') $('area-' + id).value = a[id];
      $('area-scale').checked = !!a.scale;
      $('opt-entities').checked = !!a.entities;
      const radio = document.querySelector(`input[name=area][value=${a.mode === 'point' ? 'point' : 'all'}]`);
      if (radio) radio.checked = true;
    }
  } catch {
    /* sin almacenamiento */
  }
  syncArea();
}

for (const r of document.querySelectorAll('input[name=area]')) {
  r.addEventListener('change', () => {
    syncArea();
    saveArea();
  });
}
for (const id of ['area-x', 'area-z', 'area-r', 'area-dim', 'area-scale', 'opt-entities']) {
  $(id).addEventListener('change', () => {
    syncArea();
    saveArea();
  });
  $(id).addEventListener('input', syncArea);
}

function areaText(a) {
  const from = a.from ? ` = X ${a.from.x} · Z ${a.from.z} · radio ${fmt.format(a.from.r)} del mundo normal` : '';
  return `radio de ${fmt.format(a.r)} bloques alrededor de X ${a.x} · Z ${a.z} (${dimName(a.dim)}${from})`;
}

$('input-zip').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const area = readArea();
  if (area === undefined) return;
  if (!file || !(await checkBeforeOpen(file.size, { tar: looksLikeTar(file.name), tool: 'items' }))) return;
  markStart(`«${file.name}»`, file.size);
  beginScan({ type: 'open', zip: file, area, entities: $('opt-entities').checked });
});

$('input-folder').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  const area = readArea();
  if (area === undefined) return;
  const size = files.reduce((s, f) => s + f.size, 0);
  if (!files.length || !(await checkBeforeOpen(size, { tool: 'items' }))) return;
  markStart('la carpeta del mundo', size);
  beginScan({ type: 'open', files, area, entities: $('opt-entities').checked });
});

// En la app: los botones abren el selector de Android y lee el motor nativo.
function setupNative() {
  document.body.classList.add('native');
  const zipBtn = $('input-zip').parentElement;
  zipBtn.lastChild.textContent = ' Abrir archivo .mcworld, .zip o .tar.gz';
  $('btn-cancel').hidden = false;
  for (const [id, kind] of [['input-zip', 'zip'], ['input-folder', 'folder']]) {
    $(id).addEventListener('click', (e) => {
      e.preventDefault();
      const area = readArea();
      if (area === undefined) return;
      speedStart = null;
      lastProgress = 0;
      $('progress-speed').hidden = true;
      show('screen-progress');
      $('progress-bar').style.width = '0%';
      $('progress-status').textContent = 'Elige el mundo…';
      native.open(kind, JSON.stringify({ area, entities: $('opt-entities').checked }));
    });
  }
  window.hlNativeEvent = (data) => {
    const type = String(data.type);
    if (type.startsWith('pack-')) onPackEvent(data);
    else if (type.startsWith('text-')) onTextFile(data);
    else onScanMessage(data);
  };
  const hint = document.querySelector('.size-hint');
  hint.replaceChildren('📱 App de Android: lee el mundo con el motor nativo, mucho más rápido que el navegador. ' +
    'El borrado de chunks (con filtros de chunks pesados) está en la pestaña Chunks; las demás herramientas (archivos, semilla, HoloPrint), en ',
  h('a', { href: 'https://andrese321.github.io/Hardlands-Item-search/' }, 'la página web'), '.');
  try {
    const v = $('app-version');
    v.textContent += ` · app ${native.version()}`;
  } catch {
    /* sin versión */
  }
  $('btn-cancel').addEventListener('click', () => {
    $('progress-status').textContent = 'Cancelando…';
    native.cancel();
  });
}
if (native) setupNative();
else if (/Android/i.test(navigator.userAgent)) $('app-hint').hidden = false;

$('btn-error').addEventListener('click', () => {
  $('error').hidden = true;
});

$('btn-change').addEventListener('click', () => {
  show('screen-load');
  refreshCached();
});

// ---------------------------------------------------------------- índice cargado

async function onIndex(index, fresh) {
  state.index = index;
  state.prepared = prepare(index, state.names);
  state.aliases = getAliases(index.worldName);
  state.player = null;
  state.near = null;
  if (fresh) saveIndex(index).catch(() => {});

  $('world-name').textContent = index.worldName;
  const s = index.stats;
  $('world-stats').textContent =
    `${fmt.format(s.total)} objetos · ${fmt.format(s.containers)} contenedores · ` +
    `${fmt.format(s.players)} jugadores · escaneado ${new Date(index.scannedAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}`;
  const tn = $('timing-note');
  tn.hidden = !index.timing;
  if (index.timing) tn.textContent = `⏱ Tardó ${index.timing.text.replace(/ en total:/, ':')}`;
  const an = $('area-note');
  const parts = [];
  if (index.area) parts.push(`📍 Solo la zona: ${areaText(index.area)}. Los resultados van del más cercano al más lejano.`);
  if (index.entities === false) parts.push('Sin entidades: solo contenedores (cofres, barriles, shulkers…) y jugadores.');
  an.hidden = !parts.length;
  an.textContent = parts.join(' ');

  const notes = [...index.warnings];
  if (s.lootChests) {
    notes.push(s.lootChests === 1
      ? 'Hay 1 cofre de botín (aldea, templo…) que nunca se ha abierto: su contenido aún no existe en el mundo.'
      : `Hay ${fmt.format(s.lootChests)} cofres de botín (aldeas, templos…) que nunca se han abierto: su contenido aún no existe en el mundo.`);
  }
  const warn = $('warnings');
  warn.hidden = !notes.length;
  warn.replaceChildren(h('strong', {}, 'Avisos'), h('ul', {}, notes.map((n) => h('li', {}, n))));

  show('screen-app');
  selectTab('search');
  renderPlayers();
  runSearch();
  $('query').focus({ preventScroll: true });
}

async function refreshCached() {
  try {
    const cached = await loadIndex();
    if (!cached) return;
    $('cached').hidden = false;
    const b = $('btn-cached');
    b.textContent = `${cached.worldName} · ${new Date(cached.scannedAt).toLocaleDateString('es-ES')}` +
      (cached.area ? ` · radio ${fmt.format(cached.area.r)} en X ${cached.area.x} Z ${cached.area.z}` : '') +
      (cached.entities === false ? ' · sin entidades' : '');
    b.onclick = () => onIndex(cached, false);
  } catch {
    /* sin caché */
  }
}

// ---------------------------------------------------------------- búsqueda

let gamertags = getGamertags();
let byForm = null; // cada forma en que puede estar guardado un XUID → {xuid, name}

function gamertagForms() {
  if (!byForm) {
    byForm = new Map();
    for (const [xuid, name] of Object.entries(gamertags)) for (const f of xuidForms(xuid)) byForm.set(f, { xuid, name });
  }
  return byForm;
}

/** XUID y gamertag de un jugador del mundo, si están en el xuids.txt cargado. */
function gamertagOf(id) {
  const p = state.index?.players.find((x) => x.id === id);
  if (!p?.xuids) return null;
  const forms = gamertagForms();
  for (const x of p.xuids) {
    const g = forms.get(x.toLowerCase());
    if (g) return g;
  }
  return null;
}

function playerName(id) {
  if (state.aliases[id]) return state.aliases[id];
  const g = gamertagOf(id);
  if (g) return g.name;
  if (id === '~local_player') return 'Anfitrión (jugador local)';
  const short = id.replace(/^player_server_/, '').slice(0, 8);
  return `Jugador ${short}`;
}

function dimName(d) {
  return DIMENSIONS[d] ?? `Dimensión ${d}`;
}

function coords(loc) {
  if (loc.x == null) return null;
  return h('span', { class: 'coords' }, `X ${loc.x} · Y ${loc.y} · Z ${loc.z}`);
}

function tpCommand(loc) {
  const tp = `tp @s ${loc.x} ${loc.y} ${loc.z}`;
  const dim = { 1: 'nether', 2: 'the_end' }[loc.dim];
  return dim ? `/execute in ${dim} run ${tp}` : `/${tp}`;
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copiado: ' + text);
  } catch {
    window.prompt('Copia el comando:', text);
  }
}

/** Título de un sitio: texto, o [texto, nombre coloreado…] si tiene nombre propio. */
function placeTitle(loc) {
  if (loc.kind === 'player') {
    return `${playerName(loc.player)} · ${PLAYER_SECTIONS[loc.section] ?? loc.section}`;
  }
  const base = loc.kind === 'container'
    ? CONTAINERS[loc.type] ?? loc.type
    : entityLabel(loc.type, state.names);
  return loc.label ? [`${base} «`, mcText(loc.label), '»'] : base;
}

function itemTags(items) {
  const tags = [];
  for (const it of items) {
    if (it.name) tags.push(h('span', { class: 'tag' }, '«', mcText(it.name), '»'));
    if (it.ench) tags.push(h('span', { class: 'tag' }, it.ench.map(([id, lvl]) => enchantLabel(id, lvl)).join(', ')));
  }
  return tags;
}

// ---------------------------------------------------------------- contenido

/** Lo que hay dentro de una shulker (o bolsa), sumando lo de dentro de lo de dentro. */
function insideTotal(node) {
  return node.children.reduce((n, c) => n + c.item.count + insideTotal(c), 0);
}

function contentsList(nodes, hitId) {
  const has = (n) => n.item.id === hitId || n.children.some(has);
  const sorted = [...nodes].sort((a, b) => (b.children.length > 0) - (a.children.length > 0));
  return h('ul', { class: 'cd-list' }, sorted.map((node) => {
    const it = node.item;
    const row = (extra) => h('div', { class: 'cd-row' + (it.id === hitId ? ' cd-hit' : '') },
      atlasInfo() ? itemIcon(it.id, 'ic cd-ic') : null,
      h('span', { class: 'cd-n' }, '×' + fmt.format(it.count)),
      h('span', { class: 'cd-name' }, itemLabel(it.id, state.names), extra, h('div', {}, itemTags([it]))));
    if (!node.children.length) return h('li', {}, row(null));
    const n = node.children.length;
    const box = h('details', { class: 'cd-box' },
      h('summary', {}, row(h('span', { class: 'cd-inside' },
        ` · dentro: ${n === 1 ? '1 montón' : `${fmt.format(n)} montones`}, ${fmt.format(insideTotal(node))} objetos`))),
      contentsList(node.children, hitId));
    // se abre sola si dentro está lo que se buscaba (o si es la única)
    if ((hitId && node.children.some(has)) || nodes.length === 1) box.open = true;
    return h('li', {}, box);
  }));
}

const VIEW_KEY = 'hardlands-inv-view';
let invView = 'grid';
try {
  invView = localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
} catch {
  /* sin almacenamiento */
}
let lastContents = null;

/** Botones Cuadrícula / Lista y aviso de texturas. */
function contentsTools() {
  const btn = (view, text) => h('button', {
    type: 'button',
    class: 'seg' + (invView === view ? ' active' : ''),
    'aria-pressed': String(invView === view),
    onclick: () => {
      invView = view;
      try {
        localStorage.setItem(VIEW_KEY, view);
      } catch {
        /* sin almacenamiento */
      }
      rerenderContents();
    },
  }, text);
  const tools = h('div', { class: 'cd-tools' }, h('div', { class: 'segs' }, btn('grid', 'Como en el juego'), btn('list', 'Lista')));
  if (invView === 'grid') {
    // qué significa cada marca de las casillas
    tools.append(h('div', { class: 'small muted inv-legend' },
      h('span', {}, h('i', { class: 'lg lg-inside' }), 'lleva objetos dentro: toca dos veces para abrir'),
      h('span', {}, h('i', { class: 'lg lg-named' }), 'tiene nombre personalizado'),
      lastContents?.[3] ? h('span', {}, h('i', { class: 'lg lg-hit' }), 'lo que buscaste') : null,
      h('span', {}, h('i', { class: 'lg lg-glint' }), 'encantado')));
  }
  if (!atlasInfo() && invView === 'grid') {
    tools.append(h('div', { class: 'small muted cd-tex' }, 'Sin dibujos de los objetos. ',
      h('button', { type: 'button', class: 'linkish', onclick: startPackImport }, 'Cargar texturas'),
      ' (el paquete oficial de Minecraft, ',
      h('button', { type: 'button', class: 'linkish', onclick: () => { $('contents').close(); show('screen-load'); refreshCached(); $('tex-card').open = true; $('tex-card').scrollIntoView(); } }, 'cómo'), ')',
      h('span', { class: 'cd-tex-status' })));
  }
  return tools;
}

/** Muestra lo que hay en uno o varios sitios: [{ heading?, loc }]. */
function openContents(title, subtitle, sections, hitId = null) {
  lastContents = [title, subtitle, sections, hitId];
  $('cd-title').replaceChildren(...[].concat(title));
  $('cd-sub').replaceChildren(...[].concat(subtitle ?? []));
  const body = [contentsTools()];
  let any = false;
  let group = null; // desplegable de las secciones con el mismo «group»
  let groups = 0;
  const hasHit = (nodes) => nodes.some((n) => n.item.id === hitId || hasHit(n.children));
  for (const s of sections) {
    const roots = contentsOf(state.index, s.loc);
    if (!roots.length) continue;
    any = true;
    let put = (el) => body.push(el);
    if (s.group) {
      if (group?.name !== s.group) {
        group = { name: s.group, el: h('details', { class: 'cd-group' }, h('summary', {}, s.group)) };
        if (groups++ === 0 && !hitId) group.el.open = true; // sin búsqueda: el primero abierto
        body.push(group.el);
      }
      if (hitId && hasHit(roots)) group.el.open = true; // abierto el que tiene lo buscado
      const el = group.el;
      put = (x) => el.append(x);
    }
    if (s.heading) put(h('div', { class: 'cd-section' }, s.heading));
    put(invView === 'grid'
      ? inventoryGrid(roots, { where: locAt(state.index, s.loc), hitId, autoOpen: true })
      : contentsList(roots, hitId));
  }
  if (!any) body.push(h('div', { class: 'empty' }, 'Aquí no hay objetos.'));
  $('cd-body').replaceChildren(...body);
  const d = $('contents');
  if (!d.open) d.showModal();
  $('cd-body').scrollTop = 0;
  d.scrollTop = 0;
}

function rerenderContents() {
  if (lastContents && $('contents').open) openContents(...lastContents);
}

// ---------------------------------------------------------------- texturas

function texStatus(text) {
  $('tex-status').hidden = !text;
  $('tex-status').textContent = text || '';
  const inDialog = document.querySelector('.cd-tex-status');
  if (inDialog) inDialog.textContent = text ? ' · ' + text : '';
}

function refreshTex() {
  const a = atlasInfo();
  $('tex-state').textContent = a ? `cargadas (${fmt.format(a.count)} objetos)` : 'sin cargar';
  $('tex-state').classList.toggle('ok', !!a);
  $('btn-pack-clear').hidden = !a;
}

async function packDone(work) {
  try {
    await work;
    texStatus('');
    refreshTex();
    toast('Texturas cargadas');
    rerenderContents();
  } catch (e) {
    texStatus('No se pudieron cargar: ' + (e?.message || e));
  }
}

function startPackImport() {
  if (native) {
    texStatus('Elige el paquete de recursos…');
    native.importPack();
  } else {
    $('input-pack').click();
  }
}

function onPackEvent(data) {
  if (data.type === 'pack-status') texStatus(data.text);
  else if (data.type === 'pack-done') packDone(importPackBin(data.url, texStatus));
  else if (data.type === 'pack-error') texStatus('No se pudieron cargar: ' + data.message);
  else texStatus('');
}

$('input-pack').addEventListener('click', (e) => {
  if (!native) return;
  e.preventDefault();
  startPackImport();
});
$('input-pack').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) packDone(importPackFile(f, texStatus));
});
$('btn-pack-clear').addEventListener('click', async () => {
  await clearAtlas();
  refreshTex();
  toast('Texturas quitadas');
});

$('cd-close').addEventListener('click', () => $('contents').close());
$('contents').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close(); // toque fuera del recuadro
});

/** Inventario, armadura, cofre de Ender… de un jugador. */
function openPlayer(id, hitId = null) {
  const order = ['Inventory', 'Armor', 'Offhand', 'Mainhand', 'EnderChestInventory', 'PlayerUIItems'];
  const sections = [];
  for (let i = 0; i < locCount(state.index); i++) {
    const loc = locAt(state.index, i);
    if (loc.kind !== 'player' || loc.player !== id) continue;
    // dos desplegables: inventario (con armadura y manos) y cofre de Ender
    const ender = loc.section === 'EnderChestInventory';
    sections.push({ loc: i, section: loc.section, group: ender ? 'Cofre de Ender' : 'Inventario', heading: ender ? null : PLAYER_SECTIONS[loc.section] ?? loc.section });
  }
  const rank = (s) => (order.includes(s) ? order.indexOf(s) : order.length);
  sections.sort((a, b) => rank(a.section) - rank(b.section));
  const p = state.index.players.find((x) => x.id === id);
  openContents(playerName(id), p ? ['Última posición: ', coords(p) ?? '—', ` · ${dimName(p.dim)}`] : null, sections, hitId);
}

function renderPlace(place, hitId = null) {
  const { loc, via, count, items } = place;
  const detail = [];
  if (loc.kind === 'player') {
    detail.push('Última posición: ', coords(loc) ?? '—', ` · ${dimName(loc.dim)}`);
  } else {
    detail.push(coords(loc) ?? 'Posición desconocida', ` · ${dimName(loc.dim)}`);
  }
  const area = state.index.area;
  const near = nearFilter();
  if (near && loc.kind !== 'player' && loc.x != null) {
    const c = coveringCircle(near, loc);
    detail.push(h('span', { class: 'dist' }, ` · a ${fmt.format(Math.round(nearDistance(near, loc)))} bloques de ${playerName(near.player)}` +
      (c && c.player !== near.player ? ` (cerca de ${playerName(c.player)})` : '')));
  } else if (area && loc.x != null) {
    detail.push(h('span', { class: 'dist' }, ` · a ${fmt.format(Math.round(Math.hypot(loc.x - area.x, loc.z - area.z)))} bloques del punto`));
  }
  if (via.length) {
    detail.push(h('br'), 'Dentro de: ' + via.map((id) => itemLabel(id, state.names)).join(' → '));
  }
  const tags = itemTags(items);
  return h('li', { class: 'place' },
    h('div', { class: 'place-title' }, placeTitle(loc)),
    h('div', { class: 'place-count' }, '×' + fmt.format(count)),
    h('div', { class: 'place-detail' }, ...detail, tags.length ? h('div', {}, tags) : null),
    h('div', { class: 'place-actions' },
      h('button', {
        class: 'btn small',
        onclick: () => {
          if (loc.kind === 'player') return openPlayer(loc.player, hitId);
          openContents(placeTitle(loc), [coords(loc) ?? 'Posición desconocida', ` · ${dimName(loc.dim)}`], [{ loc: place.locId }], hitId);
        },
      }, via.length ? 'Ver contenido' : loc.kind === 'player' ? 'Ver inventario' : 'Ver qué hay aquí'),
      loc.x != null ? h('button', { class: 'btn small', onclick: () => copy(`${loc.x} ${loc.y} ${loc.z}`) }, 'Copiar coordenadas') : null,
      loc.x != null ? h('button', { class: 'btn small', onclick: () => copy(tpCommand(loc)) }, 'Copiar /tp') : null,
      // desde una búsqueda normal: lo mismo, pero alrededor de esta persona (y con su inventario)
      loc.kind === 'player' && loc.x != null && state.near?.player !== loc.player
        ? h('button', { class: 'btn small', onclick: () => searchAround(loc.player, true) }, 'Buscar alrededor') : null),
  );
}

const PAGE = 50;

function renderGroup(g) {
  const places = groupByPlace(state.index, g.records);
  const reasons = [];
  if (g.reasons.has('name')) reasons.push('por nombre personalizado');
  if (g.reasons.has('ench')) reasons.push('por encantamiento');
  const details = h('details', { class: 'group' },
    h('summary', {},
      h('div', { class: 'group-title' }, atlasInfo() ? itemIcon(g.id, 'ic gt-ic') : null, g.label),
      h('div', { class: 'group-total' }, '×' + fmt.format(g.total)),
      h('div', { class: 'group-meta' },
        h('span', { class: 'badge ' + (g.exact ? 'exact' : 'similar') }, g.exact ? 'Coincide' : 'Parecido'),
        h('span', {}, g.id),
        reasons.length ? h('span', {}, reasons.join(', ')) : null),
      h('div', { class: 'group-places' }, places.length === 1 ? '1 lugar' : `${fmt.format(places.length)} lugares`),
    ),
  );
  let shown = 0;
  const list = h('ul', { class: 'places' });
  const more = h('button', { class: 'btn more' });
  const renderMore = () => {
    const next = places.slice(shown, shown + PAGE);
    list.append(...next.map((p) => renderPlace(p, g.id)));
    shown += next.length;
    more.hidden = shown >= places.length;
    more.textContent = `Ver más (${fmt.format(places.length - shown)} lugares restantes)`;
  };
  more.addEventListener('click', renderMore);
  details.addEventListener('toggle', () => {
    if (details.open && shown === 0) {
      details.append(list, more);
      renderMore();
    }
  });
  return details;
}

// ---------------------------------------------------------------- alrededor de un jugador

const MAX_NEAR = 2000;
const QUICK_RADII = [50, 100, 500, 1000, 2000];
const NEAR_KEY = 'hardlands-near';

function savedNear() {
  try {
    const v = JSON.parse(localStorage.getItem(NEAR_KEY)) || {};
    const r = Math.round(Number(v.r));
    return { r: r >= 1 && r <= MAX_NEAR ? r : 100, extend: v.extend !== false };
  } catch {
    return { r: 100, extend: true };
  }
}

function saveNear() {
  try {
    localStorage.setItem(NEAR_KEY, JSON.stringify({ r: state.near.r, extend: state.near.extend }));
  } catch {
    /* sin almacenamiento */
  }
}

/** {player, dim, x, z, r, circles} del filtro «alrededor», o null. */
function nearFilter() {
  if (!state.near || !state.index) return null;
  const p = state.index.players.find((x) => x.id === state.near.player);
  if (!p || p.x == null) return null;
  const near = { player: p.id, dim: p.dim, x: p.x, y: p.y, z: p.z, r: state.near.r };
  near.circles = nearCircles(near, state.index.players, state.near.extend);
  return near;
}

/** Busca en lo que lleva el jugador y en lo que hay a su alrededor. */
function searchAround(id, keepQuery = false) {
  const prev = state.near ?? savedNear();
  state.player = null;
  state.near = { player: id, r: prev.r, extend: prev.extend };
  if (!keepQuery) $('query').value = '';
  selectTab('search');
  runSearch();
  $('player-filter').scrollIntoView({ block: 'start' });
}

/** Centro más cercano que cubre el sitio (el del jugador o el de otro que estaba dentro). */
function coveringCircle(near, loc) {
  let best = null;
  for (const c of near.circles) {
    const d = Math.hypot(loc.x - c.x, loc.z - c.z);
    if (d <= near.r && (!best || d < best.d)) best = { c, d };
  }
  return best?.c ?? null;
}

/** Los demás jugadores cuya última posición está dentro de los círculos. */
function playersNear(near) {
  return state.index.players
    .filter((p) => p.id !== near.player && p.x != null && p.dim === near.dim)
    .map((p) => ({ p, d: nearDistance(near, p), c: coveringCircle(near, p) }))
    .filter((x) => x.c)
    .sort((a, b) => a.d - b.d);
}

/** Aviso si se escaneó solo una zona y los círculos se salen de ella. */
function areaWarning(near) {
  const a = state.index.area;
  if (!a) return null;
  const out = a.dim !== near.dim || near.circles.some((c) => Math.hypot(c.x - a.x, c.z - a.z) + near.r > a.r);
  if (!out) return null;
  return h('div', { class: 'small near-warn' },
    `⚠ Solo escaneaste una zona (${areaText(a)}) y parte de la búsqueda se sale de ella: lo que esté fuera no aparece. ` +
    'Para buscar alrededor sin huecos, escanea el mundo entero o una zona que lo cubra.');
}

function nearPanel(near) {
  const setRadius = (v) => {
    const r = Math.round(Number(v));
    if (!(r >= 1)) return runSearch();
    state.near.r = Math.min(r, MAX_NEAR);
    saveNear();
    runSearch();
  };
  const input = h('input', { type: 'number', class: 'near-input', min: '1', max: String(MAX_NEAR), step: '1', inputmode: 'numeric', value: String(near.r), 'aria-label': 'Radio en bloques' });
  input.addEventListener('change', () => setRadius(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      input.blur();
    }
  });
  const quick = h('div', { class: 'segs near-r' }, QUICK_RADII.map((r) => h('button', {
    type: 'button',
    class: 'seg' + (r === near.r ? ' active' : ''),
    'aria-pressed': String(r === near.r),
    onclick: () => setRadius(r),
  }, fmt.format(r))));
  const extra = near.circles.length - 1;
  const extend = h('label', { class: 'near-extend small' },
    h('input', {
      type: 'checkbox',
      checked: state.near.extend,
      onchange: (e) => {
        state.near.extend = e.target.checked;
        saveNear();
        runSearch();
      },
    }),
    ' Buscar también alrededor de los jugadores que estén dentro del radio',
    state.near.extend && extra ? h('span', { class: 'muted' }, ` (+${fmt.format(extra)} ${extra === 1 ? 'círculo' : 'círculos'})`) : null);
  const others = playersNear(near);
  const list = h('details', { class: 'near-players' },
    h('summary', {}, others.length === 1 ? '1 jugador cerca' : `${fmt.format(others.length)} jugadores cerca`),
    others.length
      ? h('ul', {}, others.map(({ p, d, c }) => h('li', {},
        h('div', {}, h('strong', {}, playerName(p.id)),
          h('span', { class: 'small muted' }, ` · a ${fmt.format(Math.round(d))} bloques`,
            c.player !== near.player ? ` (dentro del radio de ${playerName(c.player)})` : '',
            ' · ', coords(p), ` · ×${fmt.format(p.total)}`)),
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'btn small', onclick: () => openPlayer(p.id) }, 'Ver inventario'),
          h('button', { type: 'button', class: 'btn small', onclick: () => searchAround(p.id) }, 'Buscar alrededor de este')))))
      : h('p', { class: 'small muted' }, 'Nadie tiene su última posición dentro del radio.'));
  return h('div', { class: 'near' },
    h('div', { class: 'near-head' },
      h('span', {}, 'Alrededor de ', h('strong', {}, playerName(near.player)), ' y su inventario'),
      h('button', { class: 'btn small', onclick: () => { state.near = null; runSearch(); } }, 'Quitar filtro')),
    h('div', { class: 'small muted' }, 'Última posición: ', coords(near), ` · ${dimName(near.dim)}`),
    h('div', { class: 'near-radius' }, h('span', {}, 'Radio:'), input, h('span', { class: 'small muted' }, `bloques (máx. ${fmt.format(MAX_NEAR)})`)),
    quick,
    extend,
    areaWarning(near),
    list);
}

let searchTimer;
function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 150);
}

function runSearch() {
  if (!state.index) return;
  const query = $('query').value;
  const pf = $('player-filter');
  const near = nearFilter();
  if (near) {
    pf.hidden = false;
    pf.replaceChildren(nearPanel(near));
  } else if (state.player) {
    pf.hidden = false;
    pf.replaceChildren(
      h('span', {}, 'Objetos de ', h('strong', {}, playerName(state.player))),
      h('button', { class: 'btn small', onclick: () => { state.player = null; runSearch(); } }, 'Quitar filtro'),
    );
  } else {
    pf.hidden = true;
  }

  const results = $('results');
  const summary = $('summary');
  if (!query.trim() && !state.player && !near) {
    summary.textContent = '';
    results.replaceChildren(h('div', { class: 'empty' }, 'Escribe el nombre de un objeto en español o en inglés.'));
    return;
  }
  const groups = search(state.index, state.prepared, query, { kind: state.kind, dim: state.dim, player: state.player, near });
  if (!groups.length) {
    summary.textContent = '';
    results.replaceChildren(h('div', { class: 'empty' }, near && !query.trim()
      ? 'No hay objetos a esa distancia ni en su inventario.'
      : 'No se ha encontrado nada con ese nombre.'));
    return;
  }
  const exact = groups.filter((g) => g.score >= EXACT).length;
  summary.textContent = `${fmt.format(groups.length)} tipos de objeto` +
    (query.trim() ? ` · ${fmt.format(exact)} coinciden, ${fmt.format(groups.length - exact)} parecidos` : '');
  const shownGroups = groups.slice(0, 100);
  const nodes = shownGroups.map(renderGroup);
  if (groups.length > shownGroups.length) {
    nodes.push(h('div', { class: 'empty' }, `Y ${groups.length - shownGroups.length} más: escribe un nombre más concreto.`));
  }
  results.replaceChildren(...nodes);
  if (groups.length === 1 || groups[0].score === 1 || (groups[0].exact && !groups[1]?.exact)) nodes[0].open = true;
}

$('query').addEventListener('input', scheduleSearch);
$('query').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    e.target.blur();
    runSearch();
  }
});

$('kind-chips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  state.kind = chip.dataset.kind;
  for (const c of $('kind-chips').children) c.classList.toggle('active', c === chip);
  runSearch();
});

$('dim').addEventListener('change', (e) => {
  state.dim = e.target.value;
  runSearch();
});

// ---------------------------------------------------------------- pestañas

function selectTab(name) {
  for (const t of document.querySelectorAll('.tab')) {
    const active = t.dataset.tab === name;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  }
  $('tab-search').hidden = name !== 'search';
  $('tab-players').hidden = name !== 'players';
}

for (const t of document.querySelectorAll('.tab')) {
  t.addEventListener('click', () => selectTab(t.dataset.tab));
}

// ---------------------------------------------------------------- jugadores

$('input-xuids').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) loadXuids(await f.text());
});
// en la app, el selector de archivos de la página no funciona: lo abre el lado nativo
$('input-xuids').addEventListener('click', (e) => {
  if (!native) return;
  e.preventDefault();
  $('xuid-status').textContent = 'Elige el archivo de texto…';
  native.pickText('xuids');
});

function onTextFile(data) {
  if (data.type === 'text-file' && data.purpose === 'xuids') loadXuids(data.text);
  else if (data.type === 'text-error') $('xuid-status').textContent = 'No se pudo leer el archivo: ' + data.message;
  else $('xuid-status').textContent = '';
}

function loadXuids(text) {
  const { found, all } = addGamertags(text);
  gamertags = all;
  byForm = null;
  const n = Object.keys(found).length;
  const known = state.index ? state.index.players.filter((p) => gamertagOf(p.id)).length : 0;
  const linked = state.index ? state.index.players.filter((p) => p.xuids?.length).length : 0;
  $('xuid-status').textContent = !n
    ? 'El archivo no tiene líneas «XUID: gamertag».'
    : `${fmt.format(n)} nombres leídos · ${fmt.format(known)} jugadores de este mundo reconocidos` +
      (linked ? ` (de ${fmt.format(linked)} con su cuenta guardada en el mundo${known ? '' : ': ningún XUID coincide'})`
        : ' (este mundo no guarda la cuenta de sus jugadores; si lo escaneaste con una versión anterior, vuelve a escanearlo)');
  renderPlayers();
  runSearch();
}

function renderPlayers() {
  const list = $('players');
  const players = state.index.players;
  if (!players.length) {
    list.replaceChildren(h('div', { class: 'empty' }, 'Este mundo no tiene datos de jugadores.'));
    return;
  }
  list.replaceChildren(
    ...players.map((p) =>
      h('div', { class: 'card player' },
        h('div', {},
          h('h3', {}, playerName(p.id)),
          h('div', { class: 'id' }, p.id),
          gamertagOf(p.id) ? h('div', { class: 'id' }, `XUID ${gamertagOf(p.id).xuid} · ${gamertagOf(p.id).name}`)
            : p.xuids?.length ? h('div', { class: 'id' }, 'cuenta: ' + p.xuids.slice(0, 3).join(' · ')) : null),
        h('div', { class: 'place-count' }, '×' + fmt.format(p.total)),
        h('div', { class: 'place-detail' },
          'Última posición: ', coords(p) ?? '—', ` · ${dimName(p.dim)}`),
        h('div', { class: 'actions' },
          h('button', {
            class: 'btn small',
            onclick: () => {
              state.player = p.id;
              state.near = null;
              $('query').value = '';
              selectTab('search');
              runSearch();
            },
          }, 'Ver sus objetos'),
          h('button', { class: 'btn small', onclick: () => openPlayer(p.id) }, 'Ver inventario y cofre de Ender'),
          p.x != null ? h('button', { class: 'btn small', onclick: () => searchAround(p.id) }, 'Buscar alrededor') : null,
          h('button', {
            class: 'btn small',
            onclick: () => {
              const name = window.prompt('Nombre para este jugador:', state.aliases[p.id] || '');
              if (name === null) return;
              state.aliases = setAlias(state.index.worldName, p.id, name.trim());
              renderPlayers();
              runSearch();
            },
          }, 'Poner nombre')),
      ),
    ),
  );
}

// ---------------------------------------------------------------- inicio

async function init() {
  try {
    const res = await fetch(new URL('../data/names_es.json', import.meta.url));
    if (res.ok) state.names = await res.json();
  } catch {
    /* sin traducciones: se usarán los nombres en inglés */
  }
  checkPreviousCrash();
  restoreArea();
  loadAtlas().then(refreshTex);
  refreshCached();
  if (!native && 'serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();

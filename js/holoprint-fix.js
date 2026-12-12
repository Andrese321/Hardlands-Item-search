// Arreglo multijugador para los paquetes de texturas de HoloPrint
// (https://github.com/SuperLlama88888/holoprint, licencia CC BY-NC-SA 4.0).
//
// El problema: los controles con objetos (cuero para cambiar de capa, etc.)
// están en el «render controller» del jugador. En tu juego ese código se ejecuta
// para TODOS los jugadores que ves, no solo para ti: cuando otro jugador cerca
// golpea con cuero, tu juego cree que has sido tú y tu holograma cambia de capa.
// Además cada jugador visible escribe su contador de acciones en las mismas
// variables temporales, así que con varios jugadores cerca se pisan entre ellos:
// las capas se quedan quietas o saltan solas.
//
// El arreglo (solo paquete de texturas, sin add-on): el render controller de
// primera persona solo lo usa tu propio jugador, así que ahí se marca
// `v.hl_local`; el de tercera persona solo ejecuta los controles si el jugador
// tiene esa marca. Así cada jugador mueve solo sus propias capas. El holograma
// ya es independiente en cada juego (sus variables no se comparten por la red).

import { unzipSync, zipSync, strToU8, strFromU8 } from '../vendor/fflate.js';

export const RC_PATH = 'render_controllers/player.render_controllers.json';
const FIRST = 'controller.render.player.first_person';
const THIRD = 'controller.render.player.third_person';
const MARK = 'v.hl_local';
const SET_MARK = `${MARK}=1;`;
const THIRD_START = /^\(?!q\.is_in_ui\)?\?\{/;
const THIRD_FIXED = `!q.is_in_ui&&(${MARK}??0)?{`;

/** JSON con comentarios // y /* *\/ (los manifest a mano a veces los llevan). */
export function parseJsonc(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/^﻿/, '').replace(/,(\s*[}\]])/g, '$1'));
}

/** ¿El código de este render controller es el de los controles de HoloPrint? */
const isHoloPrint = (code) => typeof code === 'string' && code.includes('v.player_action_counter') && code.includes('t.player_action');

/**
 * Arregla el render controller del jugador. Devuelve el JSON nuevo y qué pasó:
 * `fixed`, `already` (ya estaba arreglado) o lanza un error si no se reconoce.
 */
export function patchPlayerControllers(json) {
  const rcs = json?.render_controllers;
  const first = rcs?.[FIRST];
  const third = rcs?.[THIRD];
  const t1 = first?.textures?.[0];
  const t3 = third?.textures?.[0];
  if (!isHoloPrint(t1) || !isHoloPrint(t3)) {
    throw new Error('Este paquete no tiene los controles de jugador de HoloPrint (¿se creó con «Controles del jugador» desactivados?). Sin ellos no hay nada que arreglar: los controles del soporte de armaduras son siempre compartidos.');
  }
  if (t1.startsWith(SET_MARK) && t3.startsWith(THIRD_FIXED)) return { json, status: 'already' };
  if (!THIRD_START.test(t3)) throw new Error('No se reconoce esta versión de HoloPrint (el código de tercera persona ha cambiado).');
  const out = structuredClone(json);
  out.render_controllers[FIRST].textures[0] = t1.startsWith(SET_MARK) ? t1 : SET_MARK + t1;
  out.render_controllers[THIRD].textures[0] = t3.replace(THIRD_START, THIRD_FIXED);
  return { json: out, status: 'fixed' };
}

function newUuid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/**
 * Paquete nuevo con UUID nuevos (se puede tener a la vez que el original) y el
 * nombre con «· multijugador».
 */
export function patchManifest(manifest) {
  const m = structuredClone(manifest);
  m.header ??= {};
  const name = String(m.header.name || 'HoloPrint');
  if (!name.includes('multijugador')) m.header.name = `${name} · multijugador`;
  m.header.uuid = newUuid();
  for (const mod of m.modules || []) mod.uuid = newUuid();
  m.metadata ??= {};
  m.metadata.generated_with ??= {};
  m.metadata.generated_with.hardlands_multijugador = ['1.0.0'];
  return m;
}

/** Busca la carpeta del paquete dentro del zip (puede venir dentro de una carpeta). */
function packRoot(files) {
  const names = Object.keys(files).filter((n) => /(^|\/)manifest\.json$/i.test(n));
  if (!names.length) throw new Error('No es un paquete de Minecraft: no tiene manifest.json.');
  const withRc = names.find((n) => files[n.replace(/manifest\.json$/i, '') + RC_PATH]);
  const best = withRc || names.sort((a, b) => a.length - b.length)[0];
  return best.slice(0, best.length - 'manifest.json'.length);
}

/**
 * Arregla un .mcpack / .zip de HoloPrint. Devuelve los bytes del paquete nuevo,
 * su nombre de paquete y el estado (`fixed` o `already`).
 */
export function fixHoloPrintPack(bytes) {
  let files;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error('El archivo no es un .mcpack/.zip válido.');
  }
  const root = packRoot(files);
  const rcName = root + RC_PATH;
  if (!files[rcName]) {
    throw new Error('Este paquete no tiene los controles de jugador de HoloPrint (falta render_controllers/player.render_controllers.json). Vuelve a crearlo en HoloPrint con «Controles del jugador» activados.');
  }
  let rc;
  let manifest;
  try {
    rc = parseJsonc(strFromU8(files[rcName]));
    manifest = parseJsonc(strFromU8(files[root + 'manifest.json']));
  } catch {
    throw new Error('No se pudo leer el paquete (JSON no válido).');
  }
  const { json, status } = patchPlayerControllers(rc);
  const newManifest = status === 'fixed' ? patchManifest(manifest) : manifest;
  const out = {};
  for (const [name, data] of Object.entries(files)) {
    if (!name.startsWith(root) || name.endsWith('/')) continue;
    const rel = name.slice(root.length);
    if (name === rcName) out[rel] = strToU8(JSON.stringify(json));
    else if (name === root + 'manifest.json') out[rel] = strToU8(JSON.stringify(newManifest, null, '\t'));
    else out[rel] = data;
  }
  return { bytes: zipSync(out, { level: 6 }), name: newManifest.header?.name || 'HoloPrint', status };
}

// Página «HoloPrint en multijugador»: arregla un paquete de HoloPrint (ver holoprint-fix.js).
import './version.js';
import { fixHoloPrintPack } from './holoprint-fix.js';

const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2500);
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast('Descargando ' + name);
}

$('input-holoprint').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const box = $('holoprint-result');
  box.hidden = false;
  box.replaceChildren(h('p', { class: 'muted' }, 'Arreglando ' + file.name + '…'));
  try {
    const { bytes, name, status } = fixHoloPrintPack(new Uint8Array(await file.arrayBuffer()));
    const base = file.name.replace(/\.(mcpack|zip)$/i, '');
    const outName = status === 'fixed' ? `${base}-multijugador.mcpack` : file.name.replace(/\.zip$/i, '.mcpack');
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    box.replaceChildren(
      h('p', {}, h('strong', {}, status === 'fixed' ? '✔ Paquete arreglado: ' : 'Este paquete ya estaba arreglado: '), name),
      h('button', { type: 'button', class: 'btn primary', onclick: () => saveBlob(blob, outName) }, 'Descargar ' + outName),
      h('p', { class: 'small muted' }, 'Ábrelo con Minecraft para importarlo y actívalo en el mundo (Paquetes de recursos). Todos los que construyan deben usar esta versión.'),
    );
    if (status === 'fixed') saveBlob(blob, outName);
  } catch (err) {
    box.replaceChildren(h('p', { class: 'danger' }, err?.message || String(err)));
  }
});

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// Contenido de un cofre, jugador, etc. dibujado como el inventario del juego:
// casillas de 9 en 9 con el dibujo de cada objeto (ver icons.js) y su número.
// Al tocar una casilla se ven los detalles; las shulkers y bolsas se abren
// debajo con su propia cuadrícula.

import { iconCell, atlasInfo } from './icons.js';
import { mcText } from './mctext.js';

let h; // creador de elementos de app.js
let ctx; // { label(id), enchant(id, lvl), fmt }

export function setupInventory(hFn, context) {
  h = hFn;
  ctx = context;
}

const short = (id) => (id.includes(':') ? id.slice(id.indexOf(':') + 1) : id);

/** Dibujo del objeto: icono del atlas, «objeto raro» si no lo hay, o texto si no hay texturas. */
export function itemIcon(id, cls = 'ic') {
  const cell = iconCell(id);
  const info = atlasInfo();
  if (cell >= 0) {
    const { cols, rows } = info;
    const x = cols > 1 ? ((cell % cols) / (cols - 1)) * 100 : 0;
    const y = rows > 1 ? (Math.floor(cell / cols) / (rows - 1)) * 100 : 0;
    return h('span', { class: cls, style: `background-position:${x}% ${y}%`, 'aria-hidden': 'true' });
  }
  if (info) return h('span', { class: cls + ' ic-rare', 'aria-hidden': 'true' });
  const words = ctx.label(id).split(/\s+/);
  return h('span', { class: cls + ' ic-txt', 'aria-hidden': 'true' }, words.slice(0, 2).map((w) => w.slice(0, 5)).join(' '));
}

// ---------------------------------------------------------------- tamaños

const CHESTS = new Set(['Chest', 'Barrel', 'ShulkerBox', 'EnderChest', 'TrappedChest']);

/** Casillas y columnas según el sitio: {size, cols, order?, gapAfter?}. */
function layoutFor(where) {
  if (!where) return null;
  if (where.kind === 'player') {
    switch (where.section) {
      case 'Inventory':
        // como en el juego: las 3 filas de arriba y después la barra rápida (casillas 0-8)
        return { size: 36, cols: 9, order: [...range(9, 36), ...range(0, 9)], gapAfter: 27 };
      case 'EnderChestInventory':
        return { size: 27, cols: 9 };
      case 'Armor':
        return { size: 4, cols: 4, armor: true };
      case 'Offhand':
      case 'Mainhand':
        return { size: 1, cols: 1 };
      default:
        return null;
    }
  }
  const t = where.type ?? '';
  if (where.kind === 'container') {
    if (CHESTS.has(t)) return { size: 27, cols: 9 };
    if (t === 'Hopper') return { size: 5, cols: 5 };
    if (t === 'Dispenser' || t === 'Dropper' || t === 'Crafter') return { size: 9, cols: 3 };
    if (t === 'Furnace' || t === 'BlastFurnace' || t === 'Smoker') return { size: 3, cols: 3 };
    if (t === 'BrewingStand') return { size: 5, cols: 5 };
    return null;
  }
  if (/chest_minecart|chest_boat/.test(t)) return { size: 27, cols: 9 };
  if (/hopper_minecart/.test(t)) return { size: 5, cols: 5 };
  return null;
}

/** Lo de dentro de un objeto: shulker 27 casillas; lo demás, lo que haga falta. */
function layoutInside(id) {
  return /shulker_box$/.test(id) ? { size: 27, cols: 9 } : null;
}

function range(a, b) {
  const out = [];
  for (let i = a; i < b; i++) out.push(i);
  return out;
}

// En Bedrock la armadura se guarda sin número de casilla: se deduce del objeto.
function armorSlot(id) {
  const s = short(id);
  if (/helmet|_cap$|skull|_head$|carved_pumpkin|turtle_helmet/.test(s)) return 0;
  if (/chestplate|elytra/.test(s)) return 1;
  if (/leggings/.test(s)) return 2;
  if (/boots/.test(s)) return 3;
  return -1;
}

/** Reparte los objetos en casillas: [{slot, node}] y el tamaño final. */
function place(nodes, layout) {
  let size = layout?.size ?? 0;
  const bySlot = new Map();
  const rest = [];
  for (const node of nodes) {
    let s = node.item.slot;
    if (layout?.armor) s = armorSlot(node.item.id);
    if (s == null || s < 0 || bySlot.has(s)) rest.push(node);
    else bySlot.set(s, node);
  }
  for (const s of bySlot.keys()) size = Math.max(size, s + 1);
  // los que no tienen casilla (o la tienen repetida): en las libres
  let free = 0;
  for (const node of rest) {
    while (bySlot.has(free)) free++;
    bySlot.set(free, node);
  }
  size = Math.max(size, bySlot.size ? Math.max(...bySlot.keys()) + 1 : 0);
  const cols = layout?.cols ?? 9;
  if (!layout && size > cols) size = Math.ceil(size / cols) * cols;
  if (layout && size > layout.size) size = Math.ceil(size / cols) * cols;
  return { bySlot, size, cols };
}

// ---------------------------------------------------------------- dibujo

const hasHit = (node, hitId) => node.item.id === hitId || node.children.some((c) => hasHit(c, hitId));

function insideTotal(node) {
  return node.children.reduce((n, c) => n + c.item.count + insideTotal(c), 0);
}

function glints(it) {
  return (it.ench && it.ench.length) || /enchanted_book$|enchanted_golden_apple$/.test(it.id);
}

/**
 * Cuadrícula de un sitio. where = {kind, type, section} (para saber cuántas
 * casillas tiene) o null; inside = id del objeto que la contiene.
 */
export function inventoryGrid(nodes, { where = null, inside = null, hitId = null, autoOpen = false } = {}) {
  const layout = inside ? layoutInside(inside) : layoutFor(where);
  const { bySlot, size, cols } = place(nodes, layout);
  const order = layout?.order && size === layout.size ? layout.order : range(0, size);
  const info = h('div', { class: 'inv-info', hidden: true });
  const grid = h('div', { class: 'inv', style: `--inv-cols:${cols}`, role: 'grid' });
  let selected = null;
  // un toque: nombre y detalles; doble toque (o «Abrir»): lo que lleva dentro una shulker o bolsa
  const select = (btn, node, open = false) => {
    if (selected) selected.classList.remove('sel', 'opened');
    if (selected === btn && !open) {
      selected = null;
      info.hidden = true;
      info.replaceChildren();
      return;
    }
    selected = btn;
    btn.classList.add('sel');
    const canOpen = node.children.length > 0;
    if (open && canOpen) btn.classList.add('opened');
    info.replaceChildren(...details(node, hitId, open && canOpen, () => select(btn, node, true)));
    info.hidden = false;
  };
  let lastTap = { btn: null, t: 0 };
  const tap = (btn, node) => {
    const t = Date.now();
    const double = lastTap.btn === btn && t - lastTap.t < 450;
    lastTap = double ? { btn: null, t: 0 } : { btn, t };
    if (double) select(btn, node, true);
    else select(btn, node);
  };
  let first = null;
  let firstInside = null; // lo buscado está dentro (shulker, bolsa…): mejor abrir esa
  order.forEach((slot, k) => {
    if (layout?.gapAfter && k === layout.gapAfter) grid.append(h('div', { class: 'inv-gap', style: `grid-column:1/-1` }));
    const node = bySlot.get(slot);
    if (!node) {
      grid.append(h('div', { class: 'inv-slot empty' }));
      return;
    }
    const it = node.item;
    const hit = hitId && it.id === hitId; // lo buscado: casilla verde
    const hitIn = hitId && node.children.some((c) => hasHit(c, hitId)); // lo lleva dentro: borde verde
    const btn = h('button', {
      type: 'button',
      class: 'inv-slot' + (hit ? ' hit' : '') + (hitIn ? ' hit-in' : '') + (glints(it) ? ' glint' : '') + (node.children.length ? ' has-inside' : ''),
      title: ctx.label(it.id) + (it.count > 1 ? ` ×${it.count}` : ''),
    },
    itemIcon(it.id),
    it.count !== 1 ? h('span', { class: 'inv-n' }, String(it.count)) : null,
    it.name ? h('span', { class: 'inv-named', 'aria-hidden': 'true' }) : null);
    btn.addEventListener('click', () => tap(btn, node));
    grid.append(btn);
    if ((hit || hitIn) && !first) first = [btn, node];
    if (hitIn && !hit && !firstInside) firstInside = [btn, node];
  });
  // abre sola la casilla con lo buscado (o lo único que haya)
  if (firstInside) select(...firstInside, true);
  else if (first && autoOpen) select(...first);
  else if (autoOpen && nodes.length === 1) select(grid.querySelector('button.inv-slot'), nodes[0]);
  return h('div', { class: 'inv-wrap' }, grid, info);
}

function details(node, hitId, open, onOpen) {
  const it = node.item;
  const out = [
    h('div', { class: 'inv-info-head' },
      h('span', { class: 'inv-big' }, itemIcon(it.id)),
      h('div', {},
        h('div', { class: 'inv-info-name' }, ctx.label(it.id), h('span', { class: 'muted' }, ' ×' + ctx.fmt.format(it.count))),
        it.name ? h('div', {}, '«', mcText(it.name), '»') : null,
        h('div', { class: 'small muted' }, it.id + (it.damage ? ` · daño/variante ${it.damage}` : '') + (it.slot != null ? ` · casilla ${it.slot}` : '')),
        it.ench?.length ? h('div', { class: 'small' }, it.ench.map(([id, lvl]) => ctx.enchant(id, lvl)).join(', ')) : null)),
  ];
  if (node.children.length) {
    const n = node.children.length;
    const inside = `Dentro: ${n === 1 ? '1 montón' : `${ctx.fmt.format(n)} montones`}, ${ctx.fmt.format(insideTotal(node))} objetos`;
    if (open) {
      out.push(h('div', { class: 'small muted inv-inside' }, inside));
      out.push(inventoryGrid(node.children, { inside: it.id, hitId, autoOpen: false }));
    } else {
      out.push(h('div', { class: 'inv-open-row' },
        h('button', { type: 'button', class: 'btn small', onclick: onOpen }, 'Abrir'),
        h('span', { class: 'small muted' }, ` ${inside} · o toca dos veces la casilla`)));
    }
  }
  return out;
}

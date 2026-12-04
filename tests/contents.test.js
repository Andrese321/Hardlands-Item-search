// Ver lo que hay en un sitio (cofre, jugador) con las shulkers como árbol, y buscar varias cosas a la vez.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openZip } from '../js/zip.js';
import { scanWorld, findWorlds } from '../js/world.js';
import { contentsOf, locAt, locCount } from '../js/itemindex.js';
import { prepare, search } from '../js/search.js';

const zip = await openZip(new Blob([readFileSync(new URL('./fixtures/test_world.mcworld', import.meta.url))]));
const files = zip.entries.map((e) => ({ path: e.name, size: e.size, read: () => zip.read(e) }));
const index = await scanWorld(files, findWorlds(files.map((f) => f.path))[0]);
const names = JSON.parse(readFileSync(new URL('../data/names_es.json', import.meta.url)));

const findLoc = (pred) => {
  for (let i = 0; i < locCount(index); i++) if (pred(locAt(index, i))) return i;
  return -1;
};
const tree = (nodes) => nodes.map((n) => [n.item.id.replace('minecraft:', ''), n.item.count, ...(n.children.length ? [tree(n.children)] : [])]);

test('cofre con una shulker dentro: su contenido cuelga de ella', () => {
  const loc = findLoc((l) => l.kind === 'container' && l.label === 'Cofre del tesoro');
  assert.ok(loc >= 0);
  assert.deepEqual(tree(contentsOf(index, loc)), [
    ['diamond', 5],
    ['diamond_sword', 1],
    ['purple_shulker_box', 1, [['netherite_ingot', 32], ['diamond_block', 3]]],
    ['diamond', 7],
  ]);
});

test('cofre de Ender de un jugador con una shulker', () => {
  const loc = findLoc((l) => l.kind === 'player' && l.section === 'EnderChestInventory');
  assert.deepEqual(tree(contentsOf(index, loc)), [['light_blue_shulker_box', 1, [['diamond', 20]]]]);
});

test('índices guardados antes (sin «parent»): se agrupa por el camino', () => {
  const old = { ...index, items: { ...index.items, extra: new Map([...index.items.extra].map(([k, e]) => { const { parent, ...rest } = e; return [k, rest]; })) } };
  const loc = findLoc((l) => l.kind === 'container' && l.label === 'Cofre del tesoro');
  assert.deepEqual(tree(contentsOf(old, loc)), tree(contentsOf(index, loc)));
});

test('buscar varias cosas separadas por comas', () => {
  const prep = prepare(index, names);
  const ids = (q) => search(index, prep, q).filter((g) => g.exact).map((g) => g.id.replace('minecraft:', '')).sort();
  assert.deepEqual(ids('elytra, lingote de oro'), ['elytra', 'gold_ingot']);
  assert.deepEqual(ids('shulker morada, shulker azul claro'), ['light_blue_shulker_box', 'purple_shulker_box']);
  assert.deepEqual(ids('elytra,'), ['elytra']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decodeTga } from '../js/icons.js';

const header = (type, w, h, desc) => {
  const b = new Uint8Array(18);
  b[2] = type;
  b[12] = w;
  b[14] = h;
  b[16] = 32;
  b[17] = desc;
  return b;
};
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

test('TGA sin comprimir, de abajo arriba (como las del juego)', () => {
  // 2×2 BGRA: fila de abajo roja, fila de arriba verde
  const px = [0, 0, 255, 255, 0, 0, 255, 255, 0, 255, 0, 128, 0, 255, 0, 128];
  const img = decodeTga(cat(header(2, 2, 2, 8), Uint8Array.from(px)));
  assert.equal(img.w, 2);
  assert.deepEqual([...img.data.slice(0, 4)], [0, 255, 0, 128]); // arriba a la izquierda: verde
  assert.deepEqual([...img.data.slice(8, 12)], [255, 0, 0, 255]); // abajo: rojo
});

test('TGA comprimida (RLE)', () => {
  // un paquete repetido de 3 píxeles azules y uno literal blanco; de arriba abajo
  const data = Uint8Array.from([0x82, 255, 0, 0, 255, 0x00, 255, 255, 255, 7]);
  const img = decodeTga(cat(header(10, 2, 2, 0x28), data));
  assert.deepEqual([...img.data.slice(0, 4)], [0, 0, 255, 255]);
  assert.deepEqual([...img.data.slice(12, 16)], [255, 255, 255, 7]);
});

test('data/item_icons.json: solo rutas de texturas, sin imágenes', () => {
  const icons = JSON.parse(fs.readFileSync(new URL('../data/item_icons.json', import.meta.url)));
  assert.ok(Object.keys(icons).length > 1000);
  for (const [id, v] of Object.entries(icons)) {
    assert.ok(['i', 'x', 'b'].includes(v[0]), id);
    assert.equal(v.length, v[0] === 'b' ? 4 : 2, id);
    for (const p of v.slice(1)) assert.match(p, /^textures\/[a-z0-9_/]+$/i, id);
  }
  assert.deepEqual(icons.diamond, ['i', 'textures/items/diamond']);
});

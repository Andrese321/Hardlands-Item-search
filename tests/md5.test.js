import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { md5, uuidV3, xuidForms } from '../js/md5.js';
import { itemLabel } from '../js/search.js';

test('MD5 igual que el de Node', () => {
  for (const t of ['', 'abc', 'pocket-auth-1-xuid:2535412345678901', 'ñ'.repeat(100)]) {
    assert.equal(Buffer.from(md5(new TextEncoder().encode(t))).toString('hex'), createHash('md5').update(t).digest('hex'));
  }
});

test('formas de un XUID: tal cual, UUID v3 y UUID con ceros', () => {
  const f = xuidForms('2535412345678901');
  assert.equal(f[0], '2535412345678901');
  assert.match(f[1], /^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(f[1], uuidV3('pocket-auth-1-xuid:2535412345678901'));
  assert.equal(f[2], '00000000-0000-0000-0009-01f1b0392c35');
});

test('identificadores antiguos con el nombre del nuevo', () => {
  const names = { items: { iron_chain: 'Cadena de hierro' } };
  assert.equal(itemLabel('minecraft:chain', names), 'Cadena de hierro');
});

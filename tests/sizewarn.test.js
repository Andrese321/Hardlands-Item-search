import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizeAdvice, sizeText, looksLikeTar } from '../js/sizewarn.js';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const level = (size, opts) => sizeAdvice(size, opts)?.level ?? null;

test('niveles de aviso en el móvil: según el tiempo', () => {
  const m = { mobile: true, tool: 'items' };
  assert.equal(level(100 * MB, m), null);
  assert.equal(level(2 * GB, m), 'info');
  assert.equal(level(9 * GB, m), 'warn');
  // un .tar.gz tarda más (hay que descomprimirlo), pero ya no es «peligroso»: va al almacenamiento
  assert.equal(level(9 * GB, { ...m, tar: true }), 'warn');
});

test('en un ordenador solo informa del tiempo', () => {
  const d = { mobile: false, tool: 'items' };
  assert.equal(level(1 * GB, d), null);
  assert.equal(level(9 * GB, d), 'info');
  assert.equal(level(20 * GB, { ...d, tar: true }), 'info');
});

test('espacio libre: no cabe al descomprimir → peligro; no cabe la copia → aviso', () => {
  const m = { mobile: true, tool: 'chunks', tar: true };
  const noSpace = sizeAdvice(9 * GB, { ...m, free: 5 * GB });
  assert.equal(noSpace.level, 'danger');
  assert.match(noSpace.title, /espacio/);
  assert.match(noSpace.lines.join(' '), /10,3 GB libres.*5,0 GB/);
  // cabe el .tar.gz descomprimido pero no el mundo modificado
  const tight = sizeAdvice(9 * GB, { ...m, free: 12 * GB });
  assert.equal(tight.level, 'warn');
  assert.match(tight.lines.join(' '), /otros 9,0 GB libres, y ahora no los hay/);
  // de sobra
  const ok = sizeAdvice(9 * GB, { ...m, free: 40 * GB }).lines.join(' ');
  assert.match(ok, /almacenamiento del dispositivo \(no en la memoria\)/);
  assert.match(ok, /minutos|hora/);
  assert.match(ok, /enchufado/);
});

test('navegador sin almacenamiento (OPFS): un .tar.gz grande es peligroso', () => {
  assert.equal(level(2 * GB, { mobile: true, tar: true, disk: false }), 'danger');
  assert.match(sizeAdvice(2 * GB, { mobile: true, tar: true, disk: false }).lines.join(' '), /\.zip/);
  assert.equal(level(2 * GB, { mobile: true, tar: false, disk: false }), 'info');
});

test('«Semilla» solo lee el level.dat: sin aviso', () => {
  assert.equal(sizeAdvice(9 * GB, { mobile: true, tool: 'seed' }), null);
  assert.equal(sizeAdvice(9 * GB, { mobile: true, tool: 'seed', tar: true, free: 1 * GB }), null);
});

test('utilidades', () => {
  assert.equal(sizeText(9 * GB), '9,0 GB');
  assert.equal(sizeText(512 * MB), '512 MB');
  assert.ok(looksLikeTar('copia.tar.gz') && looksLikeTar('x.TGZ') && looksLikeTar('a.tar'));
  assert.ok(!looksLikeTar('mundo.mcworld') && !looksLikeTar('mundo.zip'));
});

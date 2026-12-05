import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNear, nearDistance } from '../js/search.js';

const near = { player: 'player_server_a', dim: 0, x: 100, z: 200, r: 32 };

test('alrededor: su inventario sí, otros jugadores no', () => {
  assert.equal(isNear(near, { kind: 'player', player: 'player_server_a', dim: 0, x: 100, z: 200 }), true);
  assert.equal(isNear(near, { kind: 'player', player: 'player_server_b', dim: 0, x: 101, z: 200 }), false);
});

test('alrededor: distancia en horizontal y misma dimensión', () => {
  assert.equal(isNear(near, { kind: 'container', dim: 0, x: 130, y: -60, z: 200 }), true);
  assert.equal(isNear(near, { kind: 'container', dim: 0, x: 123, y: 64, z: 223 }), false); // ~32,5 → fuera
  assert.equal(nearDistance(near, { dim: 0, x: 103, z: 204 }), 5);
  assert.equal(isNear(near, { kind: 'container', dim: 1, x: 100, z: 200 }), false);
  assert.equal(isNear(near, { kind: 'entity', dim: 0, x: null, z: null }), false);
});

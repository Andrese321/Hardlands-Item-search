import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNear, nearDistance, nearCircles } from '../js/search.js';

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

test('alrededor: los jugadores dentro del radio añaden su propio círculo', () => {
  const players = [
    { id: 'player_server_a', dim: 0, x: 100, z: 200 },
    { id: 'player_server_b', dim: 0, x: 130, z: 200 }, // al borde (30 bloques)
    { id: 'player_server_c', dim: 0, x: 300, z: 200 }, // fuera
    { id: 'player_server_d', dim: 1, x: 100, z: 200 }, // otra dimensión
  ];
  const n = { ...near, circles: nearCircles(near, players) };
  assert.deepEqual(n.circles.map((c) => c.player), ['player_server_a', 'player_server_b']);
  const far = { kind: 'container', dim: 0, x: 155, z: 200 }; // a 55 de a, a 25 de b
  assert.equal(isNear(near, far), false);
  assert.equal(isNear(n, far), true); // lo del principio se queda y se suma lo de b
  assert.equal(isNear(n, { kind: 'container', dim: 0, x: 120, z: 200 }), true);
  assert.equal(isNear(n, { kind: 'container', dim: 0, x: 170, z: 200 }), false);
  assert.equal(nearCircles(near, players, false).length, 1);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync, strToU8, strFromU8 } from '../vendor/fflate.js';
import { fixHoloPrintPack, patchPlayerControllers, parseJsonc, RC_PATH } from '../js/holoprint-fix.js';

// Forma del código que genera HoloPrint (recortado): controles y difusión de acciones.
const body = 'v.player_action_counter=v.player_action_counter??0;v.new_action=-1;' +
  "v.attack?{q.is_item_name_any('slot.weapon.mainhand','minecraft:leather')?{v.new_action=2;};};" +
  'v.new_action!=-1?{v.player_action=v.new_action;v.player_action_counter=v.player_action_counter+1;};' +
  't.player_action=v.player_action;t.player_action_counter=v.player_action_counter;';
const rc = {
  format_version: '1.8.0',
  render_controllers: {
    'controller.render.player.first_person': { geometry: 'Geometry.default', materials: [{ '*': 'Material.default' }], textures: [`!q.is_in_ui&&!v.map_face_icon?{${body}};return Texture.default;`] },
    'controller.render.player.third_person': { geometry: 'Geometry.default', materials: [{ '*': 'Material.default' }], textures: [`!q.is_in_ui?{${body}};return Texture.default;`, 'Texture.cape'] },
  },
};
const manifest = `{
  "format_version": 2,
  "header": { "name": "Mi casa", "description": "pack.description", "uuid": "aaaaaaaa-0000-4000-8000-000000000000", "version": [1, 0, 0], "min_engine_version": [1, 16, 0] },
  "modules": [{ "type": "resources", "uuid": "bbbbbbbb-0000-4000-8000-000000000000", "version": [1, 0, 0] }], // comentario
  "subpacks": [{ "folder_name": "default", "name": "Default", "memory_tier": 0 }]
}`;

function pack(prefix = '', controllers = rc) {
  return zipSync({
    [prefix + 'manifest.json']: strToU8(manifest),
    [prefix + RC_PATH]: strToU8(JSON.stringify(controllers)),
    [prefix + 'subpacks/default/entity/armor_stand.entity.json']: strToU8('{"a":1}'),
    [prefix + 'pack_icon.png']: new Uint8Array([137, 80, 78, 71]),
  });
}

test('HoloPrint: solo el jugador local ejecuta los controles', () => {
  const { json, status } = patchPlayerControllers(rc);
  assert.equal(status, 'fixed');
  const first = json.render_controllers['controller.render.player.first_person'].textures[0];
  const third = json.render_controllers['controller.render.player.third_person'].textures;
  assert.ok(first.startsWith('v.hl_local=1;!q.is_in_ui&&!v.map_face_icon?{'));
  assert.ok(third[0].startsWith('!q.is_in_ui&&(v.hl_local??0)?{'));
  assert.ok(third[0].endsWith('return Texture.default;'));
  assert.equal(third[1], 'Texture.cape');
  // el original no se toca y el arreglo no se aplica dos veces
  assert.ok(rc.render_controllers['controller.render.player.third_person'].textures[0].startsWith('!q.is_in_ui?{'));
  assert.equal(patchPlayerControllers(json).status, 'already');
});

test('HoloPrint: paquete arreglado con UUID nuevos y el resto igual', () => {
  for (const prefix of ['', 'Mi casa/']) {
    const r = fixHoloPrintPack(pack(prefix));
    assert.equal(r.status, 'fixed');
    assert.equal(r.name, 'Mi casa · multijugador');
    const files = unzipSync(r.bytes);
    assert.deepEqual(Object.keys(files).sort(), ['manifest.json', RC_PATH, 'pack_icon.png', 'subpacks/default/entity/armor_stand.entity.json'].sort());
    const m = parseJsonc(strFromU8(files['manifest.json']));
    assert.notEqual(m.header.uuid, 'aaaaaaaa-0000-4000-8000-000000000000');
    assert.notEqual(m.modules[0].uuid, 'bbbbbbbb-0000-4000-8000-000000000000');
    assert.notEqual(m.header.uuid, m.modules[0].uuid);
    assert.equal(m.subpacks.length, 1);
    assert.deepEqual([...files['pack_icon.png']], [137, 80, 78, 71]);
    assert.equal(strFromU8(files['subpacks/default/entity/armor_stand.entity.json']), '{"a":1}');
    assert.equal(fixHoloPrintPack(r.bytes).status, 'already');
  }
});

test('HoloPrint: avisa si no hay controles de jugador o no es un paquete', () => {
  const noControls = { format_version: '1.8.0', render_controllers: { 'controller.render.player.first_person': { textures: ['Texture.default'] }, 'controller.render.player.third_person': { textures: ['Texture.default'] } } };
  assert.throws(() => fixHoloPrintPack(pack('', noControls)), /controles de jugador/);
  assert.throws(() => fixHoloPrintPack(zipSync({ 'manifest.json': strToU8(manifest) })), /controles de jugador/);
  assert.throws(() => fixHoloPrintPack(zipSync({ 'a.txt': strToU8('x') })), /manifest/);
  assert.throws(() => fixHoloPrintPack(new Uint8Array([1, 2, 3])), /válido/);
});

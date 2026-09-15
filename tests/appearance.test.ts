import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_APPEARANCE, APPEARANCE_PRESETS, parseAppearance, migrateAppearance, type Appearance } from '../appearance.js';
import { Store } from '../server/store.js';

async function temporaryStore(t: any) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-appearance-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new Store(directory); await store.init(); return { store, directory };
}

test('appearance presets have 19 valid fields, distinct canvas/chrome backgrounds and readable text', () => {
  assert.equal(APPEARANCE_PRESETS.length, 5); assert.equal(new Set(APPEARANCE_PRESETS.map(preset => preset.id)).size, 5);
  const luminance = (color: string) => {
    const rgb = color.slice(1).match(/../g)!.map(value => parseInt(value, 16) / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  for (const preset of APPEARANCE_PRESETS) {
    assert.equal(Object.keys(preset.appearance).length, 19); assert.deepEqual(parseAppearance(preset.appearance), preset.appearance);
    assert.notEqual(preset.appearance.canvasBackground, preset.appearance.chromeBackground);
    for (const background of ['nodeBackground', 'repositoryBackground', 'chromeBackground'] as const) {
      const foregrounds = background === 'chromeBackground' ? ['titleColor', 'labelColor', 'countColor'] as const : ['titleColor', 'branchColor', 'pathColor', 'commitColor', 'countColor', 'labelColor', 'statusColor'] as const;
      for (const foreground of foregrounds) {
        const a = luminance(preset.appearance[foreground]), b = luminance(preset.appearance[background]);
        const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        assert.ok(contrast >= 4.5, `${preset.id} ${foreground}/${background}: ${contrast.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(APPEARANCE_PRESETS[0].appearance, DEFAULT_APPEARANCE);
});

function legacyAppearance(appearance: Appearance) { const { chromeBackground, ...legacy } = appearance; return legacy; }

test('legacy preset and custom migrations retain every original field and add a coordinated distinct bar color', () => {
  const expected = ['#e7ede2', '#dfe5eb', '#e1e6ed', '#434c5e', '#eee8d5'];
  APPEARANCE_PRESETS.forEach((preset, index) => {
    const legacy = legacyAppearance(preset.appearance); const migrated = migrateAppearance(legacy);
    assert.deepEqual(legacyAppearance(migrated), legacy); assert.equal(migrated.chromeBackground, expected[index]);
    assert.throws(() => parseAppearance(legacy), /缺少/);
  });
  for (const canvasBackground of ['#112233', '#ffffff', '#000000', '#d2e4f6']) {
    const legacy = { ...legacyAppearance(DEFAULT_APPEARANCE), canvasBackground, snapEnabled: true, gridSize: 32, edgeWidth: 3.5 };
    const migrated = migrateAppearance(legacy); assert.deepEqual(legacyAppearance(migrated), legacy);
    assert.notEqual(migrated.chromeBackground, canvasBackground); assert.match(migrated.chromeBackground, /^#[0-9a-f]{6}$/);
  }
  assert.throws(() => migrateAppearance({ ...legacyAppearance(DEFAULT_APPEARANCE), extra: 'ignored?' }));
  assert.throws(() => migrateAppearance({ ...DEFAULT_APPEARANCE, chromeBackground: '#fff;display:none' }));
  assert.throws(() => migrateAppearance(Object.assign(Object.create({ inherited: true }), legacyAppearance(DEFAULT_APPEARANCE))), /完整的设置对象/);
});

test('appearance parser rejects CSS injection, unknown/missing fields, invalid enums and coercible values', () => {
  for (const color of ['red', '#abc', '#11223344', ' #112233', '#112233;display:none', 'url(https://example.invalid)', 'var(--color)', '#112233\n']) assert.throws(() => parseAppearance({ ...DEFAULT_APPEARANCE, titleColor: color }));
  for (const value of [null, [], 'dark', 3, { ...DEFAULT_APPEARANCE, arbitraryCommand: 'git reset' }, { ...DEFAULT_APPEARANCE, repoId: 'fake' }]) assert.throws(() => parseAppearance(value));
  const missing = { ...DEFAULT_APPEARANCE } as any; delete missing.gridSize; assert.throws(() => parseAppearance(missing));
  assert.throws(() => parseAppearance(JSON.parse('{"__proto__":{},"canvasBackground":"#ffffff"}')));
  for (const nodeShape of ['round', 'circle', 'rounded;transform:scale(2)', 1]) assert.throws(() => parseAppearance({ ...DEFAULT_APPEARANCE, nodeShape }));
  for (const edgeType of ['default', 'script', null, []]) assert.throws(() => parseAppearance({ ...DEFAULT_APPEARANCE, edgeType }));
  for (const edgePattern of ['dash', 'none', 1]) assert.throws(() => parseAppearance({ ...DEFAULT_APPEARANCE, edgePattern }));
  for (const edgeWidth of [0, 5.1, NaN, Infinity, '2']) assert.throws(() => parseAppearance({ ...DEFAULT_APPEARANCE, edgeWidth }));
  for (const gridSize of [7, 81, 20.5, '20', NaN, Infinity]) assert.throws(() => parseAppearance({ ...DEFAULT_APPEARANCE, gridSize }));
  for (const snapEnabled of ['false', 0, null]) assert.throws(() => parseAppearance({ ...DEFAULT_APPEARANCE, snapEnabled }));
  assert.equal(parseAppearance({ ...DEFAULT_APPEARANCE, edgeWidth: 1, gridSize: 8 }).gridSize, 8);
  assert.equal(parseAppearance({ ...DEFAULT_APPEARANCE, edgeWidth: 5, gridSize: 80, snapEnabled: true }).edgeWidth, 5);
  assert.equal(parseAppearance({ ...DEFAULT_APPEARANCE, titleColor: '#ABCDEF' }).titleColor, '#abcdef');
});

test('older saved settings without appearance use defaults and preserve all existing fields', async t => {
  const { store, directory } = await temporaryStore(t);
  const legacy = { version: 1, repos: [], layouts: {}, owned: {}, identities: {} };
  await fs.writeFile(path.join(directory, 'settings.json'), JSON.stringify(legacy));
  await store.init(); assert.deepEqual(store.state.appearance, DEFAULT_APPEARANCE);
  await store.save(); const saved = JSON.parse(await fs.readFile(path.join(directory, 'settings.json'), 'utf8'));
  assert.deepEqual(saved, { ...legacy, appearance: DEFAULT_APPEARANCE });
});

test('appearance saves are atomic, survive reload, and are not reverted by an overlapping normal save', async t => {
  const { store, directory } = await temporaryStore(t);
  const appearance = APPEARANCE_PRESETS.find(preset => preset.id === 'nord')!.appearance;
  const update = store.setAppearance(appearance);
  store.state.layouts['saved-layout'] = { positions: { repo: { x: 80, y: 120 } }, names: { repo: '保留布局' } };
  const normalSave = store.save(); await Promise.all([update, normalSave]);
  const reopened = new Store(directory); await reopened.init();
  assert.deepEqual(reopened.state.appearance, appearance); assert.deepEqual(reopened.state.layouts, store.state.layouts);
  const one = store.setAppearance(APPEARANCE_PRESETS[1].appearance); const two = store.setAppearance(APPEARANCE_PRESETS[4].appearance);
  await Promise.all([one, two]); const again = new Store(directory); await again.init();
  assert.deepEqual(again.state.appearance, APPEARANCE_PRESETS[4].appearance); assert.deepEqual(again.state.layouts, store.state.layouts);
});

test('failed appearance persistence retains old memory and disk settings and allows a later retry', async t => {
  const { store, directory } = await temporaryStore(t); await store.save();
  const settings = path.join(directory, 'settings.json'), backup = path.join(directory, 'settings.backup');
  const original = await fs.readFile(settings, 'utf8'); await fs.rename(settings, backup); await fs.mkdir(settings);
  await assert.rejects(store.setAppearance(APPEARANCE_PRESETS[3].appearance));
  assert.deepEqual(store.state.appearance, DEFAULT_APPEARANCE); assert.equal(await fs.readFile(backup, 'utf8'), original);
  await fs.rmdir(settings); await fs.rename(backup, settings);
  await store.setAppearance(APPEARANCE_PRESETS[3].appearance); const reopened = new Store(directory); await reopened.init();
  assert.deepEqual(reopened.state.appearance, APPEARANCE_PRESETS[3].appearance);
});

test('invalid saved appearance fails closed without overwriting other settings', async t => {
  const { store, directory } = await temporaryStore(t);
  const invalid = JSON.stringify({ ...store.state, appearance: { ...DEFAULT_APPEARANCE, canvasBackground: 'url(secret)' } });
  const settings = path.join(directory, 'settings.json'); await fs.writeFile(settings, invalid);
  await assert.rejects(new Store(directory).init(), /保护已有设置/); assert.equal(await fs.readFile(settings, 'utf8'), invalid);
});

test('old open pages preserve the latest server bar color even behind a newer queued save', async t => {
  const { store, directory } = await temporaryStore(t);
  const modern = { ...APPEARANCE_PRESETS[3].appearance, chromeBackground: '#405268' };
  const oldPage = { ...legacyAppearance(DEFAULT_APPEARANCE), titleColor: '#193d31', snapEnabled: true, gridSize: 24 };
  const modernSave = store.setAppearance(modern); const oldSave = store.setAppearance(oldPage);
  await Promise.all([modernSave, oldSave]);
  assert.equal(store.state.appearance.chromeBackground, modern.chromeBackground);
  assert.deepEqual(legacyAppearance(store.state.appearance), oldPage);
  const reopened = new Store(directory); await reopened.init(); assert.deepEqual(reopened.state.appearance, store.state.appearance);
});

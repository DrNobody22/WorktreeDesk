import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { Store } from '../server/store.js';
import { discoverRepo } from '../server/git.js';
import type { Repo } from '../shared.js';

function git(cwd: string, ...args: string[]) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd(); }
async function fixture(t: any) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'desk-store-')));
  t.after(async () => { await fs.rm(base, { recursive: true, force: true }); });
  const directory = path.join(base, '仓库 identity'); await fs.mkdir(directory);
  git(directory, 'init', '-b', 'main'); git(directory, 'config', 'user.name', 'Store Test'); git(directory, 'config', 'user.email', 'store-test@example.invalid'); git(directory, 'config', 'commit.gpgSign', 'false');
  await fs.writeFile(path.join(directory, 'file.txt'), 'fixture\n'); git(directory, 'add', '.'); git(directory, 'commit', '-m', 'Initial');
  const repo: Repo = { ...await discoverRepo(directory), id: 'test-repo', managed: false, base: 'main' };
  const data = path.join(base, 'data'); const store = new Store(data); await store.init(); await store.bindRepo(repo); store.state.repos.push(repo); await store.save();
  async function worktree(name = 'task') { const target = path.join(base, name); git(directory, 'worktree', 'add', '-b', name, target, 'main'); await store.recordCreated(repo.id, target); return target; }
  return { base, directory, data, repo, store, worktree };
}

test('bound permissions survive restart only for the same repository identity', async t => {
  const f = await fixture(t); f.repo.managed = true; await f.store.save();
  const reopened = new Store(f.data); await reopened.init();
  assert.equal(reopened.state.repos[0].managed, true); await reopened.verifyRepo(reopened.state.repos[0]);
  assert.deepEqual(reopened.state.identities, f.store.state.identities);
});

test('replacing Git metadata at the same path revokes permission and persists read-only', async t => {
  const f = await fixture(t); f.repo.managed = true; await f.store.save();
  await fs.rename(path.join(f.directory, '.git'), path.join(f.base, 'previous.git'));
  git(f.directory, 'init', '-b', 'main');
  await assert.rejects(f.store.verifyRepo(f.repo), /身份已改变/);
  assert.equal(f.repo.managed, false);
  assert.equal(JSON.parse(await fs.readFile(path.join(f.data, 'settings.json'), 'utf8')).repos[0].managed, false);
  const reopened = new Store(f.data); await reopened.init();
  await assert.rejects(reopened.verifyRepo(reopened.state.repos[0]), /身份已改变/);
});

test('startup detects a replacement work directory even when the same Git directory was moved back', async t => {
  const f = await fixture(t); f.repo.managed = true; await f.store.save();
  const previous = path.join(f.base, 'previous-root'); await fs.rename(f.directory, previous); await fs.mkdir(f.directory);
  await fs.rename(path.join(previous, '.git'), path.join(f.directory, '.git'));
  const reopened = new Store(f.data); await reopened.init();
  assert.equal(reopened.state.repos[0].managed, false);
  await assert.rejects(reopened.verifyRepo(reopened.state.repos[0]), /身份已改变/);
});

test('forget and re-add keeps verified Desk provenance while management defaults to read-only', async t => {
  const f = await fixture(t); const target = await f.worktree();
  assert.deepEqual(await f.store.owned(f.repo.id), [target]);
  f.store.state.repos = []; await f.store.save();
  const newRepo = { ...f.repo, id: 'readded-repo', managed: false };
  await f.store.bindRepo(newRepo); f.store.state.repos.push(newRepo); await f.store.save();
  assert.deepEqual(await f.store.owned(newRepo.id), [target]);
  const reopened = new Store(f.data); await reopened.init();
  assert.equal(reopened.state.repos[0].managed, false); assert.deepEqual(await reopened.owned(newRepo.id), [target]);
});

test('replacement directory or changed Git marker never inherits ownership by path alone', async t => {
  const f = await fixture(t); const target = await f.worktree(); const marker = await fs.readFile(path.join(target, '.git'));
  await fs.rename(target, path.join(f.base, 'old-task')); await fs.mkdir(target); await fs.writeFile(path.join(target, '.git'), marker);
  assert.deepEqual(await f.store.owned(f.repo.id), []);
  await fs.rm(target, { recursive: true }); await fs.rename(path.join(f.base, 'old-task'), target);
  assert.deepEqual(await f.store.owned(f.repo.id), [target]);
  await fs.appendFile(path.join(target, '.git'), '\n'); assert.deepEqual(await f.store.owned(f.repo.id), []);
});

test('symlink Git marker is not followed for provenance', async t => {
  const f = await fixture(t); const target = await f.worktree();
  const outside = path.join(f.base, 'outside-marker'); await fs.rename(path.join(target, '.git'), outside); await fs.symlink(outside, path.join(target, '.git'));
  await assert.rejects(f.store.receipt(target)); assert.deepEqual(await f.store.owned(f.repo.id), []);
});

test('legacy settings revoke unbound management and migrate only live unchanged receipts', async t => {
  const f = await fixture(t); const target = await f.worktree(); const receipt = await f.store.receipt(target);
  const legacy = { version: 1, repos: [{ ...f.repo, managed: true }], layouts: {}, owned: { [f.repo.id]: [receipt] } };
  await fs.writeFile(path.join(f.data, 'settings.json'), JSON.stringify(legacy));
  const reopened = new Store(f.data); await reopened.init();
  assert.equal(reopened.state.repos[0].managed, false); await reopened.verifyRepo(reopened.state.repos[0]);
  assert.deepEqual(await reopened.owned(f.repo.id), [target]); assert.equal(reopened.state.owned[f.repo.id], undefined);
  assert.ok(reopened.state.identities[f.repo.id]);
});

test('malformed persisted permission is rejected without overwriting the settings', async t => {
  const f = await fixture(t);
  const malformed = JSON.stringify({ ...f.store.state, repos: [{ ...f.repo, managed: 'false' }] });
  await fs.writeFile(path.join(f.data, 'settings.json'), malformed);
  await assert.rejects(new Store(f.data).init(), /保护已有设置/);
  assert.equal(await fs.readFile(path.join(f.data, 'settings.json'), 'utf8'), malformed);
});

test('missing legacy repository remains visible, unbound and read-only', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.data, 'settings.json'), JSON.stringify({ version: 1, repos: [{ ...f.repo, managed: true }], layouts: {}, owned: {} }));
  await fs.rename(f.directory, path.join(f.base, 'moved'));
  const reopened = new Store(f.data); await reopened.init();
  assert.equal(reopened.state.repos[0].managed, false); assert.equal(reopened.state.identities[f.repo.id], undefined);
  await assert.rejects(reopened.verifyRepo(reopened.state.repos[0]), /身份已改变/);
});

test('legacy 18-field appearance migration preserves custom values, managed permissions and saved layout', async t => {
  const f = await fixture(t); f.repo.managed = true;
  f.store.state.layouts[f.repo.id] = { positions: { repo: { x: 83, y: 197 } }, names: { repo: '迁移前布局' }, viewport: { x: 31, y: 22, zoom: 0.9 } };
  await f.store.save();
  const { chromeBackground, ...legacy } = { ...f.store.state.appearance, canvasBackground: '#182838', titleColor: '#d6e9fa', snapEnabled: true, gridSize: 48 };
  const before = { ...f.store.state, appearance: legacy };
  const settings = path.join(f.data, 'settings.json'); await fs.writeFile(settings, JSON.stringify(before));
  const reopened = new Store(f.data); await reopened.init();
  const { chromeBackground: migratedChrome, ...retained } = reopened.state.appearance;
  assert.deepEqual(retained, legacy); assert.notEqual(migratedChrome, legacy.canvasBackground);
  assert.deepEqual(reopened.state.repos, before.repos); assert.deepEqual(reopened.state.layouts, before.layouts); assert.deepEqual(reopened.state.identities, before.identities); assert.deepEqual(reopened.state.owned, before.owned);
  const saved = JSON.parse(await fs.readFile(settings, 'utf8')); assert.deepEqual(saved, reopened.state);
});

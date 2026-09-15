import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { createApp } from '../server/app.js';
import { APPEARANCE_PRESETS, DEFAULT_APPEARANCE } from '../appearance.js';

async function fixture(t: any) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'desk-appearance-http-')));
  const dataDir = path.join(directory, 'data'), staticDir = path.join(directory, 'dist'); await fs.mkdir(staticDir);
  let app = await createApp({ dataDir, staticDir, instanceId: 'appearance-test', initialRepo: null }); let origin = '';
  async function listen() {
    await new Promise<void>((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', () => { app.server.off('error', reject); resolve(); }); });
    origin = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  }
  async function stop() { if (app.server.listening) { app.server.closeAllConnections(); await new Promise<void>(resolve => app.server.close(() => resolve())); } }
  t.after(async () => { await stop(); await fs.rm(directory, { recursive: true, force: true }); }); await listen();
  async function request(route: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
    return fetch(origin + route, { method, headers: { Origin: origin, 'X-Desk-Token': app.session, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  async function json(route: string, method = 'GET', body?: unknown) { const response = await request(route, method, body); const value = await response.json() as any; assert.equal(response.status, 200, JSON.stringify(value)); return value; }
  async function restart() { await stop(); app = await createApp({ dataDir, staticDir, instanceId: 'appearance-restarted', initialRepo: null }); await listen(); }
  return { directory, dataDir, get app() { return app; }, get origin() { return origin; }, request, json, restart };
}
function git(cwd: string, ...args: string[]) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trimEnd(); }

test('appearance HTTP uses existing session, Host, Origin and cross-site protections', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(f.origin + '/api/appearance')).status, 401);
  assert.equal((await f.request('/api/appearance', 'PUT', DEFAULT_APPEARANCE, { 'X-Desk-Token': 'wrong' })).status, 401);
  assert.equal((await fetch(f.origin + '/api/appearance', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Desk-Token': f.app.session }, body: JSON.stringify(DEFAULT_APPEARANCE) })).status, 403);
  assert.equal((await f.request('/api/appearance', 'PUT', DEFAULT_APPEARANCE, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await f.request('/api/appearance', 'GET', undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const wrongHost = await new Promise<number>((resolve, reject) => { const request = http.request(f.origin + '/api/appearance', { headers: { Host: 'attacker.example', 'X-Desk-Token': f.app.session } }, response => { response.resume(); resolve(response.statusCode!); }); request.on('error', reject); request.end(); });
  assert.equal(wrongHost, 403); assert.deepEqual(await f.json('/api/appearance'), DEFAULT_APPEARANCE);
});

test('appearance HTTP rejects unsafe/incomplete data without changing settings', async t => {
  const f = await fixture(t);
  const invalid = [
    { ...DEFAULT_APPEARANCE, canvasBackground: '#fff; background:url(https://evil.example)' },
    { ...DEFAULT_APPEARANCE, chromeBackground: 'url(https://evil.example)' },
    { ...DEFAULT_APPEARANCE, edgeType: 'arbitrary' }, { ...DEFAULT_APPEARANCE, gridSize: 81 },
    { ...DEFAULT_APPEARANCE, gridSize: 8.5 }, { ...DEFAULT_APPEARANCE, edgeWidth: 0 },
    { ...DEFAULT_APPEARANCE, snapEnabled: 'false' }, { ...DEFAULT_APPEARANCE, managed: true },
    { canvasBackground: '#ffffff' },
  ];
  for (const input of invalid) assert.equal((await f.request('/api/appearance', 'PUT', input)).status, 400);
  assert.deepEqual(await f.json('/api/appearance'), DEFAULT_APPEARANCE); assert.equal((await f.json('/api/repos')).repos.length, 0);
});

test('appearance is global across clients and restart while repo permissions, layout and Git stay unchanged', async t => {
  const f = await fixture(t); const directory = path.join(f.directory, '真实临时仓库'); await fs.mkdir(directory);
  git(directory, 'init', '-b', 'main'); git(directory, 'config', 'user.name', 'Appearance Test'); git(directory, 'config', 'user.email', 'appearance@example.invalid'); git(directory, 'config', 'commit.gpgSign', 'false');
  await fs.writeFile(path.join(directory, 'file.txt'), 'appearance must not edit this\n'); git(directory, 'add', '.'); git(directory, 'commit', '-m', 'Initial');
  const { repo } = await f.json('/api/repos', 'POST', { path: directory }); await f.json(`/api/repos/${repo.id}`, 'PATCH', { managed: true });
  const layout = { positions: { repo: { x: 123, y: 456 } }, names: { repo: '已保存名称' }, viewport: { x: 12, y: 34, zoom: 0.8 } };
  await f.json(`/api/repos/${repo.id}/layout`, 'PUT', layout);
  const priorRepo = (await f.json('/api/repos')).repos[0]; const head = git(directory, 'rev-parse', 'HEAD'); const status = git(directory, 'status', '--porcelain'); const index = await fs.readFile(path.join(directory, '.git', 'index'));
  const appearance = { ...APPEARANCE_PRESETS[3].appearance, snapEnabled: true, gridSize: 32, edgePattern: 'dotted', edgeWidth: 2.5 };
  assert.deepEqual(await f.json('/api/appearance', 'PUT', appearance), appearance);
  const otherClientSession = await (await fetch(f.origin + '/api/session')).json() as { token: string };
  const otherClient = await fetch(f.origin + '/api/appearance', { headers: { 'X-Desk-Token': otherClientSession.token } }); assert.deepEqual(await otherClient.json(), appearance);
  assert.deepEqual((await f.json('/api/repos')).repos[0], priorRepo); assert.deepEqual(await f.json(`/api/repos/${repo.id}/layout`), layout);
  const previousSession = f.app.session; await f.restart();
  assert.notEqual(f.app.session, previousSession); assert.equal((await f.request('/api/appearance', 'GET', undefined, { 'X-Desk-Token': previousSession })).status, 401);
  assert.deepEqual(await f.json('/api/appearance'), appearance); assert.deepEqual((await f.json('/api/repos')).repos[0], priorRepo); assert.deepEqual(await f.json(`/api/repos/${repo.id}/layout`), layout);
  assert.equal(git(directory, 'rev-parse', 'HEAD'), head); assert.equal(git(directory, 'status', '--porcelain'), status); assert.deepEqual(await fs.readFile(path.join(directory, '.git', 'index')), index);
  assert.equal(await fs.readFile(path.join(directory, 'file.txt'), 'utf8'), 'appearance must not edit this\n');
});

test('appearance HTTP persistence failure returns a clear error and retains previous settings', async t => {
  const f = await fixture(t); const prior = APPEARANCE_PRESETS[1].appearance; await f.json('/api/appearance', 'PUT', prior);
  const settings = path.join(f.dataDir, 'settings.json'), backup = path.join(f.dataDir, 'settings.saved'); const original = await fs.readFile(settings, 'utf8');
  await fs.rename(settings, backup); await fs.mkdir(settings);
  const response = await f.request('/api/appearance', 'PUT', APPEARANCE_PRESETS[3].appearance); assert.equal(response.status, 500); assert.match((await response.json() as any).error, /已保留原设置/);
  assert.deepEqual(await f.json('/api/appearance'), prior); assert.equal(await fs.readFile(backup, 'utf8'), original);
  await fs.rmdir(settings); await fs.rename(backup, settings); await f.restart(); assert.deepEqual(await f.json('/api/appearance'), prior);
});

test('old-page appearance PUT preserves the separately customized bars and survives restart', async t => {
  const f = await fixture(t); const modern = { ...APPEARANCE_PRESETS[1].appearance, chromeBackground: '#b9c9db' };
  await f.json('/api/appearance', 'PUT', modern);
  const { chromeBackground, ...legacy } = { ...DEFAULT_APPEARANCE, canvasBackground: '#f2eadc', gridSize: 28, snapEnabled: true };
  const result = await f.json('/api/appearance', 'PUT', legacy);
  assert.deepEqual(result, { ...legacy, chromeBackground: modern.chromeBackground });
  await f.restart(); assert.deepEqual(await f.json('/api/appearance'), result);
});

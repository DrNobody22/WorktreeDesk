import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = promisify(execFile);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function launch(dataDir: string, resourceRoot = root) {
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'flutter-backend.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, WORKTREE_DESK_DATA_DIR: dataDir, WORKTREE_DESK_RESOURCE_ROOT: resourceRoot,
      WORKTREE_DESK_INITIAL_REPO: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = new Promise<number | null>(resolve => child.once('exit', resolve));
  for (let attempt = 0; !stdout.includes('\n') && attempt < 400; attempt++) {
    if (child.exitCode !== null) throw new Error(stderr || `Backend exited ${child.exitCode}`);
    await delay(25);
  }
  assert.ok(stdout.includes('\n'), `Backend startup timed out: ${stderr}`);
  const ready = JSON.parse(stdout.trim());
  assert.deepEqual(Object.keys(ready).sort(), ['instanceId', 'port']);
  const origin = `http://127.0.0.1:${ready.port}`;
  const { token } = await fetch(`${origin}/api/session`).then(response => response.json()) as { token: string };
  const request = (route: string, method = 'GET', body?: unknown) => fetch(`${origin}${route}`, {
    method, headers: { Origin: origin, 'X-Desk-Token': token, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  async function json(route: string, method = 'GET', body?: unknown) {
    const response = await request(route, method, body);
    const result = await response.json() as any;
    assert.equal(response.status, 200, JSON.stringify(result)); return result;
  }
  async function waitForExit() {
    const timeout = Symbol();
    let timer: NodeJS.Timeout;
    try {
      const result = await Promise.race([exit, new Promise<symbol>(resolve => { timer = setTimeout(() => resolve(timeout), 10000); })]);
      assert.notEqual(result, timeout, `Backend did not exit: ${stderr}`);
      return result;
    } finally { clearTimeout(timer!); }
  }
  async function close() {
    if (child.exitCode === null) child.stdin.end();
    await waitForExit();
  }
  return { child, ready, origin, request, json, waitForExit, close, stdout: () => stdout };
}

test('Flutter backend uses a private port, validates quit identity, and exits on parent EOF', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-flutter-lifecycle-'));
  const dataDir = path.join(directory, 'data');
  const backend = await launch(dataDir);
  try {
    assert.equal((await backend.json('/health')).instanceId, backend.ready.instanceId);
    assert.deepEqual((await backend.json('/api/repos')).repos, []);
    assert.equal((await fetch(`${backend.origin}/api/repos`)).status, 401);
    assert.equal((await backend.request('/api/quit', 'POST', { instanceId: randomUUID() })).status, 409);
    assert.equal((await backend.json('/health')).instanceId, backend.ready.instanceId);
    assert.equal(backend.stdout().trim().split('\n').length, 1, 'stdout remains a single ready message');
    backend.child.stdin.end();
    assert.equal(await backend.waitForExit(), 0);
    await assert.rejects(fs.stat(path.join(dataDir, 'server.lock')), /ENOENT/);
  } finally { await backend.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

test('Flutter backend refuses a second owner without stopping the existing service', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-flutter-single-owner-'));
  const dataDir = path.join(directory, 'data');
  const backend = await launch(dataDir);
  try {
    await assert.rejects(run(process.execPath, [path.join(root, 'scripts', 'flutter-backend.mjs')], {
      env: { ...process.env, WORKTREE_DESK_DATA_DIR: dataDir, WORKTREE_DESK_RESOURCE_ROOT: root, WORKTREE_DESK_INITIAL_REPO: '' },
    }), /此设置目录已有 Worktree Desk 实例运行/);
    assert.equal((await backend.json('/health')).instanceId, backend.ready.instanceId);
    const names = await fs.readdir(path.join(dataDir, 'server.lock'));
    assert.deepEqual(names, [`owner-${backend.ready.instanceId}.json`]);
  } finally { await backend.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

test('Flutter seed copies settings once, preserves layout, and never inherits management permission', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-flutter-seed-'));
  const resourceRoot = path.join(directory, 'resources');
  const dataDir = path.join(directory, 'data');
  const repoPath = path.join(directory, 'repository');
  await fs.mkdir(path.join(resourceRoot, 'defaults'), { recursive: true });
  await fs.symlink(path.join(root, 'dist-server'), path.join(resourceRoot, 'dist-server'));
  await fs.mkdir(repoPath);
  await run('git', ['-C', repoPath, 'init', '-b', 'main']);
  const id = randomUUID();
  const layout = { positions: { repo: { x: 17, y: 25 } }, names: { repo: '现有画布' } };
  const settings = { version: 1, repos: [{ id, name: '临时仓库', path: repoPath,
    commonDir: path.join(repoPath, '.git'), managed: true, base: null }], layouts: { [id]: layout }, owned: {} };
  const source = path.join(resourceRoot, 'defaults', 'settings.json');
  await fs.writeFile(source, JSON.stringify(settings));
  const first = await launch(dataDir, resourceRoot);
  try {
    assert.equal((await first.json('/api/repos')).repos[0].managed, false);
    assert.deepEqual(await first.json(`/api/repos/${id}/layout`), layout);
    assert.equal(JSON.parse(await fs.readFile(source, 'utf8')).repos[0].managed, true, 'seed source untouched');
    await first.json(`/api/repos/${id}/layout`, 'PUT', { positions: {}, names: { repo: '新名称' } });
  } finally { await first.close(); }
  const second = await launch(dataDir, resourceRoot);
  try { assert.equal((await second.json(`/api/repos/${id}/layout`)).names.repo, '新名称'); }
  finally { await second.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

test('Flutter parent disconnect waits for an active Git commit before exiting', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-flutter-drain-'));
  const repoPath = path.join(directory, 'repository');
  await fs.mkdir(repoPath);
  const git = (args: string[]) => run('git', ['-C', repoPath, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  await git(['init', '-b', 'main']);
  await fs.writeFile(path.join(repoPath, 'file.txt'), 'first\n');
  await git(['add', '.']);
  await git(['-c', 'user.name=Flutter Test', '-c', 'user.email=flutter@example.invalid', 'commit', '-m', 'initial']);
  await fs.writeFile(path.join(repoPath, 'file.txt'), 'confirmed\n');
  await git(['add', '.']);
  const marker = path.join(repoPath, '.git', 'flutter-hook-started');
  await fs.writeFile(path.join(repoPath, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n: > "$PWD/.git/flutter-hook-started"\nsleep 1\n', { mode: 0o700 });
  const backend = await launch(path.join(directory, 'data'));
  try {
    const { repo } = await backend.json('/api/repos', 'POST', { path: repoPath });
    await backend.json(`/api/repos/${repo.id}`, 'PATCH', { managed: true });
    const snapshot = await backend.json(`/api/repos/${repo.id}/snapshot`);
    const preview = await backend.json('/api/preview', 'POST', { action: 'commit', repoId: repo.id,
      worktreeId: snapshot.worktrees[0].id, message: 'finish before shutdown',
      identity: { name: 'Flutter Test', email: 'flutter@example.invalid' } });
    const execution = backend.json('/api/execute', 'POST', { token: preview.token });
    let hookStarted = false;
    for (let attempt = 0; attempt < 200; attempt++) {
      try { await fs.stat(marker); hookStarted = true; break; } catch { await delay(25); }
    }
    assert.equal(hookStarted, true);
    assert.equal((await backend.request('/api/quit', 'POST', { instanceId: backend.ready.instanceId })).status, 409);
    backend.child.stdin.end();
    assert.equal((await execution).ok, true);
    assert.equal(await backend.waitForExit(), 0);
    assert.equal((await git(['rev-list', '--count', 'HEAD'])).stdout.trim(), '2');
    assert.equal((await git(['log', '-1', '--format=%s'])).stdout.trim(), 'finish before shutdown');
  } finally { await backend.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

#!/usr/bin/env node
// Private backend for the Flutter app. Stdout is a one-line ready protocol.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function seedSettings(root, dataDir) {
  const destination = path.join(dataDir, 'settings.json');
  try { await fs.lstat(destination); return; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const source = path.join(root, 'defaults', 'settings.json');
  let stat;
  try { stat = await fs.lstat(source); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) throw new Error('初始设置文件无效');
  const settings = JSON.parse(await fs.readFile(source, 'utf8'));
  if (!Array.isArray(settings.repos)) throw new Error('初始仓库设置无效');
  // A new application never inherits permission to mutate a repository.
  settings.repos = settings.repos.map(repo => ({ ...repo, managed: false }));
  try { await fs.writeFile(destination, JSON.stringify(settings, null, 2), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
}

export async function startBackend(options = {}) {
  const root = path.resolve(options.root || process.env.WORKTREE_DESK_RESOURCE_ROOT || ROOT);
  const dataDir = path.resolve(options.dataDir || process.env.WORKTREE_DESK_DATA_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Worktree Desk Flutter'));
  const instanceId = randomUUID();
  const lock = path.join(dataDir, 'server.lock');
  const ownerName = `owner-${instanceId}.json`;
  let ownsLock = false;
  let app;
  let closed = false;
  let detached = false;

  async function releaseLock() {
    if (!ownsLock) return;
    try {
      const owner = JSON.parse(await fs.readFile(path.join(lock, ownerName), 'utf8'));
      if (owner.instanceId === instanceId && owner.pid === process.pid) {
        await fs.unlink(path.join(lock, ownerName));
        await fs.rmdir(lock);
      }
    } catch (error) { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) console.error(`无法清理启动锁：${error.message}`); }
    ownsLock = false;
  }

  async function claimLock() {
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 3000;
    while (Date.now() <= deadline) {
      try {
        await fs.mkdir(lock, { mode: 0o700 });
        ownsLock = true;
        await fs.writeFile(path.join(lock, ownerName), JSON.stringify({ pid: process.pid, instanceId }), { mode: 0o600, flag: 'wx' });
        const published = await fs.readdir(lock);
        if (published.length !== 1 || published[0] !== ownerName) {
          await releaseLock();
          throw new Error('Worktree Desk 正在启动，锁归属已变化；请稍后重试。');
        }
        return;
      } catch (error) {
        if (error.code === 'ENOENT') { await releaseLock(); await delay(25); continue; }
        if (error.code !== 'EEXIST') throw error;
        let previousName;
        let previous;
        try {
          const names = (await fs.readdir(lock)).filter(name => /^owner-[a-zA-Z0-9-]{20,100}\.json$/.test(name));
          if (names.length !== 1) throw new Error('无法确认锁的所有者');
          previousName = names[0];
          previous = JSON.parse(await fs.readFile(path.join(lock, previousName), 'utf8'));
        } catch (error) {
          if (error.code === 'ENOENT') { await delay(25); continue; }
          throw new Error('Worktree Desk 正在启动，或启动锁无法确认；请稍后重试。');
        }
        if (!Number.isInteger(previous.pid) || previous.pid <= 0) throw new Error('启动锁格式无效');
        try { process.kill(previous.pid, 0); throw new Error('此设置目录已有 Worktree Desk 实例运行，请先退出已有实例。'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
        // Only reclaim our known lock format after proving its owner is gone.
        try { await fs.unlink(path.join(lock, previousName)); await fs.rmdir(lock); }
        catch (error) { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; }
      }
    }
    throw new Error('无法取得启动锁');
  }

  try {
    await claimLock();
    await seedSettings(root, dataDir);
    const { createApp } = await import(pathToFileURL(path.join(root, 'dist-server', 'server', 'app.js')).href);
    app = await createApp({
      dataDir,
      staticDir: path.join(root, 'no-web-assets'),
      instanceId,
      initialRepo: options.initialRepo ?? process.env.WORKTREE_DESK_INITIAL_REPO ?? null,
      onQuit: async () => {
        closed = true;
        await releaseLock();
        await options.onClose?.();
      },
    });
    await new Promise((resolve, reject) => {
      app.server.once('error', reject);
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('本地服务地址无效');
    const port = address.port;
    const origin = `http://127.0.0.1:${port}`;

    // EOF means the owning desktop process has exited. Ask the same authenticated
    // quit endpoint to drain work, retrying only quit if a Git operation is busy.
    async function parentDisconnected() {
      if (detached || closed) return;
      detached = true;
      while (!closed) {
        try {
          const response = await fetch(`${origin}/api/quit`, {
            method: 'POST',
            headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Desk-Token': app.session },
            body: JSON.stringify({ instanceId }),
            signal: AbortSignal.timeout(10000),
          });
          await response.text();
          if (response.ok || response.status === 503) return;
          if (response.status !== 409) console.error(`等待安全退出：HTTP ${response.status}`);
        } catch (error) { if (!closed) console.error(`等待安全退出：${error.message}`); }
        await delay(500);
      }
    }

    return { port, instanceId, parentDisconnected };
  } catch (error) {
    if (app?.server.listening) await new Promise(resolve => app.server.close(resolve));
    await releaseLock();
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let backend;
  let parentGone = false;
  const detach = () => { parentGone = true; void backend?.parentDisconnected(); };
  process.stdin.on('end', detach);
  process.stdin.on('error', detach);
  process.stdin.resume();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, detach);
  try {
    backend = await startBackend({ onClose: () => process.exit(0) });
    process.stdout.write(`${JSON.stringify({ port: backend.port, instanceId: backend.instanceId })}\n`);
    if (parentGone) void backend.parentDisconnected();
  } catch (error) {
    console.error(`Worktree Desk 启动失败：${error.message}`);
    process.exitCode = 1;
    process.stdin.destroy();
  }
}

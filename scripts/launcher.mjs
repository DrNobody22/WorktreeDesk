#!/usr/bin/env node
import { constants } from 'node:fs';
import { access, mkdir, open, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export function configuration(overrides = {}) {
  const root = overrides.root || ROOT;
  const dataDir = overrides.dataDir || process.env.WORKTREE_DESK_DATA_DIR || path.join(root, '.worktree-desk');
  return {
    root, dataDir, nodePath: path.join(root, 'runtime', 'node'),
    serverEntry: path.join(root, 'dist-server', 'server', 'index.js'),
    startupTimeout: 20000, lockTimeout: 30000,
    env: {}, ...overrides,
    recordPath: path.join(dataDir, 'instance.json'),
    lockPath: path.join(dataDir, 'startup.lock'),
    logPath: path.join(dataDir, 'server.log'),
  };
}

async function readJSON(filename) {
  try { return JSON.parse(await readFile(filename, 'utf8')); }
  catch { return null; }
}

async function ensureDataDir(config) {
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
}

export async function activeInstance(config) {
  const record = await readJSON(config.recordPath);
  if (!record || !Number.isInteger(record.port) || record.port < 1024 || record.port > 65535
      || !Number.isInteger(record.pid) || record.pid <= 0
      || typeof record.instanceId !== 'string' || record.instanceId.length < 20
      || typeof record.version !== 'string') return null;
  try {
    const response = await fetch(`http://127.0.0.1:${record.port}/health`, {
      redirect: 'error', signal: AbortSignal.timeout(1200),
    });
    if (!response.ok) return null;
    const health = await response.json();
    return health.app === 'worktree-desk' && health.instanceId === record.instanceId
      && health.version === record.version ? record : null;
  } catch { return null; }
}

function processExists(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

async function withStartupLock(config, action) {
  await ensureDataDir(config);
  const nonce = randomUUID();
  const ownerName = `owner-${nonce}.json`;
  const ownerPath = path.join(config.lockPath, ownerName);
  const deadline = Date.now() + config.lockTimeout;
  async function releaseOwnedLock() {
    const owner = await readJSON(ownerPath);
    if (owner?.nonce !== nonce || owner.pid !== process.pid) return;
    try {
      await unlink(ownerPath);
      await rmdir(config.lockPath);
    } catch (error) {
      // Only remove our nonce; an absent or newly occupied directory is safe.
      if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  }
  while (true) {
    try {
      await mkdir(config.lockPath, { mode: 0o700 });
      await writeFile(ownerPath, JSON.stringify({ pid: process.pid, nonce }), { mode: 0o600, flag: 'wx' });
      const published = await readdir(config.lockPath);
      if (published.length === 1 && published[0] === ownerName) break;
      // A delayed cleaner may have removed our empty directory, after which
      // another contender recreated it. Do not act with competing markers.
      await releaseOwnedLock();
    } catch (error) {
      if (error.code === 'ENOENT') {
        // mkdir and publishing the owner are separate filesystem operations.
        // Retry a removed directory; no action has run without a valid marker.
        await releaseOwnedLock();
      } else if (error.code !== 'EEXIST') throw error;
      else {
      const names = await readdir(config.lockPath).catch(() => []);
      const oldName = names.length === 1 && /^owner-[a-f0-9-]{36}\.json$/.test(names[0]) ? names[0] : null;
      const oldPath = oldName ? path.join(config.lockPath, oldName) : null;
      const owner = oldPath ? await readJSON(oldPath) : null;
      // An exact nonce filename prevents a delayed stale cleaner from deleting a new owner's lock.
      // Empty or unrecognized locks are left alone: they may belong to a process still starting.
      if (oldPath && owner && oldName === `owner-${owner.nonce}.json`
          && Number.isInteger(owner.pid) && owner.pid > 0 && !processExists(owner.pid)) {
        try {
          await unlink(oldPath);
          await rmdir(config.lockPath);
        } catch (cleanupError) {
          if (!['ENOENT', 'ENOTEMPTY'].includes(cleanupError.code)) throw cleanupError;
        }
      }
      }
    }
    if (Date.now() > deadline) throw new Error('另一次启动或退出仍在进行，请稍后重试。');
    await delay(150);
  }
  try { return await action(); }
  finally { await releaseOwnedLock(); }
}

export async function start(config = configuration()) {
  return withStartupLock(config, async () => {
    const existing = await activeInstance(config);
    if (existing) return { record: existing, reused: true };
    await access(config.nodePath, constants.X_OK).catch(() => { throw new Error('本地运行环境缺失。请在源码目录重新生成启动器。'); });
    await access(config.serverEntry, constants.R_OK).catch(() => { throw new Error('程序构建文件缺失。请在源码目录重新构建。'); });
    const instanceId = randomUUID();
    const log = await open(config.logPath, 'a', 0o600);
    let child;
    let launchError;
    try {
      child = spawn(config.nodePath, [config.serverEntry], {
        cwd: config.root,
        env: { ...process.env, ...config.env, WORKTREE_DESK_DATA_DIR: config.dataDir, WORKTREE_DESK_INSTANCE_ID: instanceId },
        detached: true, stdio: ['ignore', log.fd, log.fd],
      });
      child.on('error', error => { launchError = error; });
      child.unref();
    } finally { await log.close(); }
    const deadline = Date.now() + config.startupTimeout;
    while (Date.now() < deadline) {
      if (launchError || (child.exitCode !== null && child.exitCode !== undefined)) {
        throw new Error('本地服务未能启动。请查看日志中的原因。');
      }
      const record = await activeInstance(config);
      if (record && record.instanceId === instanceId && record.pid === child.pid) return { record, reused: false };
      await delay(150);
    }
    // A timeout never authorizes terminating a PID that might belong to another program.
    throw new Error('等待本地服务就绪超时。程序未停止任何其他应用，请查看日志后重试。');
  });
}

export async function quit(config = configuration()) {
  return withStartupLock(config, async () => {
    const record = await activeInstance(config);
    if (!record) return { stopped: false };
    const origin = `http://127.0.0.1:${record.port}`;
    const sessionResponse = await fetch(`${origin}/api/session`, {
      redirect: 'error', signal: AbortSignal.timeout(1200), headers: { 'Origin': origin },
    });
    if (!sessionResponse.ok) throw new Error('无法验证本程序的退出会话。');
    const session = await sessionResponse.json();
    if (typeof session.token !== 'string' || session.token.length < 20
        || (await activeInstance(config))?.instanceId !== record.instanceId) {
      throw new Error('运行实例已变化，请刷新页面后重试退出。');
    }
    const response = await fetch(`${origin}/api/quit`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'X-Desk-Token': session.token, 'Origin': origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ instanceId: record.instanceId }),
    });
    if (!response.ok) throw new Error('本程序拒绝退出请求，可能仍有操作正在进行。请在页面中重试。');
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const current = await activeInstance(config);
      if (!current || current.instanceId !== record.instanceId) return { stopped: true };
      await delay(150);
    }
    throw new Error('退出尚未完成。请查看页面及日志；没有强制终止任何进程。');
  });
}

export function browserURL(record) {
  return `http://127.0.0.1:${record.port}/`;
}

async function main() {
  const [command = 'start', option] = process.argv.slice(2);
  const config = configuration();
  if (process.argv.length > 4 || (option && option !== '--no-open') || !['start', 'quit', 'status'].includes(command)) {
    throw new Error('支持的操作：start、start --no-open、quit、status。');
  }
  if (command === 'quit') {
    const result = await quit(config);
    process.stdout.write(result.stopped ? 'Worktree Desk 已安全退出。\n' : '未发现经过验证的 Worktree Desk 实例；没有停止其他服务。\n');
  } else if (command === 'status') {
    const record = await activeInstance(config);
    process.stdout.write(record ? `Worktree Desk 正在本机端口 ${record.port} 运行。\n` : 'Worktree Desk 未运行。\n');
  } else {
    const { record, reused } = await start(config);
    if (option !== '--no-open') {
      await new Promise((resolve, reject) => {
        const opener = spawn('/usr/bin/open', [browserURL(record)], { stdio: 'ignore' });
        opener.once('error', reject);
        opener.once('exit', code => code === 0 ? resolve() : reject(new Error('无法打开默认浏览器。')));
      });
    }
    process.stdout.write(`Worktree Desk ${reused ? '已在运行' : '已启动'}，本机端口 ${record.port}。\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(`${error.message}\n日志位置：${configuration().logPath}\n`);
    process.exitCode = 1;
  });
}

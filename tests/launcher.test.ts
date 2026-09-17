import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { activeInstance, browserURL, configuration, quit, start } from '../scripts/launcher.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const silentListen = (server: ReturnType<typeof createServer>) => new Promise<number>((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (!address || typeof address === 'string') reject(new Error('测试端口无效'));
    else resolve(address.port);
  });
});
const close = (server: ReturnType<typeof createServer>) => new Promise<void>(resolve => server.close(() => resolve()));

test('启动入口区分其他服务；并发重复启动复用实例；退出只停止已验证实例', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), '工作树 启动 & 特殊-$-'));
  const foreignId = randomUUID();
  let foreignPosts = 0;
  const foreign = createServer((req, res) => {
    if (req.method === 'POST') foreignPosts++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ app: 'worktree-desk', instanceId: foreignId, version: '1.0.0' }));
  });
  const port = await silentListen(foreign);
  const config = configuration({ root, dataDir,
    env: { WORKTREE_DESK_INITIAL_REPO: '', WORKTREE_DESK_PORT: String(port), WORKTREE_DESK_PORT_RANGE: '10' } });
  try {
    await writeFile(config.recordPath, JSON.stringify({ pid: process.pid, port, version: '1.0.0', instanceId: randomUUID() }));
    assert.equal(await activeInstance(config), null, '同名服务但实例 ID 不匹配不得信任');
    assert.deepEqual(await quit(config), { stopped: false });
    assert.equal(foreignPosts, 0, '不向其他服务发送退出请求');

    const staleNonce = randomUUID();
    await mkdir(config.lockPath);
    await writeFile(path.join(config.lockPath, `owner-${staleNonce}.json`), JSON.stringify({ pid: 999999999, nonce: staleNonce }));
    const results = await Promise.all(Array.from({ length: 6 }, () => start(config)));
    assert.equal(new Set(results.map(result => result.record.instanceId)).size, 1);
    assert.equal(new Set(results.map(result => result.record.pid)).size, 1);
    assert.equal(results.filter(result => !result.reused).length, 1);
    const instance = results[0].record;
    assert.notEqual(instance.port, port, '冲突端口应安全避让');
    assert.ok(instance.port > port && instance.port < port + 10);
    assert.equal((await activeInstance(config))?.pid, instance.pid);
    assert.equal(browserURL(instance), `http://127.0.0.1:${instance.port}/`);
    assert.equal(Object.hasOwn(JSON.parse(await readFile(config.recordPath, 'utf8')), 'token'), false, '会话凭据不落盘');

    assert.deepEqual(await quit(config), { stopped: true });
    assert.equal(await activeInstance(config), null);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`).then(response => response.json())).instanceId, foreignId);
    assert.equal(foreignPosts, 0, '其他服务在退出后仍可用');
    assert.deepEqual(await quit(config), { stopped: false }, '重复退出无副作用');
  } finally {
    await quit(config).catch(() => {});
    await close(foreign);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('仍活动的启动锁不被清除', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'worktree-desk-active-lock-'));
  const config = configuration({ root, dataDir, nodePath: process.execPath, lockTimeout: 100 });
  try {
    await mkdir(config.lockPath);
    const nonce = randomUUID();
    const owner = path.join(config.lockPath, `owner-${nonce}.json`);
    await writeFile(owner, JSON.stringify({ pid: process.pid, nonce }));
    await assert.rejects(start(config), /启动或退出仍在进行/);
    assert.equal(JSON.parse(await readFile(owner, 'utf8')).pid, process.pid);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test('发布锁标记前目录被移除时重试，不会提前执行启动动作', async context => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'worktree-desk-lock-publish-'));
  const config = configuration({ root, dataDir, nodePath: path.join(dataDir, 'missing-runtime'), lockTimeout: 1000 });
  const originalWrite = fsPromises.writeFile;
  let publications = 0;
  const mockedWrite = context.mock.method(fsPromises, 'writeFile', async (filename: Parameters<typeof writeFile>[0], ...args: any[]) => {
    if (typeof filename === 'string' && path.dirname(filename) === config.lockPath) {
      publications++;
      if (publications === 1) await rm(config.lockPath, { recursive: true });
    }
    return (originalWrite as any)(filename, ...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(start(config), /运行环境缺失/, '应重建锁并进入启动动作，而不是抛出 ENOENT');
    assert.equal(publications, 2, '丢失目录后恰好重新发布一次锁标记');
    await assert.rejects(readdir(config.lockPath), /ENOENT/);
  } finally {
    mockedWrite.mock.restore();
    syncBuiltinESMExports();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('释放启动锁遇到其他标记时保留它，且不覆盖已成功的启动结果', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'worktree-desk-lock-release-'));
  const config = configuration({ root, dataDir });
  const instanceId = randomUUID();
  const anotherNonce = randomUUID();
  const anotherOwner = path.join(config.lockPath, `owner-${anotherNonce}.json`);
  const preserved = JSON.stringify({ pid: process.pid, nonce: anotherNonce });
  // Insert a second marker after acquisition, immediately before start() is
  // ready to return. This deterministically exercises ENOTEMPTY in cleanup.
  const existing = createServer((_req, res) => {
    void writeFile(anotherOwner, preserved).then(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ app: 'worktree-desk', version: '1.0.0', instanceId }));
    }, error => { res.writeHead(500); res.end(String(error)); });
  });
  const port = await silentListen(existing);
  try {
    const record = { pid: process.pid, port, version: '1.0.0', instanceId };
    await writeFile(config.recordPath, JSON.stringify(record));
    assert.deepEqual(await start(config), { record, reused: true });
    assert.deepEqual(await readdir(config.lockPath), [`owner-${anotherNonce}.json`]);
    assert.equal(await readFile(anotherOwner, 'utf8'), preserved);
  } finally {
    await close(existing);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('所有候选端口被占用时报告失败并保留其他服务', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'worktree-desk-ports-'));
  const foreign = createServer((_req, res) => res.end('still alive'));
  const port = await silentListen(foreign);
  const config = configuration({ root, dataDir, nodePath: process.execPath, startupTimeout: 5000,
    env: { WORKTREE_DESK_INITIAL_REPO: '', WORKTREE_DESK_PORT: String(port), WORKTREE_DESK_PORT_RANGE: '1' } });
  try {
    await assert.rejects(start(config), /服务未能启动|就绪超时/);
    assert.equal(await activeInstance(config), null);
    assert.match(await readFile(config.logPath, 'utf8'), /端口均被占用/);
    assert.equal(await fetch(`http://127.0.0.1:${port}/`).then(response => response.text()), 'still alive');
  } finally {
    await close(foreign);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('失效启动锁可恢复；运行环境缺失给出明确错误并释放锁', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'worktree-desk-lock-'));
  const config = configuration({ root, dataDir, nodePath: path.join(dataDir, 'missing-runtime') });
  try {
    await mkdir(config.lockPath);
    const nonce = randomUUID();
    await writeFile(path.join(config.lockPath, `owner-${nonce}.json`), JSON.stringify({ pid: 999999999, nonce }));
    await assert.rejects(start(config), /运行环境缺失/);
    await assert.rejects(readdir(config.lockPath), /ENOENT/);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

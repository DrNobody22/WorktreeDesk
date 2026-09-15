import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createApp } from './app.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dataDir = path.resolve(process.env.WORKTREE_DESK_DATA_DIR || path.join(root, '.worktree-desk'));
const lock = path.join(dataDir, 'server.lock');
const instanceId = process.env.WORKTREE_DESK_INSTANCE_ID || randomUUID();
if (!/^[a-zA-Z0-9-]{20,100}$/.test(instanceId)) throw new Error('实例标识无效');
const ownerName = `owner-${instanceId}.json`;
let ownsLock = false;
let closing = false;
async function clean() {
  if (!ownsLock) return;
  try { const value = JSON.parse(await fs.readFile(path.join(dataDir, 'instance.json'), 'utf8')); if (value.instanceId === instanceId) await fs.unlink(path.join(dataDir, 'instance.json')); } catch {}
  try { const owner = JSON.parse(await fs.readFile(path.join(lock, ownerName), 'utf8')); if(owner.instanceId === instanceId) { await fs.unlink(path.join(lock, ownerName)); await fs.rmdir(lock); } } catch {}
  ownsLock = false;
}
async function claim() {
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  for(let attempt = 0; attempt < 4; attempt++) {
    try { await fs.mkdir(lock, { mode: 0o700 }); ownsLock = true; await fs.writeFile(path.join(lock, ownerName), JSON.stringify({ pid: process.pid, instanceId }), { mode: 0o600 }); return; }
    catch(e: any) {
      if(e.code !== 'EEXIST') throw e;
      let old: {pid:number}; let previousOwner: string;
      try {
        const names = (await fs.readdir(lock)).filter(name => /^owner-[a-zA-Z0-9-]{20,100}\.json$/.test(name));
        if (names.length !== 1) throw new Error('Unknown owner');
        previousOwner = names[0];
        old = JSON.parse(await fs.readFile(path.join(lock, previousOwner), 'utf8'));
      } catch { throw new Error('另一个实例正在启动，或启动锁无法确认。请稍后重试；未停止任何其他程序。'); }
      if (!Number.isInteger(old.pid) || old.pid <= 0) throw new Error('启动锁格式无效，请查看日志。');
      try { process.kill(old.pid, 0); throw new Error('Worktree Desk 已运行，请双击应用入口打开。'); }
      catch(e: any) { if(e.code !== 'ESRCH') throw e; }
      // Only reclaim this application's own lock after proving its recorded process is gone.
      try { await fs.unlink(path.join(lock, previousOwner)); await fs.rmdir(lock); }
      catch (e: any) { if (!['ENOENT', 'ENOTEMPTY'].includes(e.code)) throw e; }
    }
  }
  throw new Error('无法取得启动锁');
}
try {
  await claim();
  const app = await createApp({ dataDir, staticDir: path.join(root, 'dist'), instanceId,
    initialRepo: process.env.WORKTREE_DESK_INITIAL_REPO === undefined ? '/Users/louis/Documents/AIIOT' : process.env.WORKTREE_DESK_INITIAL_REPO || null,
    onQuit: async () => { await clean(); process.exit(0); }
  });
  const base = Number(process.env.WORKTREE_DESK_PORT || 43127);
  const range = Number(process.env.WORKTREE_DESK_PORT_RANGE || 21);
  if(!Number.isInteger(base) || base < 1024 || base > 65535 || !Number.isInteger(range) || range < 1 || range > 100 || base+range-1 > 65535) throw new Error('本地端口设置无效');
  let port = 0;
  for(let candidate = base; candidate < base + range; candidate++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => { app.server.off('listening', onListen); reject(error); };
        const onListen = () => { app.server.off('error', onError); resolve(); };
        app.server.once('error', onError); app.server.once('listening', onListen); app.server.listen(candidate, '127.0.0.1');
      }); port = candidate; break;
    } catch(e: any) { if(e.code !== 'EADDRINUSE') throw e; }
  }
  if(!port) throw new Error('可用端口均被占用；未停止其他程序。请退出本程序其他实例或稍后重试。');
  const instance = { pid: process.pid, port, instanceId, version: '1.0.0', startedAt: new Date().toISOString() };
  const temporary = path.join(dataDir, `instance-${instanceId}.tmp`);
  await fs.writeFile(temporary, JSON.stringify(instance), { mode: 0o600 }); await fs.rename(temporary, path.join(dataDir, 'instance.json'));
  console.log(`Worktree Desk ready at http://127.0.0.1:${port}/`);
  for(const signal of ['SIGTERM','SIGINT'] as const) process.on(signal, () => {
    if(closing) return; closing = true;
    app.server.close(() => { void clean().then(() => process.exit(0)); }); app.server.closeIdleConnections();
  });
} catch(e: any) { console.error(`${new Date().toISOString()} 启动失败：${e.message}`); await clean(); process.exitCode = 1; }

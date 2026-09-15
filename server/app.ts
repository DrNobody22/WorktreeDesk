import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, timingSafeEqual, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { ActionInput, Layout, Preview, Repo } from '../shared.js';
import { discoverRepo, snapshot, diff, prepare, execute } from './git.js';
import { Store } from './store.js';
import { migrateAppearance } from '../appearance.js';

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
function fail(message: string, status = 400): never { throw new HttpError(status, message); }
function record(v: unknown): Record<string, unknown> { if (!v || typeof v !== 'object' || Array.isArray(v)) fail('请求格式无效'); return v as Record<string, unknown>; }
function string(v: unknown, name: string, max = 4096): string { if (typeof v !== 'string' || !v.length || v.length > max || v.includes('\0')) fail(`${name}无效`); return v; }
function actionInput(value: unknown): ActionInput {
  const v = record(value); const action = string(v.action, '操作');
  if (!['create', 'stage', 'commit', 'merge', 'remove'].includes(action)) fail('不支持的操作');
  const result: ActionInput = { action: action as ActionInput['action'], repoId: string(v.repoId, '仓库', 100) };
  for (const key of ['worktreeId', 'sourceId', 'targetId', 'start', 'branch', 'path', 'message'] as const) if (v[key] !== undefined) result[key] = string(v[key], key, key === 'message' ? 20000 : 4096);
  if (v.files !== undefined) { if (!Array.isArray(v.files) || v.files.length > 2000 || !v.files.length) fail('请选择文件（最多 2000 个）'); result.files = v.files.map(f => string(f, '文件路径')); }
  if (v.identity !== undefined) { const id = record(v.identity); result.identity = { name: string(id.name, '姓名', 200), email: string(id.email, '邮箱', 320) }; }
  return result;
}
function validLayout(value: unknown): Layout {
  const v = record(value); const positions = record(v.positions); const names = record(v.names);
  if (Object.keys(positions).length > 1000 || Object.keys(names).length > 1000) fail('布局过大');
  const result: Layout = { positions: {}, names: {} };
  for (const [id, p] of Object.entries(positions)) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) fail('节点标识无效');
    const r = record(p); if (typeof r.x !== 'number' || typeof r.y !== 'number' || !Number.isFinite(r.x) || !Number.isFinite(r.y) || Math.abs(r.x) > 1e6 || Math.abs(r.y) > 1e6) fail('节点位置无效');
    result.positions[id] = { x: r.x, y: r.y };
  }
  for (const [id, name] of Object.entries(names)) { if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) fail('节点标识无效'); result.names[id] = string(name, '显示名称', 100); }
  if (v.viewport !== undefined) { const p = record(v.viewport); if (typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.zoom !== 'number' || ![p.x,p.y,p.zoom].every(Number.isFinite) || Math.abs(p.x)>1e6 || Math.abs(p.y)>1e6 || p.zoom < 0.05 || p.zoom > 10) fail('视图位置无效'); result.viewport = { x: p.x, y: p.y, zoom: p.zoom }; }
  return result;
}
interface Audit { time: string; action: string; repoId: string; ok: boolean; exitCode: number; message: string; }
export interface AppOptions { dataDir: string; staticDir: string; instanceId: string; initialRepo?: string | null; onQuit?: () => Promise<void> | void; }
export async function createApp(options: AppOptions) {
  const store = new Store(options.dataDir); await store.init();
  let initError: string | undefined;
  if (!store.loaded && options.initialRepo) {
    try {
      const discovered = await discoverRepo(options.initialRepo);
      const repo: Repo = { ...discovered, id: randomUUID(), managed: false, base: null };
      const snap = await snapshot(repo, []); repo.base = snap.branches.includes('main') ? 'main' : null;
      await store.bindRepo(repo); store.state.repos.push(repo); await store.save();
    } catch (e: any) { initError = e.message; }
  }
  const session = randomBytes(32).toString('hex');
  const previews = new Map<string, { input: ActionInput; fingerprint: string; expires: number }>();
  const queues = new Map<string, Promise<unknown>>(); let pending = 0; let quitting = false;
  const audit: Audit[] = [];
  try { const lines = (await fs.readFile(path.join(options.dataDir, 'operations.jsonl'), 'utf8')).trim().split('\n').slice(-100); for (const line of lines) if(line) audit.push(JSON.parse(line)); } catch {}
  async function log(action: string, repoId: string, ok: boolean, exitCode: number) {
    const entry = { time: new Date().toISOString(), action, repoId, ok, exitCode, message: ok ? '操作完成；请刷新查看实际结果' : '操作未完成；未自动重试，请检查当前状态' };
    audit.push(entry); if (audit.length > 100) audit.shift();
    const logPath = path.join(options.dataDir, 'operations.jsonl');
    try { const st = await fs.stat(logPath); if (st.size > 2e6) await fs.rename(logPath, logPath + '.previous'); } catch {}
    await fs.appendFile(logPath, JSON.stringify(entry) + '\n', { mode: 0o600 });
  }
  function repoFor(id: string) { const repo = store.state.repos.find(r => r.id === id); if (!repo) fail('仓库未添加或已从列表移除', 404); return repo; }
  async function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (quitting) fail('程序正在退出', 503);
    if (pending >= 24) fail('请求较多，请等待当前操作完成', 429);
    const before = queues.get(key) || Promise.resolve(); pending++;
    const next = before.catch(() => {}).then(() => { if (quitting) fail('程序正在退出', 503); return fn(); }); queues.set(key, next);
    try { return await next; } finally { pending--; if (queues.get(key) === next) queues.delete(key); }
  }
  async function verify(repo: Repo) {
    await store.verifyRepo(repo);
    const actual = await discoverRepo(repo.path);
    if (actual.path !== repo.path || actual.commonDir !== repo.commonDir) fail('仓库实际位置或归属已变化，请重新添加', 409);
  }
  const json = (res: http.ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
  async function body(req: http.IncomingMessage) {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail('仅接受 JSON 请求', 415);
    let size = 0; const chunks: Buffer[] = [];
    for await (const chunk of req) { size += chunk.length; if (size > 131072) fail('请求内容过大', 413); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('JSON 格式无效'); }
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const address = server.address(); const port = typeof address === 'object' && address ? address.port : 0;
    const host = `127.0.0.1:${port}`; const origin = `http://${host}`;
    try {
      if (req.headers.host !== host) fail('Host 校验失败；请从启动入口打开', 403);
      if (req.headers.origin && req.headers.origin !== origin) fail('来源校验失败', 403);
      if (req.headers['sec-fetch-site'] === 'cross-site') fail('拒绝跨站请求', 403);
      const u = new URL(req.url || '/', origin); const route = u.pathname;
      if (req.method === 'GET' && route === '/health') return json(res, 200, { app: 'worktree-desk', version: '1.0.0', instanceId: options.instanceId });
      if (req.method === 'GET' && route === '/api/session') return json(res, 200, { token: session });
      if (route.startsWith('/api/')) {
        const token = req.headers['x-desk-token'];
        if (typeof token !== 'string' || token.length !== session.length || !timingSafeEqual(Buffer.from(token), Buffer.from(session))) fail('本地会话失效，请重新打开页面', 401);
        if (req.method !== 'GET' && req.headers.origin !== origin) fail('写请求缺少有效本地来源', 403);
        if (quitting) fail('程序正在退出', 503);
        if (route === '/api/appearance' && req.method === 'GET') return json(res, 200, store.state.appearance);
        if (route === '/api/appearance' && req.method === 'PUT') {
          const appearance = await body(req);
          migrateAppearance(appearance, store.state.appearance.chromeBackground);
          return json(res, 200, await serial('appearance', async () => {
            try { return await store.setAppearance(appearance); }
            catch { fail('外观设置未能保存，已保留原设置。请检查本程序设置目录的可用空间和写入权限后重试。', 500); }
          }));
        }
        if (route === '/api/repos' && req.method === 'GET') return json(res, 200, { repos: store.state.repos, ...(initError ? { warning: initError } : {}) });
        if (route === '/api/logs' && req.method === 'GET') return json(res, 200, { entries: audit.slice().reverse() });
        if (route === '/api/repos' && req.method === 'POST') {
          const v = record(await body(req)); const requested = string(v.path, '仓库目录');
          return json(res, 200, await serial('registry', async () => {
            const discovered = await discoverRepo(requested);
            const existing = store.state.repos.find(r => r.commonDir === discovered.commonDir);
            if (existing) return { repo: existing };
            const repo: Repo = { ...discovered, id: randomUUID(), managed: false, base: null };
            const snap = await snapshot(repo, []); repo.base = snap.branches.includes('main') ? 'main' : null;
            await store.bindRepo(repo); store.state.repos.push(repo); await store.save(); return { repo };
          }));
        }
        const match = route.match(/^\/api\/repos\/([a-zA-Z0-9-]+)(?:\/(snapshot|layout|diff))?$/);
        if (match) {
          const repo = repoFor(match[1]); const sub = match[2];
          if (!sub && req.method === 'DELETE') return json(res, 200, await serial(repo.commonDir, async () => {
            store.state.repos = store.state.repos.filter(r => r.id !== repo.id); delete store.state.layouts[repo.id];
            // Retain provenance receipts so re-adding the same repository never needs to infer ownership.
            await store.save(); return { ok: true, message: '已从列表取消显示，磁盘文件未删除' };
          }));
          if (!sub && req.method === 'PATCH') {
            const v = record(await body(req));
            return json(res, 200, await serial(repo.commonDir, async () => {
              const current = repoFor(repo.id); await verify(current);
              if (v.managed !== undefined && typeof v.managed !== 'boolean') fail('管理权限无效');
              if (v.base !== undefined) {
                if (v.base !== null && typeof v.base !== 'string') fail('基准分支无效');
                const snap = await snapshot(current, await store.owned(current.id));
                if (v.base !== null && !snap.branches.includes(v.base as string)) fail('基准分支不存在'); current.base = v.base as string | null;
              }
              if (typeof v.managed === 'boolean') current.managed = v.managed;
              for (const [key, preview] of previews) if (preview.input.repoId === current.id) previews.delete(key);
              await store.save(); return { repo: current };
            }));
          }
          if (sub === 'snapshot' && req.method === 'GET') { await verify(repo); return json(res, 200, await snapshot(repo, await store.owned(repo.id))); }
          if (sub === 'layout' && req.method === 'GET') return json(res, 200, store.state.layouts[repo.id] || { positions: {}, names: {} });
          if (sub === 'layout' && req.method === 'PUT') { const layout = validLayout(await body(req)); store.state.layouts[repo.id] = layout; await store.save(); return json(res, 200, layout); }
          if (sub === 'diff' && req.method === 'GET') { await verify(repo); return json(res, 200, await diff(repo, string(u.searchParams.get('worktreeId'), '工作树'), string(u.searchParams.get('path'), '文件路径'), u.searchParams.get('staged') === 'true', u.searchParams.get('allowSensitive') === 'true')); }
        }
        if (route === '/api/preview' && req.method === 'POST') {
          const input = actionInput(await body(req)); const repo = repoFor(input.repoId);
          return json(res, 200, await serial(repo.commonDir, async () => {
            const current = repoFor(repo.id); if (!current.managed) fail('此仓库为只读，请先在界面明确启用管理权限', 403); await verify(current);
            const prepared = await prepare(current, input, await store.owned(current.id));
            const now = Date.now(); for (const [key, p] of previews) if (p.expires < now) previews.delete(key);
            if (previews.size >= 100) fail('待确认操作过多，请稍后重试', 429);
            const token = randomBytes(32).toString('hex'); const expires = now + 5 * 60000;
            previews.set(token, { input, fingerprint: prepared.fingerprint, expires });
            const result: Preview = { ...prepared.preview, token, expiresAt: new Date(expires).toISOString() }; return result;
          }));
        }
        if (route === '/api/execute' && req.method === 'POST') {
          const v = record(await body(req)); const token = string(v.token, '确认凭据', 100); const p = previews.get(token);
          if (!p || p.expires < Date.now()) { previews.delete(token); fail('确认已使用或过期，请重新预览', 409); }
          previews.delete(token); const repo = repoFor(p.input.repoId);
          return json(res, 200, await serial(repo.commonDir, async () => {
            let result;
            try {
              if (p.expires < Date.now()) fail('确认在等待执行期间已过期，请重新预览', 409);
              const current = repoFor(repo.id); if (!current.managed) fail('管理权限已关闭', 403); await verify(current);
              result = await execute(current, p.input, await store.owned(current.id), p.fingerprint);
            } catch (e: any) {
              await log(p.input.action, repo.id, false, Number.isInteger(e.exitCode) ? e.exitCode : -1).catch(() => {});
              throw e;
            }
            const warnings: string[] = [];
            if (result.ok && p.input.action === 'create' && p.input.path) {
              try { await store.recordCreated(repo.id, p.input.path); }
              catch { warnings.push('Git 已创建工作树，但本工具的来源记录保存失败。请勿重复创建；刷新后该目录可能显示为外部/未知并禁止移除。'); }
            }
            try { await log(p.input.action, repo.id, result.ok, result.exitCode); }
            catch { warnings.push('操作结果未能写入日志文件，请检查本工具目录的写入权限。Git 返回结果如上，请勿重复执行。'); }
            return { ...result, message: [result.message, ...warnings].join('\n'), warning: warnings.length > 0 };
          }));
        }
        if (route === '/api/open' && req.method === 'POST') {
          const v = record(await body(req)); const repo = repoFor(string(v.repoId, '仓库')); await verify(repo);
          const snap = await snapshot(repo, await store.owned(repo.id)); const wt = snap.worktrees.find(w => w.id === v.worktreeId);
          if (!wt || wt.missing || wt.error) fail('无法确认目录归属或目录不存在');
          await new Promise<void>((resolve, reject) => { const child = spawn('/usr/bin/open', ['-R', path.join(wt.path, '.git')], { stdio: 'ignore', timeout: 10000 }); child.on('error', reject); child.on('exit', c => c === 0 ? resolve() : reject(new Error('无法打开 Finder'))); });
          return json(res, 200, { ok: true });
        }
        if (route === '/api/quit' && req.method === 'POST') {
          const quitBody = record(await body(req)); if (quitBody.instanceId !== undefined && quitBody.instanceId !== options.instanceId) fail('程序实例已变化，请重新打开', 409); if (pending) fail('仍有操作正在执行，请等待完成后退出', 409);
          quitting = true; json(res, 200, { ok: true });
          setTimeout(() => { server.close(() => { void options.onQuit?.(); }); server.closeIdleConnections(); }, 100); return;
        }
        fail('接口不存在', 404);
      }
      if (req.method !== 'GET') fail('方法不支持', 405);
      const decoded = decodeURIComponent(route); if (decoded.includes('\0') || decoded.includes('\\')) fail('路径无效');
      const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\//, '');
      const dest = path.resolve(options.staticDir, relative);
      if (!dest.startsWith(path.resolve(options.staticDir) + path.sep)) fail('路径无效', 403);
      let stat; try { stat = await fs.stat(dest); } catch { fail('文件不存在', 404); }
      if (!stat.isFile() || stat.size > 10e6) fail('文件不可读取', 404);
      const actual = await fs.realpath(dest); if (!actual.startsWith(path.resolve(options.staticDir) + path.sep)) fail('路径无效', 403);
      const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
      res.writeHead(200, { 'Content-Type': mime[path.extname(dest)] || 'application/octet-stream' }); res.end(await fs.readFile(dest));
    } catch (e: any) {
      if (!res.headersSent) json(res, e instanceof HttpError ? e.status : (e.status || 400), { error: String(e.message || '操作失败，请刷新后检查状态').slice(0, 12000) }); else res.end();
    }
  });
  server.requestTimeout = 30000; server.headersTimeout = 10000; server.keepAliveTimeout = 3000;
  return { server, store, session };
}

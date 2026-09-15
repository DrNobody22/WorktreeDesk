import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Repo, Layout } from '../shared.js';
import { DEFAULT_APPEARANCE, migrateAppearance, type Appearance } from '../appearance.js';

interface Receipt { path: string; dev: number; ino: number; marker: string; }
interface RepoIdentity { path: string; commonDir: string; rootDev: number; rootIno: number; commonDev: number; commonIno: number; }
interface State { version: 1; repos: Repo[]; layouts: Record<string, Layout>; owned: Record<string, Receipt[]>; identities: Record<string, RepoIdentity>; appearance: Appearance; }
const plain = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 4096): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');
const location = (value: unknown): value is string => text(value) && path.isAbsolute(value) && path.resolve(value) === value && !/[\r\n]/.test(value);
const identifier = (value: unknown): value is string => text(value, 100) && /^[a-zA-Z0-9-]+$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const safeKey = (key: string) => !['__proto__', 'constructor', 'prototype'].includes(key);
const ownershipKey = (commonDir: string) => `common:${commonDir}`;
function validIdentity(value: unknown): value is RepoIdentity {
  return plain(value) && location(value.path) && location(value.commonDir) && [value.rootDev, value.rootIno, value.commonDev, value.commonIno].every(integer);
}
function validReceipt(value: unknown): value is Receipt {
  return plain(value) && location(value.path) && integer(value.dev) && integer(value.ino) && typeof value.marker === 'string' && /^[0-9a-f]{64}$/.test(value.marker);
}
function sameReceipt(a: Receipt, b: Receipt) { return a.path === b.path && a.dev === b.dev && a.ino === b.ino && a.marker === b.marker; }
function sameIdentity(a: RepoIdentity, b: RepoIdentity) {
  return a.path === b.path && a.commonDir === b.commonDir && a.rootDev === b.rootDev && a.rootIno === b.rootIno && a.commonDev === b.commonDev && a.commonIno === b.commonIno;
}
function parseState(value: unknown): State {
  if (!plain(value) || value.version !== 1 || !Array.isArray(value.repos) || value.repos.length > 1000 || !plain(value.layouts) || !plain(value.owned) || (value.identities !== undefined && !plain(value.identities))) throw new Error('设置文件格式不受支持');
  const repos: Repo[] = []; const ids = new Set<string>(); const commons = new Set<string>();
  for (const repo of value.repos) {
    if (!plain(repo) || !identifier(repo.id) || !location(repo.path) || !location(repo.commonDir) || !text(repo.name, 300) || typeof repo.managed !== 'boolean' || !(repo.base === null || text(repo.base, 300)) || ids.has(repo.id) || commons.has(repo.commonDir)) throw new Error('仓库设置格式无效');
    repos.push({ id: repo.id, path: repo.path, commonDir: repo.commonDir, name: repo.name, managed: repo.managed, base: repo.base }); ids.add(repo.id); commons.add(repo.commonDir);
  }
  const layouts: Record<string, Layout> = {};
  for (const [id, layout] of Object.entries(value.layouts)) {
    if (!identifier(id) || !plain(layout) || !plain(layout.positions) || !plain(layout.names) || Object.keys(layout.positions).length > 1000 || Object.keys(layout.names).length > 1000) throw new Error('布局设置格式无效');
    const positions: Layout['positions'] = {}, names: Layout['names'] = {};
    for (const [key, position] of Object.entries(layout.positions)) {
      if (!safeKey(key) || !/^[a-zA-Z0-9_-]{1,100}$/.test(key) || !plain(position) || ![position.x, position.y].every(number => typeof number === 'number' && Number.isFinite(number) && Math.abs(number) <= 1e6)) throw new Error('节点位置设置无效');
      positions[key] = { x: position.x, y: position.y };
    }
    for (const [key, name] of Object.entries(layout.names)) {
      if (!safeKey(key) || !/^[a-zA-Z0-9_-]{1,100}$/.test(key) || !text(name, 100)) throw new Error('节点名称设置无效');
      names[key] = name;
    }
    const result: Layout = { positions, names };
    if (layout.viewport !== undefined) {
      const v = layout.viewport;
      if (!plain(v) || ![v.x, v.y, v.zoom].every(number => typeof number === 'number' && Number.isFinite(number)) || Math.abs(v.x) > 1e6 || Math.abs(v.y) > 1e6 || v.zoom < 0.05 || v.zoom > 10) throw new Error('视图设置无效');
      result.viewport = { x: v.x, y: v.y, zoom: v.zoom };
    }
    layouts[id] = result;
  }
  const owned: State['owned'] = {}, identities: State['identities'] = {};
  for (const [key, receipts] of Object.entries(value.owned)) {
    if (!safeKey(key) || !((key.startsWith('common:') && location(key.slice(7))) || identifier(key)) || !Array.isArray(receipts) || receipts.length > 10000 || !receipts.every(validReceipt)) throw new Error('工作树来源记录格式无效');
    owned[key] = receipts.map(receipt => ({ path: receipt.path, dev: receipt.dev, ino: receipt.ino, marker: receipt.marker }));
  }
  for (const [id, identity] of Object.entries(value.identities || {})) {
    if (!identifier(id) || !validIdentity(identity)) throw new Error('仓库身份记录格式无效');
    identities[id] = { path: identity.path, commonDir: identity.commonDir, rootDev: identity.rootDev, rootIno: identity.rootIno, commonDev: identity.commonDev, commonIno: identity.commonIno };
  }
  const appearance = value.appearance === undefined ? { ...DEFAULT_APPEARANCE } : migrateAppearance(value.appearance);
  return { version: 1, repos, layouts, owned, identities, appearance };
}
export class Store {
  state: State = { version: 1, repos: [], layouts: {}, owned: {}, identities: {}, appearance: { ...DEFAULT_APPEARANCE } };
  loaded = false;
  private saves: Promise<void> = Promise.resolve();
  constructor(readonly directory: string) {}
  async init() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    let appearanceMigrated = false;
    try {
      const settings = path.join(this.directory, 'settings.json');
      if ((await fs.stat(settings)).size > 8 * 1024 * 1024) throw new Error('设置文件过大');
      const value = JSON.parse(await fs.readFile(settings, 'utf8'));
      this.state = parseState(value);
      appearanceMigrated = plain(value.appearance) && !Object.hasOwn(value.appearance, 'chromeBackground');
      this.loaded = true;
    } catch (e: any) { if (e.code !== 'ENOENT') throw new Error('无法读取设置文件；为保护已有设置，启动已停止。请查看日志。'); else return; }
    let changed = appearanceMigrated;
    for (const repo of this.state.repos) {
      const expected = this.state.identities[repo.id];
      if (!expected) {
        // Legacy files never carry management permission across an unbound repository identity.
        if (repo.managed) repo.managed = false;
        try { await this.bindRepo(repo); } catch { /* Missing repositories remain visible and read-only. */ }
        changed = true;
      } else {
        try { if (!sameIdentity(expected, await this.identity(repo)) && repo.managed) { repo.managed = false; changed = true; } }
        catch { if (repo.managed) { repo.managed = false; changed = true; } }
      }
      const legacy = this.state.owned[repo.id];
      if (legacy) {
        const key = ownershipKey(repo.commonDir); const merged = [...(this.state.owned[key] || [])];
        for (const receipt of legacy) {
          try { if (sameReceipt(receipt, await this.receipt(receipt.path)) && !merged.some(old => old.path === receipt.path)) merged.push(receipt); } catch {}
        }
        this.state.owned[key] = merged; delete this.state.owned[repo.id]; changed = true;
      }
    }
    if (changed) await this.save();
  }
  save() {
    // Capture at execution time so an earlier appearance transaction cannot be
    // reverted by a normal save which was queued while it was writing.
    this.saves = this.saves.catch(() => {}).then(() => this.writeState(this.state));
    return this.saves;
  }
  private async writeState(state: State) {
    const data = JSON.stringify(state, null, 2);
    const dest = path.join(this.directory, 'settings.json');
    const temp = `${dest}.${randomUUID()}.tmp`;
    try { await fs.writeFile(temp, data, { mode: 0o600 }); await fs.rename(temp, dest); }
    catch (error) { await fs.rm(temp, { force: true }).catch(() => {}); throw error; }
  }
  async setAppearance(value: unknown): Promise<Appearance> {
    const validated = migrateAppearance(value);
    const legacy = !Object.hasOwn(value as object, 'chromeBackground');
    let appearance = validated;
    this.saves = this.saves.catch(() => {}).then(async () => {
      // Old pages cannot overwrite a field they never displayed. Resolve the
      // current bar color inside the queue, after any earlier appearance save.
      appearance = legacy ? { ...validated, chromeBackground: this.state.appearance.chromeBackground } : validated;
      await this.writeState({ ...this.state, appearance });
      // Publish only after atomic replacement succeeded, retaining concurrent
      // repository/layout mutations in the existing state object.
      this.state.appearance = appearance;
    });
    await this.saves;
    return { ...appearance };
  }
  private async identity(repo: Repo): Promise<RepoIdentity> {
    const [root, common] = await Promise.all([fs.realpath(repo.path), fs.realpath(repo.commonDir)]);
    if (root !== repo.path || common !== repo.commonDir) throw new Error('仓库实际路径已经变化');
    const [rootStat, commonStat] = await Promise.all([fs.stat(root), fs.stat(common)]);
    if (!rootStat.isDirectory() || !commonStat.isDirectory() || ![rootStat.dev, rootStat.ino, commonStat.dev, commonStat.ino].every(integer)) throw new Error('仓库目录身份无法确认');
    return { path: root, commonDir: common, rootDev: rootStat.dev, rootIno: rootStat.ino, commonDev: commonStat.dev, commonIno: commonStat.ino };
  }
  async bindRepo(repo: Repo) { this.state.identities[repo.id] = await this.identity(repo); }
  async verifyRepo(repo: Repo) {
    const expected = this.state.identities[repo.id];
    try { if (expected && sameIdentity(expected, await this.identity(repo))) return; } catch {}
    repo.managed = false;
    try { await this.save(); } catch { throw new Error('仓库目录或 Git 身份已改变，管理权限已在本次会话关闭；保存只读状态失败。请从列表移除后重新添加，并检查设置目录权限。'); }
    throw new Error('仓库目录或 Git 身份已改变，已关闭管理权限。请从列表移除后重新添加，重新核对实际仓库。');
  }
  async receipt(p: string): Promise<Receipt> {
    const actual = await fs.realpath(p); const stat = await fs.stat(actual);
    if (!stat.isDirectory() || !integer(stat.dev) || !integer(stat.ino)) throw new Error('工作树目录身份无法确认');
    const handle = await fs.open(path.join(actual, '.git'), constants.O_RDONLY | constants.O_NOFOLLOW);
    let marker: string;
    try {
      const markerStat = await handle.stat();
      if (!markerStat.isFile() || markerStat.size > 4096) throw new Error('工作树 Git 标记无法确认');
      const buffer = Buffer.alloc(4097); const read = await handle.read(buffer, 0, buffer.length, 0);
      if (read.bytesRead > 4096) throw new Error('工作树 Git 标记过大');
      const contents = buffer.subarray(0, read.bytesRead);
      if (!contents.toString('utf8').startsWith('gitdir: ')) throw new Error('工作树 Git 标记无效');
      marker = createHash('sha256').update(contents).digest('hex');
    } finally { await handle.close(); }
    return { path: actual, dev: stat.dev, ino: stat.ino, marker };
  }
  async owned(repoId: string) {
    const repo = this.state.repos.find(item => item.id === repoId); if (!repo) return [];
    const expected = this.state.identities[repo.id];
    try { if (!expected || !sameIdentity(expected, await this.identity(repo))) return []; } catch { return []; }
    const result: string[] = [];
    for (const old of this.state.owned[ownershipKey(repo.commonDir)] || []) {
      try { const now = await this.receipt(old.path); if (sameReceipt(now, old)) result.push(now.path); } catch {}
    }
    return result;
  }
  async recordCreated(repoId: string, p: string) {
    const repo = this.state.repos.find(item => item.id === repoId); if (!repo) throw new Error('仓库已从列表移除，无法记录工作树来源');
    await this.verifyRepo(repo);
    const receipt = await this.receipt(p); const key = ownershipKey(repo.commonDir);
    this.state.owned[key] = [...(this.state.owned[key] || []).filter(v => v.path !== receipt.path), receipt];
    await this.save();
  }
}

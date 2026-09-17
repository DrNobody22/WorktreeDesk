import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, realpath, readFile, readlink, readdir, open } from 'node:fs/promises';
import path from 'node:path';
import type { Repo, Worktree, Snapshot, FileChange, ActionInput, Preview, OperationResult, DiffResult } from '../shared.js';

const OUTPUT_LIMIT = 8 * 1024 * 1024;
const HASH_LIMIT = 512 * 1024 * 1024;
const MAX_FILES = 50_000;
export class GitError extends Error {
  constructor(message: string, public exitCode = 1) { super(message); this.name = 'GitError'; }
}
interface GitResult { stdout: Buffer; stderr: Buffer; code: number; }
function gitExecutable(): string {
  const selected = process.env.WORKTREE_DESK_GIT_EXECUTABLE;
  if (selected === undefined) return 'git';
  if (!selected || selected.length > 4096 || /[\x00-\x1f\x7f-\x9f]/.test(selected) || !path.isAbsolute(selected)) {
    throw new GitError('检测到的 Git 路径无效，请重新检测 Git 后再试。');
  }
  return selected;
}
async function git(cwd: string, args: string[], opts: { write?: boolean; allowed?: number[]; identity?: { name: string; email: string } } = {}): Promise<GitResult> {
  const executable = gitExecutable();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'en_US.UTF-8' });
  if (!opts.write) env.GIT_OPTIONAL_LOCKS = '0';
  const prefixes = ['-c', 'color.ui=false', '-c', 'core.quotepath=false'];
  if (opts.identity) prefixes.push('-c', `user.name=${opts.identity.name}`, '-c', `user.email=${opts.identity.email}`);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...prefixes, ...args], { cwd, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let bytes = 0, failure: Error | undefined;
    const stop = (error: Error) => { if (failure) return; failure = error; child.kill('SIGTERM'); const hard = setTimeout(() => child.kill('SIGKILL'), 1500); hard.unref(); };
    const timer = setTimeout(() => stop(new GitError('Git 操作超时，已停止等待。请检查钩子、签名提示或外部 Git 进程；不会自动重试。', 124)), opts.write ? 120_000 : 25_000);
    child.on('error', error => { clearTimeout(timer); reject(new GitError(`无法运行 Git：${error.message}`)); });
    for (const [stream, chunks] of [[child.stdout, stdout], [child.stderr, stderr]] as const) stream.on('data', (data: Buffer) => {
      bytes += data.length;
      if (bytes > OUTPUT_LIMIT) stop(new GitError('Git 输出超过安全读取上限；请缩小改动范围后重试。', 125));
      else chunks.push(data);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      const result = { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), code: code ?? 1 };
      if (!(opts.allowed ?? [0]).includes(result.code)) {
        const message = result.stderr.toString('utf8').trim() || result.stdout.toString('utf8').trim() || 'Git 未完成操作';
        reject(new GitError(message.slice(0, 6000), result.code));
      } else resolve(result);
    });
  });
}
async function out(cwd: string, args: string[]): Promise<string> { return (await git(cwd, args)).stdout.toString('utf8').trimEnd(); }
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const worktreeId = (value: string) => hash(value).slice(0, 24);
const zeroSplit = (value: Buffer) => value.toString('utf8').split('\0').filter(Boolean);
function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }
function cleanText(value: unknown, name: string, max = 4096): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > max || /[\0\r\n]/.test(value)) throw new GitError(`${name}无效。`);
}
function absolute(value: unknown): string {
  cleanText(value, '目录');
  if (!path.isAbsolute(value)) throw new GitError('必须选择绝对目录。');
  return path.resolve(value);
}
function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
async function exists(value: string): Promise<boolean> {
  try { await lstat(value); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
async function canonicalFuture(value: string): Promise<string> {
  const suffix: string[] = [];
  let parent = absolute(value);
  while (!(await exists(parent))) { suffix.unshift(path.basename(parent)); const next = path.dirname(parent); if (next === parent) throw new GitError('目标目录没有有效的上级目录。'); parent = next; }
  if (!(await lstat(parent)).isDirectory()) throw new GitError('目标目录的上级路径不是文件夹。');
  return path.join(await realpath(parent), ...suffix);
}
function filePath(root: string, value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0') || path.isAbsolute(value) || value.split('/').some(part => part === '..' || part === '.git')) throw new GitError('文件路径无效或越过工作树边界。');
  const result = path.resolve(root, value);
  if (!within(root, result) || result === root) throw new GitError('文件路径越过工作树边界。');
  return result;
}
async function safeFile(root: string, value: string): Promise<string> {
  const result = filePath(root, value);
  let parent = path.dirname(result);
  while (!(await exists(parent))) parent = path.dirname(parent);
  const resolved = await realpath(parent);
  if (!within(root, resolved)) throw new GitError('文件的符号链接指向工作树之外，已停止读取。');
  return result;
}
export async function discoverRepo(input: string): Promise<Omit<Repo, 'id' | 'managed' | 'base'>> {
  const directory = await realpath(absolute(input));
  if (!(await lstat(directory)).isDirectory()) throw new GitError('请选择 Git 工作目录。');
  if (await out(directory, ['rev-parse', '--is-bare-repository']) !== 'false') throw new GitError('第一版不支持裸仓库；请选择有工作目录的仓库。');
  const root = await realpath(await out(directory, ['rev-parse', '--path-format=absolute', '--show-toplevel']));
  cleanText(root, '仓库路径');
  const commonDir = await realpath(await out(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  const head = await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'], { allowed: [0, 128] });
  if (head.code) throw new GitError('仓库尚无提交。请先在原工具中完成首次提交，再添加到 Worktree Desk。');
  if (await out(root, ['rev-parse', '--show-superproject-working-tree'])) throw new GitError('第一版不单独管理子模块；请选择其顶层仓库。');
  return { path: root, commonDir, name: path.basename(root) };
}
async function validateRepo(repo: Repo) {
  const current = await discoverRepo(repo.path);
  if (current.path !== repo.path || current.commonDir !== repo.commonDir) throw new GitError('仓库目录或 Git 归属已改变，请重新添加仓库。');
}
interface Listed { path: string; head: string; branch: string | null; main: boolean; locked: boolean; }
async function listed(repo: Repo): Promise<Listed[]> {
  const fields = (await git(repo.path, ['worktree', 'list', '--porcelain', '-z'])).stdout.toString('utf8').split('\0');
  const records: Record<string, string>[] = []; let current: Record<string, string> = {};
  for (const field of fields) {
    if (!field) { if (current.worktree) records.push(current); current = {}; continue; }
    const space = field.indexOf(' '); current[space < 0 ? field : field.slice(0, space)] = space < 0 ? '' : field.slice(space + 1);
  }
  return records.map((record, index) => {
    if ('bare' in record) throw new GitError('不支持裸仓库的工作树管理。');
    return { path: absolute(record.worktree), head: record.HEAD ?? '', branch: record.branch?.startsWith('refs/heads/') ? record.branch.slice(11) : null, main: index === 0, locked: 'locked' in record };
  });
}
function parseStatus(buffer: Buffer): FileChange[] {
  const pieces = buffer.toString('utf8').split('\0'); const files: FileChange[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const entry = pieces[i]; if (!entry) continue;
    if (entry.length < 4) throw new GitError('Git 状态格式无法识别。');
    const index = entry[0], working = entry[1];
    files.push({ path: entry.slice(3), index, working, untracked: index === '?' && working === '?', ...(/[RC]/.test(index + working) ? { originalPath: pieces[++i] } : {}) });
  }
  return files;
}
async function validWorktree(repo: Repo, directory: string) {
  const resolved = await realpath(directory);
  if (resolved !== directory) throw new GitError('工作树路径现在经过符号链接或已移动，拒绝操作。');
  const top = await realpath(await out(directory, ['rev-parse', '--path-format=absolute', '--show-toplevel']));
  const common = await realpath(await out(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  if (top !== directory || common !== repo.commonDir) throw new GitError('目录不再属于所选仓库，拒绝操作。');
}
async function readWorktree(repo: Repo, item: Listed, owned: Set<string>, base: string | null): Promise<Worktree> {
  const result: Worktree = { id: worktreeId(item.path), ...item, missing: false, readOnly: !repo.managed, owner: owned.has(item.path) ? 'desk' : 'external', staged: 0, unstaged: 0, untracked: 0, ahead: null, behind: null, files: [], fingerprint: '' };
  try {
    if (!(await exists(item.path))) { result.missing = true; result.readOnly = true; return result; }
    await validWorktree(repo, item.path);
    try { await access(item.path, constants.W_OK); } catch { result.readOnly = true; }
    const status = (await git(item.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'])).stdout;
    result.files = parseStatus(status);
    result.staged = result.files.filter(file => !file.untracked && file.index !== ' ').length;
    result.unstaged = result.files.filter(file => !file.untracked && file.working !== ' ').length;
    result.untracked = result.files.filter(file => file.untracked).length;
    result.head = await out(item.path, ['rev-parse', '--verify', 'HEAD^{commit}']);
    const branch = await git(item.path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowed: [0, 1] });
    result.branch = branch.code === 0 ? branch.stdout.toString('utf8').trimEnd() : null;
    if (base) {
      const counts = (await out(item.path, ['rev-list', '--left-right', '--count', `${result.head}...refs/heads/${base}`, '--'])).split(/\s+/).map(Number);
      [result.ahead, result.behind] = counts;
    }
    result.fingerprint = hash(Buffer.concat([Buffer.from(result.head + '\0' + (result.branch ?? '')), status]));
  } catch (error) { result.error = errorText(error); result.readOnly = true; }
  return result;
}
export async function snapshot(repo: Repo, ownedPaths: string[]): Promise<Snapshot> {
  await validateRepo(repo);
  const branches = (await out(repo.path, ['for-each-ref', '--format=%(refname)', 'refs/heads/'])).split('\n').filter(Boolean).map(ref => ref.slice('refs/heads/'.length));
  const base = repo.base && branches.includes(repo.base) ? repo.base : branches.includes('main') ? 'main' : null;
  const worktrees: Worktree[] = []; const owned = new Set(ownedPaths);
  // Keep bounded concurrency and predictable error reporting for repositories with many trees.
  for (const item of await listed(repo)) worktrees.push(await readWorktree(repo, item, owned, base));
  return { repo: { ...repo, base }, worktrees, branches, updatedAt: new Date().toISOString() };
}
function getWorktree(state: Snapshot, id: string | undefined): Worktree {
  const tree = state.worktrees.find(item => item.id === id);
  if (!tree) throw new GitError('工作树不存在或已被移除，请刷新。');
  if (tree.error) throw new GitError(`无法读取工作树：${tree.error}`);
  if (tree.missing) throw new GitError('工作树目录已失效，请回原管理工具处理。');
  return tree;
}
async function checkWritable(tree: Worktree) {
  if (tree.readOnly) throw new GitError('工作树为只读或当前用户没有写权限。');
  if (tree.locked) throw new GitError('工作树已锁定，不能执行写操作。');
  if (tree.files.some(file => file.index === 'U' || file.working === 'U' || ['AA', 'DD'].includes(file.index + file.working))) throw new GitError('存在未解决的冲突，请先在原工具中处理。');
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock', 'HEAD.lock']) {
    const location = await out(tree.path, ['rev-parse', '--path-format=absolute', '--git-path', name]);
    if (await exists(location)) throw new GitError(`检测到 ${name}，请先完成现有 Git 操作；不会删除锁文件或绕过它。`);
  }
}
async function fileDigest(root: string, relative: string, budget: { bytes: number }): Promise<string> {
  const location = await safeFile(root, relative);
  let stat; try { stat = await lstat(location); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'; throw error; }
  if (stat.isSymbolicLink()) return 'link:' + await readlink(location);
  if (stat.isDirectory()) return 'directory';
  if (!stat.isFile()) throw new GitError(`无法安全核对特殊文件：${relative}`);
  budget.bytes += stat.size;
  if (budget.bytes > HASH_LIMIT) throw new GitError('需要核对的文件超过 512 MB；请缩小本次操作范围。');
  const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  const digest = createHash('sha256');
  try { for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk); } finally { await handle.close(); }
  return `${stat.mode}:${digest.digest('hex')}`;
}
async function contentFingerprint(tree: Worktree, additional: string[] = []): Promise<string> {
  const index = await out(tree.path, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
  const indexBytes = await readFile(index).catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Buffer.alloc(0); throw error; });
  const files = [...new Set([...tree.files.flatMap(file => [file.path, ...(file.originalPath ? [file.originalPath] : [])]), ...additional])].sort();
  if (files.length > MAX_FILES) throw new GitError('文件数量超过安全核对上限。');
  const digest = createHash('sha256').update(tree.fingerprint).update(indexBytes); const budget = { bytes: 0 };
  for (const file of files) digest.update(file + '\0' + await fileDigest(tree.path, file, budget) + '\0');
  return digest.digest('hex');
}
async function ignoredFiles(tree: Worktree): Promise<string[]> { return zeroSplit((await git(tree.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'])).stdout); }
async function removalFiles(tree: Worktree): Promise<string[]> {
  if (tree.main) throw new GitError('主工作树受保护，不能移除。');
  if (tree.owner !== 'desk') throw new GitError('这是外部/未知来源工作树。请回 ChatGPT、Codex 或原管理工具处理；仅可移除本工具创建并记录的工作树。');
  if (tree.files.length) throw new GitError('存在未提交、未跟踪或冲突内容，已阻止移除。请先自行保存。');
  const ignored = await ignoredFiles(tree);
  if (ignored.length) throw new GitError(`存在会随目录删除的被忽略内容，已阻止移除：${ignored.slice(0, 8).join('、')}${ignored.length > 8 ? ' …' : ''}`);
  const flags = zeroSplit((await git(tree.path, ['ls-files', '-v', '-z'])).stdout);
  if (flags.some(entry => /^[a-zS]/.test(entry))) throw new GitError('存在 assume-unchanged、skip-worktree 或稀疏文件，无法确认本地内容安全，已阻止移除。');
  const indexEntries = zeroSplit((await git(tree.path, ['ls-files', '--stage', '-z'])).stdout);
  if (indexEntries.some(entry => entry.startsWith('160000 '))) throw new GitError('含有子模块，第一版不能安全移除该工作树。');
  const tracked = new Set(indexEntries.map(entry => entry.slice(entry.indexOf('\t') + 1)));
  const actual: string[] = [];
  async function walk(directory: string, prefix: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!prefix && entry.name === '.git') continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (actual.length > MAX_FILES) throw new GitError('目录内容超过安全核对上限，已阻止移除。');
      if (entry.isDirectory()) {
        if (![...tracked].some(item => item.startsWith(relative + '/'))) throw new GitError(`发现 Git 未记录的目录，已阻止移除：${relative}`);
        await walk(path.join(directory, entry.name), relative);
      } else {
        if (!tracked.has(relative)) throw new GitError(`发现 Git 未记录的本地内容，已阻止移除：${relative}`);
        actual.push(relative);
      }
    }
  }
  await walk(tree.path, '');
  return [...new Set([...tracked, ...actual])];
}
const caution = '请先暂停正在修改相关目录的 GPT 任务及其他工具。本程序无法可靠检测所有后台活动；外部操作仍可能与执行重叠。';
interface Context { tree?: Worktree; source?: Worktree; target?: Worktree; commit?: string; destination?: string; selected?: string[]; identity?: { name: string; email: string }; }
export async function prepare(repo: Repo, input: ActionInput, ownedPaths: string[]): Promise<{ preview: Omit<Preview, 'token' | 'expiresAt'>; fingerprint: string; context?: unknown }> {
  if (!repo.managed) throw new GitError('仓库当前为只读。请先在界面明确启用管理权限。');
  if (input.repoId !== repo.id) throw new GitError('操作与仓库不匹配。');
  const state = await snapshot(repo, ownedPaths);
  const preview: Omit<Preview, 'token' | 'expiresAt'> = { action: input.action, title: '', details: [], warnings: [caution] };
  const context: Context = {}; const fingerprints: unknown[] = [input, repo.path, repo.commonDir, state.repo.base];
  if (input.action === 'create') {
    cleanText(input.branch, '任务分支名称', 200); cleanText(input.start, '起始分支或提交', 300);
    if (input.branch.startsWith('-') || input.start.startsWith('-')) throw new GitError('分支或起始版本不能以连字符开头。');
    if (await out(repo.path, ['check-ref-format', '--branch', input.branch]) !== input.branch) throw new GitError('请使用明确的新分支名称。');
    const branchCheck = await git(repo.path, ['show-ref', '--verify', '--quiet', `refs/heads/${input.branch}`], { allowed: [0, 1] });
    if (branchCheck.code === 0) throw new GitError('分支已存在或已被占用，请使用新的任务分支名称。');
    const startRef = state.branches.includes(input.start) ? `refs/heads/${input.start}` : input.start;
    context.commit = await out(repo.path, ['rev-parse', '--verify', '--end-of-options', `${startRef}^{commit}`]);
    const requested = absolute(input.path);
    if (await exists(requested)) throw new GitError('目标目录已存在，不会覆盖。请使用新的目录。');
    context.destination = await canonicalFuture(requested);
    if (await exists(context.destination)) throw new GitError('目标目录已存在，不会覆盖。');
    for (const tree of state.worktrees) if (within(tree.path, context.destination) || within(context.destination, tree.path)) throw new GitError('新工作树不能嵌套到现有工作树内部，也不能包含现有工作树。');
    if (within(repo.commonDir, context.destination)) throw new GitError('不能在 Git 元数据目录内创建工作树。');
    let existingParent = path.dirname(context.destination);
    while (!(await exists(existingParent))) existingParent = path.dirname(existingParent);
    const parentRepo = await git(existingParent, ['rev-parse', '--absolute-git-dir'], { allowed: [0, 128] });
    if (parentRepo.code === 0) throw new GitError('目标位于现有 Git 仓库或工作树内部，不能嵌套创建。请选择独立目录。');
    preview.title = '创建任务工作树';
    preview.details = [`来源：${input.start}`, `明确基准提交：${context.commit}`, `新分支：${input.branch}`, `将创建目录：${context.destination}`];
    preview.warnings.push('只基于已提交版本创建，不携带任何现有目录中的未提交内容。');
    fingerprints.push(context.commit, context.destination, input.branch, state.worktrees.map(tree => [tree.path, tree.branch]));
  } else if (input.action === 'stage' || input.action === 'commit' || input.action === 'remove') {
    const tree = context.tree = getWorktree(state, input.worktreeId); await checkWritable(tree);
    preview.details.push(`工作目录：${tree.path}`, `分支：${tree.branch ?? 'detached HEAD'}`, `当前提交：${tree.head}`);
    let extra: string[] = [];
    if (input.action === 'stage') {
      if (!Array.isArray(input.files) || !input.files.length || input.files.length > 5000 || input.files.some(file => typeof file !== 'string')) throw new GitError('请选择 1–5000 个文件暂存。');
      const selected: string[] = [];
      for (const filename of [...new Set(input.files)]) {
        filePath(tree.path, filename);
        const file = tree.files.find(item => item.path === filename);
        if (!file) throw new GitError(`文件状态已改变，请刷新：${filename}`);
        selected.push(file.path);
        if (file.originalPath && file.working !== ' ') selected.push(file.originalPath);
      }
      context.selected = [...new Set(selected)];
      preview.title = '暂存所选文件'; preview.files = [...new Set(input.files)];
      const existing = tree.files.filter(file => !file.untracked && file.index !== ' ').map(file => file.path);
      if (existing.length) preview.details.push(`已有暂存（会保留）：${existing.join('、')}`);
      preview.warnings.push('暂存会更新所选文件的暂存版本；其他已有暂存不会被清空。');
    } else if (input.action === 'commit') {
      if (typeof input.message !== 'string' || !input.message.trim() || input.message.length > 10_000 || input.message.includes('\0')) throw new GitError('请填写有效的提交说明（不超过 10000 字符）。');
      const staged = zeroSplit((await git(tree.path, ['diff', '--cached', '--name-only', '-z', '--no-ext-diff', '--no-textconv'])).stdout);
      if (!staged.length) throw new GitError('没有可提交的暂存内容。请先暂存文件。');
      if (input.identity) {
        cleanText(input.identity.name, '提交者姓名', 200); cleanText(input.identity.email, '提交者邮箱', 320);
        if (/[<>\x00-\x1f]/.test(input.identity.name + input.identity.email) || !/^[^\s@]+@[^\s@]+$/.test(input.identity.email)) throw new GitError('请输入有效的提交者姓名和邮箱。');
        context.identity = input.identity;
      } else {
        const name = await git(tree.path, ['config', '--get', 'user.name'], { allowed: [0, 1] });
        const email = await git(tree.path, ['config', '--get', 'user.email'], { allowed: [0, 1] });
        if (!name.stdout.toString().trim() || !email.stdout.toString().trim()) throw new GitError('缺少提交身份，请填写姓名和邮箱；仅本次命令使用，不修改 Git 配置。');
      }
      const author = await git(tree.path, ['var', 'GIT_AUTHOR_IDENT'], { identity: context.identity });
      preview.title = '提交全部实际暂存内容'; preview.files = staged;
      preview.details.push(`提交说明：${input.message}`, `提交身份：${author.stdout.toString('utf8').replace(/>.*$/s, '>').trim()}`);
      preview.warnings.push('以下清单包含此前由其他工具暂存的内容；确认后将一起提交。已有 Git 钩子与签名要求会正常执行。');
      if (!tree.branch) preview.warnings.push('当前为 detached HEAD。提交不会自动建立任务分支，请留意后续保存该提交。');
      fingerprints.push(input.message, context.identity ?? author.stdout.toString('utf8').replace(/>.*$/s, '>'));
    } else {
      extra = await removalFiles(tree);
      fingerprints.push(tree.ahead, tree.behind);
      preview.title = '移除工作树并保留分支';
      preview.details.push('影响：删除以上工作目录及其工作树登记。对应分支会保留。');
      preview.details.push(state.repo.base ? `相对 ${state.repo.base} 尚有 ${tree.ahead ?? '未知'} 个独有提交；保留分支不等于已合并。` : '尚未选定有效基准，无法判断是否存在未整合提交；对应分支会保留。');
    }
    fingerprints.push(tree.id, tree.locked, tree.owner, await contentFingerprint(tree, extra));
  } else if (input.action === 'merge') {
    const source = context.source = getWorktree(state, input.sourceId); const target = context.target = getWorktree(state, input.targetId);
    if (source.id === target.id) throw new GitError('来源和目标不能是同一个工作树。');
    await checkWritable(target);
    if (!target.branch) throw new GitError('目标处于 detached HEAD，不能快进合并；请先在原工具中切换到目标分支。');
    if (target.files.length) throw new GitError('目标工作树存在未提交或未跟踪内容，请先自行处理。');
    const ancestor = await git(repo.path, ['merge-base', '--is-ancestor', target.head, source.head], { allowed: [0, 1] });
    if (ancestor.code) {
      const integrated = await git(repo.path, ['merge-base', '--is-ancestor', source.head, target.head], { allowed: [0, 1] });
      if (integrated.code) throw new GitError('来源与目标已分叉，无法快进合并。目标保持不变；请在原工具中处理。');
      preview.warnings.push('目标已包含来源提交，本次不会新增提交。');
    }
    const changed = zeroSplit((await git(repo.path, ['diff', '--name-only', '-z', '--no-ext-diff', '--no-textconv', target.head, source.head, '--'])).stdout);
    const ignored = await ignoredFiles(target);
    const collisions = ignored.filter(local => changed.some(file => within(file, local) || within(local, file)));
    if (collisions.length) throw new GitError(`合并会影响目标中的被忽略本地内容，已阻止：${collisions.slice(0, 8).join('、')}`);
    context.commit = source.head;
    preview.title = '快进合并';
    preview.details = [`方向：${source.branch ?? 'detached HEAD'} → ${target.branch}`, `来源目录：${source.path}`, `来源提交：${source.head}`, `目标目录：${target.path}`, `目标当前提交：${target.head}`, '仅允许 --ff-only；不自动 rebase、stash、reset 或处理冲突。'];
    preview.files = changed;
    if (source.files.length) preview.warnings.push('来源有未提交内容；只合并上述已提交版本，这些本地内容不会被带入。');
    fingerprints.push(source.head, target.head, source.branch, target.branch, target.id, await contentFingerprint(target), ignored);
  } else throw new GitError('不支持的操作。');
  return { preview, fingerprint: hash(JSON.stringify(fingerprints)), context };
}
export async function execute(repo: Repo, input: ActionInput, ownedPaths: string[], expectedFingerprint: string): Promise<OperationResult> {
  const prepared = await prepare(repo, input, ownedPaths);
  if (prepared.fingerprint !== expectedFingerprint) throw new GitError('预览后状态已改变，本次未执行。请刷新并重新预览确认。', 409);
  const context = prepared.context as Context;
  try {
    if (input.action === 'create') await git(repo.path, ['worktree', 'add', '--no-track', '-b', input.branch!, '--', context.destination!, context.commit!], { write: true });
    else if (input.action === 'stage') await git(context.tree!.path, ['add', '--', ...context.selected!], { write: true });
    else if (input.action === 'commit') await git(context.tree!.path, ['commit', '-m', input.message!], { write: true, identity: context.identity });
    else if (input.action === 'merge') await git(context.target!.path, ['merge', '--ff-only', '--no-edit', '--no-overwrite-ignore', context.commit!], { write: true });
    else if (input.action === 'remove') await git(repo.path, ['worktree', 'remove', '--', context.tree!.path], { write: true });
    return { ok: true, message: ({ create: '工作树已创建。', stage: '所选文件已暂存。', commit: '提交已完成。', merge: '快进合并命令已完成；请核对刷新后的代码。', remove: '工作树已移除，对应分支已保留。' })[input.action], exitCode: 0 };
  } catch (error) {
    return { ok: false, message: `${errorText(error)}\n操作未自动重试。失败前可能已有部分变化，请刷新实际状态后处理。`, exitCode: error instanceof GitError ? error.exitCode : 1 };
  }
}
function sensitive(filename: string) { return /(^|\/)(\.env(?:\..*)?|[^/]*(?:secret|credential|private[-_]?key|token)[^/]*|id_(?:rsa|ed25519)|[^/]+\.(?:pem|key|p12|pfx|sqlite|sqlite3|db))$/i.test(filename); }
export async function diff(repo: Repo, worktree: string, filename: string, staged: boolean, allowSensitive = false): Promise<DiffResult> {
  const state = await snapshot(repo, []); const tree = getWorktree(state, worktree);
  filePath(tree.path, filename);
  const changed = tree.files.find(file => file.path === filename);
  if (!changed) throw new GitError('文件不在当前改动清单中，请刷新。');
  if (sensitive(filename) && !allowSensitive) return { text: '', warning: '文件名可能包含凭据或本地数据库。内容默认隐藏；仅在确认适合查看后显示。' };
  const location = await safeFile(tree.path, filename);
  const stat = await lstat(location).catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; });
  if (stat?.isDirectory()) return { text: '', warning: '这是目录或子模块；请在原工具中检查其内容。' };
  if (stat && stat.size > 2 * 1024 * 1024) return { text: '', warning: '文件超过 2 MB，已停止载入内容。请使用本地编辑器查看。', truncated: true };
  if (changed.untracked && !staged) {
    if (stat?.isSymbolicLink()) return { text: `符号链接 → ${await readlink(location)}`, warning: '只显示符号链接本身，不读取链接目标。' };
    const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
    let data: Buffer;
    try {
      const resolved = await realpath(location);
      if (!within(tree.path, resolved)) throw new GitError('文件已移出工作树边界，已停止读取。');
      if (!(await handle.stat()).isFile()) throw new GitError('文件类型已改变，请刷新。');
      const limit = 2 * 1024 * 1024;
      const buffer = Buffer.alloc(limit + 1); let bytes = 0;
      while (bytes < buffer.length) { const part = await handle.read(buffer, bytes, buffer.length - bytes, null); if (!part.bytesRead) break; bytes += part.bytesRead; }
      if (bytes > limit) return { text: '', truncated: true, warning: '文件读取期间超过 2 MB，已停止载入内容。' };
      data = buffer.subarray(0, bytes);
    } finally { await handle.close(); }
    if (data.includes(0)) return { text: '', binary: true, warning: '二进制文件，不显示文本差异。' };
    const text = data.toString('utf8');
    return { text: text.slice(0, 200_000).split('\n').map(line => '+' + line).join('\n'), ...(text.length > 200_000 ? { truncated: true, warning: '内容较长，仅显示前 200000 个字符。' } : {}) };
  }
  const args = ['diff', ...(staged ? ['--cached'] : []), '--no-ext-diff', '--no-textconv', '--no-color'];
  const numstat = await out(tree.path, [...args, '--numstat', '--', filename]);
  if (numstat.startsWith('-\t-\t')) return { text: '', binary: true, warning: '二进制文件，不显示文本差异。' };
  try {
    const text = await out(tree.path, [...args, '--', filename]);
    return { text: text.slice(0, 200_000), ...(text.length > 200_000 ? { truncated: true, warning: '差异较长，仅显示前 200000 个字符。' } : {}) };
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 125) return { text: '', truncated: true, warning: '差异超过安全读取上限，请在本地编辑器中查看。' };
    throw error;
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, symlink, chmod } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { discoverRepo, snapshot, diff, prepare, execute } from '../server/git.js';
import type { ActionInput, Repo } from '../shared.js';

function git(cwd: string, ...args: string[]) { return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd(); }
async function fixture(t: any) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'worktree-desk-test-')));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const directory = path.join(root, '主 仓库 [安全];$'); await mkdir(directory);
  git(directory, 'init', '-b', 'main');
  git(directory, 'config', 'user.name', 'Worktree Desk Test'); git(directory, 'config', 'user.email', 'desk-test@example.invalid');
  git(directory, 'config', 'commit.gpgSign', 'false'); git(directory, 'config', 'core.hooksPath', path.join(directory, '.git', 'hooks'));
  await writeFile(path.join(directory, '.gitignore'), 'local-data/\n*.db\n.env\n');
  await writeFile(path.join(directory, '说明 file [x];$.txt'), 'initial\n');
  await writeFile(path.join(directory, 'second.txt'), 'second\n');
  git(directory, 'add', '--all'); git(directory, 'commit', '-m', 'Initial fixture');
  const repo: Repo = { ...await discoverRepo(directory), id: 'fixture', managed: true, base: 'main' };
  const owned: string[] = [];
  async function action(input: Omit<ActionInput, 'repoId'>) {
    const full = { repoId: repo.id, ...input } as ActionInput;
    const prepared = await prepare(repo, full, owned);
    const result = await execute(repo, full, owned, prepared.fingerprint);
    assert.equal(result.ok, true, result.message);
    if (input.action === 'create') owned.push(await realpath(input.path!));
    return prepared;
  }
  async function create(branch = 'task/中文', target = path.join(root, '任务 副本 [1];$')) {
    await action({ action: 'create', branch, path: target, start: 'main' });
    return (await snapshot(repo, owned)).worktrees.find(tree => tree.path === target)!;
  }
  return { root, directory, repo, owned, action, create };
}

test('real end-to-end create → diff → selected stage + existing index → commit → ff merge → safe remove', async t => {
  const f = await fixture(t); const original = git(f.directory, 'rev-parse', 'HEAD');
  const tree = await f.create(); assert.equal(tree.owner, 'desk'); assert.equal(tree.head, original);
  await writeFile(path.join(tree.path, '说明 file [x];$.txt'), '功能完成\n');
  await writeFile(path.join(tree.path, 'second.txt'), 'existing staged content\n');
  git(tree.path, 'add', '--', 'second.txt');
  const changed = await snapshot(f.repo, f.owned); const latest = changed.worktrees.find(item => item.id === tree.id)!;
  assert.equal(latest.staged, 1); assert.equal(latest.unstaged, 1);
  assert.match((await diff(f.repo, tree.id, '说明 file [x];$.txt', false)).text, /功能完成/);
  await f.action({ action: 'stage', worktreeId: tree.id, files: ['说明 file [x];$.txt'] });
  const commit = await f.action({ action: 'commit', worktreeId: tree.id, message: '交付功能' });
  assert.deepEqual(new Set(commit.preview.files), new Set(['说明 file [x];$.txt', 'second.txt']));
  const current = await snapshot(f.repo, f.owned); const main = current.worktrees.find(item => item.main)!;
  assert.equal(current.worktrees.find(item => item.id === tree.id)!.ahead, 1);
  await f.action({ action: 'merge', sourceId: tree.id, targetId: main.id });
  assert.equal(await readFile(path.join(main.path, '说明 file [x];$.txt'), 'utf8'), '功能完成\n');
  assert.equal(git(main.path, 'rev-parse', 'HEAD'), git(tree.path, 'rev-parse', 'HEAD'));
  await f.action({ action: 'remove', worktreeId: tree.id });
  assert.equal((await snapshot(f.repo, f.owned)).worktrees.length, 1);
  assert.match(git(main.path, 'show-ref', '--verify', 'refs/heads/task/中文'), /^[0-9a-f]+ refs\/heads\//);
});

test('read-only is enforced by backend and snapshots', async t => {
  const f = await fixture(t); const repo = { ...f.repo, managed: false };
  assert.equal((await snapshot(repo, [])).worktrees[0].readOnly, true);
  const input: ActionInput = { action: 'create', repoId: repo.id, start: 'main', branch: 'blocked', path: path.join(f.root, 'blocked') };
  await assert.rejects(prepare(repo, input, []), /只读/);
  await assert.rejects(execute(repo, input, [], 'fake'), /只读/);
});

test('create rejects existing branches, directory conflicts, invalid refs, nested roots and injected options', async t => {
  const f = await fixture(t);
  const input: ActionInput = { repoId: f.repo.id, action: 'create', start: 'main', branch: 'new-task', path: path.join(f.root, 'new-task') };
  await assert.rejects(prepare(f.repo, { ...input, branch: 'main' }, []), /已存在|占用/);
  await assert.rejects(prepare(f.repo, { ...input, path: f.directory }, []), /目录已存在/);
  await assert.rejects(prepare(f.repo, { ...input, path: path.join(f.directory, 'nested') }, []), /嵌套/);
  await assert.rejects(prepare(f.repo, { ...input, branch: '../bad' }, []));
  await assert.rejects(prepare(f.repo, { ...input, branch: '--force' }, []), /连字符/);
  await assert.rejects(prepare(f.repo, { ...input, start: '--all' }, []), /连字符/);
  await assert.rejects(prepare(f.repo, { ...input, path: '../outside' }, []), /绝对/);
  assert.equal((await snapshot(f.repo, [])).worktrees.length, 1);
});

test('stage race detects changed contents even with the same status shape; leaves existing index intact', async t => {
  const f = await fixture(t); const tree = (await snapshot(f.repo, [])).worktrees[0];
  await writeFile(path.join(tree.path, 'second.txt'), 'staged by another tool\n'); git(tree.path, 'add', 'second.txt');
  await writeFile(path.join(tree.path, '说明 file [x];$.txt'), 'version A\n');
  const input: ActionInput = { repoId: f.repo.id, action: 'stage', worktreeId: tree.id, files: ['说明 file [x];$.txt'] };
  const preview = await prepare(f.repo, input, []);
  await writeFile(path.join(tree.path, '说明 file [x];$.txt'), 'version B\n');
  await assert.rejects(execute(f.repo, input, [], preview.fingerprint), /预览后状态已改变/);
  assert.equal(git(tree.path, 'show', ':second.txt'), 'staged by another tool');
  assert.equal(git(tree.path, 'show', ':说明 file [x];$.txt'), 'initial');
});

test('commit preview includes every staged file and rejects index changes before execution', async t => {
  const f = await fixture(t); const tree = (await snapshot(f.repo, [])).worktrees[0];
  await writeFile(path.join(tree.path, 'second.txt'), 'first stage\n'); git(tree.path, 'add', 'second.txt');
  const input: ActionInput = { repoId: f.repo.id, action: 'commit', worktreeId: tree.id, message: 'Only what I previewed' };
  const preview = await prepare(f.repo, input, []);
  assert.deepEqual(preview.preview.files, ['second.txt']);
  await writeFile(path.join(tree.path, '说明 file [x];$.txt'), 'unconfirmed staged\n'); git(tree.path, 'add', '--', '说明 file [x];$.txt');
  const head = git(tree.path, 'rev-parse', 'HEAD');
  await assert.rejects(execute(f.repo, input, [], preview.fingerprint), /预览后状态已改变/);
  assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head);
  assert.equal(git(tree.path, 'diff', '--cached', '--name-only').split('\n').length, 2);
});

test('identity is required when missing, temporary identity is used without changing config, hooks fail normally', async t => {
  const f = await fixture(t); const tree = (await snapshot(f.repo, [])).worktrees[0];
  git(tree.path, 'config', 'user.name', ''); git(tree.path, 'config', 'user.email', '');
  await writeFile(path.join(tree.path, 'second.txt'), 'identity test\n'); git(tree.path, 'add', 'second.txt');
  const input: ActionInput = { repoId: f.repo.id, action: 'commit', worktreeId: tree.id, message: 'Temporary identity' };
  await assert.rejects(prepare(f.repo, input, []), /缺少提交身份/);
  const identity = { name: '测试作者', email: 'temporary@example.invalid' };
  const hook = path.join(tree.path, '.git', 'hooks', 'pre-commit');
  await writeFile(hook, '#!/bin/sh\nprintf "hook deliberately rejected commit\\n" >&2\nexit 1\n'); await chmod(hook, 0o755);
  const blocked = await prepare(f.repo, { ...input, identity }, []);
  const head = git(tree.path, 'rev-parse', 'HEAD');
  const failure = await execute(f.repo, { ...input, identity }, [], blocked.fingerprint);
  assert.equal(failure.ok, false); assert.match(failure.message, /hook deliberately rejected/);
  assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head);
  assert.equal(git(tree.path, 'diff', '--cached', '--name-only'), 'second.txt');
  await rm(hook);
  await f.action({ action: 'commit', worktreeId: tree.id, message: input.message, identity });
  assert.equal(git(tree.path, 'log', '-1', '--format=%an <%ae>'), '测试作者 <temporary@example.invalid>');
  assert.equal(git(tree.path, 'config', '--get', 'user.name'), ''); assert.equal(git(tree.path, 'config', '--get', 'user.email'), '');
});

test('diverged merge refuses and keeps target commit and content unchanged', async t => {
  const f = await fixture(t); const tree = await f.create();
  await writeFile(path.join(tree.path, 'task.txt'), 'task commit\n'); git(tree.path, 'add', '--all'); git(tree.path, 'commit', '-m', 'task');
  await writeFile(path.join(f.directory, 'main.txt'), 'main commit\n'); git(f.directory, 'add', '--all'); git(f.directory, 'commit', '-m', 'main');
  const main = (await snapshot(f.repo, f.owned)).worktrees.find(item => item.main)!; const head = main.head;
  await assert.rejects(prepare(f.repo, { repoId: f.repo.id, action: 'merge', sourceId: tree.id, targetId: main.id }, f.owned), /已分叉/);
  assert.equal(git(f.directory, 'rev-parse', 'HEAD'), head);
  assert.equal(await readFile(path.join(f.directory, 'main.txt'), 'utf8'), 'main commit\n');
});

test('merge rejects dirty target and changing source head after preview', async t => {
  const f = await fixture(t); const tree = await f.create(); const main = (await snapshot(f.repo, f.owned)).worktrees.find(item => item.main)!;
  await writeFile(path.join(tree.path, 'task.txt'), 'task commit\n'); git(tree.path, 'add', '--all'); git(tree.path, 'commit', '-m', 'task');
  const input: ActionInput = { repoId: f.repo.id, action: 'merge', sourceId: tree.id, targetId: main.id };
  await writeFile(path.join(f.directory, 'scratch.txt'), 'unsaved\n');
  await assert.rejects(prepare(f.repo, input, f.owned), /未提交或未跟踪/); await rm(path.join(f.directory, 'scratch.txt'));
  const preview = await prepare(f.repo, input, f.owned);
  await writeFile(path.join(tree.path, 'task.txt'), 'new commit\n'); git(tree.path, 'add', '--all'); git(tree.path, 'commit', '-m', 'task changes again');
  await assert.rejects(execute(f.repo, input, f.owned, preview.fingerprint), /预览后状态已改变/);
  assert.equal(git(f.directory, 'rev-parse', 'HEAD'), main.head);
});

test('merge protects ignored content that would be overwritten', async t => {
  const f = await fixture(t); const tree = await f.create(); const main = (await snapshot(f.repo, f.owned)).worktrees.find(item => item.main)!;
  await writeFile(path.join(tree.path, 'local.db'), 'committed version\n'); git(tree.path, 'add', '-f', 'local.db'); git(tree.path, 'commit', '-m', 'Track file');
  await writeFile(path.join(f.directory, 'local.db'), 'irreplaceable local database\n');
  await assert.rejects(prepare(f.repo, { repoId: f.repo.id, action: 'merge', sourceId: tree.id, targetId: main.id }, f.owned), /被忽略本地内容/);
  assert.equal(await readFile(path.join(f.directory, 'local.db'), 'utf8'), 'irreplaceable local database\n');
});

test('removal protects main, external provenance, dirty, locked, ignored and empty unknown content', async t => {
  const f = await fixture(t); const tree = await f.create(); const main = (await snapshot(f.repo, f.owned)).worktrees.find(item => item.main)!;
  const input: ActionInput = { repoId: f.repo.id, action: 'remove', worktreeId: tree.id };
  await assert.rejects(prepare(f.repo, { ...input, worktreeId: main.id }, f.owned), /主工作树/);
  await assert.rejects(prepare(f.repo, input, []), /外部\/未知/);
  await writeFile(path.join(tree.path, 'unsaved.txt'), 'preserve me\n');
  await assert.rejects(prepare(f.repo, input, f.owned), /未提交|未跟踪/); await rm(path.join(tree.path, 'unsaved.txt'));
  git(f.directory, 'worktree', 'lock', tree.path); await assert.rejects(prepare(f.repo, input, f.owned), /锁定/); git(f.directory, 'worktree', 'unlock', tree.path);
  await writeFile(path.join(tree.path, 'local.db'), 'preserve ignored data\n');
  assert.equal(git(tree.path, 'status', '--porcelain'), '');
  await assert.rejects(prepare(f.repo, input, f.owned), /被忽略内容/); await rm(path.join(tree.path, 'local.db'));
  await mkdir(path.join(tree.path, 'empty-but-local')); await assert.rejects(prepare(f.repo, input, f.owned), /未记录的目录/);
  await rm(path.join(tree.path, 'empty-but-local'), { recursive: true });
  await f.action({ action: 'remove', worktreeId: tree.id });
});

test('removal detects new ignored content after preview and skip-worktree flags', async t => {
  const f = await fixture(t); const tree = await f.create();
  const input: ActionInput = { repoId: f.repo.id, action: 'remove', worktreeId: tree.id };
  const preview = await prepare(f.repo, input, f.owned);
  await writeFile(path.join(tree.path, 'local.db'), 'created after preview\n');
  await assert.rejects(execute(f.repo, input, f.owned, preview.fingerprint), /被忽略内容/);
  assert.equal(await readFile(path.join(tree.path, 'local.db'), 'utf8'), 'created after preview\n');
  await rm(path.join(tree.path, 'local.db'));
  git(tree.path, 'update-index', '--skip-worktree', 'second.txt');
  await assert.rejects(prepare(f.repo, input, f.owned), /skip-worktree/);
});

test('detached HEAD and missing directories are represented, and missing writes are refused', async t => {
  const f = await fixture(t); const tree = await f.create();
  git(tree.path, 'checkout', '--detach');
  let state = await snapshot(f.repo, f.owned); assert.equal(state.worktrees.find(item => item.id === tree.id)!.branch, null);
  await rm(tree.path, { recursive: true, force: true });
  state = await snapshot(f.repo, f.owned); const missing = state.worktrees.find(item => item.id === tree.id)!;
  assert.equal(missing.missing, true); assert.equal(missing.readOnly, true);
  await assert.rejects(prepare(f.repo, { repoId: f.repo.id, action: 'remove', worktreeId: tree.id }, f.owned), /失效/);
});

test('diff handles untracked, binary, large, sensitive, symbolic links and traversal safely', async t => {
  const f = await fixture(t); const tree = (await snapshot(f.repo, [])).worktrees[0];
  await writeFile(path.join(tree.path, 'new [file];$.txt'), '中国字符 <script>text</script>\n');
  assert.match((await diff(f.repo, tree.id, 'new [file];$.txt', false)).text, /中国字符/);
  await writeFile(path.join(tree.path, 'binary.bin'), Buffer.from([0, 1, 2]));
  assert.equal((await diff(f.repo, tree.id, 'binary.bin', false)).binary, true);
  await writeFile(path.join(tree.path, 'huge.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 65));
  assert.equal((await diff(f.repo, tree.id, 'huge.txt', false)).truncated, true);
  await writeFile(path.join(tree.path, 'credentials.txt'), 'secret-test-value\n');
  assert.equal((await diff(f.repo, tree.id, 'credentials.txt', false)).text, '');
  assert.match((await diff(f.repo, tree.id, 'credentials.txt', false, true)).text, /secret-test-value/);
  const outside = path.join(f.root, 'outside.txt'); await writeFile(outside, 'outside-private-content\n');
  await symlink(outside, path.join(tree.path, 'outside-link'));
  const linkDiff = await diff(f.repo, tree.id, 'outside-link', false);
  assert.match(linkDiff.text, /符号链接/); assert.doesNotMatch(linkDiff.text, /outside-private-content/);
  await assert.rejects(diff(f.repo, tree.id, '../outside.txt', false), /边界|无效/);
  await assert.rejects(prepare(f.repo, { repoId: f.repo.id, action: 'stage', worktreeId: tree.id, files: ['../outside.txt'] }, []), /边界|无效/);
});

test('literal special filenames cannot expand Git pathspecs', async t => {
  const f = await fixture(t); const tree = (await snapshot(f.repo, [])).worktrees[0];
  await writeFile(path.join(tree.path, '*.txt'), 'literal only\n');
  await writeFile(path.join(tree.path, 'second.txt'), 'must remain unstaged\n');
  await f.action({ action: 'stage', worktreeId: tree.id, files: ['*.txt'] });
  assert.equal(git(tree.path, 'diff', '--cached', '--name-only'), '*.txt');
  assert.equal(git(tree.path, 'show', ':second.txt'), 'second');
});

test('Git lock files and in-progress operations prevent writes and are never removed', async t => {
  const f = await fixture(t); const tree = (await snapshot(f.repo, [])).worktrees[0];
  await writeFile(path.join(tree.path, 'second.txt'), 'changed\n');
  const lock = path.join(tree.path, '.git', 'index.lock'); await writeFile(lock, 'external owner');
  await assert.rejects(prepare(f.repo, { repoId: f.repo.id, action: 'stage', worktreeId: tree.id, files: ['second.txt'] }, []), /index.lock/);
  assert.equal(await readFile(lock, 'utf8'), 'external owner');
});

test('create refuses nesting in an unrelated repository and resolves symlink parents in preview', async t => {
  const f = await fixture(t);
  const unrelated = path.join(f.root, 'unrelated'); await mkdir(unrelated); git(unrelated, 'init', '-b', 'main');
  const input: ActionInput = { repoId: f.repo.id, action: 'create', start: 'main', branch: 'new-one', path: path.join(unrelated, 'nested', 'task') };
  await assert.rejects(prepare(f.repo, input, []), /嵌套/);
  const alias = path.join(f.root, 'alias'); await symlink(f.directory, alias);
  await assert.rejects(prepare(f.repo, { ...input, path: path.join(alias, 'nested') }, []), /上级路径|嵌套/);
  assert.equal((await snapshot(f.repo, [])).worktrees.length, 1);
});

test('branch names remain canonical when a tag shares the same name', async t => {
  const f = await fixture(t); git(f.directory, 'tag', 'main');
  await writeFile(path.join(f.directory, 'second.txt'), 'branch ahead of same-name tag\n');
  git(f.directory, 'add', 'second.txt'); git(f.directory, 'commit', '-m', 'Branch advances past tag');
  const state = await snapshot(f.repo, []);
  assert.deepEqual(state.branches, ['main']); assert.equal(state.repo.base, 'main');
  assert.equal(state.worktrees[0].ahead, 0); assert.equal(state.worktrees[0].behind, 0);
  const tree = await f.create();
  assert.equal(tree.head, git(f.directory, 'rev-parse', 'refs/heads/main'));
  assert.notEqual(tree.head, git(f.directory, 'rev-parse', 'refs/tags/main'));
});

test('signing configuration is respected, failing without a signing program leaves staged content intact', async t => {
  const f = await fixture(t); const tree = (await snapshot(f.repo, [])).worktrees[0];
  await writeFile(path.join(tree.path, 'second.txt'), 'signed content\n'); git(tree.path, 'add', 'second.txt');
  git(tree.path, 'config', 'commit.gpgSign', 'true'); git(tree.path, 'config', 'gpg.program', '/worktree-desk-test-no-signing-program');
  const input: ActionInput = { repoId: f.repo.id, action: 'commit', worktreeId: tree.id, message: 'Signing must not be bypassed' };
  const preview = await prepare(f.repo, input, []); const head = tree.head;
  const result = await execute(f.repo, input, [], preview.fingerprint);
  assert.equal(result.ok, false); assert.notEqual(result.exitCode, 0);
  assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head); assert.equal(git(tree.path, 'diff', '--cached', '--name-only'), 'second.txt');
  assert.equal(git(tree.path, 'config', '--get', 'commit.gpgSign'), 'true');
});

test('bare and unborn repositories report explicit unsupported states', async t => {
  const f = await fixture(t);
  const unborn = path.join(f.root, 'unborn'); await mkdir(unborn); git(unborn, 'init', '-b', 'main');
  await assert.rejects(discoverRepo(unborn), /尚无提交/);
  const bare = path.join(f.root, 'bare.git'); git(f.root, 'init', '--bare', bare);
  await assert.rejects(discoverRepo(bare), /裸仓库/);
});

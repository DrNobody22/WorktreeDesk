import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const moduleUrl = new URL('../server/git.ts', import.meta.url).href;
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const runner = `
  import { discoverRepo, snapshot } from ${JSON.stringify(moduleUrl)};
  try {
    const repo = { ...await discoverRepo(process.env.TEST_REPO), id: 'fixture', managed: false, base: 'main' };
    const state = await snapshot(repo, []);
    console.log(JSON.stringify({ ok: true, repo, state }));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, name: error.name, message: error.message, exitCode: error.exitCode }));
  }
`;

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'desk-selected-git-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'repository with spaces');
  const tools = path.join(root, "Git tools [selected] ' folder");
  const emptyPath = path.join(root, 'empty-path');
  const fallbackPath = path.join(root, 'fallback-path');
  const home = path.join(root, 'home');
  await Promise.all([directory, tools, emptyPath, fallbackPath, home].map(item => mkdir(item)));
  let gitPath: string | undefined;
  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!entry || !path.isAbsolute(entry)) continue;
    const candidate = path.join(entry, 'git');
    try { await access(candidate, constants.X_OK); gitPath = candidate; break; } catch { /* Try the next PATH entry. */ }
  }
  assert.ok(gitPath, 'The integration fixture needs an installed Git executable.');
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  delete env.WORKTREE_DESK_GIT_EXECUTABLE;
  Object.assign(env, { HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
  const git = (...args: string[]) => run(gitPath!, args, { cwd: directory, env });
  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Selected Git Test');
  await git('config', 'user.email', 'selected-git@example.invalid');
  await git('config', 'commit.gpgSign', 'false');
  await git('config', 'core.hooksPath', path.join(directory, '.git', 'hooks'));
  await writeFile(path.join(directory, 'file.txt'), 'initial\n');
  await git('add', '--', 'file.txt');
  await git('commit', '-m', 'Initial fixture');
  await writeFile(path.join(directory, 'file.txt'), 'local change\n');
  const log = path.join(root, 'selected-calls.log');
  const selected = path.join(tools, 'git selected');
  await writeFile(selected, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${quote(log)}\nexec ${quote(gitPath!)} "$@"\n`, { mode: 0o700 });
  const fallbackMarker = path.join(root, 'fallback-ran');
  await writeFile(path.join(fallbackPath, 'git'), `#!/bin/sh\n: > ${quote(fallbackMarker)}\nexec ${quote(gitPath!)} "$@"\n`, { mode: 0o700 });
  async function inspect(selectedPath: string | undefined, commandPath = emptyPath) {
    const childEnv: NodeJS.ProcessEnv = { ...env, PATH: commandPath, TEST_REPO: directory };
    if (selectedPath !== undefined) childEnv.WORKTREE_DESK_GIT_EXECUTABLE = selectedPath;
    const result = await run(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', runner], {
      cwd: projectRoot, env: childEnv, timeout: 20_000,
    });
    return JSON.parse(result.stdout);
  }
  return { directory, selected, tools, log, fallbackPath, fallbackMarker, inspect };
}

test('selected absolute Git path with spaces supports discovery and snapshots without Git on PATH', async t => {
  const f = await fixture(t);
  const result = await f.inspect(f.selected);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.repo.path, f.directory);
  assert.deepEqual(result.state.branches, ['main']);
  assert.equal(result.state.worktrees.length, 1);
  assert.equal(result.state.worktrees[0].unstaged, 1);
  assert.equal(result.state.worktrees[0].error, undefined);
  const calls = await readFile(f.log, 'utf8');
  assert.match(calls, /rev-parse --is-bare-repository/);
  assert.match(calls, /worktree list --porcelain -z/);
  assert.match(calls, /status --porcelain=v1/);
});

test('browser and developer workflows still use PATH when no selected Git is provided', async t => {
  const f = await fixture(t);
  const result = await f.inspect(undefined, f.fallbackPath);
  assert.equal(result.ok, true, result.message);
  await access(f.fallbackMarker);
});

test('missing or failed selected Git never falls back to another Git on PATH', async t => {
  const f = await fixture(t);
  const missing = await f.inspect(path.join(f.tools, 'missing git'), f.fallbackPath);
  assert.equal(missing.ok, false);
  assert.equal(missing.name, 'GitError');
  assert.match(missing.message, /无法运行 Git.*ENOENT/);
  const failing = path.join(f.tools, 'failing git');
  await writeFile(failing, '#!/bin/sh\nprintf "Selected Git could not start\\n" >&2\nexit 72\n', { mode: 0o700 });
  const failed = await f.inspect(failing, f.fallbackPath);
  assert.equal(failed.ok, false);
  assert.equal(failed.name, 'GitError');
  assert.equal(failed.exitCode, 72);
  assert.match(failed.message, /Selected Git could not start/);
  await assert.rejects(access(f.fallbackMarker), /ENOENT/);
});

test('invalid selected Git paths are rejected without running PATH fallback', async t => {
  const f = await fixture(t);
  for (const selected of ['', 'git', './git', `${f.selected}\n`, `${f.selected}\t`, `${f.selected}\x7f`, `${f.selected}\x85`]) {
    const result = await f.inspect(selected, f.fallbackPath);
    assert.equal(result.ok, false, JSON.stringify(selected));
    assert.equal(result.name, 'GitError');
    assert.match(result.message, /Git 路径无效.*重新检测/);
  }
  await assert.rejects(access(f.fallbackMarker), /ENOENT/);
});

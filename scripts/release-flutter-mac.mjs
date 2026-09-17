#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const output = path.join(root, 'output', 'releases', `v${version}`);
await fs.mkdir(output, { recursive: true });
const temporary = await fs.mkdtemp(path.join(output, '.package-'));
const folder = path.join(temporary, `WorktreeDesk-${version}-macOS-arm64`);
const bundle = path.join(folder, 'Worktree Desk Flutter.app');
const archive = `WorktreeDesk-${version}-macOS-arm64.zip`;

// Exercise the actual bundled runtime and server using disposable first-run data.
async function verifyFirstLaunch() {
  const backend = path.join(bundle, 'Contents', 'Resources', 'backend');
  const marker = JSON.parse(await fs.readFile(path.join(bundle, 'Contents', 'Resources', 'worktree-desk-flutter.json'), 'utf8'));
  if (marker.includesLocalSettings || marker.root || await fs.lstat(path.join(backend, 'defaults')).catch(() => null)) {
    throw new Error('分享版意外包含本机设置或本机项目路径，已停止打包。');
  }
  const dataDir = path.join(temporary, 'first-run-test');
  const child = spawn(path.join(backend, 'runtime', 'node'), [path.join(backend, 'scripts', 'flutter-backend.mjs')], {
    env: { ...process.env, WORKTREE_DESK_RESOURCE_ROOT: backend, WORKTREE_DESK_DATA_DIR: dataDir, WORKTREE_DESK_INITIAL_REPO: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  let spawnError;
  child.on('error', error => { spawnError = error; });
  const closed = new Promise(resolve => child.once('close', resolve));
  try {
    const deadline = Date.now() + 20000;
    while (!stdout.includes('\n')) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`分享版首次启动失败：${stderr}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const { port } = JSON.parse(stdout.trim());
    const origin = `http://127.0.0.1:${port}`;
    const { token } = await fetch(`${origin}/api/session`, { signal: AbortSignal.timeout(10000) }).then(response => response.json());
    const response = await fetch(`${origin}/api/repos`, { headers: { Origin: origin, 'X-Desk-Token': token }, signal: AbortSignal.timeout(10000) });
    const { repos } = await response.json();
    if (!response.ok || !Array.isArray(repos) || repos.length) throw new Error('分享版首次启动的仓库列表必须为空。');
  } finally {
    child.stdin.end();
    let timer;
    const result = await Promise.race([closed, new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), 10000); })]);
    clearTimeout(timer);
    if (result === 'timeout') { child.kill('SIGKILL'); await closed; throw new Error('临时测试服务未按时退出。'); }
    if (result !== 0) throw new Error(`临时测试服务退出失败：${stderr}`);
  }
  if (await fs.lstat(path.join(dataDir, 'server.lock')).catch(() => null)) throw new Error('首次启动测试未释放启动锁。');
  console.log('分享版验证通过：运行环境可独立启动，仓库列表为空，安全退出正常。');
}

try {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-flutter-mac.mjs'), '--output', bundle], { cwd: root, stdio: 'inherit' });
  await verifyFirstLaunch();
  await fs.copyFile(path.join(root, 'docs', 'MAC_INSTALL.md'), path.join(folder, '安装说明.md'));
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', folder, path.join(temporary, archive)], { stdio: 'inherit' });
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path.join(temporary, archive))) hash.update(chunk);
  const sha = `${hash.digest('hex')}  ${archive}\n`;
  await fs.rename(path.join(temporary, archive), path.join(output, archive));
  await fs.writeFile(path.join(output, 'SHA256SUMS.txt'), sha);
  await fs.copyFile(path.join(root, 'docs', 'MAC_INSTALL.md'), path.join(output, '安装说明.md'));
  console.log(`可分享的 App 压缩包：${path.join(output, archive)}`);
  console.log(`SHA-256：${sha.trim()}`);
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}

#!/usr/bin/env node
import { copyFile, mkdir, readFile, realpath, rename, rm, stat, lstat, writeFile, chmod, mkdtemp } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const root = await realpath(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const bundle = path.join(root, 'Worktree Desk.app');
const markerName = path.join('Contents', 'Resources', 'worktree-desk.json');
const bundleId = 'local.louis.worktree-desk';
const runtime = path.join(root, 'runtime');
const xml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
async function digest(filename) {
  try { const hash = createHash('sha256'); for await (const part of createReadStream(filename)) hash.update(part); return hash.digest('hex'); }
  catch { return null; }
}

if (process.platform !== 'darwin') throw new Error('启动器生成需要 macOS。');
async function verifyExistingBundle() {
  const existing = await lstat(bundle).catch(() => null);
  if (!existing) return;
  const marker = await readFile(path.join(bundle, markerName), 'utf8').then(JSON.parse).catch(() => null);
  if (!existing.isDirectory() || existing.isSymbolicLink() || marker?.bundleId !== bundleId || marker?.root !== root) throw new Error(`已有同名入口，无法确认属于本工具，已保留：${bundle}`);
}
await verifyExistingBundle();
await mkdir(runtime, { recursive: true });
const runtimeNode = path.join(runtime, 'node');
let runtimeValid = false;
try { execFileSync('/usr/bin/codesign', ['--verify', runtimeNode], { stdio: 'pipe' }); runtimeValid = true; } catch {}
if (!runtimeValid || await digest(process.execPath) !== await digest(runtimeNode)) {
  const nextNode = path.join(runtime, `.node-${process.pid}`);
  try {
    await copyFile(process.execPath, nextNode);
    await chmod(nextNode, 0o755);
    // Sign only this project's copied runtime; never alter the source Node installation.
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'local.louis.worktree-desk.node', nextNode], { stdio: 'pipe' });
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', nextNode], { stdio: 'pipe' });
    await rename(nextNode, runtimeNode);
  } finally { await rm(nextNode, { force: true }); }
}
const license = path.resolve(path.dirname(process.execPath), '..', 'LICENSE');
if (await stat(license).catch(() => null)) await copyFile(license, path.join(runtime, 'NODE_LICENSE'));
await writeFile(path.join(runtime, 'VERSION'), `Node.js ${process.version} (${process.platform}-${process.arch})\n`);
const staging = path.join(root, `.Worktree Desk-${process.pid}.app`);
const cache = await mkdtemp(path.join(os.tmpdir(), 'worktree-desk-swift-'));
try {
  await mkdir(path.join(staging, 'Contents', 'MacOS'), { recursive: true });
  await mkdir(path.join(staging, 'Contents', 'Resources'), { recursive: true });
  execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-module-cache-path', cache,
    path.join(root, 'scripts', 'WorktreeDesk.swift'), '-o', path.join(staging, 'Contents', 'MacOS', 'WorktreeDesk'), '-framework', 'Cocoa'], { stdio: 'pipe' });
  const values = { CFBundleIdentifier: bundleId, CFBundleName: 'Worktree Desk', CFBundleDisplayName: 'Worktree Desk',
    CFBundleShortVersionString: '1.0.0', CFBundleVersion: '1', CFBundleExecutable: 'WorktreeDesk', CFBundlePackageType: 'APPL',
    NSHighResolutionCapable: true, WorktreeDeskRoot: root, LSMinimumSystemVersion: '13.0',
    NSDocumentsFolderUsageDescription: 'Worktree Desk 需要读取您选择的 Documents 本地 Git 仓库；写操作仅在您启用管理并逐项确认后执行。' };
  await writeFile(path.join(staging, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${Object.entries(values).map(([key, value]) => `<key>${key}</key>${typeof value === 'boolean' ? `<${value}/>` : `<string>${xml(value)}</string>`}`).join('')}</dict></plist>\n`);
  await writeFile(path.join(staging, markerName), JSON.stringify({ bundleId, root, version: '1.0.0' }, null, 2));
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', bundleId, staging], { stdio: 'pipe' });
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', staging], { stdio: 'pipe' });
  // Only an earlier version bearing this tool's exact ownership marker may be replaced.
  await verifyExistingBundle();
  await rm(bundle, { recursive: true, force: true });
  await rename(staging, bundle);
  process.stdout.write(`已生成：${bundle}\n运行环境已保存在：${runtime}\n`);
} finally {
  await rm(staging, { recursive: true, force: true });
  await rm(cache, { recursive: true, force: true });
}

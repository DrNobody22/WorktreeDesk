import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export async function flutterSdk(root, env = process.env) {
  const candidates = env.FLUTTER_ROOT
    ? [path.join(env.FLUTTER_ROOT, 'bin', 'flutter')]
    : [path.join(root, '.tooling', 'flutter', 'bin', 'flutter'),
      ...(env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, 'flutter'))];
  for (const candidate of candidates) {
    try {
      const executable = await fs.realpath(candidate);
      if ((await fs.stat(executable)).isFile()) return path.dirname(path.dirname(executable));
    } catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
  }
  throw new Error('找不到 Flutter SDK。请将 flutter 加入 PATH，或设置 FLUTTER_ROOT；参见 flutter_app/README.md。');
}

export function flutterEnv(root) {
  return { ...process.env, PUB_CACHE: process.env.PUB_CACHE || path.join(root, '.tooling', 'pub-cache'), FLUTTER_SUPPRESS_ANALYTICS: 'true' };
}

export async function nodeRuntime() {
  const executable = await fs.realpath(process.execPath);
  // A Homebrew runtime can depend on libraries absent on the recipient's Mac.
  const linked = execFileSync('/usr/bin/otool', ['-L', executable], { encoding: 'utf8' })
    .split('\n').slice(1).map(line => line.trim().split(' (')[0]).filter(Boolean);
  if (linked.some(library => !library.startsWith('/usr/lib/') && !library.startsWith('/System/Library/'))) {
    throw new Error('当前 Node 依赖额外动态库，不能独立分发。请使用 nodejs.org 的 macOS arm64 官方二进制包运行此构建。');
  }
  const prefix = path.dirname(path.dirname(executable));
  const licenses = [process.env.NODE_LICENSE, path.join(prefix, 'LICENSE'), path.join(prefix, 'share', 'doc', 'node', 'LICENSE')].filter(Boolean);
  for (const license of licenses) {
    try {
      if ((await fs.stat(license)).isFile()) return { executable, license };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  throw new Error('找不到 Node LICENSE。请使用 nodejs.org 官方二进制包，或通过 NODE_LICENSE 指定该 Node 版本的完整许可证文件。');
}

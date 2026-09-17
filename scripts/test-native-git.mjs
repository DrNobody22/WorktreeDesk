import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.platform !== 'darwin') {
  throw new Error('Native Git setup tests require macOS.');
}
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'worktree-native-git-test-'));
try {
  const executable = path.join(temporary, 'git-support-tests');
  execFileSync('/usr/bin/xcrun', ['swiftc', '-module-cache-path', path.join(temporary, 'cache'),
    path.join(root, 'flutter_app/macos/Runner/GitSupport.swift'),
    path.join(root, 'flutter_app/native/GitSupportTests.swift'), '-o', executable], {stdio: 'inherit'});
  execFileSync(executable, process.argv.slice(2), {stdio: 'inherit'});
} finally {
  await fs.rm(temporary, {recursive: true, force: true});
}

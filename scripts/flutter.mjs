#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { flutterSdk, flutterEnv } from './flutter-tools.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sdk = await flutterSdk(root);
const result = spawnSync(path.join(sdk, 'bin', 'flutter'), process.argv.slice(2), {
  cwd: path.join(root, 'flutter_app'), env: flutterEnv(root), stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

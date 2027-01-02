#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const distFile = path.join(__dirname, 'dist', 'websdr-server.mjs');
const watchDirs = [
  path.join(__dirname, 'src'),
  path.join(repoRoot, 'src', 'remote'),
];

function newestMtimeMs(dir) {
  if (!fs.existsSync(dir)) return 0;
  let newest = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    const st = fs.statSync(full);
    if (st.mtimeMs > newest) newest = st.mtimeMs;
  }
  return newest;
}

const latestSrcMs = Math.max(...watchDirs.map(newestMtimeMs));
const needsBuild = !fs.existsSync(distFile) || latestSrcMs > fs.statSync(distFile).mtimeMs;

if (needsBuild) {
  const build = spawnSync(process.execPath, [path.join(__dirname, 'build.mjs')], {
    stdio: 'inherit',
  });
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

const nodeFlags = [];
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (typeof globalThis.WebSocket === 'undefined' && nodeMajor === 20) {
  nodeFlags.push('--experimental-websocket');
}

const res = spawnSync(
  process.execPath,
  [...nodeFlags, distFile, ...process.argv.slice(2)],
  { stdio: 'inherit' },
);
process.exit(res.status ?? 0);

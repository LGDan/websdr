#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const entry = path.join(__dirname, 'src', 'index.ts');
const outFile = path.join(__dirname, 'dist', 'websdr-server.mjs');

const candidates = [
  path.join(__dirname, 'node_modules', '.bin', 'esbuild'),
  path.join(repoRoot, 'node_modules', '.bin', 'esbuild'),
];

const esbuildBin = candidates.find((p) => fs.existsSync(p));
if (!esbuildBin) {
  console.error(
    'Could not find esbuild binary. Run "cd server && npm install" first.',
  );
  process.exit(1);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });

execFileSync(
  esbuildBin,
  [
    entry,
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--target=node20',
    '--external:node-datachannel',
    '--external:node-datachannel/polyfill',
    '--external:usb',
    `--outfile=${outFile}`,
  ],
  { stdio: 'inherit', cwd: repoRoot },
);

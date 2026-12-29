import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { monikerFromHash, type BuildInfo } from '../src/utils/buildStamp';

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.json',
  '.webmanifest',
  '.svg',
]);

function collectFilesRecursive(dirAbs: string, out: string[]): void {
  if (!fs.existsSync(dirAbs)) return;
  const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
}

/**
 * Computes a deterministic SHA-256 hash over all tracked source files
 * (normalized to LF line endings and sorted by POSIX relative path) and
 * derives a stable `<adjective>-<noun>` build moniker.
 */
export function computeSourceBuildInfo(rootDir: string, mode: string): BuildInfo {
  const pkgPath = path.join(rootDir, 'package.json');
  let appVersion = '0.1.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (pkg.version) appVersion = pkg.version;
  } catch {
    // fallback version
  }

  const files: string[] = [];
  collectFilesRecursive(path.join(rootDir, 'src'), files);
  for (const rel of ['index.html', 'package.json', 'public/manifest.webmanifest']) {
    const abs = path.join(rootDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      files.push(abs);
    }
  }

  const normalized = files
    .map((abs) => ({
      abs,
      rel: path.relative(rootDir, abs).split(path.sep).join('/'),
    }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const hash = createHash('sha256');
  for (const item of normalized) {
    hash.update(item.rel);
    hash.update('\0');
    const ext = path.extname(item.abs).toLowerCase();
    if (TEXT_EXTENSIONS.has(ext)) {
      const text = fs.readFileSync(item.abs, 'utf8').replace(/\r\n/g, '\n');
      hash.update(text, 'utf8');
    } else {
      hash.update(fs.readFileSync(item.abs));
    }
    hash.update('\0');
  }

  const fullHash = hash.digest('hex');
  const { moniker, shortHash, accentHue } = monikerFromHash(fullHash);
  return {
    appVersion,
    moniker,
    shortHash,
    fullHash,
    accentHue,
    fileCount: normalized.length,
    builtAtIso: new Date().toISOString(),
    mode,
  };
}

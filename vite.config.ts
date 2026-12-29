import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { computeSourceBuildInfo } from './scripts/buildHash';
import type { BuildInfo } from './src/utils/buildStamp';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

function websdrBuildStampPlugin(mode: string, initialInfo: BuildInfo): Plugin {
  return {
    name: 'websdr-build-stamp',
    buildStart() {
      if (mode === 'production') {
        console.log(
          `[WebSDR] Build moniker: ${initialInfo.moniker} (${initialInfo.shortHash}, ${initialInfo.fileCount} source files)`,
        );
      }
    },
    handleHotUpdate(ctx) {
      const rel = path.relative(ROOT_DIR, ctx.file).split(path.sep).join('/');
      if (rel.startsWith('src/') || rel === 'index.html' || rel === 'package.json') {
        const updated = computeSourceBuildInfo(ROOT_DIR, mode);
        ctx.server.ws.send({
          type: 'custom',
          event: 'websdr:build-info',
          data: updated,
        });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const rawBase = env.VITE_BASE_PATH || '/';
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const buildInfo = computeSourceBuildInfo(ROOT_DIR, mode);

  return {
    base,
    define: {
      __WEBSDR_BUILD_INFO__: JSON.stringify(buildInfo),
    },
    plugins: [react(), websdrBuildStampPlugin(mode, buildInfo)],
    optimizeDeps: {
      exclude: ['@axonkit/audio-codecs-js'],
    },
    server: {
      headers: {
        // Enable SharedArrayBuffer if needed in future DSP upgrades
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    },
    worker: {
      format: 'es',
    },
  };
});

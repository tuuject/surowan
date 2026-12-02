import { readFileSync } from 'node:fs';
import path from 'node:path';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

// Only the two local dev origins may have their Origin rewritten to the API
// target. Anything else is left untouched so the backend origin check rejects
// it (server.ts compares the origin host with the forwarded Host host).
const ALLOWED_ORIGINS = ['http://localhost:5273', 'http://127.0.0.1:5273'];

/**
 * Agentation is licensed under PolyForm Shield 1.0.0, which requires every
 * distribution to include a copy of its license. Bundling drops the package's
 * own files, so the build ships the text beside the chunks; a missing file
 * fails the build rather than producing a bundle without it.
 */
function bundledLicenses(): Plugin {
  return {
    name: 'surowan-bundled-licenses',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/agentation.txt',
        source: readFileSync(path.join(import.meta.dirname, 'node_modules', 'agentation', 'LICENSE'), 'utf8'),
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, 'ADMIN_API_TARGET');
  const adminApiTarget = env.ADMIN_API_TARGET ?? 'http://127.0.0.1:8787';
  const apiTargetOrigin = new URL(adminApiTarget).origin;

  return {
    plugins: [
      // Must come before react() so the generated route files are transformed by it.
      tanstackRouter({ target: 'react', autoCodeSplitting: true }),
      react(),
      bundledLicenses(),
    ],
    resolve: {
      // Keep the `@/` alias from tsconfig.json available in the dev server;
      // Vite needs the mapping here.
      alias: { '@': path.resolve(import.meta.dirname, 'src') },
    },
    server: {
      port: 5273,
      // The API only accepts this origin; on another port every write is refused.
      strictPort: true,
      host: '127.0.0.1',
      proxy: {
        // `/api/` with the slash: a bare `/api` prefix also swallows the
        // `/api-keys` page route and serves the backend's 404 instead of the SPA.
        '/api/': {
          target: adminApiTarget,
          // Forward the request with the target's host so Host and Origin agree.
          changeOrigin: true,
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, req) => {
              const origin = req.headers.origin;
              if (origin !== undefined && ALLOWED_ORIGINS.includes(origin)) {
                proxyReq.setHeader('origin', apiTargetOrigin);
              }
            });
          },
        },
      },
    },
  };
});

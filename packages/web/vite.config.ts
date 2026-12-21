import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const PROXY_TARGET = 'http://localhost:8787';
const PROXY_PREFIX_PATHS = ['/api', '/webhooks', '/.well-known', '/openapi.json'];

const proxy = Object.fromEntries([
  ...PROXY_PREFIX_PATHS.map((path) => [
    path,
    { target: PROXY_TARGET, changeOrigin: true },
  ] as const),
  // Only proxy the actual proof/card asset endpoints; `/c/alice` must fall through to the SPA.
  ['^/c/[^/]+/(proof\\.json|card\\.svg)$', { target: PROXY_TARGET, changeOrigin: true }],
]);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: false,
    proxy,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@tanstack')) return 'vendor-query';
          if (id.includes('lucide-react')) return 'vendor-icons';
          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/scheduler/') ||
            id.includes('react-router')
          ) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/harness.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});

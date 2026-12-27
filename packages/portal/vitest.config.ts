/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import { mcpServerSourceAlias } from './mcp-server-source.mjs';

// The Worker imports a .wasm file as a compiled WebAssembly.Module (the
// Cloudflare Vite plugin does that in the build). Tests get the same from disk.
const wasmModules = {
  name: 'wasm-modules',
  // Before Vite's own handling, which gives the file's URL.
  enforce: 'pre' as const,
  load(id: string) {
    if (!id.endsWith('.wasm')) return null;
    return `import { readFileSync } from 'node:fs';\nexport default new WebAssembly.Module(readFileSync(${JSON.stringify(id)}));`;
  },
};

export default defineConfig({
  plugins: [wasmModules],
  resolve: { alias: [mcpServerSourceAlias] },
  test: {
    // Unit + integration tests live next to the code under __tests__/.
    include: ['src/**/__tests__/**/*.test.ts', 'src/**/*.test.ts'],
    // Avoid running the Playwright spec files (separate runner).
    exclude: ['**/node_modules/**', 'tests/e2e/**'],
    environment: 'node',
    // Preview inlines site-template base CSS with `?raw`; keep those imports real.
    css: { include: [/site-template\/src\/styles\/.*\.css/] },
    setupFiles: ['./vitest.setup.ts'],
    // Dependencies run unbundled in Node, which cannot import .wasm: these go through the plugin above.
    server: { deps: { inline: [/\.wasm$/] } },
    // Work that outlives a request (audit, key use) can log after its test file
    // has ended. Sent through the runner, such a line fails the whole run.
    disableConsoleIntercept: true,
    // The fixtures-backed datastore writes to a per-test temp dir, so we
    // can run tests in parallel safely.
    coverage: {
      provider: 'v8',
      include: ['src/lib/**/*.ts', 'src/pages/api/**/*.ts'],
      exclude: ['**/__tests__/**', '**/*.test.ts'],
      thresholds: {
        // Soft thresholds — we're starting from zero. Bump as coverage
        // grows. Failing CI on a 1% dip is more annoying than useful.
        statements: 0,
        branches: 0,
        functions: 0,
        lines: 0,
      },
    },
  },
});

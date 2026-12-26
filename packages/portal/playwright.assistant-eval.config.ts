import { defineConfig, devices } from '@playwright/test';
import { LOCAL_WORKER_VARS } from './playwright.config';

/**
 * Assistant evaluation (tests/assistant-eval): real conversations with the
 * built-in assistant in the local Worker, measured against the page-building
 * rules. Unlike the E2E suite it calls Anthropic and costs money, so it runs
 * only by hand: `ANTHROPIC_API_KEY=… npm run test:assistant-eval`. See
 * docs/testing.md.
 */
const port = new URL(process.env.TYPEROLL_E2E_PORTAL_URL ?? 'http://127.0.0.1:4322').port || '4322';
// The same Worker as local E2E, reaching Anthropic itself instead of the suite's stub.
const { ANTHROPIC_BASE_URL: _stub, ...local } = LOCAL_WORKER_VARS;
// Draft storage for uploaded pictures, served by the suite itself at R2_LOCAL_ENDPOINT (site-build.spec.ts).
const vars = { ...local, R2_ACCOUNT_ID: 'a'.repeat(32), R2_BUCKET: 'eval-public', R2_PRIVATE_BUCKET: 'eval-drafts', R2_ACCESS_KEY_ID: 'synthetic', R2_SECRET_ACCESS_KEY: 'synthetic', R2_PUBLIC_BASE_URL: 'http://127.0.0.1:4330/eval-public' };

export default defineConfig({
  testDir: './tests/assistant-eval',
  timeout: 20 * 60_000,
  workers: 1,
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${port}`, trace: 'off' },
  webServer: {
    command: `node ./tests/e2e/start-worker.mjs ${port}`,
    url: `http://127.0.0.1:${port}/api/healthz`,
    reuseExistingServer: false,
    timeout: 360_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { TYPEROLL_E2E_WORKER_VARS: JSON.stringify(vars) },
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
  globalSetup: './tests/e2e/global-setup.ts',
});

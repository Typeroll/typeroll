import { describe, expect, it } from 'vitest';
import {
  CORE_VERSION,
  DATA_SCHEMA_VERSION,
  EXTENSION_HOST_PROTOCOL_VERSION,
  EXTENSION_RUNTIME_VERSION,
  SITE_TEMPLATE_CAPABILITIES,
} from '@typeroll/shared';
import { VERSION as MCP_VERSION } from '@typeroll/mcp-server/version';
import { readinessReport } from '../../lib/readiness';
import { releaseManifest } from '../../lib/release';

function productionPortalEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    STORE_JURISDICTION: 'eu',
    AUTH_SECRET: 'test-only-auth-secret-0123456789abcdef',
    ACCOUNT_EMAIL: '{"type":"postmark","from":"Typeroll <no-reply@example.test>","config":{}}',
    PORTAL_PUBLIC_URL: 'https://portal.example.test',
    FORMS_HMAC_SECRET: 'test-only-secret',
    TYPEROLL_SCHEDULER: 'durable_object',
  };
}

describe('release manifest', () => {
  it('reports independently versioned artifact surfaces and identity', () => {
    expect(releaseManifest({
      SERVICE_ROLE: 'forms',
      TYPEROLL_SOURCE_SHA: 'abc123',
      TYPEROLL_BUNDLE_DIGEST: 'sha256:deadbeef',
    })).toEqual({
      core_version: CORE_VERSION,
      data_schema_version: DATA_SCHEMA_VERSION,
      data_schema_readable: { min: 2, max: 2 },
      template_capabilities_version: SITE_TEMPLATE_CAPABILITIES.template_capabilities_version,
      extension_host_protocol_version: EXTENSION_HOST_PROTOCOL_VERSION,
      extension_runtime_version: EXTENSION_RUNTIME_VERSION,
      mcp_version: MCP_VERSION,
      source_sha: 'abc123',
      bundle_digest: 'sha256:deadbeef',
      service_role: 'forms',
    });
  });
});

describe('readiness report', () => {
  it('passes a fully configured production portal', async () => {
    const report = await readinessReport(productionPortalEnv(), async () => undefined, 'durable_object');

    expect(report.ready).toBe(true);
    expect(report.role).toBe('portal');
    expect(report.checks.find((check) => check.name === 'deploy_queue')?.detail).toBe('durable_object');
    expect(report.checks.find((check) => check.name === 'datastore_runtime')).toMatchObject({ state: 'pass', detail: 'durable_object (eu)' });
  });

  it('refuses development stores and a store outside the EU jurisdiction in production', async () => {
    for (const backend of ['fixtures', 'sqlite'] as const) {
      const report = await readinessReport(productionPortalEnv(), async () => undefined, backend);
      expect(report.ready).toBe(false);
      expect(report.checks.find((check) => check.name === 'datastore_runtime')).toMatchObject({ state: 'fail', required: true });
    }
    const unscoped = await readinessReport({ ...productionPortalEnv(), STORE_JURISDICTION: 'none' }, async () => undefined, 'durable_object');
    expect(unscoped.ready).toBe(false);
    expect(unscoped.checks.find((check) => check.name === 'datastore_runtime')?.detail).toContain('not allowed');
    const unknown = await readinessReport({ ...productionPortalEnv(), STORE_JURISDICTION: 'fedramp' }, async () => undefined, 'durable_object');
    expect(unknown.ready).toBe(false);
    expect(unknown.checks.find((check) => check.name === 'datastore_runtime')?.detail).toBe('STORE_JURISDICTION fedramp is not allowed; deployed stores use eu or global');
  });

  it('accepts a deployed store without a jurisdiction when the installation chose global', async () => {
    const report = await readinessReport({ ...productionPortalEnv(), STORE_JURISDICTION: 'global' }, async () => undefined, 'durable_object');

    expect(report.ready).toBe(true);
    expect(report.checks.find((check) => check.name === 'datastore_runtime')).toMatchObject({ state: 'pass', detail: 'durable_object (global)' });
  });

  it('accepts an unscoped store only for local workerd on a localhost portal', async () => {
    const report = await readinessReport({ ...productionPortalEnv(), STORE_JURISDICTION: 'none', PORTAL_PUBLIC_URL: 'http://localhost:8799' }, async () => undefined, 'durable_object');

    expect(report.ready).toBe(true);
    expect(report.checks.find((check) => check.name === 'datastore_runtime')?.detail).toBe('durable_object (local, no jurisdiction)');
  });

  it('accepts fixtures in development', async () => {
    const report = await readinessReport({ NODE_ENV: 'development' }, async () => undefined, 'fixtures');

    expect(report.checks.find((check) => check.name === 'datastore_runtime')).toMatchObject({ state: 'pass', required: false, detail: 'fixtures' });
  });

  it('reports whether the publisher GitHub App is configured without making it a requirement', async () => {
    const without = await readinessReport(productionPortalEnv(), async () => undefined, 'durable_object');
    expect(without.ready).toBe(true);
    expect(without.checks.find((check) => check.name === 'publishing_github_app')).toEqual({ name: 'publishing_github_app', state: 'disabled', required: false, detail: 'not configured' });

    const app = {
      TYPEROLL_PUBLISH_GITHUB_APP_ID: '123',
      TYPEROLL_PUBLISH_GITHUB_APP_SLUG: 'my-publisher',
      TYPEROLL_PUBLISH_GITHUB_CLIENT_ID: 'Iv1.client',
      TYPEROLL_PUBLISH_GITHUB_CLIENT_SECRET: 'client-secret-value',
      TYPEROLL_PUBLISH_GITHUB_PRIVATE_KEY: 'private-key-value',
    };
    const configured = await readinessReport({ ...productionPortalEnv(), ...app }, async () => undefined, 'durable_object');
    expect(configured.checks.find((check) => check.name === 'publishing_github_app')).toMatchObject({ state: 'pass', detail: 'configured' });
    expect(JSON.stringify(configured)).not.toContain('client-secret-value');

    const forms = await readinessReport({ ...productionPortalEnv(), SERVICE_ROLE: 'forms' }, async () => undefined, 'durable_object');
    expect(forms.checks.some((check) => check.name === 'publishing_github_app')).toBe(false);
  });

  it('rejects an auth secret that is too short', async () => {
    const report = await readinessReport({ ...productionPortalEnv(), AUTH_SECRET: 'short' }, async () => undefined, 'durable_object');

    expect(report.ready).toBe(false);
    expect(report.checks.find((check) => check.name === 'identity')).toMatchObject({ state: 'fail', detail: 'AUTH_SECRET must be at least 32 characters' });
    expect(JSON.stringify(report)).not.toContain('short');
  });

  it('applies production requirements to a deployed Worker without NODE_ENV', async () => {
    const report = await readinessReport({ TYPEROLL_RUNTIME: 'workers', STORE_JURISDICTION: 'eu', TYPEROLL_SCHEDULER: 'durable_object' }, async () => undefined, 'durable_object');
    expect(report.ready).toBe(false);
    for (const name of ['identity', 'account_email', 'portal_public_url', 'forms_signing']) {
      expect(report.checks.find((check) => check.name === name), name).toMatchObject({ state: 'fail', required: true });
    }
    const local = await readinessReport({ TYPEROLL_RUNTIME: 'workers', STORE_JURISDICTION: 'none', TYPEROLL_SCHEDULER: 'durable_object', PORTAL_PUBLIC_URL: 'http://127.0.0.1:4322' }, async () => undefined, 'durable_object');
    expect(local.ready).toBe(true);
  });

  it('reports missing production requirements without exposing their values', async () => {
    const report = await readinessReport({ NODE_ENV: 'production' }, async () => undefined, 'fixtures');

    expect(report.ready).toBe(false);
    expect(report.checks.filter((check) => check.state === 'fail').map((check) => check.name)).toEqual([
      'datastore_runtime',
      'identity',
      'account_email',
      'portal_public_url',
      'forms_signing',
      'deploy_queue',
    ]);
    expect(JSON.stringify(report)).not.toContain('test-only-secret');
    expect(JSON.stringify(report)).not.toContain('test-only-auth-secret');
  });

  it('fails when the datastore probe is unreachable', async () => {
    const report = await readinessReport(productionPortalEnv(), async () => {
      throw new Error('credential detail that must not escape');
    }, 'durable_object');

    expect(report.ready).toBe(false);
    expect(report.checks.at(-1)).toEqual({
      name: 'datastore',
      state: 'fail',
      required: true,
      detail: 'unreachable',
    });
    expect(JSON.stringify(report)).not.toContain('credential detail');
  });

  it('does not require browser or deploy configuration for the forms role', async () => {
    const report = await readinessReport({
      NODE_ENV: 'production',
      SERVICE_ROLE: 'forms',
      FORMS_HMAC_SECRET: 'test-only-secret',
    }, async () => undefined, 'durable_object');

    expect(report.ready).toBe(true);
    expect(report.checks.some((check) => check.name === 'identity')).toBe(false);
    expect(report.checks.find((check) => check.name === 'deploy_queue')?.state).toBe('disabled');
  });

  it('requires the durable scheduler in production and accepts local timers in development', async () => {
    const local = await readinessReport({ ...productionPortalEnv(), TYPEROLL_SCHEDULER: 'local' }, async () => undefined, 'durable_object');
    expect(local.ready).toBe(false);
    expect(local.checks.find((check) => check.name === 'deploy_queue')).toMatchObject({ state: 'fail', required: true });
    const typo = await readinessReport({ ...productionPortalEnv(), TYPEROLL_SCHEDULER: 'cloud_tasks' }, async () => undefined, 'durable_object');
    expect(typo.checks.find((check) => check.name === 'deploy_queue')).toMatchObject({ state: 'fail', detail: 'unsupported TYPEROLL_SCHEDULER cloud_tasks' });
    const development = await readinessReport({ NODE_ENV: 'development' }, async () => undefined);
    expect(development.checks.find((check) => check.name === 'deploy_queue')).toMatchObject({ state: 'pass', detail: 'local' });
  });
});

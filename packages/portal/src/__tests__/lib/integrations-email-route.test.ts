// The admin email-connector route encrypts secrets, masks them on read, and
// gates on admin permission. Cookie-auth dev session lands in org 'default'.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import dns from 'node:dns/promises';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { paths } from '@typeroll/shared';
import type { Site, SiteIntegrations } from '@typeroll/shared';

const ORG = 'default';
const SITE = 'mysite';

async function setup() {
  makeTmpFixtures();
  await resetDatastore();
  process.env.INTEGRATIONS_SECRET_KEY = 'unit-test-integrations-key-please-change-32+chars';
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), {
    name: 'My Site', created_at: new Date().toISOString(),
  } satisfies Partial<Site>);
}

// The dev session (no Firebase) is admin on org 'default'. requireSiteAccess
// reads cookies via a stub; loadSiteContext uses the dev fallback.
const cookies = { get: () => undefined } as any;
const locals = {} as any;

async function callPut(body: unknown): Promise<Response> {
  const mod = await import('../../pages/api/sites/[siteId]/integrations/email');
  const req = new Request(`http://localhost/api/sites/${SITE}/integrations/email`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return mod.PUT({ request: req, cookies, params: { siteId: SITE }, locals } as any) as Promise<Response>;
}
async function callGet(): Promise<Response> {
  const mod = await import('../../pages/api/sites/[siteId]/integrations/email');
  const req = new Request(`http://localhost/api/sites/${SITE}/integrations/email`);
  return mod.GET({ request: req, cookies, params: { siteId: SITE }, locals } as any) as Promise<Response>;
}

describe('integrations/email admin route', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '203.0.113.25', family: 4 }] as never);
    await setup();
  });

  it('encrypts the SMTP password and masks it on read', async () => {
    const put = await callPut({
      type: 'smtp', from: 'Site <a@b.com>',
      config: { host: 'smtp.x.com', port: 587, secure: false, user: 'u', password: 'super-secret' },
    });
    expect(put.status).toBe(200);

    // Stored password is ciphertext, never plaintext.
    const { getStore } = await import('../../lib/datastore');
    const doc = await getStore().getDoc<SiteIntegrations>(paths.integrations(ORG, SITE));
    const enc = doc!.email!.config.password_enc as string;
    expect(enc.startsWith('v1.')).toBe(true);
    expect(enc).not.toContain('super-secret');
    const { decryptSecret } = await import('../../lib/secret-crypto');
    expect(decryptSecret(enc)).toBe('super-secret');
    // Non-secret fields stored plainly.
    expect(doc!.email!.config.host).toBe('smtp.x.com');
    expect(doc!.email!.config.port).toBe(587);

    // GET never returns the secret.
    const got = await (await callGet()).json();
    expect(got.email.config.password.set).toBe(true);
    expect(got.providers.map((p: { type: string }) => p.type)).toContain('postmark');
    expect(JSON.stringify(got)).not.toContain('super-secret');
  });

  it('keeps the stored secret when the mask sentinel is re-sent', async () => {
    await callPut({
      type: 'smtp', from: 'Site <a@b.com>',
      config: { host: 'smtp.x.com', port: 587, secure: false, user: 'u', password: 'pw1' },
    });
    // Re-save with no new password (UI echoes the mask).
    await callPut({
      type: 'smtp', from: 'Updated <a@b.com>',
      config: { host: 'smtp.x.com', port: 587, secure: false, user: 'u', password: '••••••••' },
    });
    const { getStore } = await import('../../lib/datastore');
    const { decryptSecret } = await import('../../lib/secret-crypto');
    const doc = await getStore().getDoc<SiteIntegrations>(paths.integrations(ORG, SITE));
    expect(decryptSecret(doc!.email!.config.password_enc as string)).toBe('pw1');
    expect(doc!.email!.from).toBe('Updated <a@b.com>');
  });

  it('rejects an unknown connector type', async () => {
    const res = await callPut({ type: 'mailgun', from: 'a@b.com', config: {} });
    expect(res.status).toBe(400);
  });

  it('requires a Postmark token on first save', async () => {
    const res = await callPut({ type: 'postmark', from: 'a@b.com', config: {} });
    expect(res.status).toBe(400);
  });

  it('503s when the encryption key is unconfigured', async () => {
    delete process.env.INTEGRATIONS_SECRET_KEY;
    const res = await callPut({
      type: 'smtp', from: 'a@b.com',
      config: { host: 'h', port: 25, secure: false, user: '', password: 'x' },
    });
    expect(res.status).toBe(503);
  });
});

describe('integrations/email secret reuse', () => {
  const smtp = { host: 'smtp.x.com', port: 587, secure: false, user: 'u' };
  async function storedEmail() {
    const { getStore } = await import('../../lib/datastore');
    return (await getStore().getDoc<SiteIntegrations>(paths.integrations(ORG, SITE)))!.email!;
  }
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '203.0.113.25', family: 4 }] as never);
    await setup();
    expect((await callPut({ type: 'smtp', from: 'a@b.com', config: { ...smtp, password: 'pw1' } })).status).toBe(200);
  });

  it.each([
    ['host', { host: 'relay.attacker.test' }],
    ['port', { port: 2525 }],
    ['user', { user: 'other' }],
    ['security mode', { port: 465, secure: true }],
  ])('refuses to reuse the stored password when the %s changes', async (_field, change) => {
    const res = await callPut({ type: 'smtp', from: 'a@b.com', config: { ...smtp, ...change, password: '••••••••' } });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('email_secret_required');
    const { decryptSecret } = await import('../../lib/secret-crypto');
    const email = await storedEmail();
    expect(email.config.host).toBe('smtp.x.com');
    expect(decryptSecret(email.config.password_enc as string)).toBe('pw1');
  });

  it('refuses a provider change without the new provider secret', async () => {
    const res = await callPut({ type: 'postmark', from: 'a@b.com', config: {} });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('email_secret_required');
  });

  it('keeps the stored password when the connection fields are unchanged', async () => {
    expect((await callPut({ type: 'smtp', from: 'New <a@b.com>', config: smtp })).status).toBe(200);
    const { decryptSecret } = await import('../../lib/secret-crypto');
    expect(decryptSecret((await storedEmail()).config.password_enc as string)).toBe('pw1');
  });

  it('accepts changed connection fields with a new password', async () => {
    expect((await callPut({ type: 'smtp', from: 'a@b.com', config: { ...smtp, host: 'relay.x.com', password: 'pw2' } })).status).toBe(200);
    const { decryptSecret } = await import('../../lib/secret-crypto');
    const email = await storedEmail();
    expect(email.config.host).toBe('relay.x.com');
    expect(decryptSecret(email.config.password_enc as string)).toBe('pw2');
  });

  it('returns the same code through the v1 API', async () => {
    const { createApiKey } = await import('../../lib/api-keys');
    const { token } = await createApiKey({ orgId: ORG, siteId: null, name: 'Synthetic automation', createdBy: 'owner@example.test' });
    const mod = await import('../../pages/api/v1/sites/[siteId]/integrations/email');
    const req = new Request(`http://localhost/api/v1/sites/${SITE}/integrations/email`, {
      method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: 'smtp', from: 'a@b.com', config: { ...smtp, host: 'relay.attacker.test' } }),
    });
    const res = await mod.PUT({ request: req, params: { siteId: SITE } } as any) as Response;
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('email_secret_required');
  });
});

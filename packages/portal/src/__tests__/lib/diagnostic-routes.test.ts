import { describe, expect, it } from 'vitest';
import { GET as health } from '../../pages/api/healthz';
import { GET as version } from '../../pages/api/version';

describe('public diagnostic routes', () => {
  it('exposes a cache-free liveness response without touching dependencies', async () => {
    const response = await health({} as never);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('exposes the public release contract without secrets', async () => {
    const response = await version({ request: new Request('https://portal.test/api/version') } as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.core_version).toBeTruthy();
    expect(body.data_schema_version).toBeTypeOf('number');
    expect(body.template_capabilities_version).toBeTruthy();
    expect(body.mcp_version).toBeTruthy();
    expect(body).not.toHaveProperty('firebase_service_account');
    // No signing key in tests: nothing to report, and never a private key.
    expect(body.site_transfer_hook_signing_key).toBeNull();
  });

  it('reports only the public half of the site transfer hook signing key', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const { d, x } = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const previous = process.env.SITE_TRANSFER_HOOK_SIGNING_KEY;
    try {
      process.env.SITE_TRANSFER_HOOK_SIGNING_KEY = JSON.stringify({ kty: 'OKP', crv: 'Ed25519', d, x, kid: 'k1' });
      const body = await (await version({ request: new Request('https://portal.test/api/version') } as never)).json();
      expect(body.site_transfer_hook_signing_key).toEqual({ kty: 'OKP', crv: 'Ed25519', x, kid: 'k1' });
      expect(JSON.stringify(body)).not.toContain(d);
      process.env.SITE_TRANSFER_HOOK_SIGNING_KEY = '{"kty":"OKP"}';
      expect((await (await version({ request: new Request('https://portal.test/api/version') } as never)).json()).site_transfer_hook_signing_key).toBe('invalid');
    } finally {
      if (previous === undefined) delete process.env.SITE_TRANSFER_HOOK_SIGNING_KEY;
      else process.env.SITE_TRANSFER_HOOK_SIGNING_KEY = previous;
    }
  });
});

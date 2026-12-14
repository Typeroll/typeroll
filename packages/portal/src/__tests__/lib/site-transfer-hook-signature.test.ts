// Signed site transfer hook events (lib/site-transfer/hook-signature.ts) and
// the bound-service hook that sends them.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  SITE_TRANSFER_HOOK_EVENT_TTL_SECONDS, SITE_TRANSFER_HOOK_EVENT_TYPE, SiteTransferHookSignatureError,
  signSiteTransferHookEvent, siteTransferHookSigningPublicKey, verifySiteTransferHookEvent,
} from '../../lib/site-transfer/hook-signature';
import {
  registerSiteTransferHook, runSiteTransferHooks, serviceSiteTransferHook,
  type SiteTransferEvent, type SiteTransferHookService, type SiteTransferServiceEvent,
} from '../../lib/site-transfer/hooks';

const ISSUER = 'https://portal.example.test';
const NOW = new Date('2026-12-14T10:00:00Z');
const event: SiteTransferEvent = {
  transfer_id: '00000000-0000-4000-8000-000000000001',
  from: { org_id: 'org-a', site_id: 'shop' },
  to: { org_id: 'org-b', site_id: 'shop' },
  uid: 'uid-1',
  installations: [{ id: 'inst-1', extension_id: 'com.typeroll.directory', developer_org_id: 'dev-org' }],
  completed_steps: ['freeze', 'unfreeze'],
};

type Jwk = JsonWebKey & { kid?: string };
let privateJwk: Jwk, publicJwk: Jwk, otherPrivateJwk: Jwk;

async function keyPair(kid: string): Promise<{ privateJwk: Jwk; publicJwk: Jwk }> {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const exported = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { privateJwk: { kty: 'OKP', crv: 'Ed25519', d: exported.d, x: exported.x, kid }, publicJwk: { kty: 'OKP', crv: 'Ed25519', x: exported.x, kid } };
}

beforeAll(async () => {
  ({ privateJwk, publicJwk } = await keyPair('2026-12'));
  otherPrivateJwk = (await keyPair('2026-12')).privateJwk;
});

const env = (jwk: unknown) => ({ SITE_TRANSFER_HOOK_SIGNING_KEY: typeof jwk === 'string' ? jwk : JSON.stringify(jwk) });
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

describe('signing a site transfer hook event', () => {
  it('signs nothing without a key', async () => {
    expect(await signSiteTransferHookEvent(event, { issuer: ISSUER, step: 'hooks', env: {} })).toBeNull();
    expect(await signSiteTransferHookEvent(event, { issuer: ISSUER, step: 'hooks', env: { SITE_TRANSFER_HOOK_SIGNING_KEY: '  ' } })).toBeNull();
  });

  it('signs the transfer, both sides, the installations and the window with Ed25519', async () => {
    const token = (await signSiteTransferHookEvent(event, { issuer: ISSUER, step: 'hooks', now: NOW, env: env(privateJwk) }))!;
    const [header, payload] = token.split('.');
    expect(decode(header)).toEqual({ alg: 'Ed25519', typ: SITE_TRANSFER_HOOK_EVENT_TYPE, kid: '2026-12' });
    const claims = decode(payload);
    expect(claims).toEqual({
      iss: ISSUER, aud: 'site_transfer_hook', iat: NOW.getTime() / 1000, exp: NOW.getTime() / 1000 + SITE_TRANSFER_HOOK_EVENT_TTL_SECONDS,
      jti: expect.stringMatching(/^[0-9a-f-]{36}$/), transfer_id: event.transfer_id, step: 'hooks',
      from: event.from, to: event.to, installations: event.installations,
    });
    // The private key never travels.
    expect(token).not.toContain(privateJwk.d);
    await expect(verifySiteTransferHookEvent(token, { keys: [publicJwk], issuer: ISSUER, now: NOW })).resolves.toEqual(claims);
  });

  it('carries an operator\'s decisions only when there are some', async () => {
    const decided = await signSiteTransferHookEvent({ ...event, decisions: { 'inst-1': 'target' } }, { issuer: ISSUER, step: 'repair', now: NOW, env: env(privateJwk) });
    expect(decode(decided!.split('.')[1])).toMatchObject({ step: 'repair', decisions: { 'inst-1': 'target' } });
    const none = await signSiteTransferHookEvent({ ...event, decisions: {} }, { issuer: ISSUER, step: 'repair', now: NOW, env: env(privateJwk) });
    expect(decode(none!.split('.')[1])).not.toHaveProperty('decisions');
  });

  it('gives every signature its own jti', async () => {
    const [a, b] = await Promise.all([1, 2].map(() => signSiteTransferHookEvent(event, { issuer: ISSUER, step: 'hooks', now: NOW, env: env(privateJwk) })));
    expect(decode(a!.split('.')[1]).jti).not.toBe(decode(b!.split('.')[1]).jti);
  });

  it('refuses a key that is set but unusable, rather than sending an unsigned event', async () => {
    for (const bad of ['not json', { ...publicJwk }, { ...privateJwk, kid: undefined }, { ...privateJwk, kid: 'has space' }, { ...privateJwk, crv: 'P-256' }, { ...privateJwk, d: 'AA' }]) {
      await expect(signSiteTransferHookEvent(event, { issuer: ISSUER, step: 'hooks', env: env(bad) })).rejects.toThrow(SiteTransferHookSignatureError);
    }
  });
});

describe('the public half of the signing key', () => {
  it('is the key receivers list, null without a key, and refused when unusable', async () => {
    expect(await siteTransferHookSigningPublicKey(env(privateJwk))).toEqual(publicJwk);
    expect(await siteTransferHookSigningPublicKey({})).toBeNull();
    await expect(siteTransferHookSigningPublicKey(env('not json'))).rejects.toThrow(SiteTransferHookSignatureError);
  });

  it('refuses a key whose x is not the public half of its d, so the reported key is the one that signs', async () => {
    const mismatched = { ...privateJwk, x: otherPrivateJwk.x };
    // Node refuses it at import; the probe signature catches runtimes that do not.
    await expect(siteTransferHookSigningPublicKey(env(mismatched))).rejects.toThrow('signing_key_invalid');
    await expect(signSiteTransferHookEvent(event, { issuer: ISSUER, step: 'hooks', env: env(mismatched) })).rejects.toThrow('signing_key_invalid');
  });
});

describe('verifying a site transfer hook event', () => {
  const sign = (options: { now?: Date; key?: Jwk; issuer?: string } = {}) =>
    signSiteTransferHookEvent(event, { issuer: options.issuer ?? ISSUER, step: 'hooks', now: options.now ?? NOW, env: env(options.key ?? privateJwk) }) as Promise<string>;
  const verify = (token: unknown, options: { now?: Date; keys?: Jwk[]; issuer?: string } = {}) =>
    verifySiteTransferHookEvent(token, { keys: options.keys ?? [publicJwk], issuer: options.issuer ?? ISSUER, now: options.now ?? NOW });

  it('refuses a changed payload, another key, an unknown kid and a wrong issuer', async () => {
    const token = await sign();
    const [header, payload, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...decode(payload), to: { org_id: 'attacker', site_id: 'shop' } })).toString('base64url');
    await expect(verify(`${header}.${forged}.${signature}`)).rejects.toThrow('bad signature');
    await expect(verify(await sign({ key: otherPrivateJwk }))).rejects.toThrow('bad signature');
    await expect(verify(token, { keys: [{ ...publicJwk, kid: 'older' }] })).rejects.toThrow('unknown key');
    await expect(verify(token, { issuer: 'https://other.example.test' })).rejects.toThrow('wrong audience or issuer');
    await expect(verify('a.b')).rejects.toThrow('not a compact JWS');
    await expect(verify(undefined)).rejects.toThrow('not a compact JWS');
  });

  it('refuses decisions outside a repair run and an unknown step, as the hook Worker does', async () => {
    // Claims Core would not sign, signed with Core's key all the same.
    const [header, payload] = (await sign()).split('.');
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', d: privateJwk.d, x: privateJwk.x }, { name: 'Ed25519' }, false, ['sign']);
    const signed = async (patch: Record<string, unknown>) => {
      const input = `${header}.${Buffer.from(JSON.stringify({ ...decode(payload), ...patch })).toString('base64url')}`;
      return `${input}.${Buffer.from(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(input))).toString('base64url')}`;
    };
    await expect(verify(await signed({ step: 'hooks', decisions: { 'inst-1': 'target' } }))).rejects.toThrow('decisions outside a repair run');
    await expect(verify(await signed({ step: 'repair', decisions: { 'inst-1': 'target' } }))).resolves.toMatchObject({ decisions: { 'inst-1': 'target' } });
    await expect(verify(await signed({ step: 'other' }))).rejects.toThrow('unknown step');
  });

  it('answers a malformed listed key with a signature error, not a crypto error', async () => {
    const token = await sign();
    for (const x of ['AA', '!!!', 'A'.repeat(44)]) {
      await expect(verify(token, { keys: [{ ...publicJwk, x }] })).rejects.toThrow(SiteTransferHookSignatureError);
    }
  });

  it('accepts any listed key, so a new key can be added before it signs', async () => {
    const next = await keyPair('2027-06');
    await expect(verify(await sign({ key: next.privateJwk }), { keys: [publicJwk, next.publicJwk] })).resolves.toMatchObject({ transfer_id: event.transfer_id });
  });

  it('is valid for five minutes, with a minute of clock difference', async () => {
    const token = await sign();
    const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
    await expect(verify(token, { now: at(299) })).resolves.toBeTruthy();
    await expect(verify(token, { now: at(300) })).rejects.toThrow('expired');
    await expect(verify(token, { now: at(-60) })).resolves.toBeTruthy();
    await expect(verify(token, { now: at(-61) })).rejects.toThrow('not yet valid');
  });
});

describe('the bound-service hook', () => {
  const removals: Array<() => void> = [];
  afterEach(() => { while (removals.length) removals.pop()!(); });

  it('sends the event signed when a key is set, signed again on every run', async () => {
    const calls: SiteTransferServiceEvent[] = [];
    const service: SiteTransferHookService = { siteTransferred: async (call) => { calls.push(call); } };
    const sign: typeof signSiteTransferHookEvent = (input, options) => signSiteTransferHookEvent(input, { ...options, env: env(privateJwk) });
    removals.push(registerSiteTransferHook('deployment', serviceSiteTransferHook(() => service, () => ISSUER, sign)));
    await runSiteTransferHooks(event);
    await runSiteTransferHooks(event);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({ ...event, issuer: ISSUER, signed_event: expect.any(String) });
    expect(calls[0].signed_event).not.toBe(calls[1].signed_event);
    await expect(verifySiteTransferHookEvent(calls[0].signed_event, { keys: [publicJwk], issuer: ISSUER })).resolves.toMatchObject({
      step: 'hooks', transfer_id: event.transfer_id, from: event.from, to: event.to, installations: event.installations,
    });
  });

  it('fails the step, without calling the service, when the key is unusable', async () => {
    let called = false;
    const service: SiteTransferHookService = { siteTransferred: async () => { called = true; } };
    const sign: typeof signSiteTransferHookEvent = (input, options) => signSiteTransferHookEvent(input, { ...options, env: env('{"kty":"OKP"}') });
    removals.push(registerSiteTransferHook('deployment', serviceSiteTransferHook(() => service, () => ISSUER, sign)));
    await expect(runSiteTransferHooks(event)).rejects.toThrow('signing_key_invalid');
    expect(called).toBe(false);
  });
});

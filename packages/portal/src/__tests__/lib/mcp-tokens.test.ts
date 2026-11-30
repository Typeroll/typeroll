// Token issuance + verification + PKCE round-trip for the MCP OAuth shim.

import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';

beforeAll(() => {
  process.env.MCP_OAUTH_SIGNING_KEY = 'test-signing-key-at-least-32-characters-long!!';
});

const AUD = 'https://example.test/api/mcp';
const KEY = 'typeroll_live_abcdef123456_deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

describe('issueToken + verifyToken', () => {
  const CLIENT = 'mcp-client';

  it('round-trips an access token bound to its client', async () => {
    const { issueToken, verifyToken } = await import('../../lib/mcp-tokens');
    const { token } = issueToken({ apiKey: KEY, audience: AUD, kind: 'access', clientId: CLIENT });
    const verified = verifyToken(token, AUD);
    expect(verified).toMatchObject({ apiKey: KEY, kind: 'access', clientId: CLIENT });
  });

  it('refuses to issue a token without a client', async () => {
    const { issueToken } = await import('../../lib/mcp-tokens');
    expect(() => issueToken({ apiKey: KEY, audience: AUD, kind: 'access' } as never)).toThrow(/client id/);
    expect(() => issueToken({ apiKey: KEY, audience: AUD, kind: 'access', clientId: '' })).toThrow(/client id/);
  });

  it('rejects audience mismatch', async () => {
    const { issueToken, verifyToken } = await import('../../lib/mcp-tokens');
    const { token } = issueToken({ apiKey: KEY, audience: AUD, kind: 'access', clientId: CLIENT });
    expect(verifyToken(token, 'https://attacker.test/api/mcp')).toBeNull();
  });

  it('rejects unbound signed JWTs', async () => {
    const { verifyToken } = await import('../../lib/mcp-tokens');
    const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ api_key: KEY, aud: AUD, kind: 'access', iat: 0, exp: Math.floor(Date.now() / 1000) + 600, jti: 'legacy' })).toString('base64url');
    const signature = crypto.createHmac('sha256', process.env.MCP_OAUTH_SIGNING_KEY!).update(`${head}.${body}`).digest('base64url');
    expect(verifyToken(`${head}.${body}.${signature}`, AUD)).toBeNull();
  });
});

describe('signClientId + parseClientId', () => {
  it('round-trips the registered redirect_uris', async () => {
    const { signClientId, parseClientId } = await import('../../lib/mcp-tokens');
    const uris = ['https://claude.ai/api/mcp/auth_callback', 'https://localhost:5173/cb'];
    const clientId = signClientId(uris);
    expect(clientId).toMatch(/^mcp-/);
    expect(parseClientId(clientId)?.redirectUris).toEqual(uris);
  });

  it('rejects an unsigned or malformed client_id', async () => {
    const { parseClientId } = await import('../../lib/mcp-tokens');
    expect(parseClientId('mcp-deadbeef')).toBeNull();
    expect(parseClientId('not-our-format')).toBeNull();
    expect(parseClientId('')).toBeNull();
  });

  it('rejects a client_id whose signature does not match', async () => {
    const { signClientId, parseClientId } = await import('../../lib/mcp-tokens');
    const original = signClientId(['https://claude.ai/cb']);
    const tampered = original.slice(0, -1) + (original.endsWith('A') ? 'B' : 'A');
    expect(parseClientId(tampered)).toBeNull();
  });

  it('rejects a client_id signed with a different key', async () => {
    const { signClientId, parseClientId } = await import('../../lib/mcp-tokens');
    const id = signClientId(['https://claude.ai/cb']);
    const prevKey = process.env.MCP_OAUTH_SIGNING_KEY;
    process.env.MCP_OAUTH_SIGNING_KEY = 'a-different-key-also-32-chars-or-more!!!';
    try {
      // Re-import to clear any cached signing-key state — although getSigningKey
      // reads env on each call, this is belt-and-braces.
      const { parseClientId: parseWithOtherKey } = await import('../../lib/mcp-tokens');
      expect(parseWithOtherKey(id)).toBeNull();
    } finally {
      process.env.MCP_OAUTH_SIGNING_KEY = prevKey;
    }
    // Original key still verifies it.
    expect(parseClientId(id)).not.toBeNull();
  });
});

describe('verifyPkce', () => {
  it('accepts a matching S256 pair', async () => {
    const { verifyPkce } = await import('../../lib/mcp-tokens');
    const verifier = 'a-randomly-chosen-code-verifier-string-of-decent-length';
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    expect(verifyPkce(verifier, challenge)).toBe(true);
  });

  it('rejects a non-matching verifier', async () => {
    const { verifyPkce } = await import('../../lib/mcp-tokens');
    const challenge = crypto.createHash('sha256').update('original').digest('base64url');
    expect(verifyPkce('not-the-original', challenge)).toBe(false);
  });
});

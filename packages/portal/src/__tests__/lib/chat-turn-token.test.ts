// The sealed token the built-in assistant calls the site's REST API with
// (lib/chat/turn-token.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../../lib/secret-crypto';
import { CHAT_TURN_PREFIX, CHAT_TURN_TTL_MS, issueChatTurnToken, verifyChatTurnToken } from '../../lib/chat/turn-token';

const GRANT = { userId: 'user-1', orgId: 'org-1', siteId: 'site-1' };
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const seal = (payload: unknown) => CHAT_TURN_PREFIX + encryptSecret(JSON.stringify(payload));

beforeEach(() => { vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-secret-key-used-only-for-tests'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('chat turn token', () => {
  it('round-trips the person, the organization, the site and when it was issued', () => {
    const token = issueChatTurnToken(GRANT, T0);
    expect(token.startsWith('typeroll_chat_')).toBe(true);
    expect(verifyChatTurnToken(token, T0)).toEqual({ ...GRANT, issuedAt: T0 });
    expect(verifyChatTurnToken(token, T0 + 5 * 60_000)).toEqual({ ...GRANT, issuedAt: T0 });
  });

  it('does not show what it holds, and is different every time', () => {
    const token = issueChatTurnToken(GRANT, T0);
    for (const value of Object.values(GRANT)) expect(token).not.toContain(value);
    expect(issueChatTurnToken(GRANT, T0)).not.toBe(token);
  });

  it('defaults to now', () => {
    const before = Date.now();
    const grant = verifyChatTurnToken(issueChatTurnToken(GRANT));
    expect(grant).toMatchObject(GRANT);
    expect(grant!.issuedAt).toBeGreaterThanOrEqual(before);
    expect(grant!.issuedAt).toBeLessThanOrEqual(Date.now());
  });

  it('lasts thirty minutes from when the message was sent, not from when it is first used', () => {
    expect(CHAT_TURN_TTL_MS).toBe(30 * 60_000);
    const token = issueChatTurnToken(GRANT, T0);
    expect(verifyChatTurnToken(token, T0 + CHAT_TURN_TTL_MS - 1)).not.toBeNull();
    expect(verifyChatTurnToken(token, T0 + CHAT_TURN_TTL_MS)).toBeNull();
    expect(verifyChatTurnToken(token, T0 + CHAT_TURN_TTL_MS + 60_000)).toBeNull();
    // Issued for a message sent 29 minutes ago: one minute left.
    const late = issueChatTurnToken(GRANT, T0 - 29 * 60_000);
    expect(verifyChatTurnToken(late, T0)).not.toBeNull();
    expect(verifyChatTurnToken(late, T0 + 60_000)).toBeNull();
  });

  it('is refused when issued further in the future than a clock may differ', () => {
    const token = issueChatTurnToken(GRANT, T0);
    expect(verifyChatTurnToken(token, T0 - 60_000)).not.toBeNull();
    expect(verifyChatTurnToken(token, T0 - 60_001)).toBeNull();
    expect(verifyChatTurnToken(token, T0 - 24 * 3600_000)).toBeNull();
  });

  it('is refused when any part of it was changed', () => {
    const token = issueChatTurnToken(GRANT, T0);
    const sealed = token.slice(CHAT_TURN_PREFIX.length);
    const [scheme, iv, tag, ciphertext] = sealed.split('.') as [string, string, string, string];
    const flip = (part: string, at = 0) => part.slice(0, at) + (part[at] === 'A' ? 'B' : 'A') + part.slice(at + 1);
    for (const changed of [
      [scheme, flip(iv), tag, ciphertext], [scheme, iv, flip(tag), ciphertext], [scheme, iv, tag, flip(ciphertext)],
      [scheme, iv, tag, flip(ciphertext, ciphertext.length - 2)], ['v2', iv, tag, ciphertext], [scheme, iv, tag], [scheme, iv, tag, ciphertext, 'x'],
    ]) expect(verifyChatTurnToken(CHAT_TURN_PREFIX + changed.join('.'), T0), changed.join('.')).toBeNull();
    expect(verifyChatTurnToken(`${token}A`, T0)).toBeNull();
  });

  it('is refused when it was sealed with another key', () => {
    const token = issueChatTurnToken(GRANT, T0);
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'another-synthetic-secret-key-only-for-tests');
    expect(verifyChatTurnToken(token, T0)).toBeNull();
  });

  it('is refused, not thrown on, when the portal has no key to open it with', () => {
    const token = issueChatTurnToken(GRANT, T0);
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', '');
    expect(verifyChatTurnToken(token, T0)).toBeNull();
    expect(() => issueChatTurnToken(GRANT, T0)).toThrow(/INTEGRATIONS_SECRET_KEY/);
  });

  it('is refused without its prefix or with another credential\'s', () => {
    const token = issueChatTurnToken(GRANT, T0);
    const sealed = token.slice(CHAT_TURN_PREFIX.length);
    for (const other of [sealed, `typeroll_live_${sealed}`, `tri_${sealed}`, `Typeroll_chat_${sealed}`, ` ${token}`, '', CHAT_TURN_PREFIX, `${CHAT_TURN_PREFIX}not-a-sealed-value`]) {
      expect(verifyChatTurnToken(other, T0), other.slice(0, 24)).toBeNull();
    }
  });

  it('is refused when what was sealed is not a turn grant, even under the right key', () => {
    const valid = { k: 'chat_turn', u: 'user-1', o: 'org-1', s: 'site-1', i: T0, e: T0 + CHAT_TURN_TTL_MS };
    expect(verifyChatTurnToken(seal(valid), T0)).toEqual({ ...GRANT, issuedAt: T0 });
    for (const payload of [
      { ...valid, k: 'session' }, { ...valid, k: undefined },
      { ...valid, u: '' }, { ...valid, u: undefined }, { ...valid, u: 7 },
      { ...valid, o: '' }, { ...valid, o: null }, { ...valid, s: '' }, { ...valid, s: ['site-1'] },
      { ...valid, i: String(T0) }, { ...valid, e: String(T0 + CHAT_TURN_TTL_MS) }, { ...valid, e: undefined }, { ...valid, i: undefined },
      'chat_turn', null, [], 42,
    ]) expect(verifyChatTurnToken(seal(payload), T0), JSON.stringify(payload)).toBeNull();
    expect(verifyChatTurnToken(CHAT_TURN_PREFIX + encryptSecret('not json'), T0)).toBeNull();
  });
});

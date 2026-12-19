// Site members: the shared model (roles, capabilities, retention) and the
// signed invite tokens. Pure functions; no datastore.

import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SITE_CAPABILITIES, SITE_MEMBER_AUDIT_RETENTION_DAYS, SITE_ROLES, SITE_ROLE_PERMISSION, isSiteCapability, isSiteRole,
  normalizeSiteCapabilities, siteRoleCanDesign, type SiteMemberInvite,
} from '@typeroll/shared';
import {
  SiteMemberError, parseSiteInviteInput, parseSiteMemberChange, siteInviteState, siteInviteToken, siteInviteTokenFromInput,
  siteInviteUrl, siteMemberFailure, verifySiteInviteToken,
} from '../../lib/site-members';
import { canManageSiteDns, canPublishSite, canUseSiteAi, canUseSiteApps, siteCapabilities } from '../../lib/site-authority';

const INVITE_ID = 'abcdefghijklmnop0123456789';

describe('site member model', () => {
  it('has three roles mapped onto the permission ladder; only a builder designs', () => {
    expect(SITE_ROLES).toEqual(['viewer', 'editor', 'builder']);
    expect(SITE_ROLE_PERMISSION).toEqual({ viewer: 'read', editor: 'write', builder: 'write' });
    expect(SITE_ROLES.map(siteRoleCanDesign)).toEqual([false, false, true]);
    expect(isSiteRole('admin')).toBe(false);
    expect(isSiteRole('owner')).toBe(false);
  });

  it('normalizes capabilities to unique known values in a stable order', () => {
    expect(SITE_CAPABILITIES).toEqual(['publish', 'dns', 'forms']);
    expect(normalizeSiteCapabilities(undefined)).toEqual([]);
    expect(normalizeSiteCapabilities(null)).toEqual([]);
    expect(normalizeSiteCapabilities([])).toEqual([]);
    expect(normalizeSiteCapabilities(['forms', 'publish', 'forms'])).toEqual(['publish', 'forms']);
    expect(normalizeSiteCapabilities(['dns', 'publish', 'forms'])).toEqual(['publish', 'dns', 'forms']);
    expect(normalizeSiteCapabilities(['ai'])).toBeNull();
    expect(normalizeSiteCapabilities('publish')).toBeNull();
    expect(normalizeSiteCapabilities([1])).toBeNull();
    expect(isSiteCapability('admin')).toBe(false);
  });

  it('keeps audit records two years', () => {
    expect(SITE_MEMBER_AUDIT_RETENTION_DAYS).toBe(730);
  });

  it('validates invite input with defaults', () => {
    expect(parseSiteInviteInput({ email: ' Person@Example.COM ' })).toEqual({ email: 'person@example.com', role: 'editor', capabilities: [], contentTypes: null, ttlDays: 7 });
    expect(parseSiteInviteInput({ email: 'a@b.example', role: 'viewer', capabilities: ['forms', 'dns'], ttl_days: 30 }))
      .toEqual({ email: 'a@b.example', role: 'viewer', capabilities: ['dns', 'forms'], contentTypes: null, ttlDays: 30 });
    const code = (body: unknown) => { try { parseSiteInviteInput(body); return 'ok'; } catch (error) { return (error as SiteMemberError).code; } };
    expect(code(null)).toBe('invalid_email');
    expect(code({ email: 'not-an-email' })).toBe('invalid_email');
    expect(code({ email: 'a@b.example', role: 'admin' })).toBe('invalid_role');
    expect(code({ email: 'a@b.example', capabilities: ['ai'] })).toBe('invalid_capabilities');
    expect(code({ email: 'a@b.example', ttl_days: 0 })).toBe('invalid_ttl');
    expect(code({ email: 'a@b.example', ttl_days: 31 })).toBe('invalid_ttl');
    expect(code({ email: 'a@b.example', ttl_days: 1.5 })).toBe('invalid_ttl');
  });

  it('validates a change: role and/or capabilities, at least one', () => {
    expect(parseSiteMemberChange({ role: 'builder' })).toEqual({ role: 'builder' });
    expect(parseSiteMemberChange({ capabilities: [] })).toEqual({ capabilities: [] });
    expect(() => parseSiteMemberChange({})).toThrow(expect.objectContaining({ code: 'empty_change', status: 400 }));
    expect(() => parseSiteMemberChange({ role: 'owner' })).toThrow(expect.objectContaining({ code: 'invalid_role' }));
    expect(() => parseSiteMemberChange({ capabilities: ['root'] })).toThrow(expect.objectContaining({ code: 'invalid_capabilities' }));
  });

  it('turns a refusal into a status and body, and nothing else', () => {
    expect(siteMemberFailure(new SiteMemberError('No', 403, 'site_member_permission'))).toEqual({ status: 403, body: { error: 'No', code: 'site_member_permission' } });
    expect(siteMemberFailure(new Error('boom'))).toBeNull();
  });
});

describe('site invite tokens', () => {
  it('round-trips the organization, site and invite', () => {
    const token = siteInviteToken('owner-org', 'site-a', INVITE_ID);
    expect(verifySiteInviteToken(token)).toEqual({ orgId: 'owner-org', siteId: 'site-a', inviteId: INVITE_ID });
  });

  it('refuses a tampered token, another site, a malformed id and junk', () => {
    const token = siteInviteToken('owner-org', 'site-a', INVITE_ID);
    const parts = Buffer.from(token, 'base64url').toString('utf-8').split('::');
    const swapped = Buffer.from([parts[0], parts[1], 'site-b', parts[3], parts[4]].join('::')).toString('base64url');
    expect(verifySiteInviteToken(swapped)).toBeNull();
    const badSig = Buffer.from([...parts.slice(0, 4), `${parts[4]!.slice(0, -2)}AA`].join('::')).toString('base64url');
    expect(verifySiteInviteToken(badSig)).toBeNull();
    const badVersion = Buffer.from(['s2', ...parts.slice(1)].join('::')).toString('base64url');
    expect(verifySiteInviteToken(badVersion)).toBeNull();
    expect(verifySiteInviteToken('')).toBeNull();
    expect(verifySiteInviteToken(42)).toBeNull();
    expect(verifySiteInviteToken('x'.repeat(2000))).toBeNull();
    expect(verifySiteInviteToken(Buffer.from('s1::o::s::short::sig').toString('base64url'))).toBeNull();
  });

  it('refuses a token signed under another key label (an organization invite cannot pass as a site invite)', () => {
    const secret = process.env.FORMS_HMAC_SECRET!;
    const payload = ['s1', 'owner-org', 'site-a', INVITE_ID].join('::');
    for (const label of ['typeroll/org-invite/v1', 'typeroll/site-invite/v2']) {
      const key = crypto.createHmac('sha256', secret).update(label).digest();
      const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
      expect(verifySiteInviteToken(Buffer.from(`${payload}::${sig}`).toString('base64url')), label).toBeNull();
    }
    // The same construction with the site label verifies, so the test above is meaningful.
    const key = crypto.createHmac('sha256', secret).update('typeroll/site-invite/v1').digest();
    const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
    expect(verifySiteInviteToken(Buffer.from(`${payload}::${sig}`).toString('base64url'))).not.toBeNull();
  });

  it('accepts a bare token or a whole invite link', () => {
    const token = siteInviteToken('owner-org', 'site-a', INVITE_ID);
    const previous = process.env.PORTAL_PUBLIC_URL;
    process.env.PORTAL_PUBLIC_URL = 'https://portal.example/';
    try {
      const url = siteInviteUrl(token);
      expect(url).toBe(`https://portal.example/join/site?invite=${encodeURIComponent(token)}`);
      expect(siteInviteTokenFromInput(url)).toBe(token);
      expect(siteInviteTokenFromInput(`  ${token}  `)).toBe(token);
      expect(siteInviteTokenFromInput('https://portal.example/join/site')).toBe('https://portal.example/join/site');
    } finally {
      if (previous === undefined) delete process.env.PORTAL_PUBLIC_URL; else process.env.PORTAL_PUBLIC_URL = previous;
    }
  });

  it('derives the invite state: revoked, used, expired, active', () => {
    const now = Date.parse('2026-06-01T00:00:00Z');
    const base: SiteMemberInvite = {
      site_id: 's', owner_org_id: 'o', email: 'a@b.example', role: 'editor', capabilities: [], created_by: 'u', created_at: '2026-05-30T00:00:00Z',
      expires_at: '2026-06-02T00:00:00Z', revoked_at: null, used_by: null, used_at: null, schema_version: 1,
    };
    expect(siteInviteState(base, now)).toBe('active');
    expect(siteInviteState({ ...base, expires_at: '2026-06-01T00:00:00Z' }, now)).toBe('expired');
    expect(siteInviteState({ ...base, expires_at: 'garbage' }, now)).toBe('expired');
    expect(siteInviteState({ ...base, used_by: 'u2', used_at: '2026-05-31T00:00:00Z' }, now)).toBe('used');
    expect(siteInviteState({ ...base, used_by: 'u2', revoked_at: '2026-05-31T00:00:00Z' }, now)).toBe('revoked');
  });
});

describe('site authority', () => {
  it('gives a site member exactly the capabilities granted', () => {
    expect([...siteCapabilities({ access: 'site_member', permission: 'write', site_member: { role: 'editor', capabilities: [] } })]).toEqual([]);
    expect([...siteCapabilities({ access: 'site_member', permission: 'read', site_member: { role: 'viewer', capabilities: ['dns'] } })]).toEqual(['dns']);
    // Even a malformed site member with admin permission gets nothing it was not given.
    expect([...siteCapabilities({ access: 'site_member', permission: 'admin', site_member: null })]).toEqual([]);
  });

  it('gives admin permission every capability and everyone else forms only', () => {
    for (const access of ['organization', 'share', 'key', 'extension'] as const) {
      expect([...siteCapabilities({ access, permission: 'admin' })].sort(), access).toEqual(['dns', 'forms', 'publish']);
      expect([...siteCapabilities({ access, permission: 'write' })], access).toEqual(['forms']);
      expect([...siteCapabilities({ access, permission: 'read' })], access).toEqual(['forms']);
    }
  });

  it('opens DNS and publishing per capability, and keeps AI and apps closed to site members', () => {
    const member = (capabilities: Array<'publish' | 'dns' | 'forms'>) => ({ access: 'site_member' as const, permission: 'write' as const, site_member: { role: 'editor' as const, capabilities } });
    expect(canManageSiteDns(member([]))).toBe(false);
    expect(canManageSiteDns(member(['dns']))).toBe(true);
    expect(canManageSiteDns({ access: 'organization', permission: 'admin' })).toBe(true);
    expect(canManageSiteDns({ access: 'organization', permission: 'write' })).toBe(false);
    expect(canPublishSite(member(['publish']))).toBe(true);
    expect(canPublishSite(member(['dns', 'forms']))).toBe(false);
    expect(canPublishSite({ access: 'share', permission: 'admin' })).toBe(true);
    expect(canUseSiteAi(member(['publish', 'dns', 'forms']))).toBe(false);
    expect(canUseSiteApps(member(['publish', 'dns', 'forms']))).toBe(false);
    expect(canUseSiteAi({ access: 'organization', permission: 'read' })).toBe(true);
    expect(canUseSiteApps({ access: 'share', permission: 'write' })).toBe(true);
  });
});

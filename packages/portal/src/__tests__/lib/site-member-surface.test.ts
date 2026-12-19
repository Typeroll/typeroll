// What a site member reaches at all (site-member-surface.ts), and a manifest
// check that every site-members route goes through lib/site-member-routes so
// the same actor rules apply to the portal and the public API.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSiteMemberAppPath, siteMemberSurface, siteMemberSurfaceRefusal } from '../../lib/site-member-surface';

const PAGES = path.resolve(__dirname, '../../pages');

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('site member route manifest', () => {
  for (const root of ['api/sites/[siteId]/members', 'api/v1/sites/[siteId]/members']) {
    it(`every route under ${root} maps its caller through site-member-routes`, () => {
      const files = walk(path.join(PAGES, root));
      expect(files.map(file => path.relative(path.join(PAGES, root), file)).sort()).toEqual([
        '[userId].ts', 'audit.ts', 'index.ts', 'invites/[inviteId]/index.ts', 'invites/[inviteId]/resend.ts', 'invites/index.ts',
      ]);
      for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        expect(source, file).toMatch(/from '(?:\.\.\/)+lib\/site-member-routes'/);
        expect(source, file).toMatch(root.includes('/v1/') ? /apiSiteMemberActor\(/ : /sessionSiteMemberActor\(/);
      }
    });
  }

  for (const root of ['api/sites/[siteId]/dns', 'api/v1/sites/[siteId]/dns']) {
    it(`every route under ${root} resolves its caller through the site DNS routes`, () => {
      const files = walk(path.join(PAGES, root));
      expect(files.map(file => path.relative(path.join(PAGES, root), file)).sort()).toEqual([
        'access.ts', 'audit.ts', 'index.ts', 'records/[recordId].ts', 'records/index.ts', 'settings.ts',
      ]);
      for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        expect(source, file).toMatch(/from '(?:\.\.\/)+lib\/publishing\/site-dns\/routes'/);
        expect(source, file).toMatch(root.includes('/v1/') ? /apiDnsRun\(/ : /sessionDnsRun\(/);
      }
    });
  }

  it('the invite accept route and the organization overviews use the shared library', () => {
    expect(fs.readFileSync(path.join(PAGES, 'api/site-invites/accept.ts'), 'utf8')).toMatch(/acceptSiteInvite\(/);
    expect(fs.readFileSync(path.join(PAGES, 'api/orgs/[orgId]/site-members.ts'), 'utf8')).toMatch(/requireMemberManager\(/);
    expect(fs.readFileSync(path.join(PAGES, 'api/v1/organization/site-members.ts'), 'utf8')).toMatch(/requireApiMemberActor\(/);
  });
});

describe('site member surface', () => {
  const CLOSED = ['workflows', 'chat', 'ai-scripts', 'apps', 'extensions', 'integrations', 'api-keys', 'shares', 'collection',
    'packages', 'delivery', 'export', 'deletion', 'lifecycle', 'promote', 'migration-urls', 'owner-review', 'embed-settings',
    'form-spam-protection', 'form-submission-retention', 'publishing/domains/release'];

  it.each(['/api/sites/x', '/api/v1/sites/x'])('closes organization surfaces under %s', (prefix) => {
    for (const rest of CLOSED) {
      for (const pathname of [`${prefix}/${rest}`, `${prefix}/${rest}/`, `${prefix}/${rest}/anything`]) {
        const decision = siteMemberSurface(pathname, ['publish', 'dns', 'forms']);
        expect(decision, pathname).toEqual({ allowed: false });
      }
    }
    expect(siteMemberSurface(`${prefix}/members/audit`, ['publish', 'dns', 'forms'])).toEqual({ allowed: false });
    // Leaving the site goes through the members routes, which stay open.
    expect(siteMemberSurface(`${prefix}/members/u1`, [])).toEqual({ allowed: true });
  });

  it.each(['/api/sites/x', '/api/v1/sites/x'])('opens form submissions under %s only with forms', (prefix) => {
    for (const rest of ['forms/contact/submissions', 'forms/contact/submissions/s1', 'forms/contact/intake-responses']) {
      expect(siteMemberSurface(`${prefix}/${rest}`, []), rest).toEqual({ allowed: false, capability: 'forms' });
      expect(siteMemberSurface(`${prefix}/${rest}`, ['publish', 'dns']), rest).toEqual({ allowed: false, capability: 'forms' });
      expect(siteMemberSurface(`${prefix}/${rest}`, ['forms']), rest).toEqual({ allowed: true });
    }
    // The form definition itself is content, not personal data.
    expect(siteMemberSurface(`${prefix}/forms/contact`, [])).toEqual({ allowed: true });
  });

  it.each(['/api/sites/x', '/api/v1/sites/x'])('opens DNS records under %s only with dns', (prefix) => {
    for (const rest of ['dns', 'dns/', 'dns/records', 'dns/records/0123456789abcdef0123456789abcdef', 'dns/audit', 'dns/settings', 'dns/access', 'DNS/Records', '%64ns/records', 'dns%2frecords']) {
      expect(siteMemberSurface(`${prefix}/${rest}`, []), rest).toEqual({ allowed: false, capability: 'dns' });
      expect(siteMemberSurface(`${prefix}/${rest}`, ['publish', 'forms']), rest).toEqual({ allowed: false, capability: 'dns' });
      expect(siteMemberSurface(`${prefix}/${rest}`, ['dns']), rest).toEqual({ allowed: true });
    }
    // A page or form called "dns" is content, not the DNS surface.
    expect(siteMemberSurface(`${prefix}/pages/dns`, [])).toEqual({ allowed: true });
  });

  it('opens the DNS settings pages only with dns', () => {
    for (const page of ['dns', 'dns/new', 'dns/0123456789abcdef0123456789abcdef']) {
      expect(siteMemberSurface(`/app/sites/x/settings/${page}`, ['publish', 'forms']), page).toEqual({ allowed: false, capability: 'dns' });
      expect(siteMemberSurface(`/app/sites/x/settings/${page}`, ['dns']), page).toEqual({ allowed: true });
    }
  });

  it('leaves ordinary content routes open, and does not match customer words outside the anchor', () => {
    for (const pathname of ['/api/sites/x/pages', '/api/sites/x/pages/p1', '/api/v1/sites/x/media', '/api/sites/x/deploy',
      '/api/sites/workflows/pages', '/api/sites/x/pages/workflows', '/api/v1/sites/shares/pages/chat']) {
      expect(siteMemberSurface(pathname, []), pathname).toEqual({ allowed: true });
    }
    expect(siteMemberSurface('/api/orgs/o/members', [])).toEqual({ allowed: true });
  });

  it('closes portal pages a site member never sees', () => {
    for (const pathname of ['/app/sites/x/ai', '/app/sites/x/workflows', '/app/sites/x/workflows/w1', '/app/sites/x/extensions',
      '/app/sites/x/collection', '/app/sites/x/packages', '/app/sites/x/migration',
      '/app/sites/x/settings/sharing', '/app/sites/x/settings/api-keys', '/app/sites/x/settings/apps',
      '/app/sites/x/settings/integrations', '/app/sites/x/settings/email', '/app/sites/x/settings/extensions']) {
      expect(siteMemberSurface(pathname, ['publish', 'dns', 'forms']), pathname).toEqual({ allowed: false });
    }
    for (const pathname of ['/app/sites/x', '/app/sites/x/pages/p1', '/app/sites/x/settings', '/app/sites/x/settings/people', '/app/sites/x/media']) {
      expect(siteMemberSurface(pathname, []), pathname).toEqual({ allowed: true });
    }
  });

  it('explains a refusal with its capability, or as closed', () => {
    expect(siteMemberSurfaceRefusal({ allowed: false, capability: 'forms' })).toMatchObject({ code: 'capability_required', capability: 'forms' });
    expect(siteMemberSurfaceRefusal({ allowed: false })).toMatchObject({ code: 'site_member_not_allowed' });
  });

  it('lets an organization-less site member open only the dashboard, their sites and AI connections', () => {
    for (const pathname of ['/app', '/app/', '/app/sites/site-a', '/app/sites/site-a/pages/p1', '/app/settings/ai-connections', '/app/sites/newsroom']) {
      expect(isSiteMemberAppPath(pathname), pathname).toBe(true);
    }
    for (const pathname of ['/app/sites/new', '/app/sites/new/', '/app/sites/new/template', '/app/settings/members', '/app/settings',
      '/app/settings/people', '/app/sites', '/app/organizations', '/']) {
      expect(isSiteMemberAppPath(pathname), pathname).toBe(false);
    }
  });
});

// Astro routes the fully decoded path (astro core/routing/match-request.js),
// so the surface check must see the same path, whatever its encoding.
describe('encoded and unusual paths', () => {
  it('closes a surface whatever the encoding of its path', () => {
    expect(siteMemberSurface('/api/sites/x/%63hat', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/v1/sites/x/%73hares', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/forms/contact/%73ubmissions', [])).toEqual({ allowed: false, capability: 'forms' });
    expect(siteMemberSurface('/app/sites/x/%61i', [])).toEqual({ allowed: false });
  });

  it('decodes a path that was encoded more than once', () => {
    expect(siteMemberSurface('/api/sites/x/%2563hat', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/%25252563hat', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/app/sites/x/%2561i', [])).toEqual({ allowed: false });
  });

  it('matches hex digits and letters in any case', () => {
    expect(siteMemberSurface('/api/sites/x/w%6Frkflows', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/w%6frkflows', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/%2F%2fchat', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/Chat', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/API/V1/Sites/x/SHARES', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/app/sites/x/settings/API-KEYS', [])).toEqual({ allowed: false });
  });

  it('treats encoded, duplicate and trailing slashes as slashes', () => {
    expect(siteMemberSurface('/api/sites/x/clipboard%2Fimport', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x%2Fchat', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x//chat', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('//api//sites//x//chat//', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/forms/contact%2fsubmissions', [])).toEqual({ allowed: false, capability: 'forms' });
  });

  it('refuses a path that cannot be decoded, is encoded too deeply or holds a dot segment', () => {
    expect(siteMemberSurface('/api/sites/x/%E0%A4%A', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/%zzpages', [])).toEqual({ allowed: false });
    const deep = '/api/sites/x/' + '%25'.repeat(12) + '63hat';
    expect(siteMemberSurface(deep, [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/%2e%2e/y/pages', [])).toEqual({ allowed: false });
    expect(siteMemberSurface('/api/sites/x/%2E/pages', [])).toEqual({ allowed: false });
  });

  it('still allows ordinary site paths, including encoded ones', () => {
    expect(siteMemberSurface('/api/sites/x/pages', [])).toEqual({ allowed: true });
    expect(siteMemberSurface('/api/sites/x/pages/', [])).toEqual({ allowed: true });
    expect(siteMemberSurface('/api/sites/x/pages/%C3%A5ngstr%C3%B6m', [])).toEqual({ allowed: true });
    expect(siteMemberSurface('/api/sites/x/forms/contact/submissions', ['forms'])).toEqual({ allowed: true });
    expect(siteMemberSurface('/api/sites/x/forms/contact/%73ubmissions', ['forms'])).toEqual({ allowed: true });
  });

  it('reads the organization-less app paths the same way', () => {
    expect(isSiteMemberAppPath('/app/sites/x/pages')).toBe(true);
    expect(isSiteMemberAppPath('/app/')).toBe(true);
    expect(isSiteMemberAppPath('/app/sites/%6Eew')).toBe(false);
    expect(isSiteMemberAppPath('/app/sites//new')).toBe(false);
    expect(isSiteMemberAppPath('/app/sites/x/%2e%2e/%2e%2e/settings/members')).toBe(false);
    expect(isSiteMemberAppPath('/app/sites/x/%zz')).toBe(false);
  });
});

// The app layout starts the shared navigation (lib/access-provider/navigation.ts) before its own reads, and
// does those reads together, so a page waits for the slowest of them rather than their sum.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const layout = fs.readFileSync(path.resolve(here, '../../layouts/AppLayout.astro'), 'utf8');
const frontmatter = layout.split('---')[1]!;

describe('AppLayout reads', () => {
  it('starts the shared navigation before its other reads and awaits it last', () => {
    const started = frontmatter.indexOf('pageNavigation(session.userId');
    const reads = frontmatter.indexOf('await Promise.all([');
    const awaited = frontmatter.indexOf('await navigation');
    expect(started).toBeGreaterThan(frontmatter.indexOf('await resolveSiteContext('));
    expect(started).toBeLessThan(reads);
    expect(awaited).toBeGreaterThan(reads);
    expect(frontmatter.match(/pageNavigation\(/g)).toHaveLength(1);
  });

  it('reads memberships, Organizations, Sites, shared Sites and service access together', () => {
    const together = frontmatter.slice(frontmatter.indexOf('await Promise.all(['), frontmatter.indexOf(']);', frontmatter.indexOf('await Promise.all([')));
    for (const read of ['listSiteMemberships(session.userId)', 'listOrganizations(session)', 'visibleOrganizationSites(', 'hydrateSharedSites(session.orgId)', 'readOrganizationAccess(activeOwnerOrgId)']) {
      expect(together).toContain(read);
      expect(frontmatter.split(read)).toHaveLength(2);
    }
  });
});

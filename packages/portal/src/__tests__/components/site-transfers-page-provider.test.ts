// The site transfers settings page with an external access provider: a person
// who is not an owner or administrator is told who can act and where roles are
// managed, instead of being sent to the members page, which lists nobody
// for them. Built in, the redirect stays as it was.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { translator } from '../../i18n';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = fs.readFileSync(path.resolve(here, '../../pages/app/settings/transfers.astro'), 'utf8');

describe('site transfers page under an access provider', () => {
  it('redirects to the members page only with built-in access', () => {
    expect(page).toContain("if (!manager && !externalAccessActive()) return Astro.redirect('/app/settings/members');");
  });

  it('explains who can act and links the provider instead, and lists nothing', () => {
    expect(page).toContain('const transfers = manager ? await listSiteTransfers(orgId) : [];');
    expect(page).toContain("{t('org.transfers.managers_only')}");
    expect(translator('en')('org.transfers.managers_only')).toBe('Only owners and administrators of this Organization see and accept its site transfers.');
    expect(page).toContain('href={provider.manage_url}');
    expect(page).toContain('await accessProviderDescription({ userId: session.userId, orgId })');
  });
});

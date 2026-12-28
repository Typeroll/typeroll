// The reasons Cloudflare cannot be connected, in the reader's language: written in English for the API, MCP and
// the stored record (lib/publishing/cloudflare-diagnosis.ts), said from the catalog in an answer to a person
// (lib/api-language.ts), and the fix named by the portal (the action's label).

import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { CLOUDFLARE_BLOCKER_CODES, cloudflareBlocker, type CloudflareBlocker, type CloudflareBlockerContext } from '../../lib/publishing/cloudflare-diagnosis';
import { localizeApiBody, localizedMessage } from '../../lib/api-language';
import { cloudflareActionLabel } from '../../components/PublishingCloudflareConnection';
import { coreT } from '../../components/publishing-text';
import { labelsFor } from '../../i18n';

const LANGUAGES = INTERFACE_LANGUAGES.filter(language => language !== 'en');
const account = { id: 'a'.repeat(32), name: 'Acme Ltd' };
const previous = { id: 'b'.repeat(32), name: 'Old Account' };
const CONTEXTS: CloudflareBlockerContext[] = [
  {},
  { account, previous, permissions: ['pages:write', 'workers-r2:read'], retryAfter: 300, detail: 'client secret rejected', limit: 5, retry: 'recheck' },
  { account, apiToken: true, retryAfter: 30 },
  { previous },
] as CloudflareBlockerContext[];
const ENGLISH_WORDS = / (the|you|your|and|are|not|must|can|with|this|has|was) /i;
const NAMES = ['Acme Ltd', 'Old Account', 'client secret rejected', 'Cloudflare Pages: Edit', 'Workers R2 Storage: Read', 'Cloudflare Pages Admin', 'Super Administrator'];

describe('a Cloudflare diagnosis for a person', () => {
  const blockers = (): CloudflareBlocker[] => CLOUDFLARE_BLOCKER_CODES.flatMap(code => CONTEXTS.map(context => cloudflareBlocker(code, context)));

  it('says every reason in every language, with nothing half said', () => {
    const all = blockers();
    expect(new Set(all.map(blocker => blocker.code)).size).toBe(CLOUDFLARE_BLOCKER_CODES.length);
    for (const language of LANGUAGES) {
      for (const blocker of all) {
        const said = localizedMessage(language, blocker.message);
        expect(said, `${language} ${blocker.code}: ${blocker.message}`).not.toBe(blocker.message);
        const rest = NAMES.reduce((value, name) => value.replaceAll(name, '·'), said);
        expect(rest, `${language} ${blocker.code}: ${said}`).not.toMatch(ENGLISH_WORDS);
        for (const name of NAMES.slice(0, 3)) if (blocker.message.includes(name)) expect(said, `${language} ${blocker.code} keeps ${name}`).toContain(name);
        expect(said).not.toMatch(/\{[a-z_]+\}/);
      }
    }
  });

  it('is said where an answer carries it, and keeps what a program reads', () => {
    const top = cloudflareBlocker('provider_unavailable', { retry: 'recheck' });
    const row = cloudflareBlocker('pages_access_denied', { account });
    const body = { cloudflare_diagnosis: { outcome: 'action_required', primary_action: top.action, blockers: [top], accounts: [{ ...account, usable: false, blockers: [row] }] } };
    const said = localizeApiBody(body, 'sv').cloudflare_diagnosis;
    expect(said.blockers[0]!.message).toBe('Cloudflare svarade inte som väntat. Inget ändrades. Försök igen om en stund.');
    expect(said.accounts[0]!.blockers[0]!.message).toContain('Cloudflare nekade åtkomst till Cloudflare Pages i Acme Ltd.');
    expect(said.blockers[0]!.code).toBe('provider_unavailable');
    expect(said.primary_action).toEqual(top.action);
    expect(said.accounts[0]!.blockers[0]!.action).toEqual(row.action);
    expect(localizeApiBody(body, 'en')).toBe(body);
  });

  it('names every fix in the reader’s language, and leaves an unknown label as served', () => {
    const labels = new Set([...blockers().map(blocker => blocker.action?.label).filter((label): label is string => Boolean(label)), 'Connect Cloudflare', 'Start Cloudflare sign-in again']);
    for (const language of LANGUAGES) {
      const t = coreT(labelsFor(language, 'core.'));
      for (const label of labels) expect(cloudflareActionLabel(label, t), `${language} ${label}`).not.toBe(label);
      expect(cloudflareActionLabel('Something Cloudflare said', t)).toBe('Something Cloudflare said');
    }
    const sv = coreT(labelsFor('sv', 'core.'));
    expect(cloudflareActionLabel('Open members of Acme Ltd', sv)).toBe('Öppna medlemmar i Acme Ltd');
    expect(cloudflareActionLabel('Connect Old Account again', sv)).toBe('Anslut Old Account igen');
    expect(cloudflareActionLabel('Connect this Cloudflare account again', sv)).toBe('Anslut det här Cloudflare-kontot igen');
    const english = coreT(null);
    for (const label of labels) expect(cloudflareActionLabel(label, english)).toBe(label);
  });
});

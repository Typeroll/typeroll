// The reasons GitHub cannot be connected, in the reader's language. The diagnosis is written in English
// (lib/publishing/github-diagnosis.ts) for the API, MCP and the stored record; an answer to a person is said
// from the catalog (lib/api-language.ts), sentence by sentence, and the portal names the fix (the action's label).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { GITHUB_BLOCKER_CODES, githubBlocker, type BlockerContext, type GithubBlocker } from '../../lib/publishing/github-diagnosis';
import { connectPersonalAction } from '../../lib/publishing/github-personal';
import { localizeApiBody, localizedMessage } from '../../lib/api-language';
import { githubActionLabel } from '../../components/PublishingGithubConnection';
import { orgTranslator } from '../../components/org-i18n';
import { labelsFor } from '../../i18n';

const LANGUAGES = INTERFACE_LANGUAGES.filter(language => language !== 'en');
const organization = { login: 'moveria-ab', type: 'Organization' as const, id: '1' };
const person = { login: 'anna', type: 'User' as const, id: '2' };
const previous = { login: 'old-org', id: '3', type: 'Organization' as const, connected: true };

/** Every way a blocker's sentences vary: who owns the account, what is known, and the optional parts. */
const CONTEXTS: BlockerContext[] = [
  {},
  { account: organization, installationId: '10', owner: true, user: { login: 'anna' }, permissions: ['contents', 'members'], repositories: ['site-a'], retry: 'recheck', retryAfter: 30,
    previous, sites: 1, buildEngine: true, claimedBy: { name: 'Other Org' }, detail: 'private key rejected', fallback: 'chosen' },
  { account: organization, installationId: '10', owner: false, unverified: true, user: { login: 'anna' }, repositories: ['site-a', 'site-b'], retryAfter: 600,
    previous: { ...previous, connected: false }, sites: 3, notRequested: true, fallback: 'owned_taken' },
  { account: person, installationId: '11', owner: false, unverified: true, repositories: ['a', 'b', 'c', 'd'], previous, sites: 2, buildEngine: true, notRequested: true, fallback: 'owned_blocked' },
  { account: person, installationId: '11', owner: true, notRequested: true, previous, buildEngine: true, fallback: 'none_owned' },
  { account: organization, previous },
];

const ENGLISH_WORDS = / (the|you|your|and|are|not|must|can|with|this|has|was) /i;
const NAMES = ['moveria-ab', '@anna', 'old-org', 'Other Org', 'site-a', 'site-b', 'contents, members', 'private key rejected'];

describe('a GitHub diagnosis for a person', () => {
  const slug = process.env.TYPEROLL_PUBLISH_GITHUB_APP_SLUG;
  const portal = process.env.PORTAL_PUBLIC_URL;
  beforeEach(() => { process.env.PORTAL_PUBLIC_URL = 'https://portal.example'; });
  afterEach(() => {
    if (slug === undefined) delete process.env.TYPEROLL_PUBLISH_GITHUB_APP_SLUG; else process.env.TYPEROLL_PUBLISH_GITHUB_APP_SLUG = slug;
    if (portal === undefined) delete process.env.PORTAL_PUBLIC_URL; else process.env.PORTAL_PUBLIC_URL = portal;
  });

  const blockers = (): GithubBlocker[] => GITHUB_BLOCKER_CODES.flatMap(code => CONTEXTS.map(context => githubBlocker(code, context)));

  for (const named of [false, true]) {
    it(`says every reason and its technical explanation in every language (${named ? 'a named App' : 'the publisher’s App'})`, () => {
      if (named) process.env.TYPEROLL_PUBLISH_GITHUB_APP_SLUG = 'typeroll-publisher'; else delete process.env.TYPEROLL_PUBLISH_GITHUB_APP_SLUG;
      const all = blockers();
      expect(new Set(all.map(blocker => blocker.code)).size).toBe(GITHUB_BLOCKER_CODES.length);
      for (const language of LANGUAGES) {
        for (const blocker of all) {
          for (const text of [blocker.message, blocker.detail!]) {
            const said = localizedMessage(language, text);
            expect(said, `${language} ${blocker.code}: ${text}`).not.toBe(text);
            // Nothing half said: no English sentence, and no English left where a placeholder took too much.
            const rest = NAMES.reduce((value, name) => value.replaceAll(name, '·'), said);
            expect(rest, `${language} ${blocker.code}: ${said}`).not.toMatch(ENGLISH_WORDS);
            for (const name of NAMES) if (text.includes(name)) expect(said, `${language} ${blocker.code} keeps ${name}`).toContain(name);
            expect(said).not.toMatch(/\{[a-z_]+\}/);
          }
        }
      }
    });
  }

  it('is said where an answer carries it: the reasons of the organization and of each account', () => {
    const top = githubBlocker('publisher_app_misconfigured');
    const row = githubBlocker('installation_suspended', { account: organization, installationId: '10', owner: false });
    const body = { github_diagnosis: { outcome: 'action_required', primary_action: top.action, blockers: [top],
      installations: [{ installation_id: '10', account: organization, usable: false, blockers: [row] }] } };
    const said = localizeApiBody(body, 'sv').github_diagnosis;
    expect(said.blockers[0]!.message).toBe('GitHub kan inte anslutas just nu.');
    expect(said.blockers[0]!.detail).toContain('Inget behöver ändras på ditt GitHub-konto.');
    expect(said.installations[0]!.blockers[0]!.message).toBe('Typeroll är pausat på moveria-ab.');
    expect(said.installations[0]!.blockers[0]!.detail).toBe('App-installationen på moveria-ab är avstängd. En ägare av moveria-ab måste aktivera den igen i installationsinställningarna.');
    // What a program reads stays: the code, and the label the portal tells actions apart by.
    expect(said.blockers[0]!.code).toBe('publisher_app_misconfigured');
    expect(said.blockers[0]!.action).toEqual(top.action);
    expect(said.primary_action).toEqual(top.action);
    expect(localizeApiBody(body, 'en')).toBe(body);
  });

  it('asks about an account switch in the reader’s language', () => {
    const one = githubBlocker('locked_to_account', { account: organization, installationId: '10', previous, sites: 1 });
    const many = githubBlocker('locked_to_account', { account: organization, installationId: '10', previous, sites: 4, buildEngine: true });
    const none = githubBlocker('locked_to_account', { account: organization, installationId: '10', previous });
    expect(localizedMessage('sv', one.message)).toBe('Byta till moveria-ab? 1 sajt har sitt kodförråd kvar i old-org.');
    expect(localizedMessage('de', many.message)).toBe('Zu moveria-ab wechseln? 4 Websites behalten ihre Repositorys in old-org, und die GitHub-Build-Engine läuft dort.');
    expect(localizedMessage('nl', none.message)).toBe('moveria-ab gebruiken in plaats van old-org?');
  });

  it('names every fix in the reader’s language, and leaves an unknown label as served', () => {
    const labels = new Set(blockersLabels());
    for (const language of LANGUAGES) {
      const t = orgTranslator(labelsFor(language, 'org.'));
      for (const label of labels) expect(githubActionLabel(label, t), `${language} ${label}`).not.toBe(label);
      expect(githubActionLabel('Something GitHub said', t)).toBe('Something GitHub said');
    }
    const sv = orgTranslator(labelsFor('sv', 'org.'));
    expect(githubActionLabel('Use moveria-ab', sv)).toBe('Använd moveria-ab');
    expect(githubActionLabel(connectPersonalAction('anna', true).label, sv)).toBe('Anslut @anna');
    expect(githubActionLabel(connectPersonalAction('anna', false).label, sv)).toBe('Logga in på GitHub för att ansluta @anna');
    expect(githubActionLabel('Connect GitHub', sv)).toBe(sv('org.github.connect'));
    const english = orgTranslator(null);
    for (const label of labels) expect(githubActionLabel(label, english)).toBe(label);
  });

  function blockersLabels(): string[] {
    // Without an account a label would name "this account"; a diagnosis never offers that.
    return blockers().map(blocker => blocker.action?.label).filter((label): label is string => Boolean(label) && !label!.endsWith('this account'));
  }
});

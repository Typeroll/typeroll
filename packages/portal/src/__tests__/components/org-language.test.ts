// The Organization settings (/app/settings/**) in the person's interface
// language: the pages read their words from i18n/catalogs/<language>/org.json
// and hand them to their components, which read English without them.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, INTERFACE_TERMS, catalogIssues, type InterfaceLanguage } from '@typeroll/shared';
import { labelsFor, PORTAL_CATALOGS, translator } from '../../i18n';
import { marked, orgTranslator, rich, segments } from '../../components/org-i18n';
import { NameForm, PasswordForm, SessionList } from '../../components/AccountSecurity';
import PersonalApiToken from '../../components/PersonalApiToken';
import OrgApiKeyManager from '../../components/OrgApiKeyManager';
import OrganizationMembers from '../../components/OrganizationMembers';
import OrganizationDnsSettings from '../../components/OrganizationDnsSettings';
import PublishingTabs from '../../components/PublishingTabs';
import { usageCost, usagePeriodLabel } from '../../components/AiUsageReport';
import { moveSteps, moveSummary, SiteMoveSteps, type MoveView } from '../../components/SiteMoveSteps';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const orgKeys = Object.keys(PORTAL_CATALOGS.en).filter(key => key.startsWith('org.'));
const only = (language: InterfaceLanguage) => Object.fromEntries(Object.entries(PORTAL_CATALOGS[language]).filter(([key]) => key.startsWith('org.')));
const labels = (language: InterfaceLanguage) => labelsFor(language, 'org.', 'core.');
const sv = orgTranslator(labels('sv'));
const html = (component: unknown, props: Record<string, unknown>) => renderToStaticMarkup(createElement(component as never, props as never));

const PAGES = ['index', 'account', 'members', 'people', 'access', 'api-keys', 'ai-assistant', 'ai-assistant/usage', 'ai-connections', 'dns', 'email', 'publishing', 'transfers', 'transfers/[transferId]'];

describe('the catalog of the Organization settings', () => {
  it('is complete in every language, keeps its placeholders and uses the shared terms', () => {
    expect(orgKeys.length).toBeGreaterThan(900);
    for (const language of INTERFACE_LANGUAGES) {
      if (language === 'en') continue;
      expect(catalogIssues(language, only(language), only('en')), language).toEqual([]);
      for (const key of orgKeys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    }
  });

  it('keeps the markup of a message in every language', () => {
    const tags = (message: string) => (message.match(/<\/?[a-z][a-z0-9]*>/g) ?? []).sort();
    for (const language of INTERFACE_LANGUAGES) for (const key of orgKeys) expect(tags(PORTAL_CATALOGS[language][key]!), `${language} ${key}`).toEqual(tags(PORTAL_CATALOGS.en[key]!));
  });

  it('names roles, pages and things as the term list does', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language), terms = INTERFACE_TERMS[language];
      expect(t('org.role.owner').toLowerCase(), language).toBe(terms['term.owner'].toLowerCase());
      expect(t('org.role.admin').toLowerCase(), language).toBe(terms['term.administrator'].toLowerCase());
      expect(t('org.role.editor').toLowerCase(), language).toBe(terms['term.editor'].toLowerCase());
      expect(t('org.common.cancel').toLowerCase(), language).toBe(terms['term.cancel'].toLowerCase());
      expect(t('org.transfers.title').toLowerCase(), language).toContain(terms['term.site'].toLowerCase().slice(0, 4));
    }
    expect([sv('org.role.owner'), sv('org.role.admin'), sv('org.transfers.title'), sv('org.move.step_hand_over')]).toEqual(['Ägare', 'Administratör', 'Sajtöverlåtelser', 'Lämna över sajten']);
  });
});

describe('the pages of the Organization settings', () => {
  it.each(PAGES)('%s reads its words from the catalog', page => {
    const source = read(`../../pages/app/settings/${page}.astro`);
    expect(source).toMatch(/orgPage\(Astro[,)]/);
    expect(source).toMatch(/<AppLayout title=\{t\('org\.[a-z_.]+'/);
    // Every key the page names is in the catalog.
    for (const [, key] of source.matchAll(/\bt\('(org\.[a-z0-9_.]+)'/g)) expect(orgKeys.some(known => known === key || known === `${key}.other`), `${page} ${key}`).toBe(true);
    // Its own client components get the words.
    for (const [, island] of source.matchAll(/<((?:NameForm|PasswordForm|SessionList|McpConnectLinks|PersonalApiToken|OrgApiKeyManager|OrganizationMembers|OrganizationAiSettings|AiUsageReport|OrganizationDnsSettings|PublishingTabs|SiteMoveSteps)\b[^>]*)>/g)) expect(island, page).toContain('labels={labels}');
  });

  it('names every key its components use', () => {
    for (const file of ['AccountSecurity', 'McpConnectLinks', 'PersonalApiToken', 'OrgApiKeyManager', 'OrganizationMembers', 'OrganizationAiSettings', 'AiUsageReport', 'OrganizationDnsSettings', 'PublishingTabs', 'PublishingGithubPermissions', 'OrganizationAnalytics', 'PublishingConnections', 'PublishingGithubConnection', 'PublishingBuilds', 'BuildAgents', 'SiteMoveSteps']) {
      const source = read(`../../components/${file}.tsx`);
      const used = [...source.matchAll(/\bt\('(org\.[a-z0-9_.]+)'/g)].map(match => match[1]!);
      expect(used.length, file).toBeGreaterThan(0);
      for (const key of used) expect(orgKeys.some(known => known === key || known === `${key}.other`), `${file} ${key}`).toBe(true);
    }
  });
});

describe('the components of the Organization settings', () => {
  it('read Swedish with the page\'s words and English without them', () => {
    const cases: Array<[unknown, Record<string, unknown>, Array<Parameters<typeof sv>[0]>]> = [
      [NameForm, { initialName: 'Ada' }, []],
      [PasswordForm, { email: 'ada@example.test' }, []],
      [SessionList, { initial: [{ id: 'a', client: 'Firefox', signed_in_at: '2026-03-01T10:00:00Z', last_active_at: '2026-03-01T10:00:00Z', current: true }, { id: 'b', client: 'Safari', signed_in_at: '2026-03-02T10:00:00Z', last_active_at: '2026-03-02T10:00:00Z', current: false }] }, ['org.account.this_browser']],
      [PersonalApiToken, { organizations: [{ id: 'one', name: 'One' }] }, []],
      [OrgApiKeyManager, { initialKeys: [] }, []],
      [OrganizationMembers, { orgId: 'one', organizationName: 'One', currentUserId: 'u1', currentRole: 'owner', canManage: true, initial: { members: [{ id: 'u1', email: 'ada@example.test', display_name: 'Ada', role: 'owner', joined_at: '2026-01-01T00:00:00Z' }], invites: [] } }, ['org.role.owner']],
      [OrganizationDnsSettings, { orgId: 'one', organizationName: 'One' }, []],
      [PublishingTabs, {}, ['org.publishing.tab_builds', 'org.agents.title']],
      [SiteMoveSteps, { orgId: 'one', transferId: 't' }, ['org.move.reading']],
    ];
    for (const [component, props, keys] of cases) {
      const english = html(component, props), swedish = html(component, { ...props, labels: labels('sv') });
      const name = (component as { name: string }).name;
      expect(swedish, name).not.toBe(english);
      for (const key of keys) {
        expect(swedish, `${name} ${key}`).toContain(sv(key));
        expect(english, `${name} ${key}`).toContain(PORTAL_CATALOGS.en[key]!);
        expect(swedish, `${name} ${key}`).not.toContain(`>${PORTAL_CATALOGS.en[key]!}<`);
      }
    }
  });

  it('write a month of the AI usage in the person\'s language and keep the API\'s label for anything else', () => {
    const march = { id: '2026-03', kind: 'month', label: 'March 2026' };
    expect(usagePeriodLabel(march, orgTranslator(), 'en')).toBe('March 2026');
    expect(usagePeriodLabel(march, sv, 'sv')).toBe('Mars 2026');
    expect(usagePeriodLabel(march, orgTranslator(labels('de')), 'de')).toBe('März 2026');
    expect(usagePeriodLabel(march, orgTranslator(labels('fr')), 'fr')).toBe('Mars 2026');
    expect(usagePeriodLabel({ id: 'last_30_days', kind: 'last_30_days', label: 'Last 30 days' }, sv, 'sv')).toBe(sv('org.usage.last_30_days'));
    expect(usagePeriodLabel({ id: 'custom', kind: 'other', label: 'As given' }, sv, 'sv')).toBe('As given');
    expect(usageCost(1234.5)).toBe(usageCost(1234.5, 'en'));
    expect(usageCost(1234.5, 'sv')).not.toBe(usageCost(1234.5, 'en'));
    // The ledger keeps writing the report's own labels and ids; nothing there reads the language.
    expect(read('../../lib/ai/usage-ledger.ts')).not.toMatch(/interfaceLanguage|i18n/);
  });

  it('hand the page\'s words to the shared components inside them', () => {
    const swedish = html(PublishingTabs, { labels: labels('sv') });
    expect(swedish).toContain(`<h2>${PORTAL_CATALOGS.sv['core.hosting.title']}</h2>`);
    expect(swedish).not.toContain('Add Hosting Group');
    expect(read('../../pages/app/settings/publishing.astro')).toContain("'core.hosting.'");
    for (const [file, child] of [['PublishingConnections', 'PublishingCloudflareConnection'], ['PublishingConnections', 'ConnectionMenu'], ['PublishingGithubConnection', 'ConnectionMenu'], ['OrganizationDnsSettings', 'RuleForm'], ['PersonalApiToken', 'PasswordConfirmation'], ['OrgApiKeyManager', 'PasswordConfirmation']] as const)
      expect(read(`../../components/${file}.tsx`), `${file} ${child}`).toMatch(new RegExp(`<${child}\\b[^>]*labels=\\{labels`));
    expect(read('../../pages/app/settings/email.astro')).toContain("labels={coreLabels(language, 'email_settings')}");
    expect(read('../../pages/app/settings/members.astro')).toContain("labels={coreLabels(language, 'invitations', 'content_choice')}");
  });

  it('say where a move stands in Swedish', () => {
    const view = {
      next_action: 'approve', next_step: 'API text.', decided_by: null, you_decide: true,
      migration: { state: 'ready', mode: 'zone_moves', error: null, warnings: [], leftovers: [], source: { website_host: 'example.com' }, copy: { unique: 9, cursor: 3 }, proof: null, zone: { name: 'example.com', target_name_servers: [], plan: null, applied: {} } },
      transfer: { id: 't', status: 'executing', direction: 'outgoing', digest: '', inventory: {}, expires_at: '', cancellable: true, cancel_requested: null, source: { site_id: 's', site_name: 'S', organization_id: 'agency' }, target: { organization_name: 'Client', site_id: 's' }, execution: { step: 'move_domain', notes: [], waiting: null }, cleanup: null },
    } as unknown as MoveView;
    const { steps, now } = moveSteps(view, sv);
    expect(steps).toEqual(['Kopiera den publicerade sajten', 'Förbered domänen', 'Godkänn flytten', 'Flytta domänen', 'Verifiera vem som visar den', 'Lämna över sajten', 'Publicera en gång och städa upp']);
    expect(steps[now]).toBe('Godkänn flytten');
    expect(moveSummary(view, sv)).toBe('Allt är klart. Godkänn att example.com flyttas.');
    expect(moveSteps(view).steps[now]).toBe('Approve the move');
  });
});

describe('a message with markup', () => {
  it('is cut at its placeholders and tags, wherever the language puts them', () => {
    expect(segments('Före {link} efter.')).toEqual([{ text: 'Före ' }, { text: '{link}', slot: 'link' }, { text: ' efter.' }]);
    const p = (node: unknown) => renderToStaticMarkup(createElement('p', null, node as never));
    expect(p(rich('Öppna {link} nu', { link: createElement('a', { href: '/x' }, 'sidan') }))).toBe('<p>Öppna <a href="/x">sidan</a> nu</p>');
    expect(p(marked('Ansluten till <b>Acme</b> via <a>GitHub</a>.', { a: text => createElement('a', { href: '/g' }, text) }))).toBe('<p>Ansluten till <strong>Acme</strong> via <a href="/g">GitHub</a>.</p>');
  });
});

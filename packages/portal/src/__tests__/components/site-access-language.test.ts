// A Site's access and connection screens in the person's interface language:
// domain, DNS, sharing, handover, owner review, API keys, people, email and
// integrations. Their own words come from the portal's catalogs (the site
// area); names people gave, addresses and technical values stay.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, INTERFACE_TERMS } from '@typeroll/shared';
import ApiKeyManager from '../../components/ApiKeyManager';
import ContentAccessForm from '../../components/ContentAccessForm';
import DomainManager, { DOMAIN_REMOVAL_NO_PUBLISH_TEXT } from '../../components/DomainManager';
import HandoverEditor from '../../components/HandoverEditor';
import InboundEmailSettings from '../../components/InboundEmailSettings';
import IntegrationsSettings from '../../components/IntegrationsSettings';
import SharingManager from '../../components/SharingManager';
import SiteMembersManager, { type SiteAuditRow, type SiteInviteRow, type SiteMemberRow } from '../../components/SiteMembersManager';
import { labelsFor, PORTAL_CATALOGS, translator } from '../../i18n';

const PREFIXES = ['site.domains.', 'site.dns.', 'site.sharing.', 'site.handover.', 'site.owner_review.', 'site.api_keys.', 'site.people.', 'site.email.', 'site.integrations.'];
const keys = Object.keys(PORTAL_CATALOGS.en).filter(key => PREFIXES.some(prefix => key.startsWith(prefix)));
const page = (name: string) => fs.readFileSync(fileURLToPath(new URL(`../../pages/app/sites/[siteId]/settings/${name}`, import.meta.url)), 'utf8');
const component = (name: string) => fs.readFileSync(fileURLToPath(new URL(`../../components/${name}.tsx`, import.meta.url)), 'utf8');
const sv = translator('sv');
const labels = (...prefixes: string[]) => labelsFor('sv', ...prefixes, 'site.common.');
const render = renderToStaticMarkup;

describe('the catalog of a Site\'s access and connection screens', () => {
  it('has every text in every interface language', () => {
    expect(keys.length).toBeGreaterThan(300);
    for (const language of INTERFACE_LANGUAGES) for (const key of keys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
  });

  it('names things as the term list does', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language), terms = INTERFACE_TERMS[language];
      expect(t('site.people.leave_this_site').toLowerCase(), language).toContain(terms['term.site'].toLowerCase());
      expect(t('site.people.invitations').toLowerCase(), language).toBe(terms['term.invitation.plural'].toLowerCase());
      expect(t('site.people.invite').toLowerCase(), language).toBe(terms['term.invite'].toLowerCase());
      expect(t('site.domains.remove_domain').toLowerCase(), language).toContain(terms['term.domain'].toLowerCase());
      expect(t('site.domains.remove_domain').toLowerCase(), language).toContain(terms['term.remove'].toLowerCase());
      expect(t('site.people.choose_content_type').toLowerCase(), language).toContain(terms['term.content_type'].toLowerCase());
    }
    expect([sv('site.dns.heading'), sv('site.sharing.heading'), sv('site.handover.heading'), sv('site.api_keys.heading'), sv('site.people.heading'), sv('site.integrations.heading')])
      .toEqual(['DNS-poster', 'Delning', 'Överlämning', 'API-nycklar', 'Personer', 'Integrationer']);
  });

  it('keeps the removal note of the domain as its English text', () => {
    expect(DOMAIN_REMOVAL_NO_PUBLISH_TEXT).toBe('Removing the domain changes what visitors reach there, which needs the publish permission. Ask someone who can publish this site.');
    expect(PORTAL_CATALOGS.en['site.domains.remove_needs_publish']).toBe(DOMAIN_REMOVAL_NO_PUBLISH_TEXT);
  });
});

describe('the pages', () => {
  it('read their words from the catalog and hand the components theirs', () => {
    const expected: Record<string, string[]> = {
      'dns.astro': ["t('site.dns.heading')", "around('site.dns.intro')", "t('site.sharing.back_to_settings')"],
      'dns/new.astro': ["t('site.dns.new_heading')", "t('site.dns.back')"],
      'dns/[recordId].astro': ["t('site.dns.edit_heading')", "t('site.dns.back')"],
      'sharing.astro': ["t('site.sharing.heading')", "t('site.sharing.see_people')", "labels={labelsFor(language, 'site.sharing.', 'site.common.')}"],
      'handover.astro': ["t('site.handover.heading')", "around('site.handover.intro')", "labels={labelsFor(language, 'site.handover.', 'site.common.')}"],
      'owner-review.astro': ["t('site.owner_review.heading')", "t('site.owner_review.save')", 'data-words={JSON.stringify(words)}', 'words.settings_saved'],
      'api-keys.astro': ["t('site.api_keys.intro')", "t('site.api_keys.shared_note')", "labels={labelsFor(language, 'site.api_keys.', 'site.sharing.', 'site.common.', 'core.password_confirmation.', 'core.common.')}"],
      'people.astro': ["t('site.people.heading')", "t('site.people.nobody_listed')", "labelsFor(language, 'site.people.', 'site.common.', 'core.content_choice.', 'core.common.', 'core.roles.')", 'labels={labels}', "labels={coreLabels(language, 'invitations', 'content_choice')}"],
      'people/[userId].astro': ["t('site.people.content_for', { name })", "labels={labelsFor(language, 'site.people.', 'site.common.')}"],
      'email.astro': ["t('site.email.heading')", "labels={labelsFor(language, 'site.email.')}", "labels={coreLabels(language, 'email_settings')}"],
      'integrations.astro': ["t('site.integrations.intro')", "labels={labelsFor(language, 'site.integrations.', 'site.conversions.', 'site.common.')}"],
    };
    for (const [name, texts] of Object.entries(expected)) {
      const source = page(name);
      expect(source, name).toContain('Astro.locals.interfaceLanguage');
      for (const text of texts) expect(source, `${name}: ${text}`).toContain(text);
    }
    // No English sentence is left in the owner review script.
    expect(page('owner-review.astro')).not.toMatch(/'Review settings saved\.'|'Open private review'|'No proposals in this version\.'/);
  });

  it('use only keys the catalog has', () => {
    const sources = [...['dns.astro', 'dns/new.astro', 'dns/[recordId].astro', 'sharing.astro', 'handover.astro', 'owner-review.astro', 'api-keys.astro', 'people.astro', 'people/[userId].astro', 'email.astro', 'integrations.astro'].map(page),
      ...['ApiKeyManager', 'ContentAccessForm', 'DomainManager', 'HandoverEditor', 'InboundEmailSettings', 'IntegrationsSettings', 'SharingManager', 'SiteMembersManager'].map(component)];
    const used = new Set(sources.flatMap(source => [...source.matchAll(/'(site\.[a-z0-9_.]+)'/g)].map(match => match[1]!)).filter(key => !key.endsWith('.')));
    expect(used.size).toBeGreaterThan(250);
    const known = (key: string) => key in PORTAL_CATALOGS.en || `${key}.other` in PORTAL_CATALOGS.en;
    expect([...used].filter(key => !known(key))).toEqual([]);
  });
});

describe('the components', () => {
  it('show sharing in Swedish, and in English without labels', () => {
    const share = { id: 's1', site_id: 'cafe', owner_org_id: 'o1', shared_with_org_id: 'org_partner', permission: 'write' as const, created_at: Date.UTC(2026, 0, 5), created_by: 'u1', state: 'pending' as const, label: 'Acme' };
    const swedish = render(createElement(SharingManager, { siteId: 'cafe', initialShares: [share], labels: labels('site.sharing.') }));
    expect(swedish).toContain('>Delning</h2>');
    expect(swedish).toContain('Ge åtkomst');
    expect(swedish).toContain('väntar på deras godkännande; ingen åtkomst än');
    expect(swedish).toContain('>Skriva</option>');
    expect(swedish).toContain('title="Återkalla den här delningen"');
    expect(swedish).toContain('Acme');
    expect(swedish).not.toMatch(/Grant access|waiting for them|>Write</);
    const english = render(createElement(SharingManager, { siteId: 'cafe', initialShares: [] }));
    expect(english).toContain('>Sharing</h2>');
    expect(english).toContain('Grant access');
    expect(english).toContain('No shares yet. Grant access to give another organization read, write, or admin permission on this site.');
  });

  it('show the API keys in Swedish, and in English without labels', () => {
    const key = { id: 'abc', name: 'Assistent', created_at: '2026-01-05T10:00:00Z', created_by: 'eva@example.com' };
    const swedish = render(createElement(ApiKeyManager, { siteId: 'cafe', initialKeys: [key], labels: labels('site.api_keys.', 'site.sharing.') }));
    expect(swedish).toContain('>API-nycklar</h2>');
    expect(swedish).toContain('Ny nyckel');
    expect(swedish).toContain('Typerolls MCP-server</a>');
    expect(swedish).toMatch(/skapad .+ av eva@example\.com/);
    expect(swedish).toContain('typeroll_live_abc_…');
    expect(swedish).not.toMatch(/New key|For access via|created .+ by /);
    const english = render(createElement(ApiKeyManager, { siteId: 'cafe', initialKeys: [], newName: '' }));
    expect(english).toContain('>API keys</h2>');
    expect(english).toContain('For access via the public REST API and the <a');
    expect(english).toContain('Typeroll MCP server</a>.');
    expect(english).toContain('placeholder="Key name (e.g. Website assistant)"');
    expect(english).toContain('>Create</button>');
  });

  it('show the handover in Swedish, and in English without labels', () => {
    const initial = { lock_structure: true, checklist: [{ id: 'photos', label: 'Byt bilderna', done: true }, { id: 'domain', label: 'Koppla domänen' }] };
    const swedish = render(createElement(HandoverEditor, { siteId: 'cafe', initial, pages: [], labels: labels('site.handover.') }));
    expect(swedish).toContain('Struktur och startsida');
    expect(swedish).toContain('Lås strukturen för redaktörer');
    expect(swedish).toContain('· 1 av 2 klara');
    expect(swedish).toContain('aria-label="Flytta upp: Koppla domänen"');
    expect(swedish).toContain('>Spara överlämning</button>');
    expect(swedish).toContain('>Ta bort överlämning</button>');
    expect(swedish).not.toMatch(/Save handover|Checklist\b|Start page/);
    const english = render(createElement(HandoverEditor, { siteId: 'cafe', initial, pages: [] }));
    expect(english).toContain('Structure and start page');
    expect(english).toContain('· 1 of 2 done');
    expect(english).toContain('aria-label="Move up: Koppla domänen"');
    expect(english).toContain('>Save handover</button>');
  });

  it('show a Site\'s people in Swedish with dates in that language, and in English without labels', () => {
    const member: SiteMemberRow = { user_id: 'u1', email: 'eva@example.com', display_name: 'Eva', role: 'editor', capabilities: [], content_types: null, added_at: '2026-03-05T10:00:00Z', added_by: 'u0', updated_at: null };
    const invite: SiteInviteRow = { id: 'i1', email: 'ny@example.com', role: 'editor', capabilities: [], content_types: [], state: 'active', created_by: 'u0', created_at: '2026-03-01T10:00:00Z', expires_at: '2026-03-15T10:00:00Z', revoked_at: null, used_at: null };
    const audit: SiteAuditRow[] = [
      { id: 'a1', action: 'access_group_moved', at: '2026-03-02T10:00:00Z', via: 'portal', actor: { kind: 'platform_admin', id: 'p1' }, target_email: null, from_group: null, to_group: 'north', reason: 'Flytt' },
      { id: 'a2', action: 'custom_action', at: '2026-03-02T10:00:00Z', via: 'api', actor: { kind: 'org_key', id: 'k1' }, target_email: 'eva@example.com' },
    ];
    const props = { mode: 'manager' as const, siteId: 'cafe', siteName: 'Café Norr', members: [member], invites: [invite], audit, contentTypes: [] };
    const swedish = render(createElement(SiteMembersManager, { ...props, labels: labels('site.people.') }));
    expect(swedish).toContain('Bjud in någon till Café Norr');
    expect(swedish).toContain('Personer med åtkomst');
    expect(swedish).toContain('Tillagd 5 mars 2026');
    expect(swedish).toContain('Går ut 15 mars 2026');
    expect(swedish).toContain('aria-label="Roll för eva@example.com"');
    expect(swedish).toContain('inget innehåll än');
    expect(swedish).toContain('Flyttades till en annan grupp');
    expect(swedish).toContain('från standardgruppen till north');
    expect(swedish).toContain('av Typerolls support');
    expect(swedish).toContain('Orsak: Flytt');
    expect(swedish).toContain('1 väntar på besked.');
    // An action the portal has no word for keeps its code.
    expect(swedish).toContain('<strong>custom_action</strong>');
    expect(swedish).not.toMatch(/People with access|Access history|Send again|Also allow|Added 5/);
    const english = render(createElement(SiteMembersManager, props));
    expect(english).toContain('Invite someone to Café Norr');
    expect(english).toContain('Added 5 Mar 2026');
    expect(english).toContain('Expires 15 Mar 2026');
    expect(english).toContain('from the default group to north');
    expect(english).toContain(' by Typeroll support');
    expect(english).toContain('1 waiting for an answer.');
    const own = { mode: 'member' as const, siteId: 'cafe', siteName: 'Café Norr', self: { userId: 'u1', role: 'editor' as const, capabilities: [] } };
    expect(render(createElement(SiteMembersManager, { ...own, labels: labels('site.people.') }))).toContain('>Lämna den här sajten</button>');
    expect(render(createElement(SiteMembersManager, own))).toContain('>Leave this site</button>');
  });

  it('show the content choice of one person in Swedish, and in English without labels', () => {
    const props = { siteId: 'cafe', userId: 'u1', options: [{ id: 'news', label: 'Nyheter' }], initial: ['news'], backHref: '/back' };
    const swedish = render(createElement(ContentAccessForm, { ...props, labels: labels('site.people.') }));
    expect(swedish).toContain('Får ändra');
    expect(swedish).toContain('>Spara</button>');
    expect(swedish).toContain('>Avbryt</a>');
    const english = render(createElement(ContentAccessForm, props));
    expect(english).toContain('May change');
    expect(english).toContain('>Save</button>');
    expect(english).toContain('>Cancel</a>');
  });

  it('show the states that load in the browser in Swedish, and in English without labels', () => {
    expect(render(createElement(DomainManager, { siteId: 'cafe', labels: labels('site.domains.') }))).toContain('Läser in domänstatus…');
    expect(render(createElement(DomainManager, { siteId: 'cafe' }))).toContain('Loading domain status…');
    expect(render(createElement(IntegrationsSettings, { siteId: 'cafe', labels: labels('site.integrations.') }))).toContain('Läser in integrationer…');
    expect(render(createElement(IntegrationsSettings, { siteId: 'cafe' }))).toContain('Loading integrations…');
    const inbound = render(createElement(InboundEmailSettings, { siteId: 'cafe', labels: labelsFor('sv', 'site.email.') }));
    expect(inbound).toContain('<h2>Inkommande e-post och vidarebefordran</h2>');
    expect(inbound).toContain('Läser in inställningarna för vidarebefordran…');
    const english = render(createElement(InboundEmailSettings, { siteId: 'cafe' }));
    expect(english).toContain('<h2>Incoming email &amp; forwarding</h2>');
    expect(english).toContain('Loading forwarding settings…');
  });

  it('have no English sentence left in their source', () => {
    expect(component('DomainManager')).not.toMatch(/How going live works|Check DNS status|Use this domain|Point your DNS/);
    expect(component('IntegrationsSettings')).not.toMatch(/Add another tool|Where do I find this|Disconnect \$\{|Not complete/);
    expect(component('SiteMembersManager')).not.toMatch(/People with access|Access history|Leave this site|Send again/);
    expect(component('InboundEmailSettings')).not.toMatch(/Forwarding enabled|Enable forwarding/);
  });
});

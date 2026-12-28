// The publishing and DNS parts shared by the Organization's and a Site's
// settings (domains, the Cloudflare connection, Site DNS) read in the person's
// interface language when the page passes `labels`, and in English without.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, catalogIssues, type InterfaceLanguage } from '@typeroll/shared';
import { PORTAL_CATALOGS, labelsFor } from '../../i18n';
import ConnectionMenu from '../../components/ConnectionMenu';
import OrganizationDomainStatus from '../../components/OrganizationDomainStatus';
import OrganizationDomainSetup from '../../components/OrganizationDomainSetup';
import PublishingDomains from '../../components/PublishingDomains';
import PublishingDomainGuide, { DOMAIN_NO_PUBLISH_TEXT } from '../../components/PublishingDomainGuide';
import PublishingDomainOnboarding from '../../components/PublishingDomainOnboarding';
import PublishingCloudflareConnection from '../../components/PublishingCloudflareConnection';
import CloudflarePermissionUpdate from '../../components/CloudflarePermissionUpdate';
import SiteDnsRecords, { RuleForm, SiteDnsRecordPage, ruleText } from '../../components/SiteDnsRecords';
import { CLOUDFLARE_STATUS, cloudflareDiagnosisAt, cloudflareStatus, cloudflareStatusWord, fallbackCloudflareDiagnosis, sessionExpired, SESSION_EXPIRED } from '../../components/cloudflare-return';
import { switchQuestion } from '../../components/github-return';
import { coreT } from '../../components/publishing-text';

const SECTIONS = ['connection_menu', 'domain_status', 'domain_setup', 'domain_onboarding', 'domain_guide', 'cloudflare_update', 'cloudflare', 'github_return', 'domains', 'dns'];
const labels = (language: InterfaceLanguage) => labelsFor(language, 'core.common.', ...SECTIONS.map(section => `core.${section}.`));
const sv = labels('sv');
const source = (name: string) => fs.readFileSync(fileURLToPath(new URL(`../../components/${name}`, import.meta.url)), 'utf8');
const render = (component: unknown, props: Record<string, unknown>) => renderToStaticMarkup(createElement(component as never, props as never));

describe('the publishing and DNS words', () => {
  it('exist in every interface language, with their placeholders and the shared terms', () => {
    const own = (catalog: Record<string, string>) => Object.fromEntries(Object.entries(catalog).filter(([key]) => SECTIONS.some(section => key.startsWith(`core.${section}.`))));
    expect(Object.keys(own(PORTAL_CATALOGS.en)).length).toBeGreaterThan(400);
    for (const language of INTERFACE_LANGUAGES) {
      if (language === 'en') continue;
      expect(catalogIssues(language, own(PORTAL_CATALOGS[language]), own(PORTAL_CATALOGS.en)), language).toEqual([]);
      // A translation that only repeats the English sentence is a gap.
      const same = Object.entries(own(PORTAL_CATALOGS[language])).filter(([key, text]) => text === PORTAL_CATALOGS.en[key] && text.split(' ').length > 4 && !text.includes('→'));
      expect(same.map(([key]) => key), language).toEqual([]);
    }
  });

  it('are read through the translator in each component, never written into it', () => {
    for (const name of ['ConnectionMenu.tsx', 'OrganizationDomainStatus.tsx', 'OrganizationDomainSetup.tsx', 'PublishingDomainOnboarding.tsx', 'PublishingDomainGuide.tsx',
      'CloudflarePermissionUpdate.tsx', 'PublishingCloudflareConnection.tsx', 'PublishingDomains.tsx', 'SiteDnsRecords.tsx']) {
      const text = source(name);
      expect(text, name).toContain("from './publishing-text'");
      expect(text, name).toContain('coreT(labels)');
      // No sentence is left between tags: text nodes are `{t(…)}`.
      expect(text.match(/>[A-Z][a-z]+ [a-z]+ [a-z ,’']+[.…]?</g) ?? [], name).toEqual([]);
    }
    // Nested parts get the labels the page gave.
    expect(source('PublishingDomains.tsx')).toContain('<PublishingDomainGuide siteId={siteId} canPublish={canPublish} labels={labels} />');
    expect(source('PublishingDomainGuide.tsx')).toContain('<PublishingDomainOnboarding siteId={siteId} labels={labels} />');
    expect(source('PublishingCloudflareConnection.tsx')).toContain('labels={labels} />}');
  });
});

describe('the domain parts in Swedish', () => {
  it('the connection menu', () => {
    const html = render(ConnectionMenu, { label: 'GitHub', consequence: '', onDisconnect: () => {}, labels: sv });
    expect(html).toContain('aria-label="Fler val för GitHub"');
    expect(render(ConnectionMenu, { label: 'GitHub', consequence: '', onDisconnect: () => {} })).toContain('aria-label="More GitHub options"');
  });

  it('the shared media domain status', () => {
    const status = { state: 'pending', hostname: 'media.example.com', message: 'From the server.', account_name: 'Acme', checked_at: '2026-12-01T10:00:00Z', steps: [{ title: 'One', description: 'Two' }] };
    const html = render(OrganizationDomainStatus, { status, checking: false, onRefresh: async () => undefined, labels: sv });
    for (const text of ['Status för den gemensamma mediedomänen', 'Väntar på att domänen aktiveras', 'Värdnamn för media: <strong>media.example.com</strong>', 'Cloudflare-konto: <strong>Acme</strong>',
      'Senast kontrollerad: <time', 'Kontrollera domänstatus', 'En kontroll ändrar inte DNS och publicerar ingen sajt.', 'Så ställer du in']) expect(html).toContain(text);
    // What the server says stays as it came.
    expect(html).toContain('From the server.');
    const english = render(OrganizationDomainStatus, { status, checking: false, onRefresh: async () => undefined });
    for (const text of ['Shared media domain status', 'Waiting for domain activation', 'Media host: <strong>media.example.com</strong>', 'Check domain status']) expect(english).toContain(text);
  });

  it('the domain setup, the card and the guide', () => {
    const setup = render(OrganizationDomainSetup, { data: { revision: '1' }, busy: false, onSetup: async () => {}, labels: sv });
    for (const text of ['Välj en domän och namnge sedan underdomänerna för media och sajter.', 'Läser in Cloudflare-domäner…', 'Cloudflare-domän', 'Välj en domän', 'aria-label="Uppdatera domänlistan"', 'Ställ in domäner']) expect(setup).toContain(text);
    expect(render(OrganizationDomainSetup, { data: { revision: '1' }, busy: false, onSetup: async () => {} })).toContain('Select a domain, then name the subdomains for media and sites.');

    const card = render(PublishingDomains, { labels: sv });
    for (const text of ['>Domäner</h2>', 'Läser in…', 'Välj adresser för dina sajter och media. Varje sajt kan också använda en egen domän.', 'Läser in domäninställningar…']) expect(card).toContain(text);
    const english = render(PublishingDomains, {});
    for (const text of ['>Domains</h2>', 'Loading…', 'Choose addresses for your sites and media. Each site can also use its own domain.']) expect(english).toContain(text);
    const site = render(PublishingDomains, { siteId: 'cafe', currentAddress: 'cafe.sites.example.com', canPublish: false, labels: sv });
    for (const text of ['Adresser för sajt och media', 'Sajt: ingen egen adress ännu. Sajten publiceras på cafe.sites.example.com tills den har en.', 'Flytta din sajt till en domän', 'Det är inte bekräftat att trafiken går till sajten',
      'Lägg till den här domänen i hostingkontot', 'Domänzon', 'Skapa eller hitta zon', 'Uppdatera kontroller']) expect(site).toContain(text);

    const guide = render(PublishingDomainGuide, { siteId: 'cafe', labels: labels('de') });
    for (const text of ['Ihre Website auf eine Domain umziehen', 'Prüfungen aktualisieren', 'Diese Domain zum Hosting-Konto hinzufügen']) expect(guide).toContain(text);
    expect(render(PublishingDomainOnboarding, { siteId: 'cafe' })).toContain('Add this domain to the hosting account');
    expect(DOMAIN_NO_PUBLISH_TEXT).toBe('Publishing for the new domain and switching or restoring its traffic need the publish permission. Ask someone who can publish this site.');
  });
});

describe('the Cloudflare connection in Swedish', () => {
  const t = coreT(sv);
  const connection = { status: 'disconnected', revision: '1', cloudflare: null };

  it('the card', () => {
    const html = render(PublishingCloudflareConnection, { groupId: 'default', connection, available: true, returned: null, onRefresh: async () => {}, labels: sv });
    for (const text of ['aria-label="Cloudflare-anslutning"', 'Cloudflare bygger dina sajter och står för hostingen.', '>Anslut Cloudflare</button>']) expect(html).toContain(text);
    const english = render(PublishingCloudflareConnection, { groupId: 'default', connection, available: true, returned: null, onRefresh: async () => {} });
    for (const text of ['aria-label="Cloudflare connection"', 'Cloudflare builds and hosts your sites.', '>Connect Cloudflare</button>']) expect(english).toContain(text);
    const choosing = render(PublishingCloudflareConnection, { groupId: 'default', connection, available: true, returned: 'session_expired', onRefresh: async () => {}, labels: sv });
    expect(choosing).toContain('Din Typeroll-session avslutades medan du var hos Cloudflare, så inget anslöts.');
    expect(choosing).toContain('>Anslut Cloudflare igen</button>');
    const unmatched = render(PublishingCloudflareConnection, { groupId: 'default', connection, available: true, returned: 'state_expired', onRefresh: async () => {}, labels: sv });
    expect(unmatched).toContain('Den här Cloudflare-inloggningen startades inte i den här webbläsaren eller har gått ut, så inget ändrades.');
    expect(unmatched).toContain('>Detaljer</summary>');
    expect(unmatched).toContain('>Felsökningsguide</a>');
  });

  it('the status words and the client-made reasons', () => {
    expect(cloudflareStatus(t).connected).toBe('Ansluten');
    expect(cloudflareStatusWord('unavailable', true, t)).toBe('Inte ansluten');
    expect(cloudflareStatusWord('unavailable', false, t)).toBe('Inte tillgängligt');
    expect(sessionExpired(t).action?.label).toBe('Anslut Cloudflare igen');
    expect(fallbackCloudflareDiagnosis({ groupId: 'default', available: true, connection }, t).primary_action?.label).toBe('Anslut Cloudflare');
    const choose = { ...fallbackCloudflareDiagnosis({ groupId: 'default', available: true, connection, choices: [{ id: 'a', name: 'Acme' }] }), selection_expires_at: '2026-01-01T00:00:00Z', recheck_available: true };
    expect(cloudflareDiagnosisAt(choose, Date.parse('2026-01-02T00:00:00Z'), false, t).blockers[0]).toMatchObject({ code: 'account_choice_expired', action: { kind: 'retry', label: 'Kontrollera igen' } });
    // English is what every caller without labels gets, as before.
    expect(CLOUDFLARE_STATUS).toEqual({ unavailable: 'Unavailable', sign_in_required: 'Not connected', sign_in_pending: 'Waiting for Cloudflare', action_required: 'Not connected',
      choose: 'Choose an account', connected: 'Connected', needs_attention: 'Needs attention', retryable_error: 'Not connected' });
    expect(cloudflareStatusWord('unavailable', true)).toBe('Not connected');
    expect(SESSION_EXPIRED.action?.label).toBe('Connect Cloudflare again');
    expect(cloudflareDiagnosisAt(choose, Date.parse('2026-01-02T00:00:00Z')).blockers[0]?.action?.label).toBe('Check again');
    const diagnosis = { installations: [{ installation_id: '7', account: { login: 'acme', type: 'Organization' }, blockers: [{ code: 'locked_to_account', message: 'Q', previous_account: { id: '1', login: 'old' } }] }] };
    expect(switchQuestion(diagnosis as never, { kind: 'confirm_account_change', installation_id: '7' } as never, t)?.label).toBe('Byt');
    expect(switchQuestion(diagnosis as never, { kind: 'confirm_account_change', installation_id: '7' } as never)?.label).toBe('Switch');
  });

  it('the permission update', () => {
    const report = { connected: true, auth_method: 'oauth', account_name: 'Acme', permission_update: { required: true, hosting_group_ids: ['default'] },
      capabilities: [{ capability: 'redirect_rules', status: 'approval_required', enables: 'from the server' }] };
    const html = render(CloudflarePermissionUpdate, { groupId: 'default', report, labels: sv });
    for (const text of ['Uppdaterade behörigheter finns', 'Typeroll kan göra mer med Acme efter ett godkännande:', 'Skapa omdirigeringsregler för värdnamn som www', 'Godkänn uppdateringen']) expect(html).toContain(text);
    expect(render(CloudflarePermissionUpdate, { groupId: 'default', report })).toContain('<strong>Create redirect rules for hosts such as www</strong> — from the server.');
  });
});

describe('Site DNS in Swedish', () => {
  it('the page before its status arrives, and the record page', () => {
    expect(render(SiteDnsRecords, { siteId: 'cafe', siteName: 'Café', level: 'manage', canConfigure: true, labels: sv })).toContain('Läser in DNS-poster…');
    expect(render(SiteDnsRecords, { siteId: 'cafe', siteName: 'Café', level: 'manage', canConfigure: true })).toContain('Loading DNS records…');
    expect(render(SiteDnsRecordPage, { siteId: 'cafe', level: 'manage', labels: sv })).toContain('Läser in…');
  });

  it('the rule form and a rule in words', () => {
    const html = render(RuleForm, { busy: false, onAdd: () => {}, labels: sv });
    for (const text of ['Lägg till en regel', 'placeholder="@, mail eller *._domainkey"', 'Typer (ingen vald: alla typer)', 'Värdet börjar med (valfritt)', 'Skäl som visas för andra', 'value="Hanteras av din organisation."', 'Lägg till regel']) expect(html).toContain(text);
    const english = render(RuleForm, { busy: false, onAdd: () => {} });
    for (const text of ['Add a rule', 'placeholder="@, mail or *._domainkey"', 'value="Managed by your organization."', 'Add rule']) expect(english).toContain(text);
    const rule = { id: '1', name: '@', content_prefix: 'v=spf1', reason: 'r' } as never;
    expect(ruleText(rule)).toBe('@ (the domain itself) · all types · value starting with “v=spf1”');
    expect(ruleText(rule, coreT(sv))).toBe('@ (själva domänen) · alla typer · värde som börjar med ”v=spf1”');
  });

  it('counts by the language’s plural rules', () => {
    const t = coreT(sv);
    expect(t('core.dns.quota.count', { count: 1 })).toBe('1 post');
    expect(t('core.dns.quota.count', { count: 3 })).toBe('3 poster');
    expect(coreT()('core.dns.summary.rules', { count: 1 })).toBe('1 protection rule');
    expect(coreT()('core.dns.summary.rules', { count: 2 })).toBe('2 protection rules');
  });
});

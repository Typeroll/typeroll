// Server-side texts a person reads, in their language (lib/api-language.ts, lib/mail-language.ts):
// a save's refusal by the portal's cookie, the same request in English when it names no language,
// a message with a name in it (a pattern), a mail in the reader's language, and the texts a new
// form starts with, which follow the Site and not the person editing.

import { beforeEach, describe, expect, it } from 'vitest';
import type { APIRoute } from 'astro';
import { INTERFACE_LANGUAGES, MAIN_VERSION_ID, defaultFormTexts, paths, type Form, type Site, type SiteVersion } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { PORTAL_CATALOGS } from '../../i18n';
import { localizeApiBody, localizedApiError, localizedMessage } from '../../lib/api-language';
import { LANGUAGE_COOKIE } from '../../lib/interface-language';
import { siteInterfaceLanguage, siteMailLanguage } from '../../lib/mail-language';
import { withAccessRequest } from '../../lib/organization-access';
import { ownerReviewMessage } from '../../lib/owner-review-message';
import { reviewExpiry, reviewMailWords, reviewPageWordsByLanguage } from '../../lib/owner-review-language';
import { newFormEditorDefaults } from '../../lib/forms/default-texts';
import { publicationHostname } from '../../lib/publishing/domain-config';
import { connectionFailure } from '../../lib/publishing/http';

const ORG = 'orgone';
const SITE = 'mysite';
const swedishCookie = { cookie: `${LANGUAGE_COOKIE}=sv` };

async function setup(site: Partial<Site> = {}): Promise<string> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'Mon site', created_at: new Date().toISOString(), ...site } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false } satisfies Partial<SiteVersion>);
  const { createApiKey } = await import('../../lib/api-keys');
  return (await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' })).token;
}

/** Creates a form through the public API, as the app does: inside the request's scope, so the answer knows its language. */
async function createForm(token: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/forms/index') as { POST: APIRoute };
  const request = new Request(`http://localhost/api/v1/sites/${SITE}/forms`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body),
  });
  return withAccessRequest(request, async () => POST({ request, params: { siteId: SITE }, cookies: { get: () => undefined }, locals: {} } as never) as Promise<Response>);
}

describe('a refusal of a save', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('is said in Swedish to a person whose portal is in Swedish, and in English to a request that names no language', async () => {
    const token = await setup();
    expect((await createForm(token, {}, { id: 'contact', name: 'Contact', fields: [{ name: 'email', type: 'email', label: 'Email', required: true }] })).status).toBe(201);
    const swedish = await createForm(token, swedishCookie, { id: 'contact', name: 'Contact', fields: [{ name: 'email', type: 'email', label: 'Email', required: true }] });
    expect(swedish.status).toBe(409);
    expect(await swedish.json()).toMatchObject({ error: 'Formuläret ”contact” finns redan' });
    // The same request without a language: what the route wrote, as a machine client and MCP read it.
    const plain = await createForm(token, {}, { id: 'contact', name: 'Contact', fields: [{ name: 'email', type: 'email', label: 'Email', required: true }] });
    expect(await plain.json()).toMatchObject({ error: 'Form "contact" already exists' });
    const english = await createForm(token, { 'accept-language': 'en-GB' }, { id: 'contact', name: 'Contact', fields: [{ name: 'email', type: 'email', label: 'Email', required: true }] });
    expect(await english.json()).toMatchObject({ error: 'Form "contact" already exists' });
  });

  it('is said from the library that refused, with its code and details as they were', async () => {
    let refusal: unknown;
    try { publicationHostname('https://example.com/path'); } catch (error) { refusal = error; }
    const answer = (headers: Record<string, string>) => withAccessRequest(new Request('http://localhost/api/sites/s/domain', { headers }), async () => connectionFailure(refusal));
    expect(await (await answer(swedishCookie)).json()).toEqual({ error: 'Ange ett värdnamn, till exempel www.example.com, utan https:// eller sökväg.', code: 'invalid_hostname' });
    expect(await (await answer({})).json()).toEqual({ error: 'Enter a hostname such as www.example.com, without https:// or a path.', code: 'invalid_hostname' });
  });
});

describe('a message with a name in it', () => {
  it('is said from its pattern, with what stood in the placeholders put back', () => {
    expect(localizedApiError('sv', null, 'Form "kontakt-2" already exists')).toBe('Formuläret ”kontakt-2” finns redan');
    expect(localizedApiError('de', null, 'Style "hero" not found')).toBe(PORTAL_CATALOGS.de['system.message.pattern.style_not_found']!.replace('{id}', 'hero'));
    expect(localizedMessage('nl', 'At most 12 items')).toBe('Maximaal 12 items');
  });

  it('is left alone when it only resembles a pattern, and in English', () => {
    for (const text of ['Form "contact" already exists elsewhere', 'The Form "contact" already exists', 'Form "" already exists', 'Form already exists', 'Missing pageId']) {
      expect(localizedApiError('sv', null, text), text).toBe(text);
    }
    expect(localizedApiError('en', null, 'Form "contact" already exists')).toBe('Form "contact" already exists');
    expect(localizedApiError(null, null, 'Form "contact" already exists')).toBe('Form "contact" already exists');
  });

  it('says a message inside a message, several sentences only when it has all of them, and a list item by item', () => {
    const inner = 'A homepage already exists. Edit the existing page.';
    expect(localizedMessage('sv', inner)).toBe('Det finns redan en startsida. Redigera den befintliga sidan.');
    expect(localizedMessage('sv', 'Page not found Missing pageId')).toBe('Page not found Missing pageId');
    expect(localizedMessage('sv', 'Page not found. Missing pageId.')).toBe('Page not found. Missing pageId.');
    expect(localizedMessage('sv', 'Page not found; Missing pageId')).toBe('Sidan hittades inte; Missing pageId');
  });

  it('is said in the lists a save answers with, and nowhere else', () => {
    const body = { ok: true, title: 'Page not found', warnings: ['Page not found', 'kept as written'], details: { errors: ['Form "a" already exists'] }, results: [{ message: 'Page not found', note: 'Page not found' }] };
    expect(localizeApiBody(body, 'sv')).toEqual({ ok: true, title: 'Page not found', warnings: ['Sidan hittades inte', 'kept as written'], details: { errors: ['Formuläret ”a” finns redan'] },
      results: [{ message: 'Sidan hittades inte', note: 'Page not found' }] });
    expect(localizeApiBody(body, 'en')).toBe(body);
    const untouched = { warnings: ['kept as written'], message: 'Thanks for writing!' };
    expect(localizeApiBody(untouched, 'sv')).toBe(untouched);
  });

  it('has a pattern only where the fixed words can tell it apart, in every language', () => {
    const patterns = Object.entries(PORTAL_CATALOGS.en).filter(([key]) => key.startsWith('system.message.pattern.'));
    expect(patterns.length).toBeGreaterThan(300);
    for (const [key, text] of patterns) {
      const fixed = text.split(/\{[A-Za-z0-9_]+\}/);
      expect(fixed.length, key).toBeGreaterThan(1);
      expect(fixed.slice(1, -1).every(part => part.length > 0), key).toBe(true);
      expect(fixed.join('').replace(/[^A-Za-z]/g, '').length, key).toBeGreaterThanOrEqual(6);
      for (const language of INTERFACE_LANGUAGES) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    }
  });
});

describe('a mail about a Site', () => {
  const input = { title: 'Acme GmbH', before: { offers_training: false }, changes: { offers_training: true }, labels: { offers_training: 'Training' },
    url: 'https://portal.test/review/owner-changes?proposal=p#t', expiresAt: Date.UTC(2027, 0, 15, 9, 30) };

  it('is written in the Site\'s language for a reader with no choice of their own, else in English', async () => {
    expect(siteInterfaceLanguage('de-AT')).toBe('de');
    expect(siteInterfaceLanguage('fi')).toBeNull();
    expect(await siteMailLanguage({ recipientEmail: 'reviewer@example.test', siteLanguage: 'de-AT' })).toBe('de');
    expect(await siteMailLanguage({ recipientEmail: 'reviewer@example.test', siteLanguage: 'fi' })).toBe('en');
    expect(await siteMailLanguage({ recipientEmail: 'reviewer@example.test' })).toBe('en');
  });

  it('is the owner review in German', () => {
    const mail = ownerReviewMessage({ ...input, words: reviewMailWords('de'), expires: reviewExpiry('de', input.expiresAt) });
    expect(mail.subject).toBe('Profiländerungen warten auf Prüfung');
    expect(mail.text).toBe('Acme GmbH\n\nEin verifizierter Inhaber hat diese Änderungen eingereicht. Es wurde nichts veröffentlicht.\n\n'
      + 'Training:\n  Vorher: Nein\n  Vorgeschlagen: Ja\n\nPrüfen, bearbeiten oder ablehnen:\nhttps://portal.test/review/owner-changes?proposal=p#t\n\n'
      + 'Das Öffnen des Links genehmigt keine Änderungen. Der Link läuft am 15. Januar 2027 um 09:30 UTC ab.');
  });

  it('is the owner review in English exactly as before', () => {
    const before = 'Acme GmbH\n\nA verified owner submitted these changes. Nothing has been published.\n\nTraining:\n  Before: No\n  Proposed: Yes\n\n'
      + 'Review, edit or reject:\nhttps://portal.test/review/owner-changes?proposal=p#t\n\nOpening the link does not approve changes. The link expires Fri, 15 Jan 2027 09:30:00 GMT.';
    expect(ownerReviewMessage(input)).toEqual({ subject: 'Profile changes awaiting review', text: before });
    expect(ownerReviewMessage({ ...input, words: reviewMailWords('en'), expires: reviewExpiry('en', input.expiresAt) })).toEqual({ subject: 'Profile changes awaiting review', text: before });
  });

  it('has the review page\'s words in every language, English as the page always said them', () => {
    const words = reviewPageWordsByLanguage();
    expect(Object.keys(words).sort()).toEqual([...INTERFACE_LANGUAGES].sort());
    expect(words.en.heading).toBe('Review proposed changes');
    expect(words.en.status.replace('{status}', words.en.outcome.status.approved!)).toBe('This proposal is approved.');
    expect(words.fr.approve).toBe('Approuver les modifications');
    expect(words.sv.answer.unanswered).toBe('Obesvarad');
  });
});

describe('a new form', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('on a French Site starts with French texts, though the person\'s portal is in Swedish', async () => {
    const token = await setup({ language: 'fr' });
    const created = await createForm(token, swedishCookie, { id: 'contact', name: 'Contact', fields: [{ name: 'email', type: 'email', label: 'Email', required: true }] });
    expect(created.status).toBe(201);
    const { getStore } = await import('../../lib/datastore');
    const stored = await getStore().getDoc<Form>(`${paths.forms(ORG, SITE)}/contact`);
    expect(stored).toMatchObject({ submit_text: 'Envoyer', success_message: 'Merci\u00a0! Nous avons bien reçu votre message.' });
    // What the editor gives a new field and a new notification follows the Site too.
    expect(newFormEditorDefaults('fr', 'Contact')).toEqual({ field_label: 'Nouveau champ', email_field_label: 'E-mail', notification_subject: 'Nouvel envoi — Contact',
      notification_body: '<p>Vous avez reçu un nouvel envoi.</p>' });
  });

  it('on a Swedish Site starts with Swedish texts, whatever language the person reads the portal in', async () => {
    const token = await setup({ language: 'sv' });
    for (const [id, headers] of [['kontakt', {}], ['offert', { cookie: `${LANGUAGE_COOKIE}=de` }]] as const) {
      const created = await createForm(token, headers, { id, name: 'Kontakt', fields: [{ name: 'email', type: 'email', label: 'E-post', required: true }] });
      expect(created.status).toBe(201);
      const { getStore } = await import('../../lib/datastore');
      const stored = await getStore().getDoc<Form>(`${paths.forms(ORG, SITE)}/${id}`);
      expect(stored?.submit_text).toBe('Skicka');
      expect(stored?.success_message).toBe(defaultFormTexts('sv').success_message);
      expect(stored?.success_message).not.toMatch(/Thanks|received/);
    }
    const defaults = newFormEditorDefaults('sv', 'Kontakt');
    expect(defaults).toEqual({ field_label: 'Nytt fält', email_field_label: 'E-post', notification_subject: 'Nytt svar – Kontakt', notification_body: `<p>${PORTAL_CATALOGS.sv['forms.defaults.notification_body']}</p>` });
    expect(Object.values(defaults).join(' ')).not.toMatch(/Submit|New field|Email|submission/);
  });

  it('keeps the English it always had on a Site without a language, or with one the portal has no words for', () => {
    const english = { field_label: 'New field', email_field_label: 'Email', notification_subject: 'New submission — Contact', notification_body: '<p>You received a new submission.</p>' };
    expect(newFormEditorDefaults(undefined, 'Contact')).toEqual(english);
    expect(newFormEditorDefaults('fi', 'Contact')).toEqual(english);
    expect(newFormEditorDefaults('sv-SE', 'Kontakt').notification_subject).toBe('Nytt svar – Kontakt');
  });
});

describe('the upload link page', () => {
  it('is written in the browser\'s language when the link names no Site, and in English for a browser that asks for none', async () => {
    makeTmpFixtures();
    await resetDatastore();
    const { GET } = await import('../../pages/upload/[token]') as { GET: APIRoute };
    const open = async (headers: Record<string, string>) => {
      const request = new Request('http://localhost/upload/unknown.secret', { headers });
      return GET({ request, params: { token: 'unknown.secret' }, url: new URL(request.url) } as never) as Promise<Response>;
    };
    const german = await open({ 'accept-language': 'de-DE,de;q=0.9,en;q=0.5' });
    expect(german.status).toBe(404);
    const html = await german.text();
    expect(html).toContain('<html lang="de">');
    expect(html).toContain('<h1>Upload-Link nicht gefunden</h1><p>Prüfen Sie die Adresse oder bitten Sie um einen neuen Link.</p>');
    const english = await (await open({})).text();
    expect(english).toContain('<html lang="en">');
    expect(english).toContain('<title>Upload link not found</title>');
    expect(english).toContain('<h1>Upload link not found</h1><p>Check the address, or ask for a new link.</p>');
  });
});

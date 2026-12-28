// What the portal's own API routes say in the caller's language (lib/api-language.ts):
// a refusal by its English text or its code, and what visitors see. `code` and every
// other field stay; English, and a caller that names no language, get what the routes wrote.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { PORTAL_CATALOGS } from '../../i18n';
import { json } from '../../lib/access';
import { apiLanguage, inRequestLanguage, localizeApiBody, localizedApiError } from '../../lib/api-language';
import { LANGUAGE_COOKIE } from '../../lib/interface-language';
import { withAccessRequest } from '../../lib/organization-access';
import { currentRequestLanguage, languageOfRequest } from '../../lib/request-language';
import { publicationVisibility } from '../../lib/visibility';

const request = (path: string, headers: Record<string, string> = {}) => new Request(`https://portal.test${path}`, { headers });
const swedishCookie = { cookie: `other=1; ${LANGUAGE_COOKIE}=sv; typeroll_version=main` };
const SESSION_ENDED = 'Your session has ended. Sign in again in another tab, then try again here.';
const at = '2026-12-01T10:00:00.000Z';

describe('the language of a request', () => {
  it('is the portal\'s cookie, then the first offered language the client accepts', () => {
    expect(languageOfRequest(request('/api/me', { ...swedishCookie, 'accept-language': 'de' }))).toBe('sv');
    expect(languageOfRequest(request('/api/me', { 'accept-language': 'nb, fr-CA;q=0.9, en;q=0.5' }))).toBe('fr');
    expect(languageOfRequest(request('/api/me', { cookie: `${LANGUAGE_COOKIE}=klingon`, 'accept-language': 'nl' }))).toBe('nl');
  });

  it('is none for a request that names no offered language, and outside a request', () => {
    expect(languageOfRequest(request('/api/me'))).toBeNull();
    // What Node's own fetch sends: the hosted MCP server and the assistant's tools call the API this way.
    expect(languageOfRequest(request('/api/v1/sites/s/pages', { 'accept-language': '*' }))).toBeNull();
    expect(languageOfRequest(undefined)).toBeNull();
    expect(currentRequestLanguage()).toBeNull();
  });

  it('answers people on the portal\'s own routes and the public API, never visitors or machines', () => {
    expect(apiLanguage(request('/api/sites/s/pages/p', swedishCookie))).toBe('sv');
    expect(apiLanguage(request('/api/v1/sites/s/pages', { 'accept-language': 'de-AT' }))).toBe('de');
    expect(apiLanguage(request('/api/me', swedishCookie))).toBe('sv');
    for (const path of ['/api/forms/submit', '/api/analytics/collect', '/api/extensions/x', '/api/webhooks/ses', '/api/mcp', '/api/build-agents/claim', '/api/internal/store-transfer', '/api/owner-review', '/api/media-proxy']) {
      expect(apiLanguage(request(path, swedishCookie)), path).toBeNull();
    }
    // English is what the routes write themselves.
    expect(apiLanguage(request('/api/sites/s', { 'accept-language': 'en-GB' }))).toBeNull();
    expect(apiLanguage(request('/api/v1/sites/s/pages'))).toBeNull();
  });
});

describe('a refusal', () => {
  it('is said in the caller\'s language by its English text', () => {
    expect(localizedApiError('sv', undefined, 'Page not found')).toBe('Sidan hittades inte');
    expect(localizedApiError('sv', 'not_found', 'Page not found')).toBe('Sidan hittades inte');
    expect(localizedApiError('de', null, 'Set up Publishing before deploying this site.')).toBe('Richten Sie die Veröffentlichung ein, bevor Sie diese Website veröffentlichen.');
    expect(localizedApiError('fr', null, 'This invite was sent to a different email address.')).toBe('Cette invitation a été envoyée à une autre adresse e-mail.');
    expect(localizedApiError('nl', null, 'Choose another file.')).toBe('Kies een ander bestand.');
    expect(localizedApiError('es', null, 'Too many attempts. Please wait and try again.')).toBe('Demasiados intentos. Espere un momento y vuelva a intentarlo.');
  });

  it('is said by its code when the code means one thing whatever the text', () => {
    expect(localizedApiError('sv', 'session_ended', SESSION_ENDED)).toBe('Din session har avslutats. Logga in igen i en annan flik och försök sedan igen här.');
    expect(localizedApiError('sv', 'site_not_found', 'No such site in this organization.')).toBe('Sajten hittades inte');
    // A text of its own comes before the code's.
    expect(localizedApiError('sv', 'session_ended', 'Sign in again.')).toBe('Logga in igen.');
  });

  it('stays English without a language, in English, and for a text the catalog has no words for', () => {
    expect(localizedApiError(undefined, 'session_ended', SESSION_ENDED)).toBe(SESSION_ENDED);
    expect(localizedApiError('en', 'session_ended', SESSION_ENDED)).toBe(SESSION_ENDED);
    expect(localizedApiError('sv', 'invalid_body', 'Send { role }')).toBe('Send { role }');
    expect(localizedApiError('sv', undefined, 'Missing pageId')).toBe('Missing pageId');
  });

  it('keeps its code and every other field', () => {
    const body = { error: 'Set up Publishing before deploying this site.', code: 'publishing_setup_required', required: [{ id: 'hosting' }] };
    expect(localizeApiBody(body, 'sv')).toEqual({ error: 'Ställ in publicering innan du publicerar den här sajten.', code: 'publishing_setup_required', required: [{ id: 'hosting' }] });
    expect(localizeApiBody(body, 'en')).toBe(body);
    expect(localizeApiBody(body, null)).toBe(body);
    const unknown = { error: 'Missing pageId' };
    expect(localizeApiBody(unknown, 'sv')).toBe(unknown);
    expect(localizeApiBody('Not found', 'sv')).toBe('Not found');
    // A row of a list is answered like the answer itself.
    expect(localizeApiBody([{ error: 'Not found' }], 'sv')).toEqual([{ error: 'Hittades inte' }]);
    const rows = [{ error: 'Missing pageId' }];
    expect(localizeApiBody(rows, 'sv')).toBe(rows);
  });
});

describe('what visitors see, in an answer', () => {
  const visibility = publicationVisibility({ status: 'published', publishedAt: at });

  it('is said in the caller\'s language wherever the routes put it', () => {
    expect(localizeApiBody({ ok: true, visibility }, 'sv')).toEqual({ ok: true, visibility: { ...visibility, message: `Synlig på sajten sedan ${at}.` } });
    const batch = { results: [{ page_id: 'a', ok: true, visibility }, { page_id: 'b', ok: false, error: 'Missing pageId' }, { page_id: 'c', ok: false, error: 'Page not found' }] };
    const localized = localizeApiBody(batch, 'nl');
    expect(localized.results[0]!.visibility!.message).toBe(`Zichtbaar op de site sinds ${at}.`);
    // A row that did not change is the row the route wrote.
    expect(localized.results[1]).toBe(batch.results[1]);
    // A row's own refusal is said in the caller's language too.
    expect(localized.results[2]).toEqual({ page_id: 'c', ok: false, error: 'Pagina niet gevonden' });
    expect(localizeApiBody({ pages: [{ id: 'a', visibility: null }] }, 'sv')).toEqual({ pages: [{ id: 'a', visibility: null }] });
  });

  it('is left alone when it is not a whole answer, and for a body without one', () => {
    const partial = { visibility: { state: 'visible', message: 'Visible.' } };
    expect(localizeApiBody(partial, 'sv')).toBe(partial);
    const plain = { page: { id: 'a', title: 'visibility' }, items: [1, 'two', null] };
    expect(localizeApiBody(plain, 'sv')).toBe(plain);
  });
});

describe('json()', () => {
  const answer = async (path: string, headers: Record<string, string>, body: unknown, status = 200) =>
    (await withAccessRequest(request(path, headers), async () => json(body, status))).json();

  it('answers a person on the portal in their language', async () => {
    expect(await answer('/api/sites/s/deploy', swedishCookie, { error: SESSION_ENDED, code: 'session_ended' }, 401))
      .toEqual({ error: 'Din session har avslutats. Logga in igen i en annan flik och försök sedan igen här.', code: 'session_ended' });
    expect(await answer('/api/v1/sites/s/pages/p', { 'accept-language': 'de' }, { error: 'Page not found' }, 404)).toEqual({ error: 'Seite nicht gefunden' });
  });

  it('answers in English as before: no language, English, a visitor\'s route, and outside a request', async () => {
    const body = { error: SESSION_ENDED, code: 'session_ended' };
    expect(await answer('/api/v1/sites/s/pages', {}, body, 401)).toEqual(body);
    expect(await answer('/api/sites/s/deploy', { 'accept-language': 'en-US,en;q=0.9' }, body, 401)).toEqual(body);
    expect(await answer('/api/forms/submit', swedishCookie, { error: 'Not found' }, 404)).toEqual({ error: 'Not found' });
    expect(await json(body, 401).json()).toEqual(body);
    expect(inRequestLanguage(body)).toBe(body);
  });
});

describe('the catalog of refusals', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const sources = (directory: string): string[] => readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.ts$/.test(name) ? [readFileSync(path, 'utf8')] : [];
  });
  const errors = Object.entries(PORTAL_CATALOGS.en).filter(([key]) => key.startsWith('system.error.'));

  it('has the routes\' own English as its source: a text the routes no longer write is never said', () => {
    const written = [...sources(join(root, 'lib')), ...sources(join(root, 'pages/api'))].join('\n');
    const gone = errors.filter(([, text]) => !written.includes(text) && !written.includes(text.replaceAll('\'', '\\\''))).map(([key]) => key);
    expect(gone).toEqual([]);
  });

  it('has one key for each English text, and words in every language', () => {
    expect(new Set(errors.map(([, text]) => text)).size).toBe(errors.length);
    for (const language of INTERFACE_LANGUAGES.filter(code => code !== 'en')) {
      for (const [key] of errors) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    }
  });
});

// The person's interface language: the choice, its cookie and the portal's catalogs.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERFACE_LANGUAGES, INTERFACE_TERMS, catalogIssues } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { LANGUAGE_COOKIE, pageInterfaceLanguage, requestedInterfaceLanguage, saveInterfaceLanguage, storedInterfaceLanguage } from '../../lib/interface-language';
import { PORTAL_CATALOGS, translator } from '../../i18n';

const session = vi.hoisted(() => ({ value: { userId: 'person', email: 'person@example.test', orgId: 'org', authSource: 'account' } as Record<string, unknown> | null }));
vi.mock('../../lib/auth', () => ({ getSession: async () => session.value && { ...session.value } }));
const { POST: setLanguage } = await import('../../pages/api/account/language');

function cookieJar(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const sets: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
  return {
    sets,
    get: (name: string) => (values.has(name) ? { value: values.get(name)! } : undefined),
    set: (name: string, value: string, options: Record<string, unknown>) => { values.set(name, value); sets.push({ name, value, options }); },
  };
}
const page = (cookies: ReturnType<typeof cookieJar>, acceptLanguage?: string) => ({
  cookies: cookies as never, url: new URL('https://portal.test/app'),
  request: new Request('https://portal.test/app', { headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {} }),
});
const post = (body: unknown, cookies = cookieJar()) => setLanguage({
  cookies, url: new URL('https://portal.test/api/account/language'),
  request: new Request('https://portal.test/api/account/language', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
} as never) as Promise<Response>;

beforeEach(async () => {
  await makeTmpFixtures();
  resetDatastore();
  session.value = { userId: 'person', email: 'person@example.test', orgId: 'org', authSource: 'account' };
});

describe('the language of a page', () => {
  it('follows the cookie before the browser, and the browser before English', () => {
    expect(requestedInterfaceLanguage('de', 'sv,en;q=0.5')).toBe('de');
    expect(requestedInterfaceLanguage(undefined, 'nb,sv;q=0.8')).toBe('sv');
    expect(requestedInterfaceLanguage('klingon', 'ja')).toBe('en');
  });

  it('gives a signed-in person their stored choice in a new browser and sets the cookie', async () => {
    await saveInterfaceLanguage('person', 'fr');
    const cookies = cookieJar();
    expect(await pageInterfaceLanguage(page(cookies, 'sv'), 'person')).toBe('fr');
    expect(cookies.sets).toMatchObject([{ name: LANGUAGE_COOKIE, value: 'fr', options: { path: '/', sameSite: 'lax', secure: true } }]);
    // With the cookie nothing is read or set again.
    expect(await pageInterfaceLanguage(page(cookies, 'sv'), 'person')).toBe('fr');
    expect(cookies.sets).toHaveLength(1);
  });

  it('uses the browser language for a person who never chose, without storing anything', async () => {
    const cookies = cookieJar();
    expect(await pageInterfaceLanguage(page(cookies, 'nl-BE,nl;q=0.9'), 'person')).toBe('nl');
    expect(cookies.sets).toEqual([]);
    expect(await storedInterfaceLanguage('person')).toBeNull();
  });
});

describe('POST /api/account/language', () => {
  it('stores the choice with the person and sets the cookie', async () => {
    const cookies = cookieJar();
    const response = await post({ language: 'es' }, cookies);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ language: 'es' });
    expect(await storedInterfaceLanguage('person')).toBe('es');
    expect(cookies.get(LANGUAGE_COOKIE)?.value).toBe('es');
  });

  it('refuses a language that is not offered and a request without a session', async () => {
    const refused = await post({ language: 'nb' });
    expect(refused.status).toBe(400);
    expect((await refused.json() as { code: string }).code).toBe('language_invalid');
    expect(await storedInterfaceLanguage('person')).toBeNull();
    session.value = null;
    expect((await post({ language: 'sv' })).status).toBe(401);
  });
});

describe('the portal catalogs', () => {
  it('are complete, keep their placeholders and use the shared terms', () => {
    for (const language of INTERFACE_LANGUAGES) {
      if (language === 'en') continue;
      expect(catalogIssues(language, PORTAL_CATALOGS[language], PORTAL_CATALOGS.en), language).toEqual([]);
    }
  });

  it('name things as the term list does', () => {
    expect(translator('sv')('nav.new_site')).toContain(INTERFACE_TERMS.sv['term.site']);
    expect(translator('de')('nav.members')).toBe('Mitglieder');
    expect(translator('en')('nav.sign_out')).toBe('Sign out');
  });
});

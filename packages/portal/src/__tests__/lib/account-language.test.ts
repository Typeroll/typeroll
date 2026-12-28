// The interface language with an external access provider whose account owns
// it (lib/account-language.ts): what a sign-in and a navigation answer make
// Core adopt, where a choice made in Core is saved and what each refusal
// leaves behind, the navigation's markup, and that nothing changes without
// such a provider.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessLanguageChoice, type AccessNavigation, type AccessProviderDescription, type AccessProviderMethods, type AccessResult,
} from '../../lib/access-provider/contract';
import { _resetNavigationForTests, navigationMarkup, pageNavigation, withNavigationLanguage } from '../../lib/access-provider/navigation';
import { _newNavigationIsolateForTests } from '../../lib/access-provider/navigation-store';
import { _resetExternalAccessForTests, _sharedAccessPathForTests } from '../../lib/access-provider/external';
import { handOverProviderSignIn } from '../../lib/access-provider/sign-in';
import { LANGUAGE_HOLD_COOKIE, SAVED_HOLD_SECONDS, accountLanguageStep, parseLanguageHold } from '../../lib/account-language';
import { LANGUAGE_COOKIE, saveInterfaceLanguage, storedInterfaceLanguage } from '../../lib/interface-language';

const session = vi.hoisted(() => ({ value: { userId: 'person', email: 'person@example.test', orgId: 'acme', authSource: 'account' } as Record<string, unknown> | null }));
vi.mock('../../lib/auth', () => ({ getSession: async () => session.value && { ...session.value } }));
const { POST: setLanguage } = await import('../../pages/api/account/language');

const SCRIPT = { script_url: 'https://accounts.example.test/tools/nav/9.js', integrity: `sha384-${'A'.repeat(64)}`, element: 'acme-nav' };
const ANSWER: AccessNavigation = { data: { version: 1, person: { name: 'Ada' } }, attributes: { 'site-url': 'https://example.test/' }, fallback: [{ label: 'Typeroll', url: '/app' }] };

let description: AccessProviderDescription;
let navigationAnswer: AccessNavigation;
let languageAnswer: (input: AccessLanguageChoice) => AccessResult<{ language: string }> | Promise<AccessResult<{ language: string }>>;
let service: AccessProviderMethods & { setLanguage: ReturnType<typeof vi.fn>; navigation: ReturnType<typeof vi.fn>; access: ReturnType<typeof vi.fn> };
let errors: ReturnType<typeof vi.spyOn>;

function provider(): typeof service {
  return {
    describe: async () => ({ ok: true, value: description }),
    signedIn: async () => ({ ok: true, value: { stored: true } }),
    access: vi.fn(async () => ({ ok: true, value: { organizations: [] } })),
    members: async () => ({ ok: true, value: { members: [] } }),
    forget: async () => ({ ok: true, value: { forgotten: true } }),
    navigation: vi.fn(async () => ({ ok: true, value: navigationAnswer })),
    setLanguage: vi.fn(async (input: AccessLanguageChoice) => languageAnswer(input)),
  } as never;
}

async function bind(bound: AccessProviderMethods | null) {
  const { setAccessProviderRuntime } = await import('../../lib/access-provider');
  _resetExternalAccessForTests();
  _resetNavigationForTests();
  setAccessProviderRuntime(bound ? () => bound : null);
}

function cookieJar(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const sets: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
  return {
    sets,
    get: (name: string) => (values.has(name) ? { value: values.get(name)! } : undefined),
    set: (name: string, value: string, options: Record<string, unknown>) => { values.set(name, value); sets.push({ name, value, options }); },
    last: (name: string) => sets.filter(set => set.name === name).at(-1),
  };
}

const post = (body: unknown, cookies = cookieJar()) => setLanguage({
  cookies, url: new URL('https://portal.test/api/account/language'),
  request: new Request('https://portal.test/api/account/language', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
} as never) as Promise<Response>;

const refusal = (code: string, status: number): AccessResult<{ language: string }> => ({ ok: false, error: { code, status, message: code } });
const logged = (): Array<{ event: string; code?: string }> => errors.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as { event: string; code?: string });

beforeEach(async () => {
  await makeTmpFixtures();
  await resetDatastore();
  session.value = { userId: 'person', email: 'person@example.test', orgId: 'acme', authSource: 'account' };
  description = { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null, navigation: SCRIPT, language: { choice_in_navigation: true } };
  navigationAnswer = ANSWER;
  languageAnswer = ({ language }) => ({ ok: true, value: { language } });
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  service = provider();
  await bind(service);
});
afterEach(async () => {
  await bind(null);
  vi.restoreAllMocks();
});

describe('reading the account’s language at sign-in', () => {
  const idToken = (claims: Record<string, unknown>) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;
  const signIn = async (claims: Record<string, unknown>) => {
    const setCookie = vi.fn();
    await handOverProviderSignIn('accounts', { providerId: 'accounts', userId: 'person', accountId: 'sub-1', idToken: idToken({ sub: 'sub-1', ...claims }) }, {
      context: { options: {}, internalAdapter: { findAccountByKey: async () => ({ userId: 'person' }) }, baseURL: 'https://portal.test/api/auth' }, setCookie,
    } as never);
    return setCookie;
  };

  it('adopts the locale claim: stored, set as the language cookie, and an earlier hold ends', async () => {
    await saveInterfaceLanguage('person', 'sv');
    const setCookie = await signIn({ locale: 'de' });
    expect(await storedInterfaceLanguage('person')).toBe('de');
    expect(setCookie).toHaveBeenCalledWith(LANGUAGE_COOKIE, 'de', expect.objectContaining({ path: '/', secure: true, httpOnly: false, sameSite: 'lax' }));
    expect(setCookie).toHaveBeenCalledWith(LANGUAGE_HOLD_COOKIE, '', expect.objectContaining({ path: '/', maxAge: 0 }));
  });

  it('changes nothing without the claim, with a language Core does not offer, or for a provider that does not own the language', async () => {
    await saveInterfaceLanguage('person', 'sv');
    expect(await signIn({})).not.toHaveBeenCalled();
    expect(await signIn({ locale: 'ja' })).not.toHaveBeenCalled();
    description = { ...description, language: null };
    await bind(service);
    expect(await signIn({ locale: 'de' })).not.toHaveBeenCalled();
    expect(await storedInterfaceLanguage('person')).toBe('sv');
  });
});

describe('reading the account’s language from the navigation answer', () => {
  it('names the language the answer carries, also from the kept answer in this and another isolate', async () => {
    navigationAnswer = { ...ANSWER, language: 'sv' };
    expect(await pageNavigation('person', { orgId: null })).toMatchObject({ language: 'sv', languageChoice: true, element: 'acme-nav' });
    expect(await pageNavigation('person', { orgId: null })).toMatchObject({ language: 'sv' });
    _newNavigationIsolateForTests();
    expect(await pageNavigation('person', { orgId: null })).toMatchObject({ language: 'sv' });
    expect(service.navigation).toHaveBeenCalledTimes(1);
  });

  it('names none for an answer without the field or with a value Core does not offer, and still draws the navigation', async () => {
    const drawn = await pageNavigation('person', { orgId: null });
    expect(drawn).toMatchObject({ language: null });
    expect(drawn!.html).toContain('<acme-nav');
    _resetNavigationForTests();
    navigationAnswer = { ...ANSWER, language: 'klingon' };
    expect(await pageNavigation('person', { orgId: null })).toMatchObject({ language: null });
  });

  it('follows no language of a provider that does not own it', async () => {
    description = { ...description, language: undefined };
    await bind(service);
    navigationAnswer = { ...ANSWER, language: 'sv' };
    expect(await pageNavigation('person', { orgId: null })).toMatchObject({ language: null, languageChoice: false });
  });

  it('decides in the page what to do with it', () => {
    const step = (account: string | null, shown: string, hold?: string) => accountLanguageStep({ account, shown, hold });
    // An older provider names no language: nothing happens.
    expect(step(null, 'sv')).toEqual({ step: 'none' });
    expect(step('sv', 'sv')).toEqual({ step: 'none' });
    expect(step('de', 'sv')).toEqual({ step: 'adopt', language: 'de' });
    // Just saved here: a kept answer may still name the old language.
    expect(step('de', 'sv', 'sv.saved')).toEqual({ step: 'none' });
    // The provider did not take the choice: this browser keeps it and offers it again.
    expect(step('de', 'sv', 'sv.pending')).toEqual({ step: 'offer', language: 'sv' });
    // A hold for another language than the page's holds nothing.
    expect(step('de', 'sv', 'fr.pending')).toEqual({ step: 'adopt', language: 'de' });
    expect(step('sv', 'sv', 'sv.pending')).toEqual({ step: 'release' });
    expect(step('de', 'sv', 'nonsense')).toEqual({ step: 'adopt', language: 'de' });
    expect(parseLanguageHold('sv.saved')).toEqual({ language: 'sv', state: 'saved' });
    expect(parseLanguageHold('sv.saved.more')).toBeNull();
  });

  it('adopts it into the stored choice and the cookie without asking the provider to save it', async () => {
    const cookies = cookieJar({ [LANGUAGE_COOKIE]: 'sv', [LANGUAGE_HOLD_COOKIE]: 'fr.pending' });
    const response = await post({ language: 'de', adopt: true }, cookies);
    expect(await response.json()).toEqual({ language: 'de', account: 'saved' });
    expect(await storedInterfaceLanguage('person')).toBe('de');
    expect(cookies.get(LANGUAGE_COOKIE)?.value).toBe('de');
    expect(cookies.last(LANGUAGE_HOLD_COOKIE)).toMatchObject({ value: '', options: { maxAge: 0 } });
    expect(service.setLanguage).not.toHaveBeenCalled();
  });
});

describe('saving a choice made in Core', () => {
  it('saves it at the provider, then here, holds it briefly and drops the kept navigation', async () => {
    navigationAnswer = { ...ANSWER, language: 'sv' };
    await pageNavigation('person', { orgId: null });
    const cookies = cookieJar();
    const response = await post({ language: 'de' }, cookies);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ language: 'de', account: 'saved' });
    expect(service.setLanguage).toHaveBeenCalledWith({ user_id: 'person', language: 'de' });
    expect(await storedInterfaceLanguage('person')).toBe('de');
    expect(cookies.get(LANGUAGE_COOKIE)?.value).toBe('de');
    expect(cookies.last(LANGUAGE_HOLD_COOKIE)).toMatchObject({ value: 'de.saved', options: { maxAge: SAVED_HOLD_SECONDS, path: '/' } });
    // The next page asks the provider again instead of reading the answer that names the old language.
    navigationAnswer = { ...ANSWER, language: 'de' };
    expect(await pageNavigation('person', { orgId: null })).toMatchObject({ language: 'de' });
    expect(service.navigation).toHaveBeenCalledTimes(2);
    expect(errors).not.toHaveBeenCalled();
  });

  it('keeps the choice here, silently, when the provider’s accounts cannot save a language yet (404 or 405 there)', async () => {
    for (const status of [404, 405]) {
      languageAnswer = () => refusal('not_supported', status);
      const cookies = cookieJar();
      const response = await post({ language: 'fr' }, cookies);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ language: 'fr', account: 'pending' });
      expect(await storedInterfaceLanguage('person')).toBe('fr');
      expect(cookies.get(LANGUAGE_COOKIE)?.value).toBe('fr');
      expect(cookies.last(LANGUAGE_HOLD_COOKIE)?.value).toBe('fr.pending');
    }
    expect(errors).not.toHaveBeenCalled();
  });

  it('keeps the choice for the browser and logs it when the provider cannot be reached (503), throws or answers nonsense', async () => {
    await saveInterfaceLanguage('person', 'sv');
    const answers: Array<typeof languageAnswer> = [
      () => refusal('provider_unavailable', 503),
      () => { throw new Error('binding gone'); },
      () => refusal('language_unknown', 400),
      () => ({ ok: true, value: { language: 'en' } }),
    ];
    for (const answer of answers) {
      languageAnswer = answer;
      const cookies = cookieJar();
      const response = await post({ language: 'nl' }, cookies);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ language: 'nl', account: 'pending' });
      expect(cookies.get(LANGUAGE_COOKIE)?.value).toBe('nl');
      expect(cookies.last(LANGUAGE_HOLD_COOKIE)?.value).toBe('nl.pending');
    }
    // The account still says Swedish, so Core's mirror of it does too.
    expect(await storedInterfaceLanguage('person')).toBe('sv');
    expect(logged().map(entry => entry.code ?? entry.event)).toEqual(['provider_unavailable', 'access_provider_language_unreachable', 'language_unknown', 'invalid_response']);
  });

  it('for a deleted account or an ended link keeps the browser’s choice and has the person’s access asked again', async () => {
    const { getStore } = await import('../../lib/datastore');
    for (const code of ['account_deleted', 'sign_in_required']) {
      languageAnswer = () => refusal(code, 403);
      const cookies = cookieJar();
      const response = await post({ language: 'es' }, cookies);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ language: 'es', account: 'pending' });
      expect(cookies.get(LANGUAGE_COOKIE)?.value).toBe('es');
      expect(await storedInterfaceLanguage('person')).toBeNull();
      // The kept access answer is dropped: the next request asks `access`, which acts on the dead link.
      expect(await getStore().getDoc(_sharedAccessPathForTests('person'))).toMatchObject({ reason: 'access_changed' });
      await getStore().deleteDoc(_sharedAccessPathForTests('person'));
    }
    expect(logged()).toMatchObject([{ event: 'access_provider_language_not_saved', code: 'account_deleted' }, { event: 'access_provider_language_not_saved', code: 'sign_in_required' }]);
  });
});

describe('without a provider that owns the language', () => {
  const unchanged = async () => {
    const cookies = cookieJar();
    const response = await post({ language: 'es', adopt: true }, cookies);
    expect(await response.json()).toEqual({ language: 'es' });
    expect(await storedInterfaceLanguage('person')).toBe('es');
    expect(cookies.sets.map(set => set.name)).toEqual([LANGUAGE_COOKIE]);
    expect(service.setLanguage).not.toHaveBeenCalled();
  };

  it('stores the choice and sets the cookie as always, with no provider bound', async () => {
    await bind(null);
    await unchanged();
  });

  it('does the same with a provider that does not describe language support', async () => {
    description = { ...description, language: undefined };
    await bind(service);
    await unchanged();
  });
});

describe('the bar', () => {
  it('carries the page’s language as its lang, in place of one the provider sent', async () => {
    navigationAnswer = { ...ANSWER, attributes: { ...ANSWER.attributes, lang: 'en' } };
    const drawn = (await pageNavigation('person', { orgId: null }))!;
    const html = navigationMarkup(drawn, 'de');
    expect(html).toContain('<acme-nav site-url="https://example.test/" lang="de"><script type="application/json">');
    expect(html.match(/ lang="/g)).toHaveLength(1);
    // The kept markup has no page language: the same answer serves the next page in another one.
    expect(navigationMarkup(drawn, 'sv')).toContain(' lang="sv">');
    expect(withNavigationLanguage('<p>no element</p>', 'acme-nav', 'de')).toBe('<p>no element</p>');
    expect(withNavigationLanguage('<acme-navigation></acme-navigation>', 'acme-nav', 'de')).toBe('<acme-navigation></acme-navigation>');
  });

  it('is listened to for a language choice, and replaces the portal’s own selector when it offers one', () => {
    const layout = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../layouts/AppLayout.astro'), 'utf8');
    expect(layout).toContain('data-language-event={`${sharedNavigation.element}-language`}');
    expect(layout).toContain('data-account-language={sharedNavigation.language}');
    expect(layout).toContain('navigationMarkup(sharedNavigation, language)');
    // Hidden only while the bar's answer names the language, and shown again when the bar's script fails.
    expect(layout).toContain('const barOffersLanguage = !!sharedNavigation?.languageChoice && !!sharedNavigation.language;');
    expect(layout).toContain('<label class="app-sidebar__language" hidden={barOffersLanguage} data-language-fallback=');
    expect(layout).toContain('.app-sidebar__language[hidden] { display: none; }');
    expect(layout).toContain('customElements.whenDefined(element)');
    // One selector in the markup, and no inline script: the listener is part of the bundled page script.
    expect(layout.match(/data-interface-language/g)).toHaveLength(2);
    expect(layout).toContain("import { LANGUAGE_HOLD_COOKIE, accountLanguageStep } from '../lib/account-language-step';");
  });
});

// The sign-in, onboarding, invitation and account-deletion pages read in the
// person's interface language: the forms render the labels their page hands
// them, and the pages take their words from the `core` catalog. Names people
// gave (an Organization, a provider) stay as they are.
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import LoginForm from '../../components/LoginForm';
import OnboardingForm from '../../components/OnboardingForm';
import OrganizationContinue from '../../components/OrganizationContinue';
import OrganizationInviteAccept from '../../components/OrganizationInviteAccept';
import ResetPasswordForm from '../../components/ResetPasswordForm';
import SiteInviteAccept from '../../components/SiteInviteAccept';
import VerifyEmailPanel from '../../components/VerifyEmailPanel';
import { translatedAuthError, translatedAuthMessage } from '../../components/auth-error-label';
import english from '../../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator } from '../../i18n/client';
import { coreLabels } from '../../i18n/core';
import { around } from '../../i18n/around';
import { translator } from '../../i18n';
import { pageTranslator } from '../../i18n/core-page';
import { authErrorMessage } from '../../lib/auth-errors';
import { siteDeletedNotice } from '../../lib/site-deletion-form';
import { GET as appLinkPage } from '../../pages/mobile-app/oauth';

const read = (file: string) => fs.readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8');
const render = (component: unknown, props: Record<string, unknown>) => renderToStaticMarkup(createElement(component as never, props as never));

describe('the sign-in forms', () => {
  it('show the login form in Swedish, and in English without labels', () => {
    const labels = coreLabels('sv', 'login.form', 'auth_error', 'password');
    const swedish = render(LoginForm, { githubSignIn: true, externalSignIn: { providerId: 'example', name: 'Example ID' }, labels });
    expect(swedish).toContain('>Logga in</h2>');
    expect(swedish).toContain('Fortsätt med Example ID');
    expect(swedish).toContain('Fortsätt med GitHub');
    expect(swedish).toContain('>E-post</label>');
    expect(swedish).toContain('>Lösenord</label>');
    expect(swedish).toContain('Har du inget konto? Skapa ett');
    expect(swedish).toContain('Glömt lösenordet?');
    expect(swedish).not.toMatch(/Sign in|Continue with|Password|Forgot/);
    const signUp = render(LoginForm, { initialMode: 'signup', labels });
    expect(signUp).toContain('Skapa ditt konto');
    expect(signUp).toContain('Använd minst 12 tecken.');
    const plain = render(LoginForm, { githubSignIn: true });
    expect(plain).toContain('>Sign in</h2>');
    expect(plain).toContain('Continue with GitHub');
    expect(plain).toContain('Need an account? Sign up');
  });

  it('say the sign-in errors of lib/auth-errors in the language, each with a key of its own', () => {
    const sv = clientTranslator<keyof typeof english>(english, coreLabels('sv', 'auth_error'));
    const errors = [{ status: 429 }, { code: 'NETWORK' }, { code: 'PASSWORD_TOO_SHORT' }, { code: 'USER_ALREADY_EXISTS' }, { code: 'INVALID_TOKEN' }, { status: 503 }, {}];
    const keys = Object.keys(english).filter(key => key.startsWith('core.auth_error.'));
    expect(new Set(errors.map(error => authErrorMessage(error))).size).toBe(keys.length);
    for (const error of errors) {
      const message = authErrorMessage(error);
      // The English catalog text is the library's sentence, so a form without labels shows it unchanged.
      expect(translatedAuthError(clientTranslator(english), error)).toBe(message);
      expect(translatedAuthError(sv, error), message).not.toBe(message);
    }
    expect(translatedAuthError(sv, { status: 429 })).toBe('För många försök. Vänta några minuter och försök igen.');
    // A text that is not one of them (a provider's own message) is left alone.
    expect(translatedAuthMessage(sv, 'Example ID said no.')).toBe('Example ID said no.');
  });

  it('show the reset and confirmation panels in Swedish', () => {
    const reset = render(ResetPasswordForm, { token: null, labels: coreLabels('sv', 'reset_password', 'auth_error', 'password') });
    expect(reset).toContain('Nytt lösenord');
    expect(reset).toContain('Länken har gått ut eller har redan använts. Begär en ny.');
    expect(reset).toContain('Byt lösenord');
    expect(reset).toContain('Tillbaka till inloggningen');
    expect(render(ResetPasswordForm, { token: null })).toContain('This link has expired or was already used. Request a new one.');
    const verify = render(VerifyEmailPanel, { email: 'person@example.test', sent: true, labels: coreLabels('sv', 'verify_email', 'auth_error') });
    expect(verify).toContain('Vi har skickat en bekräftelselänk till <strong style="overflow-wrap:anywhere">person@example.test</strong>. Öppna länken i mejlet.');
    expect(verify).toContain('Skicka bekräftelsemejlet igen');
    expect(verify).toContain('>Logga ut</button>');
    const english_ = render(VerifyEmailPanel, { email: 'person@example.test' });
    expect(english_).toContain('Confirm your email address to continue: <strong style="overflow-wrap:anywhere">person@example.test</strong>. Send yourself a confirmation link');
    expect(english_).toContain('Send confirmation email');
  });

  it('show onboarding and the invitation buttons in Swedish, keeping the names people gave', () => {
    const form = render(OnboardingForm, { labels: coreLabels('sv', 'onboarding.form') });
    expect(form).toContain('Skapa organisation');
    expect(form).toContain('Gå med via inbjudan');
    expect(form).toContain('Organisationens namn');
    expect(form).not.toMatch(/Create organization|Organization name/);
    expect(render(OnboardingForm, { joinOnly: true, labels: coreLabels('sv', 'onboarding.form') })).toContain('Inbjudningslänk eller kod');
    expect(render(OnboardingForm, {})).toContain('placeholder="e.g. Acme Corp"');
    const others = render(OrganizationContinue, { organizations: [{ id: 'acme', name: 'Acme Corp' }], labels: coreLabels('sv', 'onboarding.continue') });
    expect(others).toContain('Fortsätt i en organisation du tillhör');
    expect(others).toContain('Öppna Acme Corp');
    expect(render(OrganizationContinue, { organizations: [{ id: 'acme', name: 'Acme Corp' }] })).toContain('Open Acme Corp');
    expect(render(SiteInviteAccept, { token: 'x', siteName: 'Main Street Café', labels: coreLabels('sv', 'join') })).toContain('Öppna Main Street Café');
    expect(render(SiteInviteAccept, { token: 'x', siteName: 'Main Street Café' })).toContain('Open Main Street Café');
    // The page gives the join button its text.
    expect(render(OrganizationInviteAccept, { token: 'x', label: 'Gå med i organisationen', labels: coreLabels('sv', 'join') })).toContain('Gå med i organisationen');
  });
});

describe('the pages outside the app layout', () => {
  it('take their language from the request and their words from the catalog', () => {
    const helper = read('i18n/core-page.ts');
    expect(helper).toContain("astro.locals.interfaceLanguage ?? requestedInterfaceLanguage(astro.cookies.get(LANGUAGE_COOKIE)?.value, astro.request.headers.get('accept-language'))");
    expect(read('layouts/MarketingLayout.astro')).toContain('<html lang={language}>');
    for (const [file, texts] of Object.entries({
      'pages/404.astro': ["title={t('core.not_found.title')}", "{t('core.not_found.your_sites')}"],
      'pages/access-unavailable.astro': ["{t('core.access_unavailable.heading')}", "{t('core.common.sign_out')}"],
      'pages/login.astro': ["title={t('core.login.title')}", "labels={coreLabels(language, 'login.form', 'auth_error', 'password')}", "t('core.login.sign_in_with', { provider: providerName })"],
      'pages/onboarding.astro': ["t('core.onboarding.heading_none')", 'labels={formLabels}', 'labels={continueLabels}', "t('core.onboarding.trial', { days: accessPolicy.initial_days ?? 0 })"],
      'pages/reset-password.astro': ["labels={coreLabels(language, 'reset_password', 'auth_error', 'password')}"],
      'pages/verify-email.astro': ["labels={coreLabels(language, 'verify_email', 'auth_error')}"],
      'pages/account/delete.astro': ["t('core.account_delete.api_keys', { count: organization.apiKeys })", "t('core.account_delete.members_remain', { count: organization.members })", "{t('core.common.cancel')}"],
      'pages/join/organization.astro': ["t('core.join.organization.heading', { organization: invite.organization_name })", 'labels={acceptLabels}'],
      'pages/join/site.astro': ["t('core.join.site.heading', { site: invite.site_name })", "labels={coreLabels(language, 'join')}"],
      'components/ManagedInvitation.astro': ["t('core.join.managed.body', { provider: name })"],
      'components/SiteDeletedNotice.astro': ["corePage(Astro).t('core.site_deleted.notice')"],
    })) {
      const source = read(file);
      for (const text of texts) expect(source, `${file}: ${text}`).toContain(text);
    }
    // No sentence is left behind in the markup of these pages.
    for (const file of ['pages/404.astro', 'pages/account/delete.astro', 'pages/join/organization.astro', 'pages/join/site.astro', 'pages/onboarding.astro', 'pages/login.astro'])
      expect(read(file).split('\n---\n').slice(1).join('').replace(/<style[\s\S]*<\/style>/, ''), file).not.toMatch(/>\s*(?:You |This |Your |Sign |Open |Go to |Delete |Create |Ask |Use |Check )/);
  });

  it('have those words in every language', () => {
    const sv = pageTranslator('sv');
    expect(sv('core.not_found.heading')).toBe('Sidan hittades inte');
    expect(sv('core.onboarding.signed_in_as', { address: 'pat@example.test' })).toBe('Du är inloggad som pat@example.test.');
    expect(sv('core.join.organization.heading', { organization: 'Acme' })).toBe('Du är inbjuden att gå med i Acme');
    expect(sv('core.account_delete.api_keys', { count: 1 })).toBe('1 API-nyckel fortsätter att fungera');
    expect(sv('core.account_delete.api_keys', { count: 3 })).toBe('3 API-nycklar fortsätter att fungera');
    expect(pageTranslator('en')('core.account_delete.members_remain', { count: 1 })).toBe('1 member remains');
    expect(pageTranslator('en')('core.account_delete.members_remain', { count: 2 })).toBe('2 members remain');
    expect(translator('de')('core.login.sign_in_with', { provider: 'Example ID' })).toBe('Mit Example ID anmelden');
    // The dashboard notice: English is the form module's own sentence.
    expect(translator('en')('core.site_deleted.notice')).toBe(siteDeletedNotice('1'));
    expect(sv('core.site_deleted.notice')).toContain('Sajten');
    // A sentence around a name in bold keeps the name where the language puts it.
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language);
      for (const [key, name] of [['core.not_found.body', 'path'], ['core.onboarding.signed_in_as', 'address'], ['core.onboarding.signed_in_not_shared', 'address'], ['core.join.organization.joining_as', 'address'], ['core.join.site.body', 'address'], ['core.verify_email.body_sent', 'address'], ['core.verify_email.body_unsent', 'address'], ['core.login.not_configured', 'secret']] as const) {
        const [before, after] = around(t(key), name);
        expect(`${before}{${name}}${after}`, `${language} ${key}`).toBe(t(key));
        expect(before + after, `${language} ${key}`).not.toContain(`{${name}}`);
      }
      // {secret} comes before {url}: the login page splits the sentence in that order.
      const enable = t('core.login.dev_enable_accounts');
      expect(enable.indexOf('{secret}'), language).toBeGreaterThanOrEqual(0);
      expect(enable.indexOf('{url}'), language).toBeGreaterThan(enable.indexOf('{secret}'));
    }
  });

  it('show the app callback page in the browser’s language', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.test');
    vi.stubEnv('MOBILE_APP_IOS_APP_IDS', 'ABCDE12345.com.example.app');
    vi.stubEnv('MOBILE_APP_ANDROID_PACKAGE', 'com.example.app');
    vi.stubEnv('MOBILE_APP_ANDROID_CERT_FINGERPRINTS', Array.from({ length: 32 }, () => 'AB').join(':'));
    try {
      const open = (accept?: string) => (appLinkPage as (context: never) => Response)({ request: new Request('https://portal.test/mobile-app/oauth?code=secret', { headers: accept ? { 'accept-language': accept } : {} }) } as never);
      const swedish = open('sv-SE,sv;q=0.9,en;q=0.5');
      expect(swedish.status).toBe(200);
      const html = await swedish.text();
      expect(html).toContain('<html lang="sv">');
      expect(html).toContain('<h1>Öppna Typeroll-appen</h1>');
      expect(html).not.toContain('secret');
      expect(await open().text()).toContain('<h1>Open the Typeroll app</h1>');
    } finally { vi.unstubAllEnvs(); }
  });
});

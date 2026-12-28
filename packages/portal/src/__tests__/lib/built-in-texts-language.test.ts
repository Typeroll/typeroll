// Built-in definitions a person reads in the portal (a core app, a tool of the integrations catalog, a form
// action, an email provider's settings, the notebook's fixed headings) and the server's own readiness texts,
// in the person's language. A definition is written in English where it lives and is translated at display by
// its id, only while the catalog's English still equals it (i18n/built-in.ts): these checks fail when a
// definition's wording changes without its catalog text, which would silently show English again.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES, NOTEBOOK_DOCUMENT_HEADINGS } from '@typeroll/shared';
import { PORTAL_CATALOGS, translator } from '../../i18n';
import { builtInText, idKey } from '../../i18n/built-in';
import { localizedMessage } from '../../lib/api-language';
import { providerFieldHelp, providerFieldLabel } from '../../components/EmailSettings';

const LANGUAGES = INTERFACE_LANGUAGES.filter(language => language !== 'en');
const BUILT_IN = ['site.apps.app.', 'site.integrations.tool.', 'site.integrations.conversion.', 'site.notebook.heading.', 'forms.action.',
  'core.email_settings.field.', 'core.email_settings.field_help.'];

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : sources(path);
    return /\.(ts|mjs)$/.test(entry.name) ? [readFileSync(path, 'utf8')] : [];
  });
}

describe('built-in definitions shown in the portal', () => {
  const english = PORTAL_CATALOGS.en as Record<string, string>;
  const keys = Object.keys(english).filter(key => BUILT_IN.some(prefix => key.startsWith(prefix)));

  it('have catalog English that is still what the definition says', () => {
    const written = [fileURLToPath(new URL('../../lib', import.meta.url)), fileURLToPath(new URL('../../../../shared/src', import.meta.url))]
      .flatMap(sources).join('\n').replaceAll('\\\'', '\'').replaceAll('\\"', '"');
    // A definition may join its text from several literals; its first 40 characters are one literal.
    const head = (text: string) => text.split('{')[0]!.slice(0, 40);
    expect(keys.length).toBeGreaterThan(60);
    expect(keys.filter(key => !written.includes(head(english[key]!)))).toEqual([]);
  });

  it('have words in every language', () => {
    for (const language of LANGUAGES) for (const key of keys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
  });

  it('are said by id while the text is the built-in one, and left as served otherwise', () => {
    const sv = translator('sv') as unknown as (key: never) => string;
    expect(builtInText(english, sv, 'site.apps.app.integrations.name', 'Integrations')).toBe(PORTAL_CATALOGS.sv['site.apps.app.integrations.name']);
    expect(builtInText(english, sv, 'site.apps.app.integrations.name', 'Integrations by Acme')).toBe('Integrations by Acme');
    expect(builtInText(english, sv, 'site.apps.app.acme_crm.name', 'Acme CRM')).toBe('Acme CRM');
    expect(builtInText(english, sv, 'site.apps.app.integrations.name', undefined)).toBeUndefined();
    expect(idKey('connector:mailchimp')).toBe('connector_mailchimp');
  });

  it('name the notebook’s fixed headings in every language, for every document', () => {
    for (const heading of Object.values(NOTEBOOK_DOCUMENT_HEADINGS).flat()) {
      const key = `site.notebook.heading.${idKey(heading.toLowerCase())}`;
      expect(english[key], heading).toBe(heading);
      for (const language of LANGUAGES) expect(PORTAL_CATALOGS[language][key], `${language} ${heading}`).not.toBe(heading);
    }
    expect(PORTAL_CATALOGS.sv['site.notebook.heading.purpose_and_audience']).toBe('Syfte och målgrupp');
  });

  it('name an email provider’s settings, and keep the list a help carries', () => {
    const sv = translator('sv') as never;
    expect(providerFieldLabel(sv, 'smtp', { key: 'user', label: 'Username' })).toBe(PORTAL_CATALOGS.sv['core.email_settings.field.smtp.user']);
    expect(providerFieldLabel(sv, 'smtp', { key: 'user', label: 'Login name' })).toBe('Login name');
    expect(providerFieldLabel(sv, 'acme', { key: 'user', label: 'Username' })).toBe('Username');
    const help = providerFieldHelp(sv, 'smtp', { key: 'port', help: 'One of 26, 465, 587, 2465, 2525, 2587.' })!;
    expect(help).toContain('26, 465, 587, 2465, 2525, 2587');
    expect(help).not.toContain('One of');
    expect(providerFieldHelp(sv, 'smtp', { key: 'host' })).toBeUndefined();
    const en = translator('en') as never;
    expect(providerFieldLabel(en, 'smtp', { key: 'secure', label: 'TLS on connect (port 465)' })).toBe('TLS on connect (port 465)');
    expect(providerFieldHelp(en, 'smtp', { key: 'port', help: 'One of 25, 465.' })).toBe('One of 25, 465.');
  });
});

describe('what publishing still needs, as the server says it', () => {
  const texts = [
    'Connect GitHub for your organization.',
    'Connect Cloudflare for this site’s Hosting Group.',
    'Add the website address under Publishing first.',
    'An organization administrator can reconnect Cloudflare under Publishing.',
    'Save the future website address.',
    'Move site to your domain',
    'Move site to example.com',
    'Another host is serving www.example.com',
    'email must be an email address',
  ];

  it('is said in every language', () => {
    for (const language of LANGUAGES) for (const text of texts) expect(localizedMessage(language, text), `${language} ${text}`).not.toBe(text);
    expect(localizedMessage('sv', 'Move site to example.com')).toContain('example.com');
    expect(localizedMessage('en', texts[0]!)).toBe(texts[0]);
  });

  it('says a text of several sentences sentence by sentence before it tries a pattern for the whole', () => {
    // "Move site to {host}" must not take "example.com. Save …" for a host.
    const said = localizedMessage('sv', 'Save the future website address. Connect GitHub for your organization.');
    expect(said).toBe(`${localizedMessage('sv', 'Save the future website address.')} ${localizedMessage('sv', 'Connect GitHub for your organization.')}`);
  });
});

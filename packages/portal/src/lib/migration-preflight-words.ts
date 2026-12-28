// Migration readiness checks in the reader's language.
//
// `runMigrationPreflight` writes English for agents and logs. The portal shows
// the same checks to a person, so each failing check is looked up by its id
// here. A text is replaced only while the catalog's English, with the same
// values, still equals what the check wrote: a check whose wording changed, or
// whose detail came from somewhere else (a storage error), falls back to the
// general server-text translation instead of showing a stale sentence.

import type { InterfaceLanguage } from '@typeroll/shared';
import { translator } from '../i18n';
import { localizedMessage } from './api-language';
import type { PreflightCheck } from './migration-preflight';

type Values = Record<string, string | number>;
type AnyTranslator = (key: string, values?: Values) => string;

/** Technical names in a check's text; they stay as written in every language. */
const VALUES: Readonly<Record<string, Values>> = {
  verification_origin: { tool: 'verify_migration_urls', parameter: 'target_origin' },
  forms_email: {
    tools: 'set_email_settings / PUT /api/v1/sites/{siteId}/integrations/email',
    test_tool: 'send_test_email',
  },
  design_reference: { skills: 'tr-new-site / tr-brand' },
};

const LEADING_COUNT = /^(\d+) /;

export interface PreflightCheckWords {
  label: string;
  detail: string;
  fix?: string;
}

export function preflightCheckIn(check: PreflightCheck, language: InterfaceLanguage): PreflightCheckWords {
  const english = translator('en') as unknown as AnyTranslator;
  const t = translator(language) as unknown as AnyTranslator;
  const base = `site.migration.check.${check.id}`;
  const count = LEADING_COUNT.exec(check.detail)?.[1];
  const values: Values = { ...VALUES[check.id], ...(count ? { count: Number(count) } : {}) };
  const word = (part: string, text: string): string => {
    const key = `${base}.${part}`;
    return english(key, values) === text ? t(key, values) : localizedMessage(language, text);
  };
  return {
    label: word('label', check.label),
    detail: word('fail', check.detail),
    ...(check.fix ? { fix: word('fix', check.fix) } : {}),
  };
}

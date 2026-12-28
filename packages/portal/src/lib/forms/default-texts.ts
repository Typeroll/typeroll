// The texts a form created without its own submit button text or success
// message stores, in the site's language (F035): "Skicka" and a Swedish thank
// you on a Swedish site instead of the English defaults.

import { logSkipped } from '../runtime/error-log';
import { defaultFormTexts, interfaceLanguage, paths } from '@typeroll/shared';
import { translator } from '../../i18n';
import { getStore } from '../datastore';

/** The site's language as forms read it: the settings, then the site record; English when unset. */
export async function formSiteLanguage(orgId: string, siteId: string): Promise<string> {
  return await storedSiteLanguage(orgId, siteId) ?? 'en';
}

/** The language the Site was given (the settings, then the site record), or null when it has none or it cannot be read. */
export async function storedSiteLanguage(orgId: string, siteId: string): Promise<string | null> {
  try {
    const store = getStore();
    const settings = await store.getDoc<{ language?: unknown }>(paths.settings(orgId, siteId));
    if (typeof settings?.language === 'string' && settings.language) return settings.language;
    const site = await store.getDoc<{ language?: unknown }>(paths.site(orgId, siteId));
    if (typeof site?.language === 'string' && site.language) return site.language;
  } catch (error) { logSkipped('default-texts/formSiteLanguage/getStore', error); /* English */ }
  return null;
}

/**
 * The texts the form editor gives a new field and a new notification to the Site's own people, in the Site's language
 * (`forms.defaults.*`), not in the language of the person editing: visitors read the field label, and the
 * notification goes to whoever the Site names. Stored forms are never rewritten.
 */
export function newFormEditorDefaults(siteLanguage: string | null | undefined, formName = ''): { field_label: string; email_field_label: string; notification_subject: string; notification_body: string } {
  const t = translator(interfaceLanguage(siteLanguage) ?? 'en');
  return { field_label: t('forms.defaults.new_field'), email_field_label: t('forms.defaults.email_field'),
    notification_subject: t('forms.defaults.notification_subject', { name: formName }), notification_body: `<p>${t('forms.defaults.notification_body')}</p>` };
}

/** Default submit button text and success message for a new form on this site. */
export async function newFormDefaultTexts(orgId: string, siteId: string): Promise<{ submit_text: string; success_message: string }> {
  return defaultFormTexts(await formSiteLanguage(orgId, siteId));
}

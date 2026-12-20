// The texts a form created without its own submit button text or success
// message stores, in the site's language (F035): "Skicka" and a Swedish thank
// you on a Swedish site instead of the English defaults.

import { logSkipped } from '../runtime/error-log';
import { defaultFormTexts, paths } from '@typeroll/shared';
import { getStore } from '../datastore';

/** The site's language as forms read it: the settings, then the site record; English when unset. */
export async function formSiteLanguage(orgId: string, siteId: string): Promise<string> {
  try {
    const store = getStore();
    const settings = await store.getDoc<{ language?: unknown }>(paths.settings(orgId, siteId));
    if (typeof settings?.language === 'string' && settings.language) return settings.language;
    const site = await store.getDoc<{ language?: unknown }>(paths.site(orgId, siteId));
    if (typeof site?.language === 'string' && site.language) return site.language;
  } catch (error) { logSkipped('default-texts/formSiteLanguage/getStore', error); /* English */ }
  return 'en';
}

/** Default submit button text and success message for a new form on this site. */
export async function newFormDefaultTexts(orgId: string, siteId: string): Promise<{ submit_text: string; success_message: string }> {
  return defaultFormTexts(await formSiteLanguage(orgId, siteId));
}

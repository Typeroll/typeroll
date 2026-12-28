import { announceSaved } from '../components/saved-notice';
import { SITE_SETTINGS_SECTIONS, isSiteSettingsSection, sectionHasSettings, type SiteSettingsSection } from './site-settings-sections';

/** What the script says while saving; the page gives them in the person's interface language (the form's data-words). */
interface SettingsWords {
  unsaved: string; saving: string; failedAccess: string; failed: string; unconfirmed: string; aiScriptsFailed: string;
  saved: string; savedLanguage: string; savedPublish: string; savedNewer: string;
  /** Each section's description, by section id. */
  descriptions: Partial<Record<SiteSettingsSection, string>>;
}
const ENGLISH_WORDS: SettingsWords = {
  unsaved: 'Unsaved changes in this section.', saving: 'Saving…', failedAccess: 'Could not save. Check your access and try again.', failed: 'Could not save. Try again.',
  unconfirmed: 'Could not confirm the save. Please try again.', aiScriptsFailed: 'The instructions are saved, but AI block scripts could not be changed. Check your access and try again.',
  saved: 'Saved.', savedLanguage: 'Saved. The live site keeps its previous language, cookie banner and 404 page included, until you deploy the site again.',
  savedPublish: 'Saved. Publish the site when you want these changes to go live.', savedNewer: 'Saved. You have newer unsaved changes in this section.',
  descriptions: {},
};
function settingsWords(form: HTMLFormElement | null): SettingsWords {
  try {
    const given = JSON.parse(form?.dataset.words ?? '{}') as Partial<SettingsWords>;
    return { ...ENGLISH_WORDS, ...given, descriptions: given.descriptions ?? {} };
  } catch { return ENGLISH_WORDS; }
}

/** Navigation stays in-document so unsaved values survive section changes. */
export function initializeSiteSettings() {
  const form = document.querySelector<HTMLFormElement>('#site-settings-form');
  const words = settingsWords(form);
  const scope = form?.elements.namedItem('settings_section') as HTMLInputElement | null;
  const picker = document.querySelector<HTMLSelectElement>('#settings-section');
  const save = document.querySelector<HTMLButtonElement>('#settings-save-button');
  const status = document.querySelector<HTMLElement>('#settings-save-status');
  const saveBar = document.querySelector<HTMLElement>('#settings-save-bar');
  // Saved with the Access & AI section, through the site's own route.
  const aiScripts = form?.querySelector<HTMLInputElement>('#setting-ai_scripts_enabled') ?? null;
  let savedAiScripts = aiScripts?.checked;
  if (!form || !scope || !picker || !save || !status) return;
  let selected: SiteSettingsSection = isSiteSettingsSection(scope.value) ? scope.value : 'general';
  const dirty = new Set<SiteSettingsSection>();
  const generations = new Map<SiteSettingsSection, number>();
  const messages = new Map<SiteSettingsSection, { text: string; error?: boolean }>();
  let saving: SiteSettingsSection | undefined;
  const languageChoice = form.querySelector<HTMLSelectElement>('select[name="language"]');
  const languageTag = form.querySelector<HTMLInputElement>('input[name="language_tag"]');
  const languageValue = () => languageTag?.value.trim() || languageChoice?.value || '';
  let savedLanguage = languageChoice ? languageValue() : undefined;
  document.querySelector('.settings-navigation')?.setAttribute('data-enhanced', '');
  form.noValidate = true; // Only validate the section being saved, including collapsed details.

  function renderMessage() {
    const message = messages.get(selected);
    status!.textContent = message?.text ?? (dirty.has(selected) ? words.unsaved : '');
    status!.toggleAttribute('data-error', message?.error === true);
    save!.disabled = saving !== undefined;
  }
  function navigate(section: SiteSettingsSection, push: boolean) {
    selected = section;
    scope!.value = section;
    picker!.value = section;
    for (const panel of document.querySelectorAll<HTMLElement>('[data-settings-section]')) panel.hidden = panel.dataset.settingsSection !== section;
    for (const link of document.querySelectorAll<HTMLElement>('[data-settings-link]')) {
      if (link.dataset.settingsLink === section) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const info = SITE_SETTINGS_SECTIONS.find(item => item.id === section)!;
    document.querySelector('#settings-description')!.textContent = words.descriptions[section] ?? info.description;
    if (saveBar) saveBar.hidden = !sectionHasSettings(section);
    // The sidebar has links to Site settings and to its Publishing section.
    for (const link of document.querySelectorAll<HTMLElement>('[data-settings-nav]')) {
      const current = (link.dataset.settingsNav === 'publishing') === (section === 'publishing');
      link.classList.toggle('app-sidebar__link--active', current);
      if (current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    renderMessage();
    if (push) {
      const url = new URL(location.href);
      url.searchParams.set('section', section);
      url.searchParams.delete('saved');
      history.pushState(null, '', url);
    }
  }
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-settings-link]')) {
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      const section = link.dataset.settingsLink;
      if (!isSiteSettingsSection(section)) return;
      event.preventDefault();
      navigate(section, true);
    });
  }
  picker.addEventListener('change', () => { if (isSiteSettingsSection(picker.value)) navigate(picker.value, true); });
  window.addEventListener('popstate', () => {
    const value = new URL(location.href).searchParams.get('section');
    navigate(isSiteSettingsSection(value) ? value : 'general', false);
  });
  form.addEventListener('input', event => {
    // A colour shows its hex value next to the swatch.
    if (event.target instanceof HTMLInputElement && event.target.type === 'color') {
      const shown = event.target.parentElement?.querySelector<HTMLElement>('[data-color-value]');
      if (shown) shown.textContent = event.target.value;
    }
    const section = (event.target as HTMLElement).closest<HTMLElement>('[data-settings-section]')?.dataset.settingsSection;
    if (!isSiteSettingsSection(section)) return;
    dirty.add(section);
    generations.set(section, (generations.get(section) ?? 0) + 1);
    messages.delete(section);
    document.querySelector<HTMLElement>(`[data-settings-dirty="${section}"]`)!.hidden = false;
    renderMessage();
  });
  window.addEventListener('beforeunload', event => {
    if (dirty.size) { event.preventDefault(); event.returnValue = ''; }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const section = selected;
    // Do not submit values from another section, including draft edits there.
    const data = new FormData();
    data.set('settings_section', section);
    for (const panel of form.querySelectorAll<HTMLElement>(`[data-settings-section="${section}"]`)) {
      for (const control of panel.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea')) {
        if (!control.name || control.disabled) continue;
        if (!control.checkValidity()) {
          for (let details = control.closest('details'); details; details = details.parentElement?.closest('details') ?? null) details.open = true;
          control.reportValidity();
          return;
        }
        if (control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type) && !control.checked) continue;
        data.append(control.name, control.value);
      }
    }
    saving = section;
    const generation = generations.get(section) ?? 0;
    const language = savedLanguage === undefined ? undefined : languageValue();
    messages.set(section, { text: words.saving });
    renderMessage();
    try {
      const response = await fetch(form.action, { method: 'POST', body: data, headers: { accept: 'application/json' } });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(text.startsWith('<') ? words.failedAccess : text || words.failed);
      }
      const result = await response.json();
      if (result.saved !== true) throw new Error(words.unconfirmed);
      if (section === 'access' && aiScripts && !aiScripts.disabled && aiScripts.checked !== savedAiScripts) {
        const enabled = aiScripts.checked;
        const flag = new FormData();
        if (enabled) flag.set('ai_scripts_enabled', 'on');
        // The route answers a form post with a redirect back to this page; there is no need to load it.
        const saved = await fetch(aiScripts.dataset.aiScriptsEndpoint!, { method: 'POST', body: flag, redirect: 'manual' });
        if (!saved.ok && saved.type !== 'opaqueredirect') throw new Error(words.aiScriptsFailed);
        savedAiScripts = enabled;
      }
      if ((generations.get(section) ?? 0) === generation) {
        dirty.delete(section);
        document.querySelector<HTMLElement>(`[data-settings-dirty="${section}"]`)!.hidden = true;
        // The live site is static: its built-in texts change language only when it is built again.
        const languageChanged = section === 'general' && language !== undefined && language !== savedLanguage;
        if (languageChanged) savedLanguage = language;
        // Sections that change the website also get the saved notice, which says when the website follows; one message is enough.
        const announces = section !== 'publishing' && section !== 'access';
        // Font warnings (a family Typeroll cannot load, a condensed body font) never stop the save; show them with it.
        const warnings = Array.isArray(result.warnings) ? result.warnings.filter((warning: unknown): warning is string => typeof warning === 'string') : [];
        messages.set(section, { text: (languageChanged
          ? words.savedLanguage
          : announces ? words.saved : words.savedPublish) + (warnings.length ? ` ${warnings.join(' ')}` : '') });
        if (announces) announceSaved({ settings: true });
      } else messages.set(section, { text: words.savedNewer });
    } catch (error) {
      messages.set(section, { text: error instanceof Error ? error.message : words.failed, error: true });
    } finally {
      saving = undefined;
      renderMessage();
    }
  });
}

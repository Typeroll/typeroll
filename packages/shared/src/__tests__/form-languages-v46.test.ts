// Render version 46: a German, French or Spanish site's form reads its own
// language. Earlier versions keep such a form in English, byte for byte.
import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, catalogIssues, formsRuntimeJs, RENDER_VERSIONS, FORM_LANGUAGES_DE_FR_ES_RENDER_VERSION } from '../index.js';
import {
  FORM_LANGUAGES, defaultErrorMessage, defaultFormTexts, formLanguage, formMessage, formTextCatalog, renderedFormLanguage, type FormLanguage,
} from '../form-fields.js';
import { renderFormHtml, type FormEmbed } from '../render-form.js';
import type { Form } from '../types.js';

const registry = buildCoreBlockRegistry();
const embed: FormEmbed = { submit_url: 'https://forms.example.test/api/forms/submit', submit_token: 'org.site.quote.signature', report_url: 'https://portal.example.test/api/forms/failure' };
/** A form in steps that leaves every built-in text to the platform. */
const form: Form = {
  id: 'quote', name: 'Quote', created_at: 'x', actions: [],
  steps: [
    { id: 'one', blocks: [
      { id: 'n', type: 'form/text', data: { name: 'name', label: 'Name', required: true } },
      { id: 's', type: 'form/select', data: { name: 'kind', label: 'Kind', options: [{ value: 'a', label: 'A' }] } },
      { id: 'b', type: 'form/boolean', data: { name: 'urgent', label: 'Urgent' } },
    ] },
    { id: 'two', blocks: [{ id: 'm', type: 'form/textarea', data: { name: 'message', label: 'Message' } }] },
  ],
};
const render = (lang: string, renderVersion: number, target: FormEmbed = embed) => renderFormHtml(form, target, { registry, renderVersion, lang });
const NEW = FORM_LANGUAGES_DE_FR_ES_RENDER_VERSION;
const PREVIOUS = NEW - 1;

describe('the form language of a site language', () => {
  it('reads the primary subtag for German, French, Spanish and Dutch, sv… for Swedish and English otherwise', () => {
    const cases: Record<string, FormLanguage> = {
      de: 'de', 'de-AT': 'de', 'de-CH': 'de', DE_de: 'de', fr: 'fr', 'fr-CA': 'fr', 'fr-BE': 'fr', es: 'es', 'es-MX': 'es', 'es-419': 'es',
      nl: 'nl', 'nl-BE': 'nl', sv: 'sv', 'sv-SE': 'sv', en: 'en', 'en-GB': 'en', fi: 'en', est: 'en', deu: 'en', fra: 'en', 'pt-BR': 'en', '': 'en',
    };
    for (const [tag, language] of Object.entries(cases)) expect([tag, formLanguage(tag)]).toEqual([tag, language]);
    expect(formLanguage(undefined)).toBe('en');
    expect([...FORM_LANGUAGES].sort()).toEqual(['de', 'en', 'es', 'fr', 'nl', 'sv']);
  });
});

describe('the language a published form is rendered in', () => {
  it('is version 46 in the list, released with Core 0.3.180', () => {
    expect(NEW).toBe(46);
    expect(RENDER_VERSIONS.find(info => info.version === NEW)).toMatchObject({ core_version: '0.3.180' });
    expect(RENDER_VERSIONS.find(info => info.version === NEW)!.changes.join(' ')).toMatch(/German.*French.*Spanish/);
  });

  it('gives Swedish always, Dutch from 45 and German, French and Spanish from 46', () => {
    const rendered = (tag: string) => [undefined, 1, 44, 45, 46, 47].map(version => renderedFormLanguage(tag, version));
    expect(rendered('sv')).toEqual(['sv', 'sv', 'sv', 'sv', 'sv', 'sv']);
    expect(rendered('sv-SE')).toEqual(['sv-SE', 'sv-SE', 'sv-SE', 'sv-SE', 'sv-SE', 'sv-SE']);
    expect(rendered('nl')).toEqual(['en', 'en', 'en', 'nl', 'nl', 'nl']);
    expect(rendered('nl-BE')).toEqual(['en', 'en', 'en', 'nl-BE', 'nl-BE', 'nl-BE']);
    for (const tag of ['de', 'de-AT', 'fr', 'fr-CA', 'es', 'es-MX']) expect([tag, ...rendered(tag)]).toEqual([tag, 'en', 'en', 'en', 'en', tag, tag]);
    for (const tag of ['en', 'en-GB', 'fi', '']) expect(rendered(tag)).toEqual(['en', 'en', 'en', 'en', 'en', 'en']);
    expect(renderedFormLanguage(undefined, 46)).toBe('en');
  });

  it('keeps every earlier version byte for byte: a German, French or Spanish site still reads English there', () => {
    for (const version of [1, 5, 16, 31, 35, 44, PREVIOUS]) {
      const english = render('en', version);
      for (const tag of ['de', 'de-AT', 'fr', 'fr-CA', 'es', 'es-MX']) expect(render(tag, version)).toBe(english);
      expect(render('de', version, { ...embed, preview: true })).toBe(render('en', version, { ...embed, preview: true }));
    }
    expect(render('de', PREVIOUS)).toContain(formMessage('service_unreachable', 'en'));
    expect(render('de', PREVIOUS)).not.toContain('Senden');
    // Swedish and Dutch are untouched by the new version.
    for (const tag of ['sv', 'nl', 'en', 'fi']) expect(render(tag, NEW)).toBe(render(tag, PREVIOUS));
    expect(formsRuntimeJs(NEW)).toBe(formsRuntimeJs(PREVIOUS));
  });

  it('renders the built-in texts in the site language from version 46', () => {
    for (const [tag, language] of [['de-AT', 'de'], ['fr-CA', 'fr'], ['es-MX', 'es']] as const) {
      const html = render(tag, NEW);
      const attribute = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
      for (const key of ['fail', 'thanks', 'service_unreachable', 'service_slow', 'service_error', 'spam_check_unavailable', 'spam_check_waiting', 'spam_check_running', 'spam_check_not_sent', 'sending'] as const) {
        expect(html, `${tag} ${key}`).toContain(`="${attribute(formMessage(key, language))}"`);
      }
      for (const key of ['submit', 'continue', 'back', 'choose', 'yes', 'no', 'clear_answer'] as const) expect(html, `${tag} ${key}`).toContain(formMessage(key, language));
      expect(html).not.toContain(formMessage('fail', 'en'));
      expect(html).not.toContain(formMessage('service_unreachable', 'en'));
      // The preview validates with the same messages as the server.
      expect(render(tag, NEW, { ...embed, preview: true })).toContain(attribute(JSON.stringify(defaultErrorMessage('required', 'Name', language))));
    }
    expect(render('de', NEW)).toContain('>Weiter<');
    expect(render('fr', NEW)).toContain('>Retour<');
  });

  it('keeps a form\'s own texts in every language', () => {
    const own = { ...form, submit_text: 'Angebot anfordern', success_message: 'Danke, wir melden uns.' };
    const html = renderFormHtml(own, embed, { registry, renderVersion: NEW, lang: 'de' });
    expect(html).toContain('Angebot anfordern');
    expect(html).toContain('Danke, wir melden uns.');
    expect(html).not.toContain(formMessage('thanks', 'de'));
  });
});

describe('the texts', () => {
  it('exist in all six languages, with no empty text', () => {
    const english = formTextCatalog('en');
    expect(Object.keys(english).length).toBeGreaterThan(55);
    for (const language of FORM_LANGUAGES) {
      const catalog = formTextCatalog(language);
      expect(Object.keys(catalog).sort()).toEqual(Object.keys(english).sort());
      for (const [key, text] of Object.entries(catalog)) expect(text.trim().length, `${language} ${key}`).toBeGreaterThan(0);
    }
  });

  it('differ from English in German, French and Spanish, apart from words that are the same', () => {
    const same: Record<string, string[]> = { de: [], fr: [], es: ['no'] };
    const english = formTextCatalog('en');
    for (const language of ['de', 'fr', 'es'] as const) {
      const untranslated = Object.entries(formTextCatalog(language)).filter(([key, text]) => text === english[key]).map(([key]) => key);
      expect(untranslated).toEqual(same[language]);
    }
  });

  // Swedish and Dutch form texts are published output and are not reworded to
  // match the term list, which is newer. These exact keys use the word the
  // list rules out for "site": "webbplatsen" (sv) and "website" (nl).
  const FROZEN: Partial<Record<FormLanguage, string[]>> = {
    sv: ['site_moving', 'site_moving_held'],
    nl: ['preview_upgrade_required', 'account_upgrade_required', 'site_moving', 'site_moving_held'],
  };

  it('have the placeholders of the English texts and none of the words the term list rules out', () => {
    const english = formTextCatalog('en');
    for (const language of ['de', 'fr', 'es', 'sv', 'nl'] as const) {
      const issues = catalogIssues(language, formTextCatalog(language), english);
      const frozen = FROZEN[language] ?? [];
      expect(issues.filter(issue => !(issue.kind === 'avoided_word' && frozen.includes(issue.key))), language).toEqual([]);
      // An exclusion that no longer hides anything is removed.
      expect(issues.filter(issue => issue.kind === 'avoided_word').map(issue => issue.key).filter(key => frozen.includes(key)).sort(), language).toEqual([...new Set(frozen)].sort());
    }
  });

  it('address the visitor formally in German and French and never informally in Spanish', () => {
    const words = (language: FormLanguage) => Object.values(formTextCatalog(language)).join(' ');
    expect(words('de')).not.toMatch(/(?<![\p{L}])(du|dein|deine|deinen|dir|dich)(?![\p{L}])/iu);
    expect(words('de')).toMatch(/Sie/);
    expect(words('fr')).not.toMatch(/(?<![\p{L}])(tu|ton|ta|tes|toi)(?![\p{L}])/iu);
    expect(words('fr')).toMatch(/vous|Veuillez/);
    expect(words('es')).not.toMatch(/(?<![\p{L}])(tú|tu|tus|te|ti|inténtalo|vuelve|espera|comprueba)(?![\p{L}])/iu);
  });

  it('use one word for the form and one verb for sending in each language', () => {
    for (const [language, formWord, other] of [['de', 'Formular', /Formblatt|Eingabemaske|abschicken|absenden|verschicken/i], ['fr', 'formulaire', /soumettre|soumis|transmettre/i], ['es', 'formulario', /remitir|mandar|planilla/i]] as const) {
      const catalog = formTextCatalog(language);
      expect(catalog.form_not_found).toContain(formWord);
      expect(Object.values(catalog).join(' ')).not.toMatch(other);
    }
  });

  it('give validation messages and a new form\'s texts in the site language', () => {
    expect(defaultErrorMessage('required', 'Name', 'de-AT')).toBe('Name ist erforderlich');
    expect(defaultErrorMessage('required', 'Nom', 'fr-CA')).toBe('Nom est obligatoire');
    expect(defaultErrorMessage('required', 'Nombre', 'es-MX')).toBe('Nombre: este campo es obligatorio');
    expect(defaultErrorMessage('invalid_email', 'E-Mail', 'de')).toBe('E-Mail sieht nicht wie eine gültige E-Mail-Adresse aus');
    expect(defaultErrorMessage('required', 'Name', 'en')).toBe('Name is required');
    expect(defaultErrorMessage('invalid_email', 'Email', 'fi')).toBe('Email doesn\'t look like a valid email address');
    expect(defaultErrorMessage('required', 'Costs $& more', 'de')).toBe('Costs $& more ist erforderlich');
    expect(defaultFormTexts('de-CH')).toEqual({ submit_text: 'Senden', success_message: 'Vielen Dank! Wir haben Ihre Nachricht erhalten.' });
    expect(defaultFormTexts('fr')).toEqual({ submit_text: 'Envoyer', success_message: 'Merci\u00a0! Nous avons bien reçu votre message.' });
    expect(defaultFormTexts('es-AR')).toEqual({ submit_text: 'Enviar', success_message: '¡Gracias! Hemos recibido su mensaje.' });
    expect(formMessage('too_fast', 'de')).toBe('Warten Sie einen Moment und versuchen Sie es erneut.');
    expect(formMessage('progress', 'fr')).toBe('Étape {n} sur {total}');
    expect(formMessage('work_email', 'es')).toBe('Use un correo electrónico de trabajo de {domains}.');
  });
});

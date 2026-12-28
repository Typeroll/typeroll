// Forms 2.0 server-side helpers: derive field definitions from a step's
// form/* blocks (single source of truth — no duplicated field lists) and
// validate submitted values. Pure functions; used by the submit endpoint
// and unit-testable without a datastore.

import type { Block, Form, FormField, FormStep } from './types.js';
import { FORM_LANGUAGES_DE_FR_ES_RENDER_VERSION } from './render-version.js';

/** Block types that contribute a wire field. */
const FIELD_BLOCK_TYPES = new Set([
  'form/text', 'form/email', 'form/phone', 'form/url', 'form/number', 'form/textarea',
  'form/select', 'form/radio_group', 'form/checkbox_group', 'form/toggle',
  'form/boolean', 'form/slider', 'form/date', 'form/time', 'form/consent', 'form/hidden',
]);

const TYPE_BY_BLOCK: Record<string, string> = {
  'form/boolean': 'boolean',
  'form/text': 'text',
  'form/email': 'email',
  'form/phone': 'tel',
  'form/url': 'url',
  'form/number': 'number',
  'form/textarea': 'textarea',
  'form/select': 'select',
  'form/radio_group': 'radio',
  'form/checkbox_group': 'checkbox',
  'form/toggle': 'checkbox',
  'form/slider': 'number',
  'form/date': 'date',
  'form/time': 'time',
  'form/consent': 'gdpr_consent',
  'form/hidden': 'hidden',
};

/** Walk a step's block tree and derive its FormField definitions. */
export function collectStepFields(blocks: Block[] | undefined): FormField[] {
  const out: FormField[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (FIELD_BLOCK_TYPES.has(b.type)) {
        const d = (b.data ?? {}) as Record<string, unknown>;
        const name = String(d.name ?? '').trim();
        if (name) {
          out.push({
            name,
            type: TYPE_BY_BLOCK[b.type] ?? 'text',
            label: String(b.type === 'form/consent' ? (d.text ?? name) : (d.label ?? name)),
            required: b.type === 'form/consent' ? true : d.required === true,
            placeholder: typeof d.placeholder === 'string' ? d.placeholder : undefined,
            options: Array.isArray(d.choices)
              ? d.choices.map((choice) => String((choice as { value?: unknown; label?: unknown }).value ?? (choice as { label?: unknown }).label ?? ''))
              : undefined,
            default: b.type === 'form/hidden' ? d.value : undefined,
            pattern: typeof d.pattern === 'string' ? d.pattern : undefined,
            min: typeof d.min === 'number' ? d.min : undefined,
            max: typeof d.max === 'number' ? d.max : undefined,
            error_messages: {
              ...Object.fromEntries(Object.entries(
                d.error_messages && typeof d.error_messages === 'object' && !Array.isArray(d.error_messages)
                  ? d.error_messages : {},
              ).filter(([key, value]) => ['required', 'invalid_email', 'pattern', 'min', 'max', 'invalid_boolean'].includes(key) && typeof value === 'string' && value.trim())),
              ...(typeof d.required_message === 'string' && d.required_message.trim() ? { required: d.required_message } : {}),
            },
          });
        }
      }
      if (b.children) walk(b.children);
      for (const slot of b.slots ?? []) walk(slot);
    }
  };
  walk(blocks ?? []);
  return out;
}

export function getStep(form: Form, stepId: string | undefined): FormStep | undefined {
  const steps = form.steps ?? [];
  if (!stepId) return steps[0];
  return steps.find((s) => s.id === stepId);
}

/** Next step per `next` override or list order; undefined → done. */
export function nextStep(form: Form, current: FormStep): FormStep | undefined {
  const steps = form.steps ?? [];
  if (current.next) return steps.find((s) => s.id === current.next);
  const i = steps.findIndex((s) => s.id === current.id);
  return i >= 0 ? steps[i + 1] : undefined;
}

/**
 * The steps a visitor passes through, in order: the first step, then
 * nextStep until the form completes. `next` links are static, so the path
 * is the same for every visitor. Steps no `next` leads to are left out.
 */
export function formStepPath(form: Form): FormStep[] {
  const path: FormStep[] = [];
  let step = getStep(form, undefined);
  while (step && !path.includes(step) && path.length < (form.steps?.length ?? 0)) {
    path.push(step);
    step = nextStep(form, step);
  }
  return path;
}

/**
 * Whether a step renders its title. From render version 5 a step that starts
 * with a form/heading block shows that heading only, not the title as well.
 */
export function showsStepTitle(step: FormStep, renderVersion: number): boolean {
  if (!step.title) return false;
  return !(renderVersion >= 5 && step.blocks?.[0]?.type === 'form/heading');
}

/**
 * Authoring hints for a form's steps, returned by the form write APIs. A
 * step with a title that starts with a form/heading block shows the same
 * heading twice before render version 5.
 */
export function formStepWarnings(steps: FormStep[] | undefined): string[] {
  return (steps ?? [])
    .filter((step) => step.title && step.blocks?.[0]?.type === 'form/heading')
    .map((step) => `Step "${step.id}" has a title and starts with a form/heading block. From render version 5 only the heading shows; on earlier render versions both do. Keep one of them.`);
}

export interface FieldError {
  field: string;
  code: 'required' | 'invalid_email' | 'pattern' | 'min' | 'max' | 'invalid_boolean';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Validate submitted values against field defs. Messages resolved by caller. */
export function validateFieldValues(
  fields: FormField[],
  data: Record<string, unknown>,
): FieldError[] {
  const errors: FieldError[] = [];
  for (const f of fields) {
    const raw = data[f.name];
    const str = raw == null ? '' : String(raw).trim();
    if (f.required && str === '') {
      errors.push({ field: f.name, code: 'required' });
      continue;
    }
    if (str === '') continue;
    if (f.type === 'boolean' && raw !== true && raw !== false && raw !== 'true' && raw !== 'false' && raw !== 'null') { errors.push({ field: f.name, code: 'invalid_boolean' }); continue; }
    if (f.type === 'email' && !EMAIL_RE.test(str)) {
      errors.push({ field: f.name, code: 'invalid_email' });
      continue;
    }
    if (f.pattern) {
      try {
        if (!new RegExp(`^(?:${f.pattern})$`).test(str)) {
          errors.push({ field: f.name, code: 'pattern' });
          continue;
        }
      } catch { /* invalid author regex — skip, never block visitors */ }
    }
    if (f.type === 'number') {
      const n = Number(str);
      if (f.min !== undefined && n < f.min) errors.push({ field: f.name, code: 'min' });
      else if (f.max !== undefined && n > f.max) errors.push({ field: f.name, code: 'max' });
    } else {
      if (f.min !== undefined && str.length < f.min) errors.push({ field: f.name, code: 'min' });
      else if (f.max !== undefined && str.length > f.max) errors.push({ field: f.name, code: 'max' });
    }
  }
  return errors;
}

/** The languages the form texts exist in; every other site language reads English. */
export const FORM_LANGUAGES = ['en', 'sv', 'nl', 'de', 'fr', 'es'] as const;
export type FormLanguage = typeof FORM_LANGUAGES[number];

/**
 * The language of a form's texts for a site language: "sv…" is Swedish (as it
 * always was), a language whose primary subtag is "nl", "de", "fr" or "es"
 * (nl-BE, de-AT, fr-CA, es-MX) is Dutch, German, French or Spanish, everything
 * else English.
 */
export function formLanguage(lang: string | undefined): FormLanguage {
  const value = (lang ?? '').trim().toLowerCase();
  if (value.startsWith('sv')) return 'sv';
  const primary = value.split(/[-_]/)[0];
  return primary === 'nl' || primary === 'de' || primary === 'fr' || primary === 'es' ? primary : 'en';
}

/** Render version from which a Dutch site's published form reads Dutch. */
const DUTCH_FORM_RENDER_VERSION = 45;

/**
 * The language a published form is rendered in at a render version. Swedish
 * was always there, Dutch came with render version 45, and German, French and
 * Spanish with 46; an earlier version keeps rendering such a site's form in
 * English, byte for byte. Request-time texts (the submit endpoint) are not
 * frozen in a publication and use formLanguage directly.
 */
export function renderedFormLanguage(lang: string | undefined, renderVersion: number | undefined): string | undefined {
  const version = typeof renderVersion === 'number' ? renderVersion : 0;
  const language = formLanguage(lang);
  if (language === 'en' || language === 'sv') return language === 'sv' ? lang : 'en';
  return version >= (language === 'nl' ? DUTCH_FORM_RENDER_VERSION : FORM_LANGUAGES_DE_FR_ES_RENDER_VERSION) ? lang : 'en';
}

const ERROR_MESSAGES: Record<FieldError['code'], Record<FormLanguage, string>> = {
  invalid_boolean: {
    en: '{label}: choose Yes, No or leave unanswered', sv: '{label}: välj Ja, Nej eller lämna obesvarat', nl: '{label}: kies Ja of Nee, of laat het open',
    de: '{label}: Wählen Sie Ja oder Nein oder lassen Sie die Frage offen', fr: '{label}\u00a0: choisissez Oui ou Non, ou laissez sans réponse', es: '{label}: elija Sí o No, o deje la pregunta sin responder',
  },
  required: {
    en: '{label} is required', sv: '{label} måste fyllas i', nl: '{label} is verplicht',
    de: '{label} ist erforderlich', fr: '{label} est obligatoire', es: '{label}: este campo es obligatorio',
  },
  invalid_email: {
    en: '{label} doesn\'t look like a valid email address', sv: '{label} ser inte ut som en giltig e-postadress', nl: '{label} lijkt geen geldig e-mailadres',
    de: '{label} sieht nicht wie eine gültige E-Mail-Adresse aus', fr: '{label} ne semble pas être une adresse e-mail valide', es: '{label} no parece una dirección de correo electrónico válida',
  },
  pattern: {
    en: '{label} has the wrong format', sv: '{label} har fel format', nl: '{label} heeft niet het juiste formaat',
    de: '{label} hat das falsche Format', fr: '{label} n’a pas le bon format', es: '{label} no tiene el formato correcto',
  },
  min: {
    en: '{label} is too short/low', sv: '{label} är för kort/lågt', nl: '{label} is te kort/laag',
    de: '{label} ist zu kurz/niedrig', fr: '{label}\u00a0: valeur trop courte ou trop basse', es: '{label}: valor demasiado corto o bajo',
  },
  max: {
    en: '{label} is too long/high', sv: '{label} är för långt/högt', nl: '{label} is te lang/hoog',
    de: '{label} ist zu lang/hoch', fr: '{label}\u00a0: valeur trop longue ou trop élevée', es: '{label}: valor demasiado largo o alto',
  },
};

/** Default visitor-facing messages in the form language; Form.fields error_messages override. */
export function defaultErrorMessage(code: FieldError['code'], label: string, lang: string): string {
  return ERROR_MESSAGES[code][formLanguage(lang)].replace('{label}', () => label);
}

/**
 * Every other visitor-facing form text: the form shell's labels and the
 * runtime's messages (rendered into the form as data attributes, so a
 * published static page needs no request for them) and the submit
 * endpoint's messages, in the form language (formLanguage), like
 * defaultErrorMessage. Machine codes stay English.
 */
export type FormMessageKey =
  // Form shell
  | 'submit' | 'continue' | 'back' | 'progress' | 'thanks' | 'fail'
  // A select's first, unselectable answer when it has no placeholder (render version 31)
  | 'choose'
  | 'preview_notice' | 'preview_redirect' | 'preview_upgrade_required' | 'account_upgrade_required'
  // Yes / No answer (form/boolean, render version 16)
  | 'yes' | 'no' | 'clear_answer'
  // Forms runtime, remote-backed forms (prefill and session)
  | 'loading' | 'link_expired' | 'retry_hour' | 'retry_hours' | 'work_email' | 'work_email_limit' | 'or'
  // Submit endpoint
  | 'payload_too_large' | 'rate_limited' | 'form_busy' | 'preview_refused' | 'missing_token'
  | 'not_configured' | 'invalid_token' | 'form_not_found' | 'no_steps' | 'bad_state' | 'too_fast'
  | 'step_submitted' | 'action_failed' | 'failed' | 'page_ok' | 'page_error'
  | 'spam_check_required' | 'spam_check_failed' | 'site_moving' | 'site_moving_held'
  // Forms runtime, a form that could not be sent (render version 45)
  | 'service_unreachable' | 'service_slow' | 'service_error' | 'spam_check_unavailable' | 'spam_check_waiting' | 'spam_check_running' | 'spam_check_not_sent' | 'sending';

const FORM_MESSAGES: Record<FormMessageKey, Record<FormLanguage, string>> = {
  submit: { en: 'Send', sv: 'Skicka', nl: 'Versturen', de: 'Senden', fr: 'Envoyer', es: 'Enviar' },
  continue: { en: 'Continue', sv: 'Fortsätt', nl: 'Verder', de: 'Weiter', fr: 'Continuer', es: 'Continuar' },
  back: { en: 'Back', sv: 'Tillbaka', nl: 'Terug', de: 'Zurück', fr: 'Retour', es: 'Atrás' },
  progress: { en: 'Step {n} of {total}', sv: 'Steg {n} av {total}', nl: 'Stap {n} van {total}', de: 'Schritt {n} von {total}', fr: 'Étape {n} sur {total}', es: 'Paso {n} de {total}' },
  thanks: { en: 'Thanks!', sv: 'Tack!', nl: 'Bedankt!', de: 'Vielen Dank!', fr: 'Merci\u00a0!', es: '¡Gracias!' },
  choose: { en: 'Choose…', sv: 'Välj…', nl: 'Kies…', de: 'Auswählen…', fr: 'Choisir…', es: 'Elegir…' },
  fail: { en: 'Something went wrong — please try again.', sv: 'Något gick fel — försök igen.', nl: 'Er ging iets mis. Probeer het opnieuw.', de: 'Etwas ist schiefgelaufen. Bitte versuchen Sie es erneut.', fr: 'Une erreur s’est produite. Veuillez réessayer.', es: 'Se ha producido un error. Inténtelo de nuevo.' },
  preview_notice: { en: 'Preview – nothing is sent', sv: 'Förhandsvisning – inget skickas', nl: 'Voorbeeld – er wordt niets verstuurd', de: 'Vorschau – es wird nichts gesendet', fr: 'Aperçu – rien n’est envoyé', es: 'Vista previa – no se envía nada' },
  preview_redirect: { en: 'Preview – would redirect to', sv: 'Förhandsvisning – skulle skicka vidare till', nl: 'Voorbeeld – zou doorsturen naar', de: 'Vorschau – würde weiterleiten zu', fr: 'Aperçu – redirigerait vers', es: 'Vista previa – redirigiría a' },
  yes: { en: 'Yes', sv: 'Ja', nl: 'Ja', de: 'Ja', fr: 'Oui', es: 'Sí' },
  no: { en: 'No', sv: 'Nej', nl: 'Nee', de: 'Nein', fr: 'Non', es: 'No' },
  clear_answer: { en: 'Clear answer', sv: 'Rensa svaret', nl: 'Antwoord wissen', de: 'Antwort löschen', fr: 'Effacer la réponse', es: 'Quitar la respuesta' },
  loading: {
    en: 'Wait for the form to load before submitting. If loading failed, reload this page.',
    sv: 'Vänta tills formuläret har laddats innan du skickar. Ladda om sidan om det inte laddas.',
    nl: 'Wacht tot het formulier is geladen voordat je het verstuurt. Laad de pagina opnieuw als het laden niet lukt.',
    de: 'Bitte warten Sie, bis das Formular geladen ist, bevor Sie es senden. Laden Sie die Seite neu, falls es nicht geladen wird.',
    fr: 'Attendez que le formulaire soit chargé avant de l’envoyer. Si le chargement échoue, rechargez la page.',
    es: 'Espere a que el formulario se cargue antes de enviarlo. Si no se carga, vuelva a cargar la página.',
  },
  link_expired: {
    en: 'This link is no longer valid. Please request a new one.',
    sv: 'Länken gäller inte längre. Be om en ny länk.',
    nl: 'Deze link is niet meer geldig. Vraag een nieuwe aan.',
    de: 'Dieser Link ist nicht mehr gültig. Bitte fordern Sie einen neuen an.',
    fr: 'Ce lien n’est plus valide. Veuillez en demander un nouveau.',
    es: 'Este enlace ya no es válido. Solicite uno nuevo.',
  },
  retry_hour: { en: 'Try again in 1 hour.', sv: 'Försök igen om en timme.', nl: 'Probeer het over 1 uur opnieuw.', de: 'Versuchen Sie es in 1 Stunde erneut.', fr: 'Réessayez dans 1 heure.', es: 'Inténtelo de nuevo dentro de 1 hora.' },
  retry_hours: { en: 'Try again in {n} hours.', sv: 'Försök igen om {n} timmar.', nl: 'Probeer het over {n} uur opnieuw.', de: 'Versuchen Sie es in {n} Stunden erneut.', fr: 'Réessayez dans {n} heures.', es: 'Inténtelo de nuevo dentro de {n} horas.' },
  work_email: { en: 'Use a work email on {domains}.', sv: 'Använd en jobbadress på {domains}.', nl: 'Gebruik een zakelijk e-mailadres op {domains}.', de: 'Verwenden Sie eine geschäftliche E-Mail-Adresse bei {domains}.', fr: 'Utilisez une adresse e-mail professionnelle sur {domains}.', es: 'Use un correo electrónico de trabajo de {domains}.' },
  work_email_limit: { en: 'Two links per profile in 24 hours.', sv: 'Högst två länkar per profil på 24 timmar.', nl: 'Maximaal twee links per profiel in 24 uur.', de: 'Höchstens zwei Links pro Profil in 24 Stunden.', fr: 'Deux liens au maximum par profil en 24 heures.', es: 'Máximo dos enlaces por perfil en 24 horas.' },
  or: { en: ' or ', sv: ' eller ', nl: ' of ', de: ' oder ', fr: ' ou ', es: ' o ' },
  payload_too_large: { en: 'Payload too large', sv: 'Svaret är för stort för att skickas.', nl: 'Je antwoord is te groot om te versturen.', de: 'Ihre Antwort ist zu groß, um gesendet zu werden.', fr: 'Votre réponse est trop volumineuse pour être envoyée.', es: 'Su respuesta es demasiado grande para enviarse.' },
  rate_limited: { en: 'Too many submissions. Try again later.', sv: 'För många försök. Försök igen om en stund.', nl: 'Te veel pogingen. Probeer het later opnieuw.', de: 'Zu viele Versuche. Bitte versuchen Sie es später erneut.', fr: 'Trop de tentatives. Veuillez réessayer plus tard.', es: 'Demasiados intentos. Inténtelo de nuevo más tarde.' },
  form_busy: {
    en: 'This form is receiving too many submissions right now.',
    sv: 'Formuläret tar emot väldigt många svar just nu. Försök igen om en stund.',
    nl: 'Dit formulier krijgt op dit moment heel veel inzendingen. Probeer het over een tijdje opnieuw.',
    de: 'Dieses Formular erhält gerade sehr viele Einsendungen. Bitte versuchen Sie es in Kürze erneut.',
    fr: 'Ce formulaire reçoit actuellement un très grand nombre d’envois. Veuillez réessayer dans un instant.',
    es: 'Este formulario está recibiendo muchos envíos en este momento. Inténtelo de nuevo dentro de un rato.',
  },
  preview_refused: { en: 'This is a preview – nothing was sent.', sv: 'Det här är en förhandsvisning – inget skickades.', nl: 'Dit is een voorbeeld – er is niets verstuurd.', de: 'Dies ist eine Vorschau – es wurde nichts gesendet.', fr: 'Ceci est un aperçu – rien n’a été envoyé.', es: 'Esto es una vista previa – no se ha enviado nada.' },
  preview_upgrade_required: {
    en: 'Your form was not sent. This is a preview. The website’s account needs to be upgraded before it can receive submissions.',
    sv: 'Formuläret har inte skickats. Det här är en förhandsvisning. Webbplatsens konto behöver uppgraderas för att kunna ta emot svar.',
    nl: 'Je formulier is niet verstuurd. Dit is een voorbeeld. Het account van de website moet worden geüpgraded voordat het inzendingen kan ontvangen.',
    de: 'Ihr Formular wurde nicht gesendet. Dies ist eine Vorschau. Für das Konto der Website ist ein Upgrade nötig, bevor es Einsendungen empfangen kann.',
    fr: 'Votre formulaire n’a pas été envoyé. Ceci est un aperçu. Le compte du site doit passer à une offre supérieure avant de pouvoir recevoir des envois.',
    es: 'Su formulario no se ha enviado. Esto es una vista previa. La cuenta del sitio debe pasar a un plan superior para poder recibir envíos.',
  },
  account_upgrade_required: {
    en: 'Your form was not sent. This website’s account needs to be upgraded before it can receive submissions. Please contact the website owner.',
    sv: 'Formuläret har inte skickats. Webbplatsens konto behöver uppgraderas för att kunna ta emot svar. Kontakta webbplatsens ägare.',
    nl: 'Je formulier is niet verstuurd. Het account van deze website moet worden geüpgraded voordat het inzendingen kan ontvangen. Neem contact op met de eigenaar van de website.',
    de: 'Ihr Formular wurde nicht gesendet. Für das Konto dieser Website ist ein Upgrade nötig, bevor es Einsendungen empfangen kann. Bitte wenden Sie sich an den Inhaber der Website.',
    fr: 'Votre formulaire n’a pas été envoyé. Le compte de ce site doit passer à une offre supérieure avant de pouvoir recevoir des envois. Veuillez contacter le propriétaire du site.',
    es: 'Su formulario no se ha enviado. La cuenta de este sitio debe pasar a un plan superior para poder recibir envíos. Póngase en contacto con el propietario del sitio.',
  },
  missing_token: { en: 'token and data are required', sv: 'Formuläret saknar uppgifter. Ladda om sidan och försök igen.', nl: 'Het formulier mist gegevens. Laad de pagina opnieuw en probeer het nog een keer.', de: 'Dem Formular fehlen Angaben. Laden Sie die Seite neu und versuchen Sie es erneut.', fr: 'Il manque des informations au formulaire. Rechargez la page et réessayez.', es: 'Al formulario le faltan datos. Vuelva a cargar la página e inténtelo de nuevo.' },
  not_configured: {
    en: 'Form signing is not configured on this server (FORMS_HMAC_SECRET missing).',
    sv: 'Formuläret kan inte ta emot svar just nu (FORMS_HMAC_SECRET saknas på servern).',
    nl: 'Het formulier kan op dit moment geen inzendingen ontvangen (FORMS_HMAC_SECRET ontbreekt op de server).',
    de: 'Das Formular kann derzeit keine Einsendungen empfangen (FORMS_HMAC_SECRET fehlt auf dem Server).',
    fr: 'Le formulaire ne peut pas recevoir d’envois pour le moment (FORMS_HMAC_SECRET est absent du serveur).',
    es: 'El formulario no puede recibir envíos en este momento (falta FORMS_HMAC_SECRET en el servidor).',
  },
  invalid_token: { en: 'Invalid token', sv: 'Formuläret är inte längre giltigt. Ladda om sidan och försök igen.', nl: 'Het formulier is niet meer geldig. Laad de pagina opnieuw en probeer het nog een keer.', de: 'Das Formular ist nicht mehr gültig. Laden Sie die Seite neu und versuchen Sie es erneut.', fr: 'Le formulaire n’est plus valide. Rechargez la page et réessayez.', es: 'El formulario ya no es válido. Vuelva a cargar la página e inténtelo de nuevo.' },
  form_not_found: { en: 'Form not found', sv: 'Formuläret finns inte.', nl: 'Dit formulier bestaat niet.', de: 'Dieses Formular gibt es nicht.', fr: 'Ce formulaire n’existe pas.', es: 'Este formulario no existe.' },
  no_steps: { en: 'This form has no steps configured.', sv: 'Formuläret har inga steg.', nl: 'Dit formulier heeft geen stappen.', de: 'Dieses Formular hat keine Schritte.', fr: 'Ce formulaire ne comporte aucune étape.', es: 'Este formulario no tiene pasos.' },
  bad_state: { en: 'Session expired — reload the page.', sv: 'Sessionen har gått ut — ladda om sidan.', nl: 'De sessie is verlopen. Laad de pagina opnieuw.', de: 'Die Sitzung ist abgelaufen. Laden Sie die Seite neu.', fr: 'La session a expiré. Rechargez la page.', es: 'La sesión ha caducado. Vuelva a cargar la página.' },
  too_fast: { en: 'Slow down and try again.', sv: 'Vänta en stund och försök igen.', nl: 'Wacht even en probeer het opnieuw.', de: 'Warten Sie einen Moment und versuchen Sie es erneut.', fr: 'Patientez un instant et réessayez.', es: 'Espere un momento e inténtelo de nuevo.' },
  spam_check_required: {
    en: 'Complete the check above the send button, then send again. If no check appears, reload the page.',
    sv: 'Slutför kontrollen ovanför skicka-knappen och skicka igen. Ladda om sidan om ingen kontroll visas.',
    nl: 'Rond de controle boven de verzendknop af en verstuur het formulier opnieuw. Laad de pagina opnieuw als je geen controle ziet.',
    de: 'Schließen Sie die Prüfung über der Schaltfläche zum Senden ab und senden Sie das Formular erneut. Laden Sie die Seite neu, falls keine Prüfung angezeigt wird.',
    fr: 'Terminez la vérification au-dessus du bouton d’envoi, puis envoyez à nouveau le formulaire. Si aucune vérification ne s’affiche, rechargez la page.',
    es: 'Complete la comprobación situada encima del botón de envío y envíe el formulario de nuevo. Si no aparece ninguna comprobación, vuelva a cargar la página.',
  },
  spam_check_failed: {
    en: 'We could not confirm that this was sent by a person. Try again.',
    sv: 'Vi kunde inte bekräfta att svaret skickades av en människa. Försök igen.',
    nl: 'We konden niet bevestigen dat dit door een mens is verstuurd. Probeer het opnieuw.',
    de: 'Wir konnten nicht bestätigen, dass dies von einem Menschen gesendet wurde. Bitte versuchen Sie es erneut.',
    fr: 'Nous n’avons pas pu confirmer que cet envoi provient d’une personne. Veuillez réessayer.',
    es: 'No hemos podido confirmar que esto lo haya enviado una persona. Inténtelo de nuevo.',
  },
  step_submitted: {
    en: 'This step has already been submitted — reload the page.',
    sv: 'Det här steget är redan skickat — ladda om sidan.',
    nl: 'Deze stap is al verstuurd. Laad de pagina opnieuw.',
    de: 'Dieser Schritt wurde bereits gesendet. Laden Sie die Seite neu.',
    fr: 'Cette étape a déjà été envoyée. Rechargez la page.',
    es: 'Este paso ya se ha enviado. Vuelva a cargar la página.',
  },
  action_failed: {
    en: 'This submission could not be processed. Please try again.',
    sv: 'Det gick inte att ta emot svaret. Försök igen.',
    nl: 'Je inzending kon niet worden verwerkt. Probeer het opnieuw.',
    de: 'Ihre Einsendung konnte nicht verarbeitet werden. Bitte versuchen Sie es erneut.',
    fr: 'Votre envoi n’a pas pu être traité. Veuillez réessayer.',
    es: 'No se ha podido procesar su envío. Inténtelo de nuevo.',
  },
  site_moving: {
    en: 'This site is moving to a new owner right now. Please try again later.',
    sv: 'Webbplatsen flyttas till en ny ägare just nu. Försök igen senare.',
    nl: 'Deze website wordt op dit moment overgedragen aan een nieuwe eigenaar. Probeer het later opnieuw.',
    de: 'Diese Website wird gerade an einen neuen Inhaber übertragen. Bitte versuchen Sie es später erneut.',
    fr: 'Ce site est en cours de transfert vers un nouveau propriétaire. Veuillez réessayer plus tard.',
    es: 'Este sitio se está traspasando a un nuevo propietario en este momento. Inténtelo de nuevo más tarde.',
  },
  site_moving_held: {
    en: 'Your answers were received. The site is moving to a new owner, and they are processed as soon as the move has finished.',
    sv: 'Dina svar har tagits emot. Webbplatsen flyttas till en ny ägare, och svaren behandlas så snart flytten är klar.',
    nl: 'Je antwoorden zijn ontvangen. De website wordt overgedragen aan een nieuwe eigenaar; ze worden verwerkt zodra de overdracht klaar is.',
    de: 'Ihre Antworten sind eingegangen. Die Website wird an einen neuen Inhaber übertragen; sie werden verarbeitet, sobald die Übertragung abgeschlossen ist.',
    fr: 'Vos réponses ont bien été reçues. Le site est en cours de transfert vers un nouveau propriétaire\u00a0; elles seront traitées dès que le transfert sera terminé.',
    es: 'Hemos recibido sus respuestas. El sitio se está traspasando a un nuevo propietario; se procesarán en cuanto termine el traspaso.',
  },
  service_unreachable: {
    en: 'Your message was not sent. The form could not reach the service that receives it. Check your internet connection, turn off any content blocker for this page and try again. What you typed is still here.',
    sv: 'Ditt meddelande har inte skickats. Formuläret kunde inte nå tjänsten som tar emot det. Kontrollera din internetanslutning, stäng av eventuell innehållsblockerare för den här sidan och försök igen. Det du har skrivit finns kvar.',
    nl: 'Je bericht is niet verstuurd. Het formulier kon de dienst die het ontvangt niet bereiken. Controleer je internetverbinding, zet een eventuele adblocker voor deze pagina uit en probeer het opnieuw. Wat je hebt ingevuld, staat er nog.',
    de: 'Ihre Nachricht wurde nicht gesendet. Das Formular konnte den Dienst, der sie empfängt, nicht erreichen. Prüfen Sie Ihre Internetverbindung, schalten Sie einen eventuellen Inhaltsblocker für diese Seite aus und versuchen Sie es erneut. Ihre Eingaben sind noch vorhanden.',
    fr: 'Votre message n’a pas été envoyé. Le formulaire n’a pas pu joindre le service qui le reçoit. Vérifiez votre connexion Internet, désactivez tout bloqueur de contenu pour cette page et réessayez. Ce que vous avez saisi est toujours là.',
    es: 'Su mensaje no se ha enviado. El formulario no ha podido conectar con el servicio que lo recibe. Compruebe su conexión a Internet, desactive cualquier bloqueador de contenido para esta página e inténtelo de nuevo. Lo que ha escrito sigue aquí.',
  },
  service_slow: {
    en: 'The service that receives this form did not answer in time, so your message may not have been sent. Check your internet connection and try again. What you typed is still here.',
    sv: 'Tjänsten som tar emot formuläret svarade inte i tid, så ditt meddelande kanske inte har skickats. Kontrollera din internetanslutning och försök igen. Det du har skrivit finns kvar.',
    nl: 'De dienst die dit formulier ontvangt, reageerde niet op tijd. Je bericht is daardoor misschien niet verstuurd. Controleer je internetverbinding en probeer het opnieuw. Wat je hebt ingevuld, staat er nog.',
    de: 'Der Dienst, der dieses Formular empfängt, hat nicht rechtzeitig geantwortet. Ihre Nachricht wurde daher möglicherweise nicht gesendet. Prüfen Sie Ihre Internetverbindung und versuchen Sie es erneut. Ihre Eingaben sind noch vorhanden.',
    fr: 'Le service qui reçoit ce formulaire n’a pas répondu à temps. Votre message n’a donc peut-être pas été envoyé. Vérifiez votre connexion Internet et réessayez. Ce que vous avez saisi est toujours là.',
    es: 'El servicio que recibe este formulario no ha respondido a tiempo, por lo que es posible que su mensaje no se haya enviado. Compruebe su conexión a Internet e inténtelo de nuevo. Lo que ha escrito sigue aquí.',
  },
  service_error: {
    en: 'Your message was not sent. The service that receives this form has a problem right now. Try again in a little while. What you typed is still here.',
    sv: 'Ditt meddelande har inte skickats. Tjänsten som tar emot formuläret har problem just nu. Försök igen om en stund. Det du har skrivit finns kvar.',
    nl: 'Je bericht is niet verstuurd. De dienst die dit formulier ontvangt, heeft op dit moment een storing. Probeer het over een tijdje opnieuw. Wat je hebt ingevuld, staat er nog.',
    de: 'Ihre Nachricht wurde nicht gesendet. Der Dienst, der dieses Formular empfängt, hat gerade eine Störung. Versuchen Sie es in Kürze erneut. Ihre Eingaben sind noch vorhanden.',
    fr: 'Votre message n’a pas été envoyé. Le service qui reçoit ce formulaire rencontre un problème en ce moment. Réessayez dans un instant. Ce que vous avez saisi est toujours là.',
    es: 'Su mensaje no se ha enviado. El servicio que recibe este formulario tiene un problema en este momento. Inténtelo de nuevo dentro de un rato. Lo que ha escrito sigue aquí.',
  },
  spam_check_unavailable: {
    en: 'The security check that protects this form could not be loaded or completed, so your message was not delivered in the usual way. It is held for review and may not be read. Check your internet connection, turn off any content blocker for this page, then reload the page and send it again, or contact us another way.',
    sv: 'Säkerhetskontrollen som skyddar formuläret kunde inte laddas eller slutföras, så ditt meddelande har inte levererats på vanligt sätt. Det ligger kvar för granskning och blir kanske inte läst. Kontrollera din internetanslutning, stäng av eventuell innehållsblockerare för den här sidan, ladda om sidan och skicka igen, eller kontakta oss på annat sätt.',
    nl: 'De beveiligingscontrole van dit formulier kon niet worden geladen of afgerond. Je bericht is daardoor niet op de gewone manier afgeleverd. Het wacht op beoordeling en wordt misschien niet gelezen. Controleer je internetverbinding, zet een eventuele adblocker voor deze pagina uit, laad de pagina opnieuw en verstuur het formulier nog een keer, of neem op een andere manier contact met ons op.',
    de: 'Die Sicherheitsprüfung, die dieses Formular schützt, konnte nicht geladen oder abgeschlossen werden. Ihre Nachricht wurde daher nicht auf dem üblichen Weg zugestellt. Sie wartet auf eine Prüfung und wird möglicherweise nicht gelesen. Prüfen Sie Ihre Internetverbindung, schalten Sie einen eventuellen Inhaltsblocker für diese Seite aus, laden Sie die Seite neu und senden Sie das Formular erneut, oder kontaktieren Sie uns auf anderem Weg.',
    fr: 'La vérification de sécurité qui protège ce formulaire n’a pas pu être chargée ou terminée. Votre message n’a donc pas été remis de la manière habituelle. Il est en attente d’examen et ne sera peut-être pas lu. Vérifiez votre connexion Internet, désactivez tout bloqueur de contenu pour cette page, puis rechargez la page et envoyez à nouveau le formulaire, ou contactez-nous par un autre moyen.',
    es: 'La comprobación de seguridad que protege este formulario no se ha podido cargar o completar, por lo que su mensaje no se ha entregado de la forma habitual. Queda pendiente de revisión y es posible que no se lea. Compruebe su conexión a Internet, desactive cualquier bloqueador de contenido para esta página, vuelva a cargar la página y envíe el formulario de nuevo, o póngase en contacto con nosotros por otra vía.',
  },
  spam_check_waiting: {
    en: 'Complete the security check below to send your message. It is sent as soon as the check is done.',
    sv: 'Slutför säkerhetskontrollen nedan för att skicka ditt meddelande. Det skickas så snart kontrollen är klar.',
    nl: 'Rond de beveiligingscontrole hieronder af om je bericht te versturen. Het wordt verstuurd zodra de controle klaar is.',
    de: 'Schließen Sie die Sicherheitsprüfung unten ab, um Ihre Nachricht zu senden. Sie wird gesendet, sobald die Prüfung abgeschlossen ist.',
    fr: 'Terminez la vérification de sécurité ci-dessous pour envoyer votre message. Il sera envoyé dès que la vérification sera terminée.',
    es: 'Complete la comprobación de seguridad de abajo para enviar su mensaje. Se enviará en cuanto termine la comprobación.',
  },
  spam_check_running: {
    en: 'The security check is running. Your message is sent as soon as it is done.',
    sv: 'Säkerhetskontrollen körs. Ditt meddelande skickas så snart den är klar.',
    nl: 'De beveiligingscontrole is bezig. Je bericht wordt verstuurd zodra die klaar is.',
    de: 'Die Sicherheitsprüfung läuft. Ihre Nachricht wird gesendet, sobald sie abgeschlossen ist.',
    fr: 'La vérification de sécurité est en cours. Votre message sera envoyé dès qu’elle sera terminée.',
    es: 'La comprobación de seguridad está en curso. Su mensaje se enviará en cuanto termine.',
  },
  spam_check_not_sent: {
    en: 'Your message was not sent. The security check that protects this form could not be loaded or completed. Check your internet connection, turn off any content blocker for this page, then reload the page and try again, or contact us another way. What you typed is still here.',
    sv: 'Ditt meddelande har inte skickats. Säkerhetskontrollen som skyddar formuläret kunde inte laddas eller slutföras. Kontrollera din internetanslutning, stäng av eventuell innehållsblockerare för den här sidan, ladda om sidan och försök igen, eller kontakta oss på annat sätt. Det du har skrivit finns kvar.',
    nl: 'Je bericht is niet verstuurd. De beveiligingscontrole van dit formulier kon niet worden geladen of afgerond. Controleer je internetverbinding, zet een eventuele adblocker voor deze pagina uit, laad de pagina opnieuw en probeer het nog een keer, of neem op een andere manier contact met ons op. Wat je hebt ingevuld, staat er nog.',
    de: 'Ihre Nachricht wurde nicht gesendet. Die Sicherheitsprüfung, die dieses Formular schützt, konnte nicht geladen oder abgeschlossen werden. Prüfen Sie Ihre Internetverbindung, schalten Sie einen eventuellen Inhaltsblocker für diese Seite aus, laden Sie die Seite neu und versuchen Sie es erneut, oder kontaktieren Sie uns auf anderem Weg. Ihre Eingaben sind noch vorhanden.',
    fr: 'Votre message n’a pas été envoyé. La vérification de sécurité qui protège ce formulaire n’a pas pu être chargée ou terminée. Vérifiez votre connexion Internet, désactivez tout bloqueur de contenu pour cette page, puis rechargez la page et réessayez, ou contactez-nous par un autre moyen. Ce que vous avez saisi est toujours là.',
    es: 'Su mensaje no se ha enviado. La comprobación de seguridad que protege este formulario no se ha podido cargar o completar. Compruebe su conexión a Internet, desactive cualquier bloqueador de contenido para esta página, vuelva a cargar la página e inténtelo de nuevo, o póngase en contacto con nosotros por otra vía. Lo que ha escrito sigue aquí.',
  },
  sending: { en: 'Sending your message…', sv: 'Skickar ditt meddelande…', nl: 'Je bericht wordt verstuurd…', de: 'Ihre Nachricht wird gesendet…', fr: 'Envoi de votre message…', es: 'Enviando su mensaje…' },
  failed: { en: 'Submission failed.', sv: 'Det gick inte att skicka.', nl: 'Versturen is niet gelukt.', de: 'Das Senden ist fehlgeschlagen.', fr: 'L’envoi a échoué.', es: 'No se ha podido enviar.' },
  page_ok: { en: 'Sent', sv: 'Skickat', nl: 'Verstuurd', de: 'Gesendet', fr: 'Envoyé', es: 'Enviado' },
  page_error: { en: 'Not sent', sv: 'Inte skickat', nl: 'Niet verstuurd', de: 'Nicht gesendet', fr: 'Non envoyé', es: 'No enviado' },
};

/** A visitor-facing form text in the form language of `lang` (English for a language without texts). */
export function formMessage(key: FormMessageKey, lang: string | undefined): string {
  return FORM_MESSAGES[key][formLanguage(lang)];
}

/**
 * The texts a new form stores when it is created without its own: the submit
 * button and the message shown after a submission, in the site's form
 * language (English for a language without texts).
 */
export function defaultFormTexts(lang: string | undefined): { submit_text: string; success_message: string } {
  switch (formLanguage(lang)) {
    case 'sv': return { submit_text: 'Skicka', success_message: 'Tack! Vi har tagit emot ditt meddelande.' };
    case 'nl': return { submit_text: 'Versturen', success_message: 'Bedankt! We hebben je bericht ontvangen.' };
    case 'de': return { submit_text: 'Senden', success_message: 'Vielen Dank! Wir haben Ihre Nachricht erhalten.' };
    case 'fr': return { submit_text: 'Envoyer', success_message: 'Merci\u00a0! Nous avons bien reçu votre message.' };
    case 'es': return { submit_text: 'Enviar', success_message: '¡Gracias! Hemos recibido su mensaje.' };
    default: return { submit_text: 'Submit', success_message: 'Thanks — your message has been received.' };
  }
}

/**
 * Every built-in form text of one language under a stable key: the messages,
 * the validation messages (`error.<code>`, the field's label as `{label}`)
 * and a new form's stored texts. For checks across languages (missing keys,
 * placeholders, words the term list rules out).
 */
export function formTextCatalog(language: FormLanguage): Record<string, string> {
  const texts = defaultFormTexts(language);
  return {
    ...Object.fromEntries(Object.entries(FORM_MESSAGES).map(([key, message]) => [key, message[language]])),
    ...Object.fromEntries(Object.entries(ERROR_MESSAGES).map(([code, message]) => [`error.${code}`, message[language]])),
    'default.submit_text': texts.submit_text,
    'default.success_message': texts.success_message,
  };
}

/**
 * Convert a flat `fields[]` list into form/* field blocks — the WRITE-TIME
 * half of the "fields is just sugar" model. create_form / update_form
 * accept a flat field list for simple forms; the server stores it as a
 * single static step. Steps are the ONLY stored form model.
 *
 * Every field type has a canonical block target; unknown types fall back
 * to `form/text` so a form never renders half-empty.
 */
export function fieldsToStepBlocks(fields: FormField[]): Block[] {
  return fields.map((f) => {
    const id = `f-${f.name}`;
    const base: Record<string, unknown> = {
      name: f.name,
      label: f.label,
      ...(f.placeholder ? { placeholder: f.placeholder } : {}),
      ...(f.required !== undefined ? { required: f.required } : {}),
      ...(f.error_messages ? { error_messages: { ...f.error_messages } } : {}),
    };
    const choices = (f.options ?? []).map((o) => ({ value: o, label: o }));
    switch (f.type) {
      case 'boolean': return { id, type: 'form/boolean', data: base };
      case 'email': return { id, type: 'form/email', data: base };
      case 'tel': return { id, type: 'form/phone', data: base };
      case 'number': return {
        id, type: 'form/number',
        data: { ...base, ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}) },
      };
      case 'textarea': return { id, type: 'form/textarea', data: base };
      case 'select': return { id, type: 'form/select', data: { ...base, choices } };
      case 'radio': return { id, type: 'form/radio_group', data: { ...base, choices } };
      case 'multiselect': return { id, type: 'form/checkbox_group', data: { ...base, choices } };
      case 'checkbox': return choices.length > 0
        ? { id, type: 'form/checkbox_group', data: { ...base, choices } }
        : { id, type: 'form/toggle', data: base };
      case 'hidden': return { id, type: 'form/hidden', data: { name: f.name, value: String(f.default ?? '') } };
      case 'gdpr_consent': return { id, type: 'form/consent', data: { ...base, text: f.label } };
      case 'url': return { id, type: 'form/url', data: base };
      case 'date': return { id, type: 'form/date', data: base };
      case 'time': return { id, type: 'form/time', data: base };
      case 'text':
      default:
        return { id, type: 'form/text', data: base };
    }
  });
}

/** The whole sugar-to-model conversion: flat fields → a one-step Form.steps. */
export function fieldsToSteps(fields: FormField[]): FormStep[] {
  return [{ id: 'main', blocks: fieldsToStepBlocks(fields) }];
}

/**
 * A checkbox group (`form/checkbox_group`) answers with a list of the ticked
 * values. It derives as type `checkbox` with options; a choice-less
 * `checkbox` is a single toggle, mirroring fieldsToStepBlocks.
 */
export function isCheckboxGroupField(field: FormField): boolean {
  return field.type === 'multiselect' || (field.type === 'checkbox' && Array.isArray(field.options));
}

/**
 * Normalize typed wire values without coercing omitted or empty answers to No.
 *
 * Checkbox groups always become a string list: a form post repeats the key
 * once per ticked box, so one ticked box arrives as a single string and none
 * as an absent key (or the runtime's empty marker) — both normalize to a
 * list, the empty list when nothing is ticked. Every other field keeps a
 * single value; a repeated key resolves to its last value.
 */
export function normalizeFormAnswers(fields: FormField[], input: Record<string, unknown>): Record<string, unknown> {
  const result = { ...input };
  for (const field of fields) {
    const present = Object.hasOwn(input, field.name);
    const value = input[field.name];
    if (isCheckboxGroupField(field)) {
      const list = Array.isArray(value) ? value : present && value != null ? [value] : [];
      result[field.name] = list.map((v) => String(v)).filter((v) => v !== '');
      continue;
    }
    if (!present) continue;
    const single = Array.isArray(value) ? value[value.length - 1] : value;
    if (field.type === 'boolean') {
      result[field.name] = single === 'true' ? true : single === 'false' ? false : single === '' || single === 'null' ? null : single;
    } else if (single !== value) {
      result[field.name] = single;
    }
  }
  return result;
}

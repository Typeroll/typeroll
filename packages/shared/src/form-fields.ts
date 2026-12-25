// Forms 2.0 server-side helpers: derive field definitions from a step's
// form/* blocks (single source of truth — no duplicated field lists) and
// validate submitted values. Pure functions; used by the submit endpoint
// and unit-testable without a datastore.

import type { Block, Form, FormField, FormStep } from './types.js';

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
export type FormLanguage = 'en' | 'sv' | 'nl';

/**
 * The language of a form's texts for a site language: "sv…" is Swedish (as it
 * always was), a language whose primary subtag is "nl" (nl, nl-NL, nl-BE) is
 * Dutch, everything else English.
 */
export function formLanguage(lang: string | undefined): FormLanguage {
  const value = (lang ?? '').trim().toLowerCase();
  if (value.startsWith('sv')) return 'sv';
  return value.split(/[-_]/)[0] === 'nl' ? 'nl' : 'en';
}

/**
 * The language a published form is rendered in at a render version. Dutch
 * came with render version 45; earlier versions keep rendering a Dutch site's
 * form in English, byte for byte.
 */
export function renderedFormLanguage(lang: string | undefined, renderVersion: number | undefined): string | undefined {
  if (typeof renderVersion === 'number' && renderVersion >= 45) return lang;
  return formLanguage(lang) === 'sv' ? lang : 'en';
}

/** Default visitor-facing messages (sv, nl, en); Form.fields error_messages override. */
export function defaultErrorMessage(code: FieldError['code'], label: string, lang: string): string {
  const language = formLanguage(lang);
  const pick = (en: string, sv: string, nl: string) => language === 'sv' ? sv : language === 'nl' ? nl : en;
  switch (code) {
    case 'invalid_boolean': return pick(`${label}: choose Yes, No or leave unanswered`, `${label}: välj Ja, Nej eller lämna obesvarat`, `${label}: kies Ja of Nee, of laat het open`);
    case 'required': return pick(`${label} is required`, `${label} måste fyllas i`, `${label} is verplicht`);
    case 'invalid_email': return pick(`${label} doesn't look like a valid email address`, `${label} ser inte ut som en giltig e-postadress`, `${label} lijkt geen geldig e-mailadres`);
    case 'pattern': return pick(`${label} has the wrong format`, `${label} har fel format`, `${label} heeft niet het juiste formaat`);
    case 'min': return pick(`${label} is too short/low`, `${label} är för kort/lågt`, `${label} is te kort/laag`);
    case 'max': return pick(`${label} is too long/high`, `${label} är för långt/högt`, `${label} is te lang/hoog`);
  }
}

/**
 * Every other visitor-facing form text: the form shell's labels and the
 * runtime's messages (rendered into the form as data attributes, so a
 * published static page needs no request for them) and the submit
 * endpoint's messages. Swedish for a site language starting with "sv",
 * English otherwise, like defaultErrorMessage. Machine codes stay English.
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
  submit: { en: 'Send', sv: 'Skicka', nl: 'Versturen' },
  continue: { en: 'Continue', sv: 'Fortsätt', nl: 'Verder' },
  back: { en: 'Back', sv: 'Tillbaka', nl: 'Terug' },
  progress: { en: 'Step {n} of {total}', sv: 'Steg {n} av {total}', nl: 'Stap {n} van {total}' },
  thanks: { en: 'Thanks!', sv: 'Tack!', nl: 'Bedankt!' },
  choose: { en: 'Choose…', sv: 'Välj…', nl: 'Kies…' },
  fail: { en: 'Something went wrong — please try again.', sv: 'Något gick fel — försök igen.', nl: 'Er ging iets mis. Probeer het opnieuw.' },
  preview_notice: { en: 'Preview – nothing is sent', sv: 'Förhandsvisning – inget skickas', nl: 'Voorbeeld – er wordt niets verstuurd' },
  preview_redirect: { en: 'Preview – would redirect to', sv: 'Förhandsvisning – skulle skicka vidare till', nl: 'Voorbeeld – zou doorsturen naar' },
  yes: { en: 'Yes', sv: 'Ja', nl: 'Ja' },
  no: { en: 'No', sv: 'Nej', nl: 'Nee' },
  clear_answer: { en: 'Clear answer', sv: 'Rensa svaret', nl: 'Antwoord wissen' },
  loading: {
    en: 'Wait for the form to load before submitting. If loading failed, reload this page.',
    sv: 'Vänta tills formuläret har laddats innan du skickar. Ladda om sidan om det inte laddas.',
    nl: 'Wacht tot het formulier is geladen voordat je het verstuurt. Laad de pagina opnieuw als het laden niet lukt.',
  },
  link_expired: {
    en: 'This link is no longer valid. Please request a new one.',
    sv: 'Länken gäller inte längre. Be om en ny länk.',
    nl: 'Deze link is niet meer geldig. Vraag een nieuwe aan.',
  },
  retry_hour: { en: 'Try again in 1 hour.', sv: 'Försök igen om en timme.', nl: 'Probeer het over 1 uur opnieuw.' },
  retry_hours: { en: 'Try again in {n} hours.', sv: 'Försök igen om {n} timmar.', nl: 'Probeer het over {n} uur opnieuw.' },
  work_email: { en: 'Use a work email on {domains}.', sv: 'Använd en jobbadress på {domains}.', nl: 'Gebruik een zakelijk e-mailadres op {domains}.' },
  work_email_limit: { en: 'Two links per profile in 24 hours.', sv: 'Högst två länkar per profil på 24 timmar.', nl: 'Maximaal twee links per profiel in 24 uur.' },
  or: { en: ' or ', sv: ' eller ', nl: ' of ' },
  payload_too_large: { en: 'Payload too large', sv: 'Svaret är för stort för att skickas.', nl: 'Je antwoord is te groot om te versturen.' },
  rate_limited: { en: 'Too many submissions. Try again later.', sv: 'För många försök. Försök igen om en stund.', nl: 'Te veel pogingen. Probeer het later opnieuw.' },
  form_busy: {
    en: 'This form is receiving too many submissions right now.',
    sv: 'Formuläret tar emot väldigt många svar just nu. Försök igen om en stund.',
    nl: 'Dit formulier krijgt op dit moment heel veel inzendingen. Probeer het over een tijdje opnieuw.',
  },
  preview_refused: { en: 'This is a preview – nothing was sent.', sv: 'Det här är en förhandsvisning – inget skickades.', nl: 'Dit is een voorbeeld – er is niets verstuurd.' },
  preview_upgrade_required: {
    en: 'Your form was not sent. This is a preview. The website’s account needs to be upgraded before it can receive submissions.',
    sv: 'Formuläret har inte skickats. Det här är en förhandsvisning. Webbplatsens konto behöver uppgraderas för att kunna ta emot svar.',
    nl: 'Je formulier is niet verstuurd. Dit is een voorbeeld. Het account van de website moet worden geüpgraded voordat het inzendingen kan ontvangen.',
  },
  account_upgrade_required: {
    en: 'Your form was not sent. This website’s account needs to be upgraded before it can receive submissions. Please contact the website owner.',
    sv: 'Formuläret har inte skickats. Webbplatsens konto behöver uppgraderas för att kunna ta emot svar. Kontakta webbplatsens ägare.',
    nl: 'Je formulier is niet verstuurd. Het account van deze website moet worden geüpgraded voordat het inzendingen kan ontvangen. Neem contact op met de eigenaar van de website.',
  },
  missing_token: { en: 'token and data are required', sv: 'Formuläret saknar uppgifter. Ladda om sidan och försök igen.', nl: 'Het formulier mist gegevens. Laad de pagina opnieuw en probeer het nog een keer.' },
  not_configured: {
    en: 'Form signing is not configured on this server (FORMS_HMAC_SECRET missing).',
    sv: 'Formuläret kan inte ta emot svar just nu (FORMS_HMAC_SECRET saknas på servern).',
    nl: 'Het formulier kan op dit moment geen inzendingen ontvangen (FORMS_HMAC_SECRET ontbreekt op de server).',
  },
  invalid_token: { en: 'Invalid token', sv: 'Formuläret är inte längre giltigt. Ladda om sidan och försök igen.', nl: 'Het formulier is niet meer geldig. Laad de pagina opnieuw en probeer het nog een keer.' },
  form_not_found: { en: 'Form not found', sv: 'Formuläret finns inte.', nl: 'Dit formulier bestaat niet.' },
  no_steps: { en: 'This form has no steps configured.', sv: 'Formuläret har inga steg.', nl: 'Dit formulier heeft geen stappen.' },
  bad_state: { en: 'Session expired — reload the page.', sv: 'Sessionen har gått ut — ladda om sidan.', nl: 'De sessie is verlopen. Laad de pagina opnieuw.' },
  too_fast: { en: 'Slow down and try again.', sv: 'Vänta en stund och försök igen.', nl: 'Wacht even en probeer het opnieuw.' },
  spam_check_required: {
    en: 'Complete the check above the send button, then send again. If no check appears, reload the page.',
    sv: 'Slutför kontrollen ovanför skicka-knappen och skicka igen. Ladda om sidan om ingen kontroll visas.',
    nl: 'Rond de controle boven de verzendknop af en verstuur het formulier opnieuw. Laad de pagina opnieuw als je geen controle ziet.',
  },
  spam_check_failed: {
    en: 'We could not confirm that this was sent by a person. Try again.',
    sv: 'Vi kunde inte bekräfta att svaret skickades av en människa. Försök igen.',
    nl: 'We konden niet bevestigen dat dit door een mens is verstuurd. Probeer het opnieuw.',
  },
  step_submitted: {
    en: 'This step has already been submitted — reload the page.',
    sv: 'Det här steget är redan skickat — ladda om sidan.',
    nl: 'Deze stap is al verstuurd. Laad de pagina opnieuw.',
  },
  action_failed: {
    en: 'This submission could not be processed. Please try again.',
    sv: 'Det gick inte att ta emot svaret. Försök igen.',
    nl: 'Je inzending kon niet worden verwerkt. Probeer het opnieuw.',
  },
  site_moving: {
    en: 'This site is moving to a new owner right now. Please try again later.',
    sv: 'Webbplatsen flyttas till en ny ägare just nu. Försök igen senare.',
    nl: 'Deze website wordt op dit moment overgedragen aan een nieuwe eigenaar. Probeer het later opnieuw.',
  },
  site_moving_held: {
    en: 'Your answers were received. The site is moving to a new owner, and they are processed as soon as the move has finished.',
    sv: 'Dina svar har tagits emot. Webbplatsen flyttas till en ny ägare, och svaren behandlas så snart flytten är klar.',
    nl: 'Je antwoorden zijn ontvangen. De website wordt overgedragen aan een nieuwe eigenaar; ze worden verwerkt zodra de overdracht klaar is.',
  },
  service_unreachable: {
    en: 'Your message was not sent. The form could not reach the service that receives it. Check your internet connection, turn off any content blocker for this page and try again. What you typed is still here.',
    sv: 'Ditt meddelande har inte skickats. Formuläret kunde inte nå tjänsten som tar emot det. Kontrollera din internetanslutning, stäng av eventuell innehållsblockerare för den här sidan och försök igen. Det du har skrivit finns kvar.',
    nl: 'Je bericht is niet verstuurd. Het formulier kon de dienst die het ontvangt niet bereiken. Controleer je internetverbinding, zet een eventuele adblocker voor deze pagina uit en probeer het opnieuw. Wat je hebt ingevuld, staat er nog.',
  },
  service_slow: {
    en: 'The service that receives this form did not answer in time, so your message may not have been sent. Check your internet connection and try again. What you typed is still here.',
    sv: 'Tjänsten som tar emot formuläret svarade inte i tid, så ditt meddelande kanske inte har skickats. Kontrollera din internetanslutning och försök igen. Det du har skrivit finns kvar.',
    nl: 'De dienst die dit formulier ontvangt, reageerde niet op tijd. Je bericht is daardoor misschien niet verstuurd. Controleer je internetverbinding en probeer het opnieuw. Wat je hebt ingevuld, staat er nog.',
  },
  service_error: {
    en: 'Your message was not sent. The service that receives this form has a problem right now. Try again in a little while. What you typed is still here.',
    sv: 'Ditt meddelande har inte skickats. Tjänsten som tar emot formuläret har problem just nu. Försök igen om en stund. Det du har skrivit finns kvar.',
    nl: 'Je bericht is niet verstuurd. De dienst die dit formulier ontvangt, heeft op dit moment een storing. Probeer het over een tijdje opnieuw. Wat je hebt ingevuld, staat er nog.',
  },
  spam_check_unavailable: {
    en: 'The security check that protects this form could not be loaded or completed, so your message was not delivered in the usual way. It is held for review and may not be read. Check your internet connection, turn off any content blocker for this page, then reload the page and send it again, or contact us another way.',
    sv: 'Säkerhetskontrollen som skyddar formuläret kunde inte laddas eller slutföras, så ditt meddelande har inte levererats på vanligt sätt. Det ligger kvar för granskning och blir kanske inte läst. Kontrollera din internetanslutning, stäng av eventuell innehållsblockerare för den här sidan, ladda om sidan och skicka igen, eller kontakta oss på annat sätt.',
    nl: 'De beveiligingscontrole van dit formulier kon niet worden geladen of afgerond. Je bericht is daardoor niet op de gewone manier afgeleverd. Het wacht op beoordeling en wordt misschien niet gelezen. Controleer je internetverbinding, zet een eventuele adblocker voor deze pagina uit, laad de pagina opnieuw en verstuur het formulier nog een keer, of neem op een andere manier contact met ons op.',
  },
  spam_check_waiting: {
    en: 'Complete the security check below to send your message. It is sent as soon as the check is done.',
    sv: 'Slutför säkerhetskontrollen nedan för att skicka ditt meddelande. Det skickas så snart kontrollen är klar.',
    nl: 'Rond de beveiligingscontrole hieronder af om je bericht te versturen. Het wordt verstuurd zodra de controle klaar is.',
  },
  spam_check_running: {
    en: 'The security check is running. Your message is sent as soon as it is done.',
    sv: 'Säkerhetskontrollen körs. Ditt meddelande skickas så snart den är klar.',
    nl: 'De beveiligingscontrole is bezig. Je bericht wordt verstuurd zodra die klaar is.',
  },
  spam_check_not_sent: {
    en: 'Your message was not sent. The security check that protects this form could not be loaded or completed. Check your internet connection, turn off any content blocker for this page, then reload the page and try again, or contact us another way. What you typed is still here.',
    sv: 'Ditt meddelande har inte skickats. Säkerhetskontrollen som skyddar formuläret kunde inte laddas eller slutföras. Kontrollera din internetanslutning, stäng av eventuell innehållsblockerare för den här sidan, ladda om sidan och försök igen, eller kontakta oss på annat sätt. Det du har skrivit finns kvar.',
    nl: 'Je bericht is niet verstuurd. De beveiligingscontrole van dit formulier kon niet worden geladen of afgerond. Controleer je internetverbinding, zet een eventuele adblocker voor deze pagina uit, laad de pagina opnieuw en probeer het nog een keer, of neem op een andere manier contact met ons op. Wat je hebt ingevuld, staat er nog.',
  },
  sending: { en: 'Sending your message…', sv: 'Skickar ditt meddelande…', nl: 'Je bericht wordt verstuurd…' },
  failed: { en: 'Submission failed.', sv: 'Det gick inte att skicka.', nl: 'Versturen is niet gelukt.' },
  page_ok: { en: 'Sent', sv: 'Skickat', nl: 'Verstuurd' },
  page_error: { en: 'Not sent', sv: 'Inte skickat', nl: 'Niet verstuurd' },
};

/** A visitor-facing form text in the site's language (Swedish, Dutch or English). */
export function formMessage(key: FormMessageKey, lang: string | undefined): string {
  return FORM_MESSAGES[key][formLanguage(lang)];
}

/**
 * The texts a new form stores when it is created without its own: the submit
 * button and the message shown after a submission, in the site's language
 * (Swedish, Dutch, or English for every other language).
 */
export function defaultFormTexts(lang: string | undefined): { submit_text: string; success_message: string } {
  switch (formLanguage(lang)) {
    case 'sv': return { submit_text: 'Skicka', success_message: 'Tack! Vi har tagit emot ditt meddelande.' };
    case 'nl': return { submit_text: 'Versturen', success_message: 'Bedankt! We hebben je bericht ontvangen.' };
    default: return { submit_text: 'Submit', success_message: 'Thanks — your message has been received.' };
  }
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

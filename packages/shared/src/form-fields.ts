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

/** Default visitor-facing messages (sv + en); Form.fields error_messages override. */
export function defaultErrorMessage(code: FieldError['code'], label: string, lang: string): string {
  const sv = lang.startsWith('sv');
  switch (code) {
    case 'invalid_boolean': return sv ? `${label}: välj Ja, Nej eller lämna obesvarat` : `${label}: choose Yes, No or leave unanswered`;
    case 'required': return sv ? `${label} måste fyllas i` : `${label} is required`;
    case 'invalid_email': return sv ? `${label} ser inte ut som en giltig e-postadress` : `${label} doesn't look like a valid email address`;
    case 'pattern': return sv ? `${label} har fel format` : `${label} has the wrong format`;
    case 'min': return sv ? `${label} är för kort/lågt` : `${label} is too short/low`;
    case 'max': return sv ? `${label} är för långt/högt` : `${label} is too long/high`;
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
  | 'spam_check_required' | 'spam_check_failed' | 'site_moving' | 'site_moving_held';

const FORM_MESSAGES: Record<FormMessageKey, { en: string; sv: string }> = {
  submit: { en: 'Send', sv: 'Skicka' },
  continue: { en: 'Continue', sv: 'Fortsätt' },
  back: { en: 'Back', sv: 'Tillbaka' },
  progress: { en: 'Step {n} of {total}', sv: 'Steg {n} av {total}' },
  thanks: { en: 'Thanks!', sv: 'Tack!' },
  choose: { en: 'Choose…', sv: 'Välj…' },
  fail: { en: 'Something went wrong — please try again.', sv: 'Något gick fel — försök igen.' },
  preview_notice: { en: 'Preview – nothing is sent', sv: 'Förhandsvisning – inget skickas' },
  preview_redirect: { en: 'Preview – would redirect to', sv: 'Förhandsvisning – skulle skicka vidare till' },
  yes: { en: 'Yes', sv: 'Ja' },
  no: { en: 'No', sv: 'Nej' },
  clear_answer: { en: 'Clear answer', sv: 'Rensa svaret' },
  loading: {
    en: 'Wait for the form to load before submitting. If loading failed, reload this page.',
    sv: 'Vänta tills formuläret har laddats innan du skickar. Ladda om sidan om det inte laddas.',
  },
  link_expired: {
    en: 'This link is no longer valid. Please request a new one.',
    sv: 'Länken gäller inte längre. Be om en ny länk.',
  },
  retry_hour: { en: 'Try again in 1 hour.', sv: 'Försök igen om en timme.' },
  retry_hours: { en: 'Try again in {n} hours.', sv: 'Försök igen om {n} timmar.' },
  work_email: { en: 'Use a work email on {domains}.', sv: 'Använd en jobbadress på {domains}.' },
  work_email_limit: { en: 'Two links per profile in 24 hours.', sv: 'Högst två länkar per profil på 24 timmar.' },
  or: { en: ' or ', sv: ' eller ' },
  payload_too_large: { en: 'Payload too large', sv: 'Svaret är för stort för att skickas.' },
  rate_limited: { en: 'Too many submissions. Try again later.', sv: 'För många försök. Försök igen om en stund.' },
  form_busy: {
    en: 'This form is receiving too many submissions right now.',
    sv: 'Formuläret tar emot väldigt många svar just nu. Försök igen om en stund.',
  },
  preview_refused: { en: 'This is a preview – nothing was sent.', sv: 'Det här är en förhandsvisning – inget skickades.' },
  preview_upgrade_required: {
    en: 'Your form was not sent. This is a preview. The website’s account needs to be upgraded before it can receive submissions.',
    sv: 'Formuläret har inte skickats. Det här är en förhandsvisning. Webbplatsens konto behöver uppgraderas för att kunna ta emot svar.',
  },
  account_upgrade_required: {
    en: 'Your form was not sent. This website’s account needs to be upgraded before it can receive submissions. Please contact the website owner.',
    sv: 'Formuläret har inte skickats. Webbplatsens konto behöver uppgraderas för att kunna ta emot svar. Kontakta webbplatsens ägare.',
  },
  missing_token: { en: 'token and data are required', sv: 'Formuläret saknar uppgifter. Ladda om sidan och försök igen.' },
  not_configured: {
    en: 'Form signing is not configured on this server (FORMS_HMAC_SECRET missing).',
    sv: 'Formuläret kan inte ta emot svar just nu (FORMS_HMAC_SECRET saknas på servern).',
  },
  invalid_token: { en: 'Invalid token', sv: 'Formuläret är inte längre giltigt. Ladda om sidan och försök igen.' },
  form_not_found: { en: 'Form not found', sv: 'Formuläret finns inte.' },
  no_steps: { en: 'This form has no steps configured.', sv: 'Formuläret har inga steg.' },
  bad_state: { en: 'Session expired — reload the page.', sv: 'Sessionen har gått ut — ladda om sidan.' },
  too_fast: { en: 'Slow down and try again.', sv: 'Vänta en stund och försök igen.' },
  spam_check_required: {
    en: 'Complete the check above the send button, then send again. If no check appears, reload the page.',
    sv: 'Slutför kontrollen ovanför skicka-knappen och skicka igen. Ladda om sidan om ingen kontroll visas.',
  },
  spam_check_failed: {
    en: 'We could not confirm that this was sent by a person. Try again.',
    sv: 'Vi kunde inte bekräfta att svaret skickades av en människa. Försök igen.',
  },
  step_submitted: {
    en: 'This step has already been submitted — reload the page.',
    sv: 'Det här steget är redan skickat — ladda om sidan.',
  },
  action_failed: {
    en: 'This submission could not be processed. Please try again.',
    sv: 'Det gick inte att ta emot svaret. Försök igen.',
  },
  site_moving: {
    en: 'This site is moving to a new owner right now. Please try again later.',
    sv: 'Webbplatsen flyttas till en ny ägare just nu. Försök igen senare.',
  },
  site_moving_held: {
    en: 'Your answers were received. The site is moving to a new owner, and they are processed as soon as the move has finished.',
    sv: 'Dina svar har tagits emot. Webbplatsen flyttas till en ny ägare, och svaren behandlas så snart flytten är klar.',
  },
  failed: { en: 'Submission failed.', sv: 'Det gick inte att skicka.' },
  page_ok: { en: 'Sent', sv: 'Skickat' },
  page_error: { en: 'Not sent', sv: 'Inte skickat' },
};

/** A visitor-facing form text in the site's language (sv or en). */
export function formMessage(key: FormMessageKey, lang: string | undefined): string {
  const entry = FORM_MESSAGES[key];
  return (lang ?? '').toLowerCase().startsWith('sv') ? entry.sv : entry.en;
}

/**
 * The texts a new form stores when it is created without its own: the submit
 * button and the message shown after a submission, in the site's language
 * (Swedish for a language starting with "sv", English otherwise).
 */
export function defaultFormTexts(lang: string | undefined): { submit_text: string; success_message: string } {
  return (lang ?? '').toLowerCase().startsWith('sv')
    ? { submit_text: 'Skicka', success_message: 'Tack! Vi har tagit emot ditt meddelande.' }
    : { submit_text: 'Submit', success_message: 'Thanks — your message has been received.' };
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

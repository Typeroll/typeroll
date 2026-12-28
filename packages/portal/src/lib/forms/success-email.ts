// The form editor's check that a success message does not promise an email
// the form never sends (F062), and the texts of a new email to the visitor in
// the site's language. Imports no server code, so the editor can import it.

import { formLanguage } from '@typeroll/shared';
import { hasSubmittedRecipient } from '../email/submitted-recipient';

/** Words that promise an email: email, e-mail, mail, inbox, and Swedish e-post, epost, mejl, inkorg. */
const EMAIL_WORD = /(^|[^\p{L}])(e-?mail|e-?post|mejl|mail|inbox|inkorg)/iu;

/** True when a success message mentions an email, such as "We confirm your booking by email". */
export function promisesEmail(message: string | undefined): boolean {
  return EMAIL_WORD.test(message ?? '');
}

interface ActionLike { type: string; config: Record<string, unknown>; trigger?: string }

/** True when an email action goes to an address the visitor typed (`{{email}}`) after the form is completed. */
export function emailsVisitor(actions: readonly ActionLike[]): boolean {
  return actions.some((action) => action.type === 'email' && action.trigger !== 'partial_abandoned' && hasSubmittedRecipient(action.config));
}

/**
 * The warning for a success message that promises an email the form does not
 * send, or null. A form that redirects shows no success message, so it gets none.
 */
export function successEmailWarning(form: { success_message?: string; success_redirect_url?: string; actions: readonly ActionLike[] }): string | null {
  if (form.success_redirect_url?.trim() || !promisesEmail(form.success_message) || emailsVisitor(form.actions)) return null;
  return 'The success message mentions an email, but this form sends no email to the visitor. Add an email to the visitor under Actions, or change the message.';
}

/** Subject and body of a new email to the visitor, in the site's form language (English for a language without form texts). */
export function visitorEmailDefaults(lang: string | undefined): { subject: string; body: string } {
  switch (formLanguage(lang)) {
    case 'sv': return { subject: 'Tack för ditt meddelande', body: '<p>Tack! Vi har tagit emot ditt meddelande och hör av oss.</p>' };
    case 'nl': return { subject: 'Bedankt voor je bericht', body: '<p>Bedankt! We hebben je bericht ontvangen en nemen contact met je op.</p>' };
    case 'de': return { subject: 'Vielen Dank für Ihre Nachricht', body: '<p>Vielen Dank! Wir haben Ihre Nachricht erhalten und melden uns bei Ihnen.</p>' };
    case 'fr': return { subject: 'Merci pour votre message', body: '<p>Merci\u00a0! Nous avons bien reçu votre message et nous vous répondrons.</p>' };
    case 'es': return { subject: 'Gracias por su mensaje', body: '<p>¡Gracias! Hemos recibido su mensaje y nos pondremos en contacto con usted.</p>' };
    default: return { subject: 'Thanks for your message', body: '<p>Thanks — we received your message and will be in touch.</p>' };
  }
}

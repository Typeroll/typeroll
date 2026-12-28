import { createHash } from 'node:crypto';
import { getStore } from '../datastore';
import type { MailScope } from './delivery';
import { formLanguage, paths, type FormLanguage } from '@typeroll/shared';
import { queueOptoutPath } from './optouts';
import { BodyTooLargeError, parseFormBody, readBoundedBody } from '../forms/request-body';

interface UnsubscribeTexts { title: string; ask_heading: string; ask_text: string; confirm: string; done_heading: string; done_text: string }

/** What the recipient reads, in the Site's form language. Refusals before the Site is known stay English. */
const UNSUBSCRIBE_TEXTS: Record<FormLanguage, UnsubscribeTexts> = {
  en: {
    title: 'Unsubscribe', ask_heading: 'Unsubscribe from these emails',
    ask_text: 'This stops future emails in this category. It does not stop edit links you request yourself.',
    confirm: 'Confirm unsubscribe', done_heading: 'You are unsubscribed',
    done_text: 'You will not receive more emails in this category. Edit links you request yourself are unaffected.',
  },
  sv: {
    title: 'Avregistrering', ask_heading: 'Avregistrera dig från de här utskicken',
    ask_text: 'Det stoppar kommande e-post i den här kategorin. Redigeringslänkar som du själv ber om skickas ändå.',
    confirm: 'Bekräfta avregistreringen', done_heading: 'Du är avregistrerad',
    done_text: 'Du får ingen mer e-post i den här kategorin. Redigeringslänkar som du själv ber om påverkas inte.',
  },
  nl: {
    title: 'Uitschrijven', ask_heading: 'Uitschrijven voor deze e-mails',
    ask_text: 'Hiermee stoppen toekomstige e-mails in deze categorie. Bewerkingslinks die je zelf aanvraagt, ontvang je nog wel.',
    confirm: 'Uitschrijving bevestigen', done_heading: 'Je bent uitgeschreven',
    done_text: 'Je ontvangt geen e-mails meer in deze categorie. Bewerkingslinks die je zelf aanvraagt, blijven werken.',
  },
  de: {
    title: 'E-Mails abbestellen', ask_heading: 'Diese E-Mails abbestellen',
    ask_text: 'Damit erhalten Sie künftig keine E-Mails dieser Kategorie mehr. Bearbeitungslinks, die Sie selbst anfordern, erhalten Sie weiterhin.',
    confirm: 'Abbestellung bestätigen', done_heading: 'Die E-Mails sind abbestellt',
    done_text: 'Sie erhalten keine weiteren E-Mails dieser Kategorie. Bearbeitungslinks, die Sie selbst anfordern, sind davon nicht betroffen.',
  },
  fr: {
    title: 'Désabonnement', ask_heading: 'Se désabonner de ces e-mails',
    ask_text: 'Vous ne recevrez plus les prochains e-mails de cette catégorie. Les liens de modification que vous demandez vous-même vous seront toujours envoyés.',
    confirm: 'Confirmer le désabonnement', done_heading: 'Votre désabonnement est confirmé',
    done_text: 'Vous ne recevrez plus d’e-mails de cette catégorie. Les liens de modification que vous demandez vous-même ne sont pas concernés.',
  },
  es: {
    title: 'Cancelar la suscripción', ask_heading: 'Cancelar la suscripción a estos correos electrónicos',
    ask_text: 'Así dejará de recibir los correos electrónicos de esta categoría. Los enlaces de edición solicitados por usted se seguirán enviando.',
    confirm: 'Confirmar la cancelación', done_heading: 'Suscripción cancelada',
    done_text: 'No recibirá más correos electrónicos de esta categoría. Los enlaces de edición solicitados por usted no se ven afectados.',
  },
};

/** The Site's language as the forms service reads it: its settings, else the Site itself, else English. */
async function unsubscribeLanguage(orgId: string, siteId: string, site: { language?: unknown }): Promise<FormLanguage> {
  let language: unknown;
  try { language = (await getStore().getDoc<{ language?: unknown }>(paths.settings(orgId, siteId)))?.language; } catch { /* the Site's own language */ }
  if (typeof language !== 'string' || !language) language = site.language;
  return formLanguage(typeof language === 'string' ? language : undefined);
}

export async function emailQueueUnsubscribe(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!['GET', 'POST'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
  let token: FormDataEntryValue | null;
  try {
    token = request.method === 'GET' ? url.searchParams.get('t') : (await parseFormBody(await readBoundedBody(request, 4096), request.headers.get('content-type') ?? ''))?.get('t') ?? null;
  } catch (error) {
    return new Response('This request could not be read.', { status: error instanceof BodyTooLargeError ? 413 : 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const record = typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)
    ? await getStore().getDoc<MailScope & { group: string; recipient_digest: string }>(`mail_queue_unsubscribe/${createHash('sha256').update(token).digest('hex')}`) : null;
  if (!record) return new Response('This unsubscribe link is not available.', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const site = await getStore().getDoc<{ language?: unknown }>(paths.site(record.orgId, record.siteId));
  if (!site) return new Response('This site is no longer available.', { status: 410, headers: { 'Cache-Control': 'no-store' } });
  const confirmed = request.method === 'POST';
  if (confirmed) await getStore().createDocIfMissing(queueOptoutPath(record, record.recipient_digest), { installation_id: record.installationId, group: record.group, created_at: Date.now() });
  // Link scanners get a confirmation, never a state change. No mailbox or
  // private edit token is disclosed; this opt-out affects only this group.
  const language = await unsubscribeLanguage(record.orgId, record.siteId, site);
  const texts = UNSUBSCRIBE_TEXTS[language];
  const content = confirmed ? `<h1>${texts.done_heading}</h1><p>${texts.done_text}</p>`
    : `<h1>${texts.ask_heading}</h1><p>${texts.ask_text}</p><form method="post"><input type="hidden" name="t" value="${token}"><button type="submit">${texts.confirm}</button></form>`;
  return new Response(`<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${texts.title}</title><body><main>${content}</main></body></html>`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" },
  });
}

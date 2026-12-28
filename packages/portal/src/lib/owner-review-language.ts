// The owner review, in a language: the mail to the reviewer and the private
// review page (pages/review/owner-changes.astro). Both are read by a person
// outside the portal, about one Site, so they are written in the reviewer's
// own choice when they have an account, else in the Site's language
// (lib/mail-language.ts). The page starts in the browser's language and takes
// the Site's once the link has proved itself: the Site is not named before.
import { INTERFACE_LANGUAGES, type InterfaceLanguage } from '@typeroll/shared';
import { translator } from '../i18n';
import type { AnswerWords, ReviewMailWords, ReviewOutcomeWords } from './owner-review-message';

const STATUSES = ['pending', 'approved', 'rejected', 'revoked'] as const;

function answerWords(language: InterfaceLanguage): AnswerWords {
  const t = translator(language);
  return { unanswered: t('system.review.answer.unanswered'), yes: t('system.review.answer.yes'), no: t('system.review.answer.no'), blank: t('system.review.answer.blank'),
    see_review: t('system.review.answer.see_review'), none: t('system.review.answer.none'), none_specified: t('system.review.answer.none_specified') };
}

/** The words of the mail to the reviewer. */
export function reviewMailWords(language: InterfaceLanguage): ReviewMailWords {
  const t = translator(language);
  return { subject: t('system.review.mail.subject'), intro: t('system.review.mail.intro'), before: t('system.review.mail.before'), proposed: t('system.review.mail.proposed'),
    action: t('system.review.mail.action'), outro: t('system.review.mail.outro'), shortened: t('system.review.mail.shortened'), continued: t('system.review.mail.continued'),
    answer: answerWords(language) };
}

/** When the link expires, as the mail says it: English keeps the form it always had. */
export function reviewExpiry(language: InterfaceLanguage, expiresAt: number): string {
  if (language === 'en') return new Date(expiresAt).toUTCString();
  return `${new Intl.DateTimeFormat(language, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(expiresAt))} UTC`;
}

/** Everything the review page says, in one language. */
export interface ReviewPageWords {
  title: string; heading: string; loading: string; heading_for: string; pending: string; status: string; previous: string; proposed: string;
  approve: string; reject: string; note: string; failed: string; unavailable: string;
  control: { clear: string; remove_item: string; add_item: string };
  answer: AnswerWords; outcome: ReviewOutcomeWords;
}

export function reviewPageWords(language: InterfaceLanguage): ReviewPageWords {
  const t = translator(language);
  const page = (name: 'title' | 'heading' | 'loading' | 'heading_for' | 'pending' | 'status' | 'previous' | 'proposed' | 'approve' | 'reject' | 'note' | 'failed' | 'unavailable') => t(`system.review.page.${name}`);
  return {
    title: page('title'), heading: page('heading'), loading: page('loading'), heading_for: page('heading_for'), pending: page('pending'), status: page('status'),
    previous: page('previous'), proposed: page('proposed'), approve: page('approve'), reject: page('reject'), note: page('note'), failed: page('failed'), unavailable: page('unavailable'),
    control: { clear: t('system.review.control.clear'), remove_item: t('system.review.control.remove_item'), add_item: t('system.review.control.add_item') },
    answer: answerWords(language),
    outcome: { approved: t('system.review.outcome.approved'), approved_edited: t('system.review.outcome.approved_edited'), rejected: t('system.review.outcome.rejected'),
      other: t('system.review.outcome.other'), status: Object.fromEntries(STATUSES.map(status => [status, t(`system.review.status.${status}`)])) },
  };
}

/** The page's words in every language: the page chooses among them once it knows the Site's. */
export function reviewPageWordsByLanguage(): Record<InterfaceLanguage, ReviewPageWords> {
  return Object.fromEntries(INTERFACE_LANGUAGES.map(language => [language, reviewPageWords(language)])) as Record<InterfaceLanguage, ReviewPageWords>;
}

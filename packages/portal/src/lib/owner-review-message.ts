/** Plain-text review summary; the private review page contains the complete values. */

/**
 * An answer as a reviewer reads it, not as it is stored.
 *
 * Answers to multi-option questions are objects of booleans, and rendering
 * them with JSON.stringify asked a reviewer to parse `{ "training": true }` to
 * learn that a company offers training. The mail is read first and often on a
 * phone, and may be all someone reads before deciding whether to open the
 * link, so it is the worst place to show storage shape.
 */
export function displayAnswer(value: unknown, depth = 0, words: AnswerWords = ANSWER_WORDS): string {
  if (value == null) return words.unanswered;
  if (value === true) return words.yes;
  if (value === false) return words.no;
  if (typeof value === 'string') return value || words.blank;
  if (typeof value === 'number') return String(value);
  // Deeper than a reviewer can read as prose. The review page holds the rest.
  if (depth > 2) return words.see_review;
  const indent = '  '.repeat(depth + 1);
  if (Array.isArray(value))
    return value.length ? value.map(item => `\n${indent}- ${displayAnswer(item, depth + 1, words)}`).join('') : words.none;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    // A company asserting no facts, which is different from being unanswered.
    if (!entries.length) return words.none_specified;
    return entries
      .map(([key, nested]) => `\n${indent}${humanize(key)}: ${displayAnswer(nested, depth + 1, words)}`)
      .join('');
  }
  return String(value);
}

/**
 * The words of an answer, of the mail and of a decision's outcome. English is
 * the default; the reviewer's language comes from the portal's catalogs
 * (lib/owner-review-language.ts), passed in because the review page's script
 * imports this file and must not carry the catalogs.
 */
export interface AnswerWords { unanswered: string; yes: string; no: string; blank: string; see_review: string; none: string; none_specified: string }
export const ANSWER_WORDS: AnswerWords = { unanswered: 'Unanswered', yes: 'Yes', no: 'No', blank: 'Blank', see_review: '[see review]', none: 'None', none_specified: 'None specified' };

export interface ReviewMailWords { subject: string; intro: string; before: string; proposed: string; action: string; outro: string; shortened: string; continued: string; answer: AnswerWords }
export const REVIEW_MAIL_WORDS: ReviewMailWords = {
  subject: 'Profile changes awaiting review', intro: 'A verified owner submitted these changes. Nothing has been published.', before: 'Before', proposed: 'Proposed',
  action: 'Review, edit or reject:', outro: 'Opening the link does not approve changes. The link expires {date}.',
  shortened: '[Summary shortened. Open the private review for all changes.]', continued: '… [continued in review]', answer: ANSWER_WORDS,
};

export interface ReviewOutcomeWords { approved: string; approved_edited: string; rejected: string; other: string; status: Record<string, string> }
export const REVIEW_OUTCOME_WORDS: ReviewOutcomeWords = {
  approved: 'Approved. The profile now shows these changes, and nothing has been published — publishing is a separate action.',
  approved_edited: 'Approved with your edits. The profile now shows these changes, and nothing has been published — publishing is a separate action.',
  rejected: 'Rejected. The proposed changes were discarded and nothing has been published.',
  other: 'This proposal is {status}. Nothing has been published.', status: {},
};

/** Option ids are snake_case; a reviewer should not have to read them that way. */
function humanize(key: string): string {
  const words = key.replace(/[_-]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

export function ownerReviewMessage(input: { title: string; before: Record<string, unknown>; changes: Record<string, unknown>;
  labels: Record<string, string>; url: string; expiresAt: number; words?: ReviewMailWords; expires?: string }) {
  const words = input.words ?? REVIEW_MAIL_WORDS;
  const shorten = (value: string) => value.length > 2000 ? `${value.slice(0, 2000)}${words.continued}` : value;
  // A multi-line answer sits under its own heading, so it indents one level
  // further than the `Before:`/`Proposed:` label it belongs to. Without this
  // the nested lines align with the labels and read as siblings of them.
  const field = (label: string, value: unknown) => {
    const rendered = shorten(displayAnswer(value, 0, words.answer)).replace(/\n/g, '\n  ');
    return `  ${label}:${rendered.startsWith('\n') ? '' : ' '}${rendered}`;
  };
  const summary = Object.entries(input.changes)
    .map(([name, value]) => `${input.labels[name] || name}:\n${field(words.before, input.before[name])}\n${field(words.proposed, value)}`)
    .join('\n\n');
  const bounded = summary.length > 16000 ? `${summary.slice(0, 16000)}\n${words.shortened}` : summary;
  return { subject: words.subject,
    text: `${input.title}\n\n${words.intro}\n\n${bounded}\n\n${words.action}\n${input.url}\n\n${words.outro.replace('{date}', () => input.expires ?? new Date(input.expiresAt).toUTCString())}` };
}

/**
 * What a reviewer is told once their decision is recorded.
 *
 * Says what happened rather than that something happened: approving is
 * irreversible from the reviewer's side, and their live question at that
 * moment is whether it made the profile public. The review page answers that
 * before they act, so it should not go quiet on it afterwards.
 */
export function reviewOutcomeMessage(status: string, adjustments = 0, words: ReviewOutcomeWords = REVIEW_OUTCOME_WORDS): string {
  if (status === 'approved') return adjustments ? words.approved_edited : words.approved;
  if (status === 'rejected') return words.rejected;
  return words.other.replace('{status}', () => words.status[status] ?? status);
}

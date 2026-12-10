import { describe, expect, it } from 'vitest';
import {
  SPAM_FLAG_SCORE, cleanHiddenAnswer, contentSpamSignals, honeypotFieldName, honeypotFilled, rawAnswerError, scoreSubmission,
} from '../form-spam.js';
import type { FormField } from '../types.js';

const fields: FormField[] = [
  { name: 'name', type: 'text', label: 'Name' },
  { name: 'email', type: 'email', label: 'Email' },
  { name: 'phone', type: 'tel', label: 'Phone' },
  { name: 'message', type: 'textarea', label: 'Message' },
] as FormField[];

describe('raw values', () => {
  it('refuses line breaks and control characters in one-line fields, which no browser input sends', () => {
    expect(rawAnswerError({ type: 'email' }, 'a@b.se\r\nBcc: c@d.se')).toBe('invalid_email');
    expect(rawAnswerError({ type: 'text' }, 'Ada\n')).toBe('pattern');
    expect(rawAnswerError({ type: 'tel' }, '070\t123')).toBe('pattern');
    expect(rawAnswerError({ type: 'text' }, ['ok', 'bad\u0000'])).toBe('pattern');
    expect(rawAnswerError({ type: 'text' }, 'Åsa Öberg – “quoted”')).toBeNull();
    expect(rawAnswerError({ type: 'email' }, '  a@b.se ')).toBeNull();
  });

  it('allows tabs and line breaks in a multi-line answer only, and leaves hidden fields to cleaning', () => {
    expect(rawAnswerError({ type: 'textarea' }, 'Hej\r\n\tVänliga hälsningar')).toBeNull();
    expect(rawAnswerError({ type: 'textarea' }, 'Hej\u0007')).toBe('pattern');
    expect(rawAnswerError({ type: 'hidden' }, 'x\ny')).toBeNull();
    expect(cleanHiddenAnswer('news\r\nletter\u0000')).toBe('newsletter');
    expect(cleanHiddenAnswer(['a\n', 1])).toEqual(['a', 1]);
    expect(cleanHiddenAnswer(5)).toBe(5);
  });
});

describe('honeypot', () => {
  it('picks a plausible name that is not one of the form’s fields', () => {
    expect(honeypotFieldName(['name', 'email'])).toBe('website');
    expect(honeypotFieldName(['website'])).toBe('homepage');
    expect(honeypotFieldName(['website', 'homepage', 'url2'])).toBe('_hp');
  });

  it('counts a filled honeypot, but not a real field with the same name', () => {
    expect(honeypotFilled({ website: 'http://spam.test' }, ['name'])).toBe(true);
    expect(honeypotFilled({ website: 'https://my.site' }, ['name', 'website'])).toBe(false);
    expect(honeypotFilled({ _hp: 'x' }, ['name'])).toBe(true);
    expect(honeypotFilled({ website: '  ' }, ['name'])).toBe(false);
  });
});

describe('scoring', () => {
  const score = (data: Record<string, unknown>, extra: Partial<Parameters<typeof scoreSubmission>[0]> = {}) =>
    scoreSubmission({ fields, data, siteLanguage: 'sv', ...extra });

  it('delivers ordinary enquiries, also with one link or a price question with details', () => {
    for (const message of [
      'Hej! Vi vill ha en offert på flytt av 3 rum och kök den 12 maj. Se https://example.se/planritning',
      'Vad är priset för en städning av 80 kvm?',
      'Hej, jag undrar över era priser för ett företagsevent med 40 personer.',
      'Can you send me your prices?',
    ]) {
      const verdict = score({ name: 'Ada Lovelace', email: 'ada@example.se', message });
      expect(verdict.flagged, message).toBe(false);
    }
  });

  it('flags the recurring templates and link spam with the reasons', () => {
    const price = score({ name: 'RobertGow', email: 'x@y.ru', message: 'Hallo, ich wollte Ihren Preis wissen.' }, { protocol: ['unscripted_post'] });
    expect(price).toMatchObject({ flagged: true, reasons: expect.arrayContaining(['unscripted_post', 'price_template']) });
    // Links alone stay in the inbox; links posted without the page's runtime do not.
    const linkMessage = { name: 'Bob', email: 'b@c.de', message: 'Visit http://a.test and http://b.test and www.c-test.com today' };
    expect(score(linkMessage)).toMatchObject({ flagged: false, reasons: ['links'] });
    expect(score(linkMessage, { protocol: ['unscripted_post'] }).flagged).toBe(true);
    const markup = score({ name: 'Bob', email: 'b@c.de', message: '<a href="http://a.test">cheap</a>' });
    expect(markup.reasons).toContain('link_markup');
    expect(markup.flagged).toBe(true);
    const crypto = score({ name: 'Bob', email: 'b@c.de', message: 'Claim your prize: bitcoin airdrop now' });
    expect(crypto.flagged).toBe(true);
    const nameLink = score({ name: 'http://spam.test', email: 'b@c.de', message: 'hi' });
    expect(nameLink.reasons).toContain('link_in_field');
  });

  it('notices text in another script than the site’s, but not on a site in that script', () => {
    const message = 'Здравствуйте, хотел узнать вашу цену на продвижение сайта';
    expect(contentSpamSignals(fields, { name: 'Иван', message }, 'sv')).toContain('script_mismatch');
    expect(contentSpamSignals(fields, { name: 'Иван', message }, 'ru')).not.toContain('script_mismatch');
  });

  it('flags on protocol signals alone, also with the content filter off', () => {
    for (const reason of ['honeypot', 'no_ticket', 'turnstile_missing'] as const) {
      const verdict = score({ name: 'Ada', email: 'ada@example.se', message: 'Hej' }, { protocol: [reason], contentFilter: false });
      expect(verdict.score).toBeGreaterThanOrEqual(SPAM_FLAG_SCORE);
      expect(verdict.reasons).toEqual([reason]);
    }
    const off = score({ name: 'Bob', email: 'b@c.de', message: 'bitcoin casino http://a.test http://b.test http://c.test' }, { contentFilter: false });
    expect(off).toEqual({ score: 0, reasons: [], flagged: false });
    // A post without the runtime is a weak signal only.
    expect(score({ name: 'Ada', email: 'ada@example.se', message: 'Hej, ring mig gärna.' }, { protocol: ['unscripted_post'] }).flagged).toBe(false);
  });
});

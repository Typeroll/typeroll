import { describe, expect, it } from 'vitest';
import {
  compileBoundedRegex,
  MAX_REGEX_PATTERN_LENGTH,
  MAX_REGEX_TEXT_LENGTH,
  RegexScanBudget,
  REGEX_TIME_BUDGET_MS,
} from '../../lib/regex-safety';

describe('compileBoundedRegex', () => {
  it.each([
    'foo\\d+',
    '\\d{3}-\\d{3}',
    'kontakta\\s+oss',
    '<h1[^>]*>.*?</h1>',
    'https?://[^\\s"]+',
    '\\s*\\w+',
    '\\d+\\s+\\d+',
    '(?:\\d{3}-)+\\d{4}',
    '(?:https?://)?example\\.com',
    '(foo|bar)baz',
    '^\\s*$',
    'a{2,5}b',
    '(?<year>\\d{4})-\\d{2}',
    '(?<=price: )\\d+',
    '\\bcalendly\\b',
    '[a-z]+-[0-9]+',
    'x{1',
  ])('accepts %s', (pattern) => {
    expect(compileBoundedRegex(pattern, 'gi')).toBeInstanceOf(RegExp);
  });

  it.each([
    '(a+)+$',
    '(a*)*b',
    '(a|a)*b',
    '(?:a|ab)+c',
    '(\\w+\\s?)+$',
    '.*a.*a.*b',
    '.*.*z',
    'a*a*b',
    '\\d+\\d+x',
    '\\d+\\s*\\d+x',
    '\\d+5\\d+x',
    'a?a?a?a?a?aaaaa',
    '[a-m]+[k-z]+!',
    '(?:a+)?a+b',
    '(?=.*x)a',
    '(?:x)?*',
    '(a)\\1',
    '(?<n>a)\\k<n>',
    'a{1001}',
    '(?:a{2}b+){3}',
  ])('rejects %s', (pattern) => {
    expect(() => compileBoundedRegex(pattern, 'gi')).toThrow(/Unsupported regex|Invalid regex/);
  });

  it('rejects patterns over the length cap', () => {
    expect(() => compileBoundedRegex('a'.repeat(MAX_REGEX_PATTERN_LENGTH + 1), 'i'))
      .toThrow(`limited to ${MAX_REGEX_PATTERN_LENGTH} characters`);
    expect(compileBoundedRegex('a'.repeat(MAX_REGEX_PATTERN_LENGTH), 'i')).toBeInstanceOf(RegExp);
  });

  it('reports syntax errors as invalid regex', () => {
    expect(() => compileBoundedRegex('(unclosed', 'i')).toThrow(/^Invalid regex:/);
  });

  it('keeps accepted patterns fast on adversarial text', () => {
    const text = 'a'.repeat(MAX_REGEX_TEXT_LENGTH);
    for (const pattern of ['a+b', '[a-z]+-[0-9]+', '(?:aa)+b']) {
      const re = compileBoundedRegex(pattern, 'i');
      const started = Date.now();
      re.exec(text);
      expect(Date.now() - started).toBeLessThan(REGEX_TIME_BUDGET_MS);
    }
  });
});

describe('RegexScanBudget', () => {
  it('refuses text values over the per-value limit', () => {
    const budget = new RegexScanBudget();
    expect(() => budget.charge('x'.repeat(MAX_REGEX_TEXT_LENGTH + 1), 'page p html_content'))
      .toThrow('page p html_content');
  });

  it('refuses work after the time budget', () => {
    let now = 0;
    const budget = new RegexScanBudget(() => now);
    budget.charge('abc', 'a');
    now = REGEX_TIME_BUDGET_MS + 1;
    expect(() => budget.charge('abc', 'b')).toThrow(`exceeded ${REGEX_TIME_BUDGET_MS} ms`);
  });

  it('refuses after the total character budget', () => {
    const budget = new RegexScanBudget(() => 0);
    const chunk = 'x'.repeat(MAX_REGEX_TEXT_LENGTH);
    expect(() => {
      for (let i = 0; i < 1_000; i++) budget.charge(chunk, `value ${i}`);
    }).toThrow('characters per request');
  });
});

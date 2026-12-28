// What the client's own checks find, in the person's interface language: the shared CSS check and the shared
// record check write English, and the editor and the record form say a recognised problem from their own small
// tables (i18n/shared/css.ts, records.ts). English, and a problem no table knows, is word for word what it was.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { checkCustomCss, CUSTOM_CSS_MAX_LENGTH, INTERFACE_LANGUAGES, type SiteRecordTypeDefinition } from '@typeroll/shared';
import { labelsFor, PORTAL_CATALOGS } from '../../i18n';
import { knownMessages, patternOf, valuesOf } from '../../i18n/message-patterns';
import { CSS_ENGLISH } from '../../i18n/shared/css';
import { RECORDS_ENGLISH } from '../../i18n/shared/records';
import CustomCssEditor from '../../components/CustomCssEditor';
import { errorsByField, formErrors, recordRequest, recordWords } from '../../components/site-records-model';
import { localizedMessage } from '../../lib/api-language';

afterEach(() => { vi.unstubAllGlobals(); });

const sv = recordWords(labelsFor('sv', 'content.shared.records.'));

describe('reading a text as one of a table’s messages', () => {
  const say = knownMessages({ fixed: 'Is required.', most: 'Must be at most {max}.', length: 'Must be at most {max} characters (it has {count}).' });
  const keyed = (key: string, values?: Readonly<Record<string, string | number>>) => `${key}${values ? ` ${JSON.stringify(values)}` : ''}`;

  it('finds the exact text, then the most specific pattern, and leaves any other text alone', () => {
    expect(say('Is required.', keyed)).toBe('fixed');
    expect(say('Must be at most 5.', keyed)).toBe('most {"max":"5"}');
    expect(say('Must be at most 200 characters (it has 250).', keyed)).toBe('length {"max":"200","count":"250"}');
    expect(say('Must be at most .', keyed)).toBe('Must be at most .');
    expect(say('is required', keyed)).toBe('is required');
  });

  it('is the matching the API answers use', () => {
    const pattern = patternOf('k', '"{slice}" is outside any rule. Put declarations inside a selector\'s { }.')!;
    expect(pattern.names).toEqual(['slice']);
    expect(valuesOf(pattern, '"color: red" is outside any rule. Put declarations inside a selector\'s { }.')).toEqual(['color: red']);
    expect(patternOf('k', 'No placeholders here.')).toBeNull();
    expect(patternOf('k', '{a}{b} cannot be told apart from {c}')).toBeNull();
    // The server says the same sentence from the system catalog.
    expect(localizedMessage('sv', 'A comment is not closed with */.')).toBe(PORTAL_CATALOGS.sv['system.message.text.a_comment_is_not_closed_with']);
  });
});

describe('the CSS editor', () => {
  const problemKeys = Object.keys(CSS_ENGLISH).filter(key => key.startsWith('content.shared.css.problem.'));
  const labels = labelsFor('sv', 'content.shared.css.');
  const broken = ['a { color: red', '/* open', 'color: red;', '.x { } }', '@import url(x.css);', '.block-hero { }', 'a { b: expression(1) }', 'a { b: "open\n }', '{ }', 'x'.repeat(CUSTOM_CSS_MAX_LENGTH + 1)];

  it('has a message for every problem the shared check writes, in every language', () => {
    expect(problemKeys.length).toBeGreaterThanOrEqual(14);
    for (const key of problemKeys) for (const language of INTERFACE_LANGUAGES) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    const say = knownMessages(Object.fromEntries(problemKeys.map(key => [key, CSS_ENGLISH[key as keyof typeof CSS_ENGLISH]])));
    const seen = new Set<string>();
    for (const css of broken) for (const problem of checkCustomCss(css)) {
      const key = say(problem.message, found => found);
      expect(key, problem.message).toMatch(/^content\.shared\.css\.problem\./);
      seen.add(key);
      // English reads exactly as the check wrote it.
      expect(say(problem.message, (found, values) => Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replace(`{${name}}`, String(value)), CSS_ENGLISH[found as keyof typeof CSS_ENGLISH]))).toBe(problem.message);
    }
    expect(seen.size).toBeGreaterThanOrEqual(9);
  });

  it('says a problem in Swedish, and in English as before', () => {
    const editor = (given?: typeof labels) => renderToStaticMarkup(createElement(CustomCssEditor, { label: 'CSS', value: 'color: red;\n/* open', labels: given, extraProblems: [{ severity: 'error', message: 'Från servern.' }] }));
    const english = editor(), swedish = editor(labels);
    expect(english).toContain('A comment is not closed with */.');
    expect(english).toContain('&quot;color: red&quot; is outside any rule.');
    expect(swedish).toContain(PORTAL_CATALOGS.sv['content.shared.css.problem.comment_open']);
    expect(swedish).not.toContain('A comment is not closed');
    expect(swedish).not.toContain('is outside any rule');
    expect(swedish).toContain('&quot;color: red&quot;');
    // A problem found elsewhere is shown as it came.
    expect(swedish).toContain('Från servern.');
  });
});

describe('the record form', () => {
  const definition = {
    type: 'note', label: 'Note', max_chars: 50,
    schema: { type: 'object', required: ['title'], properties: { title: { type: 'string', maxLength: 5 }, count: { type: 'integer', minimum: 2 }, when: { type: 'string', format: 'date' } } },
  } as unknown as SiteRecordTypeDefinition;

  it('says what is wrong with a field in Swedish, and in English as before', () => {
    const data = { title: 'Too long a title', count: 1, when: 'tomorrow' };
    expect(formErrors(definition, data)).toEqual({ title: 'Must be at most 5 characters (it has 16).', count: 'Must be at least 2.', when: 'Must be a date, YYYY-MM-DD.' });
    expect(formErrors(definition, data, {}, sv)).toEqual({
      title: sv('content.shared.records.problem.max_length', { max: 5, count: 16 }),
      count: sv('content.shared.records.problem.minimum', { min: 2 }),
      when: sv('content.shared.records.problem.date'),
    });
    expect(formErrors(definition, {}, {}, sv)).toEqual({ title: PORTAL_CATALOGS.sv['content.shared.records.problem.required'] });
    expect(formErrors(definition, {}, {}, sv).title).not.toBe('Is required.');
    // Two problems of one field stay two sentences; a problem the table does not know stays as written.
    expect(errorsByField([{ path: 'title', message: 'is required' }, { path: 'title.x', message: 'is odd' }], sv).title).toBe(`${sv('content.shared.records.problem.required')} Is odd.`);
  });

  it('knows every sentence the shared check can write for a simple field', () => {
    const fragments = ['is required', 'must be a string', 'must be one of a, b', 'must be an ISO 8601 date and time', 'must be an http or https URL', 'must be an id', 'must be an integer', 'must be a number',
      'must be at most 9', 'must be true or false', 'must be a list', 'must have at most 3 items', 'must be an object', 'is set by the server', 'is not a field of this type (fields: a, b)',
      'is 70000 bytes as JSON; a record holds at most 65536', 'is missing the heading "## Goal"', 'has the heading "## Goal" 2 times', 'has the heading "## Other", which is not one of "Goal", "Scope"',
      'may not contain level-2 headings (##); use ### for subheadings'];
    for (const message of fragments) {
      const english = errorsByField([{ path: 'f', message }]).f!, swedish = errorsByField([{ path: 'f', message }], sv).f!;
      expect(english, message).toBe(`${message.charAt(0).toUpperCase()}${message.slice(1)}.`);
      expect(swedish, message).not.toBe(english);
    }
    for (const key of Object.keys(RECORDS_ENGLISH).filter(key => key.startsWith('content.shared.records.problem.'))) for (const language of INTERFACE_LANGUAGES) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
  });

  it('says that a request got no answer in the reader’s language', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 502 })));
    expect((await recordRequest('/x')).body.error).toBe('The request failed (502).');
    expect((await recordRequest('/x', {}, sv)).body.error).toBe(PORTAL_CATALOGS.sv['content.shared.records.request_failed_status']!.replace('{status}', '502'));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error(''); }));
    expect((await recordRequest('/x')).body.error).toBe('The request failed.');
    expect((await recordRequest('/x', {}, sv)).body.error).toBe(PORTAL_CATALOGS.sv['content.shared.records.request_failed']);
  });
});

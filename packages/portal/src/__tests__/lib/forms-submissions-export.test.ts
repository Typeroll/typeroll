// Export of a form's submissions (lib/form-submissions-export.ts) through the
// v1 route, the portal route and the library: who may, what a file holds, CSV
// quoting and formula neutralisation, filters and bounds.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { getStore } from '../../lib/datastore';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { withAccessRequest } from '../../lib/organization-access';
import {
  EXPORT_MAX_ROWS, csvField, exportCsvHeaders, exportDateBound, exportFileName, exportFileSlug, exportFormSubmissions,
  neutralizeFormula, submissionsCsv, SubmissionsExportError,
} from '../../lib/form-submissions-export';
import { GET as v1Export } from '../../pages/api/v1/sites/[siteId]/forms/[formId]/submissions/export';
import { GET as v1List } from '../../pages/api/v1/sites/[siteId]/forms/[formId]/submissions';
import { OWNER, SIBLING, SITE, addSiteMember, seedOwner } from './site-members-fixtures';

const FORM = 'contact';
const VIEWER = { userId: 'guest-user', email: 'guest@guest.example' };
const FORMS_MEMBER = { userId: 'forms-user', email: 'forms@guest.example' };
const NOW = Date.parse('2026-06-10T12:00:00.000Z');

let adminKey: string;
let siblingKey: string;
let viewerToken: string;
let formsToken: string;

function v1(query: string, token: string, formId = FORM, siteId = SITE): Request {
  return new Request(`https://portal.test/api/v1/sites/${siteId}/forms/${formId}/submissions/export${query}`, {
    headers: { authorization: `Bearer ${token}`, 'Typeroll-Organization': OWNER },
  });
}
const call = (request: Request, formId = FORM, siteId = SITE) =>
  withAccessRequest(request, async () => v1Export({ request, params: { siteId, formId }, cookies: { get: () => undefined }, locals: { versionId: 'main' } } as never));
const exported = (query = '', token = adminKey) => call(v1(query, token));

const consentHtml = '<p>I accept the <a href="/terms">terms</a></p>';
const steps = [{
  id: 'main',
  blocks: [
    { id: 'b1', type: 'form/text', data: { name: 'name', label: 'Name' } },
    { id: 'b2', type: 'form/email', data: { name: 'email', label: 'Email' } },
    { id: 'b3', type: 'form/checkbox_group', data: { name: 'topics', label: 'Topics', choices: [{ value: 'seo', label: 'SEO' }, { value: 'ads', label: 'Ads' }] } },
    { id: 'b4', type: 'form/textarea', data: { name: 'message', label: 'Message' } },
    { id: 'b5', type: 'form/text', data: { name: 'status', label: 'Order status' } },
    { id: 'b6', type: 'form/consent', data: { name: 'consent', text: consentHtml } },
  ],
}];

async function seedSubmission(id: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}, siteId = SITE, formId = FORM) {
  const createdAt = typeof extra.created_at === 'string' ? extra.created_at : '2026-06-01T10:00:00.000Z';
  await getStore().setDoc(`${paths.submissions(OWNER, siteId)}/${id}`, {
    form_id: formId, data, status: 'complete', created_at: createdAt, updated_at: createdAt, ...extra,
  });
}

/** The body as text with its byte order mark kept (Response.text() drops it). */
async function fileText(response: Response): Promise<string> {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
}

/** Parse RFC 4180 text into rows of fields. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; }
    else field += c;
  }
  if (field || row.length) throw new Error('CSV does not end with CRLF');
  return rows;
}

beforeEach(async () => {
  vi.clearAllMocks();
  // A fixed day: spam is kept for 30 days and partial submissions expire.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  const store = getStore();
  for (const siteId of [SITE, SIBLING]) {
    await store.setDoc(`${paths.forms(OWNER, siteId)}/${FORM}`, { name: 'Kontakt & Offert – Åre', steps, actions: [], created_at: '2026-01-01T00:00:00.000Z' });
  }
  await store.setDoc(`${paths.forms(OWNER, SITE)}/other`, { name: 'Other', steps, actions: [], created_at: '2026-01-01T00:00:00.000Z' });
  await addSiteMember(VIEWER, 'viewer');
  await addSiteMember(FORMS_MEMBER, 'viewer', ['forms']);
  adminKey = (await createApiKey({ orgId: OWNER, siteId: SITE, name: 'site', createdBy: 'owner@owner.example' })).token;
  siblingKey = (await createApiKey({ orgId: OWNER, siteId: SIBLING, name: 'sibling', createdBy: 'owner@owner.example' })).token;
  viewerToken = (await createPersonalConnection(VIEWER.userId, 'Agent')).token;
  formsToken = (await createPersonalConnection(FORMS_MEMBER.userId, 'Agent')).token;

  await seedSubmission('s01', { name: 'Ada', email: 'ada@example.se', topics: ['seo', 'ads'], message: 'Hello', status: 'shipped', consent: 'yes' }, {
    created_at: '2026-06-01T10:00:00.000Z',
    consents: { consent: { text: 'I accept the terms', html: consentHtml, step: 'main', accepted_at: '2026-06-01T09:59:58.000Z' } },
  });
  await seedSubmission('s02', { name: 'Björn "Bear" Åkesson, Jr', email: 'b@example.se', message: 'Line 1\r\nLine 2\nKöp 🚀 日本語', fax: '08-123' }, { created_at: '2026-06-02T10:00:00.000Z' });
  await seedSubmission('s03', { name: '=HYPERLINK("http://x.test","click")', email: 'c@example.se', message: 'partial' }, { created_at: '2026-06-03T10:00:00.000Z', status: 'partial', expires_at: '2099-12-01T00:00:00.000Z' });
  await seedSubmission('s04', { name: 'Spammer', email: 's@example.ru', message: 'bitcoin' }, {
    created_at: '2026-06-04T10:00:00.000Z',
    spam: { status: 'flagged', score: 10, reasons: ['honeypot', 'spam_terms'], at: '2026-06-04T10:00:00.000Z', held_actions: true },
    spam_signals: ['honeypot'], submitted_from_ip: '203.0.113.7', user_agent: 'Bot/1.0',
  });
  await seedSubmission('s05', { name: 'Released', email: 'r@example.se', message: 'real' }, {
    created_at: '2026-06-05T10:00:00.000Z',
    spam: { status: 'cleared', score: 5, reasons: ['html_markup'], at: '2026-06-05T10:00:00.000Z', reviewed_by: 'owner-user' },
  });
  await seedSubmission('s06', { name: 'Other form' }, { created_at: '2026-06-06T10:00:00.000Z' }, SITE, 'other');
  await seedSubmission('s07', { name: 'Private' }, { created_at: '2026-06-07T10:00:00.000Z', intake: { page_id: 'p' } });
  await seedSubmission('x01', { name: 'Sibling site' }, {}, SIBLING);
});

afterEach(() => { vi.useRealTimers(); });

describe('who may export', () => {
  it('gives the file to a caller who may read the submissions', async () => {
    for (const token of [adminKey, formsToken]) {
      const response = await exported('', token);
      expect(response.status).toBe(200);
      expect(response.headers.get('Typeroll-Site-Id')).toBe(SITE);
    }
  });

  it('refuses a caller without the forms capability, as the list does', async () => {
    const response = await exported('', viewerToken);
    expect(response.status).toBe(403);
    expect(response.headers.get('Content-Disposition')).toBeNull();
    expect(await response.text()).not.toContain('ada@example.se');
    const request = new Request(`https://portal.test/api/v1/sites/${SITE}/forms/${FORM}/submissions`, { headers: { authorization: `Bearer ${viewerToken}`, 'Typeroll-Organization': OWNER } });
    const list = await withAccessRequest(request, async () => v1List({ request, params: { siteId: SITE, formId: FORM } } as never));
    expect(list.status).toBe(403);
  });

  it('refuses another site’s key and a request without a key', async () => {
    const other = await call(v1('', siblingKey));
    expect(other.status).toBe(404);
    expect((await other.clone().json()).code).toBe('site_not_found');
    expect(await other.text()).not.toContain('ada@example.se');
    const request = new Request(`https://portal.test/api/v1/sites/${SITE}/forms/${FORM}/submissions/export`);
    const anonymous = await call(request);
    expect(anonymous.status).toBe(401);
    // The sibling's key reads its own site only.
    const own = await call(v1('?format=json', siblingKey, FORM, SIBLING), FORM, SIBLING);
    expect(own.status).toBe(200);
    expect((await own.json()).map((row: { submission_id: string }) => row.submission_id)).toEqual(['x01']);
  });

  it('answers 404 for a form that does not exist and 400 for parameters it does not know', async () => {
    expect((await call(v1('', adminKey, 'missing'), 'missing')).status).toBe(404);
    for (const query of ['?format=xlsx', '?spam=all', '?from=yesterday', '?to=2026-13-40', '?from=2026-06-05&to=2026-06-01', '?limit=0', '?limit=abc', '?cursor=nonsense', '?from=2026-06-01T10:00:00']) {
      const response = await exported(query);
      expect(response.status, query).toBe(400);
      expect((await response.json()).code, query).toBe('invalid_export_request');
    }
  });

  it('lets only an administrator export spam', async () => {
    for (const spam of ['include', 'only']) {
      const response = await exported(`?spam=${spam}`, formsToken);
      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe('admin_required');
    }
    expect((await exported('?spam=exclude', formsToken)).status).toBe(200);
    expect((await exported('?spam=only')).status).toBe(200);
  });
});

describe('the file', () => {
  it('is a download that is neither cached nor sniffed, named after the form and the day', async () => {
    const csv = await exported();
    expect(csv.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(csv.headers.get('Content-Disposition')).toBe('attachment; filename="kontakt-offert-are-submissions-2026-06-10.csv"');
    expect(csv.headers.get('Cache-Control')).toBe('no-store');
    expect(csv.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(csv.headers.get('Typeroll-Export-Complete')).toBe('true');
    expect(csv.headers.get('Typeroll-Export-Next-Cursor')).toBeNull();
    expect(csv.headers.get('Typeroll-Export-Rows')).toBe('4');
    const json = await exported('?format=json');
    expect(json.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(json.headers.get('Content-Disposition')).toBe('attachment; filename="kontakt-offert-are-submissions-2026-06-10.json"');
    expect(json.headers.get('Cache-Control')).toBe('no-store');
    expect(json.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('builds a safe file name from any form name', () => {
    expect(exportFileSlug('Kontakt & Offert – Åre', 'contact')).toBe('kontakt-offert-are');
    expect(exportFileSlug('"; rm -rf /\r\nX: y', 'contact')).toBe('rm-rf-x-y');
    expect(exportFileSlug('../../etc/passwd', 'contact')).toBe('etc-passwd');
    expect(exportFileSlug('日本語', 'contact_form-2')).toBe('contact-form-2');
    expect(exportFileSlug('', '')).toBe('form');
    expect(exportFileSlug('a'.repeat(200), 'x')).toHaveLength(60);
    expect(exportFileName({ form_name: 'A "b"', form_id: 'x' }, 'csv', new Date(NOW))).toMatch(/^[a-z0-9-]+-submissions-2026-06-10\.csv$/);
  });

  it('starts with a byte order mark, ends every row with CRLF and quotes as RFC 4180 says', async () => {
    const response = await exported();
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xEF, 0xBB, 0xBF]);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text.endsWith('\r\n')).toBe(true);
    const body = text.slice(1);
    // Outside quoted fields, every line break is CRLF.
    expect(body.replace(/"(?:[^"]|"")*"/g, '').match(/\r\n|\r|\n/g)!.every((eol) => eol === '\r\n')).toBe(true);
    expect(body).toContain('"Björn ""Bear"" Åkesson, Jr"');
    expect(body).toContain('"Line 1\r\nLine 2\nKöp 🚀 日本語"');
    const rows = parseCsv(body);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((row) => row.length)).size).toBe(1);
  });

  it('has the form’s fields in form order, then fields only older submissions have, and the consent wording', async () => {
    const rows = parseCsv((await fileText(await exported())).slice(1));
    expect(rows[0]).toEqual([
      'submission_id', 'created_at', 'status', 'spam_status', 'spam_reasons',
      'name', 'email', 'topics', 'message', 'data.status', 'consent', 'fax',
      'consent.consent_text', 'consent.consent_accepted_at',
    ]);
    expect(rows[1]).toEqual(['s01', '2026-06-01T10:00:00.000Z', 'complete', '', '', 'Ada', 'ada@example.se', 'seo, ads', 'Hello', 'shipped', 'yes', '', 'I accept the terms', '2026-06-01T09:59:58.000Z']);
    expect(rows[2]).toEqual(['s02', '2026-06-02T10:00:00.000Z', 'complete', '', '', 'Björn "Bear" Åkesson, Jr', 'b@example.se', '', 'Line 1\r\nLine 2\nKöp 🚀 日本語', '', '', '08-123', '', '']);
    expect(rows[3]!.slice(0, 6)).toEqual(['s03', '2026-06-03T10:00:00.000Z', 'partial', '', '', '\'=HYPERLINK("http://x.test","click")']);
    expect(rows[4]!.slice(0, 5)).toEqual(['s05', '2026-06-05T10:00:00.000Z', 'complete', 'cleared', 'html_markup']);
  });

  it('holds the same rows as JSON, with the values as they were submitted', async () => {
    const rows = await (await exported('?format=json')).json();
    expect(Array.isArray(rows)).toBe(true);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({
      submission_id: 's01', created_at: '2026-06-01T10:00:00.000Z', status: 'complete', spam_status: null, spam_reasons: [],
      data: { name: 'Ada', email: 'ada@example.se', topics: ['seo', 'ads'], message: 'Hello', status: 'shipped', consent: 'yes', fax: null },
      consents: { consent: { text: 'I accept the terms', accepted_at: '2026-06-01T09:59:58.000Z' } },
    });
    expect(rows[1].data.fax).toBe('08-123');
    expect(rows[2].data.name).toBe('=HYPERLINK("http://x.test","click")');
    expect(rows[2].status).toBe('partial');
    expect(rows.map((row: { data: object }) => Object.keys(row.data))).toEqual(Array(4).fill(['name', 'email', 'topics', 'message', 'status', 'consent', 'fax']));
    expect(rows[3]).toMatchObject({ submission_id: 's05', spam_status: 'cleared', spam_reasons: ['html_markup'], consents: {} });
  });

  it('leaves out other forms and sites, private questionnaire responses and everything internal', async () => {
    for (const query of ['?spam=include', '?spam=include&format=json']) {
      const text = await (await exported(query)).text();
      for (const absent of ['Other form', 'Private', 'Sibling site', '203.0.113.7', 'Bot/1.0', 'owner-user', 'held_actions', 'expires_at', '2099-12-01', 'submitted_from_ip', 'user_agent', 'score', 'webhook', consentHtml]) {
        expect(text, `${query} ${absent}`).not.toContain(absent);
      }
    }
  });

  it('never exports a submission past the site’s retention period', async () => {
    await getStore().updateDoc(paths.site(OWNER, SITE), { form_submission_retention_days: 30 });
    vi.setSystemTime(Date.parse('2026-07-02T12:00:00.000Z'));
    const rows = await (await exported('?format=json')).json();
    expect(rows.map((row: { submission_id: string }) => row.submission_id)).toEqual(['s03', 's05']);
    // An export reads only: the expired submissions are still stored.
    expect(await getStore().getDoc(`${paths.submissions(OWNER, SITE)}/s01`)).not.toBeNull();
  });
});

describe('spreadsheet formulas', () => {
  it('prefixes a cell that starts with =, +, -, @, tab or carriage return with a single quote', () => {
    for (const start of ['=', '+', '-', '@', '\t', '\r']) {
      expect(neutralizeFormula(`${start}1+1`), JSON.stringify(start)).toBe(`'${start}1+1`);
    }
    expect(neutralizeFormula('=cmd|\' /C calc\'!A0')).toBe('\'=cmd|\' /C calc\'!A0');
    expect(neutralizeFormula('@SUM(1+1)*cmd|\' /C calc\'!A0')).toMatch(/^'@SUM/);
    expect(neutralizeFormula('+46 70 123 45 67')).toBe("'+46 70 123 45 67");
    expect(neutralizeFormula('-5')).toBe("'-5");
  });

  it('also when whitespace comes first', () => {
    for (const lead of [' ', '   ', '\n', ' \t ', '\u00A0', '\r\n']) {
      for (const start of ['=', '+', '-', '@']) {
        expect(neutralizeFormula(`${lead}${start}A1`), JSON.stringify(lead + start)).toBe(`'${lead.replace(/([\t\r\n])([^\t\r\n]*)$/, "$1$2'")}${start}A1`);
      }
    }
    expect(neutralizeFormula(' \tx')).toBe(' \tx');
    for (const start of ['＝', '＋', '－', '＠']) expect(neutralizeFormula(` ${start}A1`)).toBe(`' ${start}A1`);
  });

  it('also inside a cell, after a character another separator setting splits on', () => {
    // Excel in Swedish, German or Dutch reads a semicolon as the field separator.
    expect(neutralizeFormula("x;=cmd|'/c calc'!A0;y")).toBe("x;'=cmd|'/c calc'!A0;y");
    expect(neutralizeFormula('a; +1;\t-2;\r\n@x\n＝y')).toBe("a; '+1;\t'-2;\r\n'@x\n'＝y");
    expect(neutralizeFormula('x\t=1')).toBe("x\t'=1");
    expect(neutralizeFormula('=1;=2')).toBe("'=1;'=2");
    // A line break first: the quote in front, and one for the line that follows.
    expect(neutralizeFormula('\n=A1')).toBe("'\n'=A1");
    expect(csvField("x;=cmd|'/c calc'!A0;y")).toBe("x;'=cmd|'/c calc'!A0;y");
    for (const text of ['a;b', 'a; b = c', 'e-mail; a@b.se', 'x, =1', 'a;\tb', '1;2;3']) expect(neutralizeFormula(text), text).toBe(text);
  });

  it('leaves other text alone', () => {
    for (const text of ['', 'Ada', 'a=b', '1+1', 'e-mail', 'a@b.se', '100', ' leading space', '"=1"', '\'=1', 'x =1', '(=1)']) {
      expect(neutralizeFormula(text), JSON.stringify(text)).toBe(text);
    }
  });

  it('neutralises before quoting, in every cell, the header included', async () => {
    expect(csvField('=1,2')).toBe('"\'=1,2"');
    expect(csvField('="a"')).toBe('"\'=""a"""');
    expect(csvField(['=1', 'b'])).toBe('"\'=1, b"');
    expect(csvField(['a', '=1'])).toBe('"a, =1"');
    expect(csvField('\r=1')).toBe('"\'\r\'=1"');
    expect(csvField(-5)).toBe("'-5");
    expect(csvField(null)).toBe('');
    expect(csvField({ a: 1 })).toBe('"{""a"":1}"');
    await seedSubmission('s08', { '=cmd': '@x', topics: ['+1', '-2'], message: '\t=1' }, { created_at: '2026-06-08T10:00:00.000Z', consents: { consent: { text: '=agree', html: '', step: 'main', accepted_at: '2026-06-08T10:00:00.000Z' } } });
    const rows = parseCsv((await fileText(await exported())).slice(1));
    const header = rows[0]!;
    expect(header).toContain("'=cmd");
    const row = rows.find((cells) => cells[0] === 's08')!;
    expect(row[header.indexOf("'=cmd")]).toBe("'@x");
    expect(row[header.indexOf('topics')]).toBe("'+1, -2");
    expect(row[header.indexOf('message')]).toBe("'\t'=1");
    expect(row[header.indexOf('consent.consent_text')]).toBe("'=agree");
    // The JSON export is not neutralised.
    const json = (await (await exported('?format=json')).json()).find((item: { submission_id: string }) => item.submission_id === 's08');
    expect(json.data).toMatchObject({ '=cmd': '@x', topics: ['+1', '-2'], message: '\t=1' });
    expect(json.consents.consent.text).toBe('=agree');
  });
});

describe('filters', () => {
  const ids = async (query: string) => (await (await exported(`${query}${query ? '&' : '?'}format=json`)).json()).map((row: { submission_id: string }) => row.submission_id);

  it('leaves spam out by default and includes it, or only it, when an administrator asks', async () => {
    expect(await ids('')).toEqual(['s01', 's02', 's03', 's05']);
    expect(await ids('?spam=exclude')).toEqual(['s01', 's02', 's03', 's05']);
    expect(await ids('?spam=include')).toEqual(['s01', 's02', 's03', 's04', 's05']);
    expect(await ids('?spam=only')).toEqual(['s04']);
    const spam = (await (await exported('?spam=only&format=json')).json())[0];
    expect(spam).toMatchObject({ spam_status: 'flagged', spam_reasons: ['honeypot', 'spam_terms'] });
    const csv = parseCsv((await fileText(await exported('?spam=only'))).slice(1));
    expect(csv[1]!.slice(0, 5)).toEqual(['s04', '2026-06-04T10:00:00.000Z', 'complete', 'flagged', 'honeypot, spam_terms']);
  });

  it('bounds the time of arrival, inclusive at both ends', async () => {
    expect(await ids('?from=2026-06-02')).toEqual(['s02', 's03', 's05']);
    expect(await ids('?to=2026-06-02')).toEqual(['s01', 's02']);
    expect(await ids('?from=2026-06-02&to=2026-06-03')).toEqual(['s02', 's03']);
    expect(await ids('?from=2026-06-02T10:00:00Z&to=2026-06-03T10:00:00.000Z')).toEqual(['s02', 's03']);
    expect(await ids('?from=2026-06-02T10:00:01Z&to=2026-06-03T09:59:59Z')).toEqual([]);
    expect(await ids(`?from=${encodeURIComponent('2026-06-02T12:00:00+02:00')}`)).toEqual(['s02', 's03', 's05']);
    expect(await ids(`?from=${encodeURIComponent('2026-06-02T12:00:01+02:00')}`)).toEqual(['s03', 's05']);
    expect(await ids('?from=2026-06-04&to=2026-06-04&spam=include')).toEqual(['s04']);
    expect(exportDateBound('2026-06-02', 'from')).toBe(Date.parse('2026-06-02T00:00:00.000Z'));
    expect(exportDateBound('2026-06-02', 'to')).toBe(Date.parse('2026-06-02T23:59:59.999Z'));
    expect(exportDateBound('', 'to')).toBeNull();
    expect(() => exportDateBound('02/06/2026', 'from')).toThrow(SubmissionsExportError);
  });
});

describe('bounds', () => {
  it('returns at most limit rows and continues from the cursor without gaps or repeats', async () => {
    const first = await exported('?format=json&limit=2');
    expect(first.headers.get('Typeroll-Export-Complete')).toBe('false');
    expect(first.headers.get('Typeroll-Export-Rows')).toBe('2');
    const cursor = first.headers.get('Typeroll-Export-Next-Cursor')!;
    expect(cursor).toBeTruthy();
    expect((await first.json()).map((row: { submission_id: string }) => row.submission_id)).toEqual(['s01', 's02']);
    const second = await exported(`?format=json&limit=2&cursor=${encodeURIComponent(cursor)}`);
    expect(second.headers.get('Typeroll-Export-Complete')).toBe('true');
    expect(second.headers.get('Typeroll-Export-Next-Cursor')).toBeNull();
    expect((await second.json()).map((row: { submission_id: string }) => row.submission_id)).toEqual(['s03', 's05']);
    // A limit that the last row fills exactly does not promise a part that is not there.
    const exact = await exported('?format=json&limit=4');
    expect(exact.headers.get('Typeroll-Export-Complete')).toBe('true');
    // Above the maximum, the maximum applies.
    expect((await exported(`?limit=${EXPORT_MAX_ROWS * 10}`)).status).toBe(200);
  });

  it('reads the store in pages and stops at the row, size and scan bounds', async () => {
    for (let i = 0; i < 25; i++) await seedSubmission(`t${String(i).padStart(2, '0')}`, { name: `N${i}`, message: 'x'.repeat(100) }, { created_at: '2026-06-09T10:00:00.000Z' });
    const store = getStore();
    const listDocs = vi.spyOn(store, 'listDocs');
    const all: string[] = [];
    let cursor: string | null = null;
    let parts = 0;
    do {
      const page = await exportFormSubmissions(OWNER, SITE, FORM, { isAdmin: true, limit: 10, cursor, bounds: { scanPage: 7 } });
      expect(page.rows.length).toBeLessThanOrEqual(10);
      all.push(...page.rows.map((row) => row.submission_id));
      cursor = page.next_cursor;
      parts++;
    } while (cursor);
    expect(parts).toBe(3);
    expect(all).toHaveLength(29);
    expect(new Set(all).size).toBe(29);
    expect([...all].sort()).toEqual(all);
    for (const [, options] of listDocs.mock.calls.filter(([path]) => path === paths.submissions(OWNER, SITE))) {
      expect(options).toMatchObject({ filters: [{ field: 'form_id', op: '==', value: FORM }] });
      expect(options!.limit).toBeLessThanOrEqual(7);
    }
    listDocs.mockRestore();

    const bySize = await exportFormSubmissions(OWNER, SITE, FORM, { isAdmin: true, bounds: { maxBytes: 400 } });
    expect(bySize.rows.length).toBeGreaterThan(0);
    expect(bySize.rows.length).toBeLessThan(10);
    expect(bySize.next_cursor).toBeTruthy();

    const byScan = await exportFormSubmissions(OWNER, SITE, FORM, { isAdmin: true, spam: 'only', bounds: { maxScanned: 3 } });
    expect(byScan.rows).toEqual([]);
    expect(byScan.next_cursor).toBeTruthy();
    const rest = await exportFormSubmissions(OWNER, SITE, FORM, { isAdmin: true, spam: 'only', cursor: byScan.next_cursor });
    expect(rest.rows.map((row) => row.submission_id)).toEqual(['s04']);
    expect(rest.next_cursor).toBeNull();
  });

  it('measures the size bound in UTF-8 bytes, consent wordings included, and writes JSON without indentation', async () => {
    const onlyBulk = { isAdmin: true, from: '2026-06-09T00:00:00Z' } as const;
    // 100 characters of 3 bytes each: 300 bytes, not 100.
    for (const id of ['u1', 'u2', 'u3']) await seedSubmission(id, { message: '日'.repeat(100) }, { created_at: '2026-06-09T10:00:00.000Z' });
    const wide = await exportFormSubmissions(OWNER, SITE, FORM, { ...onlyBulk, bounds: { maxBytes: 500 } });
    expect(wide.rows.map((row) => row.submission_id)).toEqual(['u1', 'u2']);
    expect(wide.next_cursor).toBeTruthy();
    const ascii = await exportFormSubmissions(OWNER, SITE, FORM, { ...onlyBulk, bounds: { maxBytes: 100_000 } });
    expect(ascii.rows).toHaveLength(3);

    // A short answer with a long consent wording counts as its wording.
    for (const id of ['v1', 'v2', 'v3']) {
      await seedSubmission(id, { consent: 'yes' }, { created_at: '2026-06-09T11:00:00.000Z', consents: { consent: { text: 'å'.repeat(200), html: '', step: 'main', accepted_at: '2026-06-09T11:00:00.000Z' } } });
    }
    const consents = await exportFormSubmissions(OWNER, SITE, FORM, { isAdmin: true, from: '2026-06-09T11:00:00Z', bounds: { maxBytes: 450 } });
    expect(consents.rows.map((row) => row.submission_id)).toEqual(['v1']);
    expect(consents.next_cursor).toBeTruthy();

    const body = await (await exported('?format=json&limit=2')).text();
    expect(body).toBe(`${JSON.stringify(JSON.parse(body))}\n`);
  });

  it('can answer a part without rows that still has a cursor when a date range is set; the cursor ends the export, not the row count', async () => {
    // Only s05 lies in the range; the reading bound ends the first parts before it.
    const range = { isAdmin: true, spam: 'include', from: '2026-06-05', to: '2026-06-05', bounds: { maxScanned: 2 } } as const;
    const seen: string[][] = [];
    let cursor: string | null = null;
    do {
      const part = await exportFormSubmissions(OWNER, SITE, FORM, { ...range, cursor });
      seen.push(part.rows.map((row) => row.submission_id));
      cursor = part.next_cursor;
    } while (cursor);
    expect(seen[0]).toEqual([]);
    expect(seen.flat()).toEqual(['s05']);

    const empty = await exported('?from=2026-06-05&to=2026-06-05&spam=include&envelope=true&format=json');
    expect(await empty.json()).toMatchObject({ row_count: 1, complete: true, next_cursor: null });
  });

  it('orders parts by id, so a submission replayed after a site transfer is placed by its id and not by its time', async () => {
    // Replayed submissions keep a random id that was allocated before they were stored.
    await seedSubmission('0a1b2c3d4e5f', { name: 'Replayed' }, { created_at: '2026-06-09T12:00:00.000Z' });
    const page = await exportFormSubmissions(OWNER, SITE, FORM, { isAdmin: true });
    expect(page.rows[0]).toMatchObject({ submission_id: '0a1b2c3d4e5f', created_at: '2026-06-09T12:00:00.000Z' });
    expect(page.rows.map((row) => row.submission_id)).toEqual([...page.rows.map((row) => row.submission_id)].sort());
  });

  it('answers an envelope with the cursor in the body when asked, for callers that keep no file', async () => {
    const response = await exported('?format=json&envelope=true&limit=3');
    expect(response.headers.get('Content-Disposition')).toBeNull();
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body).toMatchObject({ form_id: FORM, format: 'json', spam: 'exclude', row_count: 3, complete: false, from: null, to: null });
    expect(body.columns).toEqual(exportCsvHeaders({ fields: ['name', 'email', 'topics', 'message', 'status', 'consent', 'fax'], consent_fields: ['consent'] }));
    expect(body.rows.map((row: { submission_id: string }) => row.submission_id)).toEqual(['s01', 's02', 's03']);
    const next = await (await exported(`?format=csv&envelope=true&cursor=${encodeURIComponent(body.next_cursor)}`)).json();
    expect(next).toMatchObject({ format: 'csv', row_count: 1, complete: true, next_cursor: null });
    expect(next.csv).toBe(submissionsCsv({ fields: ['name', 'email', 'topics', 'message', 'status', 'consent'], consent_fields: ['consent'], rows: next.csv ? (await exportFormSubmissions(OWNER, SITE, FORM, { isAdmin: true, cursor: body.next_cursor })).rows : [] }));
    expect(next.rows).toBeUndefined();
  });
});

describe('the portal route', () => {
  async function portal(query: string, role: 'owner' | 'editor' | null) {
    mocks.session.mockResolvedValue(role ? { userId: `${role}-user`, email: `${role}@owner.example`, orgId: OWNER } : null);
    const { GET } = await import('../../pages/api/sites/[siteId]/forms/[formId]/submissions/export');
    const request = new Request(`https://portal.test/api/sites/${SITE}/forms/${FORM}/submissions/export${query}`);
    return withAccessRequest(request, async () => GET({ request, params: { siteId: SITE, formId: FORM }, cookies: { get: () => undefined }, locals: {} } as never));
  }

  it('serves the same file to a signed-in person who may read submissions, and nobody else', async () => {
    const owner = await portal('?format=csv&spam=include', 'owner');
    expect(owner.status).toBe(200);
    expect(owner.headers.get('Content-Disposition')).toMatch(/^attachment; filename="kontakt-offert-are-submissions-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(parseCsv((await fileText(owner)).slice(1))).toHaveLength(6);
    expect((await portal('', null)).status).toBe(401);
  });
});

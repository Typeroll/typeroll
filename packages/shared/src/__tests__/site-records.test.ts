import { describe, expect, it } from 'vitest';
import {
  NOTEBOOK_DOCUMENT_HEADINGS, NOTEBOOK_RECORD_TYPES, emptyNotebookDocument, notebookDocumentErrors, readMarkdownSection, replaceMarkdownSection,
  siteRecordPermits, splitMarkdownSections, validateSiteRecordData, validateSiteRecordTypeDefinition,
} from '../site-records.js';

const type = (name: string) => NOTEBOOK_RECORD_TYPES.find(item => item.type === name)!;

describe('site record types', () => {
  it('declares the notebook validly: four documents with their headings and six entry kinds', () => {
    for (const definition of NOTEBOOK_RECORD_TYPES) expect(validateSiteRecordTypeDefinition(definition), definition.type).toEqual([]);
    expect(NOTEBOOK_RECORD_TYPES.map(item => item.type)).toEqual(['brief', 'voice', 'seo', 'content_plan', 'rule', 'decision', 'log', 'question', 'source', 'page_note']);
    expect(type('brief').headings).toEqual(NOTEBOOK_DOCUMENT_HEADINGS.brief);
    // Everyone with access reads; editors and up write.
    for (const definition of NOTEBOOK_RECORD_TYPES) expect(definition.permissions).toEqual({ read: 'read', write: 'write' });
    expect(type('log').history).toBe('append_only');
    expect(NOTEBOOK_RECORD_TYPES.filter(item => item.supersede).map(item => item.type)).toEqual(['rule', 'decision']);
  });

  it('refuses declarations that would break the store or leak sensitive data', () => {
    const base = { ...type('question'), namespace: 'com.example.app' };
    expect(validateSiteRecordTypeDefinition({ ...base, schema: { type: 'object', properties: { page_id: { type: 'string' } } } })).toContain('schema.properties.page_id is reserved');
    expect(validateSiteRecordTypeDefinition({ ...base, permissions: { read: 'write', write: 'read' } })).toContain('permissions.write must be at least permissions.read');
    expect(validateSiteRecordTypeDefinition({ ...base, sensitive: ['text'], title_field: 'text', filterable: [] })).toContain('sensitive field text cannot be the title_field');
    expect(validateSiteRecordTypeDefinition({ ...base, max_records: 60_000 })).toContain('max_records must be at most 50000');
  });

  it('compares permissions on the Site ladder', () => {
    expect(siteRecordPermits('read', 'read')).toBe(true);
    expect(siteRecordPermits('read', 'write')).toBe(false);
    expect(siteRecordPermits('admin', 'write')).toBe(true);
  });
});

describe('record data', () => {
  it('validates fields, formats, enums and server-set fields', () => {
    expect(validateSiteRecordData(type('rule'), { text: 'Be brief', area: 'writing', approved_by: 'Anna' })).toEqual([]);
    expect(validateSiteRecordData(type('decision'), { decision: 'x', date: '2026-02-30' })[0]).toMatchObject({ path: 'date' });
    expect(validateSiteRecordData(type('log'), { summary: 'x', at: '2026-01-01T00:00:00Z' })).toEqual([{ path: 'at', message: 'is set by the server' }]);
    expect(validateSiteRecordData(type('log'), { summary: 'x', at: '2026-01-01T00:00:00Z' }, { allowReadOnly: true })).toEqual([]);
    expect(validateSiteRecordData(type('page_note'), { log: [{ date: '2026-01-01', text: 'ok' }, { date: 'soon' }] }).map(error => error.path)).toEqual(['log[1].text', 'log[1].date']);
    expect(validateSiteRecordData(type('rule'), { text: 'x', area: 'writing', approved_by: 'A', superseded_by: 'abc' })).toEqual([]);
  });
});

describe('notebook documents', () => {
  it('splits Markdown at level-2 headings, ignoring fenced code', () => {
    const parsed = splitMarkdownSections('Intro\n\n## One\n\nText\n\n```md\n## Not a heading\n```\n\n## Two\n');
    expect(parsed.preamble).toBe('Intro');
    expect(parsed.sections.map(section => section.heading)).toEqual(['One', 'Two']);
    expect(parsed.sections[0]!.content).toContain('## Not a heading');
  });

  it('replaces one section and keeps every fixed heading in order', () => {
    const voice = type('voice');
    const template = emptyNotebookDocument(voice);
    expect(notebookDocumentErrors(voice, template)).toEqual([]);
    const next = replaceMarkdownSection(voice, template, 'Examples', 'We bake at five.');
    expect('markdown' in next && readMarkdownSection(next.markdown, 'examples')).toBe('We bake at five.');
    expect(replaceMarkdownSection(voice, template, 'Examples', '## Mine')).toMatchObject({ error: { path: 'content' } });
    expect(notebookDocumentErrors(voice, '## Voice and tone\n## Voice and tone\n## Extra\n').map(error => error.message)).toEqual([
      'has the heading "## Voice and tone" 2 times', 'is missing the heading "## Words to use and avoid"', 'is missing the heading "## Examples"',
      'has the heading "## Extra", which is not one of "Voice and tone", "Words to use and avoid", "Examples"; use ### for subheadings',
    ]);
  });
});

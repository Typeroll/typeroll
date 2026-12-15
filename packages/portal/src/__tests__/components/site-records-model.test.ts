// The record list and form are driven by the type's declaration alone: the
// controls a form shows, how form values become data, how a list names a
// record, which fields stay hidden, and the permissions a view grants.

import { describe, expect, it } from 'vitest';
import { NOTEBOOK_RECORD_TYPES, type SiteRecordTypeDefinition } from '@typeroll/shared';
import {
  detailFields, errorsByField, fieldLabel, formData, formErrors, formFields, formValues, fromLocalDateTime, listFilters, listQuery,
  recordSummary, recordTypeView, toLocalDateTime,
} from '../../components/site-records-model';

const type = (name: string) => NOTEBOOK_RECORD_TYPES.find(item => item.type === name)!;
const contacts: SiteRecordTypeDefinition = {
  namespace: 'com.example.directory', type: 'contact', label: 'Contact', description: 'Who to call.', shape: 'entry',
  schema: { type: 'object', required: ['business'], properties: {
    business: { type: 'string', title: 'Business name', maxLength: 200 },
    phone: { type: 'string', maxLength: 40 },
    verified: { type: 'boolean' },
    tier: { type: 'string', enum: ['gold', 'silver'] },
    visits: { type: 'integer', minimum: 0 },
  } },
  filterable: ['tier', 'verified'], sensitive: ['phone'], title_field: 'business', page_link: 'none',
  permissions: { read: 'read', write: 'write', sensitive_read: 'write' }, history: 'editable', max_chars: 2_000, max_records: 100,
};

describe('labels', () => {
  it('uses the schema title, or the name in words with acronyms', () => {
    expect(fieldLabel('approved_by')).toBe('Approved by');
    expect(fieldLabel('media_id')).toBe('Media ID');
    expect(fieldLabel('url')).toBe('URL');
    expect(fieldLabel('business', { title: 'Business name' })).toBe('Business name');
  });
});

describe('forms from a declaration', () => {
  it('chooses a control per field and leaves out what the server sets', () => {
    const rule = formFields(type('rule'));
    expect(rule.map(field => [field.name, field.control, field.required])).toEqual([
      ['text', 'textarea', true], ['area', 'select', true], ['approved_by', 'text', true], ['approved_at', 'datetime', false],
    ]);
    expect(rule.find(field => field.name === 'approved_at')?.serverDefault).toBe('Now');
    // The log's time and actor are the server's; superseded_by comes from superseding.
    expect(formFields(type('log')).map(field => field.name)).toEqual(['summary', 'links']);
    expect(formFields(type('decision')).map(field => field.name)).not.toContain('superseded_by');
    const note = formFields(type('page_note'));
    expect(note.map(field => [field.name, field.control])).toEqual([['purpose', 'textarea'], ['sources', 'lines'], ['open_questions', 'lines'], ['log', 'objects']]);
    expect(formFields(type('source')).find(field => field.name === 'url')?.hint).toBe('Give a web address or a media item.');
    expect(formFields(contacts).map(field => field.control)).toEqual(['text', 'text', 'checkbox', 'select', 'number']);
    // A sensitive field the person cannot see is kept out of an edit.
    expect(formFields(contacts, ['phone']).map(field => field.name)).not.toContain('phone');
  });

  it('turns form values into data: only filled fields on add, emptied fields as null on edit', () => {
    const fields = formFields(type('page_note'));
    const values = formValues(fields, { purpose: 'Explain prices', sources: ['https://a.example', 'src1'], log: [{ date: '2026-12-01', text: 'Drafted' }] });
    expect(values).toMatchObject({ purpose: 'Explain prices', sources: 'https://a.example\nsrc1', open_questions: '', log: [{ date: '2026-12-01', text: 'Drafted' }] });
    expect(formData(fields, { ...values, sources: 'https://a.example\n\n  src1  ', log: [...values.log as [], { date: '2026-12-02', text: '' }, { date: '', text: '' }] }, 'add')).toEqual({
      purpose: 'Explain prices', sources: ['https://a.example', 'src1'], log: [{ date: '2026-12-01', text: 'Drafted' }, { date: '2026-12-02' }],
    });
    expect(formData(fields, { ...values, purpose: '' }, 'edit')).toMatchObject({ purpose: null, open_questions: null, sources: ['https://a.example', 'src1'] });
    const contact = formFields(contacts);
    expect(formData(contact, { business: 'Bistro', phone: '', verified: true, tier: 'gold', visits: '3' }, 'add')).toEqual({ business: 'Bistro', verified: true, tier: 'gold', visits: 3 });
  });

  it('round-trips a date-time through the local input', () => {
    const iso = '2026-12-15T09:30:00.000Z';
    expect(fromLocalDateTime(toLocalDateTime(iso))).toBe(iso);
    expect(fromLocalDateTime('')).toBe('');
  });

  it('checks a write as the server does, by field', () => {
    expect(formErrors(type('rule'), { text: 'Be brief', area: 'writing' })).toEqual({ approved_by: 'Is required.' });
    expect(formErrors(type('source'), { title: 'Price list' })).toEqual({ '': 'Needs url or media_id.' });
    // An edit checks the record as it will be: kept fields count.
    expect(formErrors(type('rule'), { text: 'Be briefer' }, { text: 'Be brief', area: 'writing', approved_by: 'Anna' })).toEqual({});
    expect(errorsByField([{ path: 'log[0].date', message: 'must be a date, YYYY-MM-DD' }])).toEqual({ log: 'Must be a date, YYYY-MM-DD.' });
  });
});

describe('lists from a declaration', () => {
  it('names a record by its title field and shows filterable fields, never sensitive ones', () => {
    const summary = recordSummary(contacts, { data: { business: 'Bistro', phone: '+46 70', tier: 'gold', verified: false } });
    expect(summary).toEqual({ title: 'Bistro', facts: [{ field: 'tier', label: 'Tier', value: 'Gold' }, { field: 'verified', label: 'Verified', value: 'No' }], superseded: false });
    expect(JSON.stringify(summary)).not.toContain('+46');
    expect(recordSummary(type('rule'), { data: { text: 'Old', area: 'design', approved_at: '2026-12-01T10:00:00Z', superseded_by: 'r2' } })).toMatchObject({ title: 'Old', superseded: true, facts: [{ field: 'area', value: 'Design' }, { field: 'approved_at' }] });
    expect(listFilters(type('question'))).toEqual([{ field: 'status', label: 'Status', options: ['open', 'answered', 'dropped'] }, { field: 'asked_of', label: 'Asked of', options: null }]);
    expect(listFilters(contacts).map(filter => [filter.field, filter.options])).toEqual([['tier', ['gold', 'silver']], ['verified', ['true', 'false']]]);
    expect(listQuery({ filters: { status: 'open', asked_of: '' }, pageId: 'home', limit: 10 })).toBe('?filter.status=open&page_id=home&limit=10');
  });

  it('shows the details the person may see', () => {
    const view = recordTypeView(contacts, 'read');
    const record = { id: 'c1', page_id: null, data: { business: 'Bistro', tier: 'gold' }, created_at: '', created_by: '', updated_at: '', updated_by: '', hidden_fields: ['phone'] };
    expect(detailFields(view, record).map(field => field.field)).toEqual(['business', 'tier']);
  });

  it('grants writing to editors, sensitive reads by the type and restore to administrators', () => {
    expect(recordTypeView(type('rule'), 'read')).toMatchObject({ writable: false, restorable: false });
    expect(recordTypeView(type('rule'), 'write')).toMatchObject({ writable: true, restorable: false });
    expect(recordTypeView(type('rule'), 'admin')).toMatchObject({ writable: true, restorable: true });
    expect(recordTypeView(type('log'), 'admin').restorable).toBe(false);
    expect(recordTypeView(contacts, 'write').sensitive_readable).toBe(true);
    expect(recordTypeView(contacts, 'read').sensitive_readable).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import type { Block } from '@typeroll/shared';
import { templateHeadingConflict } from '../../components/TemplatePicker';

const withTitle = { blocks: [{ id: 't', type: 'template/page_title', data: {} }, { id: 's', type: 'template_content_slot', data: {} }] as Block[] };
const seeded: Block = { id: 'title', type: 'core/heading', data: { level: 'h1', text: 'Julkampanj' } };

describe('template H1 conflict in the template picker', () => {
  it('offers to remove a seeded title the template shows already', () => {
    expect(templateHeadingConflict(withTitle, [seeded], 'Julkampanj')).toEqual({ headings: ['“Julkampanj”'], action: 'Remove the repeated title' });
  });
  it('offers H2 for other H1s and a combined fix for both', () => {
    const other: Block = { id: 'o', type: 'core/heading', data: { level: 'h1', text: 'Erbjudanden' } };
    expect(templateHeadingConflict(withTitle, [other], 'Julkampanj')?.action).toBe('Change to H2');
    expect(templateHeadingConflict(withTitle, [seeded, other], 'Julkampanj')).toEqual({ headings: ['“Julkampanj”', '“Erbjudanden”'], action: 'Remove the repeated title, change the rest to H2' });
  });
  it('stays quiet without a clash', () => {
    expect(templateHeadingConflict({ blocks: [{ id: 's', type: 'template_content_slot', data: {} }] }, [seeded], 'Julkampanj')).toBeNull();
    expect(templateHeadingConflict(withTitle, [{ ...seeded, data: { ...seeded.data, level: 'h2' } }], 'Julkampanj')).toBeNull();
    expect(templateHeadingConflict(withTitle, undefined, 'Julkampanj')).toBeNull();
    expect(templateHeadingConflict(undefined, [seeded], 'Julkampanj')).toBeNull();
  });
});

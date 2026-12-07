import { describe, expect, it } from 'vitest';
import { pageWorkingCopyDiffers, stableJson } from '../../lib/editor-saved-state';

describe('stableJson', () => {
  it('ignores object key order and treats a missing value as null', () => {
    expect(stableJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: undefined } })).toBe(stableJson({ a: { d: [1, { x: 1, y: 2 }] }, b: 1 }));
    expect(stableJson(undefined)).toBe(stableJson(null));
  });
});

describe('pageWorkingCopyDiffers', () => {
  const saved = { title: 'Home', blocks: [{ id: 'h', type: 'core/heading', data: { text: 'Hi', level: 'h2' } }], fields: { customer: 'Norrsken', year: 2026 } };

  it('is false when an edit and its undo brought the copy back to the saved page (F063)', () => {
    expect(pageWorkingCopyDiffers(saved, { blocks: [{ type: 'core/heading', id: 'h', data: { level: 'h2', text: 'Hi' } }] })).toBe(false);
    expect(pageWorkingCopyDiffers(saved, { title: 'Home', fields: { customer: 'Norrsken' } })).toBe(false);
    expect(pageWorkingCopyDiffers(saved, null)).toBe(false);
  });

  it('is true when any field still changes the saved page', () => {
    expect(pageWorkingCopyDiffers(saved, { blocks: [] })).toBe(true);
    expect(pageWorkingCopyDiffers(saved, { title: 'Start' })).toBe(true);
    expect(pageWorkingCopyDiffers(saved, { fields: { year: 2027 } })).toBe(true);
    expect(pageWorkingCopyDiffers(saved, { excerpt: 'New' })).toBe(true);
  });

  it('compares blocks with an empty list when the saved page has none', () => {
    expect(pageWorkingCopyDiffers({ title: 'Empty' }, { blocks: [] })).toBe(false);
    expect(pageWorkingCopyDiffers({ title: 'Empty', excerpt: null }, { excerpt: undefined })).toBe(false);
  });
});

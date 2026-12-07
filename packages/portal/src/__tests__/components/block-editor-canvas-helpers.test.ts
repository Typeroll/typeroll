// Page editor helpers behind the canvas empty states (F040), the template
// blocks in Structure (F057), the library search (F039), the remembered
// preview width (I025), image row names (I020) and drag announcements (I021).
import { describe, expect, it } from 'vitest';
import { CORE_BLOCK_TYPES, type Block, type BlockType } from '@typeroll/shared';
import { blockDndAnnouncements, blockMatchesSearch, blockSummary, canvasEmptyStates, emptyStateAction, initialPreviewBreakpoint, templateRows } from '../../components/BlockPageEditor';

const registry = new Map<string, BlockType>(CORE_BLOCK_TYPES.map((type) => [type.id, type]));
const type = (id: string) => registry.get(id)!;

describe('canvas empty states', () => {
  it('names the block and what to add, and shows only that for media blocks', () => {
    const blocks: Block[] = [
      { id: 'video', type: 'core/video', data: {} },
      { id: 'audio', type: 'core/audio', data: {} },
      { id: 'faq', type: 'core/accordion', data: { items: [] } },
      { id: 'heading', type: 'core/heading', data: { text: 'Filled' } },
    ];
    const states = canvasEmptyStates(blocks, registry);
    expect(states.labels).toEqual({ video: 'Video', audio: 'Audio', faq: 'Accordion' });
    expect(states.actions).toEqual({ video: 'Add a video', audio: 'Choose an audio file', faq: 'Add questions and answers' });
    expect(states.hide).toEqual({ video: true, audio: true });
  });

  it('treats a new video or audio block with default text but no media as empty', () => {
    const blocks: Block[] = [
      { id: 'video', type: 'core/video', data: { source: 'youtube', title: 'Video' } },
      { id: 'audio', type: 'core/audio', data: { transcript_label: 'Transcript' } },
      { id: 'played', type: 'core/video', data: { title: 'Video', video_url: 'https://youtu.be/abc' } },
    ];
    expect(canvasEmptyStates(blocks, registry).labels).toEqual({ video: 'Video', audio: 'Audio' });
  });

  it('marks the empty column of Two columns that has content in the other', () => {
    const blocks: Block[] = [{ id: 'cols', type: 'core/columns', data: {}, slots: [[{ id: 'text', type: 'core/heading', data: { text: 'Left' } }], []] }];
    const states = canvasEmptyStates(blocks, registry);
    expect(states.labels).toEqual({});
    expect(states.slots).toEqual({ cols: [{ index: 1, count: 2, label: 'Right' }] });
  });

  it('falls back to a generic call to action', () => {
    expect(emptyStateAction({ id: 's', type: 'core/section', data: {} }, type('core/section'))).toBe('Add blocks inside');
    expect(emptyStateAction({ id: 'p', type: 'core/team_member', data: {} }, type('core/team_member'))).toBe('Add a person');
  });
});

describe('page template blocks in Structure', () => {
  it('splits the template where the page content goes, keeping depth', () => {
    const rows = templateRows([
      { id: 'title', type: 'template/page_title', data: {} },
      { id: 'band', type: 'core/section', data: {}, children: [
        { id: 'slot', type: 'template_content_slot', data: {} },
        { id: 'cta', type: 'core/button', data: { label: 'Book' } },
      ] },
      { id: 'footer-note', type: 'core/text', data: { text: 'Thanks' } },
    ]);
    expect(rows.hasSlot).toBe(true);
    expect(rows.before.map((row) => [row.block.id, row.depth])).toEqual([['title', 0], ['band', 0]]);
    expect(rows.after.map((row) => [row.block.id, row.depth])).toEqual([['cta', 1], ['footer-note', 0]]);
  });

  it('puts every template block before the page content when there is no slot', () => {
    const rows = templateRows([{ id: 'title', type: 'template/page_title', data: {} }]);
    expect(rows).toMatchObject({ hasSlot: false, after: [] });
    expect(rows.before).toHaveLength(1);
  });
});

describe('block library search', () => {
  it('finds blocks by the words people use', () => {
    const find = (query: string) => CORE_BLOCK_TYPES.filter((bt) => blockMatchesSearch(bt, query)).map((bt) => bt.id);
    expect(find('faq')).toContain('core/accordion');
    expect(find('quote')).toContain('core/testimonial');
    expect(find('map')).toContain('core/embed');
    expect(find('price')).toEqual(expect.arrayContaining(['core/pricing_plan', 'core/pricing_table']));
    expect(find('social')).toContain('core/share_buttons');
    expect(find('opening hours')).toContain('core/table');
    expect(find('Two col')).toContain('core/columns');
    expect(find('zzz-nothing')).toEqual([]);
  });
});

describe('preview width', () => {
  it('keeps the width chosen earlier in the session, else Phone on a narrow screen', () => {
    expect(initialPreviewBreakpoint('laptop', true)).toBe('laptop');
    expect(initialPreviewBreakpoint(null, true)).toBe('mobile');
    expect(initialPreviewBreakpoint(null, false)).toBe('desktop');
    expect(initialPreviewBreakpoint('bogus', false)).toBe('desktop');
  });
});

describe('image rows in Structure', () => {
  it('name a media library image by its alt text instead of “content”', () => {
    const src = 'https://app.example.test/api/sites/s/media/abc/content';
    expect(blockSummary({ id: 'i', type: 'core/image', data: { src, alt: 'Studio portrait' } })).toBe('Studio portrait');
    expect(blockSummary({ id: 'i', type: 'core/image', data: { src, alt: '' } })).toBe('');
    expect(blockSummary({ id: 'i', type: 'core/image', data: { src: 'https://cdn.example.test/team.jpg', alt: 'Team' } })).toBe('team.jpg');
  });
});

describe('drag-and-drop announcements', () => {
  const blocks: Block[] = [
    { id: 'blk_cols', type: 'core/columns', name: 'Two columns', data: {}, slots: [[{ id: 'blk_text', type: 'core/heading', data: { text: 'Welcome' } }], []] },
    { id: 'blk_list', type: 'core/accordion', data: { items: [] } },
  ];
  const say = blockDndAnnouncements(blocks, registry);
  const active = (id: string) => ({ id }) as never;

  it('names blocks and places instead of internal ids', () => {
    expect(say.onDragStart({ active: active('blk_text') })).toBe('Picked up “Welcome”.');
    expect(say.onDragOver({ active: active('blk_text'), over: active('block:blk_cols:slot:1') })).toBe('“Welcome” is in Right of “Two columns”.');
    expect(say.onDragEnd({ active: active('lib:core/image'), over: active('root') })).toBe('New Image block was dropped on the page.');
    expect(say.onDragEnd({ active: active('blk_text'), over: active('blk_list') })).toBe('“Welcome” was dropped at “Accordion”.');
    expect(say.onDragCancel({ active: active('blk_text'), over: null })).toBe('Moving “Welcome” was cancelled.');
    for (const text of [say.onDragOver({ active: active('blk_text'), over: null }), say.onDragEnd({ active: active('blk_text'), over: null })]) {
      expect(text).not.toMatch(/blk_/);
    }
  });
});

describe('countAllBlocks', () => {
  it('counts blocks inside containers and slots', async () => {
    const { countAllBlocks } = await import('../../components/BlockPageEditor');
    const leaf = (id: string) => ({ id, type: 'core/text', data: {} });
    expect(countAllBlocks([])).toBe(0);
    expect(countAllBlocks([
      { id: 's', type: 'core/section', data: {}, children: [leaf('a'), leaf('b')] },
      { id: 'c', type: 'core/columns', data: {}, slots: [[leaf('l')], [leaf('r1'), leaf('r2')]] },
    ] as never)).toBe(7);
  });
});

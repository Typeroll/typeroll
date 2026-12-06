// The media library's live counts and preparation box, and how a gallery
// picture without its own alt text is named in the inspector.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CORE_BLOCK_TYPES, type FieldDefinition, type Media } from '@typeroll/shared';
import { libraryFiles, mediaCountLabel, preparationSummary } from '../../lib/media/library-status';
import { arrayItemMediaField, arrayItemTitle } from '../../lib/array-field-ops';
import { forgetMediaRecords, knownMedia, loadMediaRecord, mediaAddressName, rememberMedia } from '../../lib/media/media-records';

describe('media library counts', () => {
  it('counts the files the library shows, as the filter does', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'old', replacement_media_id: 'b' }] as Media[];
    expect(libraryFiles(items).map(item => item.id)).toEqual(['a', 'b']);
    expect(mediaCountLabel(1)).toBe('1 item');
    expect(mediaCountLabel(17)).toBe('17 items');
  });
});

describe('preparationSummary', () => {
  it('is quiet when everything is prepared', () => {
    expect(preparationSummary({ state: 'complete', completed: 2, total: 2, error: null })).toEqual({
      tone: 'done', title: 'Images prepared', detail: 'Web versions are ready and are reused when you publish.' });
  });

  it('shows progress neutrally, and does not claim 0 ready while the engine starts', () => {
    expect(preparationSummary({ state: 'running', completed: 3, total: 9, error: null })).toMatchObject({ tone: 'working', detail: expect.stringMatching(/^3 of 9 files ready\./) });
    expect(preparationSummary({ state: 'running', completed: 0, total: 9, error: null }).detail).toMatch(/^Starting the build engine for 9 files\./);
    // A finished round's numbers do not describe the next batch.
    expect(preparationSummary({ state: 'queued', completed: 2, total: 2, error: null }).detail).toMatch(/^Preparation starts shortly after the last upload\./);
  });

  it('asks for attention when preparation failed, waits for setup or skipped a picture', () => {
    expect(preparationSummary({ state: 'failed', completed: 0, total: 3, error: 'Image preparation stopped.' })).toMatchObject({ tone: 'attention', detail: 'Image preparation stopped.' });
    expect(preparationSummary({ state: 'waiting', completed: 0, total: 0, error: 'Connect media storage.' }).tone).toBe('attention');
    expect(preparationSummary({ state: 'complete', completed: 1, total: 2, error: null, unreadable_media: ['m1'] })).toMatchObject({ tone: 'attention', detail: expect.stringContaining('1 picture could not be read') });
  });
});

describe('gallery item titles', () => {
  const gallery = CORE_BLOCK_TYPES.find(type => type.id === 'core/gallery')!.schema!.find(field => field.name === 'items') as FieldDefinition;
  afterEach(() => { forgetMediaRecords(); vi.unstubAllGlobals(); });

  it('names a picture without alt or caption by its library alt text, else its file name', () => {
    expect(arrayItemMediaField(gallery)).toBe('src');
    const label = (address: unknown) => address === '/a' ? 'Föreningens brygga vid sjön i kvällsljus' : address === '/b' ? 'IMG_2041.jpg' : null;
    expect(arrayItemTitle(gallery, { src: '/a', alt: '' }, 0, label)).toBe('Föreningens brygga vid sjön i kvällsljus');
    expect(arrayItemTitle(gallery, { src: '/b' }, 1, label)).toBe('IMG_2041.jpg');
    // The block's own alt text still names it, and an empty item stays numbered.
    expect(arrayItemTitle(gallery, { src: '/a', alt: 'Bryggan' }, 0, label)).toBe('Bryggan');
    expect(arrayItemTitle(gallery, {}, 2, label)).toBe('Item 3');
    expect(arrayItemTitle(gallery, { src: '/a' }, 0)).toBe('Item 1');
  });

  it('loads a library record once per address and names addresses outside the library by their file', async () => {
    const address = 'https://cms.example.com/api/sites/site/media/m1/content';
    const record = { id: 'm1', cdn_url: address, filename: 'IMG_2042.jpg', alt_text: 'Bryggan' } as Media;
    const fetcher = vi.fn(async () => Response.json(record)); vi.stubGlobal('fetch', fetcher);
    const [first, second] = await Promise.all([loadMediaRecord('site', address), loadMediaRecord('site', address)]);
    expect(first).toEqual(record); expect(second).toEqual(record);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/sites/site/media/m1');
    expect(knownMedia(address)).toEqual(record);
    // Another site's address is not read.
    expect(await loadMediaRecord('other', address)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    rememberMedia({ id: 'm2', cdn_url: '/api/sites/site/media/m2/content', filename: 'chosen.jpg' } as Media);
    expect(knownMedia('/api/sites/site/media/m2/content')?.filename).toBe('chosen.jpg');
    expect(mediaAddressName('https://cdn.example.com/media/abc/IMG%202041.jpg')).toBe('IMG 2041.jpg');
    expect(mediaAddressName(address)).toBeNull();
    expect(mediaAddressName('')).toBeNull();
  });
});

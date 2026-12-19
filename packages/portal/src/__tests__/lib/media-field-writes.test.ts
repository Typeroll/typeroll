import { beforeEach, describe, expect, it } from 'vitest';
import { isMediaAddress, paths, type Page } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createPage } from '../../lib/page-create';
import { applyContentWrite } from '../../lib/content-write';
import { duplicatePage } from '../../lib/page-manage';
import { commitWorkingCopy, mergeWorkingCopy } from '../../lib/working-copy';
import { defineSiteFields, updateSiteFieldValues } from '../../lib/site-fields-write';
import { savePageTemplate } from '../../lib/page-template-service';

const ctx = { orgId: 'org', siteId: 'site', versionId: 'main' };
const id = 'e571a3ed-8890-4d49-8fd7-0710518e162a';
const pdf = 'a0c1a3ed-8890-4d49-8fd7-0710518e1111';
const address = (media: string) => `https://cms.example.com/api/sites/site/media/${media}/content`;
const mediaPath = (media: string) => `${paths.media('org', 'site')}/${media}`;
const page = (pageId: string) => getStore().getDoc<Page>(paths.page('org', 'site', pageId, 'main'));

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Synthetic' });
  await getStore().setDoc(paths.version('org', 'site', 'main'), { kind: 'main' });
  await getStore().setDoc(mediaPath(id), { filename: 'player.jpg', mime_type: 'image/jpeg', cdn_url: address(id), r2_key: 'k', storage: { state: 'ready' } });
  await getStore().setDoc(mediaPath(pdf), { filename: 'rules.pdf', mime_type: 'application/pdf', cdn_url: address(pdf), r2_key: 'k', storage: { state: 'ready' } });
  await getStore().setDoc(paths.contentType('org', 'site', 'news', 'main'), { id: 'news', name: 'news', label_singular: 'News', label_plural: 'News', route_template: '/news/{slug}', fields: [
    { name: 'category', type: 'text', label: 'Category' },
    { name: 'image', type: 'image', label: 'Image' },
    { name: 'document', type: 'file', label: 'Document' },
    { name: 'gallery', type: 'array', label: 'Gallery', fields: [{ name: 'src', type: 'image', label: 'Image' }, { name: 'caption', type: 'text', label: 'Caption' }] },
  ] });
});

const create = (input: Partial<Page>) => createPage(ctx, { title: 'Player returns', content_type: 'news', ...input }, 'agent', 'synthetic');

describe('media ids in a page\'s image fields', () => {
  it('stores the file\'s address, in nested rows and the sharing image too', async () => {
    const { page: created } = await create({ og_image: id, fields: { category: 'Herr', image: id, document: pdf, gallery: [{ src: id, caption: id }] } });
    expect(await page(created.id)).toMatchObject({ og_image: address(id), fields: { image: address(id), document: address(pdf), category: 'Herr',
      // A text field may hold anything, an id included.
      gallery: [{ src: address(id), caption: id }] } });
  });

  it('resolves an id in an update and keeps the other fields', async () => {
    const { page: created } = await create({ fields: { category: 'Herr' } });
    await applyContentWrite(ctx, { kind: 'page', id: created.id }, { fields: { image: id } }, { updatedBy: 'api-key:x', save: true });
    expect((await page(created.id))!.fields).toMatchObject({ category: 'Herr', image: address(id) });
  });

  it.each([['an unknown id', '11111111-8890-4d49-8fd7-0710518e162a'], ['a file name', 'player.jpg'], ['a description', 'A picture of the player']])('refuses %s and names the field', async (_name, value) => {
    await expect(create({ fields: { image: value } })).rejects.toMatchObject({ status: 400, code: 'invalid_field_value', message: expect.stringContaining('fields.image'), details: { path: 'fields.image', value } });
    const { page: created } = await create({ fields: { category: 'Herr' } });
    await expect(applyContentWrite(ctx, { kind: 'page', id: created.id }, { fields: { image: value } }, { updatedBy: 'api-key:x', save: true })).rejects.toMatchObject({ code: 'invalid_field_value' });
    expect((await page(created.id))!.fields!.image).toBeUndefined();
  });

  it.each([['its id', pdf], ['its address', address(pdf)]])('refuses a PDF in an image field, by %s', async (_name, value) => {
    await expect(create({ fields: { image: value } })).rejects.toMatchObject({ status: 400, code: 'invalid_field_value', message: expect.stringContaining('rules.pdf is application/pdf') });
  });

  it('refuses an id whose file is not ready, as for an address', async () => {
    await getStore().updateDoc(mediaPath(id), { storage: { state: 'uploading' } });
    await expect(create({ fields: { image: id } })).rejects.toMatchObject({ status: 409, code: 'media_not_ready', details: { media_id: id, state: 'pending' } });
  });

  it('leaves addresses, data URLs and empty values as they are', async () => {
    for (const image of ['https://images.example.com/a.jpg', '/media/a.jpg', 'data:image/png;base64,AAAA', '', address(id)]) {
      const { page: created } = await create({ fields: { image } });
      expect((await page(created.id))!.fields!.image).toBe(image);
    }
  });

  it('keeps older content editable and repairs a stored id on the next save', async () => {
    await getStore().setDoc(paths.page('org', 'site', 'old', 'main'), { title: 'Old', slug: 'old', status: 'published', content_type: 'news', fields: { image: 'player.jpg', gallery: [{ src: id }] } });
    await applyContentWrite(ctx, { kind: 'page', id: 'old' }, { fields: { image: 'player.jpg', gallery: [{ src: id }], category: 'Herr' } }, { updatedBy: 'api-key:x', save: true });
    expect((await page('old'))!.fields).toMatchObject({ image: 'player.jpg', category: 'Herr', gallery: [{ src: address(id) }] });
  });

  it('duplicates a page that holds an older value', async () => {
    await getStore().setDoc(paths.page('org', 'site', 'old', 'main'), { title: 'Old', slug: 'old', status: 'published', content_type: 'news', fields: { image: 'player.jpg' } });
    const { page: copy } = await duplicatePage(ctx, 'old', {}, 'portal', 'synthetic');
    expect((await page(copy.id))!.fields).toMatchObject({ image: 'player.jpg' });
  });

  it('saves a draft an older release stored with an id', async () => {
    await getStore().setDoc(paths.page('org', 'site', 'old', 'main'), { title: 'Old', slug: 'old', status: 'draft', content_type: 'news', fields: {} });
    await getStore().setDoc(paths.workingCopy('org', 'site', 'page--old', 'main'), { kind: 'page', target_id: 'old', fields: { fields: { image: id } }, updated_at: new Date().toISOString() });
    expect(await commitWorkingCopy(ctx, { kind: 'page', id: 'old' }, 'synthetic')).toMatchObject({ committed: true });
    expect((await page('old'))!.fields).toMatchObject({ image: address(id) });
  });
});

describe('media ids in blocks, templates and site fields', () => {
  const image = (src: string) => [{ id: 'row', type: 'core/container', data: {}, children: [{ id: 'photo', type: 'core/image', data: { src, alt: 'Player' } }] }];

  it('resolves an image block wherever it sits and refuses what is no image', async () => {
    const { page: created } = await create({ blocks: image(id) });
    expect((await page(created.id))!.blocks).toMatchObject(image(address(id)));
    const draft = await mergeWorkingCopy(ctx, { kind: 'partial', id: 'promo' }, { blocks: image(id) });
    expect(draft.fields.blocks).toMatchObject(image(address(id)));
    await expect(mergeWorkingCopy(ctx, { kind: 'page', id: created.id }, { blocks: image('player.jpg') })).rejects.toMatchObject({ status: 400, code: 'invalid_field_value', details: { path: 'blocks[0].children[0].data.src' } });
  });

  it('resolves an id in a page template', async () => {
    const saved = await savePageTemplate(ctx, 'article', { label: 'Article', blocks: image(id) }, true);
    expect(saved.blocks).toMatchObject(image(address(id)));
  });

  it('resolves and refuses in site fields', async () => {
    const options = { permission: 'admin' as const, updatedBy: 'synthetic' };
    await defineSiteFields(ctx, [{ id: 'brand', label: 'Brand', fields: [{ name: 'badge', type: 'image', label: 'Badge' }] }], options);
    expect((await updateSiteFieldValues(ctx, { badge: id }, options)).values).toEqual({ badge: address(id) });
    await expect(updateSiteFieldValues(ctx, { badge: 'badge.svg' }, options)).rejects.toMatchObject({ status: 400, errors: [{ path: 'badge' }] });
  });
});

it('tells an address from an id, a file name and text', () => {
  for (const value of ['', 'https://a.example/b.jpg', '//a.example/b.jpg', '/b.jpg', 'images/b.jpg', 'data:image/gif;base64,R0', '{{ item.image }}']) expect(isMediaAddress(value), value).toBe(true);
  for (const value of [id, 'b.jpg', 'hero', 'Not an image: a note']) expect(isMediaAddress(value), value).toBe(false);
});

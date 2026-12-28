// The line under an answer that says what the assistant changed, with a link
// to where a person continues (lib/chat/actions.ts).

import { describe, expect, it } from 'vitest';
import { chatActionFor } from '../../lib/chat/actions';
import { chatActionEditLink } from '../../lib/chat-action-links';

const SITE = 'my-site';
const act = (tool: string, args: Record<string, unknown> = {}, answer: unknown = { ok: true }) =>
  chatActionFor(SITE, tool, args, typeof answer === 'string' ? answer : JSON.stringify(answer))!;

describe('chatActionFor', () => {
  it('links a page write to the page editor, by page_id', () => {
    expect(act('update_page', { page_id: 'about', title: 'About us' })).toEqual({
      type: 'update_page', description: 'Update page', target: 'about', item: { type: 'page', id: 'about' }, href: '/app/sites/my-site/pages/about', link_label: 'Edit page',
    });
    expect(act('add_faq_schema', { page_id: 'faq', items: [] })).toMatchObject({ type: 'add_faq_schema', target: 'faq', href: '/app/sites/my-site/pages/faq' });
    expect(act('commit_working_copy', { page_id: 'about' })).toMatchObject({ description: 'Commit working copy', href: '/app/sites/my-site/pages/about' });
  });

  it('links a block write to the container its target names', () => {
    expect(act('update_block', { target: { kind: 'partial', id: 'header' }, block_id: 'b1' })).toEqual({
      type: 'update_block', description: 'Update block', target: 'header', item: { type: 'partial', id: 'header' }, href: '/app/sites/my-site/partials/header', link_label: 'Edit global block',
    });
    expect(act('add_block', { target: { kind: 'page', id: 'home' }, block: { type: 'core/heading' } })).toMatchObject({ target: 'home', href: '/app/sites/my-site/pages/home', link_label: 'Edit page' });
    expect(act('move_block', { target: { kind: 'template', id: 'article' }, block_id: 'b1' })).toMatchObject({ target: 'article', href: '/app/sites/my-site/templates/article', link_label: 'Edit template' });
    // The target wins over a page_id sent beside it.
    expect(act('update_block', { target: { kind: 'partial', id: 'footer' }, page_id: 'home' })).toMatchObject({ target: 'footer', href: '/app/sites/my-site/partials/footer' });
  });

  it('links a block write without a target to its page', () => {
    expect(act('update_block', { page_id: 'home', block_id: 'b1' })).toMatchObject({ target: 'home', href: '/app/sites/my-site/pages/home' });
    // A target of a kind without an editor of its own, or without an id, falls back the same way.
    expect(act('update_block', { target: { kind: 'page' }, page_id: 'home' })).toMatchObject({ target: 'home' });
  });

  it('takes the id of a created page from the answer', () => {
    expect(act('create_page', { title: 'Contact' }, { page: { id: 'contact', title: 'Contact' } })).toMatchObject({ type: 'create_page', target: 'contact', href: '/app/sites/my-site/pages/contact', link_label: 'Edit page' });
    expect(act('create_page', { title: 'Contact' }, { id: 'contact-2' })).toMatchObject({ target: 'contact-2', href: '/app/sites/my-site/pages/contact-2' });
    expect(act('clone_page', { id: 'source' }, { page: { id: 'copy' } })).toMatchObject({ target: 'copy' });
  });

  it('gives a page write it cannot place a line without a link', () => {
    const action = act('create_page', { title: 'Contact' }, { ok: true });
    expect(action).toEqual({ type: 'create_page', description: 'Create page' });
  });

  it('links a menu, the site fields, a block type, a snippet, a global block and a page template to their editors', () => {
    expect(act('update_menu', { menu_id: 'main', items: [] })).toMatchObject({ target: 'main', href: '/app/sites/my-site/menus/main', link_label: 'Edit menu' });
    expect(act('add_menu_item', { menu_id: 'footer menu' })).toMatchObject({ target: 'footer menu', href: '/app/sites/my-site/menus/footer%20menu' });
    expect(act('update_site_fields', { values: { phone: '08-123' } })).toEqual({ type: 'update_site_fields', description: 'Update site fields', item: { type: 'site_fields' }, href: '/app/sites/my-site/site-fields', link_label: 'Edit site fields' });
    expect(act('update_block_type', { id: 'pricing', label: 'Pricing' })).toMatchObject({ target: 'pricing', href: '/app/sites/my-site/blocks?type=pricing', link_label: 'Edit block type' });
    expect(act('update_snippet', { snippet_id: 'hours' })).toMatchObject({ target: 'hours', href: '/app/sites/my-site/snippets#hours', link_label: 'Edit snippet' });
    expect(act('update_partial', { partial_id: 'header' })).toMatchObject({ target: 'header', href: '/app/sites/my-site/partials/header' });
    expect(act('update_page_template', { template_id: 'article' })).toMatchObject({ target: 'article', href: '/app/sites/my-site/templates/article', link_label: 'Edit template' });
  });

  it('gives a removed item a line and no link', () => {
    for (const [tool, args, target, type] of [
      ['delete_page', { page_id: 'old' }, 'old', 'page'], ['delete_menu', { menu_id: 'main' }, 'main', 'menu'], ['delete_partial', { partial_id: 'promo' }, 'promo', 'partial'],
      ['delete_block_type', { id: 'pricing' }, 'pricing', 'block_type'], ['delete_snippet', { snippet_id: 'hours' }, 'hours', 'snippet'], ['delete_page_template', { template_id: 'article' }, 'article', 'page_template'],
    ] as const) {
      const action = act(tool, args);
      expect(action, tool).toEqual({ type: tool, description: `${tool.charAt(0).toUpperCase()}${tool.slice(1).replace(/_/g, ' ')}`, target, item: { type, id: target } });
      expect(chatActionEditLink(action, SITE), tool).toBeNull();
    }
    // Removing a block changes a page that is still there.
    expect(act('remove_block', { target: { kind: 'page', id: 'home' }, block_id: 'b1' })).toMatchObject({ href: '/app/sites/my-site/pages/home' });
  });

  it('gives a change it cannot place a line without a link', () => {
    expect(act('create_redirect', { from_path: '/old', to_path: '/new' })).toEqual({ type: 'create_redirect', description: 'Create redirect' });
    expect(act('update_menu', {})).toEqual({ type: 'update_menu', description: 'Update menu' });
  });

  it('passes on a preview address only when it is http or https', () => {
    expect(act('update_page', { page_id: 'home' }, { page: { id: 'home', preview_url: 'https://preview.test/p/abc' } }).preview_url).toBe('https://preview.test/p/abc');
    expect(act('get_page_preview', { page_id: 'home' }, { preview_url: 'http://localhost:4321/preview/home' }).preview_url).toBe('http://localhost:4321/preview/home');
    for (const address of ['javascript:alert(1)', '/preview/home', 'data:text/html,<script>1</script>', ' ', 7, null, 'ftp://files.test/a']) {
      expect(act('update_page', { page_id: 'home' }, { preview_url: address }), String(address)).not.toHaveProperty('preview_url');
      expect(act('update_page', { page_id: 'home' }, { page: { preview_url: address } }), String(address)).not.toHaveProperty('preview_url');
    }
  });

  it('still names the change when the answer is not JSON, a list or empty', () => {
    for (const answer of ['Saved.', '', '[1,2]', 'null', '"text"', '{broken']) {
      expect(act('update_page', { page_id: 'about' }, answer), answer).toEqual({ type: 'update_page', description: 'Update page', target: 'about', item: { type: 'page', id: 'about' }, href: '/app/sites/my-site/pages/about', link_label: 'Edit page' });
    }
    expect(act('create_page', { title: 'Contact' }, 'Created.')).toEqual({ type: 'create_page', description: 'Create page' });
  });

  it('never links outside the portal\'s editors, whatever id it is given', () => {
    const action = act('update_page', { page_id: '../../admin?x=1#y' });
    expect(action.href).toBe('/app/sites/my-site/pages/..%2F..%2Fadmin%3Fx%3D1%23y');
    expect(chatActionFor('a/b', 'update_page', { page_id: 'p' }, '{}')!.href).toBe('/app/sites/a%2Fb/pages/p');
    expect(chatActionEditLink(action, SITE)).toEqual({ href: action.href, link_label: 'Edit page' });
  });

  it('ignores ids that are not text', () => {
    expect(act('update_page', { page_id: 7 })).toEqual({ type: 'update_page', description: 'Update page' });
    expect(act('update_block', { target: 'home' })).toEqual({ type: 'update_block', description: 'Update block' });
  });

  describe('what was changed (`item`)', () => {
    it('names a created page template and a created content type, which the answer or the arguments identify', () => {
      // "Create page template" and "Create content type" said nothing a client could open.
      expect(act('create_page_template', { name: 'Article', blocks: [] }, { template: { id: 'article', name: 'Article' } })).toEqual({
        type: 'create_page_template', description: 'Create page template', target: 'article', item: { type: 'page_template', id: 'article' },
        href: '/app/sites/my-site/templates/article', link_label: 'Edit template',
      });
      expect(act('create_page_template', { name: 'Article', id: 'news-article' }, { template: { id: 'news-article' } }).item).toEqual({ type: 'page_template', id: 'news-article' });
      expect(act('create_content_type', { name: 'events', label_singular: 'Event' }, { content_type: { id: 'events' } })).toEqual({
        type: 'create_content_type', description: 'Create content type', target: 'events', item: { type: 'content_type', id: 'events' },
      });
      expect(act('update_content_type', { name: 'events', patch: {} }).item).toEqual({ type: 'content_type', id: 'events' });
      expect(act('delete_content_type', { name: 'events' }).item).toEqual({ type: 'content_type', id: 'events' });
    });

    it('names every kind of item by the id the API uses for it', () => {
      const cases: Array<[string, Record<string, unknown>, unknown, { type: string; id?: string }]> = [
        ['create_page', { title: 'Contact' }, { page: { id: 'contact' } }, { type: 'page', id: 'contact' }],
        ['update_block', { target: { kind: 'template', id: 'article' }, block_id: 'b1' }, {}, { type: 'page_template', id: 'article' }],
        ['commit_working_copy', { target: { kind: 'partial', id: 'header' } }, {}, { type: 'partial', id: 'header' }],
        ['create_free_block', { id: 'promo', name: 'Promo' }, {}, { type: 'partial', id: 'promo' }],
        ['update_block_type', { type_id: 'pricing', label: 'Pricing' }, {}, { type: 'block_type', id: 'pricing' }],
        ['save_block_template', { name: 'Hero' }, { block_template: { id: 'hero' } }, { type: 'block_template', id: 'hero' }],
        ['add_menu_item', { menu_id: 'main', item: {} }, {}, { type: 'menu', id: 'main' }],
        ['update_snippet', { snippet_id: 'hours' }, {}, { type: 'snippet', id: 'hours' }],
        ['update_site_fields', { values: {} }, {}, { type: 'site_fields' }],
        ['update_media', { media_id: 'm1', alt_text: 'A loaf' }, {}, { type: 'media', id: 'm1' }],
        ['generate_image', { prompt: 'A loaf of bread', alt_text: 'A loaf' }, { media_id: 'm9', cdn_url: '/m9' }, { type: 'media', id: 'm9' }],
        ['delete_media', { media_id: 'm1' }, {}, { type: 'media', id: 'm1' }],
        ['create_redirect', { from_path: '/old', to_path: '/new' }, { redirect: { id: 'r1' } }, { type: 'redirect', id: 'r1' }],
        ['create_style', { id: 'card', name: 'Card' }, {}, { type: 'style', id: 'card' }],
        ['update_form', { form_id: 'contact', patch: {} }, {}, { type: 'form', id: 'contact' }],
        ['create_taxonomy_term', { taxonomy: 'topics', label: 'Bread' }, {}, { type: 'taxonomy', id: 'topics' }],
        ['update_site_settings', { tagline: 'Fresh daily' }, {}, { type: 'settings' }],
        ['set_site_fonts', { heading: 'Inter' }, {}, { type: 'settings' }],
        ['create_branch', { name: 'start-page-redesign' }, { version: { id: 'start-page-redesign' } }, { type: 'branch', id: 'start-page-redesign' }],
        ['merge_branch', { version_id: 'start-page-redesign' }, { merged: 'start-page-redesign' }, { type: 'branch', id: 'start-page-redesign' }],
        // A tool that changes a page through another item names the page.
        ['insert_block_template', { page_id: 'home', template_id: 'hero' }, {}, { type: 'page', id: 'home' }],
        ['make_block_global', { page_id: 'home', block_id: 'b1', name: 'Promo' }, {}, { type: 'page', id: 'home' }],
        ['change_page_content_type', { page_id: 'post', content_type: 'news' }, {}, { type: 'page', id: 'post' }],
      ];
      for (const [tool, args, answer, item] of cases) {
        const action = act(tool, args, answer);
        expect(action.item, tool).toEqual(item);
        // The earlier `target` stays the item's id.
        expect(action.target, tool).toBe(item.id);
      }
    });

    it('gives no item for a change it cannot place', () => {
      for (const [tool, args] of [['create_redirect', { from_path: '/old', to_path: '/new' }], ['update_menu', {}], ['upsert_redirects', { redirects: [] }], ['delete_media_batch', { media_ids: ['a'] }], ['apply_standard_styles', {}], ['delete_form_submission', { form_id: 'f', submission_id: 's' }]] as const) {
        expect(act(tool, args), tool).not.toHaveProperty('item');
      }
    });
  });

  describe('what visitors see of the change (`visibility`)', () => {
    const waiting = { state: 'waiting', message: 'Saved. Waits until the site is published. Visitors see the earlier version until then.', waits_for_publication: [{ kind: 'own_page', id: 'about', title: 'About', address: '/about' }], unsaved_changes: false, live_on_save: false, record: { status: 'published' }, site: { published_at: '2026-12-01T00:00:00.000Z' } };

    it('passes on what the write said: the next publication includes a saved change that waits', () => {
      expect(act('update_page', { page_id: 'about', patch: { title: 'About us' }, save: true }, { page: { id: 'about' }, saved: true, visibility: waiting }).visibility).toEqual({
        state: 'waiting', message: waiting.message, in_next_publication: true, unsaved_changes: false,
      });
      expect(act('commit_working_copy', { target: { kind: 'page', id: 'about' } }, { ok: true, visibility: waiting }).visibility).toMatchObject({ state: 'waiting', in_next_publication: true });
    });

    it('says that nothing waits when visitors already see it, and that a draft is in no publication', () => {
      expect(act('update_page', { page_id: 'news-1' }, { visibility: { state: 'visible', message: 'Visible on the site since 2026-12-01.', waits_for_publication: [], unsaved_changes: false } }).visibility)
        .toEqual({ state: 'visible', message: 'Visible on the site since 2026-12-01.', in_next_publication: false, unsaved_changes: false });
      // Saved before, with a newer change that is still a draft: the publication takes the saved version, not this change.
      expect(act('update_page', { page_id: 'about' }, { saved: false, visibility: { ...waiting, unsaved_changes: true } }).visibility).toMatchObject({ in_next_publication: false, unsaved_changes: true });
      expect(act('create_page', { title: 'Contact' }, { page: { id: 'contact' }, visibility: { state: 'draft', message: 'Draft. Visitors do not see it.', waits_for_publication: [], unsaved_changes: false } }).visibility)
        .toMatchObject({ state: 'draft', in_next_publication: false });
    });

    it('keeps the write’s facts, without its sentences, so the message can be said in the reader’s language', () => {
      const at = '2026-12-01T10:00:00.000Z';
      const facts = {
        state: 'waiting', visible_since: null, shown_in: [], waits_for_publication: [{ kind: 'own_page', id: 'about', title: 'About', address: '/about' }],
        earlier_version_visible: true, live_on_save: false, unsaved_changes: false, settled: true, problem: null, scheduled: null,
        record: { status: 'published', has_own_page: true, deleted: false }, site: { published_at: at, publishing_now: false, version: null },
      };
      const answer = { ...facts, message: waiting.message, something_else: 'not kept' };
      const kept = act('update_page', { page_id: 'about' }, { page: { id: 'about' }, visibility: answer }).visibility!;
      expect(kept).toEqual({ state: 'waiting', message: waiting.message, in_next_publication: true, unsaved_changes: false, facts });
      // An answer that names very many places is kept by its state only: a conversation is stored whole.
      const many = { ...answer, waits_for_publication: Array.from({ length: 400 }, (_, index) => ({ kind: 'page', id: `page-${index}`, title: `Page number ${index}`, address: `/pages/${index}` })) };
      expect(act('update_page', { page_id: 'about' }, { visibility: many }).visibility).toEqual({ state: 'waiting', message: waiting.message, in_next_publication: true, unsaved_changes: false });
    });

    it('is left out when the write did not say: a block edit, a batch, a merge, an answer without a state', () => {
      expect(act('update_block', { page_id: 'home', block_id: 'b1' }, { block: { id: 'b1' }, has_unsaved_changes: true })).not.toHaveProperty('visibility');
      expect(act('batch_update_pages', { updates: [] }, { results: [{ page_id: 'a', ok: true, visibility: waiting }] })).not.toHaveProperty('visibility');
      expect(act('merge_branch', { version_id: 'redesign' }, { merged: 'redesign', visibility: { message: '1 waits until the site is published.' } })).not.toHaveProperty('visibility');
      for (const visibility of [null, 'waiting', [], { state: 'waiting' }, { message: 'Saved.' }, { state: 7, message: 'Saved.' }]) {
        expect(act('update_page', { page_id: 'about' }, { visibility }), JSON.stringify(visibility)).not.toHaveProperty('visibility');
      }
    });
  });

  it('says in which branch a change was made, when it was not made in the conversation\'s own version', () => {
    expect(chatActionFor(SITE, 'update_page', { page_id: 'home' }, '{}', { version: 'start-page-redesign' })).toMatchObject({ version: 'start-page-redesign', item: { type: 'page', id: 'home' } });
    expect(act('update_page', { page_id: 'home' })).not.toHaveProperty('version');
  });
});

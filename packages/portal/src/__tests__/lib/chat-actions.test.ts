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
      type: 'update_page', description: 'Update page', target: 'about', href: '/app/sites/my-site/pages/about', link_label: 'Edit page',
    });
    expect(act('add_faq_schema', { page_id: 'faq', items: [] })).toMatchObject({ type: 'add_faq_schema', target: 'faq', href: '/app/sites/my-site/pages/faq' });
    expect(act('commit_working_copy', { page_id: 'about' })).toMatchObject({ description: 'Commit working copy', href: '/app/sites/my-site/pages/about' });
  });

  it('links a block write to the container its target names', () => {
    expect(act('update_block', { target: { kind: 'partial', id: 'header' }, block_id: 'b1' })).toEqual({
      type: 'update_block', description: 'Update block', target: 'header', href: '/app/sites/my-site/partials/header', link_label: 'Edit global block',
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
    expect(act('update_site_fields', { values: { phone: '08-123' } })).toEqual({ type: 'update_site_fields', description: 'Update site fields', href: '/app/sites/my-site/site-fields', link_label: 'Edit site fields' });
    expect(act('update_block_type', { id: 'pricing', label: 'Pricing' })).toMatchObject({ target: 'pricing', href: '/app/sites/my-site/blocks?type=pricing', link_label: 'Edit block type' });
    expect(act('update_snippet', { snippet_id: 'hours' })).toMatchObject({ target: 'hours', href: '/app/sites/my-site/snippets#hours', link_label: 'Edit snippet' });
    expect(act('update_partial', { partial_id: 'header' })).toMatchObject({ target: 'header', href: '/app/sites/my-site/partials/header' });
    expect(act('update_page_template', { template_id: 'article' })).toMatchObject({ target: 'article', href: '/app/sites/my-site/templates/article', link_label: 'Edit template' });
  });

  it('gives a removed item a line and no link', () => {
    for (const [tool, args, target] of [
      ['delete_page', { page_id: 'old' }, 'old'], ['delete_menu', { menu_id: 'main' }, 'main'], ['delete_partial', { partial_id: 'promo' }, 'promo'],
      ['delete_block_type', { id: 'pricing' }, 'pricing'], ['delete_snippet', { snippet_id: 'hours' }, 'hours'], ['delete_page_template', { template_id: 'article' }, 'article'],
    ] as const) {
      const action = act(tool, args);
      expect(action, tool).toEqual({ type: tool, description: `${tool.charAt(0).toUpperCase()}${tool.slice(1).replace(/_/g, ' ')}`, target });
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
      expect(act('update_page', { page_id: 'about' }, answer), answer).toEqual({ type: 'update_page', description: 'Update page', target: 'about', href: '/app/sites/my-site/pages/about', link_label: 'Edit page' });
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
});

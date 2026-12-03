import { Window } from 'happy-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, renderBlocks, SHARE_BUTTONS_BLOCK, type Block } from '../index.js';

const registry = buildCoreBlockRegistry();
const context = { page: { title: 'Åre & "fjäll"', language: 'sv' }, site: { url: 'https://example.se/' }, pagination: { current: 1, base_url: '/nyheter/are/', trailing_slash: 'never' } };
const render = (data: Record<string, unknown> = {}, ctx: unknown = context) =>
  renderBlocks([{ id: 'b', type: 'core/share_buttons', data } as Block], { registry, renderVersion: 22, context: ctx } as never);

const windows: Window[] = [];
afterEach(async () => { for (const opened of windows.splice(0)) await opened.happyDOM.close(); });
function run(html: string, canonical = 'https://example.se/nyheter/are', clipboard?: { writeText(text: string): Promise<void> }) {
  const window = new Window({ url: 'https://preview.example.test/page' });
  windows.push(window);
  window.document.head.innerHTML = canonical ? `<link rel="canonical" href="${canonical}">` : '';
  window.document.body.innerHTML = html;
  const inits: Array<(el: unknown) => void> = [];
  new Function('window', 'document', 'location', 'navigator', 'setTimeout', SHARE_BUTTONS_BLOCK.script!)(
    Object.assign(window, { TyperollBlocks: { register: (_id: string, init: (el: unknown) => void) => inits.push(init) } }), window.document, window.location, { clipboard }, () => 0);
  const root = window.document.querySelector('[data-block="share_buttons"]')!;
  inits[0]!(root);
  return root as unknown as HTMLElement;
}

describe('core/share_buttons', () => {
  it('links to the page\'s public address without any vendor script', () => {
    const html = render();
    const url = encodeURIComponent('https://example.se/nyheter/are');
    expect(html).toContain(`href="https://www.facebook.com/sharer/sharer.php?u=${url}"`);
    expect(html).toContain(`href="https://x.com/intent/post?url=${url}&amp;text=%C3%85re%20%26%20%22fj%C3%A4ll%22"`);
    expect(html).toContain(`href="https://www.linkedin.com/sharing/share-offsite/?url=${url}"`);
    expect(html).toContain(`href="mailto:?subject=%C3%85re%20%26%20%22fj%C3%A4ll%22&amp;body=${url}"`);
    expect(html).toContain('aria-label="Dela: Facebook"');
    expect(html).not.toMatch(/<script|<iframe|\ssrc=/);
    expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(3);
  });
  it('uses the page\'s own canonical address and never another scheme', () => {
    expect(render({}, { ...context, page: { ...context.page, canonical_url: 'https://other.se/x' } })).toContain(encodeURIComponent('https://other.se/x'));
    expect(render({}, { ...context, page: { ...context.page, canonical_url: 'javascript:alert(1)' } })).not.toContain('javascript');
  });
  it('shows only the chosen services, and nothing without any', () => {
    const html = render({ facebook: false, x: false, copy: false });
    expect([...html.matchAll(/data-share="(\w+)"/g)].map(match => match[1])).toEqual(['linkedin', 'email']);
    expect(render({ facebook: false, x: false, linkedin: false, email: false, copy: false })).toBe('');
  });
  it('escapes the label and the title', () => {
    expect(render({ label: '<img src=x>' }, { ...context, page: { title: '"><script>' } })).not.toMatch(/<img|<script/);
  });
  it('waits for the browser where the build has no address, and then follows the page', () => {
    const html = render({}, { site: { url: 'https://example.se/' } });
    expect(html).toMatch(/^<div[^>]* hidden/);
    const root = run(html, 'https://example.se/kontakt');
    expect(root.hidden).toBe(false);
    expect(root.querySelector('a')!.getAttribute('href')).toContain(encodeURIComponent('https://example.se/kontakt'));
  });
  it('offers copying only where the browser can copy, and says when it has', async () => {
    expect(run(render()).querySelector<HTMLElement>('[data-share="copy"]')!.hidden).toBe(true);
    const copied: string[] = [];
    const root = run(render(), undefined, { writeText: async text => { copied.push(text); } });
    const button = root.querySelector<HTMLElement>('[data-share="copy"]')!;
    expect(button.hidden).toBe(false);
    button.click();
    await Promise.resolve();
    expect(copied).toEqual(['https://example.se/nyheter/are']);
    expect(root.querySelector('[role="status"]')!.textContent).toBe('Länken är kopierad');
  });
});

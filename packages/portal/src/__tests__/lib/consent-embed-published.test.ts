// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "handleDisabledFileLoadingAsSuccess": true}}
import { afterEach, describe, expect, it } from 'vitest';
import { buildConsentRuntime, buildCoreBlockRegistry, renderBlocks, type Block } from '@typeroll/shared';
import { sanitizeBody } from '../../../../site-template/src/lib/sanitize';

// F038, end to end as a published page runs it: the block rendered, the page
// body through the static renderer's sanitizer, then the consent runtime. A
// consent-gated map shows its note until "Accept all" and its iframe with its
// address afterwards, as long as the iframe host is allowed. On a host that is
// not (OpenStreetMap by default) the sanitizer drops the src, which is what
// left an empty 320px box on the audited site.
const registry = buildCoreBlockRegistry();
const site = { language: 'sv', cookie_consent: { enabled: true } };

function publish(html: string, hosts: string[] = []): void {
  const blocks: Block[] = [{ id: 'map', type: 'core/embed', data: { html, consent: 'optional' } } as Block];
  document.body.innerHTML = sanitizeBody(renderBlocks(blocks, { registry, context: { site, page: { language: 'sv' } } } as never), hosts);
  (0, eval)(buildConsentRuntime(false));
}

afterEach(() => {
  document.cookie = 'tr_consent=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  document.body.innerHTML = '';
});

describe('published consent-gated embed', () => {
  it('shows the note in the page language until consent, then the map with its address', () => {
    publish('<iframe title="Karta" height="320" src="https://www.google.com/maps/embed?pb=x"></iframe>');
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.querySelector('[data-tr-consent-placeholder]')?.textContent).toContain('Innehållet visas när du godkänner alla cookies.');

    (window as unknown as { typerollConsent: { set(choice: string): void } }).typerollConsent.set('all');
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('https://www.google.com/maps/embed?pb=x');
    expect(document.querySelector('[data-tr-consent-placeholder]')).toBeNull();
    expect(document.querySelector('[data-block="embed"]')?.getAttribute('data-tr-consent-embed')).toBe('active');
  });

  it('drops the address of an iframe on a host that is not allowed, unless the site allows it', () => {
    const osm = '<iframe title="Karta" height="320" src="https://www.openstreetmap.org/export/embed.html?layer=mapnik"></iframe>';
    publish(osm);
    (window as unknown as { typerollConsent: { set(choice: string): void } }).typerollConsent.set('all');
    expect(document.querySelector('iframe')?.hasAttribute('src')).toBe(false);

    document.cookie = 'tr_consent=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    publish(osm, ['www.openstreetmap.org']);
    (window as unknown as { typerollConsent: { set(choice: string): void } }).typerollConsent.set('all');
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('https://www.openstreetmap.org/export/embed.html?layer=mapnik');
  });
});

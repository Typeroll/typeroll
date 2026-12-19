// @vitest-environment happy-dom
// The preview's note on external embeds sits over the embed instead of in the
// page flow, starts closed, and speaks the page's language.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { previewEmbedHelpScript, previewEmbedHelpText } from '../../lib/preview-embed-help';

const frame = (rect: Partial<DOMRect>) => {
  const iframe = document.createElement('iframe');
  iframe.src = 'https://forms.example.test/embed';
  iframe.title = 'Partner form';
  iframe.getBoundingClientRect = () => ({ top: 100, left: 50, right: 450, bottom: 140, width: 400, height: 40, x: 50, y: 100, toJSON: () => ({}), ...rect }) as DOMRect;
  return iframe;
};

async function install(language: string | undefined, ...frames: HTMLIFrameElement[]): Promise<void> {
  const header = document.createElement('header');
  header.append(...frames);
  document.body.append(header);
  new Function(previewEmbedHelpScript(language))();
  for (let i = 0; i < 3; i++) await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
}

afterEach(() => {
  // A fresh body: the observers an earlier install left behind watch the old one.
  document.documentElement.replaceChild(document.createElement('body'), document.body);
  vi.restoreAllMocks();
});

describe('preview embed note', () => {
  it('is a closed icon over the embed, outside the page flow', async () => {
    const iframe = frame({});
    await install('en', iframe);
    const host = document.querySelector<HTMLElement>('[data-preview-embed-help]')!;
    expect(host).not.toBeNull();
    // Not a sibling in the embed's container: the container keeps its published height.
    expect(iframe.parentElement!.children).toHaveLength(1);
    expect(host.parentElement).toBe(document.body);
    expect(host.style.getPropertyValue('position')).toBe('absolute');
    expect(host.style.getPropertyPriority('position')).toBe('important');
    // Over the embed's top right corner, in document coordinates.
    expect(host.style.getPropertyValue('top')).toBe('104px');
    expect(host.style.getPropertyValue('left')).toBe('418px');
    const details = host.shadowRoot!.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(host.shadowRoot!.querySelector('summary')!.textContent).toContain('External content in preview · forms.example.test');
    expect(host.shadowRoot!.textContent).toContain('Typeroll cannot confirm');
  });

  it('speaks the page language, and English where it has no translation', async () => {
    await install('sv-SE', frame({}));
    const swedish = document.querySelector<HTMLElement>('[data-preview-embed-help]')!.shadowRoot!;
    expect(swedish.querySelector('summary')!.textContent).toContain('Externt innehåll i förhandsvisningen');
    expect(swedish.querySelector('a')!.textContent).toBe('Öppna leverantören separat');
    expect(previewEmbedHelpText('xx').external).toBe('External content in preview');
    expect(previewEmbedHelpText(undefined)).toEqual(previewEmbedHelpText('en'));
  });

  it('asks in the note before it reloads the embed', async () => {
    const iframe = frame({});
    await install('en', iframe);
    const shadow = document.querySelector<HTMLElement>('[data-preview-embed-help]')!.shadowRoot!;
    const reloads = vi.spyOn(iframe, 'src', 'set');
    const [reload, cancel, accept] = shadow.querySelectorAll('button');
    const question = shadow.querySelector<HTMLElement>('[role="group"]')!;
    expect(question.hidden).toBe(true);
    reload!.click();
    expect(question.hidden).toBe(false);
    expect(question.textContent).toContain('Any unsent form answers may be lost.');
    cancel!.click();
    expect(question.hidden).toBe(true);
    expect(reloads).not.toHaveBeenCalled();
    reload!.click();
    accept!.click();
    expect(reloads).toHaveBeenCalledOnce();
  });

  it('names an embed without a visible area', async () => {
    await install('en', frame({ height: 0, bottom: 100 }));
    const shadow = document.querySelector<HTMLElement>('[data-preview-embed-help]')!.shadowRoot!;
    expect(shadow.querySelector('summary')!.textContent).toContain('No visible embed · forms.example.test');
    expect(shadow.querySelector('details')!.open).toBe(false);
  });

  it('keeps the translated words inside their script element', () => {
    expect(previewEmbedHelpScript('en')).not.toContain('</');
  });
});

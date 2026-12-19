// @vitest-environment happy-dom
// The in-page question before a publication: what it says and how it answers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { publicationConfirmation, unsavedConfirmation } from '../../components/publishConfirmation';
import { confirmInPage } from '../../lib/confirm-dialog';
import { startPublication } from '../../components/startPublication';

const temporary = 'https://site-1d26113688340fae.sites.example.com';
const open = () => document.querySelector<HTMLDialogElement>('dialog[data-confirmation]');
const buttons = () => [...open()!.querySelectorAll('button')];

afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals(); });

describe('publicationConfirmation', () => {
  it('names the test address of a site without a live domain, without calling it production', () => {
    const text = publicationConfirmation({ production: false, live_domains: [], targets: [temporary] });
    expect(text.title).toBe('Publish the site?');
    expect(text.body[0]).toBe('The site is published at its test address site-1d26113688340fae.sites.example.com. This is not a live website yet: only people who have the address see it.');
    expect(text.body.join(' ')).not.toMatch(/production/i);
    expect(text.confirmLabel).toBe('Publish');
    expect(text.live).toBeUndefined();
  });

  it('names the live domain and the other addresses it updates', () => {
    const text = publicationConfirmation({ production: true, live_domains: ['https://www.example.com'], targets: ['https://www.example.com', temporary] });
    expect(text.title).toBe('Publish to your live website www.example.com?');
    expect(text.body[0]).toBe('Visitors of www.example.com see the saved content as soon as the publication finishes. It also updates site-1d26113688340fae.sites.example.com.');
    expect(text.confirmLabel).toBe('Publish to www.example.com');
    expect(text.live).toBe(true);
  });

  it('says what happens when the address is not known', () => {
    expect(publicationConfirmation(undefined).body[0]).toBe('The site is published with its saved content.');
  });

  it('lists the unsaved edits it leaves out', () => {
    expect(unsavedConfirmation([{ kind: 'page', id: 'home' }]).items).toEqual(['page: home']);
  });
});

describe('confirmInPage', () => {
  it('opens a labelled modal dialog and resolves true on the confirming button', async () => {
    const opener = document.createElement('button');
    document.body.append(opener); opener.focus();
    const answer = confirmInPage(publicationConfirmation({ production: false, live_domains: [], targets: [temporary] }));
    const dialog = open()!;
    expect(dialog.open).toBe(true);
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Publish the site?');
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)!.textContent).toContain('test address');
    expect(document.activeElement).toBe(buttons()[1]);
    buttons()[1].click();
    await expect(answer).resolves.toBe(true);
    expect(open()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('resolves false on Cancel, Escape and a tap on the backdrop', async () => {
    const text = publicationConfirmation(null);
    let answer = confirmInPage(text);
    buttons()[0].click();
    await expect(answer).resolves.toBe(false);
    answer = confirmInPage(text);
    open()!.dispatchEvent(new Event('cancel', { cancelable: true }));
    await expect(answer).resolves.toBe(false);
    answer = confirmInPage(text);
    open()!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await expect(answer).resolves.toBe(false);
    // A click inside the box is not a click on the backdrop.
    answer = confirmInPage(text);
    open()!.querySelector('p')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(open()).not.toBeNull();
    buttons()[1].click();
    await expect(answer).resolves.toBe(true);
  });

  it('returns focus to the control that asked, also when it lost focus meanwhile', async () => {
    const control = document.createElement('button');
    document.body.append(control);
    const answer = confirmInPage(publicationConfirmation(null), control);
    buttons()[0].click();
    await answer;
    expect(document.activeElement).toBe(control);
  });

  it('gives Cancel the first focus before publishing to a live website', async () => {
    const answer = confirmInPage(publicationConfirmation({ production: true, live_domains: ['https://www.example.com'], targets: ['https://www.example.com'] }));
    expect(document.activeElement?.textContent).toBe('Cancel');
    buttons()[0].click();
    await answer;
  });
});

describe('startPublication', () => {
  const setup = { ready: true, mode: 'hosted' as const, required: [], publication: { production: false, live_domains: [], targets: [temporary] } };

  it('asks in the page, never with confirm(), and posts only after the confirmation', async () => {
    const posts: unknown[] = [];
    vi.stubGlobal('confirm', vi.fn(() => { throw new Error('native confirm'); }));
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { posts.push(JSON.parse(String(init.body))); return new Response(JSON.stringify({ jobId: 'job' }), { status: 200 }); }));
    const onConfirmed = vi.fn();
    const started = startPublication('s', setup, { onConfirmed });
    await Promise.resolve();
    expect(posts).toEqual([]);
    expect(onConfirmed).not.toHaveBeenCalled();
    // A second tap while the question is open does not ask again.
    await expect(startPublication('s', setup)).resolves.toEqual({ cancelled: true });
    expect(document.querySelectorAll('dialog').length).toBe(1);
    buttons()[1].click();
    await expect(started).resolves.toEqual({ jobId: 'job', alreadyRunning: false });
    expect(onConfirmed).toHaveBeenCalledOnce();
    expect(posts).toEqual([{ environment: 'production' }]);
  });

  it('asks again in the page when the site went live after the page loaded', async () => {
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return body.confirm_live_domains
        ? new Response(JSON.stringify({ jobId: 'job' }), { status: 200 })
        : new Response(JSON.stringify({ code: 'live_domain_confirmation_required', live_domains: ['https://www.example.com'], targets: ['https://www.example.com'] }), { status: 409 });
    }));
    const started = startPublication('s', setup);
    await Promise.resolve();
    buttons()[1].click();
    await vi.waitFor(() => expect(open()?.querySelector('h2')?.textContent).toBe('Publish to your live website www.example.com?'));
    buttons()[1].click();
    await expect(started).resolves.toEqual({ jobId: 'job', alreadyRunning: false });
    expect(posts).toEqual([{ environment: 'production' }, { environment: 'production', confirm_live_domains: true }]);
  });
});

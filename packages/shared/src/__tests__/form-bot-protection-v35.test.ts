// Render version 35 forms: a honeypot field, an empty Turnstile slot, no
// proof-of-work, and a runtime that fetches a per-page-view ticket and lets
// the forms service choose the Turnstile check.
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry } from '../index.js';
import { renderFormHtml } from '../render-form.js';
import { FORMS_RUNTIME_JS, FORMS_RUNTIME_JS_V35, formsRuntimeJs, formsRuntimeScript } from '../forms-runtime.js';
import type { Form } from '../types.js';

// The page's forms script as the renderer emits it: the runtime, told the submit URLs of the forms on the page.
const formsScript = (w: { document: { querySelectorAll(selector: string): ArrayLike<unknown> } }, renderVersion?: number): string =>
  formsRuntimeScript(renderVersion, Array.from(w.document.querySelectorAll('form'), (form) => (form as { action: string }).action));

const registry = buildCoreBlockRegistry();
const form: Form = {
  id: 'lead', name: 'Lead', created_at: 'x', actions: [],
  steps: [{ id: 'one', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name' } }] }],
};
const embed = { submit_url: 'https://forms.example.test/api/forms/submit', submit_token: 'signed', turnstile_site_key: '0x4AAAAAAAsitekey' };
let open: Window | null = null;
afterEach(async () => { await open?.happyDOM.close(); open = null; });
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('render version 35 markup', () => {
  it('renders a named honeypot, a ticket field and an empty Turnstile slot without a site key or proof-of-work', () => {
    const html = renderFormHtml(form, embed, { registry, renderVersion: 35, pow_bits: 12 });
    expect(html).toContain('<div class="form-hp" aria-hidden="true"><label>Website <input type="text" name="website"');
    expect(html).toContain('name="_ticket"');
    expect(html).toContain('data-tr-turnstile-slot hidden');
    expect(html).not.toContain('0x4AAAAAAAsitekey');
    expect(html).not.toContain('name="_hp"');
    expect(html).toContain('data-pow-bits="0"');
  });

  it('leaves version 34 as it was and previews without protection', () => {
    const v34 = renderFormHtml(form, embed, { registry, renderVersion: 34, pow_bits: 12 });
    expect(v34).toContain('name="_hp"');
    expect(v34).toContain('data-tr-turnstile="0x4AAAAAAAsitekey"');
    expect(v34).toContain('data-pow-bits="12"');
    expect(v34).not.toContain('_ticket');
    const preview = renderFormHtml(form, { ...embed, preview: true, submit_token: null }, { registry, renderVersion: 35 });
    expect(preview).not.toContain('_ticket');
    expect(preview).not.toContain('data-tr-turnstile');
  });

  it('renames the honeypot when the form has a field of that name', () => {
    const withWebsite: Form = { ...form, steps: [{ id: 'one', blocks: [{ id: 'w', type: 'form/url', data: { name: 'website', label: 'Website' } }] }] };
    expect(renderFormHtml(withWebsite, embed, { registry, renderVersion: 35 })).toContain('name="homepage"');
  });

  it('keeps the runtime of every earlier version', () => {
    expect(formsRuntimeJs(34)).toBe(FORMS_RUNTIME_JS);
    expect(formsRuntimeJs(undefined)).toBe(FORMS_RUNTIME_JS);
    expect(formsRuntimeJs(35)).toBe(FORMS_RUNTIME_JS_V35);
  });
});

type Reply = Record<string, unknown> | ((fd: FormData) => Record<string, unknown>);

function page(replies: { ticket: Reply[]; submit: Reply[] }) {
  const window = new Window({ url: 'https://www.customer.test/contact', settings: { disableIframePageLoading: true } });
  open = window;
  window.document.body.innerHTML = renderFormHtml(form, embed, { registry, renderVersion: 35 });
  const calls: Array<{ url: string; body: FormData }> = [];
  window.fetch = (async (url: string, init: RequestInit) => {
    const body = init.body as FormData;
    calls.push({ url: String(url), body });
    const queue = String(url).endsWith('/ticket') ? replies.ticket : replies.submit;
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    const out = typeof next === 'function' ? next(body) : next;
    return new Response(JSON.stringify(out), { status: out.ok === false ? 409 : 200 });
  }) as never;
  window.eval(formsScript(window, 35));
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  const el = window.document.querySelector('form')!;
  (window.document.querySelector('[name=name]') as unknown as { value: string }).value = 'Ada';
  return {
    window, el, calls,
    focus: () => el.dispatchEvent(new window.Event('focusin', { bubbles: true })),
    submit: () => el.dispatchEvent(new window.Event('submit', { cancelable: true })),
    posts: () => calls.filter((c) => c.url.endsWith('/submit')).map((c) => c.body),
    tickets: () => calls.filter((c) => c.url.endsWith('/ticket')),
  };
}

const ticket = (n: number, turnstile: unknown = null) => ({ v: 1, ok: true, ticket: `t1.ticket${n}.sig`, nonce: `nonce-number-${n}-abcdef`, min_submit_ms: 0, expires_in_ms: 7_200_000, turnstile });

describe('render version 35 runtime', () => {
  it('fetches a ticket on first focus from the forms service and sends it with the first step', async () => {
    const p = page({ ticket: [ticket(1)], submit: [{ ok: true, done: true }] });
    p.focus();
    await tick();
    expect(p.tickets()).toHaveLength(1);
    expect(p.tickets()[0]!.url).toBe('https://forms.example.test/api/forms/ticket');
    expect(p.tickets()[0]!.body.get('_token')).toBe('signed');
    p.submit();
    await tick();
    expect(p.posts()[0]!.get('_ticket')).toBe('t1.ticket1.sig');
    expect(p.posts()[0]!.get('website')).toBe('');
    expect(p.posts()[0]!.has('_pow')).toBe(false);
  });

  it('fetches a new ticket and posts again once when the ticket was used or expired', async () => {
    const p = page({ ticket: [ticket(1), ticket(2), ticket(3)], submit: [
      { ok: false, errors: [{ field: null, code: 'ticket_used', message: 'Used' }] },
      { ok: false, errors: [{ field: null, code: 'ticket_expired', message: 'Expired' }] },
    ] });
    p.submit();
    await tick(80);
    expect(p.posts().map((fd) => fd.get('_ticket'))).toEqual(['t1.ticket1.sig', 't1.ticket2.sig']);
    // The second refusal is shown rather than retried again.
    expect(p.window.document.querySelector('.form-toplevel-error')!.textContent).toContain('Expired');
  });

  it("shows the installation's Turnstile frame and takes its answer only from that frame", async () => {
    const p = page({ ticket: [ticket(1, { frame_url: 'https://forms.example.test/api/forms/turnstile-frame?cdata=nonce-number-1-abcdef' })], submit: [{ ok: true, done: true }] });
    p.focus();
    await tick();
    const frame = p.window.document.querySelector('[data-tr-turnstile-slot] iframe') as unknown as HTMLIFrameElement;
    expect(frame).toBeTruthy();
    const src = new URL(frame.getAttribute('src')!);
    expect(src.origin + src.pathname).toBe('https://forms.example.test/api/forms/turnstile-frame');
    expect(src.searchParams.get('origin')).toBe('https://www.customer.test');
    expect(frame.hasAttribute('data-collapsed')).toBe(true);
    const post = (data: unknown, origin: string, source: unknown) =>
      p.window.dispatchEvent(new p.window.MessageEvent('message', { data, origin, source: source as never }));
    // Another frame, or another origin, cannot answer.
    post({ type: 'typeroll:turnstile', event: 'token', token: 'forged' }, 'https://evil.test', frame.contentWindow);
    post({ type: 'typeroll:turnstile', event: 'token', token: 'forged' }, 'https://forms.example.test', p.window);
    post({ type: 'typeroll:turnstile', event: 'interactive' }, 'https://forms.example.test', frame.contentWindow);
    expect(frame.hasAttribute('data-collapsed')).toBe(false);
    p.submit();
    await tick();
    expect(p.posts()).toHaveLength(0);
    post({ type: 'typeroll:turnstile', event: 'token', token: 'real-answer' }, 'https://forms.example.test', frame.contentWindow);
    await tick();
    expect(p.posts()).toHaveLength(1);
    expect(p.posts()[0]!.get('cf-turnstile-response')).toBe('real-answer');
    expect(p.posts()[0]!.get('_ticket')).toBe('t1.ticket1.sig');
  });

  it("renders the site's own widget with the ticket nonce as its cData", async () => {
    const window = new Window({ url: 'https://www.customer.test/contact' });
    open = window;
    const rendered: Array<Record<string, unknown>> = [];
    (window as unknown as { turnstile: unknown }).turnstile = {
      render: (_box: unknown, options: Record<string, unknown>) => { rendered.push(options); return 'w1'; },
      reset: () => {},
    };
    window.document.body.innerHTML = renderFormHtml(form, embed, { registry, renderVersion: 35 });
    window.fetch = (async () => new Response(JSON.stringify(ticket(1, { site_key: '0x4AAAAAAAownkey' })))) as never;
    window.eval(formsScript(window, 35));
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    window.document.querySelector('form')!.dispatchEvent(new window.Event('focusin'));
    await tick(50);
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toMatchObject({ sitekey: '0x4AAAAAAAownkey', cData: 'nonce-number-1-abcdef' });
  });

  it('still posts without a ticket when the forms service cannot issue one, leaving the decision to the server', async () => {
    const p = page({ ticket: [{ ok: false }], submit: [{ ok: true, done: true }] });
    p.submit();
    await tick();
    expect(p.posts()).toHaveLength(1);
    expect(p.posts()[0]!.get('_ticket')).toBe('');
  });
});

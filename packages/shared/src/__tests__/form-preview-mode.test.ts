// Forms in previews: the portal renders them with `preview` and the runtime
// plays the submit endpoint's part in the browser. Steps advance, validation
// and the completion clearly reports that nothing was sent, and nothing
// is ever sent.
import { Window } from 'happy-dom';
import { describe, it, expect, vi } from 'vitest';
import { buildCoreBlockRegistry } from '../index.js';
import { formPreviewSteps, renderFormHtml, FORM_PREVIEW_FIELD } from '../render-form.js';
import { formsRuntimeScript } from '../forms-runtime.js';
import type { Form } from '../types.js';

// The page's forms script as the renderer emits it: the runtime, told the submit URLs of the forms on the page.
const formsScript = (w: { document: { querySelectorAll(selector: string): ArrayLike<unknown> } }, renderVersion?: number): string =>
  formsRuntimeScript(renderVersion, Array.from(w.document.querySelectorAll('form'), (form) => (form as { action: string }).action));

const registry = buildCoreBlockRegistry();

const FORM: Form = {
  id: 'lead',
  name: 'Lead',
  actions: [],
  created_at: 'x',
  success_message: 'Thanks, <strong>talk soon</strong>.',
  submit_text: 'Send',
  steps: [
    { id: 'contact', next: 'extra', blocks: [
      { id: 'e', type: 'form/email', data: { name: 'email', label: 'Email', required: true } },
      { id: 'g', type: 'form/checkbox_group', data: { name: 'topics', label: 'Topics', required: true, choices: [{ value: 'seo', label: 'SEO' }, { value: 'ads', label: 'Ads' }] } },
    ] },
    { id: 'skipped', blocks: [
      { id: 'x', type: 'form/text', data: { name: 'never', label: 'Never', required: true } },
    ] },
    { id: 'extra', render: 'dynamic', blocks: [
      { id: 'c', type: 'form/text', data: { name: 'code', label: 'Code', pattern: '[A-Z]{3}', min: 3, max: 3 } },
    ] },
  ],
};

const render = (form: Form = FORM, opts: { lang?: string } = {}) =>
  renderFormHtml(form, { submit_url: 'https://forms.example/api/forms/submit', submit_token: 'real.token.value.sig', preview: true }, { registry, pow_bits: 15, ...opts });

describe('preview form markup', () => {
  it('carries the step graph and the server rules, a notice, and no token or proof of work', () => {
    const html = render();
    expect(html).toContain('data-tr-preview="');
    expect(html).toMatch(/<p class="form-preview-notice" role="note" style="[^"]+">Preview – nothing is sent<\/p>/);
    expect(html).toContain(`<input type="hidden" name="${FORM_PREVIEW_FIELD}" value="1" />`);
    expect(html).toContain('<input type="hidden" name="_token" value="" />');
    expect(html).not.toContain('real.token.value.sig');
    expect(html).toContain('data-pow-bits="0"');
    // Dynamic steps have no forms service to render them in a preview.
    expect(html).toContain('data-form-step="extra" hidden');
  });

  it('localizes the notice for Swedish sites', () => {
    expect(render(FORM, { lang: 'sv' })).toContain('Förhandsvisning – inget skickas');
    expect(render(FORM, { lang: 'sv' })).toContain('data-msg-redirect="Förhandsvisning – skulle skicka vidare till"');
  });

  it('mirrors nextStep and the server messages', () => {
    expect(formPreviewSteps(FORM)).toEqual([
      { id: 'contact', next: 'extra', fields: [
        { name: 'email', type: 'email', required: true, messages: { required: 'Email is required', invalid_email: "Email doesn't look like a valid email address" } },
        { name: 'topics', type: 'checkbox', required: true, list: true, messages: { required: 'Topics is required' } },
      ] },
      { id: 'skipped', next: 'extra', fields: [{ name: 'never', type: 'text', required: true, messages: { required: 'Never is required' } }] },
      { id: 'extra', next: null, fields: [{ name: 'code', type: 'text', pattern: '[A-Z]{3}', min: 3, max: 3, messages: { pattern: 'Code has the wrong format', min: 'Code is too short/low', max: 'Code is too long/high' } }] },
    ]);
  });

  it('is absent unless the embed asks for it', () => {
    const html = renderFormHtml(FORM, { submit_url: 'https://forms.example/api/forms/submit', submit_token: 'real.token.value.sig' }, { registry, pow_bits: 15 });
    expect(html).not.toContain('data-tr-preview');
    expect(html).not.toContain('form-preview-notice');
    expect(html).not.toContain(FORM_PREVIEW_FIELD);
    expect(html).toContain('value="real.token.value.sig"');
    expect(html).not.toContain('data-form-step="extra"');
  });
});

type El = { value: string; checked: boolean; hidden: boolean; textContent: string | null };

async function mount(form: Form, url = 'https://portal.example/preview/site/contact?t=x', upgrade = false) {
  const window = new Window({ url });
  window.document.body.innerHTML = renderFormHtml(form, {submit_url:'https://forms.example/api/forms/submit',submit_token:null,preview:true,preview_requires_upgrade:upgrade}, {registry,lang:'en'});
  const requests: unknown[] = [];
  window.fetch = (async (...args: unknown[]) => { requests.push(args); return new Response('{}'); }) as never;
  window.eval(formsScript(window));
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  const el = (selector: string) => window.document.querySelector(selector) as unknown as El;
  const submit = async () => {
    (window.document.querySelector('form') as unknown as { requestSubmit(): void }).requestSubmit();
    await new Promise((r) => setTimeout(r, 5));
  };
  return { window, el, submit, requests };
}

describe('preview runtime', () => {
  it('validates like the server, follows the step graph and completes without sending', async () => {
    const ctx = await mount(FORM);
    try {
      // An empty required checkbox group stops the browser itself, as an
      // empty required input does: nothing is validated or shown yet.
      ctx.el('[name=email]').value = 'a@b';
      await ctx.submit();
      expect(ctx.el('[data-error-for=email]').textContent).toBe('');
      const boxes = [...ctx.window.document.querySelectorAll('[name=topics]')] as unknown as Array<{ required: boolean; checked: boolean; dispatchEvent(e: unknown): void }>;
      expect(boxes.map(box => box.required)).toEqual([true, true]);
      // One checked box satisfies the group.
      boxes[0].checked = true;
      boxes[0].dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
      expect(boxes.map(box => box.required)).toEqual([false, false]);
      // Natively valid (a@b) but refused by the server's address rule.
      await ctx.submit();
      expect(ctx.el('[data-error-for=email]').textContent).toBe("Email doesn't look like a valid email address");
      expect(ctx.el('[data-form-step=contact]').hidden).toBe(false);

      ctx.el('[name=email]').value = 'ada@example.test';
      ctx.el('[name=topics][value=ads]').checked = true;
      await ctx.submit();
      // `next` skips the middle step and its required field.
      expect(ctx.el('[data-form-step=contact]').hidden).toBe(true);
      expect(ctx.el('[data-form-step=skipped]').hidden).toBe(true);
      expect(ctx.el('[data-form-step=extra]').hidden).toBe(false);

      ctx.el('[name=code]').value = 'ab1';
      await ctx.submit();
      expect(ctx.el('[data-error-for=code]').textContent).toBe('Code has the wrong format');
      ctx.el('[name=code]').value = 'ABC';
      await ctx.submit();

      const done = ctx.el('.form-done') as unknown as { innerHTML: string };
      expect(done.innerHTML).toBe('This is a preview – nothing was sent.');
      expect(ctx.window.document.querySelector('.form-done')?.getAttribute('role')).toBe('alert');
      expect(ctx.window.document.querySelector('.form-preview-notice')).toBeNull();
      expect(ctx.requests).toHaveLength(0);
    } finally {
      await ctx.window.happyDOM.close();
    }
  });

  it('reports non-delivery instead of redirecting or implying success', async () => {
    const ctx = await mount({ ...FORM, success_redirect_url: '/tack/', steps: [FORM.steps![2]!] });
    try {
      await ctx.submit();
      expect(ctx.el('.form-done').textContent).toBe('This is a preview – nothing was sent.');
      expect(ctx.window.location.href).toBe('https://portal.example/preview/site/contact?t=x');
      expect(ctx.requests).toHaveLength(0);
    } finally {
      await ctx.window.happyDOM.close();
    }
  });

  it('does not hydrate or exchange session links of app-backed forms', async () => {
    const ctx = await mount(
      { ...FORM, target: { installation_id: 'app', path: '/edit', hydrate: true, session_param: 't' }, steps: [FORM.steps![2]!] },
      'https://portal.example/preview/site/edit?t=one-time',
    );
    try {
      await new Promise((r) => setTimeout(r, 10));
      expect(ctx.window.location.href).toContain('t=one-time');
      expect(ctx.el('.form-toplevel-error').hidden).toBe(true);
      ctx.el('[name=code]').value = 'ABC';
      await ctx.submit();
      expect(ctx.el('.form-done')).toBeTruthy();
      expect(ctx.requests).toHaveLength(0);
    } finally {
      await ctx.window.happyDOM.close();
    }
  });
});


it('focuses and reveals the success message after preview completion', async () => {
  const form = { ...FORM, steps: [{ id: 'one', blocks: [] }] };
  const ctx = await mount(form);
  try {
    const scroll = vi.spyOn(ctx.window.HTMLElement.prototype, 'scrollIntoView');
    await ctx.submit();
    const done = ctx.window.document.querySelector('.form-done');
    expect(done).toBeTruthy();
    expect(ctx.window.document.activeElement).toBe(done);
    expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });
  } finally { await ctx.window.happyDOM.close(); }
});

it('explains the required account upgrade after a preview attempt without sending a request', async () => {
  const ctx=await mount({...FORM,steps:[FORM.steps![2]!]},undefined,true);
  try {
    await ctx.submit();
    expect(ctx.el('.form-done').textContent).toBe('Your form was not sent. This is a preview. The website’s account needs to be upgraded before it can receive submissions.');
    expect(ctx.requests).toHaveLength(0);
    expect(ctx.window.document.querySelector('.form-done')?.getAttribute('role')).toBe('alert');
  } finally { await ctx.window.happyDOM.close(); }
});

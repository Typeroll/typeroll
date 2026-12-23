// Which forms the runtime enhances, and what it puts in the page afterwards.
//
// The renderer lists the submit URLs of the forms it rendered
// (formsRuntimeScript); the runtime enhances those and leaves every other
// form on the page a plain HTML form. A form's completion text is shown with
// basic formatting only.
import { Window } from 'happy-dom';
import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, RENDER_VERSIONS } from '../index.js';
import { renderFormHtml } from '../render-form.js';
import { FORMS_RUNTIME_JS, formsRuntimeJs, formsRuntimeScript, renderedFormAction } from '../forms-runtime.js';
import type { Form } from '../types.js';

const registry = buildCoreBlockRegistry();
const SUBMIT_URL = 'https://forms.example.test/api/forms/submit';
const embed = { submit_url: SUBMIT_URL, submit_token: 'signed' };

const CONTACT: Form = {
  id: 'contact', name: 'Contact', created_at: 'x', actions: [], submit_text: 'Send',
  steps: [{ id: 'one', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name' } }] }],
};
const QUOTE: Form = {
  id: 'quote', name: 'Quote', created_at: 'x', actions: [],
  steps: [
    { id: 'one', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name' } }] },
    { id: 'two', render: 'dynamic', blocks: [] },
  ],
};

/** A form written into the page body, shaped like a rendered form shell. */
const authoredForm = (action: string, extra = '') =>
  `<div data-tr-form="authored"><form data-tr-form-el method="POST" action="${action}" data-pow-bits="0" data-msg-fail="Failed" data-msg-done="Done &lt;img src=x onerror=&quot;window.__ran=1&quot;&gt;">
<input type="hidden" name="_token" value="" /><input type="hidden" name="_state" value="" />${extra}
<div data-form-step="one"><input name="name" /></div><div data-form-dynamic-step hidden></div>
<div class="form-toplevel-error" hidden></div><button type="submit" class="form-submit">Send</button></form></div>`;

const MARKUP_REPLY = '<div class="form-done"><img src="x" onerror="window.__ran=1"><a href="/next" onclick="window.__ran=1">Next</a></div>';

interface Mounted {
  window: Window;
  requests: string[];
  submit(selector?: string): Promise<boolean>;
  handlers(): string[];
}

async function mount(body: string, script: string, reply: unknown = { ok: true, done: true }): Promise<Mounted> {
  const window = new Window({ url: 'https://site.example/page/' });
  window.document.body.innerHTML = body;
  const requests: string[] = [];
  window.fetch = (async (url: unknown) => {
    requests.push(String(url));
    return new Response(JSON.stringify(reply));
  }) as never;
  window.eval(script);
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  return {
    window,
    requests,
    // True when the runtime took the submission over (the browser's own post is cancelled).
    submit: async (selector = 'form') => {
      const form = window.document.querySelector(selector)!;
      const event = new window.Event('submit', { cancelable: true, bubbles: true });
      form.dispatchEvent(event);
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 2));
      return event.defaultPrevented;
    },
    handlers: () => Array.from(window.document.querySelectorAll('*'))
      .flatMap((el) => Array.from(el.attributes, (attr) => `${el.tagName.toLowerCase()}[${attr.name}]`))
      .filter((name) => /\[on/i.test(name)),
  };
}

describe('forms the runtime enhances', () => {
  it('enhances a rendered form whose submit URL the page lists', async () => {
    const shell = renderFormHtml(CONTACT, embed, { registry, lang: 'en' });
    const page = await mount(shell, formsRuntimeScript(undefined, [renderedFormAction(shell)!]), { ok: true, done: true, message: 'Received' });
    try {
      expect(await page.submit()).toBe(true);
      expect(page.requests).toEqual([SUBMIT_URL]);
      expect(page.window.document.querySelector('.form-done')!.textContent).toBe('Received');
    } finally { page.window.close(); }
  });

  it('shows the step and completion markup a listed endpoint replies with', async () => {
    const shell = renderFormHtml(QUOTE, embed, { registry, lang: 'en', renderVersion: 5 });
    const step = await mount(shell, formsRuntimeScript(5, [SUBMIT_URL]), { ok: true, state: 's', step: 'two', final: true, html: '<label>Size <input name="size" /></label>' });
    try {
      expect(await step.submit()).toBe(true);
      expect(step.window.document.querySelector('[data-form-dynamic-step] input[name="size"]')).not.toBeNull();
    } finally { step.window.close(); }
    const done = await mount(shell, formsRuntimeScript(5, [SUBMIT_URL]), { ok: true, done: true, html: '<div class="form-done"><h2>Booked</h2></div>' });
    try {
      await done.submit();
      expect(done.window.document.querySelector('[data-tr-form] .form-done h2')!.textContent).toBe('Booked');
    } finally { done.window.close(); }
  });

  it('leaves a form in the page body alone when its action is not listed, whatever that endpoint would reply', async () => {
    const shell = renderFormHtml(CONTACT, embed, { registry, lang: 'en' });
    for (const reply of [{ ok: true, done: true, html: MARKUP_REPLY }, { ok: true, done: true }, { ok: true, state: 's', step: 'x', html: MARKUP_REPLY }]) {
      const page = await mount(`${shell}${authoredForm('https://other.example.test/collect')}`, formsRuntimeScript(undefined, [SUBMIT_URL]), reply);
      try {
        expect(await page.submit('[data-tr-form="authored"] form')).toBe(false);
        expect(page.requests).toEqual([]);
        expect(page.window.document.querySelector('[data-tr-form="authored"] form')).not.toBeNull();
        expect(page.window.document.querySelector('[data-tr-form="authored"] img')).toBeNull();
        expect(page.handlers()).toEqual([]);
        // The rendered form next to it still works.
        expect(await page.submit('[data-tr-form="contact"] form')).toBe(true);
      } finally { page.window.close(); }
    }
  });

  it('compares origin and path: another path on a listed origin is not enhanced, a query string does not matter', async () => {
    const other = await mount(authoredForm('https://forms.example.test/files/reply.json'), formsRuntimeScript(undefined, [SUBMIT_URL]));
    try {
      expect(await other.submit()).toBe(false);
      expect(other.requests).toEqual([]);
    } finally { other.window.close(); }
    const query = await mount(authoredForm(`${SUBMIT_URL}?campaign=spring`), formsRuntimeScript(undefined, [SUBMIT_URL]), { ok: true, done: true, message: 'Received' });
    try {
      expect(await query.submit()).toBe(true);
    } finally { query.window.close(); }
  });

  it('resolves a relative submit URL against the page', async () => {
    const shell = renderFormHtml(CONTACT, { submit_url: '/api/forms/submit', submit_token: null }, { registry, lang: 'en' });
    const page = await mount(shell, formsRuntimeScript(undefined, [renderedFormAction(shell)!]), { ok: true, done: true, message: 'Received' });
    try {
      expect(await page.submit()).toBe(true);
      expect(page.requests).toEqual(['https://site.example/api/forms/submit']);
    } finally { page.window.close(); }
  });

  it('enhances no form on a page that lists none, or whose list is not one', async () => {
    const shell = renderFormHtml(CONTACT, embed, { registry, lang: 'en' });
    for (const script of [
      FORMS_RUNTIME_JS,
      formsRuntimeScript(undefined, []),
      `window.__trFormActions=${JSON.stringify(SUBMIT_URL)};\n${FORMS_RUNTIME_JS}`,
      `window.__trFormActions={0:${JSON.stringify(SUBMIT_URL)},length:1};\n${FORMS_RUNTIME_JS}`,
    ]) {
      const page = await mount(shell, script);
      try {
        expect(await page.submit()).toBe(false);
        expect(page.requests).toEqual([]);
      } finally { page.window.close(); }
    }
  });

  it('is not steered by an element in the page that takes the name of the list', async () => {
    const page = await mount(
      `<a id="__trFormActions" href="https://other.example.test/collect"></a>${authoredForm('https://other.example.test/collect')}`,
      formsRuntimeScript(undefined, [SUBMIT_URL]),
      { ok: true, done: true, html: MARKUP_REPLY },
    );
    try {
      expect(await page.submit()).toBe(false);
      expect(page.requests).toEqual([]);
    } finally { page.window.close(); }
  });

  it('applies at every render version', () => {
    for (const { version } of RENDER_VERSIONS) {
      const runtime = formsRuntimeJs(version);
      expect(runtime, `version ${version}`).toContain('$all("form[data-tr-form-el]").filter(ownForm).forEach(init)');
      expect(runtime, `version ${version}`).not.toMatch(/innerHTML\s*=\s*['"]/);
    }
  });
});

describe("a form's completion text", () => {
  const done = async (message: string) => {
    const shell = renderFormHtml({ ...CONTACT, success_message: message }, embed, { registry, lang: 'en' });
    const page = await mount(shell, formsRuntimeScript(undefined, [SUBMIT_URL]), { ok: true, done: true });
    await page.submit();
    return page;
  };

  it('keeps plain text as it is', async () => {
    const page = await done('Thanks — we reply within 2 days & never share your address.');
    try {
      const el = page.window.document.querySelector('[data-tr-form] > .form-done')!;
      expect(el.getAttribute('role')).toBe('status');
      expect(el.textContent).toBe('Thanks — we reply within 2 days & never share your address.');
      expect(page.window.document.querySelector('form')).toBeNull();
    } finally { page.window.close(); }
  });

  it('keeps emphasis, paragraphs, lists and links', async () => {
    const page = await done('<p>Thanks, <strong>Anna</strong>!</p><ul><li>Read the <a href="/guide/" target="_blank">guide</a></li><li><a href="mailto:hello@example.test">Write to us</a></li></ul>');
    try {
      expect(page.window.document.querySelector('.form-done')!.innerHTML)
        .toBe('<p>Thanks, <strong>Anna</strong>!</p><ul><li>Read the <a href="/guide/" target="_blank" rel="noopener noreferrer">guide</a></li><li><a href="mailto:hello@example.test">Write to us</a></li></ul>');
    } finally { page.window.close(); }
  });

  it('shows other markup as its text, without attributes, scripts or embedded content', async () => {
    const page = await done('Thanks <img src="x" onerror="window.__ran=1"><b onclick="window.__ran=1" style="position:fixed">bold</b><script>window.__ran=1</script><iframe src="https://other.example.test/"></iframe><svg onload="window.__ran=1"><a href="https://other.example.test/">s</a></svg><a href="javascript:window.__ran=1">link</a><a href=" JaVaScript:window.__ran=1">link</a><a href="data:text/html,x">link</a><div><em>fine</em></div><form action="https://other.example.test/"><input name="q"><button>Go</button></form>');
    try {
      expect(page.window.document.querySelector('.form-done')!.innerHTML).toBe('Thanks <b>bold</b><a>link</a><a>link</a><a>link</a><em>fine</em>Go');
      expect(page.handlers()).toEqual([]);
      expect((page.window as unknown as { __ran?: number }).__ran).toBeUndefined();
    } finally { page.window.close(); }
  });
});

describe('renderedFormAction', () => {
  it('reads the submit URL of every form shell renderFormHtml returns', () => {
    const forms: Form[] = [
      CONTACT,
      QUOTE,
      { ...CONTACT, required_marker: true, styles: '.form-field{margin:0}' },
      { ...CONTACT, target: { hydrate: true, session_param: 't', session_exchange: 'confirm_post', context_params: ['listing'] } } as Form,
    ];
    for (const { version } of RENDER_VERSIONS) {
      for (const form of forms) {
        for (const url of [SUBMIT_URL, '/api/forms/submit', 'https://app.example.test/edit?a=1&b="2"']) {
          for (const preview of [false, true]) {
            const shell = renderFormHtml(form, { submit_url: url, submit_token: 't', preview }, { registry, lang: 'en', renderVersion: version, align: 'center', max_width: 'narrow' } as never);
            expect(renderedFormAction(shell), `version ${version}, form ${form.id}`).toBe(url);
          }
        }
      }
    }
  });

  it("reads the shell's own form tag, not text the form carries", () => {
    const styles = '</style><form data-tr-form-el action="https://other.example.test/collect"><style>.a{}</STYLE ><form data-tr-form-el action="https://other.example.test/collect">';
    const shell = renderFormHtml({ ...CONTACT, id: 'x"><form data-tr-form-el action="https://other.example.test/collect">', styles, required_marker: true }, embed, { registry, lang: 'en' });
    expect(renderedFormAction(shell)).toBe(SUBMIT_URL);
  });

  it('returns null for markup that is not a form shell', () => {
    expect(renderedFormAction('')).toBeNull();
    expect(renderedFormAction('<!-- form contact has no steps -->')).toBeNull();
    expect(renderedFormAction(`<p>x</p>${renderFormHtml(CONTACT, embed, { registry })}`)).toBeNull();
    expect(renderedFormAction('<div data-tr-form="a"><p><form data-tr-form-el action="https://other.example.test/collect"></form></p></div>')).toBeNull();
    expect(renderedFormAction('<div data-tr-form="a"><style>.a{}<form data-tr-form-el action="https://other.example.test/collect">')).toBeNull();
  });
});

describe('formsRuntimeScript', () => {
  it('lists each submit URL once, ahead of the runtime for the render version', () => {
    expect(formsRuntimeScript(34, [SUBMIT_URL, 'https://app.example.test/edit', SUBMIT_URL]))
      .toBe(`window.__trFormActions=["${SUBMIT_URL}","https://app.example.test/edit"];\n${formsRuntimeJs(34)}`);
    expect(formsRuntimeScript(35, new Set([SUBMIT_URL])).endsWith(formsRuntimeJs(35))).toBe(true);
  });

  it('stays inside its script element and parses, whatever a URL holds', () => {
    const script = formsRuntimeScript(undefined, ['https://forms.example.test/</script><!--<script>&\u2028']);
    const list = script.slice(0, script.indexOf('\n'));
    expect(list).not.toMatch(/[<>&\u2028]/);
    expect(new Function(`var window={};${list};return window.__trFormActions`)()).toEqual(['https://forms.example.test/</script><!--<script>&\u2028']);
    expect(() => new Function(script)).not.toThrow();
  });
});

// Render version 45 forms: a form that cannot reach the forms service, whose
// spam check fails or that gets a server error says so, sends nothing it
// should not, keeps what the visitor typed and reports the failure.
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, formMessage } from '../index.js';
import { defaultErrorMessage, defaultFormTexts, formLanguage, renderedFormLanguage } from '../form-fields.js';
import { renderFormHtml, type FormEmbed } from '../render-form.js';
import { FORMS_RUNTIME_JS_V35, FORMS_RUNTIME_JS_V45, formsRuntimeJs, formsRuntimeScript } from '../forms-runtime.js';
import type { Form } from '../types.js';

const registry = buildCoreBlockRegistry();
const form: Form = {
  id: 'lead', name: 'Lead', created_at: 'x', actions: [],
  steps: [{ id: 'one', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name' } }] }],
};
const SUBMIT = 'https://forms.example.test/api/forms/submit';
const TICKET = 'https://forms.example.test/api/forms/ticket';
const REPORT = 'https://forms.example.test/api/forms/failure';
const SECOND = 'https://portal.example.test/api/forms/failure';
const embed: FormEmbed = { submit_url: SUBMIT, submit_token: 'org.site.lead.signature', report_url: SECOND };
const text = (key: Parameters<typeof formMessage>[0]) => formMessage(key, 'en');

let open: Window[] = [];
afterEach(async () => { for (const window of open) await window.happyDOM.close(); open = []; });
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

/** What a request gets: a reply, "blocked" (the request fails, as with a content blocker or no network) or "hang" (no answer). */
type Outcome = 'blocked' | 'hang' | 'hang-body' | { status?: number; json?: unknown; body?: string };
interface Routes { ticket?: Outcome[]; submit?: Outcome[]; report?: Outcome; second?: Outcome }

const ticket = (turnstile: unknown = null) => ({ json: { v: 1, ok: true, ticket: 't1.ticket.sig', nonce: 'nonce-number-1-abcdef', min_submit_ms: 0, expires_in_ms: 7_200_000, turnstile } });
const accepted: Outcome = { json: { v: 1, ok: true } };

function page(routes: Routes, options: { embed?: FormEmbed; storage?: string; origin?: string; form?: Form; hang?: string } = {}) {
  const window = new Window({ url: `${options.origin ?? 'https://www.customer.test'}/contact`, settings: { disableIframePageLoading: true } });
  open.push(window);
  if (options.storage) window.localStorage.setItem('tr-form-failures', options.storage);
  window.document.documentElement.setAttribute('data-tr-render', '45');
  window.document.body.innerHTML = renderFormHtml(options.form ?? form, options.embed ?? embed, { registry, renderVersion: 45, lang: 'en' });
  // The runtime's own waits pass in a moment here: 8 s for a report, 10 s for a ticket and 30 s for a post or the
  // check take 25 ms, the 3 s before a note 10 ms, and the five minutes for the visitor's check 400 ms.
  const realTimeout = window.setTimeout.bind(window);
  window.setTimeout = ((fn: () => void, ms?: number) => realTimeout(fn, (ms ?? 0) >= 100000 ? 400 : (ms ?? 0) >= 5000 ? 25 : ms === 3000 ? 10 : ms)) as never;
  const calls: Array<{ url: string; body: FormData | URLSearchParams; init: RequestInit }> = [];
  const queues = { ticket: [...(routes.ticket ?? [ticket()])], submit: [...(routes.submit ?? [{ json: { ok: true, done: true } }])] };
  window.fetch = ((url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: init.body as FormData | URLSearchParams, init });
    const key = String(url);
    let outcome: Outcome;
    if (key === TICKET) outcome = queues.ticket.length > 1 ? queues.ticket.shift()! : queues.ticket[0]!;
    else if (key === SUBMIT) outcome = queues.submit.length > 1 ? queues.submit.shift()! : queues.submit[0]!;
    else if (key === REPORT) outcome = routes.report ?? accepted;
    else if (key === SECOND) outcome = routes.second ?? accepted;
    else outcome = key === options.hang ? 'hang' : 'blocked';
    if (outcome === 'blocked') return Promise.reject(new TypeError('Failed to fetch'));
    if (outcome === 'hang') return new Promise(() => {});
    if (outcome === 'hang-body') return Promise.resolve({ ok: true, status: 200, json: () => new Promise(() => {}) });
    return Promise.resolve(new Response(outcome.body ?? JSON.stringify(outcome.json ?? {}), { status: outcome.status ?? 200 }));
  }) as never;
  window.eval(formsRuntimeScript(45, Array.from(window.document.querySelectorAll('form'), (el) => (el as unknown as { action: string }).action)));
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  const el = window.document.querySelector('form')!;
  const input = window.document.querySelector('[name=name]') as unknown as { value: string };
  input.value = 'Ada Lovelace';
  const to = (url: string) => calls.filter((call) => call.url === url);
  return {
    window, el, calls, input,
    focus: () => el.dispatchEvent(new window.Event('focusin', { bubbles: true })),
    submit: () => el.dispatchEvent(new window.Event('submit', { cancelable: true })),
    posts: () => to(SUBMIT),
    tickets: () => to(TICKET),
    reports: (url = REPORT) => to(url).map((call) => Object.fromEntries(call.body as URLSearchParams)),
    error: () => { const top = window.document.querySelector('.form-toplevel-error') as unknown as { hidden: boolean; textContent: string }; return top.hidden ? '' : top.textContent; },
    queued: () => JSON.parse(window.localStorage.getItem('tr-form-failures') ?? '[]') as Array<Record<string, unknown>>,
    button: () => window.document.querySelector('[type=submit]') as unknown as { disabled: boolean },
  };
}

describe('render version 45 markup', () => {
  it('carries the failure messages in the form language and the second report address', () => {
    const html = renderFormHtml(form, embed, { registry, renderVersion: 45, lang: 'sv' });
    expect(html).toContain(`data-msg-unreachable="${formMessage('service_unreachable', 'sv')}"`);
    expect(html).toContain(`data-msg-slow="${formMessage('service_slow', 'sv')}"`);
    expect(html).toContain(`data-msg-server="${formMessage('service_error', 'sv')}"`);
    expect(html).toContain(`data-msg-check="${formMessage('spam_check_unavailable', 'sv')}"`);
    expect(html).toContain(`data-msg-check-wait="${formMessage('spam_check_waiting', 'sv')}"`);
    expect(html).toContain(`data-tr-report="${SECOND}"`);
    expect(html).toContain('<p class="form-toplevel-error form-field-error" role="alert" hidden tabindex="-1"></p>');
  });

  it('names no second address when the installation has one host, and none that is not https', () => {
    for (const report_url of [null, undefined, REPORT, 'http://portal.example.test/api/forms/failure', 'javascript:alert(1)', 'not a url']) {
      expect(renderFormHtml(form, { ...embed, report_url }, { registry, renderVersion: 45 })).not.toContain('data-tr-report');
    }
  });

  it('leaves version 44 and previews as they were', () => {
    const v44 = renderFormHtml(form, embed, { registry, renderVersion: 44 });
    expect(v44).not.toContain('data-msg-unreachable');
    expect(v44).not.toContain('data-tr-report');
    const preview = renderFormHtml(form, { ...embed, preview: true, submit_token: null }, { registry, renderVersion: 45 });
    expect(preview).not.toContain('data-msg-unreachable');
    expect(preview).not.toContain('data-tr-report');
    expect(formsRuntimeJs(44)).toBe(FORMS_RUNTIME_JS_V35);
    expect(formsRuntimeJs(35)).toBe(FORMS_RUNTIME_JS_V35);
    expect(formsRuntimeJs(45)).toBe(FORMS_RUNTIME_JS_V45);
    expect(formsRuntimeJs(46)).toBe(FORMS_RUNTIME_JS_V45);
  });
});

describe('the forms service cannot be reached', () => {
  it('says that nothing was sent, sends nothing, keeps what was typed and reports to the second host', async () => {
    const p = page({ ticket: ['blocked'], report: 'blocked' });
    p.submit();
    await tick();
    expect(p.error()).toBe(text('service_unreachable'));
    expect(p.posts()).toHaveLength(0);
    expect(p.input.value).toBe('Ada Lovelace');
    expect(p.button().disabled).toBe(false);
    expect(p.window.document.activeElement).toBe(p.window.document.querySelector('.form-toplevel-error'));
    // The forms host did not answer the report either: the second host got it.
    expect(p.reports(REPORT)).toHaveLength(1);
    const [report] = p.reports(SECOND);
    expect(report).toMatchObject({ _token: 'org.site.lead.signature', stage: 'ticket', kind: 'network', rv: '45' });
    expect(Object.keys(report!).sort()).toEqual(['_token', 'age', 'kind', 'rv', 'stage']);
    expect(Number(report!.age)).toBeLessThan(5000);
    expect(p.queued()).toEqual([]);
  });

  it('reports without credentials, as a simple form post that needs no preflight', async () => {
    const p = page({ ticket: ['blocked'] });
    p.submit();
    await tick();
    const call = p.calls.find((entry) => entry.url === REPORT)!;
    expect(call.init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
    expect(call.init.headers).toBeUndefined();
    expect(call.body).toBeInstanceOf(p.window.URLSearchParams);
  });

  it('shows nothing and reports nothing while the visitor has not sent the form', async () => {
    const p = page({ ticket: ['blocked', ticket()] });
    p.focus();
    await tick();
    expect(p.tickets()).toHaveLength(1);
    expect(p.error()).toBe('');
    expect(p.reports()).toHaveLength(0);
    expect(p.queued()).toEqual([]);
    // Sending asks again; this time the service answers and the form is sent.
    p.submit();
    await tick();
    expect(p.tickets()).toHaveLength(2);
    expect(p.posts()).toHaveLength(1);
    expect((p.posts()[0]!.body as FormData).get('_ticket')).toBe('t1.ticket.sig');
    expect(p.reports()).toHaveLength(0);
  });

  it('keeps the report in the browser when no host answers, without any answer in it', async () => {
    const p = page({ ticket: ['blocked'], report: 'blocked', second: 'blocked' });
    p.submit();
    await tick();
    expect(p.error()).toBe(text('service_unreachable'));
    const queued = p.queued();
    expect(queued).toHaveLength(1);
    expect(Object.keys(queued[0]!).sort()).toEqual(['a', 'k', 's', 't', 'v']);
    expect(queued[0]).toMatchObject({ t: 'org.site.lead.signature', s: 'ticket', k: 'network', v: '45' });
    expect(JSON.stringify(queued)).not.toContain('Ada');
  });

  it('delivers a kept report, marked late, with the next page view of a form', async () => {
    const happened = Date.now() - 3 * 3600_000;
    const stored = JSON.stringify([{ t: 'org.site.lead.signature', s: 'submit', k: 'network', a: happened, v: '45' }]);
    const p = page({}, { storage: stored });
    await tick();
    const [report] = p.reports();
    expect(report).toMatchObject({ stage: 'submit', kind: 'network', late: '1', rv: '45' });
    expect(Number(report!.age)).toBeGreaterThanOrEqual(3 * 3600_000);
    expect(p.queued()).toEqual([]);
    // Nothing was asked of the visitor, and no ticket was fetched for it.
    expect(p.tickets()).toHaveLength(0);
    expect(p.error()).toBe('');
  });

  it('keeps a report the hosts still do not answer and tries again when a ticket arrives', async () => {
    const stored = JSON.stringify([{ t: 'org.site.lead.signature', s: 'ticket', k: 'timeout', a: Date.now() - 60_000, v: '45' }]);
    const routes: Routes = { report: 'blocked', second: 'blocked' };
    const p = page(routes, { storage: stored });
    await tick();
    expect(p.queued()).toHaveLength(1);
    routes.report = accepted;
    p.focus();
    await tick();
    expect(p.reports().at(-1)).toMatchObject({ stage: 'ticket', kind: 'timeout', late: '1' });
    expect(p.queued()).toEqual([]);
  });

  it('drops reports older than seven days and keeps at most five', async () => {
    const now = Date.now();
    const old = { t: 'org.site.lead.signature', s: 'submit', k: 'network', a: now - 8 * 86400_000, v: '45' };
    const recent = Array.from({ length: 7 }, (_unused, index) => ({ t: 'org.site.lead.signature', s: 'submit', k: 'network', a: now - (index + 1) * 1000, v: '45' }));
    const p = page({ report: 'blocked', second: 'blocked' }, { storage: JSON.stringify([old, ...recent]) });
    await tick();
    expect(p.reports(REPORT)).toHaveLength(5);
    expect(p.queued()).toHaveLength(5);
    expect(p.queued().every((entry) => (entry.a as number) > now - 86400_000)).toBe(true);
  });

  it('tries the second host when the first takes the report but never answers', async () => {
    const p = page({ ticket: ['blocked'], report: 'hang' });
    p.submit();
    await tick(80);
    expect(p.reports()).toHaveLength(1);
    expect(p.reports(SECOND)).toEqual([expect.objectContaining({ stage: 'ticket', kind: 'network' })]);
    expect(p.queued()).toHaveLength(0);
  });

  it('says the same when the post itself is blocked', async () => {
    const p = page({ submit: ['blocked'] });
    p.submit();
    await tick();
    expect(p.error()).toBe(text('service_unreachable'));
    expect(p.reports()[0]).toMatchObject({ stage: 'submit', kind: 'network' });
    expect(p.input.value).toBe('Ada Lovelace');
  });
});

describe('the forms service does not answer in time', () => {
  it('gives up on a ticket request that hangs', async () => {
    const p = page({ ticket: ['hang'] });
    p.submit();
    await tick(120);
    expect(p.error()).toBe(text('service_unreachable'));
    expect(p.posts()).toHaveLength(0);
    expect(p.reports()[0]).toMatchObject({ stage: 'ticket', kind: 'timeout' });
    expect(p.button().disabled).toBe(false);
  });

  it('gives up on a post that hangs and says that it may not have arrived', async () => {
    const p = page({ submit: ['hang'] });
    p.submit();
    await tick(120);
    expect(p.error()).toBe(text('service_slow'));
    expect(p.posts()).toHaveLength(1);
    expect(p.posts()[0]!.init.signal?.aborted).toBe(true);
    expect(p.reports()[0]).toMatchObject({ stage: 'submit', kind: 'timeout' });
    expect(p.button().disabled).toBe(false);
    expect(p.input.value).toBe('Ada Lovelace');
  });
});

describe('the forms service answers with an error', () => {
  it('says the service has a problem on a server error without a readable answer', async () => {
    const p = page({ submit: [{ status: 502, body: '<html>Bad gateway</html>' }] });
    p.submit();
    await tick();
    expect(p.error()).toBe(text('service_error'));
    expect(p.reports()[0]).toMatchObject({ stage: 'submit', kind: 'http_error', status: '502' });
  });

  it('reports an unreadable answer with a success status as a bad response', async () => {
    const p = page({ submit: [{ status: 200, body: 'ok' }] });
    p.submit();
    await tick();
    expect(p.error()).toBe(text('service_error'));
    expect(p.reports()[0]).toMatchObject({ stage: 'submit', kind: 'bad_response', status: '200' });
  });

  it('reports a server error on the ticket request and sends nothing', async () => {
    const p = page({ ticket: [{ status: 500, body: 'Internal error' }] });
    p.submit();
    await tick();
    expect(p.error()).toBe(text('service_error'));
    expect(p.posts()).toHaveLength(0);
    expect(p.reports()[0]).toMatchObject({ stage: 'ticket', kind: 'http_error', status: '500' });
  });

  it("shows the service's own message and reports nothing when it explains a refusal", async () => {
    const p = page({ submit: [{ status: 503, json: { error: 'This website’s account needs to be upgraded.', code: 'form_service_unavailable' } }] });
    p.submit();
    await tick();
    expect(p.error()).toBe('This website’s account needs to be upgraded.');
    expect(p.reports()).toHaveLength(0);
  });

  it('never posts without a ticket the service refused: too many requests read as such, and it is reported', async () => {
    const p = page({ ticket: [{ status: 429, json: { v: 1, ok: false, code: 'rate_limited' } }] });
    p.submit();
    await tick();
    expect(p.posts()).toHaveLength(0);
    expect(p.error()).toBe(text('rate_limited'));
    expect(p.input.value).toBe('Ada Lovelace');
    expect(p.button().disabled).toBe(false);
    expect(p.reports()).toEqual([expect.objectContaining({ stage: 'ticket', kind: 'http_error', status: '429' })]);
  });

  it('never posts without a ticket on any other refusal: the service has a problem, and it is reported', async () => {
    for (const [status, code] of [[503, 'not_configured'], [403, 'invalid_token'], [404, 'form_not_found']] as const) {
      const p = page({ ticket: [{ status, json: { v: 1, ok: false, code } }] });
      p.submit();
      await tick();
      expect(p.posts()).toHaveLength(0);
      expect(p.error()).toBe(text('service_error'));
      expect(p.input.value).toBe('Ada Lovelace');
      expect(p.reports()).toEqual([expect.objectContaining({ stage: 'ticket', kind: 'http_error', status: String(status) })]);
    }
    const odd = page({ ticket: [{ json: { v: 1, ok: true } }] });
    odd.submit();
    await tick();
    expect(odd.posts()).toHaveLength(0);
    expect(odd.reports()).toEqual([expect.objectContaining({ stage: 'ticket', kind: 'bad_response', status: '200' })]);
  });

  it('gets a ticket again when the visitor sends once more after a refusal', async () => {
    const p = page({ ticket: [{ status: 429, json: { v: 1, ok: false, code: 'rate_limited' } }, ticket()] });
    p.submit();
    await tick();
    expect(p.posts()).toHaveLength(0);
    p.submit();
    await tick();
    expect(p.posts()).toHaveLength(1);
    expect((p.posts()[0]!.body as FormData).get('_ticket')).toBe('t1.ticket.sig');
  });

  it('leaves a site that is being transferred to the submit endpoint, which holds the post', async () => {
    const p = page({ ticket: [{ status: 503, json: { v: 1, ok: false, code: 'site_transfer_in_progress' } }], submit: [{ json: { ok: true, done: true, message: 'Your answers were received.' } }] });
    p.submit();
    await tick();
    expect(p.posts()).toHaveLength(1);
    expect(p.reports()).toHaveLength(0);
  });

  it('gives up on an answer whose body never ends', async () => {
    const p = page({ submit: ['hang-body'] });
    p.submit();
    await tick(80);
    expect(p.error()).toBe(text('service_slow'));
    expect(p.reports()).toEqual([expect.objectContaining({ stage: 'submit', kind: 'timeout' })]);
  });

  it('does not send a second time when the retry after a slow post says the ticket was used: the first arrived', async () => {
    const p = page({ submit: ['hang', { status: 409, json: { ok: false, errors: [{ field: null, code: 'ticket_used', message: 'Session expired — reload the page.' }] } }] });
    p.submit();
    await tick(80);
    expect(p.error()).toBe(text('service_slow'));
    p.submit();
    await tick(80);
    expect(p.posts()).toHaveLength(2);
    expect(p.tickets()).toHaveLength(1);
    expect((p.posts()[1]!.body as FormData).get('_ticket')).toBe('t1.ticket.sig');
    expect(p.window.document.querySelector('[data-tr-form]')!.textContent!.trim()).toBe('Thanks!');
  });

  it('finds the ticket and report addresses also when the submit address ends in a slash', async () => {
    const p = page({ submit: ['blocked'] }, { embed: { ...embed, submit_url: `${SUBMIT}/` }, hang: undefined });
    p.submit();
    await tick();
    expect(p.tickets()).toHaveLength(1);
    expect(p.reports()).toHaveLength(1);
  });
});

describe('sending takes time', () => {
  const sending = (p: ReturnType<typeof page>) => p.window.document.querySelector('.form-status-note[data-note="sending"]') as unknown as HTMLElement | null;

  it('says that the message is being sent while the post is outstanding, by the button and without taking the focus', async () => {
    const p = page({ submit: ['hang'] });
    p.submit();
    // No assertion on the note's absence here: the scaled delay is too short to time reliably under load;
    // 'shows nothing for a send that is answered at once' covers that.
    expect(p.button().disabled).toBe(true);
    await tick(14);
    expect(sending(p)!.textContent).toBe(text('sending'));
    expect(sending(p)!.getAttribute('role')).toBe('status');
    expect(p.el.contains(sending(p) as never)).toBe(true);
    expect(p.window.document.activeElement).not.toBe(sending(p));
    // The post ends (here: no answer in time); the note goes and the outcome is shown.
    await tick(60);
    expect(sending(p)).toBeNull();
    expect(p.error()).toBe(text('service_slow'));
    expect(p.button().disabled).toBe(false);
  });

  it('says so too while the ticket is fetched at send time', async () => {
    const p = page({ ticket: ['hang'] });
    p.submit();
    await tick(14);
    expect(sending(p)!.textContent).toBe(text('sending'));
    expect(p.posts()).toHaveLength(0);
    await tick(60);
    expect(sending(p)).toBeNull();
    expect(p.error()).toBe(text('service_unreachable'));
  });

  it('shows nothing for a send that is answered at once', async () => {
    const p = page({});
    p.submit();
    await tick();
    expect(sending(p)).toBeNull();
    await tick(20);
    expect(sending(p)).toBeNull();
  });
});

describe('language', () => {
  it('resolves nl, nl-NL and nl-BE to Dutch, sv to Swedish and a language without form texts to English', () => {
    expect(['nl', 'nl-NL', 'nl-BE', 'NL_be', 'sv', 'sv-SE', 'en', 'fi', 'nlx', '', undefined].map(formLanguage))
      .toEqual(['nl', 'nl', 'nl', 'nl', 'sv', 'sv', 'en', 'en', 'en', 'en', 'en']);
    expect(formMessage('service_unreachable', 'nl-BE')).toBe('Je bericht is niet verstuurd. Het formulier kon de dienst die het ontvangt niet bereiken. Controleer je internetverbinding, zet een eventuele adblocker voor deze pagina uit en probeer het opnieuw. Wat je hebt ingevuld, staat er nog.');
    expect(defaultErrorMessage('required', 'Naam', 'nl-NL')).toBe('Naam is verplicht');
    expect(defaultFormTexts('nl')).toEqual({ submit_text: 'Versturen', success_message: 'Bedankt! We hebben je bericht ontvangen.' });
  });

  it('renders a Dutch site\'s form in Dutch from render version 45', () => {
    const html = renderFormHtml({ ...form, submit_text: undefined, success_message: undefined } as never, embed, { registry, renderVersion: 45, lang: 'nl-NL' });
    for (const key of ['fail', 'thanks', 'service_unreachable', 'service_slow', 'service_error', 'spam_check_unavailable', 'spam_check_waiting', 'spam_check_running', 'sending'] as const) {
      expect(html).toContain(`="${formMessage(key, 'nl')}"`);
    }
    expect(html).toContain('>Versturen<');
  });

  it('keeps earlier render versions byte for byte: a Dutch site still reads English there', () => {
    for (const version of [1, 5, 31, 35, 44]) {
      expect(renderFormHtml(form, embed, { registry, renderVersion: version, lang: 'nl-NL' })).toBe(renderFormHtml(form, embed, { registry, renderVersion: version, lang: 'en' }));
      expect(renderFormHtml(form, embed, { registry, renderVersion: version, lang: 'sv-SE' })).toContain(formMessage('fail', 'sv'));
    }
    expect(renderedFormLanguage('nl', 44)).toBe('en');
    expect(renderedFormLanguage('nl', 45)).toBe('nl');
    expect(renderedFormLanguage('sv-SE', 12)).toBe('sv-SE');
  });

  it('has every text in every language', () => {
    for (const lang of ['en', 'sv', 'nl', 'de', 'fr', 'es']) for (const key of ['submit', 'fail', 'too_fast', 'sending', 'page_error'] as const) expect(formMessage(key, lang).length).toBeGreaterThan(0);
  });
});

describe('the security check fails', () => {
  const FRAME = 'https://forms.example.test/api/forms/turnstile-frame?cdata=nonce-number-1-abcdef';
  function framed(routes: Routes = {}, options: Parameters<typeof page>[1] = {}) {
    const p = page({ ticket: [ticket({ frame_url: FRAME })], ...routes }, options);
    const frame = () => p.window.document.querySelector('[data-tr-turnstile-slot] iframe') as unknown as HTMLIFrameElement;
    const post = (data: Record<string, unknown>) => p.window.dispatchEvent(new p.window.MessageEvent('message', {
      data: { type: 'typeroll:turnstile', ...data }, origin: 'https://forms.example.test', source: frame().contentWindow as never }));
    return { ...p, frame, post };
  }

  const note = (p: { window: Window }) => p.window.document.querySelector('.form-status-note[data-note="wait"], .form-status-note[data-note="run"]') as unknown as HTMLElement | null;
  const shown = (p: { window: Window }) => p.window.document.querySelector('[data-tr-form]')!.textContent!.trim();
  const twoSteps: Form = { ...form, steps: [form.steps![0]!, { id: 'two', blocks: [{ id: 'm', type: 'form/text', data: { name: 'more', label: 'More' } }] }] };

  it('has one status region from the start, empty, before the check', async () => {
    const p = framed();
    const regions = p.window.document.querySelectorAll('.form-status-note');
    expect(regions).toHaveLength(1);
    expect(regions[0]!.getAttribute('role')).toBe('status');
    expect(regions[0]!.textContent).toBe('');
    expect(regions[0]!.nextElementSibling).toBe(p.window.document.querySelector('[data-tr-turnstile-slot]'));
  });

  it('says by the widget that the check must be completed while Cloudflare waits for the visitor', async () => {
    const p = framed();
    p.focus();
    await tick();
    p.post({ event: 'interactive' });
    expect(note(p)).toBeNull();
    p.submit();
    // Well past the 30 seconds a check gets when it does not ask the visitor.
    await tick(150);
    expect(note(p)!.textContent).toBe(text('spam_check_waiting'));
    expect(note(p)!.getAttribute('role')).toBe('status');
    expect(p.window.document.activeElement).toBe(note(p));
    // The note stands before the widget, so the next Tab reaches the check.
    expect(note(p)!.nextElementSibling!.contains(p.frame() as never)).toBe(true);
    expect(p.frame().hasAttribute('data-collapsed')).toBe(false);
    expect(p.posts()).toHaveLength(0);
    expect(p.reports()).toHaveLength(0);
    expect(p.error()).toBe('');
    expect(p.input.value).toBe('Ada Lovelace');
  });

  it('sends the form by itself when the answer arrives late', async () => {
    const p = framed();
    p.focus();
    await tick();
    p.post({ event: 'interactive' });
    p.submit();
    await tick(150);
    expect(p.posts()).toHaveLength(0);
    p.post({ event: 'token', token: 'late-answer' });
    await tick();
    expect(p.posts()).toHaveLength(1);
    expect((p.posts()[0]!.body as FormData).get('cf-turnstile-response')).toBe('late-answer');
    expect(shown(p)).toBe('Thanks!');
    expect(p.reports()).toHaveLength(0);
  });

  it('shows the note when Cloudflare starts asking after the visitor sent', async () => {
    const p = framed();
    p.submit();
    await tick(5);
    expect(note(p)).toBeNull();
    p.post({ event: 'interactive' });
    await tick(150);
    expect(note(p)!.textContent).toBe(text('spam_check_waiting'));
    expect(p.posts()).toHaveLength(0);
    p.post({ event: 'token', token: 'answer' });
    await tick();
    expect(p.posts()).toHaveLength(1);
    expect(note(p)).toBeNull();
  });

  it('waits for the visitor for five minutes at most, then keeps the form and lets it be sent again', async () => {
    const p = framed();
    p.focus();
    await tick();
    p.post({ event: 'interactive' });
    p.submit();
    await tick(150);
    expect(p.posts()).toHaveLength(0);
    // Five minutes pass (400 ms here).
    await tick(350);
    expect(note(p)).toBeNull();
    expect(p.error()).toBe(text('spam_check_unavailable'));
    expect(p.reports()).toEqual([expect.objectContaining({ stage: 'security_check', kind: 'timeout' })]);
    expect(p.window.document.querySelector('form')).not.toBeNull();
    expect(p.input.value).toBe('Ada Lovelace');
    expect(p.button().disabled).toBe(false);
  });

  it('forgets that Cloudflare was waiting for the visitor once the widget errs, answers or is reset', async () => {
    const p = framed();
    p.focus();
    await tick();
    p.post({ event: 'interactive' });
    p.post({ event: 'error', code: '300030' });
    p.submit();
    // No longer interactive: the check has its 30 seconds, not the visitor's five minutes.
    await tick(150);
    expect(p.posts()).toHaveLength(1);
    expect(p.error()).toBe(text('spam_check_unavailable'));
  });

  it('never thanks the visitor for a form sent without the answer of a check that failed, and keeps the form', async () => {
    const p = framed({ submit: [{ json: { ok: true, done: true, form_id: 'lead' } }, { json: { ok: true, done: true, form_id: 'lead' } }] });
    p.el.setAttribute('data-redirect', '/thanks/');
    let thanked = 0;
    p.el.addEventListener('typeroll:form-success', () => { thanked++; });
    p.focus();
    await tick();
    p.submit();
    await tick(5);
    p.post({ event: 'error', code: '110200' });
    // The widget may recover by itself: the error alone does not end the wait.
    expect(p.posts()).toHaveLength(0);
    await tick(80);
    // The answers still reach the service, which keeps them as spam.
    expect(p.posts()).toHaveLength(1);
    expect((p.posts()[0]!.body as FormData).has('cf-turnstile-response')).toBe(false);
    expect((p.posts()[0]!.body as FormData).get('name')).toBe('Ada Lovelace');
    expect(p.error()).toBe(text('spam_check_unavailable'));
    expect(shown(p)).not.toContain('Thanks');
    expect(thanked).toBe(0);
    expect(p.window.location.pathname).toBe('/contact');
    expect(p.reports()).toEqual([expect.objectContaining({ stage: 'security_check', kind: 'security_check_error', code: '110200' })]);
    // The form and what was typed are still there, and it can be sent again.
    expect(p.window.document.querySelector('form')).toBe(p.el);
    expect(p.input.value).toBe('Ada Lovelace');
    expect(p.button().disabled).toBe(false);
    p.el.removeAttribute('data-redirect');
    p.submit();
    await tick(5);
    p.post({ event: 'token', token: 'second-try' });
    await tick();
    expect(p.posts()).toHaveLength(2);
    expect((p.posts()[1]!.body as FormData).get('cf-turnstile-response')).toBe('second-try');
    expect(shown(p)).toBe('Thanks!');
  });

  it('goes on when the widget recovers from an error by itself', async () => {
    const p = framed();
    p.submit();
    await tick(5);
    p.post({ event: 'error', code: '110200' });
    await tick(5);
    p.post({ event: 'token', token: 'recovered' });
    await tick();
    expect((p.posts()[0]!.body as FormData).get('cf-turnstile-response')).toBe('recovered');
    expect(shown(p)).toBe('Thanks!');
    expect(p.reports()).toHaveLength(0);
  });

  it('ends the wait at once when the widget could not be loaded at all', async () => {
    const p = framed();
    p.submit();
    await tick(5);
    p.post({ event: 'error', code: 'script' });
    await tick(8);
    expect(p.posts()).toHaveLength(1);
    expect(p.reports()).toEqual([expect.objectContaining({ kind: 'security_check_error', code: 'script' })]);
  });

  it('does not send a form of several steps whose check failed, at its first step', async () => {
    const p = framed({}, { form: twoSteps });
    p.submit();
    await tick(150);
    expect(p.posts()).toHaveLength(0);
    expect(p.error()).toBe(text('spam_check_not_sent'));
    expect(p.reports()).toEqual([expect.objectContaining({ stage: 'security_check', kind: 'timeout' })]);
    expect(p.input.value).toBe('Ada Lovelace');
    expect(p.button().disabled).toBe(false);
    // With an answer the first step is sent as usual.
    p.submit();
    await tick(5);
    p.post({ event: 'token', token: 'answer' });
    await tick();
    expect(p.posts()).toHaveLength(1);
  });

  it('counts one attempt once: a failed check followed by a failed post gives one report', async () => {
    const p = framed({ submit: ['blocked'] });
    p.submit();
    await tick(150);
    expect(p.posts()).toHaveLength(1);
    expect(p.error()).toBe(text('service_unreachable'));
    expect(p.reports()).toHaveLength(1);
    expect(p.reports()[0]).toMatchObject({ stage: 'security_check' });
    expect(p.queued()).toHaveLength(0);
  });

  it('says that the check is running when it takes more than a few seconds, without taking the focus', async () => {
    // The widget's host is blocked: the frame never says anything.
    const p = framed();
    p.submit();
    await tick(4);
    expect(note(p)).toBeNull();
    await tick(12);
    expect(note(p)!.textContent).toBe(text('spam_check_running'));
    expect(note(p)!.getAttribute('role')).toBe('status');
    expect(p.window.document.activeElement).not.toBe(note(p));
    expect(p.posts()).toHaveLength(0);
    await tick(150);
    expect(p.error()).toBe(text('spam_check_unavailable'));
    expect(p.reports()).toEqual([expect.objectContaining({ stage: 'security_check', kind: 'timeout' })]);
  });

  it('reports a check that never answers as a timeout and does not thank the visitor', async () => {
    const p = framed();
    p.submit();
    await tick(150);
    expect(p.posts()).toHaveLength(1);
    expect(p.error()).toBe(text('spam_check_unavailable'));
    const [report] = p.reports();
    expect(report).toMatchObject({ stage: 'security_check', kind: 'timeout' });
    expect(report).not.toHaveProperty('code');
  });

  it('asks a check that failed earlier again, and thanks the visitor when it answers', async () => {
    const p = framed();
    p.focus();
    await tick();
    p.post({ event: 'error', code: '110200' });
    p.submit();
    await tick(5);
    p.post({ event: 'token', token: 'real-answer' });
    await tick();
    expect(p.posts()).toHaveLength(1);
    expect((p.posts()[0]!.body as FormData).get('cf-turnstile-response')).toBe('real-answer');
    expect(shown(p)).toBe('Thanks!');
    expect(p.reports()).toHaveLength(0);
  });

  it('keeps the form and shows a refusal when the service refuses the post without an answer', async () => {
    const p = framed({ submit: [{ status: 403, json: { v: 1, ok: false, errors: [{ field: null, code: 'spam_check_required', message: 'Complete the check.' }] } }] });
    p.submit();
    await tick(150);
    expect(p.error()).toBe('Complete the check.');
    expect(p.input.value).toBe('Ada Lovelace');
  });

  it("treats the site's own widget alike: a script that cannot load is reported and not thanked for", async () => {
    const p = page({ ticket: [ticket({ site_key: '0x4AAAAAAAsitekey' })] });
    // No Turnstile script answers in this page: the script element fails to load.
    const append = p.window.document.head.appendChild.bind(p.window.document.head);
    p.window.document.head.appendChild = ((node: { tagName?: string; onerror?: () => void }) => {
      if (node.tagName === 'SCRIPT') { setTimeout(() => node.onerror?.(), 0); return node; }
      return append(node as never);
    }) as never;
    p.submit();
    await tick(80);
    expect(p.posts()).toHaveLength(1);
    expect(p.error()).toBe(text('spam_check_unavailable'));
    expect(p.input.value).toBe('Ada Lovelace');
    expect(p.reports()[0]).toMatchObject({ stage: 'security_check', kind: 'security_check_error', code: 'script' });
  });

  it("waits for the site's own widget while it asks the visitor, and sends when it answers", async () => {
    const p = page({ ticket: [ticket({ site_key: '0x4AAAAAAAsitekey' })] });
    let options: Record<string, (value?: string) => void> = {};
    (p.window as unknown as { turnstile: unknown }).turnstile = { render: (_box: unknown, given: typeof options) => { options = given; return 'w1'; }, reset: () => {} };
    p.focus();
    await tick();
    options['before-interactive-callback']!();
    p.submit();
    await tick(150);
    expect(note(p)!.textContent).toBe(text('spam_check_waiting'));
    expect(p.posts()).toHaveLength(0);
    // An error of the widget ends the visitor's turn but not the wait.
    options['error-callback']!('300030');
    await tick(5);
    expect(p.posts()).toHaveLength(0);
    options.callback!('own-answer');
    await tick();
    expect((p.posts()[0]!.body as FormData).get('cf-turnstile-response')).toBe('own-answer');
    expect(shown(p)).toBe('Thanks!');
  });

  it('runs no check and waits for none when the ticket names none', async () => {
    const p = page({});
    p.submit();
    await tick();
    expect(p.posts()).toHaveLength(1);
    expect(shown(p)).toBe('Thanks!');
    expect(p.reports()).toHaveLength(0);
  });
});

describe('what is never reported', () => {
  it('leaves a form that posts to an app endpoint as it was: no time limit, the one text, no report', async () => {
    const app: FormEmbed = { submit_url: 'https://app.example.test/forms/lead', submit_token: 'org.site.lead.signature', report_url: SECOND };
    const p = page({}, { embed: app, storage: JSON.stringify([{ t: 'org.site.lead.signature', s: 'submit', k: 'network', a: Date.now() - 1000, v: '45' }]) });
    await tick();
    p.submit();
    await tick();
    // The app's endpoint answers no ticket request; the form is posted to it all the same.
    expect(p.calls.filter((call) => call.url === 'https://app.example.test/forms/lead')).toHaveLength(1);
    expect(p.error()).toBe(text('fail'));
    expect(p.calls.filter((call) => /\/failure$/.test(call.url))).toEqual([]);
    expect(p.queued()).toHaveLength(1);
    // An app may take its time: the post is not given up after 30 seconds.
    const slow = page({}, { embed: app, hang: 'https://app.example.test/forms/lead' });
    slow.submit();
    await tick(150);
    expect(slow.error()).toBe('');
    expect(slow.button().disabled).toBe(true);
  });

  it('sends only the known fields, whatever the visitor typed', async () => {
    const p = page({ submit: [{ status: 500, body: 'x' }] });
    p.input.value = 'secret answer';
    p.submit();
    await tick();
    const [report] = p.reports();
    expect(Object.keys(report!).sort()).toEqual(['_token', 'age', 'kind', 'rv', 'stage', 'status']);
    expect(JSON.stringify(report)).not.toContain('secret');
  });
});

import { describe, it, expect } from 'vitest';
import {
  renderTemplate,
  renderAllValues,
  resolveRecipients,
  buildEmailMessage,
  emailFieldsFromForm,
} from '../../lib/email/render-email';
import { formEmailTemplateWarnings, tripleBraceFields, unescapedValuesWarning } from '../../lib/email/unescaped-values';
import type { EmailActionConfig, EmailConnector, FormStep } from '@typeroll/shared';

const connector: EmailConnector = { type: 'smtp', from: 'Site <no-reply@site.com>', config: {} };

describe('email render', () => {
  it('escapes {{field}} and {{{field}}} alike in HTML mode', () => {
    const data = { name: '<b>Al</b>', bio: '<i>hi</i>' };
    const out = renderTemplate('Hi {{name}} — {{{bio}}}', data, true);
    expect(out).toBe('Hi &lt;b&gt;Al&lt;/b&gt; — &lt;i&gt;hi&lt;/i&gt;');
  });

  it('leaves {{{field}}} as it was sent only when unescaped values are allowed', () => {
    const data = { name: '<b>Al</b>', bio: '<i>hi</i>' };
    expect(renderTemplate('Hi {{name}} — {{{bio}}}', data, true, true)).toBe('Hi &lt;b&gt;Al&lt;/b&gt; — <i>hi</i>');
    expect(renderTemplate('{{{ bio }}}', data, true, false)).toBe('&lt;i&gt;hi&lt;/i&gt;');
  });

  it('never reads a substituted value as a token', () => {
    const data = { a: '{{b}} {{{b}}}', b: 'secret' };
    expect(renderTemplate('{{{a}}} / {{a}}', data, true, true)).toBe('{{b}} {{{b}}} / {{b}} {{{b}}}');
    expect(renderTemplate('{{{a}}}', data, false)).toBe('{{b}} {{{b}}}');
  });

  it('emits raw values in text mode (no escaping)', () => {
    const out = renderTemplate('Hi {{name}}', { name: '<b>Al</b>' }, false);
    expect(out).toBe('Hi <b>Al</b>');
  });

  it('joins array values', () => {
    expect(renderTemplate('{{tags}}', { tags: ['a', 'b'] }, true)).toBe('a, b');
  });

  it('renders an escaped HTML table for include_all', () => {
    const html = renderAllValues({ email: 'a@b.com', note: '<x>' }, 'html');
    expect(html).toContain('email');
    expect(html).toContain('a@b.com');
    expect(html).toContain('&lt;x&gt;');
    expect(html).not.toContain('<x>');
  });

  it('renders a plain-text list for include_all', () => {
    expect(renderAllValues({ a: '1', b: '2' }, 'text')).toBe('a: 1\nb: 2');
  });

  it('resolves and validates templated recipients', () => {
    expect(resolveRecipients('{{email}}', { email: 'user@x.com' })).toBe('user@x.com');
    expect(resolveRecipients('{{email}}', { email: 'not-an-email' })).toBeNull();
    expect(resolveRecipients('a@x.com, bad, b@y.com', {})).toBe('a@x.com, b@y.com');
  });

  it('builds an autoresponder message to the submitter', () => {
    const action: EmailActionConfig = {
      to: '{{email}}',
      subject: 'Thanks {{name}}',
      body: '<p>Hi {{name}}</p>',
    };
    const { message, error } = buildEmailMessage(
      action,
      { email: 'user@x.com', name: 'Al' },
      connector,
    );
    expect(error).toBeUndefined();
    expect(message!.to).toBe('user@x.com');
    expect(message!.subject).toBe('Thanks Al');
    expect(message!.html).toBe('<p>Hi Al</p>');
    expect(message!.from).toBe('Site <no-reply@site.com>');
  });

  it('appends all values for an admin notification', () => {
    const action: EmailActionConfig = {
      to: 'admin@site.com',
      subject: 'New submission',
      body: '<p>New one:</p>',
      include_all: true,
    };
    const { message } = buildEmailMessage(action, { email: 'u@x.com', msg: 'hello' }, connector);
    expect(message!.html).toContain('<hr>');
    expect(message!.html).toContain('hello');
  });

  it('returns an error when recipient cannot be resolved', () => {
    const action: EmailActionConfig = { to: '{{email}}', subject: 's', body: 'b' };
    const { message, error } = buildEmailMessage(action, { email: '' }, connector);
    expect(message).toBeUndefined();
    expect(error).toMatch(/no valid recipient/);
  });

  it('strips newlines from the subject', () => {
    const action: EmailActionConfig = { to: 'a@b.com', subject: 'Line1\nLine2', body: 'b' };
    const { message } = buildEmailMessage(action, {}, connector);
    expect(message!.subject).toBe('Line1 Line2');
  });
});

describe('email render: labelled include_all listing', () => {
  const steps: FormStep[] = [
    {
      id: 'about',
      blocks: [
        { id: 'utm', type: 'form/hidden', data: { name: 'utm_source', value: '' } },
        { id: 'name', type: 'form/text', data: { name: 'name', label: 'Ditt namn' } },
        {
          id: 'grid',
          type: 'core/columns',
          data: {},
          slots: [[
            {
              id: 'ai',
              type: 'form/radio_group',
              data: {
                name: 'ai_status',
                label: 'Var står ni med AI i dag?',
                choices: [
                  { value: 'none', label: 'Inte börjat' },
                  { value: 'pilot', label: 'Pilot pågår' },
                  { value: 'same', label: 'same' },
                ],
              },
            },
          ]],
        },
      ],
    },
    {
      id: 'details',
      blocks: [
        {
          id: 'box',
          type: 'core/container',
          data: {},
          children: [
            {
              id: 'topics',
              type: 'form/checkbox_group',
              data: { name: 'topics', label: 'Ämnen', choices: [{ value: 'seo', label: 'Sök & SEO' }, { value: 'ads', label: 'Annonser' }] },
            },
            { id: 'msg', type: 'form/textarea', data: { name: 'message', label: 'Meddelande' } },
            { id: 'ref', type: 'form/hidden', data: { name: 'ref', value: '' } },
            { id: 'nolabel', type: 'form/text', data: { name: 'company', label: '' } },
            { id: 'consent', type: 'form/consent', data: { name: 'consent', text: '<p>Jag godkänner <a href="/p">villkoren</a> &amp; policyn</p>' } },
          ],
        },
      ],
    },
  ];
  const fields = emailFieldsFromForm({ steps });

  it('derives fields in form order, including nested containers and slots', () => {
    expect(fields.map((f) => f.name)).toEqual(['utm_source', 'name', 'ai_status', 'topics', 'message', 'ref', 'company', 'consent']);
    expect(fields.find((f) => f.name === 'utm_source')!.hidden).toBe(true);
    expect(fields.find((f) => f.name === 'company')!.label).toBeUndefined();
    expect(fields.find((f) => f.name === 'consent')!.label).toBe('Jag godkänner villkoren & policyn');
  });

  it('uses labels as headers, in form order, with undeclared keys last', () => {
    const data = { extra: 'x', message: 'hi', name: 'Al', company: 'Acme', ai_status: 'pilot' };
    expect(renderAllValues(data, 'text', fields)).toBe(
      'Ditt namn: Al\nVar står ni med AI i dag?: Pilot pågår\nMeddelande: hi\ncompany: Acme\nextra: x',
    );
  });

  it('shows choice labels for single and multiple choices', () => {
    expect(renderAllValues({ ai_status: 'same', topics: ['seo', 'ads', 'other'] }, 'text', fields)).toBe(
      'Var står ni med AI i dag?: same\nÄmnen: Sök & SEO, Annonser, other',
    );
    expect(renderAllValues({ topics: 'ads' }, 'text', fields)).toBe('Ämnen: Annonser');
  });

  it('omits empty hidden fields and keeps non-empty ones under their name', () => {
    const data = { utm_source: '', ref: 'newsletter', name: 'Al', message: '' };
    expect(renderAllValues(data, 'text', fields)).toBe('Ditt namn: Al\nMeddelande: \nref: newsletter');
    const labelled = emailFieldsFromForm({
      steps: [{ id: 's', blocks: [{ id: 'h', type: 'form/hidden', data: { name: 'utm_source', label: 'Kampanjkälla', value: '' } }] }],
    });
    expect(renderAllValues({ utm_source: 'linkedin' }, 'text', labelled)).toBe('Kampanjkälla: linkedin');
    expect(renderAllValues({ utm_source: '  ' }, 'text', labelled)).toBe('');
  });

  it('escapes labels and values and preserves textarea line breaks in HTML', () => {
    const escFields = emailFieldsFromForm({
      steps: [{ id: 's', blocks: [{ id: 'm', type: 'form/textarea', data: { name: 'message', label: 'Fråga <b>här</b>' } }] }],
    });
    const html = renderAllValues({ message: 'rad 1\n<script>x</script>' }, 'html', escFields);
    expect(html).toContain('Fråga &lt;b&gt;här&lt;/b&gt;');
    expect(html).toContain('rad 1\n&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('white-space:pre-wrap');
    expect(html).not.toContain('>message<');
  });

  it('labels the include_all listing in built messages, in both formats', () => {
    const action: EmailActionConfig = { to: 'admin@site.com', subject: 'New', body: 'New lead', include_all: true, format: 'text' };
    const data = { name: 'Al', utm_source: '', ai_status: 'none' };
    const { message } = buildEmailMessage(action, data, connector, fields);
    expect(message!.text).toBe('New lead\n\nDitt namn: Al\nVar står ni med AI i dag?: Inte börjat');
    const { message: html } = buildEmailMessage({ ...action, format: 'html' }, data, connector, fields);
    expect(html!.html).toContain('<th align="left" style="padding:4px 12px 4px 0;vertical-align:top">Ditt namn</th>');
    expect(html!.html).not.toContain('utm_source');
  });

  it('keeps raw names in submission order without a form definition', () => {
    const data = { utm_source: '', b: '2', a: '1' };
    expect(renderAllValues(data, 'text')).toBe('utm_source: \nb: 2\na: 1');
    expect(buildEmailMessage({ to: 'a@b.com', subject: 's', body: 'b', include_all: true, format: 'text' }, data, connector).message!.text)
      .toBe('b\n\nutm_source: \nb: 2\na: 1');
  });

  it('lists only declared names once when a field repeats across steps', () => {
    const repeated = emailFieldsFromForm({
      steps: [
        { id: 'a', blocks: [{ id: 'e1', type: 'form/email', data: { name: 'email', label: 'E-post' } }] },
        { id: 'b', blocks: [{ id: 'e2', type: 'form/email', data: { name: 'email', label: 'Bekräfta' } }] },
      ],
    });
    expect(repeated).toHaveLength(1);
    expect(renderAllValues({ email: 'a@b.se' }, 'text', repeated)).toBe('E-post: a@b.se');
  });
});

describe('email render: reply-to', () => {
  const base: EmailActionConfig = { to: 'owner@site.com', subject: 's', body: 'b' };
  it('validates a templated reply-to like recipients and drops invalid values', () => {
    expect(buildEmailMessage({ ...base, reply_to: '{{email}}' }, { email: 'visitor@example.com' }, connector).message!.replyTo).toBe('visitor@example.com');
    expect(buildEmailMessage({ ...base, reply_to: '{{email}}' }, { email: 'not an address' }, connector).message!.replyTo).toBeUndefined();
    expect(buildEmailMessage({ ...base, reply_to: '{{email}}' }, { email: 'x@example.com\r\nBcc: evil@example.org' }, connector).message!.replyTo).toBeUndefined();
    expect(buildEmailMessage({ ...base, reply_to: '{{email}}, help@site.com' }, { email: 'bad' }, connector).message!.replyTo).toBe('help@site.com');
  });
});

describe('email render: include_all with a submitted recipient', () => {
  const data = { email: 'visitor@example.com', name: 'Al', message: 'secret note' };

  it('never appends all values when to, cc or bcc comes from a submitted field', () => {
    for (const recipients of [{ to: '{{email}}' }, { to: '{{{email}}}' }, { to: 'owner@site.com, {{ email }}' },
      { to: 'owner@site.com', cc: '{{email}}' }, { to: 'owner@site.com', bcc: '{{email}}' }]) {
      const action: EmailActionConfig = { ...recipients, subject: 'Thanks {{name}}', body: '<p>Hi {{name}}</p>', include_all: true };
      const html = buildEmailMessage(action, data, connector).message!.html!;
      expect(html).toBe('<p>Hi Al</p>');
      expect(html).not.toContain('secret note');
      const text = buildEmailMessage({ ...action, format: 'text' }, data, connector).message!.text!;
      expect(text).toBe('<p>Hi Al</p>');
    }
  });

  it('still renders explicit {{field}} tokens in a confirmation', () => {
    const action: EmailActionConfig = { to: '{{email}}', subject: 'About {{message}}', body: 'You wrote: {{message}}', include_all: true, format: 'text' };
    const { message } = buildEmailMessage(action, data, connector);
    expect(message!.subject).toBe('About secret note');
    expect(message!.text).toBe('You wrote: secret note');
  });

  it('keeps include_all for fixed recipients, including a templated reply-to', () => {
    const action: EmailActionConfig = { to: 'owner@site.com', cc: 'sales@site.com', reply_to: '{{email}}', subject: 's', body: 'b', include_all: true, format: 'text' };
    expect(buildEmailMessage(action, data, connector).message!.text).toBe('b\n\nemail: visitor@example.com\nname: Al\nmessage: secret note');
  });
});

describe('email render: unescaped values are off by default', () => {
  const xss = '<img src=x onerror=alert(1)>';
  const data = { email: 'visitor@example.com', name: 'Al <b>', message: xss };
  const base: EmailActionConfig = { to: 'owner@site.com', subject: 'From {{{name}}}', body: '<p>{{{message}}}</p><p>{{name}}</p>' };

  it('escapes a triple-brace value in an HTML body by default', () => {
    const html = buildEmailMessage(base, data, connector).message!.html!;
    expect(html).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p><p>Al &lt;b&gt;</p>');
    // An explicit false, or a value that is not exactly true, is the default too.
    expect(buildEmailMessage({ ...base, allow_unescaped_values: false }, data, connector).message!.html).toBe(html);
    expect(buildEmailMessage({ ...base, allow_unescaped_values: 'true' as unknown as boolean }, data, connector).message!.html).toBe(html);
  });

  it('inserts a triple-brace value as it was sent when the action opts in, and still escapes {{field}}', () => {
    const html = buildEmailMessage({ ...base, allow_unescaped_values: true }, data, connector).message!.html!;
    expect(html).toBe(`<p>${xss}</p><p>Al &lt;b&gt;</p>`);
  });

  it('does not HTML-escape a plain-text body, with either form and either setting', () => {
    for (const allow of [undefined, false, true]) {
      const { message } = buildEmailMessage({ ...base, format: 'text', body: 'A: {{message}}\nB: {{{message}}}\nC: {{name}} & co', allow_unescaped_values: allow }, data, connector);
      expect(message!.text).toBe(`A: ${xss}\nB: ${xss}\nC: Al <b> & co`);
      expect(message!.html).toBeUndefined();
    }
  });

  it('leaves the subject and the address headers as they were: plain text, validated addresses', () => {
    for (const allow of [undefined, true]) {
      const { message } = buildEmailMessage({ ...base, subject: 'From {{name}} / {{{name}}}\nX', reply_to: '{{{email}}}', cc: '{{email}}', allow_unescaped_values: allow }, data, connector);
      expect(message!.subject).toBe('From Al <b> / Al <b> X');
      expect(message!.replyTo).toBe('visitor@example.com');
      expect(message!.cc).toBe('visitor@example.com');
      expect(message!.to).toBe('owner@site.com');
    }
    expect(buildEmailMessage({ ...base, reply_to: '{{{message}}}', allow_unescaped_values: true }, data, connector).message!.replyTo).toBeUndefined();
  });

  it('keeps the all-values listing escaped, also when the action opts in', () => {
    const html = buildEmailMessage({ ...base, body: '<p>New</p>', include_all: true, allow_unescaped_values: true }, data, connector).message!.html!;
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain(xss);
    expect(html).toContain('Al &lt;b&gt;');
  });

  it('names the triple-brace tokens an editor should be told about', () => {
    expect(tripleBraceFields('{{{a}}} {{b}} {{{ c-d }}} {{{a}}}')).toEqual(['a', 'c-d']);
    expect(tripleBraceFields(undefined)).toEqual([]);
    expect(unescapedValuesWarning({ body: '<p>{{message}}</p>' })).toBeNull();
    expect(unescapedValuesWarning({ body: '{{{message}}}', format: 'text' })).toBeNull();
    expect(unescapedValuesWarning({ body: '<p>{{{message}}}</p>' })).toMatch(/\{\{\{message\}\}\}.*HTML-escaped.*unless allow_unescaped_values is on/);
    expect(unescapedValuesWarning({ body: '<p>{{{message}}}</p>', allow_unescaped_values: true })).toMatch(/allow_unescaped_values is on.*as it was sent/);
    expect(formEmailTemplateWarnings([
      { type: 'webhook', config: { url: 'https://x.test' } },
      { type: 'email', config: { body: 'plain {{a}}' } },
      { type: 'email', config: { body: '{{{a}}}' } },
    ])).toEqual([expect.stringMatching(/^Email 2: The body uses \{\{\{a\}\}\}\./)]);
    expect(formEmailTemplateWarnings(undefined)).toEqual([]);
  });
});

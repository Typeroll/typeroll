/**
 * Reference output of a published form per render version: the form shell
 * markup (with and without a Turnstile site key, and a multi-step form) and
 * the forms runtime script. A change that alters either for a released
 * version fails here; gate it on the next render version instead.
 */
import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, formsRuntimeJs, renderFormHtml, RENDER_VERSIONS } from '../index.js';
import type { Form } from '../types.js';

const registry = buildCoreBlockRegistry();

const contact: Form = {
  id: 'contact', name: 'Contact', created_at: 'x', actions: [], submit_text: 'Send',
  steps: [{ id: 'one', blocks: [
    { id: 'n', type: 'form/text', data: { name: 'name', label: 'Name', required: true } },
    { id: 'e', type: 'form/email', data: { name: 'email', label: 'Email', required: true } },
    { id: 'm', type: 'form/textarea', data: { name: 'message', label: 'Message' } },
  ] }],
};

const steps: Form = {
  id: 'quote', name: 'Quote', created_at: 'x', actions: [],
  steps: [
    { id: 'one', title: 'About you', blocks: [{ id: 'n', type: 'form/text', data: { name: 'website', label: 'Website' } }] },
    { id: 'two', title: 'Details', blocks: [{ id: 'm', type: 'form/textarea', data: { name: 'message', label: 'Message' } }] },
  ],
};

const embed = { submit_url: 'https://forms.example.test/api/forms/submit', submit_token: 'org.site.contact.signature' };

function shells(version: number): string {
  return [
    ['contact form', renderFormHtml(contact, embed, { registry, pow_bits: 15, lang: 'en', renderVersion: version })],
    ['contact form with Turnstile', renderFormHtml(contact, { ...embed, turnstile_site_key: '0x4AAAAAAAsitekey' }, { registry, pow_bits: 15, lang: 'sv', renderVersion: version })],
    ['multi-step form with a field named website', renderFormHtml(steps, embed, { registry, pow_bits: 15, lang: 'en', renderVersion: version })],
  ].map(([name, html]) => `<!-- ${name} -->\n${html}`).join('\n\n') + '\n';
}

for (const { version } of RENDER_VERSIONS) {
  describe(`render version ${version}`, () => {
    it('keeps the published form shell', async () => {
      await expect(shells(version)).toMatchFileSnapshot(`./__render-reference__/v${version}/form-shell.html`);
    });
    it('keeps the forms runtime', async () => {
      await expect(formsRuntimeJs(version)).toMatchFileSnapshot(`./__render-reference__/v${version}/forms-runtime.js`);
    });
  });
}

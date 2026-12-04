import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONNECTOR_CATALOG } from '../connector-catalog.generated';
import { connectorFormFields, connectorHostAllowed, connectorTagFields, parseConnector, renderConnectorTag, type Connector } from '../connectors';
import { INSTALLED_CONNECTORS_KEY, renderIntegrationTags } from '../integrations';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** A complete, made-up tool; tests change one thing at a time. */
const tool = (change: (draft: any) => void = () => {}): any => {
  const draft = {
    schema: 1, id: 'example_tool', name: 'Example', group: 'marketing', docs: 'https://example.com/help',
    connection: [{ key: 'site', label: 'Site', pattern: '^[a-z0-9]{1,20}$' }, { key: 'token', label: 'Token', secret: true, pattern: '^[A-Za-z0-9]{8,40}$' }],
    tag: { consent: 'marketing', placement: 'head', html: '<script src="https://example.com/{{site|upper}}.js"></script>' },
    form_action: {
      label: 'Send to Example', hosts: ['api.example.com'], headers: { Authorization: 'Bearer {{token}}' },
      fields: [{ key: 'email_field', type: 'form_field', label: 'Email', required: true, format: 'email' }],
      requests: [{ method: 'POST', url: 'https://api.example.com/people', json: { email: '{{email_field}}' } }],
    },
  };
  change(draft);
  return draft;
};

describe('bundled descriptions', () => {
  it('are all valid and up to date in the generated catalog', () => {
    for (const connector of CONNECTOR_CATALOG) expect(parseConnector(connector), connector.id).toEqual(connector);
    execFileSync(process.execPath, [here('../../scripts/generate-connectors.mjs'), '--check']);
  });

  it('write exactly the tags the hand-written catalog wrote', () => {
    // Recorded from the catalog before tools became descriptions.
    const { sample, out } = JSON.parse(readFileSync(here('./integration-tags.golden.json'), 'utf8'));
    const now = renderIntegrationTags(sample);
    expect(out.emitted).toHaveLength(20);
    expect(now).toEqual(out);
  });

  it('keep the Mailchimp key out of pages', () => {
    const mailchimp = CONNECTOR_CATALOG.find((c) => c.id === 'mailchimp')!;
    expect(connectorTagFields(mailchimp).map((f) => f.key)).toEqual(['user_id']);
    expect(connectorFormFields(mailchimp).map((f) => f.key)).toEqual(['api_key']);
  });
});

describe('checking a description', () => {
  it('accepts a complete one and keeps only known settings', () => {
    expect(parseConnector(tool())).toEqual(tool());
  });

  it.each<[string, (d: any) => void, RegExp]>([
    ['another format version', (d) => { d.schema = 2; }, /schema/],
    ['an unknown setting', (d) => { d.script = 'x'; }, /unknown setting "script"/],
    ['an id with two underscores', (d) => { d.id = 'a__b'; }, /id must be/],
    ['an open pattern', (d) => { d.connection[0].pattern = '[a-z]+'; }, /start with \^/],
    ['a pattern open on one side of |', (d) => { d.connection[0].pattern = '^a|b$'; }, /only inside parentheses/],
    ['a secret in a tag', (d) => { d.tag.html = '<script src="https://x.example/{{token}}"></script>'; }, /may not use the secret/],
    ['an undeclared value in a tag', (d) => { d.tag.html = '<script>{{nope}}</script>'; }, /not in connection/],
    ['a tag that skips consent', (d) => { d.tag.consent = 'necessary'; }, /tag.consent/],
    ['a request to another host', (d) => { d.form_action.requests[0].url = 'https://evil.example/x'; }, /not in form_action.hosts/],
    ['a plain http request', (d) => { d.form_action.requests[0].url = 'http://api.example.com/x'; }, /https:\/\//],
    ['a login in the address', (d) => { d.form_action.requests[0].url = 'https://{{token}}@api.example.com/'; }, /login/],
    ['every host', (d) => { d.form_action.hosts = ['*']; }, /hosts lists/],
    ['an IP address as host', (d) => { d.form_action.hosts = ['10.0.0.1']; }, /hosts lists/],
    ['a Host header', (d) => { d.form_action.headers = { Host: 'x' }; }, /may not set "Host"/],
    ['an undeclared value in a body', (d) => { d.form_action.requests[0].json = { a: '{{nope}}' }; }, /\{\{nope\}\}, which is not declared/],
    ['an unknown filter', (d) => { d.form_action.requests[0].json = { a: '{{email_field|eval}}' }; }, /not a valid placeholder/],
    ['an unknown operator', (d) => { d.form_action.requests[0].json = { $where: 'x' }; }, /unknown operator/],
    ['a name used twice', (d) => { d.form_action.fields[0].key = 'site'; }, /used twice/],
    ['its own consent field', (d) => { d.form_action.fields[0].key = 'consent_field'; }, /always available/],
    ['nothing to do', (d) => { delete d.tag; delete d.form_action; }, /a tag, a form_action or both/],
    ['too much', (d) => { d.description = 'x'.repeat(40_000); }, /at most 32 KB/],
  ])('refuses %s', (_name, change, reason) => {
    expect(parseConnector(tool(change))).toMatch(reason);
  });

  it('refuses input that is not a description', () => {
    for (const input of [null, undefined, 'x', [], 4]) expect(typeof parseConnector(input)).toBe('string');
  });
});

describe('hosts', () => {
  it('allows an exact host, or one label in place of *', () => {
    expect(connectorHostAllowed(['api.example.com'], 'api.example.com')).toBe(true);
    expect(connectorHostAllowed(['*.example.com'], 'us1.example.com')).toBe(true);
    for (const host of ['example.com', 'a.b.example.com', 'evilexample.com', 'example.com.evil.net', '.example.com']) expect(connectorHostAllowed(['*.example.com'], host), host).toBe(false);
  });
});

describe('installed tools on pages', () => {
  const installed = parseConnector(tool()) as Connector;
  const render = (config: Record<string, unknown>) => renderIntegrationTags({ [INSTALLED_CONNECTORS_KEY]: [installed], ...config });

  it('add their tag behind the consent gate', () => {
    const out = render({ example_tool__site: 'abc' });
    expect(out.emitted).toEqual(['example_tool']);
    expect(out.headConsent).toContain('https://example.com/ABC.js');
    expect(out.head).toBe('');
  });

  it('add nothing without a valid value', () => {
    for (const value of [undefined, '', 'A B', '"><script>']) expect(render({ example_tool__site: value }).emitted).toEqual([]);
  });

  it('never let a value leave its place, whatever the pattern allows', () => {
    const loose = parseConnector(tool((d) => { d.connection[0].pattern = '^.{1,200}$'; })) as Connector;
    for (const value of ['"onload=x', "'x", '</script>', 'a b', 'a\\b', '`x`', 'x'.repeat(301)]) expect(renderConnectorTag(loose, { example_tool__site: value }), value).toBe('');
  });

  it('cannot replace a bundled tool', () => {
    const fake = { ...installed, id: 'plausible' };
    expect(renderIntegrationTags({ [INSTALLED_CONNECTORS_KEY]: [fake], plausible__site: 'abc' }).emitted).toEqual([]);
  });
});

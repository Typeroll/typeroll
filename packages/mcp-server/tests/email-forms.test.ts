import { describe, expect, it, vi } from 'vitest';
import { emailTools } from '../src/tools/email.js';
import { formTools } from '../src/tools/forms.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer, effectFor, toolAllowed, TOOL_CAPABILITY } from '../src/server.js';
import { TyperollClient } from '../src/client.js';

function client() {
  return {
    get: vi.fn().mockResolvedValue({ ok: true }),
    put: vi.fn().mockResolvedValue({ ok: true }),
    post: vi.fn().mockResolvedValue({ ok: true }),
    del: vi.fn().mockResolvedValue({ ok: true }),
    rootGet: vi.fn().mockResolvedValue({ ok: true }),
    rootPut: vi.fn().mockResolvedValue({ ok: true }),
    rootPost: vi.fn().mockResolvedValue({ ok: true }),
    rootDelete: vi.fn().mockResolvedValue({ ok: true }),
  };
}
const tool = (list: typeof emailTools, name: string) => list.find((t) => t.name === name)!;

describe('email settings tools', () => {
  it('selects a granted account and updates campaign limits without provider credentials', async () => {
    const c = client(), deps = { client: c as never, siteId: 'site-a' };
    await tool(emailTools, 'set_email_settings').handler({ source: 'organization', bulk_email: { daily_limit: 25 } }, deps);
    expect(c.put).toHaveBeenCalledWith('site-a', 'integrations/email', { source: 'organization', bulk_email: { daily_limit: 25 } });
  });
  it('keeps owner operations at Organization scope and preserves the reviewed grant revision', async () => {
    const c = client(), deps = { client: c as never, siteId: 'site-a' }, input = { expected_revision: 'a'.repeat(64), allowed_site_ids: ['site-a'] };
    await tool(emailTools, 'get_organization_email_settings').handler({}, deps); expect(c.rootGet).toHaveBeenCalledWith('organization/email');
    await tool(emailTools, 'set_organization_email_settings').handler(input, deps); expect(c.rootPut).toHaveBeenCalledWith('organization/email', input);
    await tool(emailTools, 'remove_organization_email_settings').handler({ expected_revision: input.expected_revision }, deps);
    expect(c.rootDelete).toHaveBeenCalledWith('organization/email', { expected_revision: input.expected_revision });
    expect(c.put).not.toHaveBeenCalled();
  });
  it('call the v1 email connector routes', async () => {
    const c = client();
    const deps = { client: c as never, siteId: 'site-a' };
    await tool(emailTools, 'get_email_settings').handler({}, deps);
    expect(c.get).toHaveBeenCalledWith('site-a', 'integrations/email');

    await tool(emailTools, 'set_email_settings').handler({ type: 'postmark', from: 'Acme <hi@acme.com>', config: { server_token: 't' } }, deps);
    expect(c.put).toHaveBeenCalledWith('site-a', 'integrations/email', { type: 'postmark', from: 'Acme <hi@acme.com>', config: { server_token: 't' } });

    await tool(emailTools, 'set_email_settings').handler({ type: 'smtp', from: 'a@b.com', reply_to: 'r@b.com' }, deps);
    expect(c.put).toHaveBeenLastCalledWith('site-a', 'integrations/email', { type: 'smtp', from: 'a@b.com', reply_to: 'r@b.com', config: {} });

    await tool(emailTools, 'delete_email_settings').handler({}, deps);
    expect(c.del).toHaveBeenCalledWith('site-a', 'integrations/email');

    await tool(emailTools, 'send_test_email').handler({ to: 'me@example.com' }, deps);
    expect(c.post).toHaveBeenCalledWith('site-a', 'integrations/email/test', { to: 'me@example.com' });
  });

  it('call the v1 incoming email routes', async () => {
    const c = client();
    const deps = { client: c as never, siteId: 'site-a' };
    await tool(emailTools, 'get_incoming_email_settings').handler({}, deps);
    expect(c.get).toHaveBeenCalledWith('site-a', 'delivery/inbound');
    await tool(emailTools, 'set_incoming_email_forwarding').handler({ route_id: 'replies', revision: 'r1', enabled: true }, deps);
    expect(c.put).toHaveBeenCalledWith('site-a', 'delivery/inbound', { route_id: 'replies', revision: 'r1', enabled: true });
    const receipt = 'a'.repeat(64);
    await tool(emailTools, 'read_incoming_email_receipt').handler({ receipt_id: receipt }, deps);
    expect(c.get).toHaveBeenLastCalledWith('site-a', `delivery/inbound/${receipt}`);
  });
});

describe('form discovery and submission tools', () => {
  it('read capabilities and one submission through the v1 API', async () => {
    const c = client();
    const deps = { client: c as never, siteId: 'site-a' };
    await tool(formTools, 'get_form_capabilities').handler({}, deps);
    expect(c.get).toHaveBeenCalledWith('site-a', 'form-capabilities');
    await tool(formTools, 'read_form_submission').handler({ form_id: 'contact', submission_id: 'a/b' }, deps);
    expect(c.get).toHaveBeenLastCalledWith('site-a', 'forms/contact/submissions/a%2Fb');
  });
});

describe('registration', () => {
  it('registers the new tools, with admin effect for email changes', async () => {
    const api = new TyperollClient({ baseUrl: 'https://portal.test', apiKey: 'synthetic', fetchImpl: async () => Response.json({}) });
    const server = buildServer({ client: api, fixedSiteId: 'site', toolMode: 'compact' });
    const mcp = new Client({ name: 'email-forms-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await mcp.connect(b);
    try {
      for (const [name, effect] of [
        ['set_email_settings', 'admin'], ['delete_email_settings', 'admin'], ['send_test_email', 'admin'],
        ['set_incoming_email_forwarding', 'admin'], ['get_email_settings', 'read'], ['get_incoming_email_settings', 'read'],
        ['read_incoming_email_receipt', 'read'], ['get_form_capabilities', 'read'], ['read_form_submission', 'read'],
        ['set_organization_email_settings', 'admin'], ['remove_organization_email_settings', 'admin'], ['send_organization_test_email', 'admin'], ['get_organization_email_settings', 'read'],
        ['set_form_submission_spam', 'admin'], ['list_form_submissions', 'read'], ['export_form_submissions', 'read'],
      ] as const) {
        const result = await mcp.callTool({ name: 'describe_tool', arguments: { name } }) as { content: Array<{ text: string }> };
        expect(JSON.parse(result.content[0]!.text)).toMatchObject({ name, effect });
      }
    } finally {
      await mcp.close();
    }
  });
});

it('uses private intake query and explicit notification retry contracts', async () => {
  const c = client(), deps = { client: c as never, siteId: 'site-a' };
  await tool(formTools, 'list_form_intake_responses').handler({ form_id: 'survey', page_id: 'company', after_id: 'a'.repeat(64) }, deps);
  expect(c.get).toHaveBeenLastCalledWith('site-a', 'forms/survey/intake-responses', { page_id: 'company', after_id: 'a'.repeat(64) });
  await tool(formTools, 'retry_form_intake_notification').handler({ form_id: 'survey', page_id: 'company', submission_id: 'b'.repeat(64), event: 'first_answer' }, deps);
  expect(c.post).toHaveBeenLastCalledWith('site-a', 'forms/survey/intake-responses', { submission_id: 'b'.repeat(64), event: 'first_answer' }, { page_id: 'company' });
});

it('exports submissions one bounded page at a time, as rows or as CSV text', async () => {
  const c = client(), deps = { client: c as never, siteId: 'site-a' };
  await tool(formTools, 'export_form_submissions').handler({ form_id: 'contact' }, deps);
  expect(c.get).toHaveBeenLastCalledWith('site-a', 'forms/contact/submissions/export', { format: 'json', limit: 200, envelope: 'true' });
  await tool(formTools, 'export_form_submissions').handler({ form_id: 'a/b', format: 'csv', spam: 'include', from: '2026-03-01', to: '2026-03-31', limit: 50, cursor: 'c1' }, deps);
  expect(c.get).toHaveBeenLastCalledWith('site-a', 'forms/a%2Fb/submissions/export', { format: 'csv', spam: 'include', from: '2026-03-01', to: '2026-03-31', cursor: 'c1', limit: 50, envelope: 'true' });
  const schema = tool(formTools, 'export_form_submissions').inputSchema as Record<string, { safeParse: (value: unknown) => { success: boolean } }>;
  expect(schema.limit!.safeParse(1001).success).toBe(false);
  expect(schema.limit!.safeParse(1000).success).toBe(true);
  expect(schema.format!.safeParse('xlsx').success).toBe(false);
  expect(effectFor('export_form_submissions')).toBe('read');
  expect(TOOL_CAPABILITY.export_form_submissions).toBe('forms');
  expect(toolAllowed('export_form_submissions', 'read', 'read', false, ['forms'])).toBe(true);
  expect(toolAllowed('export_form_submissions', 'read', 'admin', false, ['publish'])).toBe(false);
});

it('lists and releases spam and changes the spam protection over the v1 routes', async () => {
  const c = { ...client(), patch: vi.fn().mockResolvedValue({ ok: true }) }, deps = { client: c as never, siteId: 'site-a' };
  await tool(formTools, 'list_form_submissions').handler({ form_id: 'contact', spam: 'only' }, deps);
  expect(c.get).toHaveBeenLastCalledWith('site-a', 'forms/contact/submissions', { spam: 'only' });
  await tool(formTools, 'set_form_submission_spam').handler({ form_id: 'contact', submission_id: 's1', spam: false }, deps);
  expect(c.patch).toHaveBeenLastCalledWith('site-a', 'forms/contact/submissions/s1', { spam: false });
  await tool(formTools, 'set_form_submission_spam').handler({ form_id: 'contact', submission_id: 's1', spam: false, run_actions: false }, deps);
  expect(c.patch).toHaveBeenLastCalledWith('site-a', 'forms/contact/submissions/s1', { spam: false, run_actions: false });
  await tool(formTools, 'set_form_spam_protection').handler({ content_filter: 'off' }, deps);
  expect(c.put).toHaveBeenLastCalledWith('site-a', 'integrations/form-spam-protection', { content_filter: 'off' });
  await tool(formTools, 'set_form_spam_protection').handler({ site_key: '0x4AAAAAAAkey' }, deps);
  expect(c.put).toHaveBeenLastCalledWith('site-a', 'integrations/form-spam-protection', { provider: 'turnstile', site_key: '0x4AAAAAAAkey' });
  const empty = await tool(formTools, 'set_form_spam_protection').handler({}, deps);
  expect(empty.isError).toBe(true);
  expect(c.put).toHaveBeenCalledTimes(2);
});

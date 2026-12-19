// Site members over MCP: each tool maps to one REST call, people management
// needs admin effect (the REST routes refuse anyone but owners and
// administrators again), a site member may still leave, and capabilities
// decide publishing and form submissions when the connection reports them.

import { describe, expect, it } from 'vitest';
import { TyperollClient } from '../src/client.js';
import { accessTools } from '../src/tools/access.js';
import { effectFor, toolAllowed, TOOL_CAPABILITY } from '../src/server.js';

interface Recorded { method: string; url: string; body: string | null }

function setup() {
  const calls: Recorded[] = [];
  const client = new TyperollClient({
    baseUrl: 'https://example.test',
    apiKey: 'typeroll_live_aaaa_bbbb',
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ method: init?.method ?? 'GET', url, body: typeof init?.body === 'string' ? init.body : null });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  return { client, calls, siteId: 'shop' };
}

const tool = (name: string) => {
  const found = accessTools.find(item => item.name === name);
  if (!found) throw new Error(`Tool ${name} not found`);
  return found;
};

describe('site member tools', () => {
  it('call the site members API', async () => {
    const { client, calls, siteId } = setup();
    await tool('list_site_members').handler({} as never, { client, siteId });
    await tool('invite_site_member').handler({ email: 'kund@example.test', role: 'editor', capabilities: ['publish'] } as never, { client, siteId });
    await tool('resend_site_member_invite').handler({ invite_id: 'abcdefghijklmnop' } as never, { client, siteId });
    await tool('revoke_site_member_invite').handler({ invite_id: 'abcdefghijklmnop' } as never, { client, siteId });
    await tool('update_site_member').handler({ user_id: 'u1', role: 'builder', capabilities: [] } as never, { client, siteId });
    await tool('remove_site_member').handler({ user_id: 'u1' } as never, { client, siteId });
    await tool('read_site_member_audit').handler({ limit: 20 } as never, { client, siteId });
    await tool('list_organization_site_members').handler({} as never, { client, siteId });
    expect(calls.map(call => `${call.method} ${new URL(call.url).pathname}${new URL(call.url).search}`)).toEqual([
      'GET /api/v1/sites/shop/members',
      'POST /api/v1/sites/shop/members/invites',
      'POST /api/v1/sites/shop/members/invites/abcdefghijklmnop/resend',
      'DELETE /api/v1/sites/shop/members/invites/abcdefghijklmnop',
      'PATCH /api/v1/sites/shop/members/u1',
      'DELETE /api/v1/sites/shop/members/u1',
      'GET /api/v1/sites/shop/members/audit?limit=20',
      'GET /api/v1/organization/site-members',
    ]);
    expect(JSON.parse(calls[1].body!)).toMatchObject({ email: 'kund@example.test', role: 'editor', capabilities: ['publish'] });
  });

  it('need admin effect, except leaving', () => {
    for (const name of ['list_site_members', 'invite_site_member', 'resend_site_member_invite', 'revoke_site_member_invite', 'update_site_member', 'read_site_member_audit', 'list_organization_site_members']) {
      expect(effectFor(name), name).toBe('admin');
    }
    expect(effectFor('remove_site_member')).toBe('write');
  });
});

describe('capabilities', () => {
  it('publishing follows `publish` when the connection reports capabilities', () => {
    expect(TOOL_CAPABILITY.trigger_deploy).toBe('publish');
    expect(toolAllowed('trigger_deploy', effectFor('trigger_deploy'), 'write', false, ['publish'])).toBe(true);
    expect(toolAllowed('trigger_deploy', effectFor('trigger_deploy'), 'admin', false, ['dns'])).toBe(false);
    // Without reported capabilities (API keys), the permission decides as before.
    expect(toolAllowed('trigger_deploy', effectFor('trigger_deploy'), 'admin')).toBe(true);
    expect(toolAllowed('trigger_deploy', effectFor('trigger_deploy'), 'read')).toBe(false);
  });

  it('domain changes that publish or switch traffic need `publish` on top of admin', () => {
    for (const name of ['prepare_publishing_domain_change', 'approve_publishing_domain_cutover', 'activate_domain', 'remove_domain']) {
      expect(TOOL_CAPABILITY[name]).toBe('publish');
      expect(toolAllowed(name, effectFor(name), 'admin', false, ['publish', 'dns', 'forms'])).toBe(true);
      expect(toolAllowed(name, effectFor(name), 'admin', false, ['dns', 'forms'])).toBe(false);
      // Unlike a deploy, `publish` does not replace the permission level (the routes also require admin).
      expect(toolAllowed(name, effectFor(name), 'read', false, ['publish'])).toBe(false);
      expect(toolAllowed('trigger_deploy', effectFor('trigger_deploy'), 'read', false, ['publish'])).toBe(true);
      // Without reported capabilities (API keys), the permission decides and the route checks `publish`.
      expect(toolAllowed(name, effectFor(name), 'admin')).toBe(true);
      expect(toolAllowed(name, effectFor(name), 'read')).toBe(false);
    }
    // Reading and saving domains stay at their permission; the guides refuse their traffic actions server-side.
    for (const name of ['read_publishing_domains', 'set_publishing_domains', 'guide_publishing_domain_change', 'guide_site_hosting_migration']) expect(TOOL_CAPABILITY[name]).toBeUndefined();
  });

  it('form submissions need `forms` on top of the permission', () => {
    expect(toolAllowed('list_form_submissions', effectFor('list_form_submissions'), 'read', false, ['forms'])).toBe(true);
    expect(toolAllowed('list_form_submissions', effectFor('list_form_submissions'), 'admin', false, ['publish'])).toBe(false);
    expect(toolAllowed('delete_form_submission', effectFor('delete_form_submission'), 'read', false, ['forms'])).toBe(false);
    expect(toolAllowed('delete_form_submission', effectFor('delete_form_submission'), 'write', false, ['forms'])).toBe(true);
    // Marking or releasing spam is admin work on submissions: `forms` on top of admin.
    expect(TOOL_CAPABILITY.set_form_submission_spam).toBe('forms');
    expect(toolAllowed('set_form_submission_spam', effectFor('set_form_submission_spam'), 'admin', false, ['publish'])).toBe(false);
    expect(toolAllowed('set_form_submission_spam', effectFor('set_form_submission_spam'), 'write', false, ['forms'])).toBe(false);
    expect(toolAllowed('set_form_submission_spam', effectFor('set_form_submission_spam'), 'admin', false, ['forms'])).toBe(true);
  });
});

describe('content type limits', () => {
  it('are listed, chosen and passed with an invitation, for administrators only', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const client = new TyperollClient({
      baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb',
      fetchImpl: async (input, init) => {
        calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const run = (name: string, args: object) => accessTools.find(tool => tool.name === name)!.handler(args as never, { client, siteId: 'shop' });
    await run('list_site_content_access', {});
    await run('set_site_content_access', { user_id: 'person', content_types: ['news'] });
    await run('invite_site_member', { email: 'a@example.test', role: 'editor', content_types: ['news'] });
    expect(calls).toEqual([
      { method: 'GET', path: '/api/v1/sites/shop/content-access', body: null },
      { method: 'PUT', path: '/api/v1/sites/shop/content-access/person', body: { content_types: ['news'] } },
      { method: 'POST', path: '/api/v1/sites/shop/members/invites', body: { email: 'a@example.test', role: 'editor', content_types: ['news'] } },
    ]);
    for (const name of ['list_site_content_access', 'set_site_content_access']) expect(effectFor(name)).toBe('admin');
  });
});

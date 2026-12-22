// @vitest-environment happy-dom
// A connection that keeps every page uncompressed says so on the hosting card,
// before anything is published, and in the publication history afterwards.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import CloudflarePermissionUpdate from '../../components/CloudflarePermissionUpdate';
import DeployHistory from '../../components/DeployHistory';
import { CLOUDFLARE_CAPABILITIES, type CloudflarePermissionReport } from '../../lib/publishing/cloudflare-capabilities';
import { compressionPermissionWarning, type TransportCompressionReport } from '../../lib/publishing/transport-compression';
import { customerDeployWarnings } from '../../lib/publishing/customer-messages';

let root: Root | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); });
async function render(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return container;
}

const report = (status: 'approval_required' | 'not_offered' | 'unknown' | 'available', extra: Partial<CloudflarePermissionReport> = {}): CloudflarePermissionReport => ({
  hosting_group_id: 'default', hosting_group_name: 'Default', connected: true, account_id: 'a', account_name: 'Example', auth_method: 'oauth', requested_optional_scopes: [],
  capabilities: [{ capability: 'transport_compression', status, enables: 'Send published HTML compressed', required_scopes: [], missing_scopes: [], next_step: 'Its operator must allow the scope.',
    ...(status === 'available' ? {} : { without: CLOUDFLARE_CAPABILITIES.transport_compression.without }) }],
  permission_update: { required: status === 'approval_required', missing_scopes: [], hosting_group_ids: ['default'], action: null, next_step: null, connect_url: '' }, ...extra,
});
const card = (value: CloudflarePermissionReport) => render(createElement(CloudflarePermissionUpdate, { groupId: 'default', report: value }));

describe('the hosting connection card', () => {
  it('warns that pages are sent uncompressed when one approval fixes it, and when only the operator can', async () => {
    const approve = await card(report('approval_required'));
    expect(approve.querySelector('[data-cloudflare-uncompressed]')?.textContent).toContain('Pages are sent uncompressed.');
    expect(approve.querySelector('button')?.textContent).toBe('Approve update');
    await act(async () => root!.unmount());
    const operator = await card(report('not_offered'));
    expect(operator.textContent).toContain('Pages are sent uncompressed.');
    expect(operator.textContent).toContain('Its operator must allow the scope.');
  });

  it('names the permission an API token needs, and is silent when the connection has it', async () => {
    expect((await card(report('unknown', { auth_method: 'api_token' }))).textContent).toContain('Zone → Config Rules → Edit');
    await act(async () => root!.unmount());
    expect((await card(report('available'))).textContent).toBe('');
  });
});

describe('the publication result', () => {
  const compression: TransportCompressionReport = { state: 'permission_required', code: 'permission_required', message: 'lacks it', hosts: ['www.example.com'], next_step: 'Approve it.', action: null, checked_at: '2026-12-22T10:00:00Z' };

  it('puts a missing permission among the warnings, in words a person understands', () => {
    const warning = compressionPermissionWarning(compression)!;
    expect(warning).toContain('HTML on www.example.com is sent uncompressed');
    expect(warning).toContain('Approve it.');
    expect(customerDeployWarnings([warning]).notes).toEqual([expect.stringMatching(/^Pages are sent uncompressed, so they load slower\./)]);
    expect(compressionPermissionWarning({ ...compression, state: 'enabled' })).toBeNull();
  });

  it('shows it once in the history, with a link, also when no single approval fixes it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ jobs: [{ id: 'job', status: 'succeeded', environment: 'production', started_at: '2026-12-22T10:00:00Z', finished_at: '2026-12-22T10:01:00Z', triggered_by: 'user', transport_compression: compression, warnings: [compressionPermissionWarning(compression)!] }] })));
    const history = await render(createElement(DeployHistory, { siteId: 'site' }));
    const notes = [...history.querySelectorAll('.dh__note')].map(note => note.textContent);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Pages are sent uncompressed');
    expect(history.querySelector('.dh__note a')?.textContent).toBe('Open Publishing settings');
  });
});

// Deployment hooks of a site transfer (lib/site-transfer/hooks.ts): the order
// they run in, and the hook that calls a deployment's bound service.

import { afterEach, describe, expect, it } from 'vitest';
import {
  registerSiteTransferHook, runSiteTransferHooks, serviceSiteTransferHook,
  type SiteTransferEvent, type SiteTransferHookService,
} from '../../lib/site-transfer/hooks';

const event: SiteTransferEvent = {
  transfer_id: '00000000-0000-4000-8000-000000000001',
  from: { org_id: 'org-a', site_id: 'shop' },
  to: { org_id: 'org-b', site_id: 'shop' },
  uid: 'uid-1',
  installations: [{ id: 'inst-1', extension_id: 'directory', developer_org_id: 'dev-org' }],
  completed_steps: ['freeze', 'unfreeze'],
};

const removals: Array<() => void> = [];
afterEach(() => { while (removals.length) removals.pop()!(); });

describe('site transfer hooks', () => {
  it('runs registered hooks in name order and reports them', async () => {
    const order: string[] = [];
    removals.push(registerSiteTransferHook('b', async () => { order.push('b'); }));
    removals.push(registerSiteTransferHook('a', async () => { order.push('a'); }));
    expect(await runSiteTransferHooks(event)).toEqual(['a', 'b']);
    expect(order).toEqual(['a', 'b']);
  });

  it('calls the bound service with the event and the issuer', async () => {
    const calls: unknown[] = [];
    const service: SiteTransferHookService = { siteTransferred: async (call) => { calls.push(call); } };
    removals.push(registerSiteTransferHook('deployment', serviceSiteTransferHook(() => service, () => 'https://portal.example.test')));
    expect(await runSiteTransferHooks(event)).toEqual(['deployment']);
    expect(calls).toEqual([{ ...event, issuer: 'https://portal.example.test' }]);
  });

  it('does nothing while no service is bound', async () => {
    let issuerRead = false;
    removals.push(registerSiteTransferHook('deployment', serviceSiteTransferHook(() => null, () => { issuerRead = true; return 'x'; })));
    await expect(runSiteTransferHooks(event)).resolves.toEqual(['deployment']);
    expect(issuerRead).toBe(false);
  });

  it('passes a failure of the service on, so the step is retried', async () => {
    let attempts = 0;
    const service: SiteTransferHookService = { siteTransferred: async () => { attempts++; if (attempts === 1) throw new Error('app unavailable'); } };
    removals.push(registerSiteTransferHook('deployment', serviceSiteTransferHook(() => service, () => 'https://portal.example.test')));
    await expect(runSiteTransferHooks(event)).rejects.toThrow('app unavailable');
    await expect(runSiteTransferHooks(event)).resolves.toEqual(['deployment']);
    expect(attempts).toBe(2);
  });
});

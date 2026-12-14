// Deployment hooks of a site transfer (lib/site-transfer/hooks.ts): the order
// they run in, and the hook that calls a deployment's bound service.

import { afterEach, describe, expect, it } from 'vitest';
import {
  SiteTransferDecisionRequired, activeSiteTransferHooks, registerSiteTransferHook, runSiteTransferHooks, serviceSiteTransferHook,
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
  it('collects decision_required results from every hook, in full and named by hook', async () => {
    const long = `Keep binding A or B for ${'very-long-app-name-'.repeat(60)}`;
    const ran: string[] = [];
    const service: SiteTransferHookService = { siteTransferred: async () => ({ status: 'decision_required', message: 'Two bindings', decisions: [
      { code: 'binding_conflict', message: long, installation_id: 'inst-1', extension_id: 'directory', details: { candidates: ['a', 'b'] } },
      { code: 'binding_conflict', message: 'Second one', installation_id: 'inst-2', extension_id: 'booking' },
    ] }) };
    removals.push(registerSiteTransferHook('deployment', serviceSiteTransferHook(() => service, () => 'https://portal.example.test')));
    // Later hooks still run in the same pass.
    removals.push(registerSiteTransferHook('zz-local', async () => { ran.push('zz-local'); }));
    const error = await runSiteTransferHooks(event).catch(caught => caught);
    expect(error).toBeInstanceOf(SiteTransferDecisionRequired);
    expect(error.code).toBe('site_transfer_decision_required');
    expect(ran).toEqual(['zz-local']);
    expect(error.decisions).toEqual([
      { hook: 'deployment', code: 'binding_conflict', message: long, installation_id: 'inst-1', extension_id: 'directory', details: { candidates: ['a', 'b'] } },
      { hook: 'deployment', code: 'binding_conflict', message: 'Second one', installation_id: 'inst-2', extension_id: 'booking', details: null },
    ]);
    expect(error.message).toContain(long);
    expect(error.message.split('\n')).toHaveLength(2);
  });

  it('accepts a decision thrown by an in-process hook, and one given without a list', async () => {
    removals.push(registerSiteTransferHook('a', async () => { throw new SiteTransferDecisionRequired('Pick a plan', []); }));
    removals.push(registerSiteTransferHook('b', async () => ({ status: 'decision_required', message: 'Choose the owner', decisions: [] })));
    const error = await runSiteTransferHooks(event).catch(caught => caught);
    expect(error.decisions).toEqual([
      expect.objectContaining({ hook: 'a', code: 'decision_required', message: 'Pick a plan' }),
      expect.objectContaining({ hook: 'b', code: 'decision_required', message: 'Choose the owner' }),
    ]);
  });

  it('treats done results as done, and an unknown result or a thrown error as an ordinary failure', async () => {
    removals.push(registerSiteTransferHook('a', async () => ({ status: 'done' })));
    expect(await runSiteTransferHooks(event)).toEqual(['a']);
    const remove = registerSiteTransferHook('b', async () => ({ status: 'maybe' }) as never);
    await expect(runSiteTransferHooks(event)).rejects.toThrow('returned a result Core does not know');
    remove();
    // An error is never read as a decision, whatever it says (a service binding keeps only its message).
    removals.push(registerSiteTransferHook('c', async () => { throw Object.assign(new Error('decision_required'), { code: 'site_transfer_decision_required' }); }));
    const error = await runSiteTransferHooks(event).catch(caught => caught);
    expect(error).not.toBeInstanceOf(SiteTransferDecisionRequired);
  });
  it('counts a bound-service hook as in effect only while a service is bound', async () => {
    let service: SiteTransferHookService | null = null;
    removals.push(registerSiteTransferHook('deployment', serviceSiteTransferHook(() => service, () => 'https://portal.example.test')));
    expect(activeSiteTransferHooks()).toEqual([]);
    service = { siteTransferred: async () => {} };
    expect(activeSiteTransferHooks()).toEqual(['deployment']);
    service = null;
    removals.push(registerSiteTransferHook('my-records', async () => {}));
    expect(activeSiteTransferHooks()).toEqual(['my-records']);
  });
});

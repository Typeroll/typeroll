// @vitest-environment happy-dom
// The hosting migration card follows the publishing cards: one sentence, one
// button, and the technical text (API steps, codes, records, proofs) collapsed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { HostingMigrationCard, HOSTING_NO_PUBLISH_TEXT } from '../../components/HostingMigrationCard';

const SITE = 'shop';
const URL_BASE = `/api/sites/${SITE}/publishing/hosting-migration`;

const migration = (extra: Record<string, unknown> = {}) => ({
  id: 'm1', state: 'live', mode: 'dns_switch', error: null, source: { website_host: 'www.example.com' }, target: { hosting_group_id: 'group-b', project: 'newproj' },
  copy: { unique: 4, cursor: 4 }, zone: null, proof: { checked_at: '2026-12-12T10:00:00Z', ok: true, items: [{ id: 'dns', ok: true, required: true, message: 'DNS points at newproj.pages.dev.' }] },
  warnings: [], leftovers: [], after_activation: [], ...extra,
});

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals();
});
const settle = () => act(async () => { for (let step = 0; step < 5; step++) await new Promise(resolve => setTimeout(resolve, 0)); });

async function render(view: Record<string, unknown>, props: { targetGroupId?: string; after?: Record<string, unknown>; canPublish?: boolean } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const posts: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posts.push(JSON.parse(String(init.body))); return Response.json(props.after ?? view); }
    return Response.json(view);
  }));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(createElement(HostingMigrationCard, { siteId: SITE, targetGroupId: props.targetGroupId, onClose: () => {}, ...(props.canPublish === undefined ? {} : { canPublish: props.canPublish }) })));
  await settle();
  /** Buttons a person sees without opening anything collapsed. */
  const visibleButtons = () => [...container.querySelectorAll('button')].filter(node => !node.closest('details')).map(node => node.textContent);
  const summary = () => container.querySelector('[data-hosting-migration-summary]')!.textContent;
  return { container, posts, visibleButtons, summary };
}

describe('Hosting migration card', () => {
  it('before the start: one sentence, Start copying, the API steps and the mode choice collapsed', async () => {
    const { container, visibleButtons, summary, posts } = await render({ migration: null, next_action: 'start', next_step: 'Start the migration (start with hosting_group_id and mode dns_switch).',
      check: { ready: true, mode: 'dns_switch', suggested_mode: 'dns_switch', blockers: [], warnings: [{ code: 'analytics', message: 'The old Web Analytics site stays.' }], steps: ['Copy', 'Approve', 'Clean up'] } }, { targetGroupId: 'group-b' });
    expect(summary()).toBe('Typeroll copies the live site to the new account first; nothing changes for visitors until you approve the move.');
    expect(visibleButtons()).toEqual(['Start copying']);
    const details = container.querySelector<HTMLDetailsElement>('[data-hosting-migration-details]')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('start with hosting_group_id');
    expect(details.querySelectorAll('ol li')).toHaveLength(3);
    expect(container.querySelector('[data-hosting-migration-options] select')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('.hosting-migration__action button')!.click());
    expect(posts[0]).toMatchObject({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
  });

  it('a blocked target says the first blocker in one sentence and keeps its code under Details', async () => {
    const { container, visibleButtons, summary } = await render({ migration: null, next_action: 'resolve_blockers', next_step: 'x',
      check: { ready: false, mode: null, suggested_mode: null, blockers: [{ code: 'artifact_unavailable', message: 'The build artifact is gone. Publish once with current Core, then migrate within 7 days.' }], warnings: [], steps: [] } }, { targetGroupId: 'group-b' });
    expect(summary()).toBe('The build artifact is gone.');
    expect(visibleButtons()).toEqual(['Close']);
    expect(container.querySelector('[data-hosting-migration-details] code')?.textContent).toBe('artifact_unavailable');
  });

  it('live: one approved primary action; rollback and finish stay under Other options', async () => {
    const { container, visibleButtons, summary, posts } = await render({ migration: migration(), next_action: 'cleanup', next_step: 'Remove the old project (cleanup with confirm_live_domains: true).',
      rollback_available: true, finish_available: true, cancel_available: false });
    expect(summary()).toBe('The new account serves the site; remove the old project when you are satisfied.');
    expect(visibleButtons()).toEqual(['Remove the old project']);
    const primary = container.querySelector<HTMLButtonElement>('.hosting-migration__action button')!;
    expect(primary.disabled).toBe(true);
    const options = container.querySelector<HTMLDetailsElement>('[data-hosting-migration-options]')!;
    expect(options.open).toBe(false);
    expect([...options.querySelectorAll('button')].map(node => node.textContent)).toEqual(['Roll back', 'Finish']);
    expect(container.querySelector<HTMLDetailsElement>('[data-hosting-migration-details]')!.textContent).toContain('DNS points at newproj.pages.dev.');
    await act(async () => container.querySelector<HTMLInputElement>('.hosting-migration__action input[type="checkbox"]')!.click());
    expect(primary.disabled).toBe(false);
    await act(async () => primary.click());
    expect(posts[0]).toEqual({ action: 'cleanup', confirm_live_domains: true });
  });

  it('copying the records: the plan is collapsed and items that do not move need an acknowledgement', async () => {
    const zone = { name: 'example.com', target_name_servers: ['a.ns.cloudflare.com', 'b.ns.cloudflare.com'], plan: { digest: 'd1',
      items: [{ action: 'copy', record: { type: 'MX', name: 'example.com', content: 'mx.example.net' } }, { action: 'switch', record: { type: 'CNAME', name: 'www.example.com', content: 'newproj.pages.dev', proxied: true } }],
      manual: [{ item: 'Email Routing', reason: 'Cloudflare does not copy it.' }], warnings: [] } };
    const { container, visibleButtons, summary, posts } = await render({ migration: migration({ state: 'ready', mode: 'zone_moves', zone, proof: null }), next_action: 'apply_dns', next_step: 'Apply the reviewed records (apply_dns with plan_digest).', cancel_available: true });
    expect(summary()).toBe('Copy the 2 reviewed records to the new zone.');
    expect(visibleButtons()).toEqual(['Copy the records']);
    expect(container.querySelectorAll('[data-hosting-migration-details] tbody tr')).toHaveLength(2);
    const primary = container.querySelector<HTMLButtonElement>('.hosting-migration__action button')!;
    expect(primary.disabled).toBe(true);
    await act(async () => container.querySelector<HTMLInputElement>('.hosting-migration__action input[type="checkbox"]')!.click());
    await act(async () => primary.click());
    expect(posts[0]).toEqual({ action: 'apply_dns', plan_digest: 'd1', acknowledge_manual_items: true });
  });

  it('names the nameservers in the one sentence while it waits for the owner', async () => {
    const zone = { name: 'example.com', target_name_servers: ['a.ns.cloudflare.com', 'b.ns.cloudflare.com'], plan: null };
    const { visibleButtons, summary } = await render({ migration: migration({ state: 'armed', mode: 'zone_moves', zone, proof: null }), next_action: 'expect_activation', next_step: 'Then call expect_activation.', rollback_available: true });
    expect(summary()).toBe('At your registrar, set the nameservers of example.com to a.ns.cloudflare.com and b.ns.cloudflare.com, then confirm here.');
    expect(visibleButtons()).toEqual(['I changed the nameservers']);
  });

  it('a stopped migration says the first sentence of its error and offers Retry', async () => {
    const { container, visibleButtons, summary } = await render({ migration: migration({ state: 'failed', proof: null, error: { code: 'artifact_deploy_failed', message: 'Cloudflare could not deploy the copied output. Retry; the live site is unchanged.' } }),
      next_action: 'retry', next_step: 'Retry, or cancel the migration.', cancel_available: true });
    expect(summary()).toBe('Cloudflare could not deploy the copied output.');
    expect(visibleButtons()).toEqual(['Retry']);
    expect([...container.querySelectorAll('[data-hosting-migration-options] button')].map(node => node.textContent)).toEqual(['Cancel migration']);
    expect(container.querySelector('[data-hosting-migration-details] code')?.textContent).toBe('artifact_deploy_failed');
  });

  describe('an owner without publish', () => {
    it('is not offered the approval, and is told who can approve', async () => {
      const { container, visibleButtons, posts } = await render({ migration: migration({ state: 'ready', proof: null }), next_action: 'approve', next_step: 'Approve the move.', cancel_available: true }, { canPublish: false });
      expect(visibleButtons()).toEqual([]);
      expect(container.querySelector('.hosting-migration__action [role="note"]')?.textContent).toBe(HOSTING_NO_PUBLISH_TEXT);
      // Cancelling before anything switched changes nothing live and stays available.
      expect([...container.querySelectorAll('[data-hosting-migration-options] button')].map(node => node.textContent)).toEqual(['Cancel migration']);
      expect(posts).toEqual([]);
    });

    it('keeps cleanup and finish once live, but not the rollback', async () => {
      const { container, visibleButtons } = await render({ migration: migration(), next_action: 'cleanup', next_step: 'Remove the old project.',
        rollback_available: true, finish_available: true, cancel_available: false }, { canPublish: false });
      expect(visibleButtons()).toEqual(['Remove the old project']);
      expect([...container.querySelectorAll('[data-hosting-migration-options] button')].map(node => node.textContent)).toEqual(['Finish']);
      expect(container.querySelector('[role="note"]')?.textContent).toBe(HOSTING_NO_PUBLISH_TEXT);
    });

    it('is not offered to withdraw an approval that waits for the nameservers', async () => {
      const zone = { name: 'example.com', target_name_servers: ['a.ns.cloudflare.com'], source_name_servers: ['old.ns.example'], plan: null };
      const { container } = await render({ migration: migration({ state: 'armed', mode: 'zone_moves', zone, proof: null }), next_action: 'expect_activation', next_step: 'Then call expect_activation.', rollback_available: true }, { canPublish: false });
      expect([...container.querySelectorAll('button')].map(node => node.textContent)).not.toContain('Withdraw approval');
      expect(container.querySelector('[role="note"]')?.textContent).toBe(HOSTING_NO_PUBLISH_TEXT);
    });
  });

  it('asks to accept a missing certificate also when Cloudflare refused no step', async () => {
    const { container, posts } = await render({ migration: migration({ state: 'ready', mode: 'zone_moves', activation_gap: [{ code: 'edge_certificate', hosts: ['www.example.com'], message: 'www.example.com has no certificate at first.' }], zone: { name: 'example.com', target_name_servers: [], plan: null } }), next_action: 'approve', next_step: 'x' });
    const boxes = [...container.querySelectorAll<HTMLInputElement>('.hosting-migration__action input')];
    expect(boxes).toHaveLength(2);
    expect(container.querySelector('.hosting-migration__action')!.textContent).toContain('www.example.com has no certificate at first.');
    for (const box of boxes) await act(async () => box.click());
    await act(async () => container.querySelector<HTMLButtonElement>('.hosting-migration__action button')!.click());
    expect(posts[0]).toMatchObject({ action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
  });

  it('sends a move that belongs to a transfer to its own page and offers nothing else', async () => {
    const { container, visibleButtons } = await render({ migration: migration({ state: 'proven', transfer_id: 't-1' }), next_action: 'hand_over', next_step: 'x' });
    expect(container.querySelector('a')!.getAttribute('href')).toBe('/app/settings/transfers/t-1');
    expect(visibleButtons()).toEqual([]);
    expect(container.querySelector('details')).toBeNull();
  });
});

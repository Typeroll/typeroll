// @vitest-environment happy-dom
// The domain journey offers publishing for the new domain, the traffic switch and its rollback
// only to people who may publish; others keep the checks and are told who can continue.
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PublishingDomainGuide, { DOMAIN_NO_PUBLISH_TEXT } from '../../components/PublishingDomainGuide';

let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const guide = (next_action: string, cutover: { state: string; errors: string[] } | null = null) => ({
  title: 'Domain move', revision: 'r1', state: 'ready', current_phase: 'switch', traffic_live: false, next_action, can_prepare: true,
  candidate: { id: 'c1' }, cutover, checks: [{ id: 'certificate', status: 'ok', message: 'Certificate ready.' }],
  switch_summary: { interruption: 'No interruption expected.', rollback: 'Rollback restores the saved records.', validation_timeout_minutes: 15 },
});

async function mount(body: unknown, canPublish?: boolean) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('domain-guide') ? Response.json(body) : Response.json({})));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingDomainGuide, { siteId: 'site-1', ...(canPublish === undefined ? {} : { canPublish }) })));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return container;
}
const buttons = (container: HTMLElement) => [...container.querySelectorAll('button')].map(button => button.textContent);

it.each([
  ['prepare', null, 'Publish for the new domain'],
  ['refresh', null, 'Refresh domain setup'],
  ['resolve_noindex', null, 'Turn off noindex and publish for the new domain'],
  ['approve', null, 'Review traffic switch'],
  ['none', { state: 'live', errors: [] }, 'Restore previous traffic'],
])('offers %s to people who may publish', async (next, cutover, label) => {
  const container = await mount(guide(next, cutover));
  expect(buttons(container)).toContain(label);
  expect(container.textContent).not.toContain(DOMAIN_NO_PUBLISH_TEXT);
});

it.each([
  ['prepare', null, 'Publish for the new domain'],
  ['refresh', null, 'Refresh domain setup'],
  ['resolve_noindex', null, 'Turn off noindex and publish for the new domain'],
  ['approve', null, 'Review traffic switch'],
  ['none', { state: 'live', errors: [] }, 'Restore previous traffic'],
])('hides %s without publish and says who can continue', async (next, cutover, label) => {
  const container = await mount(guide(next, cutover), false);
  expect(buttons(container)).not.toContain(label);
  expect(buttons(container)).toContain('Refresh checks');
  expect(container.querySelector('[role="note"]')?.textContent).toBe(DOMAIN_NO_PUBLISH_TEXT);
});

it('keeps the inert actions for administrators without publish', async () => {
  const container = await mount(guide('retry_validation'), false);
  expect(buttons(container)).toContain('Retry validation');
  expect(container.textContent).not.toContain(DOMAIN_NO_PUBLISH_TEXT);
});

it('shows a check that asks for nothing as a note, not as an action', async () => {
  const body = { ...guide('none'), traffic_live: true, checks: [
    { id: 'website_record_not_proxied:blog.example.com', status: 'info', message: 'blog.example.com is live and its website record is DNS only. No action is required.' },
    { id: 'publishing_ready', status: 'action_required', message: 'Connect a repository.' }] };
  const items = [...(await mount(body)).querySelectorAll('ol li')].map(item => item.textContent ?? '');
  expect(items[0]).toMatch(/^Note — blog\.example\.com is live/);
  expect(items[0]).not.toContain('Action needed');
  expect(items[1]).toMatch(/^Action needed/);
  expect(buttons(document.body)).not.toContain('Refresh domain setup');
});

// @vitest-environment happy-dom
// The AI usage page as an Organization administrator sees it: the report of
// lib/ai/usage-ledger.ts rendered on the server by components/AiUsageReport.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { paths } from '@typeroll/shared';
import AiUsageReport, { usageCost, usageKeyLabel } from '../../components/AiUsageReport';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'org-a';
const accepted = (async () => new Response('{}', { status: 200 })) as never;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('ANTHROPIC_BASE_URL', '');
  vi.stubEnv('OPENAI_BASE_URL', '');
});
afterEach(() => { vi.unstubAllEnvs(); });

async function seeded(options: { secondKey?: boolean } = {}) {
  const store = (await import('../../lib/datastore')).getStore();
  for (const [id, name] of [['alpha', 'Alpha & Sons'], ['gone', 'Gone Site']]) await store.setDoc(paths.site(ORG, id), { name, created_at: '2026-01-01' });
  const { setAiKey, setProviderKey } = await import('../../lib/ai/organization-ai');
  await setAiKey(ORG, { userId: 'owner' }, 'sk-ant-api03-FAKE-usage-page-key-00000WXYZ', accepted);
  if (options.secondKey) await setProviderKey(ORG, 'openai', { userId: 'owner' }, 'sk-proj-FAKE-usage-page-key-000000ABCD', accepted);
  const { recordAiUsage, aiUsageReport } = await import('../../lib/ai/usage-ledger');
  const { ASSISTANT_MODEL } = await import('../../lib/ai/models');
  const at = new Date('2026-03-10T10:00:00Z');
  await recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant', input_tokens: 1_200_000, output_tokens: 300_000, cost_usd: 12.5, at });
  await recordAiUsage({ orgId: ORG, siteId: 'gone', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'workflow', input_tokens: 1000, output_tokens: 100, cost_usd: 0.004, at });
  await recordAiUsage({ orgId: ORG, siteId: null, provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'site_planning', input_tokens: 10, output_tokens: 10, cost_usd: 0.25, at });
  if (options.secondKey) await recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'openai', model: 'synthetic-picture-model', purpose: 'images', input_tokens: 40, output_tokens: 900, at });
  await store.deleteDoc(paths.site(ORG, 'gone'));
  return aiUsageReport(ORG, '2026-03', new Date('2026-04-02T00:00:00Z'));
}

const render = (report: Awaited<ReturnType<typeof seeded>>) => {
  const html = renderToStaticMarkup(createElement(AiUsageReport, { report, action: '/app/settings/ai-assistant/usage' }));
  const container = new DOMParser().parseFromString(html, 'text/html');
  return { html, container };
};
const cells = (row: Element) => [...row.querySelectorAll('th, td')].map(cell => cell.textContent!.trim());

it('shows the period selector, the total as an estimate and a row per Site', async () => {
  const { html, container } = render(await seeded());
  const form = container.querySelector('form')!;
  expect(form.getAttribute('method')).toBe('get');
  expect(form.getAttribute('action')).toBe('/app/settings/ai-assistant/usage');
  const options = [...form.querySelectorAll('select[name="period"] option')];
  expect(options.map(option => [option.getAttribute('value'), option.textContent])).toEqual([['30d', 'Last 30 days'], ['2026-03', 'March 2026']]);
  expect(form.querySelector('option[selected]')?.getAttribute('value')).toBe('2026-03');
  expect(form.querySelector('label[for="ai-usage-period"]')?.textContent).toBe('Period');

  expect(container.querySelector('[data-ai-usage-total]')?.textContent).toBe('$12.75');
  expect(container.body.textContent).toContain('Estimate in US dollars from list prices.');
  expect(container.body.textContent).toContain('Recorded since10 Mar 2026');
  expect(container.body.textContent).toContain('API keyAnthropic ····WXYZ');
  expect(container.body.textContent).not.toContain('Requests without a list price');

  const table = container.querySelector('[data-ai-usage-sites]')!;
  expect(cells(table.querySelector('thead tr')!)).toEqual(['Site', 'Requests', 'Tokens', 'Cost']);
  const rows = [...table.querySelectorAll('tbody tr')].map(cells);
  expect(rows).toEqual([
    ['Alpha & Sonsalpha', '1', '1,500,000', '$12.50'],
    ['Gone SiteDeletedgone', '1', '1,100', '< $0.01'],
    ['Organization', '1', '20', '$0.25'],
  ]);
  expect(cells(table.querySelector('tfoot tr')!)).toEqual(['Total', '3', '1,501,120', '$12.75']);
  // An existing Site links to itself; a deleted one has nowhere to go.
  expect([...table.querySelectorAll('tbody a')].map(link => link.getAttribute('href'))).toEqual(['/app/sites/alpha']);
  // Every value cell names its column, for the stacked phone layout.
  for (const cell of table.querySelectorAll('tbody td:not(:first-child)')) expect(cell.getAttribute('data-label')).toBeTruthy();
  expect([...container.querySelectorAll('[data-ai-usage-purposes] tbody tr')].map(cells)).toEqual([
    ['AI assistant', '1', '1,500,000', '$12.50'], ['Site planning', '1', '20', '$0.25'], ['AI workflows', '1', '1,100', '< $0.01'],
  ]);
  expect(html).toContain('Alpha &amp; Sons');
  expect(html).not.toContain('sk-ant');
});

it('adds a column per key when more than one key was used, and says what has no list price', async () => {
  const { container } = render(await seeded({ secondKey: true }));
  const table = container.querySelector('[data-ai-usage-sites]')!;
  expect(cells(table.querySelector('thead tr')!)).toEqual(['Site', 'Anthropic ····WXYZ', 'OpenAI ····ABCD', 'Requests', 'Tokens', 'Cost']);
  expect(cells(table.querySelector('tbody tr')!)).toEqual(['Alpha & Sonsalpha', '$12.50', 'No list price', '2', '1,500,940', '$12.50']);
  expect(cells(table.querySelectorAll('tbody tr')[1]!)).toEqual(['Gone SiteDeletedgone', '< $0.01', '—', '1', '1,100', '< $0.01']);
  expect(cells(table.querySelector('tfoot tr')!)).toEqual(['Total', '$12.75', 'No list price', '4', '1,502,060', '$12.75']);
  expect(container.body.textContent).toContain('Requests without a list price1');
  expect(container.body.textContent).not.toContain('API keyAnthropic');
  expect(cells([...container.querySelectorAll('[data-ai-usage-purposes] tbody tr')].find(row => row.textContent!.includes('Pictures'))!)).toEqual(['Pictures', '1', '940', 'No list price']);
});

it('says so when the period has no usage, and still offers the periods', async () => {
  const { aiUsageReport } = await import('../../lib/ai/usage-ledger');
  const { container } = render(await aiUsageReport(ORG, '2026-01', new Date('2026-04-02T00:00:00Z')));
  expect(container.querySelector('[data-ai-usage-total]')?.textContent).toBe('$0.00');
  expect(container.body.textContent).toContain('No usage in this period.');
  expect(container.body.textContent).toContain('Recorded sinceNothing yet');
  expect(container.querySelector('table')).toBeNull();
  // The month asked for stays selectable although it has no usage.
  expect([...container.querySelectorAll('option')].map(option => option.getAttribute('value'))).toEqual(['30d', '2026-01']);
});

it('formats amounts and keys', () => {
  expect(usageCost(0)).toBe('$0.00');
  expect(usageCost(0.004)).toBe('< $0.01');
  expect(usageCost(0.005)).toBe('$0.01');
  expect(usageCost(1234.5)).toBe('$1,234.50');
  expect(usageKeyLabel({ provider_label: 'Anthropic', last4: 'WXYZ' })).toBe('Anthropic ····WXYZ');
  expect(usageKeyLabel({ provider_label: 'OpenAI', last4: null })).toBe('OpenAI');
});

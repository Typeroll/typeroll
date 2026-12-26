// @vitest-environment happy-dom
// One set of words for what visitors see: the status line, the save button,
// the choice of visibility and the Pages list.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocStatus } from '../../components/EditorStatus';
import { changeSummary, deployableChangeCount, deployButtonState, PAGE_STATUS_OPTIONS, recordStatusOptions } from '../../components/PublishMenu';
import { useVisibility, VISIBILITY_EVENT } from '../../components/useVisibility';
import { deleteConfirmation } from '../../components/PageActions';
import { publicationVisibility, saveLabel, visibilityLabel, visibilityMessage, visibilityShort, visibleTime, type Visibility } from '../../lib/visibility';

const at = '2026-12-01T10:00:00.000Z';
const seen = (change: Partial<Visibility> = {}): Visibility => ({ ...publicationVisibility({ status: 'published', publishedAt: at }), ...change });
let container: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const line = async (props: Partial<Parameters<typeof DocStatus>[0]>) => {
  await act(async () => root.render(createElement(DocStatus, { save: 'idle', dirty: false, error: null, pubStatus: 'published', ...props })));
  return container.querySelector('.doc-status__full')?.textContent;
};

describe('the words', () => {
  it('say what a save does', () => {
    expect(saveLabel({ status: 'draft', live: true })).toEqual({ full: 'Save draft', short: 'Save draft' });
    expect(saveLabel({ status: 'review', live: false }).full).toBe('Save draft');
    expect(saveLabel({ status: 'published', live: true })).toEqual({ full: 'Save and show on the site', short: 'Save and show' });
    expect(saveLabel({ status: 'published', live: false }).full).toBe('Save');
  });

  it('keep Publish for the site, never for a page or record', () => {
    for (const option of [...PAGE_STATUS_OPTIONS, ...recordStatusOptions(true), ...recordStatusOptions(false)]) {
      expect(`${option.label} ${option.description}`).not.toMatch(/\bPublished\b|deploy/);
    }
    expect(PAGE_STATUS_OPTIONS.map(option => [option.value, option.label])).toEqual([['draft', 'Draft'], ['review', 'In review'], ['unlisted', 'Unlisted'], ['published', 'Visible']]);
    expect(recordStatusOptions(true)[3]!.description).toContain('at once');
    expect(recordStatusOptions(false)[3]!.description).toContain('when the site is published');
  });

  it('never say visible unless the answer is visible', () => {
    for (const state of ['draft', 'scheduled', 'waiting', 'updating', 'failed', 'not_listed', 'leaving', 'deleted', 'unknown'] as const) {
      const facts = seen({ state, record: { status: ['draft', 'scheduled', 'leaving'].includes(state) ? 'draft' : 'published', has_own_page: true, deleted: state === 'deleted' }, visible_since: null, problem: state === 'failed' ? { message: 'Refused.', what_to_do: 'Try again.' } : null, scheduled: state === 'scheduled' ? { action: 'show', at } : null });
      expect(visibilityMessage(facts)).not.toMatch(/^Visible/);
      expect(visibilityShort(facts)).not.toMatch(/^Visible/);
    }
  });

  it('tell one row of the Pages list from another', () => {
    const row = (change: Partial<Visibility>, status = 'published') => { const { label, note } = visibilityLabel(seen(change), status); return [label, note]; };
    expect(row({})).toEqual(['Visible', null]);
    expect(row({ state: 'waiting', earlier_version_visible: true })).toEqual(['Visible, earlier version', 'Waits until the site is published']);
    expect(row({ state: 'waiting', earlier_version_visible: false })).toEqual(['Not visible yet', 'Waits until the site is published']);
    expect(row({ state: 'failed' })).toEqual(['Not shown', 'The live site was not updated']);
    expect(row({ state: 'updating' })).toEqual(['Saved', 'Being shown on the site now']);
    expect(row({ state: 'unknown' })).toEqual(['Saved', null]);
    expect(visibilityLabel(null, 'published').label).toBe('Saved');
    expect(row({ state: 'draft' }, 'draft')).toEqual(['Draft', null]);
    expect(row({ state: 'leaving' }, 'draft')).toEqual(['Draft', 'Visitors see it until the site is published']);
  });

  it('call a draft with a set time scheduled, not a draft', () => {
    const facts = seen({ state: 'scheduled', visible_since: null, record: { status: 'draft', has_own_page: true, deleted: false }, scheduled: { action: 'show', at } });
    expect(visibilityLabel(facts, 'draft', iso => `on ${iso}`)).toEqual({ label: 'Scheduled', note: `Becomes visible on ${at}`, tone: 'waiting' });
    expect(visibilityLabel(facts, 'draft').note).toBe('Becomes visible at a set time');
    expect(visibilityShort(facts)).toBe(`Scheduled. Becomes visible ${at}`);
    expect(visibilityMessage(facts)).toBe(`Scheduled. Visitors do not see it until ${at}, when it becomes visible and the site is published.`);
  });
});

describe('the status line', () => {
  it('says what visitors see, and what they see while there are unsaved changes', async () => {
    expect(await line({ visibility: seen() })).toBe(`Visible on the site since ${visibleTime(at)}.`);
    expect(await line({ visibility: seen(), dirty: true })).toBe('Unsaved changes. Visitors see the earlier version.');
    expect(await line({ visibility: seen({ state: 'draft' }), dirty: true })).toBe('Unsaved changes. Visitors do not see them.');
    expect(await line({ pubStatus: 'draft' })).toBe('Draft. Visitors do not see it.');
    expect(await line({ lastDeployedAt: at, docUpdatedAt: '2026-12-02T10:00:00.000Z' })).toBe('Saved. Waits until the site is published.');
  });

  it('offers another try only when something went wrong', async () => {
    const onRetry = vi.fn();
    await line({ visibility: seen({ state: 'failed', problem: { message: 'Refused.', what_to_do: 'Try again.' } }), onRetry });
    await act(async () => container.querySelector('button')!.click());
    expect(onRetry).toHaveBeenCalledOnce();
    await line({ visibility: seen(), onRetry });
    expect(container.querySelector('button')).toBeNull();
  });
});

it('asks for the outcome of a save until it is known, and tells the page once', async () => {
  vi.useFakeTimers();
  const answers = [seen({ state: 'updating', settled: false }), seen()], heard = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ visibility: answers.shift() })));
  window.addEventListener(VISIBILITY_EVENT, heard);
  let state: string | undefined, set: (next: Visibility) => void = () => {};
  function Probe() { const { visibility, setVisibility } = useVisibility('site', 'match', seen({ state: 'draft' })); state = visibility?.state; set = setVisibility; return null; }
  await act(async () => root.render(createElement(Probe)));
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => set(seen({ state: 'updating', settled: false })));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect([state, heard.mock.calls.length]).toEqual(['updating', 0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect([state, heard.mock.calls.length]).toEqual(['visible', 1]);
  await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
  expect(fetch).toHaveBeenCalledTimes(2);
  window.removeEventListener(VISIBILITY_EVENT, heard);
});

it('does not count a record that visitors see already as waiting for the publication', () => {
  const change = (id: string, already_live = false) => ({ kind: 'page', id, title: id, date_updated: '', will_deploy: true, ...(already_live ? { already_live } : {}) });
  const both = { total: 3, already_live_total: 2, never_deployed: false, last_deployed_at: at, changes: [change('page'), change('a', true), change('b', true)] };
  expect(deployableChangeCount(both)).toBe(1);
  expect(deployButtonState({ job: null, changes: both, ranHere: false }).label).toBe('Publish 1 change');
  expect(changeSummary(both)).toBe('1 item changed since the last publication. 2 changed records are already visible in lists that update at once. Publishing updates the other pages that show them, search on the site and what search engines read.');
  const only = { ...both, total: 1, already_live_total: 1, changes: [change('a', true)] };
  expect(deployButtonState({ job: null, changes: only, ranHere: false }).label).toBe('Publish the site');
  expect(changeSummary(only)).toMatch(/^1 changed record is already visible/);
});

it('says when a deleted record leaves the site', () => {
  const record = { status: 'published', has_own_page: false, deleted: false };
  const text = (change: Partial<Visibility>, status = 'published') => deleteConfirmation({ title: 'Home game', status, address: null, visibility: seen({ record, ...change }) }).body.join(' ');
  expect(text({ live_on_save: true })).toContain('Lists that update at once stop showing it within about a minute. Other lists and search on the site stop when the site is published.');
  expect(text({})).toContain('Lists on the website show it until the site is published.');
  expect(text({ state: 'draft' }, 'draft')).toContain('Visitors do not see it');
  expect(deleteConfirmation({ title: 'About', status: 'draft', address: '/about', visibility: seen({ state: 'leaving' }) }).live).toBe(true);
});

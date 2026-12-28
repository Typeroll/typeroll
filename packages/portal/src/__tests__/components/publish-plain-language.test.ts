// @vitest-environment happy-dom
// UX audit F019, I013, I035, P032, F018/P029: the publishing UI in plain words, with engine detail behind a disclosure.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import DeployHistory, { DEPLOY_JOB_EVENT } from '../../components/DeployHistory';
import PublishMenu, { PAGE_STATUS_OPTIONS, changeSummary, scheduleInputs, scheduleIso, scheduleText } from '../../components/PublishMenu';
import { changeLabel } from '../../components/ReviewChanges';
import { LINK_ISSUE_SEVERITY } from '@typeroll/shared';
import { publicationGate } from '../../lib/publishing/publication-link-gate';
import { customerDeployWarning, customerDeployWarnings, customerJobStatus, customerJobTarget, customerTriggeredBy } from '../../lib/publishing/customer-messages';

let root: Root | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });
async function mount(component: ReturnType<typeof createElement>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(component)); return container;
}
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

const DUPLICATE = 'Media dd181899-1d2e-4c55-9a51-1f0a4a8f0b11 (studio-project-2.jpg) is the same file as 30d64954-6e1f-4d6c-8f8a-2f6b8a9c1d22 and is published once at /media/studio-project.jpg.';

describe('publication warnings in plain words', () => {
  it('names the file instead of media ids and keeps the original for Technical details', () => {
    const warning = customerDeployWarning(DUPLICATE);
    expect(warning.text).toBe('“studio-project-2.jpg” was uploaded more than once. The identical copies are published as one file; there is nothing you need to do.');
    expect(warning.text).not.toMatch(/[0-9a-f]{8}-/);
    expect(warning.technical).toBe(DUPLICATE);
    expect(customerDeployWarning('Media 0b5e0c2e-1111-4222-8333-944455556666 (logo.svg) was not published: the SVG could not be made safe (script). References to it were left empty. Export it again as a plain SVG, upload it and select the new file.').text)
      .toBe('“logo.svg” was not published: the SVG image could not be made safe for the website. Export it again as a plain SVG, upload it and select the new file.');
    expect(customerDeployWarning('Skipped obsolete media from publication history: 2 deleted and 3 unused file(s). No saved content references the omitted files.').text).toContain('left out');
  });

  it('keeps warnings it does not know, without internal ids', () => {
    const cache = 'The new deployment was verified. Removed /retired/ still served cached content; immediate removal is not confirmed.';
    expect(customerDeployWarning(cache)).toEqual({ text: cache });
    expect(customerDeployWarning('Media 0b5e0c2e-1111-4222-8333-944455556666 (a.pdf) needs a look.')).toEqual({ text: '“a.pdf” needs a look.', technical: 'Media 0b5e0c2e-1111-4222-8333-944455556666 (a.pdf) needs a look.' });
  });

  it('words every kind of link warning, one sentence each, and keeps the summary for Technical details', () => {
    const summary = (issues: Array<{ code: string }>) => publicationGate({ frozenPages: [], links: { issues: issues.map(issue => ({ severity: 'warning', message: 'x', href: '/x', ...issue })), checked_links: 1, unique_internal_links: 1, routes: 1 } as never }).warnings;
    const redirects = summary(Array.from({ length: 28 }, () => ({ code: 'link_redirected' })));
    expect(redirects).toEqual(['Links the build tolerates but visitors may not: 28 through a redirect (link_redirected). job.link_warnings lists where they are; check_internal_links reports the same.']);
    expect(customerDeployWarnings(redirects)).toEqual({ notes: ['28 links go through a redirect. They work, but linking straight to the new address is faster.'], technical: redirects });
    expect(customerDeployWarning(redirects[0]).technical).toBe(redirects[0]);

    const codes = Object.keys(LINK_ISSUE_SEVERITY).filter(code => code !== 'link_target_planned');
    for (const several of [false, true]) {
      const all = summary(codes.flatMap(code => several ? [{ code }, { code }] : [{ code }]));
      const { notes } = customerDeployWarnings(all);
      expect(notes).toHaveLength(codes.length);
      for (const note of notes) {
        expect(note).toMatch(several ? /^2 (?:links|addresses) / : /^1 (?:link|address) /);
        expect(note).not.toMatch(/link_|job\.|check_internal|may not work for visitors/);
      }
    }
  });

  it('says duplicate uploads once for all of them', () => {
    const other = DUPLICATE.replace('studio-project-2.jpg', 'team.jpg');
    const { notes, technical } = customerDeployWarnings([DUPLICATE, other, 'Plain note.']);
    expect(notes).toEqual(['2 files were uploaded more than once. The identical copies are published as one file each; there is nothing you need to do.', 'Plain note.']);
    expect(technical).toEqual([DUPLICATE, other]);
  });

  it('words status, target and starter for a person', () => {
    expect(customerJobStatus({ status: 'succeeded' })).toBe('Published');
    expect(customerJobStatus({ status: 'failed' })).toBe('Not published');
    expect(customerJobStatus({ status: 'queued' })).toBe('Waiting to start');
    expect(customerJobTarget({ status: 'succeeded', environment: 'production', production: false, targets: ['https://site-1.sites.example.com'] })).toBe('test address');
    expect(customerJobTarget({ status: 'succeeded', environment: 'production', production: true })).toBe('live website');
    // An older job does not say where it went: nothing is claimed.
    expect(customerJobTarget({ status: 'succeeded', environment: 'production' })).toBeNull();
    expect(customerTriggeredBy('scheduled-publish')).toBe('scheduled');
    expect(customerTriggeredBy('api-key:tr_abc')).toBe('started through the API');
    expect(customerTriggeredBy('api-key:tr_abc', 'Anna Andersson')).toBe('Anna Andersson, through the API');
    expect(customerTriggeredBy('anna@example.com', 'Somebody Else')).toBe('anna@example.com');
    expect(customerTriggeredBy('anna@example.com')).toBe('anna@example.com');
  });
});

describe('Recent deploys', () => {
  const job = { id: 'one', status: 'succeeded', environment: 'production', production: false, targets: ['https://site-1.sites.example.com'],
    started_at: '2026-12-06T10:00:00Z', finished_at: '2026-12-06T10:05:29Z', execution_backend: 'organization_cloudflare', warnings: [DUPLICATE] };

  it('shows plain status and warnings, with the engine text under Technical details', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ jobs: [job] })));
    const container = await mount(createElement(DeployHistory, { siteId: 'synthetic' }));
    expect(container.querySelector('.dh__status')?.textContent).toBe('Published');
    expect(container.querySelector('.dh__top')?.textContent).toContain('test address');
    const technical = container.querySelector<HTMLDetailsElement>('.dh__technical')!;
    expect(technical.open).toBe(false);
    expect(technical.textContent).toContain('succeeded · production');
    expect(technical.textContent).toContain('Built on Cloudflare');
    expect(technical.textContent).toContain(DUPLICATE);
    technical.remove();
    expect(container.textContent).not.toMatch(/dd181899|succeeded|production|Cloudflare/);
    expect(container.textContent).toContain('“studio-project-2.jpg” was uploaded more than once.');
  });

  it('shows a failed publication through the customer error view', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ jobs: [{ ...job, status: 'failed', warnings: [], error: 'Stopped (guide_publishing_domain_change with action retry_validation).' }] })));
    const container = await mount(createElement(DeployHistory, { siteId: 'synthetic' }));
    expect(container.querySelector('.dh__error')?.textContent).toBe('Stopped (Retry validation in Publishing).');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('.dh__technical')?.textContent).toContain('Error: Stopped (guide_publishing_domain_change');
  });

  it('follows a publication that starts on the same page until it finishes', async () => {
    vi.useFakeTimers();
    let answer: unknown[] = [];
    const request = vi.fn(async () => Response.json({ jobs: answer }));
    vi.stubGlobal('fetch', request);
    const container = await mount(createElement(DeployHistory, { siteId: 'synthetic' }));
    await flush();
    expect(container.textContent).toContain('No deploys yet');
    answer = [{ ...job, status: 'queued', finished_at: undefined, warnings: [] }];
    await act(async () => { window.dispatchEvent(new CustomEvent(DEPLOY_JOB_EVENT, { detail: { id: 'one', status: 'queued' } })); });
    await flush();
    expect(container.querySelector('.dh__status')?.textContent).toBe('Waiting to start');
    // The same event again changes nothing; a running job in the list is polled.
    await act(async () => { window.dispatchEvent(new CustomEvent(DEPLOY_JOB_EVENT, { detail: { id: 'one', status: 'queued' } })); });
    const calls = request.mock.calls.length;
    answer = [{ ...job, warnings: [] }];
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(request.mock.calls.length).toBe(calls + 1);
    expect(container.querySelector('.dh__status')?.textContent).toBe('Published');
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(request.mock.calls.length).toBe(calls + 1);
  });
});

describe('Publish menu', () => {
  it('sums up the next publication in one sentence', () => {
    const impact = { comparison: 'verified_snapshot', changed_pages: 2, added_pages: 1, removed_pages: 1, metadata_only: 0, reasons: [] } as never;
    const page = (id: string) => ({ kind: 'page', id, title: id, date_updated: '', will_deploy: true });
    expect(changeSummary({ total: 5, never_deployed: false, impact, changes: ['a', 'b', 'c', 'd', 'e'].map(page) })).toBe('Since the last publication: 3 pages changed, 1 page removed, 1 other change.');
    expect(changeSummary({ total: 4, never_deployed: true, changes: ['a', 'b', 'c', 'd'].map(page) })).toBe('4 items go into the first publication.');
    expect(changeSummary({ total: 2, never_deployed: false, impact: { ...(impact as object), comparison: 'baseline_unavailable' } as never, changes: ['a', 'b'].map(page) })).toBe('2 items changed since the last publication.');
  });

  it('reads and writes a schedule as local date and time', () => {
    const now = new Date(2026, 11, 7, 13, 20);
    expect(scheduleInputs(null, now)).toEqual({ date: '2026-12-07', time: '14:00' });
    const iso = scheduleIso('2026-12-24', '09:30')!;
    expect(new Date(iso).getHours()).toBe(9);
    expect(scheduleInputs(iso)).toEqual({ date: '2026-12-24', time: '09:30' });
    expect(scheduleIso('', '09:30')).toBeNull();
    // The person's own clock: 24-hour in Swedish, AM/PM in US English (exact punctuation follows the ICU version).
    expect(scheduleText(iso, 'sv-SE')).toMatch(/^24 dec\.? 2026,? 09:30$/);
    expect(scheduleText(iso, 'en-US')).toMatch(/^Dec 24, 2026,? 9:30\s?AM$/);
  });

  async function openMenu(props: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('changes-since-deploy?plan=1') ? { total: 0, changes: [] } : { active_job: null, ready: true, required: [] })));
    const container = await mount(createElement(PublishMenu, { siteId: 'synthetic', pubStatus: 'draft', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: true,
      onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn(), onSchedule: vi.fn(), ...props }));
    await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
    return container;
  }
  const buttonNamed = (container: HTMLElement, name: string) => [...container.querySelectorAll('button')].find(button => button.textContent === name)!;

  it('shows an empty schedule as Not scheduled, without an empty date field', async () => {
    const onSchedule = vi.fn();
    const container = await openMenu({ onSchedule });
    expect(container.textContent).not.toContain('autosaved as a working copy');
    expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
    expect(container.querySelector('input[type="date"]')).toBeNull();
    expect(container.querySelector('[data-schedule-state]')?.textContent).toBe('Not scheduled.');
    await act(async () => buttonNamed(container, 'Set a time…').click());
    const date = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    const time = container.querySelector<HTMLInputElement>('input[type="time"]')!;
    expect(date.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(time.value).toMatch(/^\d{2}:00$/);
    await act(async () => buttonNamed(container, 'Schedule').click());
    expect(onSchedule).toHaveBeenCalledWith('publish_at', scheduleIso(date.value, time.value));
  });

  it('refuses a time in the past and offers Change and Clear for a set time', async () => {
    const onSchedule = vi.fn();
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const container = await openMenu({ onSchedule, pubStatus: 'published', hasUnsaved: false, scheduledUnpublishAt: at });
    expect(container.querySelector('[data-schedule-state]')?.textContent).toBe(`Becomes a draft again, and the site is published, ${scheduleText(at)}.`);
    await act(async () => buttonNamed(container, 'Clear').click());
    expect(onSchedule).toHaveBeenCalledWith('unpublish_at', null);
    await act(async () => buttonNamed(container, 'Change').click());
    const date = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(date.value).toBe(scheduleInputs(at).date);
    // React tracks the value itself: set it through the native setter, then report the change.
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(date, '2020-01-01');
      date.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => buttonNamed(container, 'Schedule').click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Choose a time in the future.');
    expect(onSchedule).toHaveBeenCalledTimes(1);
  });
});

describe('Review changes', () => {
  it('labels changes in English with the block and field names people see', () => {
    expect(changeLabel({ kind: 'added', block_id: 'a', type: 'core/section' })).toBe('Added: Section');
    expect(changeLabel({ kind: 'moved', block_id: 'b', type: 'core/heading', name: 'Intro' })).toBe('Moved: Intro');
    expect(changeLabel({ kind: 'removed', block_id: 'c', type: 'acme/thing' })).toBe('Removed: acme/thing');
    expect(changeLabel({ kind: 'changed', block_id: 'd', type: 'core/section', fields: ['width', 'name', 'unknown_key'] })).toBe('Changed: Section (Width, Name, unknown_key)');
  });
});

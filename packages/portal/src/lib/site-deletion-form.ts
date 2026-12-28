// Delete this site under Site settings › Advanced, in the page.
//
// The button opens a dialog that reads what deletion removes and keeps
// (GET /api/sites/{siteId}/deletion), shows what stops it, and asks for the
// site name. Confirming sends one bounded step at a time to the same route
// (lib/site-deletion-run.ts) until the site is gone, then opens the dashboard
// with a "Site deleted" notice. Closing the page stops nothing that is done:
// starting the action again continues where it stopped.

import { scriptLabels, words, type Words } from '../i18n/model-words';
import { DELETION_ENGLISH } from '../i18n/shared/deletion';

/** The words of the dialog's script and its messages; the settings page writes them as `data-labels` on the card. */
export type DeletionT = Words<typeof DELETION_ENGLISH>;
const ENGLISH: DeletionT = words(DELETION_ENGLISH);

export interface DeletionSummary {
  site: string;
  name: string;
  status: 'ready' | 'blocked' | 'in_progress';
  archived: boolean;
  media_records: number;
  pages: number;
  versions: number;
  forms: number;
  submissions: number;
  documents: number;
  api_keys: number;
  removed: Array<{ kind: string; name?: string; message: string }>;
  untouched: Array<{ kind: string; name?: string; message: string }>;
  blockers: Array<{ code: string; message: string }>;
}

/** Calls in a row that may answer "try again" (503) before the page stops and says so. */
export const DELETION_RETRIES = 3;
/** Steps one confirmation may take; far above any real site, it only stops a loop. */
export const DELETION_STEP_LIMIT = 2000;

/** Where a finished deletion goes: the dashboard, which shows the notice once. */
export function siteDeletedUrl(): string {
  return '/app?deleted=1';
}

/**
 * The dashboard notice for `?deleted=1`, or null. Fixed text: the address is
 * anyone's to write, so it never carries words the page would repeat.
 */
export function siteDeletedNotice(value: string | null): string | null {
  return value === '1' ? 'Site deleted. The site and its content have been permanently removed.' : null;
}


/** The first lines of the dialog: what is deleted from Typeroll. */
export function deletionContentLine(summary: DeletionSummary, t: DeletionT = ENGLISH): string {
  const parts = [t('site.shared.deletion.pages', { count: summary.pages }), t('site.shared.deletion.versions', { count: summary.versions }), t('site.shared.deletion.media', { count: summary.media_records }),
    t('site.shared.deletion.forms', { count: summary.forms }), t('site.shared.deletion.submissions', { count: summary.submissions })];
  return t('site.shared.deletion.content_line', { parts: parts.join(', '), records: t('site.shared.deletion.records', { count: summary.documents }) });
}

/** What happens first, in order, so nothing in the progress line is a surprise. */
export function deletionStepsLine(summary: DeletionSummary, t: DeletionT = ENGLISH): string {
  const steps = [
    ...(summary.archived ? [] : [t('site.shared.deletion.step.archive')]),
    ...(summary.media_records ? [t('site.shared.deletion.step.media')] : []),
    ...(summary.api_keys ? [t('site.shared.deletion.step.keys')] : []),
    t('site.shared.deletion.step.content'),
  ];
  const last = steps.pop()!;
  return t('site.shared.deletion.steps_line', { steps: steps.length ? t('site.shared.deletion.and', { list: steps.join(', '), last }) : last });
}

function bodyError(body: unknown): string {
  return body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : '';
}

/** A readable sentence for a refused or failed step, from the route's answer. */
export function deletionFailureMessage(status: number, body: unknown, t: DeletionT = ENGLISH): string {
  const error = bodyError(body);
  const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  if (status === 401) return t('site.shared.deletion.session_ended');
  if (status === 403) return t('site.shared.deletion.owner_only');
  if (code === 'site_deletion_blocked') {
    const blockers = (body as { blockers?: Array<{ message?: string }> }).blockers ?? [];
    return [error || t('site.shared.deletion.blocked'), ...blockers.map(blocker => blocker.message).filter(Boolean)].join(' ');
  }
  if (status === 404) return t('site.shared.deletion.gone');
  if (status === 503) return t('site.shared.deletion.nothing_more', { error: error || t('site.shared.deletion.no_answer') });
  return error || t('site.shared.deletion.failed', { status: status || t('site.shared.deletion.network_error') });
}

/** The progress line for a 202 answer. */
export function deletionProgressText(body: unknown, t: DeletionT = ENGLISH): string {
  const step = body && typeof body === 'object' ? (body as { step?: unknown }).step : undefined;
  const message = body && typeof body === 'object' && typeof (body as { message?: unknown }).message === 'string' ? (body as { message: string }).message : '';
  if (step === 'purging_media') return message || t('site.shared.deletion.removing_media');
  if (step === 'deleting') {
    const remaining = (body as { remaining_documents?: unknown }).remaining_documents;
    return typeof remaining === 'number' ? t('site.shared.deletion.records_to_go', { count: remaining }) : t('site.shared.deletion.deleting_content');
  }
  return message || t('site.shared.deletion.deleting');
}

export type DeletionRunResult = { ok: true; body: Record<string, unknown> } | { ok: false; message: string };

/**
 * Send steps until the site is deleted or a step is refused. `wait` is the
 * pause before repeating a step that answered 503 (a service did not answer).
 */
export async function runDeletion(input: {
  url: string;
  name: string;
  fetchImpl?: typeof fetch;
  onProgress?: (text: string) => void;
  wait?: (ms: number) => Promise<void>;
  t?: DeletionT;
}): Promise<DeletionRunResult> {
  const t = input.t ?? ENGLISH;
  const fetchImpl = input.fetchImpl ?? fetch;
  const wait = input.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let next: unknown = undefined;
  let failures = 0;
  for (let step = 0; step < DELETION_STEP_LIMIT; step++) {
    let response: Response;
    let body: Record<string, unknown> | null;
    try {
      response = await fetchImpl(input.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ confirm_name: input.name, ...(next ? { next } : {}) }),
      });
      body = await response.json().catch(() => null);
    } catch {
      if (++failures > DELETION_RETRIES) return { ok: false, message: deletionFailureMessage(0, null, t) };
      await wait(1000 * failures);
      continue;
    }
    if (response.status === 200) return { ok: true, body: body ?? {} };
    if (response.status === 202) {
      failures = 0;
      next = body?.next ?? undefined;
      input.onProgress?.(deletionProgressText(body, t));
      // Media that could not be removed is retried after a pause, not at once.
      const attempt = (next as { purge?: { attempt?: unknown } } | undefined)?.purge?.attempt;
      if (typeof attempt === 'number' && attempt > 0) await wait(1500 * attempt);
      continue;
    }
    if (response.status === 503 && ++failures <= DELETION_RETRIES) {
      input.onProgress?.(t('site.shared.deletion.retrying'));
      await wait(1000 * failures);
      continue;
    }
    return { ok: false, message: deletionFailureMessage(response.status, body, t) };
  }
  return { ok: false, message: t('site.shared.deletion.too_long') };
}

function list(element: HTMLElement | null, items: Array<{ name?: string; message: string }>): void {
  if (!element) return;
  element.replaceChildren(...items.map(item => {
    const li = document.createElement('li');
    if (item.name) {
      const name = document.createElement('code');
      name.textContent = item.name;
      li.append(name, ' ');
    }
    li.append(item.message);
    return li;
  }));
  const section = element.closest<HTMLElement>('[data-deletion-section]');
  if (section) section.hidden = items.length === 0;
}

/** Wire the Delete this site dialog on the settings page. */
export function initializeSiteDeletion(root: ParentNode = document): void {
  const container = root.querySelector<HTMLElement>('[data-site-deletion]');
  if (!container) return;
  const url = container.dataset.deletionUrl ?? '';
  const t = words(DELETION_ENGLISH, scriptLabels(container));
  const open = container.querySelector<HTMLButtonElement>('[data-deletion-open]');
  const dialog = container.querySelector<HTMLDialogElement>('dialog');
  if (!open || !dialog) return;
  const find = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector);
  const status = find<HTMLElement>('[data-deletion-status]');
  const loading = find<HTMLElement>('[data-deletion-loading]');
  const details = find<HTMLElement>('[data-deletion-details]');
  const input = find<HTMLInputElement>('[data-deletion-name]');
  const confirmButton = find<HTMLButtonElement>('[data-deletion-confirm]');
  const cancelButton = find<HTMLButtonElement>('[data-deletion-cancel]');
  let summary: DeletionSummary | null = null;
  let running = false;

  const show = (text: string, error = false) => {
    if (!status) return;
    status.hidden = !text;
    status.textContent = text;
    status.toggleAttribute('data-error', error);
  };
  const ready = () => Boolean(summary && !summary.blockers.length && input && input.value.trim() === summary.name && !running);
  const refresh = () => { if (confirmButton) confirmButton.disabled = !ready(); };

  const render = (data: DeletionSummary) => {
    summary = data;
    if (loading) loading.hidden = true;
    if (details) details.hidden = false;
    const content = find<HTMLElement>('[data-deletion-content]');
    if (content) content.textContent = deletionContentLine(data, t);
    const steps = find<HTMLElement>('[data-deletion-steps]');
    if (steps) steps.textContent = data.status === 'in_progress'
      ? t('site.shared.deletion.in_progress')
      : deletionStepsLine(data, t);
    list(find('[data-deletion-removed]'), data.removed);
    list(find('[data-deletion-untouched]'), data.untouched);
    list(find('[data-deletion-blockers]'), data.blockers);
    const name = find<HTMLElement>('[data-deletion-expected]');
    if (name) name.textContent = data.name;
    if (input) input.disabled = data.blockers.length > 0;
    refresh();
  };

  open.addEventListener('click', async () => {
    summary = null;
    show('');
    if (loading) { loading.hidden = false; loading.textContent = t('site.shared.deletion.reading'); }
    if (details) details.hidden = true;
    if (input) input.value = '';
    refresh();
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    try {
      const response = await fetch(url, { headers: { accept: 'application/json' } });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw Object.assign(new Error(deletionFailureMessage(response.status, body, t)), { handled: true });
      render(body as DeletionSummary);
    } catch (error) {
      if (loading) loading.hidden = true;
      show((error as { handled?: boolean }).handled ? (error as Error).message : deletionFailureMessage(0, null, t), true);
    }
  });
  input?.addEventListener('input', refresh);
  cancelButton?.addEventListener('click', () => { if (!running) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (running) event.preventDefault(); });

  find<HTMLFormElement>('form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!ready() || !summary) return;
    running = true;
    refresh();
    if (input) input.disabled = true;
    if (cancelButton) cancelButton.disabled = true;
    show(t('site.shared.deletion.deleting'));
    const result = await runDeletion({ url, name: summary.name, onProgress: text => show(text), t });
    if (result.ok) {
      location.assign(siteDeletedUrl());
      return;
    }
    running = false;
    if (input) input.disabled = false;
    if (cancelButton) cancelButton.disabled = false;
    show(result.message, true);
    refresh();
  });
}

/** Show the dashboard's one-time "Site deleted" notice and drop the parameter from the address. */
export function clearSiteDeletedParameter(): void {
  const current = new URL(location.href);
  if (!current.searchParams.has('deleted')) return;
  current.searchParams.delete('deleted');
  history.replaceState(history.state, '', current);
}

// Archive and Restore under Site settings › Advanced, in the page.
//
// The two buttons are ordinary form posts to /api/sites/{siteId}/lifecycle,
// which used to leave the browser on the route's raw JSON. The settings page
// script submits them with fetch instead, asks before archiving, and shows
// the answer in the page; a form post without the script (a tap before the
// script loaded) is redirected back to the settings page by the route.

import { confirmInPage } from './confirm-dialog';

export type LifecycleAction = 'archive' | 'restore';

/** The `lifecycle` query value the settings page turns into a notice. */
export type LifecycleNotice = 'archived' | 'restored' | 'failed';

const NOTICES: Record<LifecycleNotice, string> = {
  archived: 'Site archived. It is hidden from the dashboard and refuses changes and publications until you restore it here.',
  restored: 'Site restored. It is back on the dashboard and accepts changes and publications again.',
  failed: 'The site could not be archived or restored. Reload the page to see its current state and try again.',
};

export function lifecycleNotice(value: unknown): { kind: LifecycleNotice; text: string } | null {
  return value === 'archived' || value === 'restored' || value === 'failed' ? { kind: value, text: NOTICES[value] } : null;
}

/** Where a plain form post returns to: the Advanced settings with the outcome. */
export function lifecycleReturnUrl(siteId: string, action: unknown, ok: boolean): string {
  const notice: LifecycleNotice = !ok ? 'failed' : action === 'archive' ? 'archived' : 'restored';
  return `/app/sites/${encodeURIComponent(siteId)}/settings?section=advanced&lifecycle=${notice}`;
}

/** True for a browser form post that expects a page, not JSON. */
export function wantsPageAfterLifecycle(request: Request): boolean {
  const contentType = request.headers.get('content-type') ?? '';
  const accept = request.headers.get('accept') ?? '';
  return !contentType.includes('application/json') && !accept.includes('application/json');
}

/** A readable sentence for a refused change, from the route's answer. */
export function lifecycleFailureMessage(action: LifecycleAction, status: number, body: unknown): string {
  const error = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : '';
  const verb = action === 'archive' ? 'archive' : 'restore';
  if (status === 403) return `You do not have permission to ${verb} this site. An administrator of the organization can.`;
  if (status === 409) return error ? `The site could not be ${verb === 'archive' ? 'archived' : 'restored'}: ${error}` : `The site could not be ${verb === 'archive' ? 'archived' : 'restored'} in its current state. Reload the page to see it.`;
  if (status === 401) return 'Your session has ended. Sign in again and retry.';
  return error || `Could not ${verb} the site (${status || 'network error'}). Try again.`;
}

/** Wire the lifecycle forms on the settings page. */
export function initializeSiteLifecycleForms(root: ParentNode = document): void {
  // The notice is shown once: a reload or a shared link does not repeat it.
  const url = new URL(location.href);
  if (url.searchParams.has('lifecycle')) {
    url.searchParams.delete('lifecycle');
    history.replaceState(history.state, '', url);
  }
  for (const form of root.querySelectorAll<HTMLFormElement>('form[data-site-lifecycle]')) {
    const action = form.dataset.siteLifecycle as LifecycleAction;
    const status = form.querySelector<HTMLElement>('[data-lifecycle-status]');
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const dialog = form.dataset.confirmDialog ? document.getElementById(form.dataset.confirmDialog) as HTMLDialogElement | null : null;
    const show = (text: string, error = false) => {
      if (!status) return;
      status.hidden = false;
      status.textContent = text;
      status.toggleAttribute('data-error', error);
    };
    const confirmArchive = (): Promise<boolean> => new Promise(resolve => {
      if (!dialog || typeof dialog.showModal !== 'function') { resolve(confirmInPage({ title: 'Archive this site?', body: [form.dataset.confirmText ?? 'It is hidden from the dashboard and refuses changes and publications until you restore it.'], confirmLabel: 'Archive site', danger: true }, button)); return; }
      dialog.returnValue = '';
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
      dialog.showModal();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (form.dataset.busy) return;
      if (action === 'archive' && !(await confirmArchive())) return;
      form.dataset.busy = 'true';
      if (button) button.disabled = true;
      show(action === 'archive' ? 'Archiving…' : 'Restoring…');
      const body: Record<string, string> = { action };
      const reason = form.querySelector<HTMLInputElement>('input[name="reason"]');
      if (reason?.value.trim()) body.reason = reason.value.trim();
      try {
        // form.action is shadowed by the hidden <input name="action">, so read the attribute.
        const response = await fetch(new URL(form.getAttribute('action') ?? '', location.href).href, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok) throw Object.assign(new Error(lifecycleFailureMessage(action, response.status, result)), { handled: true });
        // The page shows the new state; the notice says what happened.
        location.assign(lifecycleReturnUrl(form.dataset.siteId ?? '', action, true));
      } catch (error) {
        show((error as { handled?: boolean }).handled ? (error as Error).message : lifecycleFailureMessage(action, 0, null), true);
        delete form.dataset.busy;
        if (button) button.disabled = false;
      }
    });
  }
}

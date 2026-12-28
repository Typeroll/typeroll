import { confirmInPage } from './confirm-dialog';
// "Make it a website" on a demo site's overview, in the page.
//
// The button is an ordinary form post to /api/sites/{siteId}/promote. This
// script submits it with fetch instead, asks first (promotion cannot be
// undone) and shows a refusal in the page; a form post without the script is
// redirected back to the overview by the route. Browser-only: no server imports.

/**
 * The form's words. The overview hands them over in the person's language as
 * JSON in the form's `data-words`; English without it.
 */
export const PROMOTION_WORDS = {
  forbidden: 'You do not have permission to make this site a website. An administrator of the organization that owns it can.',
  conflict_reason: 'The site could not be made a website: {error}',
  conflict: 'The site could not be made a website in its current state. Reload the page to see it.',
  signed_out: 'Your session has ended. Sign in again and retry.',
  failed: 'Could not make the site a website ({status}). Try again.',
  network_error: 'network error',
  confirm_title: 'Make this demo site a website?',
  confirm_body: 'It moves to Sites. This cannot be undone.',
  confirm_label: 'Make it a website',
  working: 'Making it a website…',
};
export type PromotionWords = typeof PROMOTION_WORDS;

function wordsOf(form: HTMLFormElement): PromotionWords {
  try { return { ...PROMOTION_WORDS, ...(JSON.parse(form.dataset.words ?? '{}') as Partial<PromotionWords>) }; } catch { return PROMOTION_WORDS; }
}

/** A readable sentence for a refused promotion, from the route's answer. */
export function promotionFailureMessage(status: number, body: unknown, words: PromotionWords = PROMOTION_WORDS): string {
  const error = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : '';
  if (status === 403) return words.forbidden;
  if (status === 409) return error ? words.conflict_reason.replace('{error}', () => error) : words.conflict;
  if (status === 401) return words.signed_out;
  return error || words.failed.replace('{status}', String(status || words.network_error));
}

/** Where the overview goes after a promotion: itself, with the notice. */
export function promotedOverviewUrl(siteId: string): string {
  return `/app/sites/${encodeURIComponent(siteId)}?promoted=1`;
}

/** Wire the promote form on the Site overview. */
export function initializePromoteSiteForm(root: ParentNode = document): void {
  // The notice is shown once: a reload or a shared link does not repeat it.
  const url = new URL(location.href);
  if (url.searchParams.has('promoted')) {
    url.searchParams.delete('promoted');
    history.replaceState(history.state, '', url);
  }
  const form = root.querySelector<HTMLFormElement>('form[data-promote-site]');
  if (!form) return;
  const words = wordsOf(form);
  const status = form.querySelector<HTMLElement>('[data-promote-status]');
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  const dialog = form.dataset.confirmDialog ? document.getElementById(form.dataset.confirmDialog) as HTMLDialogElement | null : null;
  const show = (text: string, error = false) => {
    if (!status) return;
    status.hidden = false;
    status.textContent = text;
    status.toggleAttribute('data-error', error);
  };
  const confirmed = (): Promise<boolean> => new Promise(resolve => {
    if (!dialog || typeof dialog.showModal !== 'function') { resolve(confirmInPage({ title: words.confirm_title, body: [words.confirm_body], confirmLabel: words.confirm_label }, button)); return; }
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.dataset.busy) return;
    if (!(await confirmed())) return;
    form.dataset.busy = 'true';
    if (button) button.disabled = true;
    show(words.working);
    try {
      const response = await fetch(new URL(form.getAttribute('action') ?? '', location.href).href, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: '{}',
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw Object.assign(new Error(promotionFailureMessage(response.status, result, words)), { handled: true });
      location.assign(promotedOverviewUrl(form.dataset.siteId ?? ''));
    } catch (error) {
      show((error as { handled?: boolean }).handled ? (error as Error).message : promotionFailureMessage(0, null, words), true);
      delete form.dataset.busy;
      if (button) button.disabled = false;
    }
  });
}

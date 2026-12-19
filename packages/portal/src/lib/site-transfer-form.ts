import { askInPage, confirmInPage, dangerConfirmation } from './confirm-dialog';
// Site transfers in the portal (browser side).
//
// Site settings › Advanced › Transfer this site: the owner enters the
// receiving Organization and the submissions choice, reads the inventory
// (GET /api/sites/{siteId}/transfer) in a dialog and proposes the transfer
// with its confirm body (POST, same route).
//
// Account › Site transfers: the receiving side accepts (with a new site id
// or Hosting Group when needed) or declines; either side cancels a pending
// transfer, or a moving one until access is revoked after the verification,
// and may continue one under way. Typeroll continues a transfer by itself;
// while the page is open, accepting, cancelling and continuing repeat the
// bounded step until the transfer has finished (lib/site-transfer). A failed
// backup or verification stops and says why instead of retrying: continuing
// is the person's decision. After completion the sender confirms when its
// custom domain moved, and either side tries the removal again.

export interface TransferItem { kind: string; name?: string; count?: number; message: string }
export interface TransferInventory {
  moves: TransferItem[];
  stays: TransferItem[];
  revoked: TransferItem[];
  needs_reconnect: TransferItem[];
  backup?: TransferItem[];
  removed_from_source?: TransferItem[];
  blockers: Array<{ code: string; message: string }>;
  digest: string;
  message?: string;
  confirm?: { method: string; path: string; body: Record<string, unknown> };
}

/** Continue calls one accept may take; far above any real site, it only stops a loop. */
export const TRANSFER_STEP_LIMIT = 2000;
/** "Try again" answers (503, or a 409 that says retryable) in a row before the page stops and says so. */
export const TRANSFER_RETRIES = 3;

/** The inventory's lists as dialog sections: heading and lines, without empty ones. */
export function transferSections(inventory: TransferInventory): Array<{ heading: string; lines: string[] }> {
  const lines = (items: Array<{ message: string }>) => items.map(item => item.message);
  return [
    { heading: 'Resolve first', lines: lines(inventory.blockers) },
    { heading: 'Moves to the receiving Organization', lines: lines(inventory.moves) },
    { heading: 'Stays with this Organization', lines: lines(inventory.stays) },
    { heading: 'Revoked', lines: lines(inventory.revoked) },
    { heading: 'The receiver connects again', lines: lines(inventory.needs_reconnect) },
    { heading: 'Backed up before anything moves', lines: lines(inventory.backup ?? []) },
    { heading: 'Removed from this Organization afterwards', lines: lines(inventory.removed_from_source ?? []) },
  ].filter(section => section.lines.length);
}

function bodyOf(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' ? body as Record<string, unknown> : {};
}

/** A readable sentence for a refused or failed call, from the route's answer. */
export function transferFailureMessage(status: number, body: unknown): string {
  const { error, code, details } = bodyOf(body) as { error?: string; code?: string; details?: Record<string, unknown> };
  if (status === 401) return 'Your session has ended. Sign in again and open the transfer again.';
  if (code === 'site_transfer_blocked') {
    const blockers = (details?.blockers as Array<{ message?: string }> | undefined) ?? [];
    return [error || 'The site cannot be transferred yet.', ...blockers.map(blocker => blocker.message).filter(Boolean)].join(' ');
  }
  if (code === 'site_id_taken' && typeof details?.suggested_site_id === 'string') return `${error} For example: ${details.suggested_site_id}.`;
  if (code === 'site_transfer_verification_failed' || code === 'source_changed_after_verification') {
    const problems = (details?.problems as Array<{ message?: string }> | undefined) ?? [];
    const lines = problems.map(problem => problem.message).filter(Boolean).slice(0, 3);
    return [error, ...lines, 'Select Continue to copy and verify again.'].filter(Boolean).join(' ');
  }
  return error || `The request failed (${status || 'network error'}). Try again.`;
}

function retryable(status: number, body: unknown): boolean {
  const details = bodyOf(body).details as { retryable?: unknown } | undefined;
  // These stop and say why: retrying is the person's decision.
  const stops = ['publication_in_progress', 'domain_cutover_pending', 'site_transfer_backup_failed', 'site_transfer_verification_failed', 'source_changed_after_verification'];
  return status === 503 || (status === 409 && details?.retryable === true && !stops.includes(String(bodyOf(body).code)));
}

export function transferProgressText(body: unknown): string {
  if (bodyOf(body).status === 'cancelling') return 'Cancelling: removing the receiver\'s copy and unfreezing the site…';
  const transfer = bodyOf(bodyOf(body).transfer);
  const execution = bodyOf(transfer.execution);
  const counts = bodyOf(execution.counts) as { copied?: number; removed?: number };
  const step = typeof execution.step === 'string' ? execution.step.replace(/_/g, ' ') : 'moving';
  return `Moving the site: ${step}${counts.copied ? ` (${counts.copied} records copied)` : ''}…`;
}

export type TransferRunResult = { ok: true; body: Record<string, unknown> } | { ok: false; status: number; message: string; body: unknown };

/**
 * Send a request and, while the transfer answers 202 (under way), continue it
 * until it has finished or is refused. `continueUrl` is the continue action.
 */
export async function runTransferAction(input: {
  url: string;
  body: Record<string, unknown>;
  continueUrl: string;
  fetchImpl?: typeof fetch;
  onProgress?: (text: string) => void;
  wait?: (ms: number) => Promise<void>;
}): Promise<TransferRunResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const wait = input.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let url = input.url;
  let payload: Record<string, unknown> = input.body;
  let failures = 0;
  for (let step = 0; step < TRANSFER_STEP_LIMIT; step++) {
    let status = 0;
    let body: unknown = null;
    try {
      const response = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload) });
      status = response.status;
      body = await response.json().catch(() => null);
    } catch { status = 0; }
    if (status === 200 || status === 201) return { ok: true, body: bodyOf(body) };
    if (status === 202) {
      failures = 0;
      input.onProgress?.(transferProgressText(body));
      url = input.continueUrl;
      payload = {};
      continue;
    }
    if ((status === 0 || retryable(status, body)) && failures < TRANSFER_RETRIES) {
      failures++;
      await wait(1000 * failures);
      if (url === input.continueUrl || status === 0) continue;
      // The accept itself started the move before it stopped: continue from here.
      url = input.continueUrl;
      payload = {};
      continue;
    }
    return { ok: false, status, message: transferFailureMessage(status, body), body };
  }
  return { ok: false, status: 0, message: 'The transfer is taking unusually long. Open it again later and select Continue.', body: null };
}

function show(element: HTMLElement | null, visible: boolean): void {
  if (element) element.hidden = !visible;
}

function renderSections(container: HTMLElement, inventory: TransferInventory): void {
  container.replaceChildren(...transferSections(inventory).map(section => {
    const wrap = document.createElement('div');
    wrap.className = 'stack';
    const heading = document.createElement('h3');
    heading.className = 'deletion-dialog__heading';
    heading.textContent = section.heading;
    const list = document.createElement('ul');
    list.className = 'text-sm deletion-dialog__list';
    for (const line of section.lines) {
      const item = document.createElement('li');
      item.textContent = line;
      list.append(item);
    }
    wrap.append(heading, list);
    return wrap;
  }));
}

/** Site settings › Advanced › Transfer this site. */
export function initializeSiteTransfer(root: ParentNode = document): void {
  const card = root.querySelector<HTMLElement>('[data-site-transfer]');
  if (!card) return;
  const url = card.dataset.transferUrl!;
  const dialog = card.querySelector<HTMLDialogElement>('dialog')!;
  const target = card.querySelector<HTMLInputElement>('[data-transfer-target]')!;
  const status = card.querySelector<HTMLElement>('[data-transfer-status]')!;
  const sections = card.querySelector<HTMLElement>('[data-transfer-sections]')!;
  const confirm = card.querySelector<HTMLButtonElement>('[data-transfer-confirm]')!;
  const loading = card.querySelector<HTMLElement>('[data-transfer-loading]');
  let inventory: TransferInventory | null = null;
  const say = (text: string, error = false) => { status.textContent = text; status.hidden = !text; status.toggleAttribute('data-error', error); };
  const submissions = () => card.querySelector<HTMLInputElement>('[data-transfer-submissions]:checked')?.value ?? 'follow';

  card.querySelector('[data-transfer-open]')?.addEventListener('click', async () => {
    say('');
    if (!target.value.trim()) { say('Enter the receiving Organization\'s id.', true); return; }
    inventory = null;
    confirm.disabled = true;
    sections.replaceChildren();
    show(loading, true);
    dialog.showModal();
    const query = new URLSearchParams({ target_organization_id: target.value.trim(), submissions: submissions() });
    try {
      const response = await fetch(`${url}?${query}`, { headers: { accept: 'application/json' } });
      const body = await response.json().catch(() => null);
      show(loading, false);
      if (!response.ok) { say(transferFailureMessage(response.status, body), true); return; }
      inventory = body as TransferInventory;
      renderSections(sections, inventory);
      confirm.disabled = Boolean(inventory.blockers.length) || !inventory.confirm;
    } catch {
      show(loading, false);
      say('The inventory could not be read. Try again.', true);
    }
  });
  card.querySelector('[data-transfer-cancel]')?.addEventListener('click', () => dialog.close());
  dialog.querySelector('form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!inventory?.confirm) return;
    confirm.disabled = true;
    say('Proposing the transfer…');
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(inventory.confirm.body) }).catch(() => null);
    const body = response ? await response.json().catch(() => null) : null;
    if (response?.status === 201) {
      say(String(bodyOf(body).message ?? 'The transfer was proposed.'));
      card.querySelector<HTMLElement>('[data-transfer-done]')?.removeAttribute('hidden');
      return;
    }
    confirm.disabled = false;
    say(transferFailureMessage(response?.status ?? 0, body), true);
  });
}

/** Account › Site transfers: the action buttons of each transfer. */
export function initializeSiteTransfers(root: ParentNode = document): void {
  for (const row of root.querySelectorAll<HTMLElement>('[data-transfer-row]')) {
    const base = row.dataset.transferUrl!;
    const status = row.querySelector<HTMLElement>('[data-transfer-row-status]')!;
    const say = (text: string, error = false) => { status.textContent = text; status.hidden = !text; status.toggleAttribute('data-error', error); };
    for (const button of row.querySelectorAll<HTMLButtonElement>('[data-transfer-action]')) {
      button.addEventListener('click', async () => {
        const action = button.dataset.transferAction!;
        const body: Record<string, unknown> = {};
        if (action === 'accept') {
          body.confirm_digest = row.dataset.transferDigest;
          const siteId = row.querySelector<HTMLInputElement>('[data-transfer-site-id]')?.value.trim();
          const group = row.querySelector<HTMLSelectElement>('[data-transfer-group]')?.value;
          if (siteId) body.new_site_id = siteId;
          if (group) body.hosting_group_id = group;
          if (!await confirmInPage({ title: 'Accept the transfer and move the site into this Organization?', body: ['The site is frozen while it moves. Typeroll continues by itself, and form posts are kept and delivered afterwards. Either side can cancel until your copy has been verified.'], confirmLabel: 'Accept and move the site' }, button)) return;
        }
        if (action === 'confirm_domain_moved') {
          const domain = row.dataset.transferDomain ?? '';
          const hosts = row.dataset.transferHosts || domain;
          if (!await confirmInPage(dangerConfirmation(`Confirm that ${hosts} no longer point at this Organization's deployment?`, 'Typeroll checks this live. The Pages project, repository and public files are then removed once the receiver has published the site.', 'Confirm the domain moved'), button)) return;
          body.confirm = true;
          body.domain = domain;
        }
        if (action === 'decline' || action === 'cancel') {
          const moving = row.dataset.transferStatus === 'executing';
          const answer = await askInPage(action === 'decline'
            ? { ...dangerConfirmation('Decline the transfer?', 'The site stays with the sending Organization.', 'Decline transfer'), field: { label: 'Reason for the sender (optional)', maxLength: 500 } }
            : {
              ...dangerConfirmation('Cancel the transfer?', moving ? 'The receiver\'s copy is removed and the site stays here, unfrozen.' : 'The site stays where it is.', 'Cancel transfer'),
              cancelLabel: 'Keep the transfer', field: { label: 'Reason (optional)', maxLength: 500 },
            }, button);
          if (!answer) return;
          if (answer.text) body.reason = answer.text;
        }
        for (const other of row.querySelectorAll<HTMLButtonElement>('[data-transfer-action]')) other.disabled = true;
        say(action === 'cancel' && row.dataset.transferStatus === 'executing' ? 'Cancelling…'
          : action === 'accept' || (action === 'continue' && row.dataset.transferStatus !== 'completed') ? 'Moving the site…' : 'Saving…');
        const result = await runTransferAction({ url: `${base}/${action}`, body, continueUrl: `${base}/continue`, onProgress: text => say(text) });
        if (result.ok) { window.location.reload(); return; }
        for (const other of row.querySelectorAll<HTMLButtonElement>('[data-transfer-action]')) other.disabled = false;
        say(result.message, true);
      });
    }
  }
}

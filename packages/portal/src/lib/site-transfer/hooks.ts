// What a deployment adds to a site transfer.
//
// Core moves everything it owns. A deployment may keep its own records per
// Organization and site — Typeroll Cloud's app bindings are keyed by a digest
// of (issuer, org, site, installation) — and registers a hook here (from its
// Worker entry, like the operator API) to re-key them. The hook runs as the
// `hooks` step, after the site's documents are in the target and before the
// site is unfrozen. It must be idempotent: a failed or interrupted run calls
// it again with the same event. Throwing stops the step; the transfer waits
// and the next run retries it.

export interface SiteTransferEvent {
  transfer_id: string;
  from: { org_id: string; site_id: string };
  to: { org_id: string; site_id: string };
  /** The site's store object id, unchanged by the move. Null when the store has no site objects. */
  uid: string | null;
  installations: Array<{ id: string; extension_id: string; developer_org_id: string }>;
  completed_steps: string[];
}

export type SiteTransferHook = (event: SiteTransferEvent) => Promise<void>;

const hooks = new Map<string, SiteTransferHook>();

/** Register (or replace) a named hook; returns a function that removes it. */
export function registerSiteTransferHook(name: string, hook: SiteTransferHook): () => void {
  hooks.set(name, hook);
  return () => { if (hooks.get(name) === hook) hooks.delete(name); };
}

export async function runSiteTransferHooks(event: SiteTransferEvent): Promise<string[]> {
  const ran: string[] = [];
  for (const [name, hook] of [...hooks].sort(([a], [b]) => a.localeCompare(b))) {
    await hook(event);
    ran.push(name);
  }
  return ran;
}

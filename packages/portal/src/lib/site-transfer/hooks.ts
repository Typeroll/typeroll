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

/**
 * A deployment that runs the portal bundle unchanged (Typeroll Cloud pins it
 * by digest) cannot call registerSiteTransferHook from its own code. It binds
 * a service instead: the portal Worker's `SITE_TRANSFER_HOOK` binding names an
 * entrypoint with this method, and the Worker entry registers it as the hook
 * `deployment`. The event carries the portal's Extension issuer too, so the
 * service can find records it keyed by (issuer, org, site, installation).
 * The same rules apply as for any hook: idempotent, and a throw retries.
 */
export interface SiteTransferHookService {
  siteTransferred(event: SiteTransferEvent & { issuer: string }): Promise<void>;
}

/** The hook that calls a bound service; does nothing while none is bound. */
export function serviceSiteTransferHook(service: () => SiteTransferHookService | null | undefined, issuer: () => string): SiteTransferHook {
  return async (event) => {
    const bound = service();
    if (!bound) return;
    await bound.siteTransferred({ ...event, issuer: issuer() });
  };
}

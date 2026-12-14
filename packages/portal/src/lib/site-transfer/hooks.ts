// What a deployment adds to a site transfer.
//
// Core moves everything it owns. A deployment may keep its own records per
// Organization and site — Typeroll Cloud's app bindings are keyed by a digest
// of (issuer, org, site, installation) — and registers a hook here (from its
// Worker entry, like the operator API) to re-key them. The hook runs as the
// `hooks` step, after the site's documents are in the target and before the
// site is unfrozen. It must be idempotent: a failed or interrupted run calls
// it again with the same event.
//
// A hook ends in one of three ways:
//
// - It resolves with nothing (or `{ status: 'done' }`): done.
// - It throws: an ordinary failure. The step stops and the transfer retries it
//   every few minutes. After SITE_TRANSFER_ATTENTION_ATTEMPTS (5) failed runs
//   in a row the transfer needs an operator (`attention.needs_operator`); it
//   keeps retrying.
// - It resolves with `{ status: 'decision_required', message, decisions }`:
//   it cannot finish until a person decides something (for example which of
//   two app bindings to keep). The transfer needs an operator at once, and
//   Core does not retry by itself: the step runs again when someone continues
//   the transfer (the operator API's continueSiteTransfer, or a party's
//   continue) after deciding. The other hooks still run in the same pass, so
//   every decision is known at once. An in-process hook may throw
//   SiteTransferDecisionRequired instead. A thrown error is never read as a
//   decision: errors crossing a service binding keep only their message.
//
// The decisions are stored in full on `attention.decisions`, each with the
// hook's name, and `attention.message` lists them unshortened.

import type { SiteTransferHookDecision } from '@typeroll/shared';
import { signSiteTransferHookEvent } from './hook-signature';
export type { SiteTransferHookDecision };

/**
 * The contract a service bound as SITE_TRANSFER_HOOK receives, recorded in
 * the release manifest (`site_transfer_hook_version`) so a deployment can
 * tell what its pinned Core sends without reading versions. 1: the event
 * carries `signed_event` (hook-signature.ts) whenever
 * SITE_TRANSFER_HOOK_SIGNING_KEY is set, the result is done or
 * decision_required, and the operator API has `getSiteTransferHookEvent`
 * (feature `site_transfer_hook_events`). Raise it when a receiver must change.
 */
export const SITE_TRANSFER_HOOK_VERSION = 1;

/** `status` of a hook result that needs a person's decision. */
export const SITE_TRANSFER_DECISION_REQUIRED = 'decision_required';
/** The transfer's `attention.code` (and the run's error code) while decisions are pending. */
export const SITE_TRANSFER_DECISION_REQUIRED_CODE = 'site_transfer_decision_required';

/** A decision as a hook gives it; Core adds the hook's name. */
export type SiteTransferDecision = Omit<SiteTransferHookDecision, 'hook'>;
export type SiteTransferHookResult =
  | void | null | undefined
  | { status: 'done' }
  | { status: typeof SITE_TRANSFER_DECISION_REQUIRED; message: string; decisions: SiteTransferDecision[] };

/** Thrown by runSiteTransferHooks (or by an in-process hook) when decisions are needed. */
export class SiteTransferDecisionRequired extends Error {
  readonly code = SITE_TRANSFER_DECISION_REQUIRED_CODE;
  constructor(message: string, readonly decisions: SiteTransferHookDecision[]) { super(message); this.name = 'SiteTransferDecisionRequired'; }
}

export interface SiteTransferEvent {
  transfer_id: string;
  from: { org_id: string; site_id: string };
  to: { org_id: string; site_id: string };
  /** The site's store object id, unchanged by the move. Null when the store has no site objects. */
  uid: string | null;
  installations: Array<{ id: string; extension_id: string; developer_org_id: string }>;
  completed_steps: string[];
}

/**
 * A hook may say whether it is in effect right now (`active`); one without it
 * always is. The bound-service hook is active only while a service is bound.
 */
export type SiteTransferHook = ((event: SiteTransferEvent) => Promise<SiteTransferHookResult>) & { active?: () => boolean };

const hooks = new Map<string, SiteTransferHook>();

/** Register (or replace) a named hook; returns a function that removes it. */
export function registerSiteTransferHook(name: string, hook: SiteTransferHook): () => void {
  hooks.set(name, hook);
  return () => { if (hooks.get(name) === hook) hooks.delete(name); };
}

/** The registered hooks in effect: registered, and bound when they call a service. */
export function activeSiteTransferHooks(): string[] {
  return [...hooks].filter(([, hook]) => { try { return hook.active ? hook.active() : true; } catch { return false; } }).map(([name]) => name).sort();
}

const text = (value: unknown) => typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
const optionalText = (value: unknown) => typeof value === 'string' && value ? value : null;

/** A hook's decisions as stored: every one kept, with the hook's name; nothing shortened. */
function decisionsOf(hook: string, message: string, decisions: unknown): SiteTransferHookDecision[] {
  const list = Array.isArray(decisions) ? decisions : [];
  // A hook that asks for a decision without listing one still needs one: its message is it.
  if (!list.length) return [{ hook, code: 'decision_required', message, installation_id: null, extension_id: null, details: null }];
  return list.map(item => {
    const entry: Record<string, unknown> = item && typeof item === 'object' ? item as Record<string, unknown> : { message: item };
    return {
      hook, code: optionalText(entry.code) ?? 'decision_required', message: text(entry.message),
      installation_id: optionalText(entry.installation_id), extension_id: optionalText(entry.extension_id),
      details: entry.details && typeof entry.details === 'object' && !Array.isArray(entry.details) ? entry.details as Record<string, unknown> : null,
    };
  });
}

/** The full text of what has to be decided: one line per decision, unshortened. */
export function decisionsMessage(decisions: SiteTransferHookDecision[]): string {
  return decisions.map(decision => `${decision.hook}: ${decision.code}${decision.extension_id || decision.installation_id ? ` (${[decision.extension_id, decision.installation_id].filter(Boolean).join(', ')})` : ''}: ${decision.message}`).join('\n');
}

/**
 * Run every registered hook in name order. A throw stops at once (ordinary
 * failure). Decisions are collected from all hooks, then thrown together as
 * SiteTransferDecisionRequired. Returns the hooks that ran when all are done.
 */
export async function runSiteTransferHooks(event: SiteTransferEvent): Promise<string[]> {
  const ran: string[] = [], decisions: SiteTransferHookDecision[] = [];
  for (const [name, hook] of [...hooks].sort(([a], [b]) => a.localeCompare(b))) {
    let result: SiteTransferHookResult;
    try { result = await hook(event); }
    catch (error) {
      if (!(error instanceof SiteTransferDecisionRequired)) throw error;
      decisions.push(...decisionsOf(name, error.message, error.decisions));
      continue;
    }
    if (result === undefined || result === null || (typeof result === 'object' && result.status === 'done')) { ran.push(name); continue; }
    if (typeof result === 'object' && result.status === SITE_TRANSFER_DECISION_REQUIRED) {
      decisions.push(...decisionsOf(name, text(result.message), result.decisions));
      continue;
    }
    throw new Error(`The site transfer hook ${name} returned a result Core does not know: ${text(result)}`);
  }
  if (decisions.length) throw new SiteTransferDecisionRequired(decisionsMessage(decisions), decisions);
  return ran;
}

/**
 * A deployment that runs the portal bundle unchanged (Typeroll Cloud pins it
 * by digest) cannot call registerSiteTransferHook from its own code. It binds
 * a service instead: the portal Worker's `SITE_TRANSFER_HOOK` binding names an
 * entrypoint with this method, and the Worker entry registers it as the hook
 * `deployment`. The event carries the portal's Extension issuer too, so the
 * service can find records it keyed by (issuer, org, site, installation).
 * With SITE_TRANSFER_HOOK_SIGNING_KEY set it also carries `signed_event`, the
 * event signed by Core (hook-signature.ts), so whatever the service calls can
 * verify the transfer and both sides itself; without the key it is absent.
 * The same rules apply as for any hook: idempotent, a throw retries, and a
 * decision is signalled by the returned value
 * (`{ status: 'decision_required', message, decisions }`), never by a throw.
 */
export interface SiteTransferHookService {
  siteTransferred(event: SiteTransferServiceEvent): Promise<SiteTransferHookResult>;
}

/** What a bound service receives: the event, the portal's issuer and, when Core signs, the signed event. */
export type SiteTransferServiceEvent = SiteTransferEvent & { issuer: string; signed_event?: string };

/** The hook that calls a bound service; does nothing while none is bound. */
export function serviceSiteTransferHook(
  service: () => SiteTransferHookService | null | undefined,
  issuer: () => string,
  sign: typeof signSiteTransferHookEvent = signSiteTransferHookEvent,
): SiteTransferHook {
  const hook = async (event: SiteTransferEvent): Promise<SiteTransferHookResult> => {
    const bound = service();
    if (!bound) return;
    const iss = issuer();
    // Signed again on every run, so a retry never sends an expired event.
    const signed = await sign(event, { issuer: iss, step: 'hooks' });
    return bound.siteTransferred({ ...event, issuer: iss, ...(signed ? { signed_event: signed } : {}) });
  };
  return Object.assign(hook, { active: () => Boolean(service()) });
}

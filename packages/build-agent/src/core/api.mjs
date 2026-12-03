import { portalOrigin } from './oauth.mjs';
import { validVersion } from './versions.mjs';

/** Sent on every agent request; the coordinator refuses claims from versions below its minimum (426). */
export const VERSION_HEADER = 'Typeroll-Build-Agent-Version';

/** Why the coordinator revoked an agent (`reason` of a revoked heartbeat, `details.reason` of 401 build_agent_revoked). */
export const REVOKED_REASONS = ['revoked', 'grant_revoked', 'role_removed', 'expired'];
export const revokedReason = value => REVOKED_REASONS.includes(value) ? value : 'revoked';

/**
 * 403 answers that refuse one action of a step and say nothing about the
 * agent's own credential. The agent never asks for a dependency cache upload,
 * but a 403 for it must never read as a revocation.
 */
export const NON_REVOKING_REFUSALS = new Set(['build_agent_cache_write_refused']);

/** A refusal or failure from the portal. `revoked` means this agent may no longer act. */
export class PortalError extends Error {
  constructor(status, message, code, details) {
    super(message); this.status = status; this.code = code ?? `http_${status}`; this.details = details;
    this.revoked = status === 401 || (status === 403 && !NON_REVOKING_REFUSALS.has(this.code));
    this.reason = this.revoked ? revokedReason(details?.reason) : undefined;
    this.updateRequired = status === 426 || this.code === 'build_agent_update_required';
  }
}

/** An ISO 8601 time the portal named (the agent secret's expiry), or null. */
export const isoTime = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null;

const AGENT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const SECRET = /^[a-zA-Z0-9_-]{16,512}$/;
const STATES = new Set(['ready', 'busy', 'paused', 'unavailable']);

export const agentAuthorization = (agentId, secret) => `Agent ${agentId}.${secret}`;

async function portalJson(response, what) {
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* Not JSON. */ }
  if (!response.ok) throw new PortalError(response.status, body?.error_description ?? body?.error ?? `${what} failed (HTTP ${response.status}).`, body?.code, body?.details);
  return body;
}

/**
 * Register this computer once, with the OAuth access token from sign-in.
 * @param {{ portal: string, accessToken: string, name: string, platform: string, arch: string, appVersion: string, concurrency: number, scope: { type: 'organization' | 'site', site_id?: string } }} input
 */
export async function registerAgent({ portal, accessToken, name, platform, arch, appVersion, concurrency, scope }, fetchImpl = fetch) {
  if (!validVersion(appVersion)) throw new TypeError('appVersion must be a semver version');
  if (!['organization', 'site'].includes(scope?.type)) throw new TypeError('scope.type must be organization or site');
  const response = await fetchImpl(`${portalOrigin(portal)}/api/build-agents`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json', [VERSION_HEADER]: appVersion },
    body: JSON.stringify({ name, platform, arch, app_version: appVersion, concurrency, scope: scope.site_id ? { type: scope.type, site_id: scope.site_id } : { type: scope.type } }),
  });
  const body = await portalJson(response, 'Registering this computer');
  if (!AGENT_ID.test(body?.agent_id ?? '') || !SECRET.test(body?.agent_secret ?? '') || !AGENT_ID.test(body?.org_id ?? '') || (body.site_id !== undefined && body.site_id !== null && !AGENT_ID.test(body.site_id)))
    throw new PortalError(502, 'The portal answered the registration with an unexpected response.', 'invalid_registration_response');
  return { agent_id: body.agent_id, org_id: body.org_id, site_id: body.site_id ?? null, agent_secret: body.agent_secret, org_name: body.org_name, site_name: body.site_name, expires_at: isoTime(body.expires_at) };
}

/** The coordinator's version gate, from a heartbeat or a 426 claim answer. */
export function versionGate(body) {
  return { min_version: validVersion(body?.min_version) ? body.min_version : null, latest_version: validVersion(body?.latest_version) ? body.latest_version : null,
    update_required: body?.update_required === true };
}

/** Normalize the heartbeat answer; anything unexpected keeps safe defaults. */
export function heartbeatSettings(body) {
  const sites = body?.enabled_sites === 'all' ? 'all' : Array.isArray(body?.enabled_sites) ? body.enabled_sites.filter(site => typeof site === 'string') : [];
  const bounded = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
  const revoked = body?.revoked === true;
  return { enabled_sites: sites, fallback_ms: bounded(body?.fallback_ms, 0, 3_600_000, 60_000), poll_ms: bounded(body?.poll_ms, 1000, 60_000, 5000), revoked, ...(revoked ? { reason: revokedReason(body?.reason) } : {}), ...versionGate(body) };
}

/** The agent's own calls. Build steps use their job's lease token, never this credential. */
export class AgentClient {
  /** @param {{ portal: string, agentId: string, orgId: string, secret: string, appVersion: string, fetchImpl?: typeof fetch }} options */
  constructor({ portal, agentId, orgId, secret, appVersion, fetchImpl = fetch }) {
    if (!validVersion(appVersion)) throw new TypeError('appVersion must be a semver version');
    this.portal = portalOrigin(portal); this.agentId = agentId; this.orgId = orgId; this.appVersion = appVersion;
    this.#authorization = agentAuthorization(agentId, secret); this.#fetch = fetchImpl;
  }
  #authorization; #fetch;

  async #call(method, path, body, what, timeout = 20000) {
    const response = await this.#fetch(`${this.portal}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: this.#authorization, Accept: 'application/json', [VERSION_HEADER]: this.appVersion, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return portalJson(response, what);
  }

  /** @param {{ state: string, slots_total: number, slots_free: number, container: { ok: boolean, engine?: string, version?: string }, active: Array<{ task: string, site_id: string, kind: string, stage: string, progress?: number }> }} payload */
  async heartbeat(payload) {
    if (!STATES.has(payload.state)) throw new TypeError(`Unknown agent state ${payload.state}`);
    return heartbeatSettings(await this.#call('POST', `/api/build-agents/${this.agentId}/heartbeat`, payload, 'Heartbeat'));
  }

  /** Revoke this computer at the portal; its secret and sign-in stop working. */
  async signOut() { await this.#call('POST', `/api/build-agents/${this.agentId}/sign-out`, undefined, 'Signing out', 10_000); }

  async queue() {
    const body = await this.#call('GET', `/api/build-agents/${this.agentId}/queue`, undefined, 'Reading the build queue');
    return Array.isArray(body) ? body : Array.isArray(body?.queue) ? body.queue : [];
  }

  /**
   * Claim the next eligible step with this agent's credential and the same
   * capabilities the executor in the agent image sends. Returns the claimed
   * job, `{ pending }`, or null.
   */
  async claim(capabilities) {
    return this.#call('POST', `/api/builds/runner/${this.orgId}/claim`, { ...capabilities, provider: 'agent' }, 'Claiming a build');
  }

  /** A lease call with the job's own token, as the executor makes it. */
  async #lease(job, revision, action, body) {
    const response = await this.#fetch(`${this.portal}/api/builds/runner/${this.orgId}/${action}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${job.token}`, 'Content-Type': 'application/json', [VERSION_HEADER]: this.appVersion },
      body: JSON.stringify({ revision, key: job.key, lease_id: job.lease_id, ...body }),
    });
    return portalJson(response, `Build ${action}`);
  }

  /**
   * Give a claimed step back when this computer stops it. A coordinator that
   * knows `release` requeues it at once; otherwise the step is reported failed
   * with `build_agent_stopped`, so the publication says why instead of
   * waiting for its lease to expire.
   */
  /**
   * Report a step whose container ended without the executor reporting it
   * (it was killed, ran out of memory, or the engine failed). A lease the
   * executor already completed or failed is refused with 409 and ignored.
   */
  async reportFailure(job, revision, code, stage = 'source') {
    try { await this.#lease(job, revision, 'fail', { code, stage }); return true; }
    catch (error) { if (error instanceof PortalError && [409, 410].includes(error.status)) return false; throw error; }
  }

  async release(job, revision, stage = 'source') {
    try { await this.#lease(job, revision, 'release', { reason: 'agent_stopped' }); return 'released'; }
    catch (error) { if (!(error instanceof PortalError) || error.status !== 404) throw error; }
    await this.#lease(job, revision, 'fail', { code: 'build_agent_stopped', stage });
    return 'failed';
  }
}

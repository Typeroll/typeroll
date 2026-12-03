import { PortalError } from '../src/core/api.mjs';

export const CAPABILITIES = { protocol: 1, media_batch_access: true, static_verification: true };

export function job(key, site = 'site_a', kind = 'publication') {
  return { key: key.padEnd(64, '0'), lease_id: `lease-${key}`, token: `token-${key}-secret-value`, kind, identity: { org_id: 'org_1', site_id: site, publication_id: 'pub' }, revision: 'rev-1', deadline: Date.now() + 60_000 };
}

/** A coordinator whose answers the test scripts. */
export function fakeClient({ claims = [], heartbeat = {}, queue = [] } = {}) {
  const client = {
    calls: [], claims: [...claims], heartbeatAnswer: heartbeat, released: [], failures: [],
    async heartbeat(payload) { client.calls.push(['heartbeat', payload]); if (client.heartbeatAnswer instanceof Error) throw client.heartbeatAnswer; return { enabled_sites: 'all', poll_ms: 5000, fallback_ms: 60000, revoked: false, ...client.heartbeatAnswer }; },
    async queue() { client.calls.push(['queue']); return queue; },
    async claim(capabilities) { client.calls.push(['claim', capabilities]); const next = client.claims.shift(); if (next instanceof Error) throw next; return next ?? null; },
    async release(claimed, revision, stage) { client.released.push({ key: claimed.key, revision, stage }); return 'released'; },
    async reportFailure(claimed, revision, code, stage) { client.failures.push({ key: claimed.key, revision, code, stage }); return true; },
  };
  return client;
}

/** Steps that run until the test finishes them. */
export function fakeRunner() {
  const runner = {
    started: [], stopped: [],
    start(claimed, { onLine }) {
      let finish;
      const done = new Promise(resolve => { finish = resolve; });
      const step = { job: claimed, onLine, finish: (code = 0) => finish({ code, signal: null }) };
      runner.started.push(step);
      return { done, stop: async () => { runner.stopped.push(claimed.key); step.finish(137); } };
    },
  };
  return runner;
}

export const revokedError = () => new PortalError(401, 'Agent credential revoked');
export const tick = () => new Promise(resolve => setImmediate(resolve));

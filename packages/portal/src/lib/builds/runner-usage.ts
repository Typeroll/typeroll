// Which build methods and versions do the work. One fixed-shape log line when
// a runner claims a step and one when it finishes or fails it, so Logpush can
// count use per method, engine revision, executor source, agent release and
// sandbox. No content, credentials, URLs or personal data.

import { CORE_VERSION, type BuildRunner } from '@typeroll/shared';
import type { EngineConfiguration } from './state';

export interface RunnerUsage {
  method: 'agent' | 'cloudflare' | 'github';
  engine_provider: 'cloudflare' | 'github';
  engine_revision: string;
  engine_source?: string;
  node_version?: string;
  agent?: { id: string; app_version?: string; platform?: string; arch?: string; sandbox?: string };
  capabilities: string[];
}

const CAPABILITIES = ['media_batch_access', 'media_access_subset', 'static_verification', 'render_cache', 'asset_cache', 'dependency_cache', 'diagnostics', 'claim_wait', 'render_checkpoint', 'upload_retry'];
const token = (value: unknown, max = 64) => typeof value === 'string' && /^[0-9A-Za-z._:+-]+$/.test(value) ? value.slice(0, max) : undefined;

export function runnerUsage(engine: Pick<EngineConfiguration, 'provider' | 'revision' | 'engine_source_sha256' | 'node_version'>, input: Record<string, unknown>,
  agent?: { runner: BuildRunner; version?: string | null; platform?: string; arch?: string; sandbox?: string }): RunnerUsage {
  const provider = engine.provider === 'github' ? 'github' : 'cloudflare';
  return {
    method: agent ? 'agent' : provider, engine_provider: provider, engine_revision: engine.revision,
    ...(engine.engine_source_sha256 ? { engine_source: engine.engine_source_sha256.slice(0, 16) } : {}),
    ...(engine.node_version ? { node_version: engine.node_version } : {}),
    ...(agent ? { agent: { id: agent.runner.agent_id ?? '', ...Object.fromEntries(Object.entries({ app_version: token(agent.version), platform: token(agent.platform),
      arch: token(agent.arch), sandbox: token(agent.sandbox) }).filter(([, value]) => value)) } } : {}),
    capabilities: [...CAPABILITIES.filter(name => input[name] === true), ...(input.dependency_cache_format === 3 ? ['dependency_cache_format_3'] : [])],
  };
}

export function logRunnerUsage(outcome: 'claimed' | 'completed' | 'failed', org: string, step: { kind: string; site_id: string; attempt?: number; claimed_at?: number },
  usage: RunnerUsage | undefined, extra: { code?: string; stage?: string; retry?: boolean } = {}, now = Date.now()) {
  if (!usage) return;
  console.info(JSON.stringify({ event: 'build_runner_usage', outcome, core_version: CORE_VERSION, org_id: org, site_id: step.site_id, kind: step.kind,
    ...(step.attempt ? { attempt: step.attempt } : {}),
    ...(outcome !== 'claimed' && typeof step.claimed_at === 'number' ? { duration_ms: Math.max(0, now - step.claimed_at) } : {}),
    ...usage, ...extra }));
}

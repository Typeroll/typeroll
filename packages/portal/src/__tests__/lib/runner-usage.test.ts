import { afterEach, describe, expect, it, vi } from 'vitest';
import { CORE_VERSION } from '@typeroll/shared';
import { runnerUsage, logRunnerUsage } from '../../lib/builds/runner-usage';

const engine = { provider: 'cloudflare' as const, revision: 'engine-1', engine_source_sha256: 'a'.repeat(64), node_version: '22.23.5' };

describe('build runner usage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the method, engine and negotiated capabilities of an engine claim', () => {
    expect(runnerUsage(engine, { media_batch_access: true, render_cache: true, dependency_cache: true, dependency_cache_format: 3, secret: 'x' })).toEqual({
      method: 'cloudflare', engine_provider: 'cloudflare', engine_revision: 'engine-1', engine_source: 'a'.repeat(16), node_version: '22.23.5',
      capabilities: ['media_batch_access', 'render_cache', 'dependency_cache', 'dependency_cache_format_3'] });
    expect(runnerUsage({ ...engine, provider: 'github' }, {}).method).toBe('github');
  });

  it('adds the agent release, platform and sandbox, dropping malformed values', () => {
    const usage = runnerUsage(engine, {}, { runner: { type: 'agent', agent_id: 'ba1', name: 'Studio' }, version: '0.1.0', platform: 'macos', arch: 'arm64', sandbox: 'bubblewrap' });
    expect(usage).toMatchObject({ method: 'agent', engine_provider: 'cloudflare', agent: { id: 'ba1', app_version: '0.1.0', platform: 'macos', arch: 'arm64', sandbox: 'bubblewrap' } });
    expect(runnerUsage(engine, {}, { runner: { type: 'agent', agent_id: 'ba1', name: 'x' }, version: 'bad version <script>' }).agent).toEqual({ id: 'ba1' });
  });

  it('logs one fixed-shape line with the Core version and the step duration', () => {
    const lines: string[] = [];
    vi.spyOn(console, 'info').mockImplementation(value => { lines.push(String(value)); });
    const usage = runnerUsage(engine, {});
    logRunnerUsage('failed', 'org', { kind: 'publication', site_id: 'site', attempt: 2, claimed_at: 1_000 }, usage, { code: 'build_process_exit_1', stage: 'build', retry: false }, 4_500);
    logRunnerUsage('completed', 'org', { kind: 'publication', site_id: 'site' }, undefined);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({ event: 'build_runner_usage', outcome: 'failed', core_version: CORE_VERSION, org_id: 'org', site_id: 'site', kind: 'publication',
      attempt: 2, duration_ms: 3500, ...usage, code: 'build_process_exit_1', stage: 'build', retry: false });
  });
});

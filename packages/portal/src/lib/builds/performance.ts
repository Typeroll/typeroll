import { logSkipped } from '../runtime/error-log';
import { paths, type DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { cloudflareClient } from '../publishing/cloudflare-oauth';
import { buildReport } from './contract.mjs';
import { readCloudflareBuildLog } from './failure-log';
import { buildTasksPath, type BuildTask } from './queue';
import { buildInputPath, readEngineConfiguration, type BuildInput } from './state';

/** Older installed engines already log media timings, but do not send them in complete. */
export function performanceFromLog(messages: string[], jobId: string) {
  for (const line of messages.slice().reverse()) {
    if (!line.startsWith('TYPEROLL_BUILD_RESULT ') || line.length > 32768) continue;
    try {
      const value = JSON.parse(line.slice('TYPEROLL_BUILD_RESULT '.length));
      if (value.status !== 'completed' || value.job !== jobId) continue;
      return buildReport({ ...(value.build_report ?? { format: 1, phases: {}, media: value.media_report }), source: 'provider_log' });
    } catch { /* Only the known numeric report shape may leave the provider log. */ }
  }
}

/** Explicit on-demand diagnostics, never a monitor or another build. No raw log is returned. */
export async function attachBuildPerformance(org: string, site: string, job: DeployJob): Promise<DeployJob> {
  if (job.status !== 'succeeded' || job.build_report) return job;
  const key = (job as any).git_publication?.build_task_key;
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return job;
  try {
    const store = getStore(), task = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`);
    if (!task || task.status !== 'completed' || task.identity.org_id !== org || task.identity.site_id !== site || task.identity.job_id !== job.id || task.identity.version_id !== job.version_id) return job;
    let report = buildReport(task.build_report);
    if (!report) {
      const input = await store.getDoc<BuildInput>(buildInputPath(org, key));
      const engine = await readEngineConfiguration(org, input?.provider ?? 'cloudflare');
      if (!input?.dispatch_id || (input.provider ?? 'cloudflare') !== 'cloudflare' || !engine || engine.account_id !== input.storage_account_id) return job;
      const { messages } = await readCloudflareBuildLog(await cloudflareClient(org), engine.account_id, input.dispatch_id);
      report = performanceFromLog(messages, job.id);
    }
    if (!report) return job;
    await store.compareAndUpdateDoc<DeployJob>(paths.deploy(org, site, job.id), current => current.status === 'succeeded' && !current.build_report && (current as any).git_publication?.build_task_key === key,
      { build_report: report });
    return { ...job, build_report: report };
  } catch (error) { logSkipped('performance/attachBuildPerformance/getStore', error); return job; }
}

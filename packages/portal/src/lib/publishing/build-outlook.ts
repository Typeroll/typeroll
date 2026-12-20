import { fallBack } from '../runtime/error-log';
import { publishingReadiness, type PublishingRequirement } from './readiness';
import { buildEngineRuntime } from '../builds/selection';
import { readEngineConfiguration } from '../builds/state';
import { mediaPreparationStatus } from '../media/preparation';
import { paths, type DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildTimeBudget, measuredRenderRate, measuredPreRenderMs, renderRate, type BuildTimeBudget } from '../builds/build-budget.mjs';

export interface BuildOutlookNote { code: string; message: string }
/**
 * What a dry run cannot prove by validating the source: whether the real
 * publication would be admitted and could build now. `blockers` stop it
 * (the same requirements a publication is refused with); `notes` let it run
 * but make it slower.
 */
export interface BuildOutlook {
  would_fail: boolean;
  blockers: PublishingRequirement[];
  notes: BuildOutlookNote[];
  build_engine: Awaited<ReturnType<typeof buildEngineRuntime>> | null;
  /**
   * The time a build run has for rendering and whether the pages fit it:
   * provider run limit, page count, estimate (from the site's last measured
   * publication, else a conservative default) and a short message. Read-only.
   */
  build_budget: (BuildTimeBudget & { page_count_source: 'publication' | 'last_publication' | null }) | null;
}

/** The site's most recent completed publication of this version that measured its rendering. */
async function lastRenderMeasurement(orgId: string, siteId: string, versionId: string) {
  const jobs = await getStore().listDocs<DeployJob>(paths.deploys(orgId, siteId), { filters: [{ field: 'status', op: '==', value: 'succeeded' }], limit: 20, newest: true });
  const measured = jobs.filter(job => !job.dry_run && job.version_id === versionId && job.render_report && job.build_report)
    .sort((a, b) => String(b.finished_at ?? '').localeCompare(String(a.finished_at ?? '')))[0];
  return measured ? { rate: measuredRenderRate(measured.build_report, measured.render_report), routes: measured.render_report!.total, preRenderMs: measuredPreRenderMs(measured.build_report) } : null;
}

/** The publication's build time budget; `pageCount` is the frozen publication's when known. */
export async function publicationBuildBudget(orgId: string, siteId: string, versionId: string, provider: string | null | undefined, pageCount?: number | null, mediaTotal = 0) {
  const last = await lastRenderMeasurement(orgId, siteId, versionId).catch(fallBack('build-outlook/publicationBuildBudget/lastRenderMeasurement', null));
  const pages = Number.isSafeInteger(pageCount) ? pageCount! : last?.routes ?? null;
  // A measurement of a much smaller or partial render is not trusted below the default (renderRate); prepared media still costs every run time before rendering.
  const budget = buildTimeBudget({ provider: provider ?? 'cloudflare', pages, rate: renderRate(last?.rate, { pages }), mediaTotal, preRenderMs: last?.preRenderMs ?? null });
  return { ...budget, page_count_source: Number.isSafeInteger(pageCount) ? 'publication' as const : pages === null ? null : 'last_publication' as const };
}

export async function publicationBuildOutlook(orgId: string, siteId: string, versionId: string, { pageCount, contentRead }: { pageCount?: number | null; contentRead?: Promise<boolean> } = {}): Promise<BuildOutlook> {
  const [readiness, engine, media] = await Promise.all([
    publishingReadiness(orgId, siteId, versionId, { contentRead }),
    buildEngineRuntime(orgId).catch(fallBack('build-outlook/publicationBuildOutlook/buildEngineRuntime', null)),
    mediaPreparationStatus(orgId, siteId).catch(fallBack('build-outlook/publicationBuildOutlook/mediaPreparationStatus', null)),
  ]);
  const notes: BuildOutlookNote[] = [];
  const config = engine ? await readEngineConfiguration(orgId, engine.provider) : null;
  if (config?.status === 'preparing' || config?.status === 'qualifying') {
    notes.push({ code: 'build_engine_update_running', message: 'The build engine is being updated; the publication waits for its verification before building.' });
  } else if (engine?.update_reason === 'capability_missing' && engine.auto_update) {
    notes.push({ code: 'build_engine_update_first', message: `The publication first updates the build engine (Node.js ${engine.node_version} → ${engine.required_node_version}) and waits for its verification, which adds several minutes. If the update fails, the publication stops before building.` });
  }
  if (media && ['queued', 'running', 'waiting'].includes(media.state) && media.total > media.completed) {
    notes.push({ code: 'media_preparation_running', message: `${media.total - media.completed} of ${media.total} images are still being prepared in the background; the publication prepares the rest itself, which takes longer.` });
  } else if (media?.state === 'failed') {
    notes.push({ code: 'media_preparation_stopped', message: `Background image preparation stopped (${media.error_code ?? 'unknown'}); the publication prepares the remaining images itself, which takes longer.` });
  }
  const budget = await publicationBuildBudget(orgId, siteId, versionId, engine?.provider, pageCount, media?.total ?? 0).catch(fallBack('build-outlook/publicationBuildOutlook/publicationBuildBudget', null));
  if (budget?.fits === false) notes.push({ code: 'render_time_exceeds_run', message: budget.message });
  return { would_fail: !readiness.ready, blockers: readiness.required, notes, build_engine: engine, build_budget: budget };
}

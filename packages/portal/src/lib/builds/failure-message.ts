import type { BuildDiagnostic } from './diagnostics.mjs';

/** The sandbox line an engine from before Core 0.2.154 prints on a host that refuses a nested /proc. */
export const sandboxProcRefused = (lines: string[]) => lines.some(line => /bwrap: Can't mount proc on \/newroot\/proc/.test(line));
/** Sandbox mounts a newer engine probes and falls back from (see sandboxFeatures in executor.mjs). */
const SANDBOX_MOUNT_REFUSED = /bwrap: Can't mount (?:proc on \/newroot\/proc|(?:devpts|tmpfs|mqueue) on \/newroot\/dev|tmpfs on \/newroot\/tmp)/;
/** Codes an engine reports when it is older than the coordinator it talks to. */
const OUTDATED_ENGINE_CODE = /(?:^|_)(?:unsupported_build_runtime|invalid_pages_upload_grant|artifact_format_unsupported|build_protocol_unsupported|build_engine_update_required)$/;

/**
 * Failures a current engine is known to fix. Only these may trigger an
 * automatic engine update and one retry of the same frozen build; a content,
 * validation or capacity failure never does.
 */
export function engineUpdateFixes(code: string | null | undefined, diagnostic?: BuildDiagnostic | null): boolean {
  if (!code) return false;
  if (OUTDATED_ENGINE_CODE.test(code)) return true;
  // Engines up to Core 0.3.130 refused the publication marker of a site with about 2,000 or more pages after
  // uploading it, and named no file. A current engine reads it and names any file it refuses.
  if (code === 'artifact_unsafe_build_work_file' && !diagnostic?.cause && !diagnostic?.lines?.length) return true;
  return [diagnostic?.cause ?? '', ...(diagnostic?.lines ?? [])].some(line => SANDBOX_MOUNT_REFUSED.test(line));
}

export const engineUpdateRequiredMessage = (code: string) =>
  `Cloudflare's build hosts no longer let this build engine version start its sandbox. Update the build engine in Publishing → Builds (an organization admin approves it), then retry publishing. The live site is unchanged. (${code})`;

/**
 * The sentence a person reads when a build fails, from the reported code and
 * whatever the failed step printed.
 *
 * Reported codes are `<stage>_<reason>`, e.g. `media_build_process_exit_1`.
 * Every one of them used to read "Check the build log, then retry publishing",
 * which names neither the step nor the cause, and the build log is in an
 * account the reader usually cannot open. The step, the reason and the cause
 * line now travel together; the code stays at the end so a report can be
 * matched to its source.
 */

const STAGES: Record<string, string> = {
  extension_assets: 'preparing Extension assets',
  dependencies: 'installing the site’s build dependencies',
  verification: 'verifying the built files',
  rendering: 'rendering the static pages',
  artifact: 'uploading the built site',
  uploader: 'installing or checking the static uploader',
  sandbox: 'preparing the build sandbox',
  source: 'downloading the frozen site source',
  media: 'preparing images and files',
};

type Reason = { text: string; action?: string };
const HEAP_EXHAUSTED = /JavaScript heap out of memory|Reached heap limit|Publication validation ran out of memory/;
const REASONS: Array<[RegExp, (match: RegExpMatchArray) => Reason]> = [
  // Core refused the claim of an engine from before Core 0.3.134 for a source over 32 MiB or 10,000 files (source-size.ts); the cause says what to do.
  [/^build_engine_update_required$/, () => ({ text: 'this build engine is older than this source requires.', action: 'Update the build engine, then publish again.' })],
  [/^build_process_timeout$/, () => ({ text: 'the step did not finish within its time limit.' })],
  // The frozen renderer reports how Astro and the publication validation ended (TYPEROLL_BUILD_FAILURE).
  // A build engine with render checkpoints (Core 0.3.130 and later) retries such a render in portions automatically; this is what is left when it could not.
  [/^build_render_timeout$/, () => ({ text: 'rendering the pages did not finish within the time this build run had left.', action: 'The build log line TYPEROLL_BUILD_BUDGET shows the estimate and the limit. If the build engine is older than Core 0.3.130, update it in Publishing → Builds: a current engine renders large sites over several runs and retries a render that ran out of time in smaller portions by itself. Then publish again, or build on a local build agent, which has no provider time limit. The live site is unchanged.' })],
  [/^build_validation_timeout$/, () => ({ text: 'checking the built pages did not finish within the time this build run had left.', action: 'If the build engine is older than Core 0.3.130, update it in Publishing → Builds: a current engine renders large sites over several runs and retries in smaller portions by itself. Then publish again, or build on a local build agent, which has no provider time limit. The live site is unchanged.' })],
  [/^build_(?:render|validation)_killed$/, () => ({ text: 'the build machine stopped the renderer (SIGKILL), usually because it ran out of memory.', action: 'Retry publishing. If it fails again, reduce the largest pages or build on a local build agent. The live site is unchanged.' })],
  [/^build_(?:render|validation)_out_of_memory$|^build_out_of_memory$/, () => ({ text: 'the build process ran out of memory.', action: 'Retry publishing. If it fails again, report it with this code. The live site is unchanged.' })],
  [/^build_process_exit_(\d+)$/, match => ({ text: `the step exited with code ${match[1]}.` })],
  [/^build_process_exit_terminated$/, () => ({ text: 'the step was terminated before it finished.' })],
  [/^build_process_start_failed$/, () => ({ text: 'the step could not be started on the build machine.' })],
  [/^build_enospc$/, () => ({ text: 'the build machine ran out of disk space.', action: 'Reduce the published files or media, then retry publishing.' })],
  [/^build_enomem$/, () => ({ text: 'the build machine ran out of memory.', action: 'Reduce the size of the largest pages or images, then retry publishing.' })],
  [/^build_(?:err_)?module_not_found$/, () => ({ text: 'a module the build imports could not be found.' })],
  [/^build_err_dlopen_failed$/, () => ({ text: 'a native module, such as the image encoder, could not be loaded on the build machine.' })],
  [/^build_eacces$/, () => ({ text: 'the build was denied access to a file.' })],
  [/^build_enoent$/, () => ({ text: 'a file the build needs does not exist.' })],
  [/^build_err_system_error$/, () => ({ text: 'the build machine reported a system error.' })],
  [/^media_transfer_interrupted$/, () => ({ text: 'transfers to and from media storage kept failing.', action: 'Retry publishing. Prepared images are kept.' })],
  [/^build_lease_lost$/, () => ({ text: 'the build lost its connection to Typeroll.' })],
  [/^coordinator_(\d{3})$/, match => ({ text: `Typeroll’s build coordinator answered HTTP ${match[1]}.` })],
  [/^build_transfer_(?:failed|limit)$/, () => ({ text: 'a build input could not be downloaded.' })],
  // Build storage (R2) refused the finished artifact: a temporary storage outage, not the site's content.
  [/^artifact_upload_failed$/, () => ({ text: 'build storage did not accept the built site.', action: 'This is usually a temporary storage outage; the build is retried once automatically. Publish again in a few minutes; the live site is unchanged.' })],
  // A request the build engine made while handing over the built site did not answer in time.
  [/^transfer_timeout$/, () => ({ text: 'a request to Typeroll or to build storage did not answer in time.', action: 'This is usually temporary; the build is retried once automatically. Publish again in a few minutes; the live site is unchanged.' })],
  [/^static_output_size_limit$/, () => ({ text: 'the finished site exceeds the static output limit or contains a file larger than 25 MiB.', action: 'The provider log line TYPEROLL_OUTPUT_LIMIT names the limit, the totals and the largest files. Reduce those files, then retry publishing.' })],
  [/^(?:invalid_static_path|invalid_static_file|unsafe_build_output)$/, () => ({ text: 'the build produced a file that cannot be published.' })],
  // The diagnostic names the file and the rule (a link, a special file, a size limit). Without one, the engine predates Core 0.3.131.
  [/^unsafe_build_work_file$/, () => ({ text: 'the build engine refused a file in the build directory.' })],
  [/^publication_validation_failed$/, () => ({ text: 'the built pages failed publication validation.', action: 'Fix the reported pages, then publish again.' })],
  [/^publication_report_too_large$/, () => ({ text: 'the publication validation report was too large to return.', action: 'Fix the pages with the most validation errors, then publish again.' })],
  [/^(?:unsupported_build_runtime|invalid_pages_upload_grant|artifact_format_unsupported)$/, () => ({ text: 'the build engine is older than this version of Typeroll.', action: 'Update the build engine in Publishing → Builds, then retry publishing.' })],
  [/^(?:\w+_scope_mismatch|media_materialization_incomplete)$/, () => ({ text: 'the prepared media did not match the frozen publication.' })],
  [/^reserved_build_source$/, () => ({ text: 'the site source uses a path reserved for the build engine.' })],
  [/^build_result_missing$/, () => ({ text: 'the build engine stopped without reporting a result.' })],
  [/^build_timeout$/, () => ({ text: 'the build did not finish before its deadline.' })],
  [/^shared_runner_start_failed$/, () => ({ text: 'Cloudflare stopped every shared build runner started for this build before it could run.', action: 'Check the build project in Publishing → Builds, then retry publishing.' })],
  [/^shared_build_timeout$/, () => ({ text: 'the build could not start before its deadline.' })],
  [/^build_failed$/, () => ({ text: 'the step failed.' })],
];

export function splitFailureCode(code: string): { stage: string | null; reason: string } {
  for (const stage of Object.keys(STAGES)) if (code.startsWith(`${stage}_`)) return { stage, reason: code.slice(stage.length + 1) };
  return { stage: null, reason: code };
}

function withCause(message: string, diagnostic?: BuildDiagnostic | null) {
  if (!diagnostic?.cause) return message;
  return `${message} Cause: ${diagnostic.cause}${/[.!?]$/.test(diagnostic.cause) ? '' : '.'}`;
}

export function buildFailureMessage(code: string, diagnostic?: BuildDiagnostic | null): string {
  // Waiting for the provider is normal; only the queue cap (QUEUED_BUILD_LIMIT_MS, 6 hours) fails a step.
  // A retry that reaches it keeps the earlier attempt's diagnostic: report that cause.
  if (code === 'build_queue_timeout' && diagnostic?.cause)
    return withCause('An earlier attempt failed and its retry waited 6 hours without a build runner claiming it. This task can no longer run. Prepared images and the live site are unchanged. Resolve the cause, then retry publishing.', diagnostic) + ' (build_queue_timeout)';
  if (code === 'build_queue_timeout') return 'The build provider never started a runner for this queued step: no runner claimed it within 6 hours. This task can no longer run. Prepared images and the live site are unchanged. Check the build project in Publishing → Builds, then retry. No replacement build was started. (build_queue_timeout)';
  if (code === 'sandbox_integrity_failed')
    return withCause('The build sandbox downloaded from a pinned URL did not match its pinned checksum. This is not a transient failure and must not be retried: the bytes at that URL changed. Check the build log for the source and the checksum it served, and establish why before publishing anything.', diagnostic);
  if (code === 'sandbox_unavailable')
    return withCause('No source served the pinned build sandbox. The pinned artifact is not in question; its hosts are unreachable. Check the build log for which sources failed, then retry publishing when a host recovers.', diagnostic);
  // Engines from before Core 0.2.154 cannot build on Cloudflare hosts that refuse a nested /proc.
  if (sandboxProcRefused([diagnostic?.cause ?? '', ...(diagnostic?.lines ?? [])])) return engineUpdateRequiredMessage(code);
  if (code === 'build_connection_lost')
    return withCause('The build engine stopped reporting progress and this attempt can no longer finish. Check the build log, then retry publishing. No replacement build was started.', diagnostic);
  const { stage, reason } = splitFailureCode(code);
  // Node prints this and aborts (exit 134); the step's code alone says only "exit 134".
  if ([diagnostic?.cause ?? '', ...(diagnostic?.lines ?? [])].some(line => HEAP_EXHAUSTED.test(line))) {
    const where = stage ? `The build failed while ${STAGES[stage]}` : 'The build failed';
    return `${where}: the build process ran out of memory. Nothing was published and the live site is unchanged. Retry publishing: new publications check their pages one at a time in a separate process, which needs far less memory. If it fails again, report it with this code. (${code})`;
  }
  if (code === 'artifact_unsafe_build_work_file' && engineUpdateFixes(code, diagnostic))
    return `The build failed while uploading the built site: build engines before Core 0.3.131 refuse the publication marker of a site with about 2,000 or more pages after uploading it, the usual cause of this failure. Update the build engine in Publishing → Builds (an organization admin approves it), then retry publishing. The live site is unchanged. (${code})`;
  const known = REASONS.map(([pattern, describe]) => { const match = reason.match(pattern); return match && describe(match); }).find(Boolean);
  const action = known?.action ?? (diagnostic?.cause ? 'Resolve the cause, then retry publishing.' : 'Check the build log, then retry publishing.');
  if (!known && !stage) return `${withCause('The build engine reported a failed or cancelled attempt.', diagnostic)} ${action} (${code})`;
  const what = known?.text ?? 'the step failed.';
  const sentence = stage ? `The build failed while ${STAGES[stage]}: ${what}` : `The build failed: ${what}`;
  return `${withCause(sentence, diagnostic)} ${action} (${code})`;
}

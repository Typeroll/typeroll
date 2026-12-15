/**
 * The readable cause of a failed build step.
 *
 * Build steps fail by printing an error and exiting. The supervisor used to
 * keep that output only to match a handful of system codes, then reported
 * `media_build_process_exit_1` and nothing else, so the line naming the cause
 * ("Invalid media completion receipt") never reached the build log, the job or
 * the person publishing. This module runs on the build engine and in the
 * portal: the engine prints and reports a redacted tail, and the coordinator
 * redacts it again because an engine is not trusted to have done so.
 */

export const DIAGNOSTIC_LINES = 40;
export const DIAGNOSTIC_LINE_LENGTH = 400;
export const DIAGNOSTIC_CAUSE_LENGTH = 300;

// eslint-disable-next-line no-control-regex
const CONTROL = /\x1b\[[0-9;?]*[A-Za-z]|[\x00-\x08\x0b-\x1f\x7f]/g;

/** Remove anything credential-shaped. Hex digests and commit IDs stay: they are how a failure is traced. */
export function redactDiagnosticLine(line, secrets = []) {
  let text = String(line);
  for (const secret of secrets) if (secret.length >= 8) text = text.split(secret).join('[redacted]');
  return text
    .replace(CONTROL, '')
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/([?&](?:token|access_token|sig|signature|key|x-amz-[a-z-]+)=)[^&\s'"]+/gi, '$1[redacted]')
    .replace(/\b([A-Za-z0-9_]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|authorization|cookie)[A-Za-z0-9_]*)(["']?\s*[:=]\s*["']?)(?:(?:bearer|basic)\s+)?[^\s'",;]+/gi, '$1$2[redacted]')
    .replace(/\b(bearer|basic)\s+(?!\[redacted\])[^\s'"]+/gi, '$1 [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/(?<![A-Za-z0-9_+/=-])(?=[A-Za-z0-9_+/=-]*[A-Z])(?=[A-Za-z0-9_+/=-]*[a-z])(?=[A-Za-z0-9_+/=-]*\d)[A-Za-z0-9_+/=-]{32,}/g, '[redacted]')
    .slice(0, DIAGNOSTIC_LINE_LENGTH);
}

/** Every string inside a credential-bearing value, so its exact text can be removed from output. */
export function secretValues(value, found = new Set()) {
  if (typeof value === 'string') {
    if (value.length >= 8) found.add(value);
    if (/^[[{]/.test(value)) { try { secretValues(JSON.parse(value), found); } catch { /* Not JSON. */ } }
  } else if (value && typeof value === 'object') for (const item of Object.values(value)) secretValues(item, found);
  return found;
}

const STACK = /^\s+at\s|^\s*\^+\s*$|^Node\.js v\d/;
const THROWN = /^(?:Uncaught\s+)?(?:[A-Z][A-Za-z]*Error|Error|DOMException\s*\[[A-Za-z]+\])(?:\s*\[[A-Z0-9_]+\])?:\s*\S/;
const FAILURE = /\b(?:error|errors|failed|failure|fatal|exception|cannot|could not|not found|exit code [1-9])\b|\bERR!/i;
const GENERIC = /^(?:build failed|failed: build command exited with code|error: exit code|npm err! a complete log|npm error a complete log|exit status \d+|TYPEROLL_BUILD_FAILED\b)/i;

/**
 * The line that names the cause: what a step threw, then a specific failure
 * line, then any failure line. A `TYPEROLL_BUILD_CAUSE` line written by the
 * supervisor wins, so a provider log names the same cause as the job.
 */
export function diagnosticCause(lines) {
  const text = lines.map(line => String(line).trim()).filter(Boolean);
  const marked = text.filter(line => line.startsWith('TYPEROLL_BUILD_CAUSE ')).at(-1);
  if (marked) return marked.slice('TYPEROLL_BUILD_CAUSE '.length).slice(0, DIAGNOSTIC_CAUSE_LENGTH);
  const content = text.filter(line => !STACK.test(line));
  const thrown = content.filter(line => THROWN.test(line)).at(-1);
  const failures = content.filter(line => FAILURE.test(line));
  const pick = thrown ?? failures.filter(line => !GENERIC.test(line)).at(-1) ?? failures.at(-1);
  const media = text.filter(line => line.startsWith('TYPEROLL_MEDIA_FAILURE ')).at(-1);
  return pick ? (pick + (media && media !== pick ? ' · ' + media.slice('TYPEROLL_MEDIA_FAILURE '.length) : '')).slice(0, DIAGNOSTIC_CAUSE_LENGTH) : null;
}

/** A bounded, redacted account of a failed step: its cause and the last lines it printed. */
export function buildDiagnostic(output, secrets = []) {
  const lines = String(output ?? '').split(/\r?\n/).map(line => redactDiagnosticLine(line.trimEnd(), secrets)).filter(line => line.trim());
  const tail = lines.slice(-DIAGNOSTIC_LINES);
  return { cause: diagnosticCause(lines), lines: tail };
}

/** Accept a diagnostic from a build engine only in its bounded shape, redacted again. */
export function normalizeDiagnostic(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.lines)) return undefined;
  const lines = value.lines.filter(line => typeof line === 'string').slice(-DIAGNOSTIC_LINES).map(line => redactDiagnosticLine(line)).filter(line => line.trim());
  const cause = typeof value.cause === 'string' && value.cause.trim() ? redactDiagnosticLine(value.cause.trim()).slice(0, DIAGNOSTIC_CAUSE_LENGTH) : diagnosticCause(lines);
  return cause || lines.length ? { cause: cause || null, lines } : undefined;
}

/**
 * A refused build file that says which file and which rule. The message stays
 * the bare code, which is matched; `detail` names the path relative to the
 * build's work or output directory (never an absolute or host path) and the
 * rule, and becomes the failure's diagnostic.
 * @param {string} code @param {string} relative @param {string} rule
 */
export function unsafeFileError(code, relative, rule) {
  const name = String(relative ?? '').slice(0, 200);
  return Object.assign(Error(code), { detail: `${code === 'unsafe_build_work_file' ? 'Unsafe build work file' : 'Unsafe build output file'} ${JSON.stringify(name)}: ${rule}` });
}

/**
 * Which rule a file breaks, or null when it is a single-link regular file within the limit.
 * @param {{ isSymbolicLink(): boolean, isFile(): boolean, isDirectory(): boolean, isFIFO?(): boolean, isSocket?(): boolean, nlink: number, size: number }} stat
 * @param {number} [limit]
 */
export function fileRule(stat, limit = Infinity) {
  if (stat.isSymbolicLink()) return 'it is a symbolic link';
  if (stat.isDirectory()) return 'it is a directory, not a regular file';
  if (!stat.isFile()) return `it is not a regular file (${stat.isFIFO?.() ? 'a FIFO' : stat.isSocket?.() ? 'a socket' : 'a device or other special file'})`;
  if (stat.nlink !== 1) return `it is a hard link (${stat.nlink} links)`;
  if (stat.size > limit) return `it is ${stat.size} bytes, over the ${limit}-byte limit`;
  return null;
}

/** Older installed engines sanitize DOMException timeouts to build_failed.
 * Recover that specific transient cause without retrying arbitrary failures,
 * cancelled operations, integrity errors or a different build stage. The queue
 * still enforces attempt/deadline limits and the original publication identity.
 */
const TIMED_OUT = /^TimeoutError: (?:The operation was aborted due to timeout|The operation timed out)\.?$/;
export function mediaFailureCode(stage, code, diagnostic) {
  if (stage === 'media' && ['build_failed', 'shared_build_failed', 'build_process_exit_1'].includes(code) &&
      TIMED_OUT.test(diagnostic?.cause ?? '')) return 'media_transfer_interrupted';
  return code;
}

/**
 * The same recovery for the artifact stage. Every request the supervisor
 * itself makes there (to the coordinator, 30 s; to build storage, 120 s) is a
 * transfer with a time limit, and a timed-out one was reported as
 * `artifact_build_failed` "the step failed" (moveria-fr, 2026-11-11: the
 * coordinator took longer than 30 s to answer, and the same frozen build
 * succeeded minutes later). The Wrangler upload runs as a step and times out
 * as build_process_timeout instead, which this does not touch.
 */
export function transientFailureCode(stage, code, diagnostic) {
  if (stage === 'artifact' && code === 'build_failed' && TIMED_OUT.test(diagnostic?.cause ?? '')) return 'transfer_timeout';
  return mediaFailureCode(stage, code, diagnostic);
}

/**
 * How the renderer ended, for engines from before Core 0.3.130 that report a
 * renderer failure only as `build_process_exit_<n>`. Frozen renderers print
 * `TYPEROLL_BUILD_FAILURE {step, outcome, ...}` (and the executor of a
 * current engine reads it, stepFailureCode); the coordinator reads the same
 * line from the step's diagnostic, so a render that ran out of time on an
 * older engine is reported as `build_render_timeout` with its advice instead
 * of "exited with code 1".
 */
export function rendererFailureCode(stage, code, diagnostic) {
  if (stage !== 'rendering' || !/^build_process_exit_\d+$/.test(code)) return code;
  const marker = [diagnostic?.cause ?? '', ...(diagnostic?.lines ?? [])].map(line => String(line).match(/TYPEROLL_BUILD_FAILURE (\{[^\n]*\})/)?.[1]).filter(Boolean).at(-1);
  if (!marker) return code;
  try {
    const failure = JSON.parse(marker);
    const step = failure?.step === 'validation' ? 'validation' : 'render';
    if (['timeout', 'out_of_memory', 'killed'].includes(failure?.outcome)) return `build_${step}_${failure.outcome}`;
  } catch { /* A cut-off line names nothing. */ }
  return code;
}

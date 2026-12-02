/** Stage order of a publication build, as the executor names them, with each one's share of the bar. */
export const STAGES = [
  ['source', 0.03], ['dependencies', 0.2], ['sandbox', 0.04], ['media', 0.25], ['extension_assets', 0.05], ['rendering', 0.28], ['artifact', 0.15],
];
const START = new Map(); let total = 0;
for (const [name, share] of STAGES) { START.set(name, total); total += share; }

/** Overall progress (0..1) of a build in `stage`, `within` of the way through that stage. */
export function overallProgress(kind, stage, within = 0) {
  const part = Number.isFinite(within) ? Math.max(0, Math.min(1, within)) : 0;
  if (kind === 'static_verification' || stage === 'verification') return part;
  if (!START.has(stage)) return 0;
  const share = STAGES.find(([name]) => name === stage)[1];
  return Math.round((START.get(stage) + share * part) * 1000) / 1000;
}

/**
 * Read one line the executor printed. TYPEROLL_STAGE is the agent's own
 * progress line; the others are the executor's existing build log markers.
 * @returns {{ type: 'stage', stage: string, progress?: number } | { type: 'result', result: object } | { type: 'failed', code: string } | { type: 'log', text: string }}
 */
export function parseExecutorLine(line) {
  const match = /^(TYPEROLL_[A-Z_]+) ?(.*)$/.exec(line);
  if (match?.[1] === 'TYPEROLL_STAGE') {
    try {
      const value = JSON.parse(match[2]);
      if (typeof value?.stage === 'string' && /^[a-z_]{1,40}$/.test(value.stage))
        return Number.isFinite(value.progress) ? { type: 'stage', stage: value.stage, progress: Math.max(0, Math.min(1, value.progress)) } : { type: 'stage', stage: value.stage };
    } catch { /* Shown as a log line. */ }
  }
  if (match?.[1] === 'TYPEROLL_BUILD_RESULT') { try { return { type: 'result', result: JSON.parse(match[2]) }; } catch { /* Shown as a log line. */ } }
  if (match?.[1] === 'TYPEROLL_BUILD_FAILED') return { type: 'failed', code: /^[a-z0-9_]{1,120}$/.test(match[2]) ? match[2] : 'build_failed' };
  return { type: 'log', text: line };
}

/** The last lines a build printed, with the values it must never show removed. */
export class LogTail {
  constructor(limit = 200, secrets = []) { this.limit = limit; this.lines = []; this.secrets = secrets.filter(value => typeof value === 'string' && value.length >= 8); }
  push(line) {
    let text = String(line).slice(0, 2000);
    for (const secret of this.secrets) text = text.split(secret).join('[redacted]');
    this.lines.push(text);
    if (this.lines.length > this.limit) this.lines.splice(0, this.lines.length - this.limit);
  }
  tail(count = 40) { return this.lines.slice(-count); }
}

/** Every string in a credential-bearing value (job token, media grants), for LogTail. */
export function secretStrings(value, found = []) {
  if (typeof value === 'string') { if (value.length >= 8) found.push(value); }
  else if (value && typeof value === 'object') for (const item of Object.values(value)) secretStrings(item, found);
  return found;
}

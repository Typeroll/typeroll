#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Temporary, owner-approved advisory exceptions, keyed by advisory URL:
//   [url, { expires: 'YYYY-MM-DD', rationale, package?, allowHighSeverity?, lockFingerprint? }]
// High severity additionally needs `package`, `allowHighSeverity` and the exact
// `lockFingerprint`. Add an entry only when no fixed version can be used.
export const APPROVED_ADVISORIES = new Map();

/** Ignore only local release versions, never dependency versions or integrity. */
export function dependencyFingerprint(lock) {
  const normalized = structuredClone(lock);
  delete normalized.version;
  for (const [name, pkg] of Object.entries(normalized.packages ?? {})) {
    if (name === '' || /^packages\/[^/]+$/.test(name)) delete pkg.version;
  }
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

const BLOCKING_SEVERITIES = new Set(['high', 'critical']);

function approvalFor(advisory, now, approvals, severity, fingerprint) {
  const approval = approvals.get(advisory.url);
  if (!approval) return { approved: false, reason: `unapproved advisory ${advisory.url ?? advisory.source ?? 'unknown'}` };

  if (BLOCKING_SEVERITIES.has(severity) && (severity !== 'high' || !approval.allowHighSeverity || approval.package !== advisory.name || !approval.lockFingerprint))
    return { approved: false, reason: `${severity} severity is not explicitly approved for this dependency` };
  if (approval.lockFingerprint && approval.lockFingerprint !== fingerprint)
    return { approved: false, reason: 'approved production dependency graph changed; review the exception again' };

  const expiresAt = new Date(`${approval.expires}T00:00:00Z`);
  if (Number.isNaN(expiresAt.valueOf())) return { approved: false, reason: `invalid approval expiry ${approval.expires}` };
  if (now >= expiresAt) return { approved: false, reason: `approval expired ${approval.expires}` };

  return { approved: true, approval };
}

const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'];
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reasons the report itself cannot be trusted to list every advisory. */
export function reportFailures(audit) {
  if (!isObject(audit)) return ['npm audit returned no report object'];
  const failures = [];
  if (audit.auditReportVersion !== 2) failures.push(`unsupported npm audit report version ${audit.auditReportVersion ?? 'missing'}`);
  if (!isObject(audit.vulnerabilities)) failures.push('npm audit report has no vulnerabilities object');
  const totals = audit.metadata?.vulnerabilities;
  if (!isObject(totals)) failures.push('npm audit report has no vulnerability totals');
  if (failures.length) return failures;
  const counts = [...SEVERITIES, 'total'].map(key => totals[key] ?? 0);
  if (!counts.every(count => Number.isInteger(count) && count >= 0)) return ['npm audit report has invalid vulnerability totals'];
  // Totals that the listed entries do not explain mean the report is incomplete.
  const entries = Object.values(audit.vulnerabilities);
  const reported = Math.max(totals.total ?? 0, SEVERITIES.reduce((sum, severity) => sum + (totals[severity] ?? 0), 0));
  if (reported > entries.length) failures.push(`npm audit reports ${reported} vulnerable packages but lists ${entries.length}`);
  for (const severity of SEVERITIES) {
    const listed = entries.filter(entry => entry?.severity === severity).length;
    if ((totals[severity] ?? 0) > listed) failures.push(`npm audit reports ${totals[severity]} ${severity} vulnerabilities but lists ${listed}`);
  }
  return failures;
}

export function evaluateAudit(audit, options = {}) {
  const now = options.now ?? new Date();
  const approvals = options.approvals ?? APPROVED_ADVISORIES;
  const fingerprint = dependencyFingerprint(options.lock ?? JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')));
  const invalid = reportFailures(audit);
  if (invalid.length) return { ok: false, failures: invalid, approvedPackages: [], metadata: audit?.metadata?.vulnerabilities ?? {} };
  const vulnerabilities = audit.vulnerabilities;
  function evaluatePackage(name) {
    // npm audit can contain peer-dependency cycles (vitest/coverage). Inspect
    // every reachable concrete advisory once per root; a cycle is not itself
    // an advisory, and a cycle without any explained leaf still fails closed.
    const visited = new Set();
    const reasons = [];
    const advisories = [];
    function visit(current) {
      if (visited.has(current)) return;
      visited.add(current);
      const vulnerability = vulnerabilities[current];
      if (!vulnerability) { reasons.push(`missing vulnerability detail for ${current}`); return; }
      if (vulnerability.severity === 'critical') reasons.push(`${current} has critical severity`);
      if ((vulnerability.via ?? []).length === 0) reasons.push(`${current}: vulnerability has no advisory chain`);
      for (const via of vulnerability.via ?? []) {
        if (typeof via === 'string') { visit(via); continue; }
        const result = approvalFor(via, now, approvals, via.severity ?? vulnerability.severity, fingerprint);
        if (!result.approved) reasons.push(`${current}: ${result.reason}`);
        else advisories.push(via.url);
      }
    }
    visit(name);
    if (!advisories.length && !reasons.length) reasons.push(`unresolved vulnerability cycle at ${name}`);
    return { approved: reasons.length === 0, reasons: [...new Set(reasons)], advisories: [...new Set(advisories)] };
  }

  const failures = [];
  const approvedPackages = [];
  for (const name of Object.keys(vulnerabilities).sort()) {
    const result = evaluatePackage(name);
    if (result.approved) approvedPackages.push(name);
    else failures.push(...result.reasons);
  }

  return {
    ok: failures.length === 0,
    failures: [...new Set(failures)],
    approvedPackages,
    metadata: audit?.metadata?.vulnerabilities ?? {},
  };
}

// Workspaces whose dependencies ship in the Core Worker bundle, the MCP package or
// published sites. The documentation site is a build-time tool: its own
// dependencies are audited and reported, but do not block a release.
export const SHIPPED_WORKSPACES = ['@typeroll/portal', '@typeroll/shared', '@typeroll/mcp-server', '@typeroll/site-template'];
// The build agent's npm dependencies are Electron and electron-builder, used to
// package the desktop app; none of their packages ship inside it.
export const BUILD_ONLY_WORKSPACES = ['@typeroll/docs-site', '@typeroll/build-agent'];

export function auditArguments(workspaces, { includeRoot }) {
  return ['audit', '--json', ...(includeRoot ? ['--include-workspace-root'] : []), ...workspaces.map((name) => `--workspace=${name}`)];
}

function readAudit(args) {
  const result = spawnSync('npm', args, { encoding: 'utf8' });
  if (!result.stdout) {
    console.error(result.stderr || 'npm audit returned no JSON output');
    process.exit(1);
  }

  let audit;
  try {
    audit = JSON.parse(result.stdout);
  } catch (error) {
    console.error(`Could not parse npm audit output: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }

  if (audit.error) {
    console.error(audit.error.summary ?? audit.error.message ?? 'npm audit failed');
    process.exit(1);
  }
  return audit;
}

function run() {
  const evaluation = evaluateAudit(readAudit(auditArguments(SHIPPED_WORKSPACES, { includeRoot: true })));
  const buildOnly = evaluateAudit(readAudit(auditArguments(BUILD_ONLY_WORKSPACES, { includeRoot: false })));
  if (!buildOnly.ok) {
    console.warn(`Build-only dependencies (${BUILD_ONLY_WORKSPACES.join(', ')}) have advisories; they do not ship and do not block a release:`);
    for (const failure of buildOnly.failures) console.warn(`- ${failure}`);
  }

  if (!evaluation.ok) {
    console.error('Dependency security audit failed:');
    for (const failure of evaluation.failures) console.error(`- ${failure}`);
    process.exit(1);
  }

  const count = evaluation.approvedPackages.length;
  if (count > 0) {
    console.log(`Dependency security audit passed with ${count} package entries covered by temporary advisory approvals.`);
  } else {
    console.log('Dependency security audit passed with no known advisories.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run();

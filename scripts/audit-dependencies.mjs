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
// Workspaces audited in full but blocking only on what they ship (SHIPPED_APP_PACKAGES);
// their build tools are reported like the documentation site's.
export const BUILD_ONLY_WORKSPACES = ['@typeroll/docs-site', '@typeroll/build-agent'];
/**
 * What the desktop build agent ships: its production dependency tree
 * (electron-updater and everything it requires, packed into the app) and the
 * Electron runtime itself, a devDependency only because electron-builder
 * requires it there. electron-builder, @electron/fuses, vite and Electron's
 * own download helpers run only when the app is built.
 */
export const SHIPPED_APP_PACKAGES = { '@typeroll/build-agent': { path: 'packages/build-agent', runtime: ['electron'] } };

/** Where npm installed `name` for the package at `from` (lockfile v3 paths): the nearest node_modules up the tree. */
export function resolveLockPath(lock, from, name) {
  const packages = lock.packages ?? {};
  for (let base = from; ; base = base.includes('/node_modules/') ? base.slice(0, base.lastIndexOf('/node_modules/')) : '') {
    const candidate = `${base ? `${base}/` : ''}node_modules/${name}`;
    if (packages[candidate]) return candidate;
    if (!base) return null;
  }
}

/** Lockfile paths of a workspace's production dependency closure plus the named runtime packages (not their dependencies). */
export function shippedLockPaths(lock, { path: workspace, runtime = [] }) {
  const packages = lock.packages ?? {}, root = packages[workspace];
  if (!root) throw Error(`${workspace} is not in package-lock.json`);
  const found = new Set(), pending = [];
  const add = (from, name, optional = false) => {
    const resolved = resolveLockPath(lock, from, name);
    if (!resolved) { if (optional) return; throw Error(`${name} (required by ${from || 'the root'}) is not in package-lock.json`); }
    if (!found.has(resolved)) { found.add(resolved); pending.push(resolved); }
  };
  for (const name of Object.keys(root.dependencies ?? {})) add(workspace, name);
  while (pending.length) {
    const current = pending.pop(), entry = packages[current];
    for (const name of Object.keys(entry.dependencies ?? {})) add(current, name);
    for (const name of Object.keys(entry.optionalDependencies ?? {})) add(current, name, true);
    for (const name of Object.keys(entry.peerDependencies ?? {})) if (!entry.peerDependenciesMeta?.[name]?.optional) add(current, name, true);
  }
  for (const name of runtime) {
    const resolved = resolveLockPath(lock, workspace, name);
    if (!resolved) throw Error(`${name} is not in package-lock.json`);
    found.add(resolved);
  }
  return found;
}

/**
 * The part of an npm audit report that concerns shipped packages: entries
 * installed at a shipped lockfile path (by `nodes`; by name when npm gives no
 * nodes, which fails closed), and every entry their advisory chains name, with
 * totals recounted so reportFailures still checks the report is complete.
 */
export function shippedAudit(audit, paths) {
  if (!isObject(audit?.vulnerabilities)) return audit;
  const names = new Set([...paths].map(item => item.slice(item.lastIndexOf('node_modules/') + 'node_modules/'.length)));
  const kept = new Set(), queue = [];
  for (const [name, entry] of Object.entries(audit.vulnerabilities)) {
    const nodes = Array.isArray(entry?.nodes) ? entry.nodes : null;
    if (nodes ? nodes.some(node => paths.has(node)) : names.has(name)) { kept.add(name); queue.push(name); }
  }
  while (queue.length) for (const via of audit.vulnerabilities[queue.pop()]?.via ?? []) if (typeof via === 'string' && !kept.has(via)) { kept.add(via); queue.push(via); }
  const vulnerabilities = Object.fromEntries([...kept].filter(name => audit.vulnerabilities[name]).map(name => [name, audit.vulnerabilities[name]]));
  const totals = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
  for (const entry of Object.values(vulnerabilities)) { if (entry?.severity in totals) totals[entry.severity] += 1; totals.total += 1; }
  return { ...audit, vulnerabilities, metadata: { ...audit.metadata, vulnerabilities: totals } };
}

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
  const buildOnlyAudit = readAudit(auditArguments(BUILD_ONLY_WORKSPACES, { includeRoot: false }));
  const buildOnly = evaluateAudit(buildOnlyAudit);
  if (!buildOnly.ok) {
    console.warn(`Build-time dependencies (${BUILD_ONLY_WORKSPACES.join(', ')}) have advisories; they do not ship and do not block a release:`);
    for (const failure of buildOnly.failures) console.warn(`- ${failure}`);
  }
  // What the desktop app ships blocks a release like the Core workspaces do.
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const shippedApp = Object.entries(SHIPPED_APP_PACKAGES).map(([name, spec]) => [name, evaluateAudit(shippedAudit(buildOnlyAudit, shippedLockPaths(lock, spec)), { lock })]);
  const failures = [...evaluation.failures, ...shippedApp.flatMap(([name, result]) => result.failures.map(failure => `${name} (shipped): ${failure}`))];

  if (failures.length) {
    console.error('Dependency security audit failed:');
    for (const failure of failures) console.error(`- ${failure}`);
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

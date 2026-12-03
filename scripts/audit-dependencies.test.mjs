import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { APPROVED_ADVISORIES, BUILD_ONLY_WORKSPACES, SHIPPED_APP_PACKAGES, SHIPPED_WORKSPACES, auditArguments, dependencyFingerprint, evaluateAudit, shippedAudit, shippedLockPaths } from './audit-dependencies.mjs';

const approvedUrl = 'https://example.test/approved';
const approvals = new Map([[approvedUrl, { expires: '2027-01-01', rationale: 'Test-only approval.' }]]);
const now = new Date('2026-09-01T00:00:00Z');

// An npm audit v2 report whose totals count every listed package by severity.
function auditWith(vulnerabilities) {
  const totals = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
  for (const { severity } of Object.values(vulnerabilities)) { totals[severity] += 1; totals.total += 1; }
  return { auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: totals } };
}

test('accepts an approved advisory and its transitive package chain', () => {
  const result = evaluateAudit(
    auditWith({
      parent: { severity: 'moderate', via: ['leaf'] },
      leaf: { severity: 'moderate', via: [{ url: approvedUrl }] },
    }),
    { approvals, now },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.approvedPackages, ['leaf', 'parent']);
});

test('rejects an advisory that is not explicitly approved', () => {
  const result = evaluateAudit(
    auditWith({ leaf: { severity: 'moderate', via: [{ url: 'https://example.test/new' }] } }),
    { approvals, now },
  );

  assert.equal(result.ok, false);
  assert.match(result.failures[0], /unapproved advisory/);
});

test('rejects high severity even when the advisory is approved', () => {
  const result = evaluateAudit(
    auditWith({ leaf: { severity: 'high', via: [{ url: approvedUrl }] } }),
    { approvals, now },
  );

  assert.equal(result.ok, false);
  assert.match(result.failures[0], /high severity/);
});

test('rejects an expired approval', () => {
  const expired = new Map([[approvedUrl, { expires: '2026-09-01', rationale: 'Expired test approval.' }]]);
  const result = evaluateAudit(
    auditWith({ leaf: { severity: 'moderate', via: [{ url: approvedUrl }] } }),
    { approvals: expired, now },
  );

  assert.equal(result.ok, false);
  assert.match(result.failures[0], /approval expired/);
});

test('blocks on every shipped workspace and reports the documentation build separately', () => {
  const packages = new URL('../packages/', import.meta.url);
  // npm workspaces are the `packages/*` directories with a package.json; local
  // tool caches such as packages/node_modules are not workspaces.
  const names = readdirSync(packages).filter((dir) => existsSync(new URL(`${dir}/package.json`, packages)))
    .map((dir) => JSON.parse(readFileSync(new URL(`${dir}/package.json`, packages), 'utf8')).name);
  assert.deepEqual([...SHIPPED_WORKSPACES, ...BUILD_ONLY_WORKSPACES].sort(), names.sort());
  assert.deepEqual(auditArguments(SHIPPED_WORKSPACES, { includeRoot: true }).slice(0, 3), ['audit', '--json', '--include-workspace-root']);
  assert.ok(!auditArguments(BUILD_ONLY_WORKSPACES, { includeRoot: false }).includes('--include-workspace-root'));
});

test('accepts a high-severity approval only for its package on the exact dependency graph', () => {
  const lock = { version: '1', packages: { '': { version: '1' }, 'node_modules/example': { version: '1.0.0', integrity: 'original' } } };
  const url = 'https://example.test/high';
  const approvals = new Map([[url, { expires: '2026-12-01', package: 'example', allowHighSeverity: true, lockFingerprint: dependencyFingerprint(lock) }]]);
  const leaf = { severity: 'high', via: [{ url, name: 'example', severity: 'high' }] };
  const audit = auditWith({ parent: { severity: 'high', via: ['example'] }, example: leaf });
  assert.equal(evaluateAudit(audit, { approvals, now, lock }).ok, true);
  const changed = structuredClone(lock);
  changed.packages['node_modules/example'].integrity = 'different';
  assert.equal(evaluateAudit(audit, { approvals, now, lock: changed }).ok, false);
  assert.equal(evaluateAudit(audit, { approvals, now: new Date('2026-12-01'), lock }).ok, false);
  assert.equal(evaluateAudit(auditWith({ example: { ...leaf, severity: 'critical' } }), { approvals, now, lock }).ok, false);
  assert.equal(evaluateAudit(auditWith({ example: { ...leaf, via: [...leaf.via, { url: 'https://example.test/new', severity: 'high' }] } }), { approvals, now, lock }).ok, false);
  assert.equal(evaluateAudit(auditWith({ other: { ...leaf, via: [{ url, name: 'other', severity: 'high' }] } }), { approvals, now, lock }).ok, false);
  const releaseOnly = structuredClone(lock); releaseOnly.version = '2'; releaseOnly.packages[''].version = '2';
  assert.equal(evaluateAudit(audit, { approvals, now, lock: releaseOnly }).ok, true);
});

test('every configured approval names one advisory with a rationale and an expiry date', () => {
  for (const [url, approval] of APPROVED_ADVISORIES) {
    assert.match(url, /^https:\/\/github\.com\/advisories\/GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/, url);
    assert.match(approval.expires, /^\d{4}-\d{2}-\d{2}$/, url);
    assert.ok(!Number.isNaN(new Date(`${approval.expires}T00:00:00Z`).valueOf()), url);
    assert.ok(approval.rationale?.trim(), url);
  }
});

test('an empty npm audit v2 report passes', () => {
  const result = evaluateAudit(auditWith({}), { approvals: new Map(), now });
  assert.equal(result.ok, true);
  assert.deepEqual(result.approvedPackages, []);
});

test('reports that cannot be trusted to list every advisory fail closed', () => {
  const clean = auditWith({});
  const cases = {
    'no report': null,
    'array report': [],
    'missing report version': { ...clean, auditReportVersion: undefined },
    'legacy report version': { ...clean, auditReportVersion: 1 },
    'missing vulnerabilities': { ...clean, vulnerabilities: undefined },
    'null vulnerabilities': { ...clean, vulnerabilities: null },
    'array vulnerabilities': { ...clean, vulnerabilities: [] },
    'missing totals': { ...clean, metadata: {} },
    'invalid totals': { ...clean, metadata: { vulnerabilities: { high: -1, total: 0 } } },
    'unexplained total': { ...clean, metadata: { vulnerabilities: { ...clean.metadata.vulnerabilities, total: 1 } } },
    'unexplained high count': { ...clean, metadata: { vulnerabilities: { ...clean.metadata.vulnerabilities, high: 1 } } },
  };
  for (const [name, audit] of Object.entries(cases)) {
    const result = evaluateAudit(audit, { approvals, now, lock: {} });
    assert.equal(result.ok, false, name);
    assert.ok(result.failures.length > 0, name);
  }
  // A listed entry must explain each severity count, not just the total.
  const mismatched = auditWith({ leaf: { severity: 'moderate', via: [{ url: approvedUrl }] } });
  mismatched.metadata.vulnerabilities = { ...mismatched.metadata.vulnerabilities, moderate: 0, critical: 1 };
  assert.match(evaluateAudit(mismatched, { approvals, now, lock: {} }).failures.join('\n'), /1 critical vulnerabilities but lists 0/);
});

test('peer cycles require an approved concrete advisory and retain other failures', () => {
  const graph = {
    first: { severity: 'moderate', via: ['second'] },
    second: { severity: 'moderate', via: ['first', 'leaf'] },
    leaf: { severity: 'moderate', via: [{ url: approvedUrl }] },
  };
  assert.equal(evaluateAudit(auditWith(graph), { approvals, now }).ok, true);
  assert.equal(evaluateAudit(auditWith({ first: { severity: 'moderate', via: ['first'] } }), { approvals, now }).ok, false);
  assert.equal(evaluateAudit(auditWith({ ...graph, leaf: { severity: 'moderate', via: [{ url: 'https://example.test/unapproved' }] } }), { approvals, now }).ok, false);
});

test('the desktop app\'s shipped packages are its runtime tree and Electron, not its build tools', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const paths = shippedLockPaths(lock, SHIPPED_APP_PACKAGES['@typeroll/build-agent']);
  for (const shipped of ['node_modules/electron', 'node_modules/electron-updater', 'node_modules/builder-util-runtime']) assert.ok(paths.has(shipped), shipped);
  for (const tool of ['node_modules/electron-builder', 'node_modules/@electron/fuses', 'node_modules/vite', 'node_modules/@electron/get', 'node_modules/app-builder-lib']) assert.ok(!paths.has(tool), tool);
  // A nested copy is resolved where npm installed it for its dependent.
  const nested = { packages: { 'packages/app': { dependencies: { a: '1' } }, 'node_modules/a': { dependencies: { b: '1' } }, 'node_modules/a/node_modules/b': {}, 'node_modules/b': {} } };
  assert.deepEqual([...shippedLockPaths(nested, { path: 'packages/app' })].sort(), ['node_modules/a', 'node_modules/a/node_modules/b']);
});

test('an advisory in a shipped app package blocks; one only in its build tools does not', () => {
  const paths = new Set(['node_modules/electron-updater', 'node_modules/electron-updater/node_modules/semver', 'node_modules/electron']);
  const report = auditWith({
    'electron-updater': { severity: 'moderate', via: ['semver'], nodes: ['node_modules/electron-updater'] },
    semver: { severity: 'moderate', via: [{ url: 'https://example.test/semver' }], nodes: ['node_modules/electron-updater/node_modules/semver', 'node_modules/semver'] },
    tar: { severity: 'high', via: [{ url: 'https://example.test/tar' }], nodes: ['node_modules/tar'] },
    minimatch: { severity: 'moderate', via: [{ url: 'https://example.test/minimatch' }], nodes: ['node_modules/minimatch'] },
  });
  const shipped = shippedAudit(report, paths);
  assert.deepEqual(Object.keys(shipped.vulnerabilities).sort(), ['electron-updater', 'semver']);
  assert.equal(shipped.metadata.vulnerabilities.total, 2);
  const result = evaluateAudit(shipped, { approvals: new Map(), now, lock: { packages: {} } });
  assert.equal(result.ok, false);
  assert.ok(result.failures.every(failure => !/tar|minimatch/.test(failure)));
  assert.equal(evaluateAudit(shippedAudit(auditWith({ tar: report.vulnerabilities.tar }), paths), { approvals: new Map(), now, lock: { packages: {} } }).ok, true);
  // An entry without nodes is matched by name, failing closed.
  const unnamed = shippedAudit(auditWith({ electron: { severity: 'low', via: [{ url: 'https://example.test/electron' }] } }), paths);
  assert.deepEqual(Object.keys(unnamed.vulnerabilities), ['electron']);
});

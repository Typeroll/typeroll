#!/usr/bin/env node
// Qualify the site DNS service layer (packages/portal/src/lib/publishing/
// site-dns) against real Cloudflare zones: record types, versions,
// protection, duplicates, CNAME exclusivity, Cloudflare's own refusal codes,
// the quota endpoint and a record id from another zone.
//
//   CLOUDFLARE_API_TOKEN=… node scripts/qualify-site-dns.mjs --zone a.example --zone b.example
//
// Guards, so it can only touch what it creates:
//   - every zone named must be active, full and hold no records except ones
//     named `_access-test*` (left over from an earlier run); otherwise it stops
//     before any change;
//   - every non-GET request goes through a guard that allows only the named
//     zones' dns_records routes, only record names starting with
//     `_access-test`, and deletes only of records named that way;
//   - every `_access-test*` record is deleted at the end, and the zone is
//     checked to be empty again.
// The token is read from the environment and never printed.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD_NAME = /^_access-test[a-z0-9-]*(?:\.|$)/;

function zonesFromArgs(argv) {
  const zones = [];
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--zone' && argv[index + 1]) zones.push(argv[++index].toLowerCase());
    else throw new Error(`Unknown argument ${argv[index]}. Use --zone <name> (one or two).`);
  }
  if (zones.length < 1 || zones.length > 2) throw new Error('Name one or two zones with --zone.');
  return zones;
}

async function loadService() {
  const dir = mkdtempSync(path.join(tmpdir(), 'qualify-site-dns-'));
  const entry = path.join(dir, 'entry.ts');
  const lib = path.join(root, 'packages/portal/src/lib/publishing');
  writeFileSync(entry, [
    `export * from ${JSON.stringify(path.join(lib, 'site-dns/zone-records.ts'))};`,
    `export { recordVersion } from ${JSON.stringify(path.join(lib, 'site-dns/rules.ts'))};`,
    `export { SiteDnsError, mapCloudflareDnsError } from ${JSON.stringify(path.join(lib, 'site-dns/errors.ts'))};`,
    `export { createProviderClient, ProviderError } from ${JSON.stringify(path.join(lib, 'providers.mjs'))};`,
  ].join('\n'));
  const outfile = path.join(dir, 'service.mjs');
  // errors.ts only needs the ConnectionError class from connections.ts; the
  // real module pulls in the portal's datastore and Worker runtime.
  const connectionsStub = {
    name: 'connections-stub',
    setup(builder) {
      builder.onResolve({ filter: /^\.\.\/connections$/ }, args => args.importer.endsWith(`site-dns${path.sep}errors.ts`) ? { path: 'connections', namespace: 'stub' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export class ConnectionError extends Error {}', loader: 'js' }));
    },
  };
  await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile, logLevel: 'error', absWorkingDir: root, plugins: [connectionsStub] });
  try { return await import(pathToFileURL(outfile).href); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const results = [];
function record(zone, check, ok, detail = '') {
  results.push({ zone, check, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${zone}  ${check}${detail ? `  (${detail})` : ''}`);
}

async function main() {
  const zoneNames = zonesFromArgs(process.argv.slice(2));
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is not set.');
  const svc = await loadService();
  const raw = svc.createProviderClient('Cloudflare', token);

  // Look up and check every zone before anything changes.
  const zones = [];
  for (const name of zoneNames) {
    const found = (await raw(`/zones?name=${encodeURIComponent(name)}&per_page=5`)).filter(zone => zone.name === name);
    if (found.length !== 1) throw new Error(`${name}: expected exactly one zone, found ${found.length}.`);
    const zone = found[0];
    if (zone.status !== 'active' || (zone.type && zone.type !== 'full')) throw new Error(`${name}: the zone is ${zone.status}/${zone.type}, not active/full.`);
    const { records } = await svc.listZoneRecords(raw, zone.id);
    const foreign = records.filter(entry => !GUARD_NAME.test(entry.name));
    if (foreign.length) throw new Error(`${name}: the zone holds ${foreign.length} records not named _access-test*. Refusing to run.`);
    zones.push({ id: zone.id, name, plan: zone.plan?.legacy_id ?? 'unknown', created_on: zone.created_on ?? null });
  }
  const allowed = new Set(zones.map(zone => zone.id));

  // Every change passes this guard.
  const guarded = async (route, options = {}) => {
    const method = options.method ?? 'GET';
    if (method !== 'GET') {
      const match = /^\/zones\/([a-f0-9]{32})\/dns_records(?:\/([a-f0-9]{32}))?$/.exec(route);
      if (!match || !allowed.has(match[1])) throw new Error(`Guard: refused ${method} ${route}`);
      if (method === 'POST' || method === 'PATCH') {
        const zone = zones.find(entry => entry.id === match[1]);
        const name = String(options.body?.name ?? '');
        if (!name.endsWith(`.${zone.name}`) || !GUARD_NAME.test(name)) throw new Error(`Guard: refused record name ${name}`);
      }
      if (method === 'PATCH' || method === 'DELETE') {
        const current = await raw(`/zones/${match[1]}/dns_records/${match[2]}`, { missing: true });
        if (current && !GUARD_NAME.test(current.name)) throw new Error(`Guard: refused ${method} of ${current.name}`);
      }
    }
    return raw(route, options);
  };

  const codeOf = async work => {
    try { await work(); return 'applied'; } catch (error) {
      if (error instanceof svc.SiteDnsError) return error.code;
      if (error instanceof svc.ProviderError) { try { svc.mapCloudflareDnsError(error); } catch (mapped) { return `${mapped.code} (cf ${error.status} ${error.codes.join(',')})`; } }
      throw error;
    }
  };

  try {
    for (const zone of zones) {
      const label = zone.name;
      const rulesFor = level => ({
        zone: zone.name, scope: 'zone', scopeHost: null, foreignHosts: [],
        // Stand-ins for the website's names, so protection is exercised without real ones.
        trafficNames: new Set([`_access-test-web.${zone.name}`]), mediaNames: new Set(), validationNames: new Set(), rules: [], level,
      });
      const session = level => ({ provider: guarded, zone, rules: rulesFor(level) });
      const edit = session('edit');
      const manage = session('manage');

      const quota = await svc.zoneQuota(guarded, zone);
      record(label, 'quota from the usage endpoint', quota.source === 'cloudflare' && Number.isInteger(quota.limit), `${quota.used}/${quota.limit} ${quota.plan} ${quota.source}`);

      const created = {};
      const inputs = {
        TXT: { type: 'TXT', name: '_access-test-txt', content: 'v=spf1 -all' },
        A: { type: 'A', name: '_access-test-a', content: '203.0.113.10', ttl: 300 },
        AAAA: { type: 'AAAA', name: '_access-test-aaaa', content: '2001:DB8::10' },
        CNAME: { type: 'CNAME', name: '_access-test-cname', content: 'example.com' },
        MX: { type: 'MX', name: '_access-test-mx', content: 'mx1.example.com', priority: 10 },
        SRV: { type: 'SRV', name: '_access-test._tcp', data: { priority: 10, weight: 5, port: 5060, target: 'sip.example.com' } },
      };
      for (const [type, input] of Object.entries(inputs)) {
        const change = await svc.createSiteRecord(edit, input);
        created[type] = change.record;
        const view = (await svc.listSiteRecords(edit)).records.find(entry => entry.id === change.record.id);
        record(label, `create ${type}`, Boolean(view) && view.version === change.record.version && view.editable, view ? `${view.name} ${view.content}` : 'not listed');
      }
      record(label, 'CAA refused for edit level', await codeOf(() => svc.createSiteRecord(edit, { type: 'CAA', name: '_access-test-caa', data: { tag: 'issue', value: 'letsencrypt.org' } })) === 'dns_caa_admin_only');
      const caa = await svc.createSiteRecord(manage, { type: 'CAA', name: '_access-test-caa', data: { tag: 'issue', value: 'letsencrypt.org' } });
      record(label, 'create CAA (manage)', caa.record?.data?.tag === 'issue', caa.record?.content);

      const updated = await svc.updateSiteRecord(edit, created.TXT.id, { type: 'TXT', name: '_access-test-txt', content: 'v=spf1 include:example.com -all' }, created.TXT.version);
      record(label, 'update TXT with its version', updated.before?.content?.includes('v=spf1 -all') && updated.record.content.includes('include:example.com'));
      record(label, 'stale version refused', await codeOf(() => svc.updateSiteRecord(edit, created.TXT.id, { type: 'TXT', name: '_access-test-txt', content: 'x' }, created.TXT.version)) === 'dns_record_version_conflict');
      record(label, 'stale delete refused', await codeOf(() => svc.deleteSiteRecord(edit, created.TXT.id, created.TXT.version)) === 'dns_record_version_conflict');
      record(label, 'type change refused', await codeOf(() => svc.updateSiteRecord(edit, updated.record.id, { type: 'A', name: '_access-test-txt', content: '203.0.113.1' }, updated.record.version)) === 'dns_record_invalid');
      record(label, 'duplicate refused (service)', await codeOf(() => svc.createSiteRecord(edit, inputs.A)) === 'dns_record_duplicate');
      record(label, 'CNAME exclusivity refused (service)', await codeOf(() => svc.createSiteRecord(edit, { type: 'TXT', name: '_access-test-cname', content: 'x' })) === 'dns_record_conflict');
      record(label, 'protected website name refused', await codeOf(() => svc.createSiteRecord(edit, { type: 'A', name: '_access-test-web', content: '203.0.113.5' })) === 'dns_record_protected');

      // Cloudflare's own refusals, past the service's checks, mapped to stable codes.
      const cfCname = await codeOf(() => guarded(`/zones/${zone.id}/dns_records`, { method: 'POST', body: { type: 'CNAME', name: `_access-test-a.${zone.name}`, content: 'example.com', ttl: 1 } }));
      record(label, 'Cloudflare CNAME conflict maps to dns_record_conflict', cfCname.startsWith('dns_record_conflict'), cfCname);
      const cfDuplicate = await codeOf(() => guarded(`/zones/${zone.id}/dns_records`, { method: 'POST', body: { type: 'A', name: `_access-test-a.${zone.name}`, content: '203.0.113.10', ttl: 300 } }));
      record(label, 'Cloudflare duplicate maps to dns_record_duplicate', cfDuplicate.startsWith('dns_record_duplicate'), cfDuplicate);
      const proxied = await codeOf(() => svc.createSiteRecord(edit, { type: 'A', name: '_access-test-proxied', content: '203.0.113.11', proxied: true }));
      record(label, 'proxied A on an underscore name: result recorded', true, proxied);

      for (const [type, view] of Object.entries(created)) {
        const current = (await svc.listSiteRecords(edit)).records.find(entry => entry.id === view.id);
        if (!current) continue;
        const removed = await svc.deleteSiteRecord(edit, current.id, current.version);
        record(label, `delete ${type} with its version`, removed.before?.id === current.id);
      }
      const caaNow = (await svc.listSiteRecords(manage)).records.find(entry => entry.id === caa.record.id);
      await svc.deleteSiteRecord(manage, caaNow.id, caaNow.version);
      record(label, 'delete CAA (manage)', true);
    }

    if (zones.length === 2) {
      const [a, b] = zones;
      const other = await svc.createSiteRecord({ provider: guarded, zone: b, rules: { zone: b.name, scope: 'zone', scopeHost: null, foreignHosts: [], trafficNames: new Set(), mediaNames: new Set(), validationNames: new Set(), rules: [], level: 'manage' } },
        { type: 'TXT', name: '_access-test-cross', content: 'other zone' });
      const session = { provider: guarded, zone: a, rules: { zone: a.name, scope: 'zone', scopeHost: null, foreignHosts: [], trafficNames: new Set(), mediaNames: new Set(), validationNames: new Set(), rules: [], level: 'manage' } };
      const cross = await codeOf(() => svc.deleteSiteRecord(session, other.record.id, other.record.version));
      record(`${a.name} ← ${b.name}`, 'record id of another zone is not found', cross === 'dns_record_not_found', cross);
    }
  } finally {
    // Delete every _access-test* record, whatever happened above, and check the zones are empty again.
    for (const zone of zones) {
      const { records } = await svc.listZoneRecords(raw, zone.id);
      for (const entry of records.filter(item => GUARD_NAME.test(item.name))) {
        await guarded(`/zones/${zone.id}/dns_records/${entry.id}`, { method: 'DELETE' });
      }
      const left = (await svc.listZoneRecords(raw, zone.id)).records.length;
      record(zone.name, 'zone empty after cleanup', left === 0, `${left} records`);
    }
  }
  const failed = results.filter(entry => !entry.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(`qualify-site-dns: ${error.message}`);
  process.exitCode = 1;
});

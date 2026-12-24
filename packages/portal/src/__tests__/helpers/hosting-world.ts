// Cloudflare, the public web and build storage in memory, for the tests of the
// hosting migration and of site transfers that take the domain along. Account A
// holds the live site and its zone; account B is where it moves.

import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client, S3ServiceError } from '../../lib/net/s3';
import type { HostingMigrationRuntime } from '../../lib/publishing/hosting-migration';
import { ProviderError } from '../../lib/publishing/providers.mjs';

export const A = 'a'.repeat(32);
export const B = 'b'.repeat(32);
export const PUBLICATION = 'pub-1';
export const NS_A = ['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com'];
export const NS_B = ['cat.ns.cloudflare.com', 'dan.ns.cloudflare.com'];

const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const pagesHash = (value: string) => createHash('md5').update(value).digest('hex');

interface Zone { id: string; name: string; status: string; account: string; name_servers: string[]; created_on?: string; plan?: { legacy_id: string } }
interface Project { name: string; account: string; production_branch: string; subdomain: string; source?: unknown; domains: Map<string, { status: string }>; deployments: any[] }

export function world(options: { apex?: boolean; project?: string } = {}) {
  const old = options.project ?? 'oldproj';
  const website = options.apex ? 'example.com' : 'www.example.com';
  const zones: Zone[] = [{ id: 'zone-a', name: 'example.com', status: 'active', account: A, name_servers: NS_A }];
  const records: Record<string, any[]> = {
    'zone-a': [
      { id: 'r-web', type: 'CNAME', name: website, content: `${old}.pages.dev`, proxied: true, ttl: 1 },
      { id: 'r-mx', type: 'MX', name: 'example.com', content: 'mx.mail.test', priority: 10, proxied: false, ttl: 3600 },
      { id: 'r-txt', type: 'TXT', name: 'example.com', content: 'v=spf1 -all', proxied: false, ttl: 3600 },
      { id: 'r-ns', type: 'NS', name: 'example.com', content: NS_A[0], proxied: false, ttl: 3600 },
      { id: 'r-r2', type: 'CNAME', name: 'files.example.com', content: 'public.r2.dev', proxied: true, ttl: 1, meta: { read_only: true } },
    ],
  };
  const projects = new Map<string, Project>();
  projects.set(`${A}/${old}`, { name: old, account: A, production_branch: 'main', subdomain: `${old}.pages.dev`, domains: new Map([[website, { status: 'active' }]]), deployments: [{ id: 'dep-old' }] });
  const rulesets: Record<string, { id: string; rules: any[] }> = {
    'zone-a/http_config_settings': { id: 'rs-a', rules: [
      { id: 'x1', ref: 'typeroll_compression_shop', description: 'Typeroll: stream static HTML', expression: '(http.host eq "www.example.com")', action: 'set_config', action_parameters: { disable_zaraz: true }, enabled: true },
      { id: 'x2', ref: 'customer_rule', description: 'Customer rule', expression: 'true', action: 'set_config', action_parameters: {}, enabled: true },
    ] },
  };
  const files: Record<string, { body: string; route: string; status: number; type: string }> = {
    'index.html': { body: '<h1>Home</h1>', route: '/', status: 200, type: 'text/html; charset=utf-8' },
    'about.html': { body: '<h1>About</h1>', route: '/about', status: 200, type: 'text/html; charset=utf-8' },
    'assets/app.css': { body: 'body{color:red}', route: '/assets/app.css', status: 200, type: 'text/css' },
    '404.html': { body: '<h1>Missing</h1>', route: '__missing__', status: 404, type: 'text/html' },
  };
  const redirects = '/old /about 301\n';
  const receipt = {
    format: 1, target: { account: A, project: old },
    files: { ...Object.fromEntries(Object.entries(files).map(([name, file]) => [name, { sha256: sha(file.body), size: Buffer.byteLength(file.body) }])), _redirects: { sha256: sha(redirects), size: Buffer.byteLength(redirects) } },
    manifest: Object.fromEntries(Object.entries(files).map(([name, file]) => [`/${name}`, pagesHash(file.body)])),
    controls: { _redirects: Buffer.from(redirects).toString('base64') },
  };
  const state = {
    A, B, zones, records, projects, rulesets, files, receipt, website, old,
    calls: [] as string[], uploaded: new Set<string>(), uploads: [] as any[], storage: new Map<string, Buffer>(),
    publicNs: { 'example.com': NS_A } as Record<string, string[]>,
    tamper: null as null | string, serving: 'ok' as 'ok' | 'down', verifyOk: true, receiptAvailable: true,
    refuse: null as null | RegExp,
    /** What the website answers as its publication. */
    served: PUBLICATION,
    /** Hosts that answer differently from the website (previous addresses). */
    hosts: {} as Record<string, (url: URL) => Response>,
    dnssec: 'disabled', ds: [] as string[] | null, emailRouting: false, deployStage: 'success',
    /** Reads of a deployment that Cloudflare answers 404 for after creating it (read-after-write lag). */
    hiddenDeploymentReads: 0,
    settings: {} as Record<string, unknown>, pageRules: [] as any[],
    /** `<zone id>/<phase>` a connection may not read. */
    unreadableRules: new Set<string>(),
    /** What Cloudflare answers to POST /zones instead of creating the zone. */
    zoneCreateError: null as null | ProviderError,
    /** Cloudflare Registrar registrations per account (absent: 404, a number: that HTTP error). */
    registrar: {} as Record<string, Record<string, any>>,
    /** R2: objects per `account/bucket`, custom domains per `account/bucket/host`, CORS per bucket. */
    buckets: new Map<string, Map<string, StoredObject>>(), mediaDomains: new Map<string, { zoneId: string; enabled: boolean }>(), cors: {} as Record<string, any[]>,
    refuseMediaDomain: false, mediaPending: false,
    /** Storage calls that fail: a test on `METHOD account/bucket/key`. */
    storageFails: null as null | ((call: string) => boolean), storageCalls: [] as string[],
    /** The same in the Registrar API that replaced it (`/registrar/registrations`). */
    registrations: {} as Record<string, Record<string, any>>,
    /** Certificates of a zone (absent: Cloudflare refuses the read). */
    certificates: { 'zone-b': [] } as Record<string, any[]>,
    client(account: string) {
      return async (route: string, opts: any = {}) => {
        const method = opts.method ?? 'GET';
        state.calls.push(`${method} ${route}`);
        if (state.refuse?.test(`${method} ${route}`)) throw new ProviderError('Cloudflare', 400, [1000]);
        const missing = () => { if (opts.missing) return null; throw new ProviderError('Cloudflare', 404, [7003]); };
        let m = /^\/zones\?account\.id=([^&]+)&status=pending/.exec(route);
        if (m) return zones.filter(zone => zone.account === account && zone.account === decodeURIComponent(m![1]) && zone.status === 'pending').map(zone => ({ id: zone.id, name: zone.name, status: zone.status, account: { id: zone.account } }));
        m = /^\/accounts\/([a-f0-9]{32})\/registrar\/registrations\/([^/?]+)$/.exec(route);
        if (m) {
          if (m[1] !== account) throw new ProviderError('Cloudflare', 403, [10000]);
          const entry = state.registrations[account]?.[decodeURIComponent(m[2])];
          if (typeof entry === 'number') throw new ProviderError('Cloudflare', entry, [10000]);
          return entry ? structuredClone(entry) : missing();
        }
        m = /^\/accounts\/([a-f0-9]{32})\/registrar\/domains\/([^/?]+)$/.exec(route);
        if (m) {
          if (m[1] !== account) throw new ProviderError('Cloudflare', 403, [10000]);
          const entry = state.registrar[account]?.[decodeURIComponent(m[2])];
          if (typeof entry === 'number') throw new ProviderError('Cloudflare', entry, [10000]);
          return entry ? structuredClone(entry) : missing();
        }
        m = /^\/accounts\/([a-f0-9]{32})\/r2\/buckets\/([a-z0-9-]+)\/(cors|domains\/custom)(?:\/([^/]+))?$/.exec(route);
        if (m) {
          if (m[1] !== account) throw new ProviderError('Cloudflare', 403, [10000]);
          if (m[3] === 'cors') { if (method === 'PUT') state.cors[m[2]] = opts.body.rules; return { rules: state.cors[m[2]] ?? [] }; }
          const at = `${account}/${m[2]}`;
          if (method === 'POST') {
            const zone = zones.find(item => item.id === opts.body.zoneId && item.account === account);
            if (!zone || state.refuseMediaDomain) throw new ProviderError('Cloudflare', 400, [10048]);
            state.mediaDomains.set(`${at}/${opts.body.domain}`, { zoneId: zone.id, enabled: true });
            (records[zone.id] ??= []).push({ id: `r2-${opts.body.domain}-${zone.id}`, type: 'CNAME', name: opts.body.domain, content: 'public.r2.dev', proxied: true, ttl: 1, meta: { read_only: true } });
            return { domain: opts.body.domain, enabled: true };
          }
          const name = decodeURIComponent(m[4]!), found = state.mediaDomains.get(`${at}/${name}`);
          if (!found) return missing();
          if (method === 'DELETE') { state.mediaDomains.delete(`${at}/${name}`); records[found.zoneId] = (records[found.zoneId] ?? []).filter(record => record.id !== `r2-${name}-${found.zoneId}`); return { domain: name }; }
          const active = zones.some(item => item.id === found.zoneId && item.status === 'active') && !state.mediaPending;
          return { domain: name, ...found, status: { ownership: active ? 'active' : 'pending', ssl: active ? 'active' : 'pending' } };
        }
        m = /^\/zones\?account\.id=([^&]+)&name=([^&]+)/.exec(route);
        if (m) return zones.filter(zone => zone.account === account && zone.account === decodeURIComponent(m![1]) && zone.name === decodeURIComponent(m![2]))
          .map(zone => ({ id: zone.id, name: zone.name, status: zone.status, account: { id: zone.account }, name_servers: zone.name_servers, ...(zone.created_on ? { created_on: zone.created_on } : {}), ...(zone.plan ? { plan: zone.plan } : {}) }));
        if (route === '/zones' && method === 'POST') {
          if (state.zoneCreateError) throw state.zoneCreateError;
          const zone = { id: 'zone-b', name: opts.body.name, status: 'pending', account: opts.body.account.id, name_servers: NS_B };
          zones.push(zone); records[zone.id] = []; return { id: zone.id };
        }
        m = /^\/zones\/([^/?]+)(.*)$/.exec(route);
        if (m) {
          const zoneId = m[1], rest = m[2];
          const zone = zones.find(item => item.id === zoneId && item.account === account);
          if (!zone) return missing();
          const list = records[zoneId];
          let r = /^\/dns_records\?name=([^&]+)/.exec(rest);
          if (r) return list.filter(record => record.name === decodeURIComponent(r![1]));
          if (rest.startsWith('/dns_records?per_page=')) return list;
          if (rest === '/dns_records' && method === 'POST') { const record = { id: `r-${list.length + 10}-${zoneId}`, ...opts.body }; list.push(record); return record; }
          r = /^\/dns_records\/([^/?]+)$/.exec(rest);
          if (r) {
            const index = list.findIndex(record => record.id === r![1]);
            if (index < 0) return missing();
            if (method === 'PATCH') { list[index] = { ...list[index], ...opts.body }; return list[index]; }
            if (method === 'DELETE') { list.splice(index, 1); return null; }
          }
          if (rest === '/ssl/certificate_packs?status=all') { if (!state.certificates[zoneId]) throw new ProviderError('Cloudflare', 403, [9109]); return state.certificates[zoneId]; }
          if (rest === '/dnssec') return { status: state.dnssec };
          if (rest === '/pagerules') return state.pageRules;
          if (rest === '/workers/routes') return [];
          if (rest === '/email/routing') return { enabled: state.emailRouting };
          r = /^\/settings\/([a-z_]+)$/.exec(rest);
          if (r) return { id: r[1], value: r[1] in state.settings ? state.settings[r[1]] : ({ ssl: 'full', security_header: { strict_transport_security: { enabled: false } }, always_use_https: 'off', min_tls_version: '1.0' } as Record<string, unknown>)[r[1]] };
          r = /^\/rulesets\/phases\/([a-z_]+)\/entrypoint$/.exec(rest);
          if (r) { if (state.unreadableRules.has(`${zoneId}/${r[1]}`)) throw new ProviderError('Cloudflare', 403, [10000]); return rulesets[`${zoneId}/${r[1]}`] ?? missing(); }
          if (rest === '/rulesets' && method === 'POST') { const set = { id: `rs-${zoneId}-${opts.body.phase}`, rules: opts.body.rules }; rulesets[`${zoneId}/${opts.body.phase}`] = set; return set; }
          r = /^\/rulesets\/([^/]+)\/rules$/.exec(rest);
          if (r && method === 'POST') { Object.values(rulesets).find(set => set.id === r![1])!.rules.push(opts.body); return {}; }
        }
        m = /^\/accounts\/([a-f0-9]{32})\/pages\/projects(?:\/([a-z0-9-]+))?(.*)$/.exec(route);
        if (m && m[1] === account) {
          if (!m[2] && method === 'POST') {
            projects.set(`${account}/${opts.body.name}`, { name: opts.body.name, account, production_branch: opts.body.production_branch, subdomain: `${opts.body.name}.pages.dev`, domains: new Map(), deployments: [] });
            return {};
          }
          if (!m[2]) return [...projects.values()].filter(item => item.account === account).map(item => ({ name: item.name }));
          const project = projects.get(`${account}/${m[2]}`);
          const rest = m[3] ?? '';
          if (!project) return missing();
          if (!rest && method === 'GET') return { name: project.name, production_branch: project.production_branch, subdomain: project.subdomain, source: project.source, uses_functions: false,
            canonical_deployment: project.deployments.at(-1), latest_deployment: project.deployments.at(-1) };
          if (!rest && method === 'DELETE') { projects.delete(`${account}/${m[2]}`); return null; }
          if (rest === '/upload-token') return { jwt: `jwt-${project.name}` };
          if (rest === '/domains' && method === 'GET') return [...project.domains.keys()].map(name => ({ name }));
          if (rest === '/domains' && method === 'POST') {
            if (state.refuse?.test(`POST-DOMAIN ${project.name}`)) throw new ProviderError('Cloudflare', 400, [8000018]);
            project.domains.set(opts.body.name, { status: 'pending' }); return {};
          }
          const d = /^\/domains\/(.+)$/.exec(rest);
          if (d) {
            const host = decodeURIComponent(d[1]);
            if (method === 'DELETE') { project.domains.delete(host); return null; }
            const domain = project.domains.get(host);
            if (!domain) return missing();
            // Pages validates the host once an active zone sends it to this project.
            if (state.pointsAt(host) === `${project.name}.pages.dev`) domain.status = 'active';
            return { name: host, status: domain.status, validation_data: { method: 'http', status: domain.status === 'active' ? 'active' : 'pending' },
              verification_data: domain.status === 'active' ? {} : { error_message: 'CNAME record not set' } };
          }
          if (rest.startsWith('/deployments?')) return project.deployments;
          if (rest === '/deployments' && method === 'POST') {
            const form = opts.body as FormData;
            const deployment = { id: `dep-${project.name}`, url: `https://abcd1234.${project.name}.pages.dev`, project_name: project.name, environment: 'production', uses_functions: false, is_skipped: false,
              latest_stage: { name: 'deploy', status: state.deployStage }, aliases: [], short_id: 'abcd1234',
              deployment_trigger: { metadata: { commit_hash: form.get('commit_hash'), branch: form.get('branch') } }, manifest: JSON.parse(String(form.get('manifest'))) };
            project.deployments.push(deployment); return deployment;
          }
          const dep = /^\/deployments\/([^/?]+)$/.exec(rest);
          if (dep && state.hiddenDeploymentReads > 0) { state.hiddenDeploymentReads--; return missing(); }
          if (dep) return project.deployments.find(item => item.id === decodeURIComponent(dep[1])) ?? missing();
        }
        throw new Error(`Unexpected Cloudflare call ${method} ${route} for ${account}`);
      };
    },
    bucket(account: string, name: string) { const at = `${account}/${name}`; if (!state.buckets.has(at)) state.buckets.set(at, new Map()); return state.buckets.get(at)!; },
    /** What a visitor gets from a media host: the active zone's account, its R2 domain and its path rule decide. */
    visitMedia(url: string): Response {
      const { hostname, pathname } = new URL(url);
      const zone = zones.find(item => item.status === 'active' && hostname.endsWith(`.${item.name}`) && JSON.stringify(item.name_servers) === JSON.stringify(state.publicNs[item.name]));
      const at = zone && [...state.mediaDomains].find(([key, value]) => key.startsWith(`${zone.account}/`) && key.endsWith(`/${hostname}`) && value.zoneId === zone.id && value.enabled)?.[0];
      if (!zone || !at || state.mediaPending) return new Response('error code: 1016', { status: 530 });
      const rule = rulesets[`${zone.id}/http_request_transform`]?.rules.find(item => item.expression === `http.host eq "${hostname}"` && item.enabled !== false);
      const prefix = /^concat\("\/([^"]+)", /.exec(rule?.action_parameters.uri.path.expression ?? '')?.[1];
      const object = state.buckets.get(at.slice(0, -hostname.length - 1))?.get(`${prefix ? `${prefix}` : ''}${prefix ? pathname : pathname.slice(1)}`);
      return object ? new Response(object.body as BodyInit, { status: 200, headers: { 'content-type': object.type ?? 'application/octet-stream', ...(object.cache ? { 'cache-control': object.cache } : {}), ...(object.disposition ? { 'content-disposition': object.disposition } : {}) } }) : new Response('not found', { status: 404 });
    },
    /** Where the active, publicly delegated zone sends a host. */
    pointsAt(host: string): string | null {
      const zone = zones.find(item => item.status === 'active' && (host === item.name || host.endsWith(`.${item.name}`)) && JSON.stringify(item.name_servers) === JSON.stringify(state.publicNs[item.name]));
      const record = zone && records[zone.id].find(item => item.name === host && item.type === 'CNAME');
      return record?.content ?? null;
    },
  };
  return state;
}

export type World = ReturnType<typeof world>;
export interface StoredObject { body: Uint8Array; type?: string; cache?: string; disposition?: string; etag: string }

/** Every S3Client talks to the world's buckets: by the account of its endpoint, as R2 does. */
export function installR2(w: World) {
  const account = (client: S3Client) => /^([a-f0-9]{32})\./.exec(new URL(String(client.config.endpoint)).hostname)![1];
  const fail = (call: string) => { w.storageCalls.push(call); if (w.storageFails?.(call)) throw new S3ServiceError('InternalError', 'storage is away', 500); };
  const absent = () => { throw new S3ServiceError('NoSuchKey', '', 404); };
  vi.spyOn(S3Client.prototype, 'send').mockImplementation((async function (this: S3Client, command: any) {
    const { Bucket, Key } = command.input, bucket = w.bucket(account(this), Bucket), at = `${account(this)}/${Bucket}`;
    if (command instanceof PutObjectCommand) {
      fail(`PUT ${at}/${Key}`);
      const { Body, ContentType, CacheControl, ContentDisposition } = command.input;
      const body = new Uint8Array(await new Response(Body as BodyInit).arrayBuffer());
      const etag = createHash('md5').update(body).digest('hex');
      bucket.set(Key!, { body, etag, ...(ContentType ? { type: ContentType } : {}), ...(CacheControl ? { cache: CacheControl } : {}), ...(ContentDisposition ? { disposition: ContentDisposition } : {}) });
      return { ETag: `"${etag}"` };
    }
    if (command instanceof DeleteObjectCommand) { fail(`DELETE ${at}/${Key}`); bucket.delete(Key!); return {}; }
    if (command instanceof DeleteObjectsCommand) { for (const object of command.input.Delete.Objects) { fail(`DELETE ${at}/${object.Key}`); bucket.delete(object.Key); } return { Deleted: [], Errors: [] }; }
    if (command instanceof ListObjectsV2Command) { fail(`LIST ${at}/${command.input.Prefix}`); return { Contents: [...bucket].filter(([key]) => key.startsWith(command.input.Prefix ?? '')).sort().slice(0, command.input.MaxKeys ?? 1000).map(([key, object]) => ({ Key: key, Size: object.body.length })) }; }
    if (command instanceof GetObjectCommand || command instanceof HeadObjectCommand) {
      fail(`${command instanceof GetObjectCommand ? 'GET' : 'HEAD'} ${at}/${Key}`);
      const object = bucket.get(Key!) ?? absent()!;
      return { ...(command instanceof GetObjectCommand ? { Body: Object.assign(new Response(object.body as BodyInit).body!, { transformToByteArray: async () => object.body, transformToString: async () => new TextDecoder().decode(object.body) }) } : {}), ContentLength: object.body.length, ContentType: object.type, CacheControl: object.cache, ContentDisposition: object.disposition, ETag: `"${object.etag}"` };
    }
    throw new Error('Unexpected S3 operation');
  }) as never);
  vi.spyOn(S3Client.prototype, 'listObjects').mockImplementation(async function (this: S3Client, name: string, prefix: string, options: { continuationToken?: string | null; maxKeys?: number } = {}) {
    fail(`LIST ${account(this)}/${name}/${prefix}`);
    const all = [...w.bucket(account(this), name)].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a < b ? -1 : 1), from = Number(options.continuationToken ?? 0), size = options.maxKeys ?? 1000;
    return { objects: all.slice(from, from + size).map(([key, object]) => ({ key, size: object.body.length, etag: `"${object.etag}"` })), next: from + size < all.length ? String(from + size) : null };
  });
}

/** The migration's injected I/O over a world. */
export function worldRuntime(w: World): Partial<HostingMigrationRuntime> & { servingFetch: typeof fetch } {
  return {
    publicFetch: (async (input: string) => {
      const url = new URL(input);
      if (url.hostname !== `abc123.${w.old}.pages.dev`) throw new Error('unexpected source');
      const entry = Object.entries(w.files).find(([, file]) => file.route === url.pathname) ?? (url.pathname.includes('__typeroll-migration-missing-') ? Object.entries(w.files).find(([name]) => name === '404.html') : undefined);
      if (!entry) return new Response('no', { status: 404 });
      const [name, file] = entry;
      return new Response(w.tamper === name ? `${file.body} ` : file.body, { status: file.status, headers: { 'content-type': file.type } });
    }) as typeof fetch,
    assetsFetch: (async (input: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (input.endsWith('/check-missing')) return Response.json({ success: true, result: body.hashes.filter((hash: string) => !w.uploaded.has(hash)) });
      if (input.endsWith('/upload')) { for (const item of body) { w.uploaded.add(item.key); w.uploads.push(item); } return Response.json({ success: true, result: null }); }
      if (input.endsWith('/upsert-hashes')) return Response.json({ success: true, result: null });
      throw new Error(`unexpected assets call ${input}`);
    }) as typeof fetch,
    servingFetch: (async (input: string, init: RequestInit) => {
      const url = new URL(input);
      if (w.hosts[url.hostname]) return w.hosts[url.hostname](url);
      if (w.serving === 'down') return new Response('gone', { status: 404, headers: { server: 'nginx' } });
      const headers = { 'x-typeroll-publication': w.served, server: 'cloudflare', 'cf-ray': 'x' };
      if (url.pathname === '/.well-known/typeroll/publication.json') return new Response(init.method === 'HEAD' ? null : JSON.stringify({ id: w.served }), { status: 200, headers });
      return new Response(null, { status: 200, headers });
    }) as typeof fetch,
    nameServers: async zone => w.publicNs[zone] ?? null,
    dsRecords: async () => w.ds,
    liveReceipt: async () => w.receiptAvailable ? structuredClone(w.receipt) as any : null,
    storage: async (_org, work) => work({
      put: async (key, bytes) => { w.storage.set(key, bytes); },
      read: async key => { const value = w.storage.get(key); if (!value) throw new Error('NoSuchKey'); return value; },
      remove: async keys => { for (const key of keys) w.storage.delete(key); return { failed: [] }; },
    }),
    verifyStatic: async () => w.verifyOk,
  };
}

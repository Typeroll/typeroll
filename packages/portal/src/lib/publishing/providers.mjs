import { createHash, createSign } from 'node:crypto';
import { withoutRedirects } from '../net/no-redirect.mjs';
import { BUILD_RUNTIME, MAX_LARGE_SOURCE_FILES } from '../builds/contract.mjs';

const GH = 'https://api.github.com';
/** GitHub refuses API requests without a User-Agent (403), and Workers' fetch sends none. */
export const PROVIDER_USER_AGENT = 'Typeroll';
const CF = 'https://api.cloudflare.com/client/v4';
export const PUBLICATION_BRANCH = /^main$|^version-[a-z0-9][a-z0-9-]{0,127}$/;

export function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

const GITHUB_REASONS = {
  non_fast_forward: 'The branch changed while publishing. Retry to publish from its current head.',
  reference_exists: 'The branch already exists. Retry to use the existing branch.',
  invalid_reference: 'GitHub rejected a Git object or reference. Check the generated repository and branch permissions.',
  validation_failed: 'GitHub rejected the repository data. Check the generated repository and GitHub App permissions.',
};
export function githubFailureHint(error) { return GITHUB_REASONS[error?.reason] ?? ''; }
function githubReason(body) {
  // Only classify known responses. Never expose provider text, paths or reflected content.
  if (body?.message === 'Update is not a fast forward') return 'non_fast_forward';
  if (body?.message === 'Reference already exists') return 'reference_exists';
  if (Array.isArray(body?.errors) && body.errors.some(e => ['Reference','Commit','Tree','Blob'].includes(e?.resource))) return 'invalid_reference';
  return 'validation_failed';
}
// Route segments that may appear in logs as-is; every other segment (owner,
// repository, SHA, account or zone id) becomes `:id`.
const ROUTE_WORDS = new Set(['repos', 'git', 'trees', 'commits', 'refs', 'ref', 'heads', 'blobs', 'branches', 'rename', 'app',
  'installations', 'access_tokens', 'contents', 'accounts', 'pages', 'projects', 'deployments', 'domains', 'zones', 'dns_records',
  'rulesets', 'phases', 'entrypoint', 'rules', 'user', 'orgs', 'tokens', 'verify', 'r2', 'buckets', 'custom_hostnames']);
/** Identify which provider call failed without exposing owners, repositories, SHAs or ids. */
export function providerOperation(method, route) {
  const segments = String(route).split('?')[0].split('/').filter(Boolean);
  return `${method} /${segments.map(part => ROUTE_WORDS.has(part) ? part : ':id').join('/')}`.slice(0, 160);
}
const errorToken = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,39}$/.test(value) ? value : undefined;
/** GitHub's documented error resource, code and field names only; never messages or values. */
export function githubErrorTypes(body) {
  return (Array.isArray(body?.errors) ? body.errors : []).slice(0, 5)
    .map(item => Object.fromEntries(['resource', 'code', 'field'].flatMap(key => errorToken(item?.[key]) ? [[key, item[key]]] : [])))
    .filter(item => Object.keys(item).length);
}
export class ProviderError extends Error {
  constructor(provider, status, codes = [], { retryAfter = null, ssoUrl = null, rateLimited = false, reason = null, operation = null, errorTypes = [] } = {}) {
    // Provider bodies can contain credentials or reflected request payloads.
    super(`${provider} request failed (HTTP ${status}); inspect access and resource status in the provider dashboard`);
    this.reason = Object.hasOwn(GITHUB_REASONS, reason) ? reason : null;
    this.provider = provider;
    this.status = status;
    this.codes = codes.filter(code => Number.isSafeInteger(code));
    // Seconds until a retry can succeed, when the provider says so.
    this.retryAfter = Number.isSafeInteger(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 3600) : null;
    this.ssoUrl = githubSsoUrl(ssoUrl);
    this.rateLimited = rateLimited === true;
    this.operation = typeof operation === 'string' ? operation : null;
    this.errorTypes = Array.isArray(errorTypes) ? errorTypes : [];
  }
}

/**
 * GitHub names the SAML authorization page in X-GitHub-SSO
 * (`required; url=https://github.com/orgs/…/sso?authorization_request=…`).
 * Only a github.com HTTPS page may be offered to the user as a link.
 */
export function githubSsoUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const match = /(?:^|;)\s*url=([^;\s]+)/i.exec(value);
  const candidate = match ? match[1] : value.trim();
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password) return null;
    return url.toString();
  } catch { return null; }
}

function githubRateLimit(response) {
  const remaining = response.headers.get('x-ratelimit-remaining');
  const retry = response.headers.get('retry-after');
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  let retryAfter = null;
  if (retry && /^\d+$/.test(retry)) retryAfter = Number(retry);
  else if (retry && Number.isFinite(Date.parse(retry))) retryAfter = Math.ceil((Date.parse(retry) - Date.now()) / 1000);
  else if (remaining === '0' && Number.isSafeInteger(reset)) retryAfter = Math.ceil(reset - Date.now() / 1000);
  const rateLimited = response.status === 429 || (response.status === 403 && (remaining === '0' || Boolean(retry)));
  if (rateLimited) return { rateLimited, retryAfter: Math.max(1, retryAfter ?? 60) };
  return { rateLimited, retryAfter: response.status >= 500 && retryAfter > 0 ? retryAfter : null };
}

/** Cloudflare answers 429 when an account or API limit is reached; Retry-After, when sent, says when to try again. */
function cloudflareRateLimit(response) {
  if (response.status !== 429) return {};
  const retry = response.headers.get('retry-after');
  let retryAfter = null;
  if (retry && /^\d+$/.test(retry)) retryAfter = Number(retry);
  else if (retry && Number.isFinite(Date.parse(retry))) retryAfter = Math.ceil((Date.parse(retry) - Date.now()) / 1000);
  return { rateLimited: true, retryAfter: retryAfter && retryAfter > 0 ? retryAfter : null };
}

export class ProviderTransportError extends Error {
  constructor(provider) {
    super(`${provider} request did not complete; retry after checking resource status`);
    this.provider = provider;
    this.code = 'provider_transport_unavailable';
  }
}

export function createProviderClient(provider, token, fetchImpl = fetch) {
  const base = provider === 'GitHub' ? GH : provider === 'Cloudflare' ? CF : null;
  if (!base || typeof token !== 'string' || !token) throw new Error('Missing provider credential');
  return async (route, { method = 'GET', body, missing = false, envelope = false } = {}) => {
    if (!route.startsWith('/') || route.startsWith('//') || /[\r\n]/.test(route)) {
      throw new Error('Invalid provider route');
    }
    let response;
    try {
      response = await withoutRedirects(fetchImpl)(`${base}${route}`, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': PROVIDER_USER_AGENT,
          ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
          ...(provider === 'GitHub' ? { 'X-GitHub-Api-Version': '2026-03-10' } : {}),
        },
        ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
      });
    } catch {
      throw new ProviderTransportError(provider);
    }
    if (missing && response.status === 404) return null;
    if (!response.ok) {
      let codes = [];
      if (provider === 'Cloudflare') {
        try {
          const error = await response.json();
          if (Array.isArray(error.errors)) codes = error.errors.map(item => item?.code);
        } catch { /* Never include response bodies in errors. */ }
      }
      const operation = providerOperation(method, route);
      if (provider === 'GitHub') {
        let reason = null, errorTypes = [];
        if (response.status === 422) {
          try { const error = await response.json(); reason = githubReason(error); errorTypes = githubErrorTypes(error); } catch { reason = 'validation_failed'; }
        }
        throw new ProviderError(provider, response.status, codes, { reason, operation, errorTypes, ...githubRateLimit(response), ssoUrl: response.headers.get('x-github-sso') });
      }
      throw new ProviderError(provider, response.status, codes, { operation, ...cloudflareRateLimit(response) });
    }
    let data;
    try { data = await response.json(); } catch { throw new Error(`${provider} returned an invalid response`); }
    if (provider === 'Cloudflare') {
      if (data.success !== true) throw new ProviderError(provider, response.status);
      return envelope ? { result: data.result, result_info: data.result_info } : data.result;
    }
    return data;
  };
}

export function githubAppClient({ appId, privateKey }, fetchImpl = fetch) {
  if (!/^\d+$/.test(String(appId)) || !privateKey) {
    throw new Error('GitHub App ID and private key are required');
  }
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: String(appId) })}`;
  let signature;
  try { signature = createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url'); }
  catch { throw new Error('GitHub App private key is invalid'); }
  return createProviderClient('GitHub', `${unsigned}.${signature}`, fetchImpl);
}

export async function githubInstallationClient({ appId, installationId, privateKey, owner, accountId, accountType }, fetchImpl = fetch) {
  if (!/^\d+$/.test(String(installationId))) throw new Error('GitHub installation ID is required');
  const app = githubAppClient({ appId, privateKey }, fetchImpl);
  const installation = await app(`/app/installations/${installationId}`);
  assertInstallation(installation, { appId, installationId, owner, accountId, accountType });
  const access = await app(`/app/installations/${installationId}/access_tokens`, { method: 'POST', body: {} });
  return createProviderClient('GitHub', access.token, fetchImpl);
}

export function assertInstallation(installation, { appId, installationId, owner, accountId, accountType }) {
  if (String(installation.id) !== String(installationId) || String(installation.app_id) !== String(appId) ||
      installation.account?.login?.toLowerCase() !== owner.toLowerCase() ||
      (accountId !== undefined && String(installation.account?.id) !== String(accountId)) ||
      (accountType !== undefined && installation.account?.type !== accountType) ||
      !['Organization', 'User'].includes(installation.account?.type) || installation.suspended_at ||
      !['all', 'selected'].includes(installation.repository_selection) ||
      installation.permissions?.administration !== 'write' || installation.permissions?.contents !== 'write') {
    throw new Error('GitHub App must be active on the selected account with repository access and Administration/Contents write permissions');
  }
}

function repoRoute(owner, repo) {
  if (!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner) || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(repo)) {
    throw new Error('Invalid repository identity');
  }
  return `/repos/${owner}/${repo}`;
}

/** Call only after verifying this is the integration's generated repository. */
export async function ensureGithubMainBranch(github, { owner, repo, repository }) {
  if (repository.default_branch === 'main') return repository;
  if (typeof repository.default_branch !== 'string' || !repository.default_branch) throw new Error('Generated repository has no default branch');
  const root = repoRoute(owner, repo);
  await github(`${root}/branches/${encodeURIComponent(repository.default_branch)}/rename`, { method: 'POST', body: { new_name: 'main' } });
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await github(root);
    if (current.id !== repository.id || String(current.owner?.id) !== String(repository.owner?.id) || current.private !== true) throw new Error('Generated repository identity changed');
    if (current.default_branch === 'main') return current;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('GitHub is still preparing the main branch. Retry setup or publishing shortly.');
}

/** Files at least this large go to GitHub as separate blobs, never inline in a tree request. */
const INLINE_BLOB_LIMIT = 256 * 1024;
/** GitHub refuses a file over 100 MiB, also through the Git database API. */
export const MAX_GITHUB_FILE_BYTES = 100 * 1024 * 1024;
/**
 * One tree request carries at most this many entries and this much inline file
 * content (each inline file is under INLINE_BLOB_LIMIT), so no request body holds
 * the whole source: a wide directory is built by chaining requests on base_tree.
 */
const TREE_REQUEST_ENTRIES = 2000;
const TREE_REQUEST_BYTES = 4 * 1024 * 1024;
/** GitHub requests in flight at once while reading or writing a publication. */
const GITHUB_CONCURRENCY = 4;
/**
 * GitHub's secondary rate limit allows about 80 content-creating requests a
 * minute. A push planned with more writes than this spaces them by
 * PACED_WRITE_INTERVAL_MS; a small publication is not slowed down.
 */
const PACED_WRITES = 60;
const PACED_WRITE_INTERVAL_MS = 800;

/** A publication file GitHub cannot store. Raised before anything is written. */
export class PublicationFileTooLargeError extends Error {
  constructor(file, bytes) {
    super(`The publication file ${file} is ${(bytes / 1024 / 1024).toFixed(1)} MiB; GitHub stores files up to ${MAX_GITHUB_FILE_BYTES / 1024 / 1024} MiB. Reduce it and publish again.`);
    this.code = 'build_source_file_too_large';
    this.status = 409;
    this.file = file;
    this.bytes = bytes;
    this.limit_bytes = MAX_GITHUB_FILE_BYTES;
    this.details = { file, bytes, limit_bytes: MAX_GITHUB_FILE_BYTES };
  }
}

const SHA = /^[a-f0-9]{40}$/;
const sleep = ms => ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
const childPath = (path, name) => path ? `${path}/${name}` : name;
/** Git's object id of a file: sha1 of "blob <bytes>\0<bytes>". */
const gitBlobSha = (content, bytes) => createHash('sha1').update(`blob ${bytes}\0`).update(content).digest('hex');
/** Git orders tree entries by name bytes, a directory as if its name ended in "/". */
const gitOrder = entries => entries.map(entry => [Buffer.from(entry.type === 'tree' ? `${entry.name}/` : entry.name), entry])
  .sort(([a], [b]) => Buffer.compare(a, b)).map(([, entry]) => entry);
/** Git's object id of a tree with these entries ({ name, mode, type, sha }). */
function gitTreeSha(entries) {
  const body = Buffer.concat(gitOrder(entries).flatMap(entry => [
    Buffer.from(`${entry.mode === '040000' ? '40000' : entry.mode} ${entry.name}\0`), Buffer.from(entry.sha, 'hex')]));
  return createHash('sha1').update(`tree ${body.length}\0`).update(body).digest('hex');
}

/** The directories of a publication with each file's Git object id and each directory's tree id, computed locally. */
function publicationDirectories(entries) {
  const dirs = new Map([['', { path: '', depth: 0, blobs: new Map(), trees: new Set(), sha: null }]]);
  for (const [path, content] of entries) {
    const parts = path.split('/');
    let dir = dirs.get('');
    for (const [index, part] of parts.slice(0, -1).entries()) {
      const next = childPath(dir.path, part);
      if (dir.blobs.has(part)) throw new Error('Invalid publication file');
      if (!dirs.has(next)) { dirs.set(next, { path: next, depth: index + 1, blobs: new Map(), trees: new Set(), sha: null }); dir.trees.add(part); }
      dir = dirs.get(next);
    }
    const name = parts.at(-1), bytes = Buffer.byteLength(content);
    if (dir.trees.has(name)) throw new Error('Invalid publication file');
    if (bytes > MAX_GITHUB_FILE_BYTES) throw new PublicationFileTooLargeError(path, bytes);
    dir.blobs.set(name, { name, content, bytes, sha: gitBlobSha(content, bytes) });
  }
  for (const dir of [...dirs.values()].sort((a, b) => b.depth - a.depth)) dir.sha = gitTreeSha(localEntries(dirs, dir));
  return dirs;
}
const localEntries = (dirs, dir) => [
  ...[...dir.blobs.values()].map(file => ({ name: file.name, mode: '100644', type: 'blob', sha: file.sha, file })),
  ...[...dir.trees].map(name => ({ name, mode: '040000', type: 'tree', sha: dirs.get(childPath(dir.path, name)).sha })),
];

/** Run `task` for each item with at most `limit` in flight; stop starting new ones after a failure. */
async function inParallel(items, limit, task) {
  let next = 0, failed = false;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try { await task(item); } catch (error) { failed = true; throw error; }
    }
  }));
}

/** A Git listing entry GitHub returned, checked before it decides anything. */
function listingEntry(entry) {
  if (typeof entry?.path !== 'string' || !entry.path || typeof entry.mode !== 'string' || typeof entry.type !== 'string' ||
      typeof entry.sha !== 'string' || !SHA.test(entry.sha)) throw new Error('GitHub returned an invalid publication tree');
  return { mode: entry.mode, type: entry.type, sha: entry.sha };
}

/**
 * Replace the entire generated tree while preserving history. Never force-push.
 *
 * The resulting tree is exactly `files`: stale and manually added files
 * disappear. Its id is computed locally first, so an unchanged publication
 * writes nothing, and only directories whose content changed are written. A
 * changed directory GitHub already has is updated on its base_tree with only its
 * changed entries; a new one is listed in full. Either way a request carries at
 * most TREE_REQUEST_ENTRIES entries and TREE_REQUEST_BYTES of inline content, and
 * every directory GitHub returns must have the locally computed id.
 */
export async function publishTree(github, { owner, repo, branch = 'main', files, message, retryDelays = [1000, 3000],
  maxFiles = MAX_LARGE_SOURCE_FILES, concurrency = GITHUB_CONCURRENCY, writeIntervalMs = PACED_WRITE_INTERVAL_MS }) {
  if (!PUBLICATION_BRANCH.test(branch)) throw new Error('Invalid publication branch');
  const root = repoRoute(owner, repo);
  const treeEntries = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (!treeEntries.length || treeEntries.length > Math.min(maxFiles, MAX_LARGE_SOURCE_FILES)) throw new Error('Invalid publication file count');
  for (const [name, content] of treeEntries) {
    if (name.startsWith('/') || name.includes('\\') || name.split('/').some((part) => !part || part === '.' || part === '..' || part === '.git') ||
        typeof content !== 'string' || /[\x00-\x1f\x7f]/.test(name)) throw new Error('Invalid publication file');
  }
  // Every check that can refuse the publication (also a file GitHub cannot store) runs before any write.
  const dirs = publicationDirectories(treeEntries);
  const limit = Math.max(1, Math.min(concurrency, 6));
  // The branch response binds its name, head and head tree in one read.
  // Ref updates below still use that exact parent and never force a newer head.
  const readBranch = async name => {
    const current = await github(`${root}/branches/${name}`, { missing: true });
    if (current === null) return null;
    const commit = current?.commit?.sha, tree = current?.commit?.commit?.tree?.sha;
    if (current?.name !== name || typeof commit !== 'string' || !SHA.test(commit) ||
        typeof tree !== 'string' || !SHA.test(tree)) {
      throw new Error('GitHub returned an invalid publication branch identity');
    }
    return current;
  };
  let current = await readBranch(branch);
  if (current === null) {
    if (branch === 'main') throw new Error('Repository main branch must be initialized before publication');
    current = await readBranch('main');
    if (current === null) throw new Error('Repository main branch must be initialized before publication');
    await github(`${root}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: current.commit.sha } });
  }
  const parent = current.commit.sha, parentTree = current.commit.commit.tree.sha;
  const target = dirs.get('').sha;
  if (target === parentTree) return { commit: parent, changed: false, branch };

  // What the parent tree holds, per directory: name -> { mode, type, sha }, or
  // null when GitHub truncated that directory's listing. One recursive read when
  // GitHub returns it whole (up to 100,000 entries / 7 MB); otherwise each
  // changed directory is read on its own, and unchanged ones are never read.
  const base = new Map();
  const listing = await github(`${root}/git/trees/${parentTree}?recursive=1`);
  if (listing?.truncated === false && Array.isArray(listing.tree)) {
    base.set('', new Map());
    for (const item of listing.tree) {
      const entry = listingEntry(item), slash = item.path.lastIndexOf('/');
      const dir = slash < 0 ? '' : item.path.slice(0, slash);
      if (!base.has(dir)) base.set(dir, new Map());
      base.get(dir).set(item.path.slice(slash + 1), entry);
      if (entry.type === 'tree' && !base.has(item.path)) base.set(item.path, new Map());
    }
  } else {
    for (let level = [['', parentTree]]; level.length;) {
      const next = [];
      await inParallel(level, limit, async ([path, sha]) => {
        const read = await github(`${root}/git/trees/${sha}`);
        if (read?.truncated !== false || !Array.isArray(read.tree)) { base.set(path, null); return; }
        const entries = new Map(read.tree.map(item => [item.path, listingEntry(item)]));
        base.set(path, entries);
        for (const name of dirs.get(path).trees) {
          const entry = entries.get(name), child = childPath(path, name);
          if (entry?.type === 'tree' && entry.sha !== dirs.get(child).sha) next.push([child, entry.sha]);
        }
      });
      level = next;
    }
  }
  /** The parent tree's id for this directory, when it has one there. */
  const baseSha = path => {
    if (!path) return parentTree;
    const slash = path.lastIndexOf('/'), entry = base.get(slash < 0 ? '' : path.slice(0, slash))?.get(path.slice(slash + 1));
    return entry?.type === 'tree' ? entry.sha : null;
  };
  // A directory can differ only inside one that differs, whose listing was read.
  const changed = [];
  for (const queue = [dirs.get('')]; queue.length;) {
    const dir = queue.pop();
    if (dir.sha === baseSha(dir.path)) continue;
    changed.push(dir);
    for (const name of dir.trees) queue.push(dirs.get(childPath(dir.path, name)));
  }
  const known = (dir, file) => {
    const entry = base.get(dir.path)?.get(file.name);
    return entry?.type === 'blob' && entry.sha === file.sha;
  };

  // Changed directories that GitHub has are updated with only their changed
  // entries; deleted names are sent with a null id.
  const changes = dir => {
    const previous = base.get(dir.path), entries = localEntries(dirs, dir), names = new Set(entries.map(entry => entry.name));
    return [
      ...entries.filter(entry => { const old = previous.get(entry.name); return !(old?.type === entry.type && old.mode === entry.mode && old.sha === entry.sha); }),
      ...[...previous].filter(([name]) => !names.has(name)).map(([name, old]) => ({ name, mode: old.mode, type: old.type, sha: null })),
    ];
  };
  const diffable = dir => Boolean(baseSha(dir.path) && base.get(dir.path));
  // Large files are stored as blobs first, so tree requests carry object ids
  // only for them. GitHub refused an 11 MB inline publication.json from the
  // GitHub App with 422 while accepting the same tree from a user (FC, Nov 2026).
  // A large file already at its path in the parent tree keeps its blob.
  const uploads = new Map();
  for (const dir of changed) {
    for (const file of dir.blobs.values()) if (file.bytes >= INLINE_BLOB_LIMIT && !known(dir, file)) uploads.set(file.sha, file);
  }
  const requestEntry = entry => entry.type !== 'blob' || entry.sha === null || entry.file.bytes >= INLINE_BLOB_LIMIT
    ? { path: entry.name, mode: entry.mode, type: entry.type, sha: entry.sha }
    : { path: entry.name, mode: entry.mode, type: entry.type, content: entry.file.content };
  const batches = entries => {
    const result = [];
    let batch = [], bytes = 0;
    for (const entry of gitOrder(entries)) {
      const size = 128 + (entry.file && entry.file.bytes < INLINE_BLOB_LIMIT ? entry.file.bytes : 0);
      if (batch.length && (batch.length >= TREE_REQUEST_ENTRIES || bytes + size > TREE_REQUEST_BYTES)) { result.push(batch); batch = []; bytes = 0; }
      batch.push(entry); bytes += size;
    }
    if (batch.length) result.push(batch);
    return result;
  };

  // Writes are spaced only when this push is large enough to reach GitHub's
  // per-minute limit on content-creating requests.
  const plannedWrites = uploads.size + 2 + changed.reduce((sum, dir) => sum + batches(diffable(dir) ? changes(dir) : localEntries(dirs, dir)).length, 0);
  const interval = plannedWrites > PACED_WRITES ? Math.max(0, writeIntervalMs) : 0;
  let nextWrite = 0;
  const write = async (route, body) => {
    if (interval) {
      const now = Date.now(), at = Math.max(now, nextWrite);
      nextWrite = at + interval;
      await sleep(at - now);
    }
    return github(`${root}${route}`, { method: 'POST', body });
  };
  // Blob and tree objects are content-addressed, so sending one again is safe.
  // GitHub can answer 422 validation_failed for a tree that reuses objects it
  // has just listed (replication lag, AT-18); 5xx and transport failures pass too.
  const retryable = error => error instanceof ProviderTransportError ||
    (error instanceof ProviderError && !error.rateLimited && (error.status === 422 || error.status >= 500));
  const attempt = async (delays, send) => {
    for (let index = 0; ; index++) {
      try { return await send(); }
      catch (error) {
        if (!retryable(error) || index >= delays.length) throw error;
        await sleep(delays[index]);
      }
    }
  };
  await inParallel([...uploads.values()], limit, async file => {
    const blob = await attempt(retryDelays, () => write('/git/blobs', { content: file.content, encoding: 'utf-8' }));
    if (blob?.sha !== file.sha) throw new Error('GitHub stored a different blob than the publication file');
  });
  const chain = async (entries, from, delays) => {
    let tree = from;
    for (const batch of batches(entries)) {
      const created = await attempt(delays, () => write('/git/trees', { ...(tree ? { base_tree: tree } : {}), tree: batch.map(requestEntry) }));
      if (typeof created?.sha !== 'string' || !SHA.test(created.sha)) throw new Error('GitHub returned an invalid publication tree');
      tree = created.sha;
    }
    return tree;
  };
  const build = async dir => {
    if (diffable(dir)) {
      // Retries reuse the parent tree; the last try lists the directory in full,
      // with every small file's content instead of reused blob ids.
      try {
        if (await chain(changes(dir), baseSha(dir.path), retryDelays.slice(0, -1)) === dir.sha) return;
      } catch (error) {
        if (!(error instanceof ProviderError && error.status === 422)) throw error;
      }
      await sleep(retryDelays.at(-1) ?? 0);
      if (await chain(localEntries(dirs, dir), null, []) === dir.sha) return;
    } else if (await chain(localEntries(dirs, dir), null, retryDelays) === dir.sha) return;
    throw new Error('GitHub stored a different tree than the publication');
  };
  // Deepest directories first: a parent lists its subdirectories by their ids.
  for (const depth of [...new Set(changed.map(dir => dir.depth))].sort((a, b) => b - a)) {
    await inParallel(changed.filter(dir => dir.depth === depth), limit, build);
  }
  const commit = await write('/git/commits', { message, tree: target, parents: [parent] });
  if (interval) await sleep(Math.max(0, nextWrite - Date.now()));
  await github(`${root}/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit.sha, force: false } });
  return { commit: commit.sha, changed: true, branch };
}

/**
 * The command a Pages project without a shared build engine runs on each pushed
 * publication. Dependency install scripts are skipped: the build may hold
 * TYPEROLL_BUILD_MEDIA_ACCESS, and its native tools (esbuild, sharp, Pagefind)
 * load prebuilt binaries from their platform packages without them.
 */
export const PAGES_BUILD_COMMAND = 'npm ci --ignore-scripts && npm run build';
/** The command projects created before Core 0.3.67 were given; the next publication replaces it. */
export const LEGACY_PAGES_BUILD_COMMAND = 'npm ci && npm run build';
const PAGES_BUILD_CONFIG = { build_command: PAGES_BUILD_COMMAND, destination_dir: 'dist', root_dir: '/' };

/** Whether a Pages project runs a build command Typeroll configured: the current one, or the one it replaces. */
export function isPagesBuildCommand(command) {
  return command === PAGES_BUILD_COMMAND || command === LEGACY_PAGES_BUILD_COMMAND;
}

export function pagesProjectBody({ owner, repo, repository, project }) {
  repoRoute(owner, repo);
  if (!/^[a-z0-9][a-z0-9-]{0,57}$/.test(project)) throw new Error('Invalid Pages project name');
  return {
    name: project,
    production_branch: 'main',
    build_config: { ...PAGES_BUILD_CONFIG },
    deployment_configs: Object.fromEntries(['production', 'preview'].map((environment) => [environment, {
      env_vars: { NODE_VERSION: { type: 'plain_text', value: BUILD_RUNTIME }, SKIP_DEPENDENCY_INSTALL: { type: 'plain_text', value: 'true' } },
    }])),
    source: { type: 'github', config: {
      owner, owner_id: String(repository.owner.id), repo_name: repo, repo_id: String(repository.id),
      production_branch: 'main', production_deployments_enabled: true,
      preview_deployment_setting: 'custom', preview_branch_includes: ['version-*'],
      preview_branch_excludes: [], pr_comments_enabled: false,
    } },
  };
}

export function assertPagesProject(actual, expected) {
  const a = actual.source?.config;
  const e = expected.source.config;
  const environmentMatches = ['production', 'preview'].every((environment) => {
    const variables = actual.deployment_configs?.[environment]?.env_vars;
    return variables && Object.keys(variables).sort().join(',') === 'NODE_VERSION,SKIP_DEPENDENCY_INSTALL' &&
      variables.NODE_VERSION?.type === 'plain_text' && variables.NODE_VERSION?.value === BUILD_RUNTIME &&
      variables.SKIP_DEPENDENCY_INSTALL?.type === 'plain_text' && variables.SKIP_DEPENDENCY_INSTALL?.value === 'true';
  });
  if (actual.name !== expected.name || actual.production_branch !== 'main' || actual.source?.type !== 'github' ||
      a?.owner?.toLowerCase() !== e.owner.toLowerCase() || String(a?.repo_id) !== e.repo_id ||
      a?.repo_name !== e.repo_name || a?.production_branch !== 'main' || a?.production_deployments_enabled !== true ||
      a?.preview_deployment_setting !== 'custom' || JSON.stringify(a?.preview_branch_includes) !== '["version-*"]' ||
      (a?.preview_branch_excludes?.length ?? 0) !== 0 ||
      (actual.build_config?.build_command !== expected.build_config.build_command &&
        !(expected.build_config.build_command === PAGES_BUILD_COMMAND && actual.build_config?.build_command === LEGACY_PAGES_BUILD_COMMAND)) ||
      actual.build_config?.destination_dir !== 'dist' || !['', '/'].includes(actual.build_config?.root_dir ?? '') ||
      !environmentMatches || (actual.domains ?? []).some((domain) => domain !== `${expected.name}.pages.dev`) || actual.uses_functions === true) {
    throw new Error('Pages project does not match the isolated static Git publication plan');
  }
}

export function matchingDeployment(deployments, { project, commit, branch, ignoreSkipped = false }) {
  return deployments.find((deployment) => (!ignoreSkipped || !deployment.is_skipped) && deployment.project_name === project &&
    deployment.deployment_trigger?.metadata?.commit_hash === commit &&
    deployment.deployment_trigger?.metadata?.branch === branch &&
    deployment.environment === (branch === 'main' ? 'production' : 'preview')) ?? null;
}

/** Pages rejects a 100-item page. Search the same bounded history in valid batches. */
export async function findPublicationDeployment(provider, projectRoot, target) {
  for (let page = 1; page <= 4; page++) {
    const deployments = await provider(`${projectRoot}/deployments?per_page=25&page=${page}`);
    const match = matchingDeployment(deployments, target);
    if (match) return match;
    if (deployments.length < 25) return null;
  }
  return null;
}

export function assertSuccessfulStaticDeployment(deployment, project) {
  // The deployment API documents uses_functions as optional. When omitted,
  // require the project's explicit static flag AND its matching deployment
  // identity; an unrelated successful production build proves nothing about a preview.
  const projectMatches = Boolean(deployment.id && deployment.deployment_trigger?.metadata?.commit_hash && deployment.deployment_trigger?.metadata?.branch) && [project?.canonical_deployment, project?.latest_deployment].some(item =>
    item?.id === deployment.id && item?.deployment_trigger?.metadata?.commit_hash === deployment.deployment_trigger?.metadata?.commit_hash &&
    item?.deployment_trigger?.metadata?.branch === deployment.deployment_trigger?.metadata?.branch);
  const staticConfirmed = deployment.uses_functions === false ||
    (deployment.uses_functions == null && project?.uses_functions === false && projectMatches);
  if (deployment.is_skipped || !staticConfirmed ||
      deployment.latest_stage?.name !== 'deploy' || deployment.latest_stage?.status !== 'success') {
    throw new Error('Expected a completed static deployment without Functions');
  }
}

/** PATCH only the intended variable: round-tripping Pages config changes paired runtime settings. */
/**
 * A Pages project builds the publication itself with the Node.js version in its
 * environment variables. Set it to BUILD_RUNTIME before each build: projects
 * created by earlier releases still name an older runtime the site template no
 * longer supports.
 */
export async function setPagesNodeVersion(provider, projectRoot) {
  return provider(projectRoot, { method: 'PATCH', body: { deployment_configs: Object.fromEntries(['production', 'preview'].map((environment) =>
    [environment, { env_vars: { NODE_VERSION: { type: 'plain_text', value: BUILD_RUNTIME } } }])) } });
}

export async function setPagesBuildMediaAccess(provider, projectRoot, environment, access) {
  if (!['production', 'preview'].includes(environment)) throw new Error('Invalid Pages build environment');
  return provider(projectRoot, { method: 'PATCH', body: { deployment_configs: {
    [environment]: { env_vars: { TYPEROLL_BUILD_MEDIA_ACCESS: { type: 'secret_text', value: JSON.stringify(access) } } },
  } } });
}

/**
 * Remove the media grant from one Pages environment once the build that needed
 * it has finished. Pages deletes an environment variable that is set to null.
 */
export async function clearPagesBuildMediaAccess(provider, projectRoot, environment) {
  if (!['production', 'preview'].includes(environment)) throw new Error('Invalid Pages build environment');
  return provider(projectRoot, { method: 'PATCH', body: { deployment_configs: {
    [environment]: { env_vars: { TYPEROLL_BUILD_MEDIA_ACCESS: null } },
  } } });
}

/**
 * Give a project created by an earlier release the current build command
 * before its next build. Only the three build settings Typeroll manages are
 * sent, with the values a new project gets.
 */
export async function setPagesBuildCommand(provider, projectRoot) {
  return provider(projectRoot, { method: 'PATCH', body: { build_config: { ...PAGES_BUILD_CONFIG } } });
}

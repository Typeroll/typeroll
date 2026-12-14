import { createHash, createSign } from 'node:crypto';
import { withoutRedirects } from '../net/no-redirect.mjs';
import { BUILD_RUNTIME } from '../builds/contract.mjs';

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

/** Replace the entire generated tree while preserving history. Never force-push. */
export async function publishTree(github, { owner, repo, branch = 'main', files, message, retryDelays = [1000, 3000] }) {
  if (!PUBLICATION_BRANCH.test(branch)) throw new Error('Invalid publication branch');
  const root = repoRoute(owner, repo);
  const treeEntries = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (!treeEntries.length || treeEntries.length > 10_000) throw new Error('Invalid publication file count');
  for (const [name, content] of treeEntries) {
    if (name.startsWith('/') || name.includes('\\') || name.split('/').some((part) => !part || part === '.' || part === '..' || part === '.git') ||
        typeof content !== 'string' || /[\x00-\x1f\x7f]/.test(name)) throw new Error('Invalid publication file');
  }
  // The branch response binds its name, head and head tree in one read.
  // Ref updates below still use that exact parent and never force a newer head.
  const readBranch = async name => {
    const current = await github(`${root}/branches/${name}`, { missing: true });
    if (current === null) return null;
    const commit = current?.commit?.sha, tree = current?.commit?.commit?.tree?.sha;
    if (current?.name !== name || typeof commit !== 'string' || !/^[a-f0-9]{40}$/.test(commit) ||
        typeof tree !== 'string' || !/^[a-f0-9]{40}$/.test(tree)) {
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
  const previous = await github(`${root}/git/trees/${parentTree}?recursive=1`);
  const blobs = new Map((previous.truncated ? [] : previous.tree ?? []).filter(entry => entry.type === 'blob' && entry.mode === '100644').map(entry => [entry.path, entry.sha]));
  // Large new files are stored as blobs first, so the tree request carries
  // object ids only. GitHub refused an 11 MB inline publication.json from the
  // GitHub App with 422 while accepting the same tree from a user (FC, Nov 2026).
  const uploaded = new Map();
  for (const [name, content] of treeEntries) {
    if (Buffer.byteLength(content) < INLINE_BLOB_LIMIT) continue;
    const sha = createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex');
    if (blobs.get(name) === sha || uploaded.has(sha)) continue;
    const blob = await github(`${root}/git/blobs`, { method: 'POST', body: { content, encoding: 'utf-8' } });
    if (blob?.sha !== sha) throw new Error('GitHub stored a different blob than the publication file');
    uploaded.set(sha, name);
  }
  // GitHub can answer 422 validation_failed for a tree that reuses blobs it has
  // just listed (replication lag, AT-18). Tree creation is content-addressed and
  // the ref update never forces, so retrying is safe; the last try sends every
  // file's content instead of reusing blob SHAs.
  let tree;
  for (let attempt = 0; ; attempt++) {
    const reuse = attempt < retryDelays.length;
    try {
      tree = await github(`${root}/git/trees`, {
        method: 'POST',
        // Deliberately omit base_tree: stale and manually added files disappear.
        body: { tree: treeEntries.map(([name, content]) => {
          const sha = createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex');
          return { path: name, mode: '100644', type: 'blob', ...((reuse && blobs.get(name) === sha) || uploaded.has(sha) ? { sha } : { content }) };
        }) },
      });
      break;
    } catch (error) {
      if (!(error instanceof ProviderError) || error.status !== 422 || attempt >= retryDelays.length) throw error;
      await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
    }
  }
  if (parentTree === tree.sha) return { commit: parent, changed: false, branch };
  const commit = await github(`${root}/git/commits`, {
    method: 'POST', body: { message, tree: tree.sha, parents: [parent] },
  });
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

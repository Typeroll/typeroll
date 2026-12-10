import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_PERSONA_MANIFEST = path.join(ROOT, 'config', 'e2e-personas.json');
export const DEFAULT_FIXTURE_ROOT = path.join(ROOT, 'packages', 'site-template', 'fixtures');

export function readPersonaManifest(manifestPath = DEFAULT_PERSONA_MANIFEST) {
  return validatePersonaManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
}

export function validatePersonaManifest(manifest) {
  if (manifest?.schema_version !== 1) throw new Error('Unsupported E2E persona manifest schema');
  if (!manifest.namespace || !manifest.core_fixture?.owner_org_id || !manifest.core_fixture?.site_id) {
    throw new Error('E2E persona manifest is missing its namespace or Core fixture identifiers');
  }
  if (!Array.isArray(manifest.personas)) throw new Error('E2E persona manifest has no personas');
  const ids = new Set();
  for (const persona of manifest.personas) {
    if (!/^[a-z][a-z0-9_]*$/.test(persona.id ?? '') || ids.has(persona.id)) {
      throw new Error(`Invalid or duplicate E2E persona id: ${persona.id ?? 'missing'}`);
    }
    ids.add(persona.id);
    if (!['core', 'cloud_control_plane', 'cloud_apps'].includes(persona.managed_by)) {
      throw new Error(`E2E persona ${persona.id} has an invalid manager`);
    }
    if (!persona.email_env || !persona.password_env) {
      throw new Error(`E2E persona ${persona.id} is missing credential environment keys`);
    }
    if (persona.managed_by === 'core' && !persona.uid) {
      throw new Error(`Core E2E persona ${persona.id} is missing a stable uid`);
    }
    if (persona.environments !== undefined && (!Array.isArray(persona.environments) || !persona.environments.length
      || !persona.environments.every((environment) => ENVIRONMENTS.includes(environment)))) {
      throw new Error(`E2E persona ${persona.id} has invalid environments`);
    }
    if (persona.site_member !== undefined) {
      const grant = persona.site_member;
      if (persona.managed_by !== 'core' || !SITE_ROLES.includes(grant?.role) || !Array.isArray(grant.capabilities)
        || !grant.capabilities.every((capability) => SITE_CAPABILITIES.includes(capability))) {
        throw new Error(`E2E persona ${persona.id} has an invalid site membership`);
      }
      if (persona.org_id && persona.org_id === manifest.core_fixture.owner_org_id) {
        throw new Error(`E2E persona ${persona.id} cannot be a site member of its own organization`);
      }
    }
  }
  for (const required of ['owner', 'editor', 'viewer', 'outsider', 'pending', 'operator', 'app_entitled', 'app_unentitled']) {
    if (!ids.has(required)) throw new Error(`E2E persona manifest is missing ${required}`);
  }
  return manifest;
}

// Mirrors @typeroll/shared site-members.ts; scripts do not import the workspace.
const SITE_ROLES = ['viewer', 'editor', 'builder'];
const SITE_CAPABILITIES = ['publish', 'dns', 'forms'];
const ENVIRONMENTS = ['local', 'remote'];

/**
 * Core personas, optionally those of one environment. A persona without
 * `environments` exists everywhere; site-member personas are local until
 * their remote accounts have credentials in the target's secret store.
 */
export function corePersonas(manifest, environment) {
  return manifest.personas.filter((persona) => persona.managed_by === 'core'
    && (!environment || !persona.environments || persona.environments.includes(environment)));
}

export function localPersonaCredentials(manifest) {
  return Object.fromEntries(corePersonas(manifest, 'local').map((persona) => [persona.id, {
    email: `${persona.id}@e2e.typeroll.local`,
  }]));
}

export function remotePersonaCredentials(manifest, env) {
  const credentials = Object.fromEntries(corePersonas(manifest, 'remote').map((persona) => {
    const email = env[persona.email_env]?.trim();
    const password = env[persona.password_env];
    if (!email || !email.includes('@')) throw new Error(`${persona.email_env} must contain an email address`);
    if (!password || password.length < 32) throw new Error(`${persona.password_env} must be at least 32 characters`);
    return [persona.id, { email, password }];
  }));
  const emails = Object.values(credentials).map(({ email }) => email.toLowerCase());
  const passwords = Object.values(credentials).map(({ password }) => password);
  if (new Set(emails).size !== emails.length) throw new Error('Remote E2E persona email addresses must be unique');
  if (new Set(passwords).size !== passwords.length) throw new Error('Remote E2E persona passwords must be unique');
  return credentials;
}

export function remoteApiKeyCredential(env) {
  const token = env.TYPEROLL_E2E_API_KEY?.trim();
  const match = /^typeroll_live_([0-9a-f]{12})_([0-9a-f]{48})$/.exec(token ?? '');
  if (!match) {
    throw new Error('TYPEROLL_E2E_API_KEY must be a valid site-scoped Typeroll API key');
  }
  return {
    token,
    prefix: match[1],
    keyHash: crypto.createHash('sha256').update(match[2]).digest('hex'),
  };
}

export function readSecurePersonaEnvFile(filePath, baseEnv = process.env) {
  const mode = fs.statSync(filePath).mode & 0o777;
  if (mode !== 0o600) throw new Error(`E2E credential file must have mode 0600, received ${mode.toString(8).padStart(4, '0')}`);
  return { ...baseEnv, ...parseEnv(fs.readFileSync(filePath, 'utf8')) };
}

export function buildCoreIdentityDocuments(manifest, credentials, now = () => new Date()) {
  const fixture = manifest.core_fixture;
  const timestamp = now().toISOString();
  const documents = new Map([
    [`organizations/${fixture.owner_org_id}`, {
      name: 'Typeroll E2E Core', slug: fixture.owner_org_id, plan: 'enterprise', roles_enforced: true, created_at: timestamp,
    }],
    [`organizations/${fixture.viewer_org_id}`, {
      name: 'Typeroll E2E Viewer', slug: fixture.viewer_org_id, plan: 'free', roles_enforced: true, created_at: timestamp,
    }],
    [`organizations/${fixture.outsider_org_id}`, {
      name: 'Typeroll E2E Outsider', slug: fixture.outsider_org_id, plan: 'free', roles_enforced: true, created_at: timestamp,
    }],
  ]);
  // Only the personas this environment has credentials for.
  const personas = corePersonas(manifest).filter((persona) => credentials[persona.id]);
  if (fixture.guest_org_id && personas.some((persona) => persona.org_id === fixture.guest_org_id)) {
    documents.set(`organizations/${fixture.guest_org_id}`, {
      name: 'Typeroll E2E Guest', slug: fixture.guest_org_id, plan: 'free', roles_enforced: true, created_at: timestamp,
    });
  }
  for (const persona of personas) {
    if (persona.site_member) {
      for (const [documentPath, data] of siteMemberDocuments(manifest, persona, credentials[persona.id].email, timestamp)) documents.set(documentPath, data);
    }
    if (!persona.org_id || !persona.member_role) continue;
    // Accounts carry no organization claim; the portal discovers memberships here.
    documents.set(`user_organizations/${persona.uid}`, { schema_version: 1 });
    documents.set(`user_organizations/${persona.uid}/organizations/${persona.org_id}`, { org_id: persona.org_id });
    documents.set(`organizations/${persona.org_id}/members/${persona.uid}`, {
      email: credentials[persona.id].email,
      role: persona.member_role,
      firebase_uid: persona.uid,
      display_name: `E2E ${persona.id}`,
      joined_at: timestamp,
      is_test_account: true,
      e2e_persona: persona.id,
    });
  }
  const share = {
    site_id: fixture.site_id,
    owner_org_id: fixture.owner_org_id,
    shared_with_org_id: fixture.viewer_org_id,
    permission: 'read',
    created_at: now().valueOf(),
    created_by: 'typeroll-e2e-seed',
    label: 'Permanent E2E viewer access',
  };
  documents.set(`organizations/${fixture.owner_org_id}/sites/${fixture.site_id}/shares/e2e-viewer`, share);
  documents.set(`org_share_index/${fixture.viewer_org_id}/shares/e2e-viewer`, share);
  return documents;
}

/**
 * A site membership on the Core fixture site: the canonical record under the
 * site and the person's and organization's discovery indexes, as
 * acceptSiteInvite writes them (packages/portal/src/lib/site-members.ts).
 */
// Mirrors siteMemberIndexKey in @typeroll/shared types.ts.
const indexKey = (...parts) => parts.map((part) => encodeURIComponent(part).replace(/[.~!*'()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join('.');

function siteMemberDocuments(manifest, persona, email, timestamp) {
  const { owner_org_id: orgId, site_id: siteId } = manifest.core_fixture;
  const user = encodeURIComponent(persona.uid);
  return new Map([
    [`organizations/${orgId}/sites/${siteId}/site_members/${persona.uid}`, {
      user_id: persona.uid, site_id: siteId, owner_org_id: orgId, email: email.toLowerCase(), display_name: `E2E ${persona.id}`,
      role: persona.site_member.role, capabilities: SITE_CAPABILITIES.filter((capability) => persona.site_member.capabilities.includes(capability)),
      added_at: timestamp, added_by: 'typeroll-e2e-seed', invite_id: null, updated_at: null, schema_version: 1,
      is_test_account: true, e2e_persona: persona.id,
    }],
    [`user_site_memberships/${user}`, { schema_version: 1 }],
    [`user_site_memberships/${user}/sites/${indexKey(orgId, siteId)}`, { owner_org_id: orgId, site_id: siteId }],
    [`organizations/${orgId}/site_member_index/${indexKey(siteId, persona.uid)}`, {
      kind: 'member', site_id: siteId, user_id: persona.uid, email: email.toLowerCase(), role: persona.site_member.role,
    }],
  ]);
}

export function buildRemoteApiKeyDocuments(manifest, env, now = () => new Date()) {
  const fixture = manifest.core_fixture;
  const credential = remoteApiKeyCredential(env);
  const createdAt = now().toISOString();
  return new Map([
    [`organizations/${fixture.owner_org_id}/sites/${fixture.site_id}/api_keys/${credential.prefix}`, {
      id: credential.prefix,
      name: 'Typeroll permanent E2E',
      key_hash: credential.keyHash,
      created_at: createdAt,
      created_by: 'typeroll-e2e-seed',
      is_test_credential: true,
    }],
    [`api_key_lookup/${credential.prefix}`, {
      id: credential.prefix,
      org_id: fixture.owner_org_id,
      site_id: fixture.site_id,
      key_hash: credential.keyHash,
      is_test_credential: true,
    }],
  ]);
}

function readJsonDocuments(root, relative, output) {
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) return;
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) readJsonDocuments(root, child, output);
    else if (entry.isFile() && entry.name.endsWith('.json')) {
      output.set(child.slice(0, -'.json'.length).split(path.sep).join('/'), JSON.parse(fs.readFileSync(path.join(root, child), 'utf8')));
    }
  }
}

export function fixtureSiteDocuments(manifest, fixtureRoot = DEFAULT_FIXTURE_ROOT, { siteId = manifest.core_fixture.site_id, name = 'Typeroll E2E Core Site' } = {}) {
  const sourcePrefix = 'organizations/default/sites/default';
  const source = new Map();
  const sourceSiteDoc = path.join(fixtureRoot, `${sourcePrefix}.json`);
  if (!fs.existsSync(sourceSiteDoc)) throw new Error(`Core fixture site is missing at ${sourceSiteDoc}`);
  source.set(sourcePrefix, JSON.parse(fs.readFileSync(sourceSiteDoc, 'utf8')));
  readJsonDocuments(fixtureRoot, sourcePrefix, source);
  const targetPrefix = `organizations/${manifest.core_fixture.owner_org_id}/sites/${siteId}`;
  return new Map([...source].map(([documentPath, data]) => {
    const targetPath = `${targetPrefix}${documentPath.slice(sourcePrefix.length)}`;
    if (documentPath !== sourcePrefix) return [targetPath, data];

    // The reusable content fixture intentionally carries a realistic custom
    // domain. The permanent E2E site must never inherit that customer-facing
    // identity: it is served only on its dedicated fallback hostname.
    const site = {
      ...data,
      name,
      slug: siteId,
      staging_url: null,
    };
    delete site.domain;
    delete site.domain_alias;
    delete site.domain_status;
    delete site.domain_verified_at;
    delete site.domain_failure_reason;
    delete site.hosting_config;
    return [targetPath, site];
  }));
}

function fixtureDocumentPath(fixtureRoot, documentPath) {
  const absolute = path.resolve(fixtureRoot, `${documentPath}.json`);
  const root = path.resolve(fixtureRoot);
  if (!absolute.startsWith(`${root}${path.sep}`)) throw new Error('E2E fixture path escapes its root');
  return absolute;
}

/** The documents that give a local store the Core personas and their fixture site. */
export function localPersonaDocuments({ manifest = readPersonaManifest(), now = () => new Date() } = {}) {
  return new Map([
    ...fixtureSiteDocuments(manifest),
    // A second site of the owner organization that no site member may reach.
    ...(manifest.core_fixture.other_site_id
      ? fixtureSiteDocuments(manifest, DEFAULT_FIXTURE_ROOT, { siteId: manifest.core_fixture.other_site_id, name: 'Typeroll E2E Other Site' })
      : []),
    ...buildCoreIdentityDocuments(manifest, localPersonaCredentials(manifest), now),
  ]);
}

export function seedLocalPersonas({ fixtureRoot, manifest = readPersonaManifest(), now = () => new Date() }) {
  if (!fixtureRoot) throw new Error('A local E2E fixture root is required');
  const documents = localPersonaDocuments({ manifest, now });
  for (const [documentPath, data] of documents) {
    const output = fixtureDocumentPath(fixtureRoot, documentPath);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(data, null, 2)}\n`);
  }
  return { personaCount: corePersonas(manifest, 'local').length, documentCount: documents.size };
}

export function verifyLocalPersonas({ fixtureRoot, manifest = readPersonaManifest() }) {
  const credentials = localPersonaCredentials(manifest);
  const expected = buildCoreIdentityDocuments(manifest, credentials, () => new Date(0));
  const errors = [];
  for (const [documentPath, document] of expected) {
    const input = fixtureDocumentPath(fixtureRoot, documentPath);
    if (!fs.existsSync(input)) {
      errors.push(`${documentPath}: missing`);
      continue;
    }
    const actual = JSON.parse(fs.readFileSync(input, 'utf8'));
    for (const key of ['role', 'firebase_uid', 'permission', 'owner_org_id', 'shared_with_org_id', 'site_id', 'roles_enforced', 'user_id']) {
      if (key in document && actual[key] !== document[key]) errors.push(`${documentPath}: ${key} differs`);
    }
    if (Array.isArray(document.capabilities) && JSON.stringify(actual.capabilities) !== JSON.stringify(document.capabilities)) errors.push(`${documentPath}: capabilities differ`);
  }
  for (const siteId of [manifest.core_fixture.site_id, manifest.core_fixture.other_site_id].filter(Boolean)) {
    const sitePath = `organizations/${manifest.core_fixture.owner_org_id}/sites/${siteId}`;
    if (!fs.existsSync(fixtureDocumentPath(fixtureRoot, sitePath))) errors.push(`${sitePath}: missing`);
  }
  if (errors.length) throw new Error(`Local E2E persona verification failed:\n${errors.join('\n')}`);
  return { personaCount: corePersonas(manifest, 'local').length };
}

function remotePersonaAccounts(manifest, credentials) {
  return corePersonas(manifest, 'remote').map((persona) => ({
    persona: persona.id,
    uid: persona.uid,
    email: credentials[persona.id].email,
    password: credentials[persona.id].password,
    name: `E2E ${persona.id}`,
  }));
}

function coreSitePath(manifest) {
  return `organizations/${manifest.core_fixture.owner_org_id}/sites/${manifest.core_fixture.site_id}`;
}

export async function seedRemotePersonas({ services, env, manifest = readPersonaManifest(), now = () => new Date() }) {
  const credentials = remotePersonaCredentials(manifest, env);
  const documents = new Map([
    ...fixtureSiteDocuments(manifest),
    ...buildCoreIdentityDocuments(manifest, credentials, now),
    ...buildRemoteApiKeyDocuments(manifest, env, now),
  ]);
  await services.seed({
    personas: remotePersonaAccounts(manifest, credentials),
    documents: [...documents].map(([documentPath, data]) => ({ path: documentPath, data })),
  });
  return verifyRemotePersonas({ services, env, manifest });
}

export async function verifyRemotePersonas({ services, env, manifest = readPersonaManifest() }) {
  const credentials = remotePersonaCredentials(manifest, env);
  const identityDocuments = buildCoreIdentityDocuments(manifest, credentials, () => new Date(0));
  const apiKeyDocuments = buildRemoteApiKeyDocuments(manifest, env, () => new Date(0));
  const sitePath = coreSitePath(manifest);
  const pagePath = `${sitePath}/versions/main/pages/home`;
  const inspection = await services.inspect({
    personas: remotePersonaAccounts(manifest, credentials).map(({ name: _name, ...persona }) => persona),
    paths: [...identityDocuments.keys(), ...apiKeyDocuments.keys(), sitePath, pagePath],
  });
  const errors = [];
  for (const persona of corePersonas(manifest, 'remote')) {
    const user = inspection.personas.find((candidate) => candidate.uid === persona.uid);
    if (!user?.exists) {
      errors.push(`${persona.id}: account missing`);
      continue;
    }
    if (user.email !== credentials[persona.id].email.toLowerCase()) errors.push(`${persona.id}: email differs`);
    if (!user.testAccount) errors.push(`${persona.id}: test marker differs`);
    if (!user.emailVerified) errors.push(`${persona.id}: email not confirmed`);
    if (user.disabled) errors.push(`${persona.id}: account disabled`);
    if (!user.passwordValid) errors.push(`${persona.id}: password login failed`);
  }
  const compare = (expectedDocuments, keys) => {
    for (const [documentPath, expected] of expectedDocuments) {
      const actual = inspection.documents[documentPath];
      if (!actual) {
        errors.push(`${documentPath}: missing`);
        continue;
      }
      for (const key of keys) {
        if (key in expected && actual[key] !== expected[key]) errors.push(`${documentPath}: ${key} differs`);
      }
    }
  };
  compare(identityDocuments, ['role', 'firebase_uid', 'permission', 'owner_org_id', 'shared_with_org_id', 'site_id', 'roles_enforced', 'org_id']);
  compare(apiKeyDocuments, ['id', 'org_id', 'site_id', 'key_hash', 'is_test_credential']);
  const site = inspection.documents[sitePath];
  if (!site) errors.push(`${sitePath}: missing`);
  else {
    if (site.slug !== manifest.core_fixture.site_id) errors.push(`${sitePath}: slug differs`);
    if (site.domain) errors.push(`${sitePath}: domain must be empty`);
  }
  if (!inspection.documents[pagePath]) errors.push(`${pagePath}: missing`);
  if (errors.length) throw new Error(`Remote E2E persona verification failed:\n${errors.join('\n')}`);
  return { target: services.target, personaCount: corePersonas(manifest, 'remote').length };
}

/**
 * The seeding endpoint of a remote target. On Typeroll Cloud staging this is
 * the operator's token-gated `/api/e2e-personas` route, which forwards to the
 * portal's internal operator API; the portal itself accepts seeding only with
 * TYPEROLL_E2E_PERSONA_SEEDING=allow and only inside the E2E namespace.
 */
export function resolvePersonaEndpoint(env) {
  const raw = env.TYPEROLL_E2E_SEED_URL?.trim();
  if (!raw) throw new Error('TYPEROLL_E2E_SEED_URL must name the target\'s persona seeding endpoint');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('TYPEROLL_E2E_SEED_URL must be a URL');
  }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new Error('TYPEROLL_E2E_SEED_URL must use HTTPS');
  if (url.username || url.password || url.search || url.hash) throw new Error('TYPEROLL_E2E_SEED_URL must not carry credentials or a query');
  const token = env.TYPEROLL_E2E_SEED_TOKEN?.trim();
  if (!token || token.length < 32) throw new Error('TYPEROLL_E2E_SEED_TOKEN must be at least 32 characters');
  return { url: url.href, host: url.host, token };
}

export function createEndpointPersonaServices(env, fetchImpl = fetch) {
  const endpoint = resolvePersonaEndpoint(env);
  const call = async (action, payload) => {
    const response = await fetchImpl(endpoint.url, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${endpoint.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* reported below */ }
    if (response.status === 404) throw new Error(`Persona seeding is not available at ${endpoint.host} (missing route or wrong token)`);
    if (!response.ok || !body) throw new Error(`Persona ${action} at ${endpoint.host} returned ${response.status}${body?.error ? `: ${body.error}` : ''}`);
    return body;
  };
  return {
    target: endpoint.host,
    seed: (request) => call('seed', request),
    inspect: (request) => call('inspect', request),
  };
}

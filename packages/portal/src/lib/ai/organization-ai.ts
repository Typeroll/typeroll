// The Organization's own AI key and which of its Sites may use it.
//
// There is no platform-level AI key. An organization owner or admin adds an
// Anthropic API key and chooses its Sites: every Site, including future ones,
// or a list (none until chosen). Everything that calls the model on a Site's
// behalf — the built-in AI assistant and the AI workflows — resolves its
// client here for that Site's OWNER organization. A Site shared into another
// organization therefore uses its owner's key and allowlist.
//
// The assistant's second reader (lib/chat/review.ts) spends the same key, so
// the Organization can switch it off here: `review_changes`, on unless false.
// It also chooses a model family for the assistant and for the second reader
// (models.ts); the newest model of the family this release knows is used.
//
// Never gated on this: MCP, the public API, OAuth connections and API keys.
// External agents use their own model and change content through those.
//
// The key is write-only. It is verified with Anthropic before it is stored,
// sealed with the portal's secret encryption (secret-crypto.ts, bound to the
// organization id like publishing credentials), and only its last four
// characters ever leave the server. Errors and logs never carry it.

import { logSkipped } from '../runtime/error-log';
import Anthropic from '@anthropic-ai/sdk';
import { paths } from '@typeroll/shared';
import type { AiSiteAccess, OrganizationAiSettings, Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { decryptSecret, encryptSecret, isSecretCryptoConfigured } from '../secret-crypto';
import { MODEL_PROVIDERS, PRIMARY_PROVIDER, assistantFamily, familyInfo, familyModel, isModelFamily, modelFamilies, providerLabel, reviewFamily, type ModelFamily } from './models';

/** Portal page where an organization owner or admin manages the key. */
export const AI_SETTINGS_PATH = '/app/settings/ai-assistant';

/** Structured refusal code for AI features on a Site without access. */
export const AI_NOT_ENABLED_CODE = 'ai_not_enabled';

export const AI_NOT_ENABLED_MESSAGE =
  'The AI assistant is not enabled for this site. An organization owner or admin can add an Anthropic API key '
  + 'and allow this site under Organization settings → AI assistant. Your own AI agent can still edit the site '
  + 'through MCP or the API.';

const PROVIDER = 'anthropic' as const;
const ANTHROPIC_VERSION = '2023-06-01';
const VERIFY_TIMEOUT_MS = 10_000;
const MAX_SELECTED_SITES = 1000;

export interface AiScope {
  /** Organization that OWNS the Site — never the viewer's organization. */
  orgId: string;
  siteId: string;
}

export interface AiActor {
  /** User id, or `api-key:<prefix>` for an API key. */
  userId: string;
  email?: string;
}

export class AiSettingsError extends Error {
  constructor(message: string, public status = 400, public code?: string) {
    super(message);
    this.name = 'AiSettingsError';
  }
}

export const AI_NOT_ENABLED_FOR_NEW_SITES_MESSAGE =
  'Planning a new site with AI needs the AI assistant on new sites. An organization owner or admin can add an '
  + 'Anthropic API key and choose "All sites, including sites created later" under Organization settings → AI '
  + 'assistant, or create a blank site, allow it there and start site planning on it. Nothing was created.';

/** Thrown by AI helpers when the Site has no AI access. */
export class AiNotEnabledError extends Error {
  readonly code = AI_NOT_ENABLED_CODE;
  constructor(message = AI_NOT_ENABLED_MESSAGE) {
    super(message);
    this.name = 'AiNotEnabledError';
  }
}

function anthropicBaseUrl(): string {
  // The Anthropic SDK honours the same variable, so verification and use
  // always talk to the same endpoint (for example a compatible gateway).
  return (process.env.ANTHROPIC_BASE_URL?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
}

function seal(orgId: string, apiKey: string, provider: string = PROVIDER): string {
  return encryptSecret(JSON.stringify({ org_id: orgId, provider, api_key: apiKey }));
}

function open(orgId: string, sealed: string, provider: string = PROVIDER): string | null {
  try {
    const payload = JSON.parse(decryptSecret(sealed)) as { org_id?: string; provider?: string; api_key?: string };
    if (payload.org_id !== orgId || payload.provider !== provider || typeof payload.api_key !== 'string') return null;
    return payload.api_key;
  } catch {
    return null;
  }
}

function emptySettings(now: string, actor: AiActor): OrganizationAiSettings {
  return {
    provider: PROVIDER,
    encrypted_api_key: null,
    key_last4: null,
    key_set_by: null,
    key_set_by_email: null,
    key_set_at: null,
    key_verified_at: null,
    site_access: { mode: 'selected', site_ids: [] },
    updated_at: now,
    updated_by: actor.userId,
  };
}

export async function readAiSettings(orgId: string): Promise<OrganizationAiSettings | null> {
  return getStore().getDoc<OrganizationAiSettings>(paths.organizationAiSettings(orgId));
}

function normalizedAccess(access: AiSiteAccess | undefined): AiSiteAccess {
  if (access?.mode === 'all') return { mode: 'all', site_ids: [] };
  return { mode: 'selected', site_ids: Array.isArray(access?.site_ids) ? access!.site_ids.filter((id) => typeof id === 'string') : [] };
}

/** Pure check: a stored key, and the Site is covered by the access choice. */
export function settingsAllowSite(settings: OrganizationAiSettings | null, siteId: string): boolean {
  if (!settings?.encrypted_api_key || !siteId) return false;
  const access = normalizedAccess(settings.site_access);
  return access.mode === 'all' || access.site_ids.includes(siteId);
}

/**
 * Whether a Site created now would have AI access: a stored key and "all
 * sites". A selected list can never include a Site that does not exist yet.
 */
export function settingsCoverNewSites(settings: OrganizationAiSettings | null): boolean {
  return Boolean(settings?.encrypted_api_key) && normalizedAccess(settings!.site_access).mode === 'all';
}

/** Refuse AI work for a Site that is about to be created, before creating it. */
export async function requireAiForNewSite(orgId: string): Promise<void> {
  if (!settingsCoverNewSites(await readAiSettings(orgId))) throw new AiNotEnabledError(AI_NOT_ENABLED_FOR_NEW_SITES_MESSAGE);
}

/** Whether the built-in AI features are available on a Site. */
export async function isAiEnabledForSite(scope: AiScope): Promise<boolean> {
  return settingsAllowSite(await readAiSettings(scope.orgId), scope.siteId);
}

/** The owner organization's key when this Site may use it; otherwise null. */
export async function resolveAnthropicKey(scope: AiScope): Promise<string | null> {
  const settings = await readAiSettings(scope.orgId);
  if (!settingsAllowSite(settings, scope.siteId)) return null;
  const key = open(scope.orgId, settings!.encrypted_api_key!);
  if (!key) {
    // Typically a changed INTEGRATIONS_SECRET_KEY. The admin re-enters the key.
    console.warn(`[ai] The stored AI key for organization ${scope.orgId} could not be opened; AI stays off until it is saved again.`);
    return null;
  }
  return key;
}

/** The model providers an Organization may add a key of its own for, beside the one that switches AI on. */
export const EXTRA_PROVIDERS = MODEL_PROVIDERS.filter(provider => provider.id !== PRIMARY_PROVIDER);

/** Whether the Organization holds a key for a provider's models. */
export function settingsHaveProvider(settings: OrganizationAiSettings | null, provider: string): boolean {
  if (!settings?.encrypted_api_key) return false;
  return provider === PRIMARY_PROVIDER || Boolean(settings.provider_keys?.[provider]?.encrypted_api_key);
}

/** The owner organization's key for a provider when this Site may use AI; otherwise null. */
export async function resolveProviderKey(scope: AiScope, provider: string): Promise<string | null> {
  if (provider === PRIMARY_PROVIDER) return resolveAnthropicKey(scope);
  const settings = await readAiSettings(scope.orgId);
  const sealed = settingsAllowSite(settings, scope.siteId) ? settings!.provider_keys?.[provider]?.encrypted_api_key : null;
  return sealed ? open(scope.orgId, sealed, provider) : null;
}

/** Anthropic client for a Site, or null when the Site has no AI access. */
export async function getAnthropicForSite(scope: AiScope): Promise<Anthropic | null> {
  const key = await resolveAnthropicKey(scope);
  return key ? new Anthropic({ apiKey: key }) : null;
}

/** Owner-org check usable when a caller only knows the owner and the Site. */
export async function canUseAiChat(scope: AiScope, permission: 'read' | 'write' | 'admin'): Promise<boolean> {
  if (permission === 'read') return false;
  return isAiEnabledForSite(scope);
}

// ─── Verification ────────────────────────────────────────────────────────

export type KeyVerification =
  | { ok: true }
  | { ok: false; reason: 'rejected' | 'unreachable'; status?: number };

/**
 * Ask Anthropic whether the key authenticates, with the cheapest
 * authenticated request (list one model). 401/403 means the key is wrong;
 * anything else that is not a success means it could not be verified.
 */
export async function verifyAnthropicKey(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<KeyVerification> {
  let response: Response;
  try {
    response = await fetchImpl(`${anthropicBaseUrl()}/v1/models?limit=1`, {
      method: 'GET',
      headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION, accept: 'application/json' },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
  } catch (error) {
    logSkipped('organization-ai/verifyAnthropicKey/fetchImpl', error);
    return { ok: false, reason: 'unreachable' };
  }
  // The body is not needed and may be large; never echo it either.
  try { await response.body?.cancel(); } catch { /* ignore */ }
  if (response.ok) return { ok: true };
  if (response.status === 401 || response.status === 403) return { ok: false, reason: 'rejected', status: response.status };
  return { ok: false, reason: 'unreachable', status: response.status };
}

const PROVIDER_API: Record<string, { base(): string; headers(key: string): Record<string, string> }> = {
  openai: {
    base: () => (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    headers: key => ({ authorization: `Bearer ${key}` }),
  },
};

/** As verifyAnthropicKey, for another provider: the cheapest authenticated request (list models). */
export async function verifyProviderKey(provider: string, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<KeyVerification> {
  const api = PROVIDER_API[provider];
  if (!api) return { ok: false, reason: 'unreachable' };
  let response: Response;
  try {
    response = await fetchImpl(`${api.base()}/models`, { method: 'GET', headers: { ...api.headers(apiKey), accept: 'application/json' }, signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS) });
  } catch (error) {
    logSkipped('organization-ai/verifyProviderKey/fetchImpl', error);
    return { ok: false, reason: 'unreachable' };
  }
  try { await response.body?.cancel(); } catch { /* ignore */ }
  if (response.ok) return { ok: true };
  if (response.status === 401 || response.status === 403) return { ok: false, reason: 'rejected', status: response.status };
  return { ok: false, reason: 'unreachable', status: response.status };
}

function extraProvider(provider: unknown) {
  const spec = EXTRA_PROVIDERS.find(item => item.id === provider);
  if (!spec || !PROVIDER_API[spec.id]) throw new AiSettingsError(`Unknown model provider. Keys can be added for: ${EXTRA_PROVIDERS.map(item => item.id).join(', ')}.`, 404, 'unknown_ai_provider');
  return spec;
}

/**
 * Verify and store the Organization's key for another provider's models
 * (for example OpenAI). The Organization's Anthropic key stays what switches
 * AI on and which Sites have it; this key only adds that provider's model
 * families to choose from. Nothing is stored unless the provider accepted it.
 */
export async function setProviderKey(orgId: string, provider: unknown, actor: AiActor, input: unknown, fetchImpl: typeof fetch = fetch): Promise<AiSettingsSummary> {
  const spec = extraProvider(provider);
  const apiKey = typeof input === 'string' ? input.trim() : '';
  if (!apiKey) throw new AiSettingsError(`Enter an ${spec.label} API key.`, 400, 'api_key_required');
  if (apiKey.length < 20 || apiKey.length > 512 || /\s|[\x00-\x1f\x7f]/.test(apiKey)) {
    throw new AiSettingsError(`This does not look like an ${spec.label} API key. Copy the whole key from the ${spec.keyHint}.`, 400, 'api_key_invalid_format');
  }
  if (!isSecretCryptoConfigured()) {
    throw new AiSettingsError('This server cannot store secrets yet: INTEGRATIONS_SECRET_KEY is not configured. Ask the server operator to set it.', 503, 'encryption_unavailable');
  }
  const current = await readAiSettings(orgId);
  if (!current?.encrypted_api_key) throw new AiSettingsError(`Add an Anthropic API key before an ${spec.label} key.`, 409, 'ai_key_required');
  const verification = await verifyProviderKey(spec.id, apiKey, fetchImpl);
  if (!verification.ok) {
    if (verification.reason === 'rejected') throw new AiSettingsError(`${spec.label} rejected this API key. Check that the key is active and copied in full. Nothing was saved.`, 422, 'ai_key_rejected');
    throw new AiSettingsError(`${spec.label} could not be reached to verify the key${verification.status ? ` (HTTP ${verification.status})` : ''}. Nothing was saved. Try again in a moment.`, 502, 'ai_key_unverified');
  }
  const now = new Date().toISOString();
  await getStore().updateDoc(paths.organizationAiSettings(orgId), {
    provider_keys: { ...(current.provider_keys ?? {}), [spec.id]: { encrypted_api_key: seal(orgId, apiKey, spec.id), key_last4: apiKey.slice(-4), set_by: actor.userId, set_by_email: actor.email || null, set_at: now } },
    updated_at: now, updated_by: actor.userId,
  });
  return aiSettingsSummary(orgId);
}

/** Remove another provider's key. A model family of that provider goes back to the default. */
export async function removeProviderKey(orgId: string, provider: unknown, actor: AiActor): Promise<AiSettingsSummary> {
  const spec = extraProvider(provider);
  const current = await readAiSettings(orgId);
  if (current?.provider_keys?.[spec.id]) {
    const { [spec.id]: _removed, ...rest } = current.provider_keys;
    const stale = (family: unknown) => familyInfo(family)?.provider === spec.id;
    const { assistant_model_family: assistant, review_model_family: review, ...kept } = current;
    await getStore().setDoc(paths.organizationAiSettings(orgId), {
      ...kept, provider_keys: rest,
      ...(assistant && !stale(assistant) ? { assistant_model_family: assistant } : {}),
      ...(review && !stale(review) ? { review_model_family: review } : {}),
      updated_at: new Date().toISOString(), updated_by: actor.userId,
    });
  }
  return aiSettingsSummary(orgId);
}

function parseApiKey(input: unknown): string {
  const key = typeof input === 'string' ? input.trim() : '';
  if (!key) throw new AiSettingsError('Enter an Anthropic API key.', 400, 'api_key_required');
  if (key.length < 20 || key.length > 512 || /\s|[\x00-\x1f\x7f]/.test(key)) {
    throw new AiSettingsError('This does not look like an Anthropic API key. Copy the whole key from the Anthropic Console; it starts with sk-ant-.', 400, 'api_key_invalid_format');
  }
  return key;
}

// ─── Mutations (owner/admin authorization is the caller's job) ──────────

/**
 * Verify and store the Organization's key. Nothing is stored unless
 * Anthropic accepted the key: a rejected key is refused with
 * `ai_key_rejected`, and when Anthropic cannot be reached the save is
 * refused with `ai_key_unverified` instead of storing an unverified key.
 * Replacing a key keeps the current Site access and the second-check choice;
 * a first key starts with no Sites selected and the second check on.
 */
export async function setAiKey(orgId: string, actor: AiActor, input: unknown, fetchImpl: typeof fetch = fetch): Promise<AiSettingsSummary> {
  const apiKey = parseApiKey(input);
  if (!isSecretCryptoConfigured()) {
    throw new AiSettingsError('This server cannot store secrets yet: INTEGRATIONS_SECRET_KEY is not configured. Ask the server operator to set it.', 503, 'encryption_unavailable');
  }
  const verification = await verifyAnthropicKey(apiKey, fetchImpl);
  if (!verification.ok) {
    if (verification.reason === 'rejected') {
      throw new AiSettingsError('Anthropic rejected this API key. Check that the key is active in the Anthropic Console and copied in full. Nothing was saved.', 422, 'ai_key_rejected');
    }
    throw new AiSettingsError(
      `Anthropic could not be reached to verify the key${verification.status ? ` (HTTP ${verification.status})` : ''}. Nothing was saved. Try again in a moment.`,
      502,
      'ai_key_unverified',
    );
  }
  const now = new Date().toISOString();
  const current = await readAiSettings(orgId);
  const keepAccess = current?.encrypted_api_key ? normalizedAccess(current.site_access) : { mode: 'selected' as const, site_ids: [] };
  const next: OrganizationAiSettings = {
    ...emptySettings(now, actor),
    encrypted_api_key: seal(orgId, apiKey),
    key_last4: apiKey.slice(-4),
    key_set_by: actor.userId,
    key_set_by_email: actor.email || null,
    key_set_at: now,
    key_verified_at: now,
    site_access: keepAccess,
    ...(current?.encrypted_api_key && current.review_changes === false ? { review_changes: false } : {}),
    ...(current?.encrypted_api_key && isModelFamily(current.assistant_model_family) ? { assistant_model_family: current.assistant_model_family } : {}),
    ...(current?.encrypted_api_key && isModelFamily(current.review_model_family) ? { review_model_family: current.review_model_family } : {}),
    ...(current?.encrypted_api_key && current.provider_keys ? { provider_keys: current.provider_keys } : {}),
  };
  await getStore().setDoc(paths.organizationAiSettings(orgId), next);
  return aiSettingsSummary(orgId);
}

/** Remove the key. AI turns off on every Site; Site access, the second check and the model choice start over. */
export async function removeAiKey(orgId: string, actor: AiActor): Promise<AiSettingsSummary> {
  await getStore().setDoc(paths.organizationAiSettings(orgId), emptySettings(new Date().toISOString(), actor));
  return aiSettingsSummary(orgId);
}

/** Parse `{ mode: 'all' }` or `{ mode: 'selected', site_ids: [...] }`. */
export function parseSiteAccess(input: unknown): AiSiteAccess {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  if (body.mode === 'all') return { mode: 'all', site_ids: [] };
  if (body.mode !== 'selected') {
    throw new AiSettingsError('site_access.mode must be "all" (every Site, including future ones) or "selected".', 400, 'invalid_site_access');
  }
  if (!Array.isArray(body.site_ids) || body.site_ids.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new AiSettingsError('site_ids must be an array of Site ids when mode is "selected".', 400, 'invalid_site_access');
  }
  const ids = [...new Set((body.site_ids as string[]).map((id) => id.trim()))];
  if (ids.length > MAX_SELECTED_SITES) throw new AiSettingsError(`Select at most ${MAX_SELECTED_SITES} Sites, or choose all Sites.`, 400, 'invalid_site_access');
  return { mode: 'selected', site_ids: ids.sort() };
}

/** Choose which of the Organization's own Sites may use its key. */
export async function setAiSiteAccess(orgId: string, actor: AiActor, input: unknown): Promise<AiSettingsSummary> {
  const access = parseSiteAccess(input);
  const current = await readAiSettings(orgId);
  if (!current?.encrypted_api_key) {
    throw new AiSettingsError('Add an Anthropic API key before choosing Sites.', 409, 'ai_key_required');
  }
  if (access.mode === 'selected' && access.site_ids.length) {
    // Only Sites this Organization owns. A Site shared in uses its owner's key.
    const owned = new Set((await getStore().listDocs<Site>(paths.sites(orgId))).map((site) => site.id));
    const unknown = access.site_ids.filter((id) => !owned.has(id));
    if (unknown.length) {
      throw new AiSettingsError(`These are not Sites of this Organization: ${unknown.slice(0, 10).join(', ')}.`, 400, 'unknown_site');
    }
  }
  await getStore().updateDoc(paths.organizationAiSettings(orgId), {
    site_access: access,
    updated_at: new Date().toISOString(),
    updated_by: actor.userId,
  });
  return aiSettingsSummary(orgId);
}

/** Whether the second reader of the assistant's changes runs: on unless switched off. */
export function settingsReviewChanges(settings: OrganizationAiSettings | null): boolean {
  return settings?.review_changes !== false;
}

/** Parse `{ review_changes: boolean }`; nothing else is accepted. */
export function parseAiReview(input: unknown): boolean {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const keys = Object.keys(body);
  if (typeof body.review_changes !== 'boolean' || keys.length !== 1) {
    throw new AiSettingsError('Send { "review_changes": true } or { "review_changes": false }.', 400, 'invalid_review_changes');
  }
  return body.review_changes;
}

/**
 * Switch the second check of the assistant's changes on or off. It runs on
 * the Organization's key, so there is nothing to choose without one.
 */
export async function setAiReview(orgId: string, actor: AiActor, input: unknown): Promise<AiSettingsSummary> {
  const reviewChanges = parseAiReview(input);
  const current = await readAiSettings(orgId);
  if (!current?.encrypted_api_key) {
    throw new AiSettingsError('Add an Anthropic API key before changing the second check.', 409, 'ai_key_required');
  }
  await getStore().updateDoc(paths.organizationAiSettings(orgId), {
    review_changes: reviewChanges,
    updated_at: new Date().toISOString(),
    updated_by: actor.userId,
  });
  return aiSettingsSummary(orgId);
}

export interface AiModelsInput { assistant?: ModelFamily; review?: ModelFamily }

/** Parse `{ assistant?: family, review?: family }` with at least one of them; nothing else is accepted. */
export function parseAiModels(input: unknown): AiModelsInput {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const keys = Object.keys(body);
  const families = modelFamilies().filter((family) => family.current).map((family) => `"${family.id}"`).join(', ');
  if (!keys.length || keys.some((key) => (key !== 'assistant' && key !== 'review') || !isModelFamily(body[key]))) {
    throw new AiSettingsError(`Send "assistant", "review" or both, each one of ${families}.`, 400, 'invalid_model_family');
  }
  return {
    ...(isModelFamily(body.assistant) ? { assistant: body.assistant } : {}),
    ...(isModelFamily(body.review) ? { review: body.review } : {}),
  };
}

/**
 * Choose the model family of the assistant, of the second check, or both. A
 * family not named keeps its choice. The models run on the Organization's
 * key, so there is nothing to choose without one.
 */
export async function setAiModels(orgId: string, input: unknown, actor: AiActor): Promise<AiSettingsSummary> {
  const models = parseAiModels(input);
  const current = await readAiSettings(orgId);
  if (!current?.encrypted_api_key) {
    throw new AiSettingsError('Add an Anthropic API key before choosing models.', 409, 'ai_key_required');
  }
  for (const family of [models.assistant, models.review]) {
    const provider = family ? familyInfo(family)!.provider : PRIMARY_PROVIDER;
    if (!settingsHaveProvider(current, provider)) {
      throw new AiSettingsError(`Add an ${providerLabel(provider)} API key before choosing ${familyInfo(family)!.label}.`, 409, 'ai_provider_key_required');
    }
  }
  await getStore().updateDoc(paths.organizationAiSettings(orgId), {
    ...(models.assistant ? { assistant_model_family: models.assistant } : {}),
    ...(models.review ? { review_model_family: models.review } : {}),
    updated_at: new Date().toISOString(),
    updated_by: actor.userId,
  });
  return aiSettingsSummary(orgId);
}

// ─── Public projection ───────────────────────────────────────────────────

export interface AiModelChoice {
  family: ModelFamily;
  /** The model id the family stands for in this release. */
  model: string;
  name: string;
}

export interface AiModelFamilyOption {
  id: ModelFamily;
  label: string;
  /** The provider whose key the family runs on, and whether the Organization holds that key. */
  provider: string;
  provider_label: string;
  available: boolean;
  model: string;
  name: string;
  /** List price in US dollars per million tokens. */
  price: { input: number; output: number };
}

function modelChoice(family: ModelFamily): AiModelChoice {
  const { id, name } = familyModel(family);
  return { family, model: id, name };
}

export interface AiSettingsSummary {
  provider: 'anthropic';
  configured: boolean;
  /** Masked key metadata. The key itself is never returned. */
  key: {
    last4: string;
    verified: true;
    verified_at: string | null;
    set_at: string | null;
    set_by: string | null;
    set_by_email: string | null;
  } | null;
  site_access: AiSiteAccess;
  /**
   * Whether a second, small model reads the assistant's changes once per
   * message that changed something. On by default; never edits or blocks.
   */
  review_changes: boolean;
  /**
   * The chosen model family of the assistant and of the second check, with
   * the model each stands for in this release, and the families to choose from.
   */
  models: { assistant: AiModelChoice; review: AiModelChoice; families: AiModelFamilyOption[] };
  /** Other providers the Organization may add a key for, to choose their model families. Keys are never returned. */
  providers: Array<{ id: string; label: string; key_hint: string; configured: boolean; key: { last4: string; set_at: string | null; set_by: string | null; set_by_email: string | null } | null }>;
  /** The Organization's own Sites and whether each has the AI assistant. */
  sites: Array<{ id: string; name: string; ai_enabled: boolean }>;
  encryption_available: boolean;
  settings_path: string;
}

/** The only shape of these settings that may leave the server. */
export async function aiSettingsSummary(orgId: string): Promise<AiSettingsSummary> {
  const settings = await readAiSettings(orgId);
  const configured = Boolean(settings?.encrypted_api_key);
  const sites = await getStore().listDocs<Site>(paths.sites(orgId));
  const has = (provider: string) => settingsHaveProvider(settings, provider);
  const held = configured ? [settings!.assistant_model_family, settings!.review_model_family] : [];
  return {
    provider: PROVIDER,
    configured,
    key: configured ? {
      last4: settings!.key_last4 ?? '',
      verified: true,
      verified_at: settings!.key_verified_at ?? null,
      set_at: settings!.key_set_at ?? null,
      set_by: settings!.key_set_by ?? null,
      set_by_email: settings!.key_set_by_email ?? null,
    } : null,
    site_access: configured ? normalizedAccess(settings!.site_access) : { mode: 'selected', site_ids: [] },
    review_changes: configured ? settingsReviewChanges(settings) : true,
    models: {
      assistant: modelChoice(assistantFamily(configured ? settings : null, has)),
      review: modelChoice(reviewFamily(configured ? settings : null, has)),
      // The newest generation of each provider, and an older family while it is the one chosen.
      families: modelFamilies().filter((family) => family.current || held.includes(family.id)).map(({ id, label, provider, model }) => ({
        id, label, provider, provider_label: providerLabel(provider), available: provider === PRIMARY_PROVIDER || has(provider),
        model: model.id, name: model.name, price: { input: model.price.input, output: model.price.output },
      })),
    },
    providers: EXTRA_PROVIDERS.map((provider) => {
      const key = configured ? settings!.provider_keys?.[provider.id] : undefined;
      return { id: provider.id, label: provider.label, key_hint: provider.keyHint, configured: Boolean(key?.encrypted_api_key),
        key: key?.encrypted_api_key ? { last4: key.key_last4 ?? '', set_at: key.set_at ?? null, set_by: key.set_by ?? null, set_by_email: key.set_by_email ?? null } : null };
    }),
    sites: sites
      .map((site) => ({ id: site.id, name: site.name || site.id, ai_enabled: settingsAllowSite(settings, site.id) }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    encryption_available: isSecretCryptoConfigured(),
    settings_path: AI_SETTINGS_PATH,
  };
}

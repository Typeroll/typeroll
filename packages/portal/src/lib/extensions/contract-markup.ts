// Default markup for app contract mounts, collected while a publication is
// frozen (both runners, after build derivations).
//
// Every contract mount of the site (component, variant, page language) is
// collected from the projected publication, each app is called once per
// declared `default_markup` path with all of its mounts, and the answer is
// frozen as `extension_markup` (shared/extension-markup.ts writes it into the
// built pages). A publication retries transient network failures (DNS,
// connection, timeout, HTTP 408/429/5xx) a few times with a short backoff.
// The frozen value doubles as the fallback store: when an app still does not
// answer, or answers something invalid, the previous publication's markup,
// files and styles for those mounts are reused with a non-blocking warning on
// the job. A mount the previous publication cannot fill fails the publication
// (fail closed) instead of publishing an empty app component. A preview asks
// the same way for the mounts of the page it renders (preview-markup.ts),
// without retries, and never fails on it. An impact estimate asks for every
// mount once, without retries, and never fails either (estimateExtensionMarkup).

import { logSkipped } from '../runtime/error-log';
import { createHash } from 'node:crypto';
import {
  EXTENSION_DEFAULT_VARIANT,
  EXTENSION_MARKUP_FORMAT,
  extensionContractVariant,
  extensionMarkupKey,
  isExtensionAssetPath,
  paths,
  type ExtensionInstallation,
  type ExtensionRuntimeSnapshot,
  type ExtensionVersion,
  type FrozenExtensionAsset,
  type FrozenExtensionMarkup,
  type FrozenExtensionMarkupApp,
} from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { pagePathSegment } from '../site-urls';
import { componentContext, type FrozenAddresses } from '../app-files/component-context';
import { callContractApp, ContractCallError } from './contract-calls';

export const MAX_MARKUP_BYTES = 256 * 1024;
export const MAX_ASSET_BYTES = 2 * 1024 * 1024;
export const MAX_APP_ASSET_BYTES = 10 * 1024 * 1024;
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ASSET_TYPES = new Set(['text/javascript', 'application/javascript', 'text/css', 'application/json', 'image/svg+xml', 'image/png', 'image/webp', 'font/woff2']);

export interface Mount { key: string; component_id: string; variant: string; language: string }

export const LANGUAGE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;
const language = (value: unknown, fallback: string) => typeof value === 'string' && LANGUAGE.test(value) ? value : fallback;

/** Where a mount is used, for error messages: `{installation id}\n{mount key}` → page paths and global content. */
export type MountLocations = Map<string, string[]>;
const locationKey = (installationId: string, key: string) => `${installationId}\n${key}`;

const GLOBAL_CONTENT: Record<string, string> = { partials: 'partial', pageTemplates: 'page template', blockTypes: 'block type', contentTypes: 'content type' };

function pageLocation(page: any): string {
  try { return `/${pagePathSegment(page)}`; } catch { return typeof page?.id === 'string' ? `page ${page.id}` : 'a page'; }
}

/** Every contract mount in the frozen content, keyed by installation. Global content (partials, templates) mounts in every site language. */
export function collectContractMounts(
  frozen: Record<string, any>,
  snapshot: Pick<ExtensionRuntimeSnapshot, 'installations'>,
): { mounts: Map<string, Map<string, Mount>>; defaultLanguage: string; locations: MountLocations } {
  const byBlockType = new Map<string, { installation: string; component: string }>();
  for (const installation of snapshot.installations ?? []) {
    for (const component of installation.components ?? []) {
      if (component.render_mode === 'contract_component') byBlockType.set(component.block_type_id, { installation: installation.installation_id, component: component.id });
    }
  }
  const defaultLanguage = language(frozen.settings?.language, 'en');
  const languages = new Set([defaultLanguage, ...(frozen.pages ?? []).map((page: any) => language(page?.language, defaultLanguage)),
    ...(frozen.settings?.language_sections ?? []).map((section: any) => language(section?.language, defaultLanguage))]);
  const mounts = new Map<string, Map<string, Mount>>();
  const locations: MountLocations = new Map();
  let location = '';
  const add = (blockTypeId: string, rawVariant: unknown, inLanguages: Iterable<string>) => {
    const found = byBlockType.get(blockTypeId);
    if (!found) return;
    const variant = extensionContractVariant(rawVariant);
    const forApp = mounts.get(found.installation) ?? new Map<string, Mount>();
    mounts.set(found.installation, forApp);
    for (const lang of inLanguages) {
      const key = extensionMarkupKey(found.component, variant, lang);
      forApp.set(key, { key, component_id: found.component, variant, language: lang });
      const where = locations.get(locationKey(found.installation, key)) ?? [];
      if (!where.includes(location)) where.push(location);
      locations.set(locationKey(found.installation, key), where);
    }
  };
  const directive = /<x-extension\b([^>]*)>/gi;
  const walk = (value: unknown, inLanguages: Iterable<string>, depth = 0): void => {
    if (depth > 64 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      if (!value.includes('<x-extension')) return;
      for (const match of value.matchAll(directive)) {
        const attrs = match[1]!;
        const block = /\bblock\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        const variant = /\bvariant\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        if (block) add((block[1] ?? block[2] ?? '').trim(), variant ? variant[1] ?? variant[2] : undefined, inLanguages);
      }
      return;
    }
    if (Array.isArray(value)) { for (const item of value) walk(item, inLanguages, depth + 1); return; }
    if (typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (typeof record.type === 'string' && byBlockType.has(record.type)) {
      add(record.type, (record.data as Record<string, unknown> | undefined)?.variant, inLanguages);
    }
    for (const child of Object.values(record)) walk(child, inLanguages, depth + 1);
  };
  for (const page of frozen.pages ?? []) {
    location = pageLocation(page);
    walk(page, [language(page?.language, defaultLanguage)]);
  }
  for (const [field, label] of Object.entries(GLOBAL_CONTENT)) {
    for (const entry of Array.isArray(frozen[field]) ? frozen[field] : frozen[field] ? [frozen[field]] : []) {
      location = `${label} ${typeof entry?.name === 'string' && entry.name ? entry.name : typeof entry?.id === 'string' ? entry.id : ''}`.trim();
      walk(entry, languages);
    }
  }
  return { mounts, defaultLanguage, locations };
}

/** Validate an app's answer for one call; throws on anything Core cannot freeze. */
export function frozenAppMarkup(extensionId: string, requested: Mount[], data: Record<string, unknown>): FrozenExtensionMarkupApp {
  if (!data.markup || typeof data.markup !== 'object' || Array.isArray(data.markup)) throw new Error('The app returned no markup object');
  if (data.assets !== undefined && (!Array.isArray(data.assets) || data.assets.length > 100)) throw new Error('assets must be an array of at most 100 files');
  const segment = extensionId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'app';
  const byName = new Map<string, FrozenExtensionAsset & { sha256: string }>();
  let total = 0;
  for (const raw of (data.assets ?? []) as unknown[]) {
    const asset = raw as { name?: unknown; content_type?: unknown; body_base64?: unknown };
    if (typeof asset?.name !== 'string' || !ASSET_NAME.test(asset.name) || asset.name.includes('..')) throw new Error('An asset name must be a simple file name');
    if (typeof asset.content_type !== 'string' || !ASSET_TYPES.has(asset.content_type)) throw new Error(`Asset ${asset.name} has an unsupported content type`);
    if (typeof asset.body_base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(asset.body_base64)) throw new Error(`Asset ${asset.name} is not base64`);
    const bytes = Buffer.from(asset.body_base64, 'base64');
    if (bytes.byteLength > MAX_ASSET_BYTES) throw new Error(`Asset ${asset.name} exceeds ${MAX_ASSET_BYTES / 1024 / 1024} MiB`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const existing = byName.get(asset.name);
    if (existing) {
      if (existing.sha256 !== sha256) throw new Error(`Asset ${asset.name} is returned twice with different content`);
      continue;
    }
    total += bytes.byteLength;
    if (total > MAX_APP_ASSET_BYTES) throw new Error(`Assets exceed ${MAX_APP_ASSET_BYTES / 1024 / 1024} MiB per build`);
    byName.set(asset.name, { path: `/_assets/apps/${segment}/${sha256.slice(0, 16)}/${asset.name}`, content_type: asset.content_type, body_base64: bytes.toString('base64'), sha256 });
  }
  const rewrite = (html: string) => html.replace(/\{\{asset:([A-Za-z0-9][A-Za-z0-9._-]{0,127})\}\}/g, (whole, name: string) => byName.get(name)?.path ?? whole);
  const keys = new Set(requested.map((mount) => mount.key));
  const markup: Record<string, string> = {};
  for (const [key, html] of Object.entries(data.markup as Record<string, unknown>)) {
    if (!keys.has(key)) continue;
    if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_MARKUP_BYTES) throw new Error(`Markup for ${key} must be a string of at most ${MAX_MARKUP_BYTES / 1024} KiB`);
    markup[key] = rewrite(html);
  }
  if (data.styles !== undefined && (!Array.isArray(data.styles) || data.styles.length > 20)) throw new Error('styles must be an array of at most 20 asset names');
  const styles = ((data.styles ?? []) as unknown[]).map((name) => {
    const asset = typeof name === 'string' ? byName.get(name) : undefined;
    if (!asset || asset.content_type !== 'text/css') throw new Error(`Style ${String(name)} must name a returned text/css asset`);
    return asset.path;
  });
  return { extension_id: extensionId, markup, assets: [...byName.values()].map(({ sha256: _sha, ...asset }) => asset), styles: [...new Set(styles)] };
}

function mergeApp(target: FrozenExtensionMarkupApp, source: FrozenExtensionMarkupApp): void {
  Object.assign(target.markup, source.markup);
  for (const asset of source.assets) if (!target.assets.some((existing) => existing.path === asset.path)) target.assets.push(asset);
  for (const style of source.styles) if (!target.styles.includes(style)) target.styles.push(style);
}

/** The previous publication's frozen entry for an app, limited to the mounts asked for now. */
function previousApp(prior: FrozenExtensionMarkup | undefined, installationId: string, requested: Mount[]): FrozenExtensionMarkupApp | null {
  const app = prior?.format === EXTENSION_MARKUP_FORMAT ? prior.apps?.[installationId] : undefined;
  if (!app) return null;
  const markup = Object.fromEntries(requested.filter((mount) => typeof app.markup?.[mount.key] === 'string').map((mount) => [mount.key, app.markup[mount.key]!]));
  return { extension_id: app.extension_id, markup, assets: (app.assets ?? []).filter((asset) => isExtensionAssetPath(asset.path)), styles: (app.styles ?? []).filter(isExtensionAssetPath) };
}

export type ContractMarkupRequest = (
  installation: ExtensionInstallation, release: ExtensionVersion, path: string, body: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

const markupRequest = (frozen?: FrozenAddresses): ContractMarkupRequest => async (installation, release, path, body) => {
  const context = await componentContext(installation, release, frozen);
  return callContractApp(installation, release, 'default_markup', path, { ...body, ...context }, { requestBytes: (context ? 2 : 1) * 1024 * 1024, responseBytes: 16 * 1024 * 1024 });
};
const defaultRequest = markupRequest();

/** One app call's validated answer for the mounts it was asked about. */
export type ContractMarkupAnswer = (
  installation: ExtensionInstallation, release: ExtensionVersion, path: string, requested: Mount[],
) => Promise<FrozenExtensionMarkupApp>;

export function validatedAnswer(extensionId: string, request: ContractMarkupRequest): ContractMarkupAnswer {
  return async (installation, release, path, requested) => frozenAppMarkup(extensionId, requested,
    await request(installation, release, path, { mounts: requested.map(({ key, component_id, variant, language }) => ({ key, component_id, variant, language })) }));
}

const TRANSIENT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENODATA', 'ESERVFAIL', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED',
  'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'dns_failed']);
const TRANSIENT_MESSAGE = /\b(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED)\b/;

/**
 * A failure another attempt may not repeat: name resolution (an app's new
 * hostname can miss briefly after a deploy), connection, timeout, or HTTP
 * 408/429/5xx. Invalid answers and other HTTP errors are not retried.
 */
export function isTransientMarkupFailure(error: unknown): boolean {
  if (error instanceof ContractCallError) return error.transient;
  const failure = error as { name?: unknown; code?: unknown; message?: unknown; cause?: { code?: unknown } } | null;
  if (!failure || typeof failure !== 'object') return false;
  if (failure.name === 'AbortError' || failure.name === 'TimeoutError') return true;
  if (TRANSIENT_CODES.has(String(failure.code)) || TRANSIENT_CODES.has(String(failure.cause?.code))) return true;
  // undici reports network failures as TypeError('fetch failed') with the reason in `cause`.
  if (error instanceof TypeError && failure.message === 'fetch failed') return true;
  return typeof failure.message === 'string' && TRANSIENT_MESSAGE.test(failure.message);
}

/** Pauses between attempts of one publication call: four attempts within about six seconds. */
export const PUBLICATION_RETRY_DELAYS_MS = [500, 1500, 4000];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A mount the app could not fill and no earlier publication covers. */
export interface MissingContractMarkup { installation_id: string; extension_id: string; component_id: string; variant: string; language: string; locations: string[]; reason: string }

/** Thrown instead of publishing empty app components; the live site keeps serving. */
export class ContractMarkupUnavailableError extends ConnectionError {
  constructor(readonly missing: MissingContractMarkup[]) {
    const [first] = missing;
    const where = (item: MissingContractMarkup) => item.locations.length ? item.locations.slice(0, 3).join(', ') + (item.locations.length > 3 ? ` and ${item.locations.length - 3} more` : '') : 'the site';
    const others = missing.length - 1;
    super(`The app ${first!.extension_id} could not provide the default markup of component ${first!.component_id}` +
      `${first!.variant === EXTENSION_DEFAULT_VARIANT ? '' : ` (variant ${first!.variant})`} on ${where(first!)}: ${first!.reason}.` +
      `${others ? ` ${others} other app ${others === 1 ? 'mount is' : 'mounts are'} affected too.` : ''}` +
      ' The publication stopped instead of publishing empty app components; the live site has not changed. Publish again once the app answers.',
    502, 'extension_default_markup_unavailable', { missing_extension_markup: missing.slice(0, 20) });
    this.name = 'ContractMarkupUnavailableError';
  }
}

/**
 * Call each app once per declared `default_markup` path for its mounts.
 * Transient failures are retried after each of `retryDelaysMs`; what still
 * fails falls back to `prior`. With `failClosed`, a mount neither the app nor
 * `prior` fills throws ContractMarkupUnavailableError; otherwise it stays
 * empty with a warning.
 */
export async function requestContractMarkup(args: {
  orgId: string;
  siteId: string;
  mounts: Map<string, Map<string, Mount>>;
  defaultLanguage: string;
  snapshot: Pick<ExtensionRuntimeSnapshot, 'installations'>;
  prior?: { extension_markup?: FrozenExtensionMarkup } | null;
  request?: ContractMarkupRequest;
  answer?: (extensionId: string, request: ContractMarkupRequest) => ContractMarkupAnswer;
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  failClosed?: { locations: MountLocations };
}): Promise<{ markup: FrozenExtensionMarkup; warnings: string[] }> {
  const request = args.request ?? defaultRequest;
  const delays = args.retryDelaysMs ?? [];
  const sleep = args.sleep ?? wait;
  const store = getStore();
  const warnings: string[] = [];
  const missing: MissingContractMarkup[] = [];
  const apps: FrozenExtensionMarkup['apps'] = {};
  for (const [installationId, appMounts] of args.mounts) {
    const runtime = args.snapshot.installations.find((item) => item.installation_id === installationId)!;
    const fail = (requested: Mount[], reason: string) => {
      const previous = previousApp(args.prior?.extension_markup, installationId, requested);
      const reused = previous ? Object.keys(previous.markup).length : 0;
      if (previous) mergeApp(apps[installationId] ??= { extension_id: runtime.extension_id, markup: {}, assets: [], styles: [] }, previous);
      const text = reason.replace(/[\r\n]+/g, ' ').slice(0, 300);
      if (args.failClosed) {
        for (const mount of requested) {
          if (previous && typeof previous.markup[mount.key] === 'string') continue;
          missing.push({ installation_id: installationId, extension_id: runtime.extension_id, component_id: mount.component_id, variant: mount.variant,
            language: mount.language, locations: args.failClosed.locations.get(locationKey(installationId, mount.key)) ?? [], reason: text });
        }
      }
      warnings.push(`extension_default_markup_unavailable: ${runtime.extension_id} (${installationId}): ${text}. ` +
        (reused ? `Reused the previous publication's markup for ${reused} of ${requested.length} mounts.` : `Its ${requested.length} ${requested.length === 1 ? 'mount stays' : 'mounts stay'} empty until the app answers.`));
    };
    const installation = await store.getDoc<ExtensionInstallation>(paths.extensionInstallation(args.orgId, args.siteId, installationId));
    // The exact frozen release, never a newer one registered mid-build.
    const release = installation && await store.getDoc<ExtensionVersion>(paths.extensionVersion(installation.developer_org_id, installation.extension_id, runtime.version));
    if (!installation || !release) { fail([...appMounts.values()], 'the installation or its frozen release is unavailable'); continue; }
    // One call per declared path; normally every component of an app shares it.
    const byPath = new Map<string, Mount[]>();
    for (const mount of appMounts.values()) {
      const path = release.manifest.frontend?.components.find((component) => component.id === mount.component_id)?.default_markup?.path;
      if (path) byPath.set(path, [...byPath.get(path) ?? [], mount]);
    }
    const answer = (args.answer ?? validatedAnswer)(runtime.extension_id, request);
    for (const [path, requested] of byPath) {
      for (let attempt = 0; ; attempt++) {
        try {
          const app = await answer(installation, release, path, requested);
          mergeApp(apps[installationId] ??= { extension_id: runtime.extension_id, markup: {}, assets: [], styles: [] }, app);
          break;
        } catch (error) {
          if (attempt < delays.length && isTransientMarkupFailure(error)) { await sleep(delays[attempt]!); continue; }
          const reason = error instanceof Error ? error.message : 'the app did not answer';
          fail(requested, attempt ? `${reason} (after ${attempt + 1} attempts)` : reason);
          break;
        }
      }
    }
  }
  if (missing.length) throw new ContractMarkupUnavailableError(missing);
  return { markup: { format: EXTENSION_MARKUP_FORMAT, default_language: args.defaultLanguage, apps }, warnings };
}

/**
 * Ask every contract app for its mounts' default markup. Returns undefined
 * markup when the site has no contract mount, so other publications do not
 * change shape. Fails closed: throws ContractMarkupUnavailableError rather
 * than freeze a mount that neither the app nor the previous publication fills.
 */
export async function prepareExtensionMarkup(args: {
  orgId: string;
  siteId: string;
  frozen: Record<string, any>;
  snapshot: Pick<ExtensionRuntimeSnapshot, 'installations'>;
  prior?: { extension_markup?: FrozenExtensionMarkup } | null;
  request?: ContractMarkupRequest;
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ markup?: FrozenExtensionMarkup; warnings: string[] }> {
  const { mounts, defaultLanguage, locations } = collectContractMounts(args.frozen, args.snapshot);
  if (!mounts.size) return { warnings: [] };
  return requestContractMarkup({ ...args, request: args.request ?? markupRequest(args.frozen), mounts, defaultLanguage, retryDelaysMs: args.retryDelaysMs ?? PUBLICATION_RETRY_DELAYS_MS, failClosed: { locations } });
}

/**
 * The markup a publication would freeze, for a read-only impact estimate. Media
 * an app shows (for example an Advanced Design variant's files) are referenced
 * only from this markup, so an estimate without it reports them as removed while
 * the build keeps them. Each app is asked once without retries; a mount it does
 * not answer keeps the previous publication's markup, and nothing fails.
 */
export async function estimateExtensionMarkup(args: {
  orgId: string;
  siteId: string;
  frozen: Record<string, any>;
  snapshot: Pick<ExtensionRuntimeSnapshot, 'installations'>;
  prior?: { extension_markup?: FrozenExtensionMarkup } | null;
  request?: ContractMarkupRequest;
}): Promise<FrozenExtensionMarkup | undefined> {
  const { mounts, defaultLanguage } = collectContractMounts(args.frozen, args.snapshot);
  if (!mounts.size) return undefined;
  try { return (await requestContractMarkup({ ...args, request: args.request ?? markupRequest(args.frozen), mounts, defaultLanguage, retryDelaysMs: [] })).markup; }
  catch (error) { logSkipped('contract-markup/estimateExtensionMarkup/requestContractMarkup', error); return args.prior?.extension_markup; }
}

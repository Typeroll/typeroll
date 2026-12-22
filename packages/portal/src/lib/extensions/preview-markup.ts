// Default markup of app contract components in script-running previews.
//
// A publication asks each contract app once for the default markup of every
// mount and freezes the answer (contract-markup.ts). A preview has no
// publication, so it asks for the mounts of the page it renders, with the same
// call, limits and validation, and writes the answer in with the same
// injectExtensionMarkup as the build. The app's files have no publication to
// live in: their bytes go into the page as data: URLs. Preview responses carry
// only a sandbox CSP (preview-headers, preview-origin) and published pages
// none, so scripts, modules, stylesheets, images and fetches load from data:
// URLs as they load the published files; no preview CSP is widened for them.
//
// A failed or invalid answer leaves its mounts empty, as on a first
// publication, and is reported as a warning the preview shows as a notice.
// Answers are kept briefly per installation, release, path and exact mount
// set (which includes the language), so reloading a preview does not call the
// app on every request.

import { createHash } from 'node:crypto';
import {
  extensionContractVariant,
  extensionMarkupKey,
  injectExtensionMarkup,
  type ExtensionRuntimeSnapshot,
  type FrozenExtensionMarkup,
  type FrozenExtensionMarkupApp,
} from '@typeroll/shared';
import { componentContext } from '../app-files/component-context';
import {
  LANGUAGE,
  requestContractMarkup,
  validatedAnswer,
  type ContractMarkupAnswer,
  type ContractMarkupRequest,
  type Mount,
} from './contract-markup';
import { buildExtensionRuntimeSnapshot } from './runtime-snapshot';

const CACHE_TTL_MS = 60_000;
const FAILURE_TTL_MS = 15_000;
const CACHE_ENTRIES = 64;
const CACHE_BYTES = 64 * 1024 * 1024;

interface CacheEntry { answer: Promise<FrozenExtensionMarkupApp>; expires: number; bytes: number }
const cache = new Map<string, CacheEntry>();

export function clearPreviewMarkupCache(): void { cache.clear(); }

function prune(now: number): void {
  let bytes = 0;
  for (const [key, entry] of cache) { if (entry.expires <= now) cache.delete(key); else bytes += entry.bytes; }
  for (const [key, entry] of cache) {
    if (cache.size <= CACHE_ENTRIES && bytes <= CACHE_BYTES) break;
    cache.delete(key);
    bytes -= entry.bytes;
  }
}

function cachedAnswer(orgId: string, siteId: string, answer: ContractMarkupAnswer): ContractMarkupAnswer {
  return async (installation, release, path, requested) => {
    // An app that links to its live files shows its settings as they are now.
    const context = await componentContext(installation, release);
    const now = Date.now();
    prune(now);
    const key = createHash('sha256').update(JSON.stringify([orgId, siteId, installation.id, installation.updated_at ?? '', release.version, path,
      requested.map((mount) => mount.key).sort(), context])).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.expires > now) return hit.answer;
    const entry: CacheEntry = { answer: answer(installation, release, path, requested), expires: now + CACHE_TTL_MS, bytes: 0 };
    cache.set(key, entry);
    entry.answer.then(
      (app) => { entry.bytes = app.assets.reduce((sum, asset) => sum + asset.body_base64.length, 0) + JSON.stringify(app.markup).length; },
      () => { entry.expires = Math.min(entry.expires, Date.now() + FAILURE_TTL_MS); },
    );
    return entry.answer;
  };
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? match[1]!.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null;
}

/**
 * The contract mounts of one rendered page, keyed by installation: the same
 * mounts injectExtensionMarkup fills, in the page's language. Only components
 * the snapshot runs as contract components count.
 */
export function collectRenderedContractMounts(
  html: string,
  snapshot: Pick<ExtensionRuntimeSnapshot, 'installations'>,
): { mounts: Map<string, Map<string, Mount>>; language: string } {
  const rawLanguage = /<html\b[^>]*\slang="([^"]*)"/i.exec(html)?.[1] ?? '';
  const language = LANGUAGE.test(rawLanguage) ? rawLanguage : 'en';
  const contract = new Set<string>();
  for (const installation of snapshot.installations ?? []) {
    for (const component of installation.components ?? []) {
      if (component.render_mode === 'contract_component') contract.add(`${installation.installation_id}\n${component.id}`);
    }
  }
  const mounts = new Map<string, Map<string, Mount>>();
  for (const [tag] of html.matchAll(/<div\b(?=[^>]*\sdata-tr-extension-variant=")[^>]*>/g)) {
    const installationId = attribute(tag, 'data-tr-extension-installation');
    const componentId = attribute(tag, 'data-tr-extension-component');
    if (!installationId || !componentId || !contract.has(`${installationId}\n${componentId}`)) continue;
    const variant = extensionContractVariant(attribute(tag, 'data-tr-extension-variant'));
    const key = extensionMarkupKey(componentId, variant, language);
    const forApp = mounts.get(installationId) ?? new Map<string, Mount>();
    mounts.set(installationId, forApp);
    forApp.set(key, { key, component_id: componentId, variant, language });
  }
  return { mounts, language };
}

const dataUrl = (asset: FrozenExtensionMarkupApp['assets'][number]) => `data:${asset.content_type};base64,${asset.body_base64}`;

/**
 * Write the default markup of a rendered preview page's contract mounts into
 * it. Never throws: on any failure the page keeps its empty mounts and the
 * reason comes back as a warning.
 */
export async function previewExtensionMarkup(args: {
  orgId: string;
  siteId: string;
  versionId: string;
  html: string;
  /** Applied to each app's markup, as the preview applies it to the page's own (internal link rewriting). */
  rewriteMarkup?: (html: string) => string;
  snapshot?: Pick<ExtensionRuntimeSnapshot, 'installations'>;
  request?: ContractMarkupRequest;
}): Promise<{ html: string; warnings: string[] }> {
  const { html } = args;
  if (!html.includes('data-tr-extension-variant=')) return { html, warnings: [] };
  try {
    const snapshot = args.snapshot ?? await buildExtensionRuntimeSnapshot(args.orgId, args.siteId, { versionId: args.versionId, reconcileBlocks: false });
    const { mounts, language } = collectRenderedContractMounts(html, snapshot);
    if (!mounts.size) return { html, warnings: [] };
    const { markup, warnings } = await requestContractMarkup({
      orgId: args.orgId, siteId: args.siteId, mounts, defaultLanguage: language, snapshot, request: args.request,
      answer: (extensionId, request) => cachedAnswer(args.orgId, args.siteId, validatedAnswer(extensionId, request)),
    });
    // Asset paths become data: URLs in the markup; stylesheet links keep their
    // publication path through injectExtensionMarkup and are replaced after.
    const inline: FrozenExtensionMarkup = { ...markup, apps: {} };
    const styles = new Map<string, string>();
    for (const [installationId, app] of Object.entries(markup.apps)) {
      const urls = new Map(app.assets.map((asset) => [asset.path, dataUrl(asset)]));
      for (const style of app.styles) if (urls.has(style)) styles.set(style, urls.get(style)!);
      const withUrls = (value: string) => [...urls].reduce((out, [path, url]) => out.split(path).join(url), value);
      inline.apps[installationId] = { ...app, markup: Object.fromEntries(Object.entries(app.markup).map(([key, value]) =>
        [key, args.rewriteMarkup ? args.rewriteMarkup(withUrls(value)) : withUrls(value)])) };
    }
    let out = injectExtensionMarkup(html, inline);
    for (const [path, url] of styles) out = out.split(`href="${path}" data-tr-extension-style`).join(`href="${url}" data-tr-extension-style`);
    return { html: out, warnings };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    return { html, warnings: [`extension_default_markup_unavailable: ${reason.replace(/[\r\n]+/g, ' ').slice(0, 300)}`] };
  }
}

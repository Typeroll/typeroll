import { createHash } from 'node:crypto';
import { mediaReceiptKey } from './media-receipt.mjs';
import { SHARE_RECIPE_VERSION, separateMediaHost, shareCopyTarget } from './media-recipe.mjs';

export const SHARE_REDIRECT_LIMIT = 2000;
export const staticShareRedirects = text => text.split(/\r?\n/).map(line => line.trim())
  .filter(line => line && !line.startsWith('#'))
  .filter(line => { const from = line.split(/\s+/)[0]; return !from.includes('*') && !/(^|[/.]):[A-Za-z_]/.test(from); }).length;

function identity(manifest) {
  if (!separateMediaHost(manifest) || !Array.isArray(manifest.entries)) return null;
  const targets = manifest.entries.map(entry => shareCopyTarget(manifest, entry));
  const copies = targets.filter(Boolean).length;
  if (!copies) return null;
  const scope = createHash('sha256').update(JSON.stringify([1, SHARE_RECIPE_VERSION, manifest.website_host, manifest.media_host,
    manifest.entries.map((entry, index) => [entry.id, mediaReceiptKey(manifest, entry), entry.cdn_url, targets[index]])])).digest('hex');
  return { copies, scope };
}

/** Count all frozen rules, including shadowed ones: the rendered file can only use fewer slots. */
export function createShareFallbackPlan(manifest, redirects) {
  const value = identity(manifest);
  if (!value || typeof redirects !== 'string') return null;
  const fixed = staticShareRedirects(redirects);
  return fixed + value.copies <= SHARE_REDIRECT_LIMIT
    ? { format: 1, static_redirects: fixed, max_copies: value.copies, scope: value.scope } : null;
}

/** This proof travels with the frozen source, including on an older build engine. */
export function shareFallbackPlan(publication) {
  const manifest = publication.media_manifest, plan = manifest?.share_fallback;
  if (!plan || plan.format !== 1 || !Number.isSafeInteger(plan.static_redirects) || plan.static_redirects < 0) return null;
  const value = identity(manifest);
  return value && plan.scope === value.scope && plan.max_copies === value.copies &&
    plan.static_redirects + value.copies <= SHARE_REDIRECT_LIMIT ? plan : null;
}

/** Cached metadata must name the exact current immutable share target and rendering role. */
export function validPreparedShareCopy(publication, manifest, entry, media, required) {
  if (!required) return true;
  const target = shareCopyTarget(manifest, entry), copy = media?.share_copy;
  return Boolean(target && copy?.kind === target.kind && copy.url === target.url && copy.mime_type === target.mime_type &&
    /^[a-f0-9]{64}$/.test(copy.sha256 ?? '') && [copy.size_bytes, copy.width, copy.height].every(value => Number.isSafeInteger(value) && value > 0) &&
    copy.size_bytes <= 25 * 1024 * 1024);
}

// Publishing by a person limited to some content types (lib/content-limit.ts).
//
// A publication always builds everything that is saved, so a limited person
// may publish only while every saved change since the last publication is
// theirs to make: pages of their content types, and what follows from them
// (the redirect a moved page leaves, the images its pages use). Any other
// saved change, or a site whose last publication cannot be compared, needs
// somebody who may publish everything.

import { fallBack } from '../runtime/error-log';
import { contentPagePath, paths, type ContentType, type DeployJob, type Media, type Page, type Redirect } from '@typeroll/shared';
import { getStore } from '../datastore';
import { contentTypeAllowed } from '../content-limit';
import { canPublishWithinLimit, type SiteAuthority } from '../site-authority';
import type { PublicationImpact } from './impact';
import { comparePublication } from './impact-preview';
import { ConnectionError } from './connections';

export const CONTENT_LIMIT_PUBLISH_CODE = 'publication_outside_content_types';
/** The blocking changes a refusal names. */
const SHOWN = 10;

type Change = PublicationImpact['changes'][number];
type Publication = { contentTypes?: ContentType[]; pages?: Page[]; redirects?: Redirect[]; snippets?: unknown[] };

export interface ContentLimitPublication {
  allowed: boolean;
  /** Why not: changes outside the limit, or nothing to compare with. */
  reason: 'other_changes' | 'comparison_unavailable' | null;
  blocking: Array<Pick<Change, 'kind' | 'id' | 'title' | 'action'>>;
  blocking_total: number;
}

const address = (path: string | null | undefined) => (path ?? '').replace(/\/+$/, '') || '/';

/** The saved changes a person limited to `limit` may not publish. */
export function changesOutsideLimit(input: {
  changes: readonly Change[]; limit: readonly string[]; uploaders: readonly string[];
  baseline: Publication; current: Publication;
  /** Stored records the projection leaves out. */
  redirects: readonly Pick<Redirect, 'id' | 'auto_generated'>[]; media: readonly Pick<Media, 'id' | 'uploaded_by'>[];
}): Change[] {
  const byId = <T extends { id: string }>(items: readonly T[] | undefined) => new Map((items ?? []).map(item => [item.id, item]));
  const before = byId(input.baseline.pages), after = byId(input.current.pages);
  const redirectsBefore = byId(input.baseline.redirects), redirectsAfter = byId(input.current.redirects);
  const storedRedirects = byId(input.redirects), storedMedia = byId(input.media);
  const ownAddresses = new Set([input.baseline, input.current].flatMap(publication => {
    const types = byId(publication.contentTypes);
    return (publication.pages ?? []).flatMap(page => {
      const type = contentTypeAllowed(input.limit, page.content_type) ? types.get(page.content_type ?? 'page') : undefined;
      const path = type && contentPagePath(page, type);
      return path ? [address(path)] : [];
    });
  }));
  return input.changes.filter(change => {
    if (change.kind === 'page') {
      // A page moved between types counts as both.
      const pages = [before.get(change.id), after.get(change.id)].filter((page): page is Page => !!page);
      return !pages.length || !pages.every(page => contentTypeAllowed(input.limit, page.content_type));
    }
    if (change.kind === 'redirect') {
      const rule = (change.action === 'removed' ? redirectsBefore : redirectsAfter).get(change.id);
      if (!rule) return true;
      // One the address change of their page left, or one that gave way to it.
      if (change.action === 'removed') return !ownAddresses.has(address(rule.to_path)) && !ownAddresses.has(address(rule.from_path));
      return storedRedirects.get(change.id)?.auto_generated !== true || !ownAddresses.has(address(rule.to_path));
    }
    if (change.kind === 'media') {
      // Used for the first time, or no longer used: that follows from the pages.
      if (change.action !== 'changed') return false;
      const uploader = storedMedia.get(change.id)?.uploaded_by;
      return !uploader || !input.uploaders.includes(uploader);
    }
    // A template enters or leaves a publication with the pages that use it.
    if (change.kind === 'template') return change.action === 'changed';
    if (change.kind === 'configuration') {
      // What a Typeroll or app release changed by itself is not an edit of the site.
      const sources = change.changed_by ?? [];
      return !sources.length || !sources.every(source => source.source === 'extension_release' || source.source === 'platform');
    }
    return true;
  });
}

/** Whether a limited person may publish this version now. Read only. */
export async function contentLimitPublication(input: { orgId: string; siteId: string; versionId: string; limit: readonly string[]; uploaders: readonly string[] }): Promise<ContentLimitPublication> {
  const { orgId, siteId, versionId } = input;
  const unavailable: ContentLimitPublication = { allowed: false, reason: 'comparison_unavailable', blocking: [], blocking_total: 0 };
  // Content that cannot be projected cannot be published either; say that nothing could be compared.
  const compared = await comparePublication(orgId, siteId, versionId).catch(fallBack('content-limit/contentLimitPublication/comparePublication', null));
  if (!compared) return unavailable;
  const store = getStore();
  const kinds = new Set(compared.impact.changes.map(change => change.kind));
  const [redirects, media] = await Promise.all([
    kinds.has('redirect') ? store.listDocs<Redirect>(paths.redirects(orgId, siteId, versionId)) : [],
    kinds.has('media') ? store.listDocs<Media>(paths.media(orgId, siteId)) : [],
  ]);
  const outside = changesOutsideLimit({ changes: compared.impact.changes, limit: input.limit, uploaders: input.uploaders, baseline: compared.baseline, current: compared.current, redirects, media });
  // The comparison has no entry for snippets.
  if (JSON.stringify(compared.baseline.snippets ?? []) !== JSON.stringify(compared.current.snippets ?? [])) {
    outside.push({ kind: 'snippet', id: 'snippets', title: 'Snippets', action: 'changed', fields: [], date_updated: '', will_deploy: true });
  }
  return {
    allowed: !outside.length, reason: outside.length ? 'other_changes' : null,
    blocking: outside.slice(0, SHOWN).map(({ kind, id, title, action }) => ({ kind, id, title, action })), blocking_total: outside.length,
  };
}

export function contentLimitPublishRefusal(result: ContentLimitPublication, limit: readonly string[]) {
  return {
    code: CONTENT_LIMIT_PUBLISH_CODE,
    error: result.reason === 'comparison_unavailable'
      ? 'You may publish only your own content types, and this version has no earlier publication to compare with. Ask somebody who may publish the whole site.'
      : `Publishing now would also publish saved changes outside your content types (${result.blocking.slice(0, 3).map(change => change.title).join(', ')}${result.blocking_total > 3 ? ` and ${result.blocking_total - 3} more` : ''}). Ask somebody who may publish the whole site.`,
    details: { content_types: [...limit], reason: result.reason, blocking: result.blocking, blocking_total: result.blocking_total },
  } as const;
}

/**
 * What a deploy route answers a limited person: null when they may publish
 * now, else the refusal. `undefined` when this rule does not apply: they are
 * not limited, or were never given `publish`.
 */
export async function limitedPublishRefusal(authority: SiteAuthority, target: { orgId: string; siteId: string; versionId: string; uploaders: readonly string[] }) {
  if (!authority.content_types || !canPublishWithinLimit(authority)) return undefined;
  const limit = authority.content_types;
  const result = await contentLimitPublication({ ...target, limit });
  return result.allowed ? null : contentLimitPublishRefusal(result, limit);
}

/**
 * A limited person's publication waited behind another one, so others may have
 * saved something since it was allowed. Checked when the content is read.
 */
export async function assertRequestedContentLimit(limit: DeployJob['content_limit'], target: { orgId: string; siteId: string; versionId: string }): Promise<void> {
  if (!limit) return;
  const result = await contentLimitPublication({ ...target, limit: limit.content_types, uploaders: limit.uploaders });
  if (!result.allowed) throw new ConnectionError(contentLimitPublishRefusal(result, limit.content_types).error, 409, CONTENT_LIMIT_PUBLISH_CODE);
}

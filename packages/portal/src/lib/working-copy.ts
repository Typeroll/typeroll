import { fallBack, ignoreError } from './runtime/error-log';
import { pageFooterSpacingWarnings } from './footer-spacing-warnings';
import type { FooterSpacingWarning } from '@typeroll/shared';
import { customCssWriteError } from './custom-css-write';
import { isDeepStrictEqual } from 'node:util';
import { ensureBlockIds, invalidFieldValuesBody, invalidSelectValues, oneQuoteFormat, preserveHeadingAnchors, type Block } from '@typeroll/shared';
import { siteBlockRegistry } from './block-write-warnings';
import { blockTreeInputError } from './block-tree-input';
import { contentPagePath, pageAuthorityFields } from '@typeroll/shared';
import { measureRequestStep } from './runtime/request-timing';
import { pageContentType, routePageExcerpt, validatePageFields, validatePagePresentation } from './page-fields';
import { requiredFieldsRefusal } from './required-fields';
// Editor working copies — server-side scratch state for unsaved edits.
//
// The editors autosave here instead of writing straight to the canonical
// doc, so half-finished edits on a published page can never ride along in
// someone else's deploy. The deliberate "Save" in the Publish menu is a
// normal canonical PUT (revision snapshot, SEO transform, redirect hygiene
// all unchanged) followed by a discard of the working copy — this module is
// dumb storage plus the overlay helper the editor preview uses.
//
// Working copies are per-version and deliberately NOT chain-fallback: a
// branch's unsaved edits belong to that branch only, and a missing copy
// means "no unsaved edits", never "inherit the base version's edits".
//
// Agent surfaces (chat AI, MCP, v1 REST) keep writing canonical docs
// directly and never see working copies. If an agent edits a doc while a
// working copy exists, a later Save overwrites the agent's change for the
// fields the copy carries — same last-write-wins we already accept between
// two humans; the editors surface the unsaved state so it's visible.

import { paths, type Page, type Partial as PartialDoc, type WorkingCopy, type WorkingCopyKind } from '@typeroll/shared';
import { getStore } from './datastore';
import { clearedUndefinedFields, vstore } from './version-store';
import { snapshotRevision, revisionEffect, pruneRevisions } from './revisions';
import { assertStructureChange, structureLockApplies, StructureLockedError } from './structure-lock';
import { sanitizeBody } from './sanitize';
import { mediaSummaries } from './media/media-list';
import { mediaReferenceIssue } from './media/write-readiness';
import { resolveContentMedia } from './media/media-field-writes';
import { privateMediaReferences } from './media/readiness';
import { buildMediaLookup, transformBodyForSeo, lintBodyForSeo } from './seo-transform';
import { PROVENANCE_KEY, applyFieldAuthority, conflictResponse, type WriteActor } from './field-authority';
import { markSiteDirty } from './auto-deploy';
import { isLivePageStatus, retireRedirectsShadowingUrl } from './redirect-hygiene';
import { assignRedirectDocId } from './redirect-write';
import { enforcePageHtmlBlocks, PageBodyPolicyError } from './page-body-policy';

export interface WcCtx {
  orgId: string;
  siteId: string;
  versionId: string;
  /**
   * Whether the writer has design rights. False applies the structure lock
   * of a handed-over site (lib/structure-lock.ts) to every draft write and
   * commit; an API context's `permission`/`design` count the same way.
   */
  canDesign?: boolean;
  /** The writer changes only these content types (lib/content-limit.ts); creating a page checks its type. */
  contentTypes?: readonly string[];
  /**
   * The signed-in person in the portal editor. They approve a raw HTML block
   * (core/html) they add, so its approval needs only a reason
   * (lib/page-body-policy.ts). Unset for API keys and agents.
   */
  approver?: string;
  /**
   * Raw HTML blocks this write copies from content the page already shows
   * (a detached global block). They count as existing, not as new HTML.
   */
  shownHtml?: Block[];
  /** The API key of an API write (lib/api-auth.ts); recorded on a raw HTML block's approval. */
  keyPrefix?: string;
}

type StructureBase = { blocks?: unknown; template?: unknown } | null | undefined;

/**
 * Refuse a draft or commit that changes a locked site's structure: a block
 * tree with other blocks, order or types than the one it replaces, or another
 * page template. Content changes pass.
 */
async function checkStructure(ctx: WcCtx, target: WcTarget, fields: Record<string, unknown>, base: StructureBase): Promise<void> {
  const touchesTree = Object.hasOwn(fields, 'blocks');
  const touchesTemplate = target.kind === 'page' && Object.hasOwn(fields, 'template');
  if (!touchesTree && !touchesTemplate) return;
  if (!(await structureLockApplies(ctx))) return;
  try {
    if (touchesTemplate && String(fields.template ?? '') !== String(base?.template ?? '')) await assertStructureChange(ctx);
    if (touchesTree) await assertStructureChange(ctx, { before: (base?.blocks as Block[] | undefined) ?? [], after: (fields.blocks as Block[] | null | undefined) ?? [] });
  } catch (error) {
    if (error instanceof StructureLockedError) throw new WorkingCopyError(error.message, 403, error.code);
    throw error;
  }
}

/** Refuse an action that is structural by nature (creating a page, changing its type) for a locked writer. */
export async function refuseLockedStructure(ctx: WcCtx): Promise<void> {
  try { await assertStructureChange(ctx); } catch (error) {
    if (error instanceof StructureLockedError) throw new WorkingCopyError(error.message, 403, error.code);
    throw error;
  }
}

async function savedStructureBase(ctx: WcCtx, target: WcTarget): Promise<StructureBase> {
  return target.kind === 'page'
    ? vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id)
    : vstore.partial(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
}

export type WcTarget =
  | { kind: 'page'; id: string }
  | { kind: 'partial'; id: string };

/**
 * Per-kind field whitelists. Mirrors the canonical PUT routes' whitelists
 * minus the deliberate-action fields: `status` changes are immediate (they
 * ARE the publish action), and timestamps are always server-stamped.
 * Items are whitelisted dynamically against the collection schema at the
 * API boundary, so no static list here.
 */
export const PAGE_WC_FIELDS = [
  'title', 'slug', 'path', 'parent', 'sort_order', 'template',
  'blocks', 'html_content', 'breadcrumb_label', 'excerpt', 'seo_title', 'append_seo_suffix', 'footer_spacing', 'seo_description', 'og_title', 'og_description', 'og_image',
  'seo_image_alt', 'canonical_url', 'noindex', 'nofollow', 'alternates', 'lastmod_override', 'json_ld',
  'schema_type', 'service', 'kind', 'author', 'language', 'image_sizes_default',
  'custom_css', 'fields', 'own_page',
] as const;

export const PARTIAL_WC_FIELDS = [
  'name', 'kind', 'blocks', 'html_content',
] as const;

export class WorkingCopyError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    /** Stable machine-readable reason, e.g. `slug_in_use`. */
    public readonly code?: string,
    /** Structured context for `code`, e.g. the page that holds an address. */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'WorkingCopyError';
  }

  /** JSON error body: `{ error, code?, details? }`. */
  toBody(): { error: string; code?: string; details?: Record<string, unknown> } {
    return { error: this.message, ...(this.code ? { code: this.code } : {}), ...(this.details ? { details: this.details } : {}) };
  }
}

/**
 * Parse a URL-tail target (`page/{id}`, `partial/{id}`,
 * `item/{collection}/{itemId}`) — shared by the cookie-auth and v1 REST
 * working-copy route families.
 */
export function parseWcTarget(raw: string | undefined): WcTarget | null {
  const parts = (raw ?? '').split('/').filter(Boolean);
  if (parts[0] === 'page' && parts.length === 2) return { kind: 'page', id: parts[1] };
  if (parts[0] === 'partial' && parts.length === 2) return { kind: 'partial', id: parts[1] };
  return null;
}

/**
 * Whitelist incoming fields per kind. Pages/partials use the static lists
 * (canonical PUT whitelists minus status + timestamps + content_mode —
 * mode switches are deliberate structural actions with their own flow);
 * items are whitelisted dynamically against the collection schema.
 */
export async function filterWcFields(
  ctx: WcCtx,
  target: WcTarget,
  fields: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (Object.hasOwn(fields, 'blocks')) {
    // PUT replacement uses null to clear absent fields, including a former block body.
    const blocks = fields.blocks === null ? [] : fields.blocks;
    const error = blockTreeInputError(blocks);
    if (error) throw new WorkingCopyError(error, 400);
    // A select value outside its options is refused where the write sets or
    // changes it; one the draft already holds stays, so legacy pages remain
    // editable (it is still reported as field_type_mismatch).
    const stored = (await readWorkingCopy(ctx, target))?.fields?.blocks
      ?? (target.kind === 'page'
        ? (await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id))?.blocks
        : (await vstore.partial(ctx.orgId, ctx.siteId, ctx.versionId, target.id))?.blocks);
    const invalid = invalidSelectValues(blocks, await siteBlockRegistry(ctx), { stored });
    if (invalid.length) {
      const body = invalidFieldValuesBody(invalid);
      throw new WorkingCopyError(body.error, 400, body.code, body.details);
    }
    const before = Array.isArray(stored) ? stored : [];
    const normalized = oneQuoteFormat(before, ensureBlockIds(structuredClone(blocks) as Block[]));
    fields = { ...fields, blocks: target.kind === 'page' ? preserveHeadingAnchors(before, normalized) : normalized };
  }
  // Check custom CSS only when it changes: an autosave that echoes a page's
  // existing CSS must not fail over problems the author did not touch.
  if (fields.custom_css !== undefined && target.kind === 'page') {
    const stored = (await readWorkingCopy(ctx, target))?.fields?.custom_css
      ?? (await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id))?.custom_css;
    if ((fields.custom_css ?? '') !== (stored ?? '')) {
      const cssError = customCssWriteError(fields.custom_css);
      if (cssError) throw new WorkingCopyError(cssError, 400);
    }
  }
  let allowed: Set<string>;
  if (target.kind === 'page') {
    if (fields.footer_spacing != null && (typeof fields.footer_spacing !== 'string' || !['auto', 'none'].includes(fields.footer_spacing))) throw new WorkingCopyError('footer_spacing must be auto or none', 400);
    allowed = new Set<string>([...PAGE_WC_FIELDS, 'fields']);
    if (fields.fields !== undefined || 'breadcrumb_label' in fields || 'excerpt' in fields || 'template' in fields || 'sort_order' in fields || 'blocks' in fields || 'html_content' in fields) {
      const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
      if (!page) throw new WorkingCopyError('Page not found', 404);
      const type = await pageContentType(ctx, page);
      if (!type) throw new WorkingCopyError('Content type not found', 400);
      fields = routePageExcerpt(type, fields);
      const error = fields.fields !== undefined ? validatePageFields(type, fields.fields) : null;
      if (error) throw new WorkingCopyError(error, 400);
      // Structured values do not change a template or the heading tree. A
      // pure field patch must not traverse the saved body or load its template.
      if (Object.keys(fields).some(key => key !== 'fields')) {
        const presentationError = await validatePagePresentation(ctx, type, { ...page, ...(await readWorkingCopy(ctx, target))?.fields, ...fields });
        if (presentationError) throw new WorkingCopyError(presentationError, 400);
      }
    }
  } else if (target.kind === 'partial') {
    allowed = new Set<string>(PARTIAL_WC_FIELDS);
  } else {
    throw new WorkingCopyError('Unknown working copy kind', 400);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (allowed.has(k)) out[k] = v;
  }
  return out;
}

export function wcKey(target: WcTarget): string {
  return `${target.kind}--${target.id}`;
}

export async function readWorkingCopy(
  ctx: WcCtx,
  target: WcTarget,
): Promise<WorkingCopy | null> {
  const doc = await getStore().getDoc<WorkingCopy>(
    paths.workingCopy(ctx.orgId, ctx.siteId, wcKey(target), ctx.versionId),
  );
  return doc ?? null;
}

/**
 * Shallow-merge fields into the working copy (creating it if absent).
 * Callers whitelist fields BEFORE calling this — the module trusts its
 * input so the blocks-mutation path can reuse it without re-filtering.
 * HTML is the exception: `html_content` is sanitized here, at the single
 * point every draft write passes through, so a stored draft is never more
 * permissive than the saved doc it will become (editor previews and
 * agents read drafts before any commit).
 */
export async function mergeWorkingCopy(
  ctx: WcCtx,
  target: WcTarget,
  fields: Record<string, unknown>,
  updatedBy?: string,
  answerSources?: WorkingCopy['answer_sources'],
): Promise<WorkingCopy> {
  const key = wcKey(target);
  if (typeof fields.html_content === 'string' && fields.html_content) {
    fields = { ...fields, html_content: await sanitizeSiteHtml(ctx, fields.html_content) };
  }
  const existing = await readWorkingCopy(ctx, target);
  if (target.kind === 'page' && Array.isArray(fields.blocks)) {
    // A raw HTML block the page does not hold yet (saved or in the draft) needs approval.
    const saved = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
    if (saved) {
      try {
        const draft = overlayWorkingCopy(saved, existing);
        const template = Object.hasOwn(fields, 'template') ? (fields.template as string | null | undefined) ?? undefined : draft.template;
        fields = { ...fields, blocks: await enforcePageHtmlBlocks(ctx, { content_type: draft.content_type, template }, fields.blocks as Block[], [saved.blocks, existing?.fields?.blocks as Block[] | undefined, ctx.shownHtml],
          { writer: updatedBy ?? ctx.approver ?? (ctx.keyPrefix ? `api-key:${ctx.keyPrefix}` : 'unknown'), approver: ctx.approver }) };
      } catch (error) {
        if (error instanceof PageBodyPolicyError) throw new WorkingCopyError(error.message, error.status, error.code, error.details);
        throw error;
      }
    }
  }
  fields = await withResolvedMedia(ctx, target, fields, async () => overlayWorkingCopy(await savedStructureBase(ctx, target) ?? {}, existing));
  if (privateMediaReferences(fields).length) {
    const saved = await savedStructureBase(ctx, target);
    const mediaIssue = await mediaReferenceIssue(ctx, fields, overlayWorkingCopy(saved ?? {}, existing));
    if (mediaIssue) throw new WorkingCopyError(mediaIssue.message, 409, mediaIssue.code, mediaIssue.details);
  }
  if (await structureLockApplies(ctx)) {
    const saved = await savedStructureBase(ctx, target);
    await checkStructure(ctx, target, fields, { ...(saved ?? {}), ...(existing?.fields ?? {}) });
  }
  const page = target.kind === 'page' && fields.fields && !existing?.answer_base
    ? await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id) : null;
  const next: WorkingCopy = {
    id: key,
    kind: target.kind as WorkingCopyKind,
    target_id: target.id,
    fields: mergePageDraftFields(existing?.fields ?? {}, fields, target.kind === 'page'),
    updated_at: new Date().toISOString(),
    ...(updatedBy ? { updated_by: updatedBy } : {}),
    ...(existing?.answer_base ? { answer_base: existing.answer_base } : page ? { answer_base: { fields: page.fields ?? {}, provenance: page._provenance ?? {} } } : {}),
    ...((existing?.answer_sources || answerSources) ? { answer_sources: { ...existing?.answer_sources, ...answerSources } } : {}),
  };
  const { id: _id, ...body } = next;
  await getStore().setDoc(
    paths.workingCopy(ctx.orgId, ctx.siteId, key, ctx.versionId),
    body,
  );
  return next;
}

const CONTENT_WITH_MEDIA = ['fields', 'blocks', 'og_image'] as const;

/**
 * The write with media ids in its image and file fields replaced by the
 * files' addresses. A new value that is neither is refused.
 */
async function withResolvedMedia(ctx: WcCtx, target: WcTarget, fields: Record<string, unknown>, previous: () => Promise<unknown>): Promise<Record<string, unknown>> {
  if (!CONTENT_WITH_MEDIA.some(key => fields[key])) return fields;
  const before = await previous();
  const result = await resolveContentMedia(ctx, fields, before, {
    fields: async () => {
      const page = target.kind === 'page' ? await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id) : null;
      return (page && await pageContentType(ctx, page))?.fields ?? [];
    },
    registry: () => siteBlockRegistry(ctx),
  });
  if ('issue' in result) throw new WorkingCopyError(result.issue.message, result.issue.status, result.issue.code, result.issue.details);
  return result.value;
}

async function sanitizeSiteHtml(ctx: WcCtx, html: string): Promise<string> {
  const settings = await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId);
  return sanitizeBody(html, settings?.iframe_allowed_hosts);
}

/**
 * Discard a working copy. With `ifUpdatedAt`, only the copy last written at
 * that time is discarded; a newer one (an edit made meanwhile) is kept and
 * the call resolves false.
 */
export async function discardWorkingCopy(ctx: WcCtx, target: WcTarget, ifUpdatedAt?: string): Promise<boolean> {
  const path = paths.workingCopy(ctx.orgId, ctx.siteId, wcKey(target), ctx.versionId);
  if (ifUpdatedAt) {
    const current = await getStore().getDoc<WorkingCopy>(path).catch(fallBack('working-copy/discardWorkingCopy/getDoc', null));
    if (current && current.updated_at !== ifUpdatedAt) return false;
  }
  await getStore().deleteDoc(path).catch(ignoreError('working-copy/discardWorkingCopy/deleteDoc'));
  return true;
}

/** List every working copy on the active version (preview overlay). */
export async function listWorkingCopies(ctx: WcCtx): Promise<WorkingCopy[]> {
  return getStore().listDocs<WorkingCopy>(
    paths.workingCopies(ctx.orgId, ctx.siteId, ctx.versionId),
  );
}

/**
 * Overlay a working copy's fields onto a canonical doc. Shallow — the
 * working copy stores whole-field values (a full blocks tree, a full
 * html_content string), never partial deep merges.
 */
export function overlayWorkingCopy<T extends object>(
  doc: T,
  wc: WorkingCopy | null | undefined,
): T {
  if (!wc || !wc.fields) return doc;
  return mergePageDraftFields(doc as Record<string, unknown>, wc.fields, wc.kind === 'page') as T;
}

/** A custom-field patch replaces each supplied field, preserving other custom fields. */
export function mergePageDraftFields(base: Record<string, unknown>, patch: Record<string, unknown>, page: boolean): Record<string, unknown> {
  const next = { ...base, ...patch };
  if (page && patch.fields && typeof patch.fields === 'object' && !Array.isArray(patch.fields)) {
    next.fields = { ...(base.fields as Record<string, unknown> ?? {}), ...patch.fields as Record<string, unknown> };
  }
  return next;
}

/**
 * True when the working copy would change the saved doc: some field it
 * carries differs from the saved value (a page's custom fields per key).
 * A copy that an edit and its undo brought back to the saved state is not
 * an unsaved change. Values compare as stored JSON.
 */
export function workingCopyDiffers(saved: object, wc: WorkingCopy | null | undefined): boolean {
  if (!wc?.fields) return false;
  const json = (value: unknown) => value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown;
  const base = saved as Record<string, unknown>;
  for (const [key, value] of Object.entries(wc.fields)) {
    if (key === 'fields' && wc.kind === 'page' && value && typeof value === 'object' && !Array.isArray(value)) {
      const savedFields = (base.fields ?? {}) as Record<string, unknown>;
      for (const [name, fieldValue] of Object.entries(value)) {
        if (!isDeepStrictEqual(json(savedFields[name] ?? null), json(fieldValue ?? null))) return true;
      }
      continue;
    }
    const savedValue = key === 'blocks' ? base.blocks ?? [] : base[key];
    if (!isDeepStrictEqual(json(savedValue ?? null), json(value ?? null))) return true;
  }
  return false;
}

export interface CommitResult {
  layout_warnings?: FooterSpacingWarning[];
  committed: boolean;
  seo_warnings: string[];
  auto_redirects: Array<{ from_path: string; to_path: string; status_code: 301 }>;
  retired_redirects: Array<{ from_path: string; to_path: string }>;
}

const NO_COMMIT: CommitResult = {
  committed: false, seo_warnings: [], auto_redirects: [], retired_redirects: [],
};

/**
 * When a commit changes a page's URL, auto-write a 301 from the old URL so
 * inbound links keep working. Skipped when a redirect from that path
 * already exists (the caller's own redirect wins).
 */
async function maybeAutoRedirect(
  ctx: WcCtx,
  oldUrl: string,
  newUrl: string,
): Promise<CommitResult['auto_redirects']> {
  const from = oldUrl.startsWith('/') ? oldUrl : `/${oldUrl}`;
  const to = newUrl.startsWith('/') ? newUrl : `/${newUrl}`;
  if (!from || !to || from === to) return [];
  const existing = await vstore.redirects(ctx.orgId, ctx.siteId, ctx.versionId);
  if (existing.some((r) => r.from_path === from)) return [];
  const { id } = assignRedirectDocId(from, new Map(existing.map((rule) => [rule.id, rule.from_path])));
  await getStore().setDoc(`${paths.redirects(ctx.orgId, ctx.siteId, ctx.versionId)}/${id}`, {
    from_path: from, to_path: to, status_code: 301, auto_generated: true,
  });
  return [{ from_path: from, to_path: to, status_code: 301 }];
}

/**
 * A save of given fields without a working copy, for a change someone
 * accepted (lib/app-content). It is refused while anyone has a draft of the
 * page, which a save would otherwise include or lose, and it goes through the
 * same checks, revision and redirects as every Save.
 */
export interface DirectSave {
  fields: Record<string, unknown>;
  /** Looks at the page the save would replace, and throws to refuse. The write itself fails when the page changes after that. */
  check: (existing: Page) => void;
  sources?: WorkingCopy['answer_sources'];
  /** Written with the page, or not at all. */
  effects?: import('./datastore').ConditionalEffect[];
}

/**
 * The deliberate Save: promote the working copy's fields onto the canonical
 * doc through the SAME invariants as a direct canonical write — revision
 * snapshot of the pre-edit state, sanitize for page and partial HTML (plus
 * the SEO transform for page HTML), redirect hygiene (auto-301 from the old URL + retiring
 * redirects that would shadow the new one) — then delete the copy.
 *
 * This is the single commit path shared by the editors' Save button and
 * agents (chat, v1 REST, MCP), so the surfaces can never drift. Status is
 * never in a working copy, so a commit can't change publish state.
 */
export async function commitWorkingCopy(
  ctx: WcCtx,
  target: WcTarget,
  createdBy: string,
  /** Which surface is publishing — drives per-field provenance on items.
   *  Defaults to 'portal' (the editors' Save). */
  actor?: WriteActor,
  /** Administrative reason for replacing a value the listed business set. */
  overrideReason?: string,
  direct?: DirectSave,
): Promise<CommitResult> {
  const stored = await readWorkingCopy(ctx, target);
  if (direct && stored) throw new WorkingCopyError('This page has unsaved changes. Open it, save or discard them, and try again.', 409, 'unsaved_changes');
  const wc: WorkingCopy | null = direct ? { id: wcKey(target), kind: target.kind as WorkingCopyKind, target_id: target.id, fields: direct.fields, updated_at: '', answer_sources: direct.sources } : stored;
  if (!wc || !wc.fields || Object.keys(wc.fields).length === 0) {
    await discardWorkingCopy(ctx, target);
    return NO_COMMIT;
  }
  const store = getStore();
  const now = new Date().toISOString();

  if (target.kind === 'page') {
    const existing = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
    if (!existing) throw new WorkingCopyError('Page not found', 404);
    direct?.check(existing);
    await checkStructure(ctx, target, wc.fields, existing);
    if (wc.answer_base && !isDeepStrictEqual(wc.answer_base, { fields: existing.fields ?? {}, provenance: existing._provenance ?? {} }))
      throw new WorkingCopyError('Structured answers changed after this draft started. Reload and review the current answers before saving.', 409);
    // A draft stored by an older release may still hold a media id. What it
    // already holds is never a reason to refuse the save.
    const drafted = await withResolvedMedia(ctx, target, wc.fields, async () => [existing, wc.fields]);
    const update: Record<string, unknown> = { ...await measureRequestStep('content_validation', () => filterWcFields(ctx, target, drafted)), date_updated: now };
    const mediaIssue = await mediaReferenceIssue(ctx, update, existing);
    if (mediaIssue) throw new WorkingCopyError(mediaIssue.message, 409, mediaIssue.code, mediaIssue.details);
    const type = await pageContentType(ctx, existing);
    {
      if (!type) throw new WorkingCopyError('Content type not found', 400);
      const authority = applyFieldAuthority({ fields: pageAuthorityFields(type),
        incoming: { ...update, ...(update.fields as Record<string, unknown> ?? {}) }, existing, actor: actor ?? 'portal', actorId: createdBy, now, sources: wc.answer_sources, overrideReason });
      if (authority.rejected.length) throw new WorkingCopyError(conflictResponse(authority.rejected).error, 409);
      // A null for a field the type no longer defines travels on, so the write clears it.
      if (update.fields) update.fields = { ...existing.fields, ...Object.fromEntries(Object.entries(authority.update).filter(([name]) => type.fields.some(field => field.name === name))),
        ...Object.fromEntries(clearedUndefinedFields(update.fields as Record<string, unknown>, type).map(name => [name, null])) };
      update[PROVENANCE_KEY] = authority.provenance;
      const incomplete = requiredFieldsRefusal(type, { ...existing, ...update } as Page, existing, { actor: actor ?? 'portal' });
      if (incomplete) throw new WorkingCopyError(incomplete.message, 400, incomplete.code, incomplete.details as unknown as Record<string, unknown>);
    }
    let warnings: string[] = [];
    if (typeof update.html_content === 'string' && update.html_content) {
      const media = await mediaSummaries(ctx.orgId, ctx.siteId);
      const settings = await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId);
      const defaultSizes =
        (update.image_sizes_default as string | undefined) ||
        existing.image_sizes_default ||
        settings?.image_sizes_default ||
        undefined;
      // Sanitize before the SEO transform, as page creation does: copies
      // stored before drafts were sanitized must not reach the saved page raw.
      const clean = sanitizeBody(update.html_content, settings?.iframe_allowed_hosts);
      const transformed = transformBodyForSeo(clean, buildMediaLookup(media), {
        deferImageLoading: true,
        cfImageOrigin: process.env.CF_IMAGE_ORIGIN || undefined,
        defaultSizes,
      });
      update.html_content = transformed;
      warnings = lintBodyForSeo(transformed);
    }
    const layout_warnings = await pageFooterSpacingWarnings(ctx, { ...existing, ...update } as Page, update, type?.template);
    const revision = {
      orgId: ctx.orgId, siteId: ctx.siteId, versionId: ctx.versionId,
      kind: 'page' as const, resourceIds: [target.id],
      doc: existing as unknown as Record<string, unknown>, createdBy,
    };
    const draftPath = paths.workingCopy(ctx.orgId, ctx.siteId, wcKey(target), ctx.versionId);
    await measureRequestStep('page_write', () => vstore.writePage(ctx.orgId, ctx.siteId, ctx.versionId, target.id, update as Partial<Page>, {
      actor: actor ?? 'portal', actorId: createdBy, expected: existing, sources: wc.answer_sources, overrideReason,
      saveEffects: [revisionEffect(revision), direct ? { path: draftPath, data: {}, expected: null, guardOnly: true } : { path: draftPath, data: {}, expected: wc, delete: true }, ...direct?.effects ?? []],
    }));
    await pruneRevisions(revision);

    let auto_redirects: CommitResult['auto_redirects'] = [];
    let retired_redirects: CommitResult['retired_redirects'] = [];
    const routeType = type;
    const nextAddress = routeType ? contentPagePath({ ...existing, ...update } as Page, routeType) : null;
    const previousAddress = routeType ? contentPagePath(existing, routeType) : null;
    if (nextAddress !== previousAddress) {
      const fresh = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
      if (fresh) {
        const oldUrl = previousAddress;
        const newUrl = routeType ? contentPagePath(fresh, routeType) : null;
        if (oldUrl && newUrl) auto_redirects = await maybeAutoRedirect(ctx, oldUrl, newUrl);
        if (newUrl && isLivePageStatus(fresh.status)) {
          retired_redirects = (
            await retireRedirectsShadowingUrl(ctx.orgId, ctx.siteId, ctx.versionId, newUrl)
          ).map((r) => ({ from_path: r.from_path, to_path: r.to_path }));
        }
      }
    }
    await markSiteDirty(ctx.orgId, ctx.siteId, ctx.versionId);
    return { committed: true, seo_warnings: warnings, auto_redirects, retired_redirects, ...(layout_warnings.length ? { layout_warnings } : {}) };
  }

  if (target.kind === 'partial') {
    const existing = await vstore.partial(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
    await checkStructure(ctx, target, wc.fields, existing);
    const update: Record<string, unknown> = { ...await withResolvedMedia(ctx, target, wc.fields, async () => [existing, wc.fields]), date_updated: now };
    const mediaIssue = await mediaReferenceIssue(ctx, update, existing);
    if (mediaIssue) throw new WorkingCopyError(mediaIssue.message, 409, mediaIssue.code, mediaIssue.details);
    if (typeof update.html_content === 'string') {
      const settings = await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId);
      update.html_content = sanitizeBody(update.html_content as string, settings?.iframe_allowed_hosts);
    }
    // Create-on-write defaults, mirroring the canonical partial PUT.
    if (!update.kind) {
      update.kind = target.id === 'header' || target.id === 'footer' ? target.id : 'free';
    }
    if (!existing) {
      if (!update.content_mode) update.content_mode = 'html';
      if (!update.name) update.name = target.id;
      if (!update.status) update.status = 'draft';
    } else {
      await snapshotRevision({
        orgId: ctx.orgId, siteId: ctx.siteId, versionId: ctx.versionId,
        kind: 'partial', resourceIds: [target.id],
        doc: existing as unknown as Record<string, unknown>, createdBy,
      });
    }
    await vstore.writePartial(ctx.orgId, ctx.siteId, ctx.versionId, target.id, update as Partial<PartialDoc>);
    await discardWorkingCopy(ctx, target);
    await markSiteDirty(ctx.orgId, ctx.siteId, ctx.versionId);
    return { ...NO_COMMIT, committed: true };
  }

  throw new WorkingCopyError('Unknown working copy kind', 400);
}

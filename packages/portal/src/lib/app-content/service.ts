// Records from a source outside the site, fetched when an editor asks
// (manifest `content_sync`). Fetching changes nothing that visitors see: new
// records become drafts, changes become proposals. The editor accepts what to
// use and shows what is ready, one record or many at a time.
//
// The app is stateless: it gets the records, the settings and its key, and
// answers with what the source says. What it said last about each item, and
// what the editor answered, is kept here (`content_sources/{app id}`), beside
// the site's records and not in them.
//
// An old proposal can never overwrite a newer edit. It names the value of
// every field the source speaks of as it was when it was compared, and it is
// written in one transaction that fails when the record, or a draft of it,
// has changed since.

import { createHash, randomUUID } from 'node:crypto';
import { DEFAULT_CONTENT_TYPE, MAIN_VERSION_ID, paths, refFields, refIds, type ContentType, type ExtensionInstallation, type ExtensionVersion, type Page, type SharePermission } from '@typeroll/shared';
import { AppNotRunnable, appContentType, callRecords, enabledInstallations, namedContentTypes, recordsOfTypes, runnableRelease, siteContentTypes, type AppRecords, type AppWarning } from '../app-records/load';
import { appSiteContext } from '../app-files/input';
import { callProblem } from '../app-files/service';
import { applyContentWrite } from '../content-write';
import { contentTypeAllowed } from '../content-limit';
import { getStore, type ConditionalEffect } from '../datastore';
import { markSiteDirty } from '../auto-deploy';
import { callContractApp } from '../extensions/contract-calls';
import { recordExtensionAudit } from '../extensions/registry';
import { versionedExtensionInstallation } from '../extensions/version-config';
import type { WriteActor } from '../field-authority';
import { createPage } from '../page-create';
import { visibilitiesAfterWrite } from '../page-visibility';
import { listRevisions } from '../revisions';
import { validatePageFields } from '../page-fields';
import { logWarning } from '../runtime/error-log';
import { decryptSecret } from '../secret-crypto';
import { structureLockApplies, STRUCTURE_LOCKED_MESSAGE } from '../structure-lock';
import { PageWriteConflict, vstore } from '../version-store';
import { commitWorkingCopy, listWorkingCopies, readWorkingCopy, WorkingCopyError, type WcCtx } from '../working-copy';
import { acceptedValues, compareWithSite, heldValues, inOrder, itemDigest, recordAliases, sameValue, seenDigest, seenValues, valueDigest, withAliases, type DeclinedItem, type KeptRecord, type Proposal, type ProposedField, type SourceLink } from './compare';
import { CONTENT_SYNC_LIMITS, namedSecrets, sourceAnswer } from './contract';
import { MAX_PER_REQUEST, type ContentSourceSummary, type ContentSourceView, type SourceFieldView, type SourceRecordView, type SourceResult } from './view';

/** Who is asking: a person in the portal, or an API key or MCP on someone's behalf. */
export interface SourceCtx extends WcCtx { permission: SharePermission; actor: WriteActor; actorId: string }

export class ContentSourceError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly details?: Record<string, unknown>) { super(message); this.name = 'ContentSourceError'; }
}

const LEASE_MS = 3 * 60_000;
/** A source is somebody else's server: not asked again at every tap. */
const PAUSE_MS = 10_000;
export const PROPOSALS_LAST_MS = 24 * 3_600_000;
/** Drafts one fetch adds. The rest stay proposals, which the editor adds when these are done. */
const DRAFTS_PER_FETCH = 100;
/** A document holds 1.9 MB. */
const STATE_CHARACTERS = 1_200_000;

interface SourceState {
  lease?: string | null;
  lease_until?: number;
  started_at?: string;
  fetched_at?: string | null;
  fetched_by?: string | null;
  problem?: string | null;
  report?: string;
  warnings?: AppWarning[];
  proposals?: Array<Proposal & { problem?: string }>;
  kept?: KeptRecord[];
  declined?: DeclinedItem[];
  unchanged?: number;
  /** Proposals that did not fit. */
  left_out?: number;
}
interface Source {
  installation: ExtensionInstallation;
  release: ExtensionVersion;
  records: AppRecords;
  types: ContentType[];
}

const root = (ctx: SourceCtx, extensionId: string) => `${paths.site(ctx.orgId, ctx.siteId)}/content_sources/${extensionId}`;
const linkPath = (ctx: SourceCtx, extensionId: string, sourceId: string) => `${root(ctx, extensionId)}/links/${createHash('sha256').update(sourceId).digest('hex').slice(0, 32)}`;
const now = () => new Date().toISOString();
const mainOnly = (ctx: SourceCtx) => { if (ctx.versionId !== MAIN_VERSION_ID) throw new ContentSourceError('Records are fetched to the live site\'s content. Choose Main and try again.', 400, 'main_only'); };

async function updateState(path: string, change: (state: SourceState) => SourceState | null): Promise<SourceState | null> {
  const store = getStore();
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await store.getDoc<SourceState>(path), { id: _id, ...state } = (current ?? { id: '' }) as SourceState & { id: string };
    const next = change(structuredClone(state));
    if (!next) return null;
    if (await store.compareAndReplaceDoc(path, current as Record<string, unknown> | null, JSON.parse(JSON.stringify(next)))) return next;
  }
  throw new ContentSourceError('Someone else is working with these proposals. Try again.', 409, 'busy');
}

// ── Which sources a site has, and who may use them ───────────────────────────

const mayEdit = (ctx: SourceCtx, type: string) => ctx.contentTypes ? contentTypeAllowed(ctx.contentTypes, type) : ctx.permission !== 'read';
const plural = (types: ContentType[]) => types.map(type => type.label_plural || type.id).join(' and ');

function whyNot(ctx: SourceCtx, types: ContentType[]): string | null {
  const closed = types.filter(type => !mayEdit(ctx, type.id));
  if (closed.length) return `You need to be able to change ${plural(closed)}. Ask an administrator of the site.`;
  return ctx.contentTypes || ctx.permission !== 'read' ? null : 'You can look at this site but not change it.';
}

async function loadSource(ctx: SourceCtx, installation: ExtensionInstallation, contentTypes: ContentType[]): Promise<Source | null> {
  const release = await runnableRelease(installation, 'content_sync');
  if (!release) return null;
  const records = await callRecords(ctx.orgId, ctx.siteId, release, release.manifest.content_sync!);
  return { installation, release, records, types: namedContentTypes(release.manifest.content_sync!, records, contentTypes) };
}

function summary(ctx: SourceCtx, { installation, release, types }: Source): ContentSourceSummary {
  const { content_sync, name } = release.manifest, reason = whyNot(ctx, types);
  return { id: installation.id, app: { id: installation.extension_id, name }, action_label: content_sync!.action_label, source_name: content_sync!.source_name ?? name,
    content_types: types.map(({ id, label_singular, label_plural }) => ({ id, label_singular, label_plural })), can_edit: !reason, why_not: reason };
}

/** The sources of a site that can be used now. */
export async function listContentSources(ctx: SourceCtx): Promise<ContentSourceSummary[]> {
  const installations = await enabledInstallations(ctx.orgId, ctx.siteId);
  if (!installations.length) return [];
  const contentTypes = await siteContentTypes(ctx.orgId, ctx.siteId), found: ContentSourceSummary[] = [];
  for (const installation of installations) {
    try { const source = await loadSource(ctx, installation, contentTypes); if (source) found.push(summary(ctx, source)); }
    catch (error) { if (!(error instanceof AppNotRunnable)) throw error; }
  }
  return found;
}

async function sourceFor(ctx: SourceCtx, installationId: string): Promise<Source> {
  const installation = await getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(ctx.orgId, ctx.siteId, installationId));
  if (installation?.status !== 'enabled') throw new ContentSourceError('Not found', 404, 'not_found');
  try {
    const source = await loadSource(ctx, installation, await siteContentTypes(ctx.orgId, ctx.siteId));
    if (source) return source;
  } catch (error) { if (error instanceof AppNotRunnable) throw new ContentSourceError(error.message, 409, error.code); throw error; }
  throw new ContentSourceError('Not found', 404, 'not_found');
}

function requireEditor(ctx: SourceCtx, source: Source): void {
  mainOnly(ctx);
  const reason = whyNot(ctx, source.types);
  if (reason) throw new ContentSourceError(reason, 403, 'content_permission');
}

// ── Reading ──────────────────────────────────────────────────────────────────

interface Loaded { source: Source; state: SourceState; links: Map<string, SourceLink>; pages: Map<string, Page> }

async function load(ctx: SourceCtx, source: Source): Promise<Loaded> {
  const store = getStore(), path = root(ctx, source.installation.extension_id);
  const [state, links, pages] = await Promise.all([store.getDoc<SourceState>(path), store.listDocs<SourceLink>(`${path}/links`), recordsOfTypes(ctx.orgId, ctx.siteId, source.types)]);
  return { source, state: state ?? {}, links: new Map(links.map(({ id: _id, ...link }) => [link.source_id, link as SourceLink])), pages: new Map(pages.map(page => [page.id, page])) };
}

function describe({ source, pages }: Pick<Loaded, 'source' | 'pages'>, siteId: string) {
  const types = new Map(source.types.map(type => [type.id, type]));
  const shown = (value: unknown, reference: boolean, choices?: Map<string, string>): string => {
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (Array.isArray(value)) return value.map(item => shown(item, reference, choices)).filter(Boolean).join(', ').slice(0, 300);
    if (typeof value === 'object') return JSON.stringify(value).slice(0, 300);
    return (reference ? pages.get(String(value))?.title : choices?.get(String(value))) || String(value).slice(0, 300);
  };
  const say = (contentType: string, name: string, value: unknown) => {
    const field = types.get(contentType)?.fields.find(entry => entry.name === name);
    const choices = field?.option_labels && field.options ? new Map(field.options.map((option, index) => [String(option), field.option_labels![index] ?? String(option)])) : undefined;
    return shown(value, field?.type === 'page_ref' || field?.type === 'page_ref_list', choices);
  };
  return {
    say,
    record: (record_id: string, content_type: string, title: string): SourceRecordView => ({ record_id, content_type, content_type_label: types.get(content_type)?.label_singular ?? content_type, title: pages.get(record_id)?.title || title,
      editor_path: pages.has(record_id) ? `/app/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(record_id)}` : null }),
    fields: (content_type: string, fields: readonly ProposedField[]): SourceFieldView[] => fields.map(({ name, label, yours, theirs, stays }) => ({ name: name === '$title' ? 'title' : name, label, yours: yours ?? null, theirs: theirs ?? null,
      yours_text: say(content_type, name, yours), theirs_text: say(content_type, name, theirs), stays: stays === true })),
  };
}

async function present(ctx: SourceCtx, loaded: Loaded, results?: SourceResult[]): Promise<ContentSourceView> {
  const { source, state, links, pages } = loaded, about = describe(loaded, ctx.siteId), time = Date.now();
  const linked = [...links.values()].filter(link => !link.keep_mine), notes = new Map(linked.map(link => [link.record_id, link.note ?? null]));
  // A record that was visible and is a draft again was hidden by someone: it is not waiting to be shown.
  const waiting = linked.flatMap(link => { const page = pages.get(link.record_id); return page && page.status !== 'published' && page.status !== 'unlisted' && !page.date_published ? [page] : []; });
  const [visibilities, drafted] = await Promise.all([visibilitiesAfterWrite(ctx, waiting.map(page => ({ page }))), waiting.length ? listWorkingCopies(ctx).then(copies => new Set(copies.filter(copy => copy.kind === 'page').map(copy => copy.target_id))) : new Set<string>()]);
  const drafts = waiting.map((page, index) => ({ ...about.record(page.id, page.content_type ?? 'page', page.title),
    fields: (source.types.find(type => type.id === (page.content_type ?? 'page'))?.fields ?? []).filter(field => field.rendered !== false).map(field => ({ label: field.label || field.name, text: about.say(page.content_type ?? 'page', field.name, page.fields?.[field.name]) })).filter(field => field.text).slice(0, 8),
    note: notes.get(page.id) ?? null, unsaved_changes: drafted.has(page.id), visibility: visibilities[index]! })).sort((a, b) => a.title.localeCompare(b.title));
  const proposals = (state.proposals ?? []).map(({ id, kind, record_id, content_type, title, status, fields, note, problem }) => ({ ...about.record(record_id, content_type, title), id, kind, status: pages.get(record_id)?.status ?? status, fields: about.fields(content_type, fields.filter(field => !field.declined)), note: note ?? null, problem: problem ?? null }));
  const fetching = (state.lease_until ?? 0) > time, expires = state.fetched_at ? Date.parse(state.fetched_at) + PROPOSALS_LAST_MS : null;
  const of = (kind: Proposal['kind']) => proposals.filter(proposal => proposal.kind === kind).length;
  const view: Omit<ContentSourceView, 'message'> = {
    ...summary(ctx, source), state: fetching ? 'fetching' : state.problem ? 'failed' : state.fetched_at ? 'ready' : 'never',
    fetched_at: state.fetched_at ?? null, expires_at: expires ? new Date(expires).toISOString() : null, expired: Boolean(proposals.length && expires && expires <= time),
    problem: state.problem ? { message: state.problem, what_to_do: 'Try again in a while. If it goes on, ask an administrator to look at the app\'s settings.' } : null,
    report: state.report || null, warnings: state.warnings ?? [], drafts, proposals,
    your_changes: (state.kept ?? []).map(({ record_id, content_type, title, fields }) => ({ ...about.record(record_id, content_type, title), fields: about.fields(content_type, fields) })),
    keep_mine: [...links.values()].filter(link => link.keep_mine).map(link => ({ ...about.record(link.record_id, link.content_type, link.record_id), source_id: link.source_id })),
    declined: (state.declined ?? []).map(({ source_id, record_id, content_type, title, kind, fields }) => ({ ...about.record(record_id, content_type, title), source_id, kind, fields: about.fields(content_type, fields) })),
    counts: { drafts: drafts.length, new: of('new'), changed: of('changed'), questions: of('question'), removed: of('removed'), your_changes: state.kept?.length ?? 0, declined: state.declined?.length ?? 0, unchanged: state.unchanged ?? 0, not_listed: state.left_out ?? 0 },
    ...(results ? { results } : {}),
  };
  return { ...view, message: message(view) };
}

function message(view: Omit<ContentSourceView, 'message'>): string {
  const { counts } = view, failed = view.results?.filter(result => result.result === 'failed') ?? [];
  const parts = [
    failed.length ? `Not done for ${failed.length === 1 ? `“${failed[0]!.title}”: ${failed[0]!.message}` : `${failed.length} records: ${failed.slice(0, 3).map(result => `“${result.title}”`).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}. Each says why.`}` : '',
    view.problem ? view.problem.message : view.state === 'never' ? `Nothing is fetched yet. ${view.action_label} asks ${view.source_name} and changes nothing visitors see.` : view.state === 'fetching' ? 'Being fetched now.' : '',
    counts.drafts ? `${counts.drafts} ${counts.drafts === 1 ? 'new record is a draft' : 'new records are drafts'}, which visitors do not see.` : '',
    counts.changed ? `${counts.changed} ${counts.changed === 1 ? 'record has' : 'records have'} new values to look at. Nothing changes until you accept.` : '',
    counts.questions ? `${counts.questions} ${counts.questions === 1 ? 'question' : 'questions'} about records of your own.` : '',
    counts.new ? `${counts.new} more can be added.` : '',
    view.expired ? 'The proposals are too old to accept. Fetch again.' : '',
  ].filter(Boolean);
  return parts.join(' ') || (view.state === 'ready' ? 'Everything says what the source says.' : '');
}

export async function readContentSource(ctx: SourceCtx, installationId: string): Promise<ContentSourceView> {
  mainOnly(ctx);
  return present(ctx, await load(ctx, await sourceFor(ctx, installationId)));
}

// ── Fetching ─────────────────────────────────────────────────────────────────

export async function fetchContentSource(ctx: SourceCtx, installationId: string): Promise<ContentSourceView> {
  const source = await sourceFor(ctx, installationId), { installation, release } = source;
  requireEditor(ctx, source);
  const path = root(ctx, installation.extension_id), lease = randomUUID(), started = Date.now();
  const taken = await updateState(path, state => (state.lease_until ?? 0) > started ? null : started - (Date.parse(state.started_at ?? '') || 0) < PAUSE_MS ? null
    : { ...state, lease, lease_until: started + LEASE_MS, started_at: new Date(started).toISOString() });
  if (!taken) throw new ContentSourceError('This was fetched a moment ago, or is being fetched now. Wait a few seconds.', 409, 'fetch_running', { retry_after_seconds: PAUSE_MS / 1000 });
  try {
    const before = await load(ctx, source);
    let answer: ReturnType<typeof sourceAnswer>;
    try { answer = await ask(ctx, before); }
    catch (error) {
      // The message is made here; what was sent holds a key and is never logged.
      logWarning('content_source_failed', error instanceof Error ? error.name : 'unknown', { org_id: ctx.orgId, site_id: ctx.siteId, app: installation.extension_id });
      const problem = error instanceof ContentSourceError ? error.message : callProblem(error, 'Nothing was changed.');
      await updateState(path, state => state.lease === lease ? { ...state, problem } : null);
      return await finish();
    }
    if (answer.stopped) {
      await updateState(path, state => state.lease === lease ? { ...state, problem: answer.report || 'The source could not be read. Nothing was changed.', report: '', warnings: answer.warnings } : null);
      return await finish();
    }
    // Compared with what is saved now, not with what was sent a moment ago.
    const loaded = await load(ctx, source), types = new Map(source.types.map(type => [type.id, type]));
    const usable = answer.items.filter(item => {
      const unknown = Object.keys(item.fields).filter(name => !types.get(item.content_type)!.fields.some(field => field.name === name));
      const invalid = unknown.length ? `${unknown.join(', ')} ${unknown.length === 1 ? 'is not a field' : 'are not fields'} of ${types.get(item.content_type)!.label_plural}` : validatePageFields(types.get(item.content_type)!, item.fields);
      if (invalid) answer.warnings.push({ code: 'item_invalid', message: `“${item.title}” cannot be used: ${invalid}.` });
      return !invalid;
    });
    const compared = compareWithSite({ items: usable, together: answer.together, pages: loaded.pages, links: loaded.links, types });
    let size = 0;
    const fits = compared.proposals.filter(proposal => (size += JSON.stringify(proposal).length) <= STATE_CHARACTERS);
    const stored = await updateState(path, state => state.lease === lease ? { ...state, problem: null, report: answer.report, warnings: answer.warnings.slice(0, 100), fetched_at: now(), fetched_by: ctx.actorId,
      proposals: fits, kept: compared.kept.slice(0, 200), declined: compared.declined.slice(0, 200), unchanged: compared.unchanged, left_out: compared.proposals.length - fits.length } : null);
    if (!stored) throw new ContentSourceError('Someone else fetched at the same time. Read the proposals again.', 409, 'fetch_running');
    for (const link of compared.seen) await getStore().setDoc(linkPath(ctx, installation.extension_id, link.source_id), plain(link));

    // One that waited since it could not be added is tried again: what it points to may be here now.
    const fresh = inOrder(fits, types).filter(proposal => proposal.kind === 'new').slice(0, DRAFTS_PER_FETCH), results: SourceResult[] = [];
    const locked = fresh.length > 0 && await structureLockApplies(ctx);
    for (const proposal of fresh) results.push(locked ? failedResult(proposal, 'structure_locked', STRUCTURE_LOCKED_MESSAGE) : await attempt(proposal, () => addDraft(ctx, source, proposal, fits)));
    await settle(path, results, fresh);
    await recordExtensionAudit({ ownerOrgId: ctx.orgId, siteId: ctx.siteId, extensionId: installation.extension_id, installationId, action: 'extension.content_fetched', actorId: ctx.actorId,
      metadata: { version: release.version, items: answer.items.length, added: results.filter(result => result.result === 'added').length } });
    await unlock();
    return await present(ctx, await load(ctx, source), results);
  } finally { await unlock(); }

  async function unlock() { await updateState(path, state => state.lease === lease ? { ...state, lease: null, lease_until: 0 } : null); }
  async function finish() { await unlock(); return present(ctx, await load(ctx, source)); }
}

function readSecret(encrypted: string): string {
  try { return decryptSecret(encrypted); }
  catch { throw new ContentSourceError('The stored key could not be read. An administrator needs to enter it again.', 409, 'secret_unreadable'); }
}

async function ask(ctx: SourceCtx, { source, pages, links }: Loaded) {
  const { installation, release, records, types } = source, call = release.manifest.content_sync!, { orgId, siteId } = ctx;
  const [{ public_config: config = {} }, { live_base_url: _files, ...site }, copies] = await Promise.all([versionedExtensionInstallation(installation, release.manifest.config_schema, MAIN_VERSION_ID), appSiteContext(orgId, siteId, null), listWorkingCopies(ctx)]);
  const linked = new Map([...links.values()].filter(link => !link.keep_mine).map(link => [link.record_id, link.source_id]));
  const drafted = new Set(copies.filter(copy => copy.kind === 'page').map(copy => copy.target_id));
  // In clear only here and in the body of this one signed request.
  const secrets = Object.fromEntries(namedSecrets(call).flatMap(key => installation.secret_config_enc?.[key] ? [[key, readSecret(installation.secret_config_enc[key])]] : []));
  const body = { input_format: call.input_format, org_id: orgId, site_id: siteId, provider_version: release.version, config, secrets, records, site,
    content: {
      pages: [...pages.values()].map(page => ({ id: page.id, content_type: page.content_type ?? 'page', status: page.status, title: page.title, fields: Object.fromEntries(Object.entries(page.fields ?? {}).filter(([name]) => !name.startsWith('_'))),
        source_id: linked.get(page.id) ?? null, has_unsaved_changes: drafted.has(page.id), ...(page.own_page === false ? { own_page: false } : {}) })),
      content_types: types.map(type => appContentType(type, { publicOnly: false })),
    } };
  return sourceAnswer(await callContractApp(installation, release, 'content_sync', call.path, body, CONTENT_SYNC_LIMITS), { types, secrets: Object.values(secrets) });
}

// ── Writing ──────────────────────────────────────────────────────────────────

const failedResult = (proposal: Pick<Proposal, 'record_id' | 'title'>, code: string, text: string): SourceResult => ({ record_id: proposal.record_id, title: proposal.title, result: 'failed', code, message: text });

/** One record at a time: what is wrong with one says nothing about the next. */
async function attempt(proposal: Pick<Proposal, 'record_id' | 'title'>, work: () => Promise<SourceResult['result']>): Promise<SourceResult> {
  try { return { record_id: proposal.record_id, title: proposal.title, result: await work() }; }
  catch (error) {
    if (error instanceof WorkingCopyError || error instanceof ContentSourceError) return { ...failedResult(proposal, error.code ?? 'refused', error.message), ...(error.code === 'needs_records' ? { needs: error.details!.needs as SourceResult['needs'] } : {}) };
    if (error instanceof PageWriteConflict) return failedResult(proposal, 'outdated', OUTDATED);
    logWarning('content_source_write_failed', error, { record: proposal.record_id });
    return failedResult(proposal, 'write_failed', 'It could not be saved. Try again.');
  }
}
const OUTDATED = 'It was changed after it was fetched. Fetch again to see what still differs.';

/** Handled proposals leave the list; one that failed stays and says why. */
async function settle(path: string, results: SourceResult[], proposals: readonly Proposal[]): Promise<void> {
  const outcome = new Map(proposals.map((proposal, index) => [proposal.id, results[index]!]));
  if (outcome.size) await updateState(path, state => ({ ...state, proposals: (state.proposals ?? []).flatMap(proposal => {
    const result = outcome.get(proposal.id);
    return !result ? [proposal] : result.result === 'failed' ? [{ ...proposal, problem: result.message }] : [];
  }) }));
}

const provenance = (source: Source) => `app:${source.installation.extension_id}`;
const plain = (link: SourceLink) => JSON.parse(JSON.stringify(link)) as Record<string, unknown>;
interface StoredLink { path: string; link: SourceLink | null; expected: Record<string, unknown> | null }
async function readLink(ctx: SourceCtx, source: Source, sourceId: string): Promise<StoredLink> {
  const path = linkPath(ctx, source.installation.extension_id, sourceId), expected = await getStore().getDoc<SourceLink>(path);
  return { path, expected: expected as Record<string, unknown> | null, link: expected };
}
const linkEffect = ({ path, expected }: StoredLink, link: SourceLink): ConditionalEffect => ({ path, data: plain(link), expected, replace: true });
/** Only an answer is remembered; the record is not written. */
async function writeLink(stored: StoredLink, link: SourceLink): Promise<void> {
  if (!await getStore().compareAndReplaceDoc(stored.path, stored.expected, plain(link))) throw new ContentSourceError('It was answered a moment ago.', 409, 'outdated');
}
const newLink = (ctx: SourceCtx, proposal: Proposal, record_id: string): SourceLink => ({ source_id: proposal.source_id, record_id, content_type: proposal.content_type, seen: {}, by: ctx.actorId, at: now(),
  ...(record_id === proposal.item.record_id ? {} : { asked_id: proposal.item.record_id }), ...(proposal.note ? { note: proposal.note } : {}) });

const typeOf = (source: Source, id: string) => source.types.find(type => type.id === id)!;
const pageAt = (ctx: SourceCtx, id: string) => vstore.page(ctx.orgId, ctx.siteId, MAIN_VERSION_ID, id);

/** The proposal with its references at the records that stand for them now: a question about one of them may have been answered since. */
async function settled(ctx: SourceCtx, source: Source, proposal: Proposal, others: readonly Proposal[]): Promise<Proposal> {
  const links = await getStore().listDocs<SourceLink>(`${root(ctx, source.installation.extension_id)}/links`), aliases = recordAliases(links), type = typeOf(source, proposal.content_type);
  const item = withAliases(proposal.item, type, aliases);
  const next = item === proposal.item ? proposal : { ...proposal, item, fields: proposal.fields.map(field => field.name in item.fields ? { ...field, theirs: item.fields[field.name] } : field) };
  // Never a record that points at nothing: a match without its team is worse than one that waits.
  const written = next.kind === 'changed' || next.kind === 'question' ? acceptedValues(next).fields : item.fields;
  for (const { field } of refFields(type)) for (const id of refIds(written[field.name])) {
    if (await pageAt(ctx, id)) continue;
    const other = others.find(entry => entry.item.record_id === id || entry.record_id === id);
    throw new ContentSourceError(`Its ${field.label || field.name} “${other?.title ?? id}” is not on the site${other?.kind === 'question' ? ' yet. Answer the question about it first.' : other ? ', because it could not be added. See what is wrong with it first.' : '.'}`, 409, 'reference_missing');
  }
  return next;
}

/** A new record is always a draft, whatever the app says. The link is written with it or not at all. */
async function addDraft(ctx: SourceCtx, source: Source, proposal: Proposal, others: readonly Proposal[]): Promise<'added'> {
  if (await structureLockApplies(ctx)) throw new ContentSourceError(STRUCTURE_LOCKED_MESSAGE, 403, 'structure_locked');
  const { item } = await settled(ctx, source, proposal, others), stored = await readLink(ctx, source, proposal.source_id);
  if (stored.link && (stored.link.keep_mine || await pageAt(ctx, stored.link.record_id))) throw new ContentSourceError('It is on the site already.', 409, 'outdated');
  // Its own id, or the next free one when a record of the editor has it.
  let id = stored.link && !stored.link.never_added ? stored.link.record_id : item.record_id;
  for (let n = 2; await pageAt(ctx, id); n++) id = `${item.record_id.slice(0, 94)}-${n}`;
  const link: SourceLink = { ...newLink(ctx, proposal, id), seen: seenValues(item) };
  await createPage(ctx, { id, title: item.title, content_type: item.content_type, status: 'draft', fields: Object.fromEntries(Object.entries(item.fields).filter(([, value]) => value !== null && value !== '')), ...(item.own_page === false ? { own_page: false } : {}) } as Partial<Page>,
    ctx.actor, ctx.actorId, undefined, undefined, { effects: [linkEffect(stored, link)], importRunId: provenance(source) });
  return 'added';
}

/** Writes what the editor accepted, unless anything it rests on has changed. */
async function applyProposal(ctx: SourceCtx, source: Source, raw: Proposal, others: readonly Proposal[]): Promise<'updated'> {
  const proposal = await settled(ctx, source, raw, others), stored = await readLink(ctx, source, proposal.source_id);
  if (proposal.kind === 'changed' ? !stored.link || stored.link.keep_mine : stored.link) throw new ContentSourceError(OUTDATED, 409, 'outdated');
  const values = acceptedValues(proposal), unwritten = new Set(proposal.fields.filter(field => field.stays || field.declined).map(field => field.name));
  const link: SourceLink = { ...(stored.link ?? newLink(ctx, proposal, proposal.record_id)), seen: { ...stored.link?.seen, ...Object.fromEntries(Object.entries(seenValues(proposal.item)).filter(([name]) => !unwritten.has(name))) } };
  const effect = linkEffect(stored, link);
  const check = (page: Page) => {
    const held = heldValues(proposal.item, page);
    if ((page.content_type ?? 'page') !== proposal.content_type || Object.entries(proposal.expect).some(([name, value]) => !sameValue(held[name], value))) throw new ContentSourceError(OUTDATED, 409, 'outdated');
  };
  const update = { ...(values.title === undefined ? {} : { title: values.title }), ...(Object.keys(values.fields).length ? { fields: values.fields } : {}) };
  const sources = Object.fromEntries(['title', ...Object.keys(values.fields)].map(name => [name, { import_run_id: provenance(source) }]));
  if (Object.keys(update).length) await commitWorkingCopy(ctx, { kind: 'page', id: proposal.record_id }, ctx.actorId, ctx.actor, undefined, { fields: update, check, sources, effects: [effect] });
  else {
    // Nothing differs: only that the two are the same is new.
    const page = await pageAt(ctx, proposal.record_id);
    if (!page) throw new ContentSourceError('The record is gone.', 409, 'outdated');
    check(page);
    await writeLink(stored, link);
  }
  return 'updated';
}

/** Turned down for as long as the source says exactly this. */
async function declineProposal(ctx: SourceCtx, source: Source, proposal: Proposal): Promise<'declined'> {
  const stored = await readLink(ctx, source, proposal.source_id), { link } = stored;
  if (proposal.kind === 'question') throw new ContentSourceError('Answer the question instead: use the source\'s data, keep yours, or say that they are two different ones.', 400, 'not_a_proposal');
  if (link?.keep_mine || (proposal.kind !== 'new' && !link)) throw new ContentSourceError(OUTDATED, 409, 'outdated');
  if (proposal.kind === 'changed') await writeLink(stored, { ...link!, declined: { ...link!.declined, ...Object.fromEntries(proposal.fields.filter(field => !field.stays).map(field => [field.name, valueDigest(field.theirs)])) } });
  else await writeLink(stored, { ...(link ?? { ...newLink(ctx, proposal, proposal.item.record_id), never_added: true }), turned_down: itemDigest(proposal.item) });
  return 'declined';
}

/** Takes away a draft nobody has worked on, and remembers the no. Whatever someone wrote is never deleted here. */
async function declineDraft(ctx: SourceCtx, source: Source, id: string, { links, state, pages }: Loaded): Promise<{ result: 'declined'; item: DeclinedItem }> {
  const link = [...links.values()].find(entry => entry.record_id === id && !entry.keep_mine), page = pages.get(id);
  if (!link || !page) throw new ContentSourceError('It is not a new record from this source.', 404, 'not_found');
  if (page.status === 'published' || page.status === 'unlisted' || page.date_published) throw new ContentSourceError('It has been visible. Open it to hide or delete it.', 409, 'not_new');
  if (await structureLockApplies(ctx)) throw new ContentSourceError(STRUCTURE_LOCKED_MESSAGE, 403, 'structure_locked');
  const touched = await readWorkingCopy(ctx, { kind: 'page', id }) ?? (await listRevisions({ orgId: ctx.orgId, siteId: ctx.siteId, versionId: MAIN_VERSION_ID, kind: 'page', resourceIds: [id] }))[0];
  if (touched) throw new ContentSourceError('Someone has changed it. Open it and delete it there if you do not want it.', 409, 'changed_here');
  const proposal = state.proposals?.find(entry => entry.source_id === link.source_id), stored = await readLink(ctx, source, link.source_id), type = typeOf(source, link.content_type);
  await writeLink(stored, { ...link, turned_down: proposal ? itemDigest(proposal.item) : seenDigest(link.seen) });
  await vstore.deletePage(ctx.orgId, ctx.siteId, MAIN_VERSION_ID, id);
  return { result: 'declined', item: { source_id: link.source_id, record_id: id, content_type: link.content_type, title: page.title, kind: 'removed',
    fields: Object.keys(link.seen).filter(name => name !== '$title').flatMap(name => { const value = page.fields?.[name]; return value === undefined || value === null || value === '' ? [] : [{ name, label: type.fields.find(field => field.name === name)?.label || name, yours: null, theirs: value }]; }) } };
}

export interface AcceptInput {
  /** Proposals to use: add, change, or for a question take the source's data for the record. */
  use?: unknown;
  /** Questions answered "keep mine". Not asked again. */
  keep?: unknown;
  /** Questions answered "these are two different ones": the source's is added as a draft of its own. */
  separate?: unknown;
  /** Proposals turned down. They come back when the source says something else. */
  decline?: unknown;
  /** New drafts turned down: taken away, and not added again while the source says the same. */
  decline_records?: unknown;
  /** source_ids of `keep_mine` or `declined`: forget the answer and ask at the next fetch. */
  ask_again?: unknown;
}
const ids = (value: unknown, name: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id)) throw new ContentSourceError(`${name} must be a list of ids`, 400, 'invalid_request');
  return [...new Set(value as string[])];
};

export async function acceptProposals(ctx: SourceCtx, installationId: string, input: AcceptInput): Promise<ContentSourceView> {
  const source = await sourceFor(ctx, installationId), statePath = root(ctx, source.installation.extension_id);
  requireEditor(ctx, source);
  const answers = (['use', 'keep', 'separate', 'decline'] as const).flatMap(answer => ids(input[answer], answer).map(id => ({ id, answer })));
  const drafts = ids(input.decline_records, 'decline_records'), again = ids(input.ask_again, 'ask_again'), total = answers.length + drafts.length + again.length;
  if (!total) throw new ContentSourceError('Choose at least one proposal.', 400, 'invalid_request');
  if (total > MAX_PER_REQUEST) throw new ContentSourceError(`Send at most ${MAX_PER_REQUEST} at a time.`, 400, 'too_many');
  if (new Set(answers.map(({ id }) => id)).size !== answers.length) throw new ContentSourceError('A proposal can have only one answer.', 400, 'invalid_request');
  const loaded = await load(ctx, source), { state, links } = loaded, all = state.proposals ?? [];
  if (answers.length && (!state.fetched_at || Date.parse(state.fetched_at) + PROPOSALS_LAST_MS <= Date.now())) throw new ContentSourceError('The proposals are too old. Fetch again.', 409, 'proposals_expired');
  const known = new Map(all.map(proposal => [proposal.id, proposal])), results: SourceResult[] = [], handled: Proposal[] = [], outcome: SourceResult[] = [], declined: DeclinedItem[] = [];
  for (const { id } of answers) if (!known.has(id)) results.push({ record_id: '', title: id, result: 'failed', code: 'outdated', message: 'It is not among the proposals of the last fetch. Read them again.' });
  const answerOf = new Map(answers.map(({ id, answer }) => [id, answer]));
  // Answers about records come before the records that point to them.
  for (const proposal of inOrder(all, new Map(source.types.map(type => [type.id, type])))) {
    const answer = answerOf.get(proposal.id);
    if (!answer) continue;
    const result = await attempt(proposal, async (): Promise<SourceResult['result']> => {
      if (answer === 'decline') return declineProposal(ctx, source, proposal);
      if (answer !== 'use') {
        if (proposal.kind !== 'question') throw new ContentSourceError('Only a question can be answered like that. Use the proposal or turn it down.', 400, 'not_a_question');
        if (answer === 'separate') return addDraft(ctx, source, proposal, all);
        const stored = await readLink(ctx, source, proposal.source_id);
        if (stored.link) throw new ContentSourceError('It was answered a moment ago.', 409, 'outdated');
        await writeLink(stored, { ...newLink(ctx, proposal, proposal.record_id), keep_mine: true });
        return 'kept';
      }
      if (proposal.kind === 'new' || proposal.kind === 'removed') return addDraft(ctx, source, proposal, all);
      if (proposal.kind === 'question' && [...links.values()].some(other => other.record_id === proposal.record_id && !other.keep_mine)) throw new ContentSourceError(OUTDATED, 409, 'outdated');
      return applyProposal(ctx, source, proposal, all);
    });
    if (result.result === 'declined') declined.push({ source_id: proposal.source_id, record_id: proposal.record_id, content_type: proposal.content_type, title: proposal.title, kind: proposal.kind as DeclinedItem['kind'], fields: proposal.fields.filter(field => !field.stays) });
    handled.push(proposal); outcome.push(result); results.push(result);
  }
  for (const id of drafts) results.push(await attempt({ record_id: id, title: loaded.pages.get(id)?.title ?? id }, async () => {
    const done = await declineDraft(ctx, source, id, loaded);
    declined.push(done.item);
    return done.result;
  }));
  const forgotten = new Set<string>();
  for (const sourceId of again) results.push(await attempt({ record_id: links.get(sourceId)?.record_id ?? '', title: state.declined?.find(entry => entry.source_id === sourceId)?.title ?? loaded.pages.get(links.get(sourceId)?.record_id ?? '')?.title ?? sourceId }, async () => {
    const stored = await readLink(ctx, source, sourceId);
    if (!stored.link || !(stored.link.keep_mine || stored.link.declined || stored.link.turned_down)) throw new ContentSourceError('There is no such answer to take back.', 404, 'not_found');
    const { declined: _values, turned_down: _item, ...link } = stored.link;
    if (link.keep_mine || link.never_added) await getStore().deleteDoc(stored.path); else await writeLink(stored, link);
    forgotten.add(sourceId);
    return 'asked_again';
  }));
  await settle(statePath, outcome, handled);
  const gone = new Set(declined.map(entry => entry.source_id));
  if (declined.length || forgotten.size) await updateState(statePath, current => ({ ...current, declined: [...(current.declined ?? []).filter(entry => !forgotten.has(entry.source_id) && !gone.has(entry.source_id)), ...declined],
    // A draft that was taken away has nothing left to change.
    proposals: (current.proposals ?? []).filter(proposal => !drafts.includes(proposal.record_id) || !gone.has(proposal.source_id)) }));
  return present(ctx, await load(ctx, source), await withVisibility(ctx, results));
}

/** What a record must have visible beside it, and what is only worth knowing. */
interface Neighbours { needs: Array<{ label: string; id: string }>; notes: Array<{ label: string; id: string }> }
function neighbours(page: Page, type: ContentType): Neighbours {
  const all = refFields(type).flatMap(({ field }) => refIds(page.fields?.[field.name]).map(id => ({ label: field.label || field.name, id, required: field.required === true })));
  return { needs: all.filter(entry => entry.required), notes: all.filter(entry => !entry.required) };
}

/** Makes chosen records from the source visible, as saving them with the status Visible would. */
export async function showSourceRecords(ctx: SourceCtx, installationId: string, recordIds: unknown): Promise<ContentSourceView> {
  const source = await sourceFor(ctx, installationId);
  requireEditor(ctx, source);
  const chosen = ids(recordIds, 'record_ids');
  if (!chosen.length) throw new ContentSourceError('Choose at least one record.', 400, 'invalid_request');
  if (chosen.length > MAX_PER_REQUEST) throw new ContentSourceError(`Send at most ${MAX_PER_REQUEST} at a time.`, 400, 'too_many');
  const { links } = await load(ctx, source), linked = new Set([...links.values()].filter(link => !link.keep_mine).map(link => link.record_id));
  const types = new Map((await siteContentTypes(ctx.orgId, ctx.siteId)).map(type => [type.id, type])), pages = new Map<string, Page | null>();
  const read = async (id: string) => { if (!pages.has(id)) pages.set(id, await pageAt(ctx, id)); return pages.get(id)!; };
  const kindOf = (page: Page) => types.get(page.content_type ?? DEFAULT_CONTENT_TYPE.id);
  // A record of the editor may be shown here only because one from the source cannot be without it.
  const needed = new Set<string>();
  for (const id of chosen) { const page = linked.has(id) ? await read(id) : null, type = page && kindOf(page); if (page && type) for (const need of neighbours(page, type).needs) needed.add(need.id); }
  const results = new Map<string, SourceResult>();
  const show = async (id: string, above: readonly string[]): Promise<void> => {
    if (results.has(id) || above.includes(id)) return;
    const page = await read(id), type = page && kindOf(page), about = { record_id: id, title: page?.title || id }, beside = page && type ? neighbours(page, type) : { needs: [], notes: [] };
    for (const { id: other } of beside.needs) if (chosen.includes(other)) await show(other, [...above, id]);
    const result = await attempt(about, async () => {
      if (!page || !type || !(linked.has(id) || needed.has(id))) throw new ContentSourceError(`It is not a record from ${source.release.manifest.content_sync!.source_name ?? source.release.manifest.name}.`, 404, 'not_found');
      if (!mayEdit(ctx, type.id)) throw new ContentSourceError(`You cannot change ${type.label_plural}. Ask an administrator of the site.`, 403, 'content_permission');
      if (page.status === 'published') return 'already_visible';
      if (await readWorkingCopy(ctx, { kind: 'page', id })) throw new ContentSourceError('It has unsaved changes. Open it, save or discard them, and try again.', 409, 'unsaved_changes');
      const hidden: Array<{ label: string; id: string; page: Page | null }> = [];
      for (const need of beside.needs) { const other = await read(need.id); if (other?.status !== 'published') hidden.push({ ...need, page: other }); }
      if (hidden.length) {
        const [first] = hidden, gone = hidden.find(entry => !entry.page);
        if (gone) throw new ContentSourceError(`Its ${gone.label} is no longer on the site, so visitors would see it without one. Open it and choose another.`, 409, 'needs_missing');
        const failed = hidden.find(entry => results.get(entry.id)?.result === 'failed');
        if (failed) throw new ContentSourceError(`Its ${failed.label} “${failed.page!.title}” could not be shown, so visitors would see it without one.`, 409, 'needs_failed');
        throw new ContentSourceError(`Its ${first!.label} “${first!.page!.title}” is a draft, so visitors would see it without one.`, 409, 'needs_records', { needs: [...new Map(hidden.map(entry => [entry.id, { record_id: entry.id, title: entry.page!.title }])).values()] });
      }
      await applyContentWrite(ctx, { kind: 'page', id }, { status: 'published' }, { updatedBy: ctx.actorId, actor: ctx.actor });
      pages.set(id, { ...page, status: 'published' });
      return 'shown';
    });
    if (result.result === 'shown') {
      const warnings: string[] = [];
      for (const { label, id: other } of [...beside.needs, ...beside.notes]) {
        const target = await read(other), pictures = target ? kindOf(target)?.fields.filter(field => field.type === 'image' && field.rendered !== false) ?? [] : [];
        if (target?.status !== 'published') warnings.push(`Its ${label} “${target?.title ?? other}” is ${target ? 'a draft' : 'no longer on the site'}, so visitors do not see it.`);
        else if (pictures.length && pictures.every(field => !target.fields?.[field.name])) warnings.push(`“${target.title}” has no picture (${pictures.map(field => field.label || field.name).join(', ')}).`);
      }
      if (warnings.length) result.warnings = [...new Set(warnings)];
    }
    results.set(id, result);
  };
  for (const id of chosen) await show(id, []);
  const listed = chosen.map(id => results.get(id)!);
  if (listed.some(result => result.result === 'shown')) await markSiteDirty(ctx.orgId, ctx.siteId, ctx.versionId);
  return present(ctx, await load(ctx, source), await withVisibility(ctx, listed));
}

/** What visitors see now of every record the request wrote. */
async function withVisibility(ctx: SourceCtx, results: SourceResult[]): Promise<SourceResult[]> {
  const written = results.filter(result => result.record_id && result.result !== 'failed');
  if (!written.length) return results;
  const pages = new Map((await Promise.all(written.map(result => getStore().getDoc<Page>(paths.page(ctx.orgId, ctx.siteId, result.record_id))))).flatMap(page => page ? [[page.id, page] as const] : []));
  const found = written.filter(result => pages.has(result.record_id)), answers = await visibilitiesAfterWrite(ctx, found.map(result => ({ page: pages.get(result.record_id)! })));
  const visibility = new Map(found.map((result, index) => [result.record_id, answers[index]!]));
  return results.map(result => visibility.has(result.record_id) && result.result !== 'failed' ? { ...result, visibility: visibility.get(result.record_id)! } : result);
}

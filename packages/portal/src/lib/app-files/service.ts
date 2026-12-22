// Files that apps have Core write beside a site's live files (manifest
// `live_files`), such as a calendar people subscribe to.
//
// When something they show is saved, Core sends the app the records visitors
// may see, and writes the files it returns to the site's media storage. The
// app never meets a visitor and stores nothing: when it is down, the last
// files stay.
//
// The work runs from the durable work index (scheduling/worker.ts,
// `app_live_files`), never inside a save or a publication: a save only notes
// that something changed. One run at a time per site; what is saved during a
// run makes it look once more. An app is called only when what it would be
// sent has changed, and a call that failed is tried again, ever further apart.

import { createHash, randomUUID } from 'node:crypto';
import { isArchivedSite, MAIN_VERSION_ID, paths, type ContentType, type ExtensionInstallation, type ExtensionLiveFiles, type ExtensionVersion, type Page, type PageSummary, type Site } from '@typeroll/shared';
import { AppNotRunnable, callRecords, enabledInstallations, namedContentTypes, runnableRelease, siteContentTypes, type AppWarning } from '../app-records/load';
import { getStore } from '../datastore';
import { callContractApp, ContractCallError } from '../extensions/contract-calls';
import { versionedExtensionInstallation } from '../extensions/version-config';
import { OrganizationAccessError, readOrganizationAccess } from '../organization-access';
import { deleteAppFiles, liveFilesTarget, liveStatePath, liveStorageKey, publishAppFile, type LiveTarget } from '../publishing/live-files';
import { recordContent, recordStamp } from '../record-version';
import { runMaintenance } from '../runtime/background-tasks';
import { logWarning } from '../runtime/error-log';
import { putScheduledWork, workPath, type ScheduledWork } from '../scheduling/index';
import { workLocation } from '../scheduling/objects';
import { appSiteContext, visibleRecords } from './input';
import { LIVE_FILES_LIMITS, liveFilesAnswer, liveFilesRequest, type ReturnedFile } from './contract';

const LEASE_MS = 90_000;
const MAX_ROUNDS = 4;
/** Several saves in a row become one call. */
const SETTLE_MS = 2_000;
const MINUTE = 60_000;
/** Pauses before a failed app is asked again; after the last one it waits for the next save or publication. */
export const RETRY_DELAYS_MS = [1, 5, 15, 60, 180, 360, 720, 1440, 1440].map(minutes => minutes * MINUTE);

export interface AppFile {
  name: string;
  title: string;
  summary: string;
  bytes: number;
  sha256: string;
  written_at: string;
  /** The saved version of each record it shows, and since when visitors see that. An object inside an array: the store merges other objects. */
  records: Record<string, { version: string; content: string; since: string }>;
}
export interface AppFilesResult {
  installation_id: string;
  extension_id: string;
  app_name: string;
  app_version: string;
  /** Content types its settings name. */
  types: string[];
  files: AppFile[];
  warnings: AppWarning[];
  /** Saves before this moment were looked at. */
  read_at: string | null;
  /** What it was last sent, once everything it answered is written. */
  input_digest: string | null;
  storage: string | null;
  problem: string | null;
  problem_at: string | null;
  attempts: number;
  next_attempt_at: string | null;
}
export interface AppFilesState {
  requested?: string;
  requested_at?: string;
  /** The next run asks every app again, also for the same input. */
  force?: boolean;
  lease?: string | null;
  lease_until?: number;
  /** Content types whose records the apps are sent, with those they refer to. */
  types?: string[];
  /** Why no file can be written for this site. */
  unavailable?: { reason: string; message: string } | null;
  base_url?: string | null;
  apps?: AppFilesResult[];
}

const statePath = (orgId: string, siteId: string) => liveStatePath(orgId, siteId, 'apps');
export const readAppFilesState = (orgId: string, siteId: string) => getStore().getDoc<AppFilesState>(statePath(orgId, siteId));

/** Something the files may show has changed: they are looked at soon, after the answer. */
export async function requestAppFiles(orgId: string, siteId: string, options: { force?: boolean } = {}): Promise<void> {
  const store = getStore(), path = statePath(orgId, siteId), source = paths.site(orgId, siteId), now = Date.now();
  await store.createDocIfMissing(path, {});
  await store.updateDoc(path, { requested: randomUUID(), requested_at: new Date(now).toISOString(), ...(options.force ? { force: true } : {}) });
  const waiting = await (await workLocation(source)).store.getDoc<ScheduledWork>(workPath(source, 'app_live_files'));
  // A run that has not begun covers this save too.
  if (waiting && waiting.due_at <= now + SETTLE_MS && (waiting.lease_until ?? 0) <= now) return;
  await putScheduledWork({ kind: 'app_live_files', source, due_at: now + SETTLE_MS, generation: randomUUID(), payload: {} });
}

/** Records of these types were saved or removed on main. Costs one small read where no app writes files. */
export async function appFilesRecordsChanged(orgId: string, siteId: string, types: Array<string | undefined>): Promise<void> {
  await runMaintenance(async () => {
    const state = await readAppFilesState(orgId, siteId);
    if (state && (!state.types || types.some(type => state.types!.includes(type ?? 'page')))) await requestAppFiles(orgId, siteId);
  }, 'app files will be written at the next save');
}

/** The site itself, an app's settings or its installation changed. Never fails what changed it. */
export async function appFilesSiteChanged(orgId: string, siteId: string, options: { installation?: boolean } = {}): Promise<void> {
  await runMaintenance(async () => {
    // Only an installation can bring the first file.
    if (options.installation ? await readAppFilesState(orgId, siteId) || await declaresFiles(orgId, siteId) : await readAppFilesState(orgId, siteId)) await requestAppFiles(orgId, siteId);
  }, 'app files will be written at the next save');
}

async function declaresFiles(orgId: string, siteId: string): Promise<boolean> {
  for (const installation of await enabledInstallations(orgId, siteId)) {
    try { if (await runnableRelease(installation, 'live_files')) return true; } catch (error) { if (!(error instanceof AppNotRunnable)) throw error; }
  }
  return false;
}

/** Brings the files of every app on the site up to date. Returns when it wants to run again, or null. */
export async function runAppFiles(orgId: string, siteId: string, now = Date.now()): Promise<number | null> {
  const store = getStore(), path = statePath(orgId, siteId), lease = randomUUID();
  await store.createDocIfMissing(path, {});
  const held = await store.compareAndUpdateDoc<AppFilesState>(path, state => (state.lease_until ?? 0) <= Date.now(), { lease, lease_until: Date.now() + LEASE_MS });
  if (!held) return now + LEASE_MS / 3;
  const renew = async () => { if (!await store.compareAndUpdateDoc<AppFilesState>(path, state => state.lease === lease, { lease_until: Date.now() + LEASE_MS })) throw new Error('Another run took over the app files'); };
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const state = await store.getDoc<AppFilesState>(path);
      if (state?.lease !== lease) return null;
      const next = await bringUpToDate(orgId, siteId, state, renew);
      if (!await store.compareAndUpdateDoc<AppFilesState>(path, current => current.lease === lease, { ...next, force: false, lease_until: Date.now() + LEASE_MS })) return null;
      if (await store.compareAndUpdateDoc<AppFilesState>(path, current => current.lease === lease && current.requested === state.requested, { lease: null, lease_until: 0 })) {
        const retries = (next.apps ?? []).flatMap(app => app.next_attempt_at ? [Date.parse(app.next_attempt_at)] : []);
        return retries.length ? Math.min(...retries) : null;
      }
    }
    // Saved without a pause: the rest follows a little later.
    return Date.now() + MINUTE;
  } finally {
    await store.compareAndUpdateDoc<AppFilesState>(path, current => current.lease === lease, { lease: null, lease_until: 0 });
  }
}

async function bringUpToDate(orgId: string, siteId: string, state: AppFilesState, renew: () => Promise<void>): Promise<AppFilesState> {
  const site = await getStore().getDoc<Site>(paths.site(orgId, siteId));
  const target = await liveFilesTarget(orgId, siteId);
  const installed = site && !isArchivedSite(site) ? await enabledInstallations(orgId, siteId) : [];
  const before = new Map((state.apps ?? []).map(app => [app.installation_id, app]));
  const apps: AppFilesResult[] = [], types = new Set<string>();
  const publish = installed.length > 0 && (await readOrganizationAccess(orgId)).can_publish;
  const contentTypes = installed.length ? await siteContentTypes(orgId, siteId) : [];
  for (const installation of installed) {
    const earlier = before.get(installation.id) ?? null;
    let release: ExtensionVersion | null;
    try { release = await runnableRelease(installation, 'live_files'); }
    catch (error) {
      if (!(error instanceof AppNotRunnable)) throw error;
      // It cannot be asked now, so what visitors have stays as it is.
      if (earlier) {
        apps.push({ ...earlier, problem: error.message, problem_at: new Date().toISOString(), next_attempt_at: null });
        before.delete(installation.id);
        // Still looked at after a save, so it goes on by itself once it may.
        for (const type of state.types ?? []) types.add(type);
      }
      continue;
    }
    if (!release) continue;
    before.delete(installation.id);
    await renew();
    const taken = new Set([...apps, ...before.values()].flatMap(app => app.files.map(file => file.name)));
    const result = await refreshApp({ orgId, siteId, installation, release, contentTypes, target, earlier, taken, force: state.force === true, publish });
    apps.push(result.app);
    for (const type of result.types) types.add(type);
  }
  // Disabled, uninstalled, a release without files, or an archived site: nothing of the app stays public.
  for (const gone of before.values()) {
    await renew();
    const left = await deleteAppFiles(orgId, target, gone.files.map(file => file.name));
    if (left.length) apps.push({ ...gone, files: gone.files.filter(file => left.includes(file.name)), types: [], input_digest: null, problem: 'Its files could not be removed from the media storage.', ...failure(gone) });
  }
  return { apps, types: [...types].sort(), unavailable: target.available ? null : { reason: target.reason, message: target.message }, base_url: target.available ? target.base_url : null };
}

const failure = (earlier: Pick<AppFilesResult, 'attempts'> | null): Pick<AppFilesResult, 'problem_at' | 'attempts' | 'next_attempt_at'> => {
  const attempts = (earlier?.attempts ?? 0) + 1, delay = RETRY_DELAYS_MS[attempts - 1];
  return { problem_at: new Date().toISOString(), attempts, next_attempt_at: delay ? new Date(Date.now() + delay).toISOString() : null };
};

interface RefreshInput { orgId: string; siteId: string; installation: ExtensionInstallation; release: ExtensionVersion; contentTypes: ContentType[]; target: LiveTarget; earlier: AppFilesResult | null; taken: Set<string>; force: boolean; publish: boolean }

async function refreshApp(input: RefreshInput): Promise<{ app: AppFilesResult; types: string[] }> {
  const { orgId, siteId, installation, release, target, earlier } = input, call: ExtensionLiveFiles = release.manifest.live_files!;
  const readAt = new Date().toISOString();
  const base: AppFilesResult = { installation_id: installation.id, extension_id: installation.extension_id, app_name: release.manifest.name, app_version: release.version, types: [], files: earlier?.files ?? [], warnings: earlier?.warnings ?? [],
    read_at: earlier?.read_at ?? null, input_digest: earlier?.input_digest ?? null, storage: earlier?.storage ?? null, problem: null, problem_at: null, attempts: 0, next_attempt_at: null };
  let types: string[] = earlier?.types ?? [];
  const failed = (problem: string, change: Partial<AppFilesResult> = {}) => ({ app: { ...base, types: base.types, ...change, problem, ...failure(earlier) }, types });
  try {
    const records = await callRecords(orgId, siteId, release, call), named = namedContentTypes(call, records, input.contentTypes);
    base.types = named.map(type => type.id);
    types = base.types;
    if (!target.available) return { app: { ...base, files: [], warnings: [], input_digest: null }, types };
    if (!input.publish) return failed('The organization may not publish now, so nothing is changed on the live site.');
    const site = await appSiteContext(orgId, siteId, target.base_url);
    const visible = await visibleRecords(orgId, siteId, named, input.contentTypes, site.url);
    types = visible.types;
    const { public_config: config = {} } = await versionedExtensionInstallation(installation, release.manifest.config_schema, MAIN_VERSION_ID);
    const { body, digest } = liveFilesRequest({ org_id: orgId, site_id: siteId, provider_version: release.version, config, records, content: visible.content, site });
    const storage = liveStorageKey(target);
    if (!input.force && !earlier?.problem && earlier?.input_digest === digest && earlier.storage === storage) return { app: { ...base, read_at: readAt }, types };
    const answer = liveFilesAnswer(await callContractApp(installation, release, 'live_files', call.path, body, LIVE_FILES_LIMITS), { digest, call, sent: new Set(visible.saved.keys()) });
    const clash = answer.files.find(file => input.taken.has(file.name));
    if (clash) return failed(`${clash.name} belongs to another app on this site, so nothing was written.`);
    // The records a file shows are those of this request, so the version written down is the one it holds.
    const written = await writeFiles(orgId, target, answer.files, visible.saved, earlier, earlier?.storage === storage);
    return written.problem ? failed(written.problem, { files: written.files, warnings: answer.warnings, read_at: readAt, input_digest: null, storage })
      : { app: { ...base, files: written.files, warnings: answer.warnings, read_at: readAt, input_digest: digest, storage }, types };
  } catch (error) {
    logWarning('app_live_files_failed', error, { org_id: orgId, site_id: siteId, app: installation.extension_id });
    return failed(callProblem(error, 'The files stay as they were.'));
  }
}

/** Why a call to an app failed, for people. Never what was sent or answered. */
export function callProblem(error: unknown, consequence: string): string {
  const text = error instanceof OrganizationAccessError ? 'The organization may not use apps now.'
    : error instanceof ContractCallError ? `${error.message}.`
      : error instanceof SyntaxError ? 'The app gave an incomplete answer.'
        : error instanceof Error && error.name === 'TimeoutError' ? 'The app did not answer in time.'
          : error instanceof Error && /^(?:The answer|files must|warnings must|A file |The files |App re|App returned|[a-z0-9_-]+\.(?:ics|csv|vcf) )/.test(error.message) ? `${error.message.replace(/\.$/, '')}.`
            : 'The app could not be reached.';
  return `${text} ${consequence}`;
}

async function writeFiles(orgId: string, target: Extract<LiveTarget, { available: true }>, returned: ReturnedFile[], saved: ReadonlyMap<string, Page>, earlier: AppFilesResult | null, sameStorage: boolean): Promise<{ files: AppFile[]; problem: string | null }> {
  const now = new Date().toISOString(), before = new Map((earlier?.files ?? []).map(file => [file.name, file])), files: AppFile[] = [];
  let problem: string | null = null;
  for (const file of returned) {
    const old = before.get(file.name), sha256 = createHash('sha256').update(file.body).digest('hex');
    before.delete(file.name);
    const unchanged = sameStorage && old?.sha256 === sha256;
    const issue = unchanged ? null : await publishAppFile(orgId, target, file.name, file.body);
    if (issue) { problem = issue; if (old && sameStorage) files.push(old); continue; }
    files.push({ name: file.name, title: file.title, summary: file.summary, bytes: file.bytes, sha256, written_at: unchanged ? old!.written_at : now,
      records: Object.fromEntries(file.record_ids.map(id => {
        const page = saved.get(id)!, content = recordContent(page), was = old?.records[id];
        return [id, { version: recordStamp(page), content, since: was?.content === content ? was.since : now }];
      })) });
  }
  const left = sameStorage ? await deleteAppFiles(orgId, target, [...before.keys()]) : [];
  if (left.length) { problem ??= 'A file that is no longer needed could not be removed from the media storage.'; files.push(...left.map(name => before.get(name)!)); }
  return { files, problem };
}

// ── What visitors see of a record ────────────────────────────────────────────

/** Whether the files hold a record in its saved version. Null when no file concerns it. */
export function appFileAnswer(state: AppFilesState, record: Page | PageSummary, options: { hidden: boolean; saved: string; now: number; patience: number }): { state: 'current' | 'pending' | 'failed'; since: string | null; problem: string | null; places: Array<{ name: string; title: string; url: string | null }> } | null {
  const version = recordStamp(record), type = record.content_type ?? 'page';
  const place = (app: AppFilesResult, file: AppFile) => ({ name: file.name, title: file.title ? `${file.title} (${app.app_name})` : app.app_name, url: state.base_url ? `${state.base_url}/${file.name}` : null });
  const current: Array<{ since: string; place: ReturnType<typeof place> }> = [], stale: ReturnType<typeof place>[] = [];
  let problem: string | null = null, waiting = false;
  for (const app of state.apps ?? []) {
    const holding = app.files.filter(file => file.records[record.id]), looked = Boolean(app.read_at && app.read_at >= options.saved);
    const shown = options.hidden ? [] : holding.filter(file => file.records[record.id]!.version === version);
    current.push(...shown.map(file => ({ since: file.records[record.id]!.since, place: place(app, file) })));
    const old = holding.filter(file => !shown.includes(file));
    stale.push(...old.map(file => place(app, file)));
    const concerns = old.length > 0 || (!options.hidden && !shown.length && app.types.includes(type));
    if (!concerns || (looked && !old.length && !app.problem)) continue;
    // A run that began before the save, or none yet.
    if (app.problem && (app.problem_at ?? '') >= options.saved) problem ??= app.problem;
    else waiting = true;
  }
  if (current.length && !waiting) return { state: 'current', since: current.map(entry => entry.since).sort()[0]!, problem, places: current.map(entry => entry.place) };
  if (!waiting && !problem) return null;
  if (waiting && options.now - (Date.parse(options.saved) || 0) >= options.patience) problem ??= 'The files of an app were not updated after the last save.';
  return problem ? { state: 'failed', since: null, problem, places: stale } : { state: 'pending', since: null, problem: null, places: stale };
}

/** Content types whose saved records reach a file at once. */
export const appFileTypes = (state: AppFilesState | null): string[] => state?.unavailable || !state?.apps ? [] : [...new Set(state.apps.flatMap(app => [...app.types]))];

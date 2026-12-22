// The files an app has on a site, for the portal, REST and MCP.

import { paths, type ExtensionInstallation } from '@typeroll/shared';
import { AppNotRunnable, runnableRelease, type AppWarning } from '../app-records/load';
import { getStore } from '../datastore';
import { readAppFilesState, requestAppFiles } from './service';

export interface AppFilesView {
  installation_id: string;
  app: { id: string; name: string };
  /**
   * `current`: visitors get what is saved. `updating`: something was saved and is on its way. `failed`: the files stay as they
   * were, see `problem`. `unavailable`: this site has no place for files that change without a publication.
   */
  state: 'current' | 'updating' | 'failed' | 'unavailable';
  /** `address` is where visitors get the file. It never changes while the app keeps its name. */
  files: Array<{ name: string; title: string; address: string; summary: string; bytes: number; written_at: string; records: number }>;
  warnings: AppWarning[];
  problem: { message: string; what_to_do: string } | null;
  /** When the saved records were last looked at. */
  checked_at: string | null;
  next_attempt_at: string | null;
  message: string;
}

/** Null when the app writes no files. */
export async function readAppFiles(orgId: string, siteId: string, installationId: string): Promise<AppFilesView | null> {
  const installation = await getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(orgId, siteId, installationId));
  if (installation?.status !== 'enabled') return null;
  let blocked: string | null = null, name = installation.extension_id;
  try {
    const release = await runnableRelease(installation, 'live_files');
    if (!release) return null;
    name = release.manifest.name;
  } catch (error) { if (!(error instanceof AppNotRunnable)) throw error; blocked = error.message; }
  const state = await readAppFilesState(orgId, siteId), app = state?.apps?.find(entry => entry.installation_id === installationId);
  if (blocked && !app) return null;
  const files = (app?.files ?? []).map(({ name: file, title, summary, bytes, written_at, records }) => ({ name: file, title: title || file, address: `${state!.base_url}/${file}`, summary, bytes, written_at, records: Object.keys(records).length }));
  const updating = !app?.read_at || (state?.lease_until ?? 0) > Date.now() || (state?.requested_at ?? '') > (app.problem_at && app.problem_at > app.read_at ? app.problem_at : app.read_at);
  const base = { installation_id: installationId, app: { id: installation.extension_id, name: app?.app_name ?? name }, warnings: app?.warnings ?? [], checked_at: app?.read_at ?? null, next_attempt_at: app?.next_attempt_at ?? null };
  if (state?.unavailable) return { ...base, state: 'unavailable', files: [], problem: { message: 'This site has no place for files that change without a publication.', what_to_do: state.unavailable.message }, message: `${name} has no files here. ${state.unavailable.message}` };
  const problem = blocked ?? app?.problem ?? null, count = `${files.length} ${files.length === 1 ? 'file' : 'files'}`;
  return { ...base, state: problem ? 'failed' : updating ? 'updating' : 'current', files,
    problem: problem ? { message: problem, what_to_do: app?.next_attempt_at ? 'It is tried again by itself. You can also try again now.' : 'Try again, or ask the developer of the app.' } : null,
    message: problem ? `${problem}${files.length ? ` Visitors still get ${count} from before.` : ''}` : updating ? 'Being written now, which takes a few seconds.' : files.length ? `Visitors get ${count} with what is saved now.` : 'The app returned no file. Its warnings say why.' };
}

/** Asks the app again also when nothing changed, for example after its developer fixed something. */
export async function rewriteAppFiles(orgId: string, siteId: string, installationId: string): Promise<AppFilesView | null> {
  if (!await readAppFiles(orgId, siteId, installationId)) return null;
  await requestAppFiles(orgId, siteId, { force: true });
  return readAppFiles(orgId, siteId, installationId);
}

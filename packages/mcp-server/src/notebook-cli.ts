// `typeroll notebook import|pull [directory]`: move an older workspace's
// editor knowledge into the Site notebook once, or write a read-only
// snapshot of the notebook for offline agents. Both use the workspace binding
// in typeroll.json and the injected TYPEROLL_API_KEY, like `typeroll doctor`
// and `workspace-mcp`, and confirm the Site, Organization and Version first.

import path from 'node:path';
import type { TyperollClient } from './client.js';
import { readWorkspace, verifyWorkspaceBinding, workspaceClient } from './workspace.js';
import { applyNotebookImport, formatImportReport, planNotebookImport } from './notebook-import.js';
import { pullNotebook } from './notebook-pull.js';

const USAGE = `Usage:
  typeroll notebook import [directory] [--dry-run] [--json]
      Upload brief/*.md, decisions.md, sources/ and pages/<page-id>.md notes of an
      older workspace to the Site notebook once. Writes only what it can map,
      never overwrites, skips what is already there and lists everything it left
      for you to place. --dry-run prints the plan without writing.
  typeroll notebook pull [directory] [--json]
      Write a read-only snapshot of the Site notebook to notebook/ for agents that
      work offline. Changes are made on the server; pull again to refresh.

Both read typeroll.json (portal, organization_id, site_id, version) and the API
key from TYPEROLL_API_KEY in the environment (TYPEROLL_API_URL confirms a
portal other than https://app.typeroll.com). The key needs write access to the
Site for import and read access for pull.`;

export interface NotebookCliDeps { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; log?: (text: string) => void; error?: (text: string) => void; now?: Date }

async function bound(dir: string, deps: NotebookCliDeps): Promise<{ client: TyperollClient; siteId: string }> {
  const config = await readWorkspace(dir);
  if (!config.site_id || !config.organization_id) throw new Error('Set site_id and organization_id in typeroll.json first (typeroll doctor checks them).');
  const client = workspaceClient(config, deps.env ?? process.env, deps.fetchImpl);
  await verifyWorkspaceBinding(config, client);
  return { client, siteId: config.site_id };
}

export async function runNotebookCli(args: string[], deps: NotebookCliDeps = {}): Promise<number> {
  const log = deps.log ?? (text => console.log(text));
  const error = deps.error ?? (text => console.error(text));
  const [command, ...rest] = args;
  if (!command || command === '--help' || command === '-h' || rest.includes('--help') || rest.includes('-h')) { log(USAGE); return command ? 0 : 1; }
  if (command !== 'import' && command !== 'pull') { error(`Unknown notebook command: ${command}.\n${USAGE}`); return 1; }
  const allowed = command === 'import' ? ['--dry-run', '--json'] : ['--json'];
  const dirs = rest.filter(arg => !arg.startsWith('-'));
  const unknown = rest.filter(arg => arg.startsWith('-') && !allowed.includes(arg));
  if (unknown.length || dirs.length > 1) { error(`Unsupported argument: ${[...unknown, ...dirs.slice(1)].join(' ')}.\n${USAGE}`); return 1; }
  const dir = path.resolve(dirs[0] ?? '.');
  const json = rest.includes('--json');
  try {
    if (command === 'pull') {
      const { client, siteId } = await bound(dir, deps);
      const result = await pullNotebook(dir, client, siteId, deps.now);
      log(json ? JSON.stringify(result, null, 2) : `Wrote a read-only snapshot of the Site notebook to ${path.join(dir, 'notebook')} (${result.files.length} files). Changes are made on the server; pull again to refresh.`);
      return 0;
    }
    const dryRun = rest.includes('--dry-run');
    const plan = await planNotebookImport(dir);
    const { client, siteId } = await bound(dir, deps);
    const report = await applyNotebookImport(plan, client, siteId, dryRun);
    log(json ? JSON.stringify(report, null, 2) : formatImportReport(report));
    return report.writes.some(item => item.status === 'failed' || (!dryRun && item.status === 'planned')) ? 1 : 0;
  } catch (cause) {
    error(`typeroll notebook ${command}: ${cause instanceof Error ? cause.message : String(cause)}`);
    return 1;
  }
}

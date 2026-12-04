// Which tools a site can use: the descriptions bundled with this release, the
// ones trusted developer organizations share with every organization on the
// host, and the organization's own. The first description with an id wins, so
// an installed one never replaces another.

import { CONNECTOR_CATALOG, getIntegrationProvider, parseConnector, paths, type Connector } from '@typeroll/shared';
import { getStore } from '../datastore';
import { trustedAppDeveloperOrgs } from '../extensions/trusted-developers';
import { compileBoundedRegex } from '../regex-safety';

export const CONNECTOR_ACTION_PREFIX = 'connector:';
const MAX_INSTALLED = 200;

export type ConnectorSource = 'bundled' | 'shared' | 'organization';
export interface ResolvedConnector { connector: Connector; source: ConnectorSource }
interface StoredDescription { connector: Connector; installed_at: string; installed_by?: string }

export class ConnectorError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = 'ConnectorError'; }
}

const ownPath = (orgId: string, id: string) => `${paths.connectors(orgId)}/${id}`;

async function installedIn(orgId: string): Promise<Connector[]> {
  const docs = await getStore().listDocs<StoredDescription>(paths.connectors(orgId));
  return docs.flatMap((doc) => {
    // A description this release cannot read is left out rather than guessed at.
    const parsed = parseConnector(doc.connector);
    return typeof parsed === 'string' ? [] : [parsed];
  }).sort((a, b) => a.id < b.id ? -1 : 1);
}

/** Every tool the organization can use, bundled first. */
export async function connectorsFor(orgId: string): Promise<ResolvedConnector[]> {
  const out = new Map<string, ResolvedConnector>();
  const add = (source: ConnectorSource, connectors: readonly Connector[]) => {
    for (const connector of connectors) if (!out.has(connector.id) && (source === 'bundled' || !getIntegrationProvider(connector.id))) out.set(connector.id, { connector, source });
  };
  add('bundled', CONNECTOR_CATALOG);
  for (const trusted of trustedAppDeveloperOrgs()) if (trusted !== orgId) add('shared', await installedIn(trusted));
  add('organization', await installedIn(orgId));
  return [...out.values()];
}

/** Check a description the way installing does, patterns included. */
export function checkConnector(input: unknown): Connector {
  const parsed = parseConnector(input, (source) => compileBoundedRegex(source, ''));
  if (typeof parsed === 'string') throw new ConnectorError(parsed, 400);
  return parsed;
}

/** Install a description, or replace the organization's own one with the same id. */
export async function installConnector(orgId: string, input: unknown, by?: string): Promise<{ connector: Connector; replaced: boolean }> {
  const connector = checkConnector(input);
  const existing = (await connectorsFor(orgId)).find((entry) => entry.connector.id === connector.id);
  if (getIntegrationProvider(connector.id) || (existing && existing.source !== 'organization')) throw new ConnectorError(`"${connector.id}" is already used by a tool in Typeroll. Choose another id.`, 409);
  const store = getStore();
  if (!existing && (await store.listDocs(paths.connectors(orgId))).length >= MAX_INSTALLED) throw new ConnectorError(`An organization can add at most ${MAX_INSTALLED} tools.`, 409);
  await store.setDoc(ownPath(orgId, connector.id), { connector, installed_at: new Date().toISOString(), ...(by ? { installed_by: by } : {}) } satisfies StoredDescription);
  return { connector, replaced: Boolean(existing) };
}

/** Remove the organization's own description. Sites stop using the tool; a later save drops its values. */
export async function removeConnector(orgId: string, id: string): Promise<boolean> {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(id) || !(await getStore().getDoc(ownPath(orgId, id)))) return false;
  await getStore().deleteDoc(ownPath(orgId, id));
  return true;
}

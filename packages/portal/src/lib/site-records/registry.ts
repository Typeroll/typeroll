// Which record types a Site has: Core's notebook, plus the types other
// sources declare for the Site.
//
// The sources are the seam for app record types: app-types.ts registers
// the source that answers with the types the apps installed on the Site
// declare in their manifests (`record_types`). Everything else (the store,
// permissions, history, transfer, export and the REST/MCP tools) takes any
// namespace. A source can never add types to Core's `notebook` namespace,
// and every declaration is checked before it is used.

import {
  NOTEBOOK_NAMESPACE, NOTEBOOK_RECORD_TYPES, SITE_RECORD_LIMITS, validateSiteRecordTypeDefinition,
  type SiteRecordTypeDefinition,
} from '@typeroll/shared';

export interface SiteRecordScope { orgId: string; siteId: string }
export type SiteRecordTypeSource = (scope: SiteRecordScope) => Promise<readonly SiteRecordTypeDefinition[]> | readonly SiteRecordTypeDefinition[];

const sources = new Set<SiteRecordTypeSource>();
let builtIn: Promise<void> | null = null;

/** Core's own source, the apps' record types: registered on first use (it reads the extension registry). */
function registerBuiltInSources(): Promise<void> {
  builtIn ??= import('./app-types').then(module => { registerSiteRecordTypeSource(module.appRecordTypeSource); });
  return builtIn;
}

/** Add a source of record types; returns a function that removes it again. */
export function registerSiteRecordTypeSource(source: SiteRecordTypeSource): () => void {
  sources.add(source);
  return () => { sources.delete(source); };
}

/** Every record type of the Site: the notebook's first, then valid declarations of the registered sources. */
export async function siteRecordTypes(scope: SiteRecordScope): Promise<SiteRecordTypeDefinition[]> {
  await registerBuiltInSources();
  const out: SiteRecordTypeDefinition[] = [...NOTEBOOK_RECORD_TYPES];
  const seen = new Set(out.map(definition => `${definition.namespace}/${definition.type}`));
  const perNamespace = new Map<string, number>();
  for (const source of sources) {
    for (const definition of await source(scope)) {
      const key = `${definition.namespace}/${definition.type}`;
      if (definition.namespace === NOTEBOOK_NAMESPACE || seen.has(key)) {
        console.warn(`[site-records] ignored a second declaration of ${key}`);
        continue;
      }
      const errors = validateSiteRecordTypeDefinition(definition);
      if (errors.length) {
        console.warn(`[site-records] ignored the invalid record type ${key}: ${errors.join('; ')}`);
        continue;
      }
      const count = (perNamespace.get(definition.namespace) ?? 0) + 1;
      if (count > SITE_RECORD_LIMITS.max_types_per_namespace) continue;
      perNamespace.set(definition.namespace, count);
      seen.add(key);
      out.push(definition);
    }
  }
  return out;
}

/** One record type of the Site, or null. */
export async function siteRecordType(scope: SiteRecordScope, namespace: string, type: string): Promise<SiteRecordTypeDefinition | null> {
  if (namespace === NOTEBOOK_NAMESPACE) return NOTEBOOK_RECORD_TYPES.find(definition => definition.type === type) ?? null;
  return (await siteRecordTypes(scope)).find(definition => definition.namespace === namespace && definition.type === type) ?? null;
}

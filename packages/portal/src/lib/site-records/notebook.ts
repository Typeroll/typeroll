// The Site notebook: Core's namespace of site records. What an editor's
// agent reads first (with the agent instructions and editorial constraints
// of the settings): the active rules, the voice document and an index of
// the notebook with sizes and last changes.

import { NOTEBOOK_NAMESPACE, NOTEBOOK_RECORD_TYPES, type SharePermission, type SiteRecordTypeDefinition } from '@typeroll/shared';
import type { SiteRecordScope } from './registry';
import { listSiteRecords, readNamespaceIndex, readSiteDocument, SiteRecordWriteError, type SiteRecordView } from './store';

/** Active rules returned with the summary; more are read with the list. */
export const SUMMARY_RULES = 200;

export function notebookType(kind: string): SiteRecordTypeDefinition {
  const definition = NOTEBOOK_RECORD_TYPES.find(item => item.type === kind);
  if (!definition) throw new SiteRecordWriteError(`The notebook has no ${kind}. Documents: ${NOTEBOOK_RECORD_TYPES.filter(i => i.shape === 'document').map(i => i.type).join(', ')}; entries: ${NOTEBOOK_RECORD_TYPES.filter(i => i.shape === 'entry').map(i => i.type).join(', ')}.`, 404, 'notebook_kind_not_found');
  return definition;
}

export interface NotebookSummary {
  index: Array<{ kind: string; label: string; shape: 'document' | 'entry'; count: number; chars: number; updated_at: string | null; updated_by: string | null }>;
  active_rules: SiteRecordView[];
  /** More active rules than the summary holds: read them with the list. */
  active_rules_truncated: boolean;
  voice: { markdown: string; exists: boolean; updated_at: string | null };
}

export async function notebookSummary(scope: SiteRecordScope, permission: SharePermission): Promise<NotebookSummary> {
  const index = await readNamespaceIndex(scope, NOTEBOOK_NAMESPACE);
  const rules = await listSiteRecords(scope, notebookType('rule'), permission, { limit: SUMMARY_RULES });
  const voice = await readSiteDocument(scope, notebookType('voice'), permission);
  return {
    index: NOTEBOOK_RECORD_TYPES.map(definition => {
      const stats = index.types[definition.type];
      return {
        kind: definition.type, label: definition.label, shape: definition.shape,
        count: stats?.count ?? 0, chars: stats?.chars ?? 0, updated_at: stats?.updated_at ?? null, updated_by: stats?.updated_by ?? null,
      };
    }),
    active_rules: rules.records,
    active_rules_truncated: rules.next_cursor !== null,
    voice: { markdown: voice.markdown, exists: voice.exists, updated_at: voice.updated_at || null },
  };
}

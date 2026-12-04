// What a form's actions and prefill may use: every registered action type and
// prefill source, with the config schema each declares. Core types and the
// ones enabled apps contribute come from the registries, so a new app type
// appears with no change here. Shared by the portal's Forms editor
// (/api/sites/{siteId}/form-capabilities), the v1 API and MCP
// (get_form_capabilities), so agents discover the same types before writing
// a form's `actions`.

import { FORM_ABANDONED_MAX_HOURS } from '@typeroll/shared';

export async function formCapabilities(orgId?:string,siteId?:string) {
  const { actionRegistry } = await import('./forms/actions');
  const { prefillRegistry } = await import('./forms/prefill');
  const providers = orgId && siteId ? await (await import('./extensions/form-contract')).formProviders(orgId,siteId) : [];
  const { connectorActionInfo } = await import('./connectors/actions');
  const connectors = orgId && siteId ? await connectorActionInfo(orgId, siteId) : [];
  const notConnected = new Set(connectors.filter((entry) => !entry.connected).map((entry) => entry.type));
  return {
    // Tools a form could send to once the site connects them under Integrations.
    available_integrations: connectors.filter((entry) => !entry.connected).map((entry) => ({ id: entry.connector.id, name: entry.connector.name, action_type: entry.type, label: entry.connector.form_action!.label })),
    option_sources: providers.flatMap(p => (p.version.manifest.forms?.option_sources??[]).map(def=>({...def,type:`extension:${p.installation.id}:${def.id}`}))),
    actions: [...(await actionRegistry(orgId,siteId)).values()].filter((a) => !notConnected.has(a.type)).map((a) => ({
      type: a.type,
      label: a.label,
      description: a.description,
      admin_only: Boolean(a.admin_only),
      required: Boolean(a.required),
      config_fields: a.config_fields ?? [],
      // Whether it can also veto a submit, so the editor can say so.
      has_before: typeof a.before === 'function',
    })),
    // When actions run. Completion is the default; abandoned partials are an
    // opt-in for email actions (lib/forms/abandoned.ts).
    triggers: [
      { trigger: 'complete', label: 'When the form is completed', action_types: null },
      { trigger: 'partial_abandoned', label: 'When a started form is abandoned', action_types: ['email'], after_hours: { min: 1, max: FORM_ABANDONED_MAX_HOURS } },
    ],
    prefill_sources: [...(await prefillRegistry()).values()].map((s) => ({
      type: s.type,
      label: s.label,
      description: s.description,
      config_fields: s.config_fields ?? [],
    })),
  };
}

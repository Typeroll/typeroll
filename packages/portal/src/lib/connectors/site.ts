// The tools of one site as the Integrations page, the v1 API and MCP show
// them, and the one way to save or clear a tool's values.

import { connectorFormFields, connectorTagFields, integrationConfigKey, INTEGRATION_PROVIDERS, paths, type Form } from '@typeroll/shared';
import { maskAppState } from '../apps/config';
import { AppManagementError, saveAppState } from '../apps/manage';
import { appDefFor } from '../apps/registry';
import { getStore } from '../datastore';
import { connectorStatus, integrationsState } from './connection';
import { CONNECTOR_ACTION_PREFIX, connectorsFor, type ConnectorSource } from './registry';

export interface SiteIntegration {
  id: string;
  name: string;
  group: string;
  description?: string;
  docs?: string;
  source: ConnectorSource;
  /** What the tool can do here. */
  does: Array<'pages' | 'forms' | 'blocks'>;
  /** Form action type, for a form's actions. */
  action_type?: string;
  configured: boolean;
  on_site: boolean | null;
  in_forms: boolean | null;
  /** Forms that send to the tool. */
  forms: Array<{ id: string; name: string }>;
  fields: Array<{ key: string; label: string; secret: boolean; placeholder?: string; help?: string; used_for: Array<'pages' | 'forms' | 'blocks'>; value?: string; set: boolean }>;
}

export async function siteIntegrations(orgId: string, siteId: string): Promise<{ enabled: boolean; integrations: SiteIntegration[] }> {
  const [tools, state, forms, def] = await Promise.all([connectorsFor(orgId), integrationsState(orgId, siteId), getStore().listDocs<Form>(paths.forms(orgId, siteId)), appDefFor(orgId, 'integrations')]);
  const masked = maskAppState('integrations', state, def).config;
  const shown = (id: string, key: string, secret: boolean) => {
    const value = masked[integrationConfigKey(id, key)];
    return secret ? { set: Boolean((value as { set?: boolean } | undefined)?.set) } : { value: String(value ?? ''), set: Boolean(value) };
  };
  const integrations = tools.map(({ connector, source }): SiteIntegration => {
    const status = connectorStatus(connector, state);
    const tag = new Set(connectorTagFields(connector).map((f) => f.key));
    const form = new Set(connectorFormFields(connector).map((f) => f.key));
    const actionType = `${CONNECTOR_ACTION_PREFIX}${connector.id}`;
    return {
      id: connector.id, name: connector.name, group: connector.group, source,
      ...(connector.description ? { description: connector.description } : {}), ...(connector.docs ? { docs: connector.docs } : {}),
      does: [...(connector.tag ? ['pages' as const] : []), ...(connector.form_action ? ['forms' as const] : [])],
      ...(connector.form_action ? { action_type: actionType } : {}),
      configured: status.configured, on_site: status.tag, in_forms: status.form,
      forms: forms.filter((f) => f.actions?.some((action) => action.type === actionType)).map((f) => ({ id: f.id, name: f.name })),
      fields: connector.connection.map((f) => ({
        key: f.key, label: f.label, secret: Boolean(f.secret), ...(f.placeholder ? { placeholder: f.placeholder } : {}), ...(f.help ? { help: f.help } : {}),
        used_for: [...(tag.has(f.key) ? ['pages' as const] : []), ...(form.has(f.key) ? ['forms' as const] : [])], ...shown(connector.id, f.key, Boolean(f.secret)),
      })),
    };
  });
  for (const provider of INTEGRATION_PROVIDERS.filter((p) => p.client)) {
    const fields = provider.fields.map((f) => ({ key: f.key, label: f.label, secret: false, ...(f.placeholder ? { placeholder: f.placeholder } : {}), ...(f.help ? { help: f.help } : {}), used_for: ['blocks' as const], ...shown(provider.id, f.key, false) }));
    integrations.push({ id: provider.id, name: provider.name, group: provider.group, source: 'bundled', does: ['blocks'], ...(provider.docs ? { docs: provider.docs } : {}),
      configured: fields.some((f) => f.set), on_site: Boolean(state?.enabled) && fields.every((f) => f.set), in_forms: null, forms: [], fields });
  }
  return { enabled: Boolean(state?.enabled), integrations };
}

/**
 * Save values of one tool; null or '' clears one. The first tool turns
 * Integrations on; a site that turned it off keeps it off, so that its other
 * tools do not come back unasked.
 */
export async function saveSiteIntegration(orgId: string, siteId: string, toolId: string, values: Record<string, unknown>): Promise<void> {
  const { enabled, integrations } = await siteIntegrations(orgId, siteId);
  const tool = integrations.find((entry) => entry.id === toolId);
  if (!tool) throw new AppManagementError('Unknown integration', 404);
  const unknown = Object.keys(values).find((key) => !tool.fields.some((field) => field.key === key));
  if (unknown) throw new AppManagementError(`"${unknown}" is not a setting of ${tool.name}`, 400);
  const config: Record<string, unknown> = {};
  for (const field of tool.fields) {
    const value = values[field.key];
    if (value === undefined) continue;
    if (value !== null && typeof value !== 'string') throw new AppManagementError(`${field.label} must be text`, 400);
    const trimmed = (value ?? '').trim();
    config[integrationConfigKey(toolId, field.key)] = field.secret ? (trimmed || null) : trimmed;
    const unusable = trimmed && !field.secret && await invalidValue(orgId, toolId, field.key, trimmed);
    if (unusable) throw new AppManagementError(`${tool.name}: that is not a valid ${field.label}${field.help ? `. ${field.help}` : field.placeholder ? `, for example ${field.placeholder}` : ''}`, 400);
  }
  await saveAppState({ orgId, siteId, appId: 'integrations', enabled: enabled || !integrations.some((entry) => entry.configured), config });
}

/** Remove every value of a tool. */
export async function clearSiteIntegration(orgId: string, siteId: string, toolId: string): Promise<void> {
  const tool = (await siteIntegrations(orgId, siteId)).integrations.find((entry) => entry.id === toolId);
  if (!tool) throw new AppManagementError('Unknown integration', 404);
  const state = await integrationsState(orgId, siteId);
  await saveAppState({ orgId, siteId, appId: 'integrations', enabled: Boolean(state?.enabled),
    config: Object.fromEntries(tool.fields.map((field) => [integrationConfigKey(toolId, field.key), field.secret ? null : ''])) });
}

async function invalidValue(orgId: string, toolId: string, key: string, value: string): Promise<boolean> {
  const pattern = (await connectorsFor(orgId)).find((entry) => entry.connector.id === toolId)?.connector.connection.find((f) => f.key === key)?.pattern
    ?? INTEGRATION_PROVIDERS.find((p) => p.id === toolId)?.fields.find((f) => f.key === key)?.pattern.source;
  return Boolean(pattern) && !new RegExp(pattern!).test(value);
}

// The values a site saved for a tool, and whether they are complete.

import { connectorFormFields, connectorTagFields, connectorValue, integrationConfigKey, paths, renderConnectorTag, type AppState, type Connector, type ConnectorField, type SiteApps } from '@typeroll/shared';
import { getStore } from '../datastore';
import { decryptSecret } from '../secret-crypto';

/** Hosts the owner agreed to when saving a secret; it is never sent anywhere else. */
export const boundHostsKey = (id: string) => integrationConfigKey(id, 'bound_hosts');

export async function integrationsState(orgId: string, siteId: string): Promise<AppState | undefined> {
  return (await getStore().getDoc<SiteApps>(paths.apps(orgId, siteId)))?.apps?.integrations;
}

const isSet = (connector: Connector, field: ConnectorField, config: Record<string, unknown>) => {
  const key = integrationConfigKey(connector.id, field.key);
  return field.secret ? Boolean(config[`${key}_enc`]) : connectorValue(field, config[key]) !== undefined;
};

export interface ConnectorStatus {
  /** Any value saved. */
  configured: boolean;
  /** The tag is added to pages. null: the tool has no tag. */
  tag: boolean | null;
  /** Forms can use it. null: the tool has no form action. */
  form: boolean | null;
}

export function connectorStatus(connector: Connector, state: AppState | undefined): ConnectorStatus {
  const config = state?.config ?? {};
  const on = Boolean(state?.enabled);
  return {
    configured: connector.connection.some((field) => isSet(connector, field, config)),
    tag: connector.tag ? on && renderConnectorTag(connector, config) !== '' && connectorTagFields(connector).length > 0 : null,
    form: connector.form_action ? on && connectorFormFields(connector).every((field) => isSet(connector, field, config)) && hostsBound(connector, config) : null,
  };
}

function hostsBound(connector: Connector, config: Record<string, unknown>): boolean {
  if (!connectorFormFields(connector).some((field) => field.secret)) return true;
  const bound = config[boundHostsKey(connector.id)];
  return Array.isArray(bound) && connector.form_action!.hosts.every((host) => bound.includes(host));
}

/** Values for the form action, or the reason there are none. */
export async function connectionValues(connector: Connector, orgId: string, siteId: string): Promise<Record<string, string> | string> {
  const state = await integrationsState(orgId, siteId);
  if (!state?.enabled) return `${connector.name} is not connected`;
  if (!hostsBound(connector, state.config)) return `${connector.name} needs to be connected again: its address has changed`;
  const values: Record<string, string> = {};
  for (const field of connectorFormFields(connector)) {
    const key = integrationConfigKey(connector.id, field.key);
    let raw: unknown = state.config[key];
    if (field.secret) {
      try { raw = decryptSecret(String(state.config[`${key}_enc`] ?? '')); } catch { return `The ${field.label} of ${connector.name} could not be read`; }
    }
    const value = connectorValue(field, raw);
    if (value === undefined) return `${connector.name} is not connected: ${field.label} is missing`;
    values[field.key] = value;
  }
  return values;
}

// Form action types of the tools in a site's organization.

import { type Connector } from '@typeroll/shared';
import type { FormActionDef } from '../forms/actions';
import { connectorStatus, integrationsState } from './connection';
import { connectorConfigFields } from './form-action';
import { CONNECTOR_ACTION_PREFIX, connectorsFor } from './registry';

export async function connectorActions(orgId: string): Promise<FormActionDef[]> {
  return (await connectorsFor(orgId)).filter(({ connector }) => connector.form_action).map(({ connector }) => ({
    type: `${CONNECTOR_ACTION_PREFIX}${connector.id}`,
    label: connector.form_action!.label,
    ...(connector.form_action!.description ? { description: connector.form_action!.description } : {}),
    admin_only: true,
    config_fields: connectorConfigFields(connector),
    run: async (action, ctx) => {
      const { deliverConnector } = await import('../forms/webhook');
      await deliverConnector(connector, action, ctx);
    },
  }));
}

export interface ConnectorActionInfo { type: string; connector: Connector; connected: boolean }

/** Which tools have a form action, and whether this site has connected them. */
export async function connectorActionInfo(orgId: string, siteId: string): Promise<ConnectorActionInfo[]> {
  const state = await integrationsState(orgId, siteId);
  return (await connectorsFor(orgId)).filter(({ connector }) => connector.form_action)
    .map(({ connector }) => ({ type: `${CONNECTOR_ACTION_PREFIX}${connector.id}`, connector, connected: connectorStatus(connector, state).form === true }));
}

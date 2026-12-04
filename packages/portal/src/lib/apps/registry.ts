// Built-in core-module registry. App* identifiers and paths.apps are legacy
// internal names retained for storage/API compatibility; they do not denote
// the separately sold Typeroll Apps product family.

import type { AppId } from '@typeroll/shared';
import type { AppDef } from './types';
import { analyticsApp } from './analytics';
import { connectorsFor } from '../connectors/registry';
import { integrationsApp, integrationsAppFor } from './integrations';

export const APPS: Record<AppId, AppDef> = {
  analytics: analyticsApp,
  integrations: integrationsApp,
};

export function getAppDef(id: string): AppDef | undefined {
  return (APPS as Record<string, AppDef>)[id];
}

export function listAppDefs(): AppDef[] {
  return Object.values(APPS);
}

/** The definition as one organization sees it: Integrations also holds the tools it installed. */
export async function appDefFor(orgId: string, id: string): Promise<AppDef | undefined> {
  return id === 'integrations' ? integrationsAppFor((await connectorsFor(orgId)).map((entry) => entry.connector)) : getAppDef(id);
}

export async function appDefsFor(orgId: string): Promise<AppDef[]> {
  return Promise.all(listAppDefs().map(async (def) => (await appDefFor(orgId, def.id))!));
}

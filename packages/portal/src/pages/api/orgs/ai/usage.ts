// GET /api/orgs/ai/usage?period=30d|YYYY-MM — what the Organization's own AI
// keys have cost in the last 30 days (the default) or a calendar month (UTC):
// the total, each Site, each key (provider and last four characters, never
// the key), each purpose and each model, with tokens. Costs are estimates at
// list price (lib/ai/usage-ledger.ts). Organization owners and admins only.
// The same data is served to API keys by GET /api/v1/organization/ai/usage.

import type { APIRoute } from 'astro';
import { requireOrganizationOwnerOrAdmin } from '../../../../lib/access';
import { AI_SETTINGS_REFUSAL, AI_USAGE_FAILURE, aiSettingsFailure, privateJson } from '../../../../lib/ai/http';
import { aiUsageReport } from '../../../../lib/ai/usage-ledger';

export const GET: APIRoute = async ({ cookies, url, request }) => {
  const guard = await requireOrganizationOwnerOrAdmin(cookies, AI_SETTINGS_REFUSAL);
  if (!guard.ok) return guard.response;
  try {
    return privateJson(await aiUsageReport(guard.value.orgId, (url ?? new URL(request.url)).searchParams.get('period')));
  } catch (error) { return aiSettingsFailure(error, AI_USAGE_FAILURE); }
};

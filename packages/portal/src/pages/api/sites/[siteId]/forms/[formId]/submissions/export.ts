// Cookie-auth: one form's submissions as a CSV or JSON file, for the Export
// control of the portal's submissions view. Shares
// lib/form-submissions-export with the v1 API and MCP
// (export_form_submissions): the same access rule as the list (the `forms`
// capability), the same filters, bounds and columns.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json } from '../../../../../../../lib/access';
import { requireSiteCapability } from '../../../../../../../lib/site-authority';
import { submissionsExportFromRequest } from '../../../../../../../lib/form-submissions-export';

export const GET: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  // Submissions are personal data: the `forms` capability, for every caller.
  const forms = requireSiteCapability(guard.value, 'forms');
  if (!forms.ok) return forms.response;
  const { site, owner_org_id } = guard.value;
  const formId = params.formId;
  if (!formId) return json({ error: 'Missing formId' }, 400);
  return submissionsExportFromRequest(owner_org_id, site.id, formId, new URL(request.url), guard.value.permission === 'admin');
};

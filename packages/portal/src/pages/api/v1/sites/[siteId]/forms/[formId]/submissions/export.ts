// GET /api/v1/sites/{siteId}/forms/{formId}/submissions/export
//
// One form's submissions as a file: `format=csv` (default) or `format=json`.
//
//   curl -H "Authorization: Bearer $KEY" -o contact.csv \
//     "https://<portal>/api/v1/sites/<siteId>/forms/<formId>/submissions/export?format=csv"
//
// The same access as listing submissions: the `forms` capability, for every
// caller. `spam=exclude` (default) leaves out submissions kept as spam; an
// administrator may ask for `include` or `only`. `from` and `to` bound the
// time a submission arrived (a date or a time with its offset, inclusive).
// A response holds at most 5,000 rows (`limit` lowers it); when more remain,
// the header `Typeroll-Export-Next-Cursor` holds the `cursor` of the next
// part. `envelope=true` answers with a JSON object that holds the rows (or
// the CSV text) and `next_cursor`, for MCP. Columns, what is left out and the
// CSV rules are in lib/form-submissions-export.ts.
//
// A read: like the content export, it is not written to the API audit log,
// which records changes only (lib/api-audit.ts).

import type { APIRoute } from 'astro';
import { apiError, requireApiKey, withApiIdentity } from '../../../../../../../../lib/api-auth';
import { requireApiSiteCapability } from '../../../../../../../../lib/site-authority';
import { submissionsExportFromRequest } from '../../../../../../../../lib/form-submissions-export';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  // Submissions are personal data: the `forms` capability, for every caller.
  const forms = requireApiSiteCapability(ctx, 'forms');
  if (!forms.ok) return forms.response;
  const formId = params.formId;
  if (!formId) return apiError('Missing formId');
  // Spam is administrator information, and an installation credential with
  // submissions:read gets the inbox only, as in the list.
  const isAdmin = ctx.permission === 'admin' && !ctx.extensionIdentity;
  return withApiIdentity(ctx, await submissionsExportFromRequest(ctx.orgId, ctx.siteId, formId, new URL(request.url), isAdmin));
};

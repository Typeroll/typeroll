// Cookie-auth: read / delete a single form submission (every method needs the
// `forms` capability), or (admin, PATCH
// { spam, run_actions? }) mark it as spam or release it. Shares
// lib/form-submissions with the v1 API and MCP (read_form_submission,
// delete_form_submission).

import type { APIRoute } from 'astro';
import { requireSiteAccess, requirePermission, json } from '../../../../../../../lib/access';
import { requireSiteCapability } from '../../../../../../../lib/site-authority';
import { deleteFormSubmission, loadSubmissionFields, readFormSubmission, setSubmissionSpam, SubmissionSpamError } from '../../../../../../../lib/form-submissions';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const forms = requireSiteCapability(guard.value, 'forms');
  if (!forms.ok) return forms.response;
  const { site, owner_org_id } = guard.value;
  const { formId, submissionId } = params;
  if (!formId || !submissionId) return json({ error: 'Missing id' }, 400);
  const submission = await readFormSubmission(owner_org_id, site.id, formId, submissionId, guard.value.permission === 'admin');
  if (!submission) return json({ error: 'Not found' }, 404);
  return json({ submission, fields: await loadSubmissionFields(owner_org_id, site.id, formId) });
};

export const DELETE: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const forms = requireSiteCapability(guard.value, 'forms');
  if (!forms.ok) return forms.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { site, owner_org_id } = guard.value;
  const { formId, submissionId } = params;
  if (!formId || !submissionId) return json({ error: 'Missing id' }, 400);
  if (!(await deleteFormSubmission(owner_org_id, site.id, formId, submissionId))) return json({ error: 'Not found' }, 404);
  return json({ ok: true });
};

export const PATCH: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const forms = requireSiteCapability(guard.value, 'forms');
  if (!forms.ok) return forms.response;
  const adminCheck = requirePermission(guard.value, 'admin');
  if (!adminCheck.ok) return adminCheck.response;
  const { site, owner_org_id } = guard.value;
  const { formId, submissionId } = params;
  if (!formId || !submissionId) return json({ error: 'Missing id' }, 400);
  const body = await request.json().catch(() => null) as { spam?: unknown; run_actions?: unknown } | null;
  if (typeof body?.spam !== 'boolean') return json({ error: 'Send { spam: true } or { spam: false }.' }, 400);
  try {
    return json(await setSubmissionSpam(owner_org_id, site.id, formId, submissionId, {
      spam: body.spam, runActions: body.run_actions === false ? false : undefined, by: guard.value.session.userId ?? null,
    }));
  } catch (error) {
    if (error instanceof SubmissionSpamError) return json({ error: error.message }, error.status);
    throw error;
  }
};

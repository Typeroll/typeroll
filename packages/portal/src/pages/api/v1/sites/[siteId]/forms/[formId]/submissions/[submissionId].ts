// GET    /api/v1/sites/{siteId}/forms/{formId}/submissions/{submissionId}
// PATCH  /api/v1/sites/{siteId}/forms/{formId}/submissions/{submissionId}   { spam: boolean, run_actions?: boolean }
// DELETE /api/v1/sites/{siteId}/forms/{formId}/submissions/{submissionId}
//
// Read or remove one submission, like the portal's submission view. DELETE is
// the targeted counterpart to delete_form's delete_submissions flag — built
// for cleaning up individual entries (test submissions after a live form
// check, spam that slipped past the honeypot) without touching the rest of
// the inbox. Shares lib/form-submissions with the portal.
//
// PATCH (admin) marks a submission as spam or releases one the spam check
// kept: `{ spam: false }` moves it to the inbox and runs the e-mail, webhook
// and app actions that were held back (`run_actions: false` skips them).

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../../lib/api-auth';
import { requireApiSiteCapability } from '../../../../../../../../lib/site-authority';
import { deleteFormSubmission, formExists, loadSubmissionFields, readFormSubmission, setSubmissionSpam, SubmissionSpamError } from '../../../../../../../../lib/form-submissions';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  // Submissions are personal data: the `forms` capability, for every caller.
  const forms = requireApiSiteCapability(ctx, 'forms');
  if (!forms.ok) return forms.response;
  const { formId, submissionId } = params;
  if (!formId) return apiError('Missing formId');
  if (!submissionId) return apiError('Missing submissionId');
  if (!(await formExists(ctx.orgId, ctx.siteId, formId))) return apiError('Form not found', 404, ctx);
  const submission = await readFormSubmission(ctx.orgId, ctx.siteId, formId, submissionId,
    ctx.permission === 'admin' && !ctx.extensionIdentity);
  if (!submission) return apiError('Submission not found', 404, ctx);
  // `fields` names the form's current fields (label, type) for the keys in `data`.
  return apiResponse(ctx, { submission, form_id: formId, fields: await loadSubmissionFields(ctx.orgId, ctx.siteId, formId) });
};

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  // Submissions are personal data: the `forms` capability, for every caller.
  const forms = requireApiSiteCapability(ctx, 'forms');
  if (!forms.ok) return forms.response;
  const { formId, submissionId } = params;
  if (!formId) return apiError('Missing formId');
  if (!submissionId) return apiError('Missing submissionId');
  if (!(await formExists(ctx.orgId, ctx.siteId, formId))) return apiError('Form not found', 404, ctx);
  // A valid submission id under the wrong form 404s — otherwise an agent could
  // delete form A's lead while believing it cleaned up form B.
  if (!(await deleteFormSubmission(ctx.orgId, ctx.siteId, formId, submissionId))) return apiError('Submission not found', 404, ctx);
  return apiResponse(ctx, { ok: true, deleted_submission_id: submissionId, form_id: formId });
};

export const PATCH: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  // Submissions are personal data: the `forms` capability, for every caller.
  const forms = requireApiSiteCapability(ctx, 'forms');
  if (!forms.ok) return forms.response;
  if (ctx.permission !== 'admin' || ctx.extensionIdentity) return apiError('Insufficient permission (admin required)', 403, ctx);
  const { formId, submissionId } = params;
  if (!formId) return apiError('Missing formId');
  if (!submissionId) return apiError('Missing submissionId');
  if (!(await formExists(ctx.orgId, ctx.siteId, formId))) return apiError('Form not found', 404, ctx);
  const body = await request.json().catch(() => null) as { spam?: unknown; run_actions?: unknown } | null;
  if (typeof body?.spam !== 'boolean') return apiError('Send { spam: true } to mark the submission as spam, or { spam: false } to release it.', 400, ctx);
  if (body.run_actions !== undefined && typeof body.run_actions !== 'boolean') return apiError('run_actions must be true or false.', 400, ctx);
  try {
    const result = await setSubmissionSpam(ctx.orgId, ctx.siteId, formId, submissionId, {
      spam: body.spam, runActions: body.run_actions as boolean | undefined, by: ctx.personalUserId ?? null,
    });
    return apiResponse(ctx, { ...result, form_id: formId }, 200, { spam: body.spam });
  } catch (error) {
    if (error instanceof SubmissionSpamError) return apiError(error.message, error.status, ctx);
    throw error;
  }
};

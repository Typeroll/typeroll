// "Plan a new site with AI" on the New site page. The public-API equivalent is
// POST /api/v1/sites/create-and-plan; both use lib/workflows/create-site.

import type { APIRoute } from 'astro';
import { requireFullSession } from '../../../lib/access';
import { authorizeSiteCreation, chooseSiteCreationGroup } from '../../../lib/access-provider/site-creation';
import { createSiteWithWorkflow, parseSiteWorkflowRequest, SiteWorkflowInputError } from '../../../lib/workflows/create-site';
import { AI_SETTINGS_PATH, AiNotEnabledError } from '../../../lib/ai/organization-ai';
import { privateJson } from '../../../lib/ai/http';

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  const guard = await requireFullSession(cookies);
  if (!guard.ok) return guard.response;
  const session = guard.value;
  const creation = await authorizeSiteCreation(session.userId, session.orgId);
  if (!creation.ok) return creation.response;

  const form = await request.formData();
  const group = await chooseSiteCreationGroup(session.userId, session.orgId, form.get('access_group') ?? undefined, creation.value, { form: true });
  if (!group.ok) return group.response;
  let parsed;
  try {
    parsed = parseSiteWorkflowRequest('site_planning', {
      name: String(form.get('name') ?? ''),
      business_description: String(form.get('business_description') ?? ''),
      ...(typeof form.get('language') === 'string' && form.get('language') ? { language: form.get('language') } : {}),
    });
  } catch (error) {
    if (error instanceof SiteWorkflowInputError) return new Response(error.message, { status: 400 });
    throw error;
  }

  try {
    const { siteId, workflowId } = await createSiteWithWorkflow({ orgId: session.orgId, request: parsed, createdBy: session.userId, accessGroup: group.value });
    return redirect(`/app/sites/${siteId}/workflows/${workflowId}`);
  } catch (error) {
    // Refused before anything was created; the New site page explains it too.
    if (error instanceof AiNotEnabledError) return privateJson({ error: error.message, code: error.code, settings_url: AI_SETTINGS_PATH }, 403);
    throw error;
  }
};

import type { APIRoute } from 'astro';
import { requireAnyApiKey, apiResponse, apiError } from '../../../../../lib/api-auth';
import { connectionFailure } from '../../../../../lib/publishing/http';
import { listBuildAgents } from '../../../../../lib/builds/agents';

/** The Organization's local build agents with their online state. Organization owners and admins only. */
export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  if (guard.value.tokenSiteId !== null) return apiError('An organization API key is required to manage build agents.', 403);
  try {
    const response = apiResponse(guard.value, await listBuildAgents(guard.value.tokenOrgId));
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) { return connectionFailure(error); }
};

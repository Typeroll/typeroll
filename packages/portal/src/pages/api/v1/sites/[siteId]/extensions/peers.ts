import type { APIRoute } from 'astro';
import { invocationApi } from '../../../../../../lib/extensions/invocations';
export const GET: APIRoute = ({ request, params }) => invocationApi(request, params.siteId, true);

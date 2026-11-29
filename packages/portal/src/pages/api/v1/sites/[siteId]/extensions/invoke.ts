import type { APIRoute } from 'astro';
import { invocationApi } from '../../../../../../lib/extensions/invocations';
export const POST: APIRoute = ({ request, params }) => invocationApi(request, params.siteId);

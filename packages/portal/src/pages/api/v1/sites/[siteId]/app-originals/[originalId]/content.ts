// GET /api/v1/sites/{siteId}/app-originals/{originalId}/content
//
// A short-lived signed address that reads a complete original from the
// Organization's storage (`?expires_in=` seconds, 300 by default, at most
// 3600). Storage answers byte ranges on it. The file is never served from a
// public address.

import type { APIRoute } from 'astro';
import { originalsAnswer, originalsCall } from '../../../../../../../lib/app-originals/api';
import { appOriginalReadUrl, ORIGINAL_READ_URL_SECONDS } from '../../../../../../../lib/app-originals/service';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await originalsCall(request, params.siteId, 'reach');
  if (!guard.ok) return guard.response;
  const asked = new URL(request.url).searchParams.get('expires_in');
  return originalsAnswer(guard.value, async () => ({
    data: await appOriginalReadUrl(guard.value.caller, params.originalId ?? '', asked === null ? ORIGINAL_READ_URL_SECONDS : /^\d{1,6}$/.test(asked) ? Number(asked) : Number.NaN),
  }));
};

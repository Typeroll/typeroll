import type { APIRoute } from 'astro';
import { authClientAddress, readAuthBody } from '../../lib/auth-request';
import { getSession } from '../../lib/auth';
import { rateLimit } from '../../lib/rate-limit';
import { logClientError } from '../../lib/runtime/error-log';

export const prerender = false;

const REPORTS_PER_MINUTE = 30;
const BODY_BYTES = 16_384;

/**
 * An error in one of the portal's pages (public/error-report.js). It only adds
 * a line to the error log. The sign-in pages report too, so no session is
 * needed; the portal's own origin is (lib/csrf.ts).
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  const session = await getSession(cookies);
  const limited = await rateLimit(`client-errors:${session?.userId ?? authClientAddress(request, clientAddress)}`, REPORTS_PER_MINUTE, 60_000);
  if (!limited.allowed) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
  let report: unknown;
  try { report = JSON.parse(await readAuthBody(request, BODY_BYTES)); } catch { return new Response(null, { status: 400 }); }
  if (!report || typeof report !== 'object' || Array.isArray(report)) return new Response(null, { status: 400 });
  logClientError(report as Record<string, unknown>);
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
};

// The REST surface of app originals (service.ts), shared by its routes:
// who the caller is, a bounded JSON body, and the answers.
//
// An Extension installation with `originals:write` stores originals and
// reaches its own. Anyone else needs to administer the site for the
// Organization that owns it (never through a share): they list, read and
// delete what the site's apps stored, and store nothing themselves, since an
// original belongs to an installation.

import { apiError, apiResponse, isApiSiteOwner, requireApiKey, type ApiContext } from '../api-auth';
import { connectionFailure } from '../publishing/http';
import { ConnectionError } from '../publishing/connections';
import type { OriginalsCaller } from './service';

/** The largest body any of these routes reads: the parts of the largest upload with their ETags, many times over. */
export const ORIGINALS_BODY_BYTES = 64 * 1024;

export interface OriginalsCall {
  ctx: ApiContext;
  caller: OriginalsCaller;
  /** Set for an installation; only it may store. */
  installation: { id: string; extensionId: string | null } | null;
}

type Guard = { ok: true; value: OriginalsCall } | { ok: false; response: Response };

export async function originalsCall(request: Request, siteId: string | undefined, need: 'store' | 'reach'): Promise<Guard> {
  const guard = await requireApiKey(request, siteId);
  if (!guard.ok) return guard;
  const ctx = guard.value;
  const caller = { orgId: ctx.orgId, siteId: ctx.siteId };
  if (ctx.extensionIdentity) {
    const { installationId, extensionId } = ctx.extensionIdentity;
    return { ok: true, value: { ctx, caller: { ...caller, installationId }, installation: { id: installationId, extensionId: extensionId ?? null } } };
  }
  if (need === 'store') {
    return { ok: false, response: apiError('Originals are stored by an app installation with the originals:write scope. A person or an API key can list, read and delete them.', 403, ctx, { code: 'installation_required' }) };
  }
  if (ctx.permission !== 'admin' || !await isApiSiteOwner(ctx)) {
    return { ok: false, response: apiError('Only an administrator of the site in the Organization that owns it can reach the originals its apps stored.', 403, ctx, { code: 'admin_required' }) };
  }
  return { ok: true, value: { ctx, caller: { ...caller, installationId: null }, installation: null } };
}

/**
 * The request's JSON object, read up to ORIGINALS_BODY_BYTES. An empty body is `{}`; a larger one, or one that is not
 * a JSON object, is refused.
 */
export async function originalsBody(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  const tooLarge = () => new ConnectionError(`The request body is larger than ${ORIGINALS_BODY_BYTES} bytes.`, 413, 'request_too_large');
  if (Number.isFinite(declared) && declared > ORIGINALS_BODY_BYTES) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > ORIGINALS_BODY_BYTES) { await reader.cancel().catch(() => undefined); throw tooLarge(); }
      chunks.push(value);
    }
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new ConnectionError('The request body is not JSON.', 400, 'invalid_json'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ConnectionError('The request body must be a JSON object.', 400, 'invalid_json');
  return body as Record<string, unknown>;
}

/** Run `work` and answer with what it returns; a refusal keeps its status and code. Nothing here is cached. */
export async function originalsAnswer(call: OriginalsCall, work: () => Promise<{ data: unknown; status?: number; audit?: unknown }>): Promise<Response> {
  try {
    const { data, status = 200, audit } = await work();
    const response = apiResponse(call.ctx, data, status, audit);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) { return connectionFailure(error, { surface: 'app_originals' }); }
}

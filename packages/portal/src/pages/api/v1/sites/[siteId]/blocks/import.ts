// POST /api/v1/sites/{siteId}/blocks/import — public API equivalent.
//
// Accepts JSON `{ zip_base64, on_conflict? }` or an `application/zip` body
// (`?on_conflict=` then). Each block type in the package is checked by the
// shared validator; on a name conflict `on_conflict` decides: `skip`
// (default) keeps the site's type, `rename` imports under a free name,
// `replace` overwrites it. Answers per-type `results` with counts. Importing
// block types needs write permission on the site. Bearer token required.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { blockPackageBodyTooLarge, MAX_BLOCK_PACKAGE_BODY_BYTES, unpackBlockPackage, BlockPackageError } from '../../../../../../lib/block-packages';
import { readBoundedRequest } from '../../../../../../lib/packages/package-requests';
import { BLOCK_TYPE_WRITE_REQUIRED, importBlockTypePackage, parseConflictMode } from '../../../../../../lib/block-type-write';
import { assistantCodeGated } from '../../../../../../lib/api-auth';
import { ASSISTANT_SCRIPT_REFUSAL } from '../../../../../../lib/block-script-gate';
import { INSTALLATION_SCRIPT_REFUSAL, installationPackageCodeWrites } from '../../../../../../lib/installation-script-guard';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission === 'read') return apiError(BLOCK_TYPE_WRITE_REQUIRED, 403, ctx);

  const ct = request.headers.get('content-type') ?? '';
  let buf: Buffer;
  let conflictInput: unknown = new URL(request.url).searchParams.get('on_conflict') ?? undefined;
  // Every body is refused once it passes what a package may need, before it is buffered.
  const bounded = <T>(read: (body: Response) => Promise<T>) => readBoundedRequest(request, MAX_BLOCK_PACKAGE_BODY_BYTES, blockPackageBodyTooLarge, read);
  try {
    if (ct.startsWith('application/json')) {
      const body = await bounded(response => response.json()).catch(error => { if (error instanceof BlockPackageError) throw error; return null; }) as { zip_base64?: string; on_conflict?: unknown } | null;
      if (!body?.zip_base64) return apiError('JSON body must include zip_base64.', 400, ctx);
      buf = Buffer.from(body.zip_base64, 'base64');
      conflictInput = body.on_conflict ?? conflictInput;
    } else if (ct.startsWith('application/zip') || ct.startsWith('application/octet-stream')) {
      buf = Buffer.from(await bounded(body => body.arrayBuffer()));
    } else {
      return apiError(`Unsupported content-type "${ct}".`, 415, ctx);
    }
  } catch (e) {
    if (e instanceof BlockPackageError) return apiError(e.message, 413, ctx);
    throw e;
  }
  const onConflict = parseConflictMode(conflictInput);
  if (!onConflict) return apiError('on_conflict must be skip, rename or replace.', 400, ctx);

  let result;
  try {
    result = await unpackBlockPackage(buf);
  } catch (e) {
    if (e instanceof BlockPackageError) {
      const status = e.code === 'too_large' ? 413 : 400;
      return apiError(e.message, status, ctx);
    }
    throw e;
  }

  // `script` in a package is accepted under the key holder's authority, as
  // on create (see lib/block-script-gate.ts); the import is audit-logged.
  // An Extension installation credential cannot import code: neither a type's
  // `script` nor code fields in a composition (lib/installation-script-guard.ts).
  if (assistantCodeGated(ctx)) {
    const refused = await installationPackageCodeWrites(ctx, result.blocks);
    if (refused.length) return apiError(ASSISTANT_SCRIPT_REFUSAL, 403, ctx, { code: 'assistant_code_refused', details: { paths: refused } });
  }
  if (ctx.extensionIdentity) {
    const refused = await installationPackageCodeWrites(ctx, result.blocks);
    if (refused.length) return apiError(INSTALLATION_SCRIPT_REFUSAL, 403, ctx, { code: 'installation_code_refused', details: { paths: refused } });
  }
  const outcome = await importBlockTypePackage(ctx, result.blocks, { onConflict, allowScript: true });
  return apiResponse(ctx, { manifest: result.manifest, on_conflict: onConflict, ...outcome, warnings: result.warnings }, 200, { on_conflict: onConflict, manifest: result.manifest });
};

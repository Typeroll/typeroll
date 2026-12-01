// POST /api/sites/{siteId}/blocks/import
//
// Accept a .tcblocks zip (multipart field "package", JSON `{ zip_base64 }`,
// or a raw zip body); validate, unpack, and write each block type through
// lib/block-type-write.ts.
//
// Each definition is checked with the shared block type validator. On a name
// conflict `on_conflict` (query, multipart field or JSON body) decides:
// `skip` (default) keeps the site's type, `rename` imports under a free name,
// `replace` overwrites it. The response reports what happened per type
// (`results`) with counts. Importing block types needs write permission on
// the site.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess, requirePermission } from '../../../../../lib/access';
import { blockPackageBodyTooLarge, MAX_BLOCK_PACKAGE_BODY_BYTES, unpackBlockPackage, BlockPackageError } from '../../../../../lib/block-packages';
import { readBoundedRequest } from '../../../../../lib/packages/package-requests';
import { importBlockTypePackage, parseConflictMode } from '../../../../../lib/block-type-write';

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { site, versionId, owner_org_id } = guard.value;

  let buf: Buffer;
  let conflictInput: unknown = new URL(request.url).searchParams.get('on_conflict') ?? undefined;
  const ct = request.headers.get('content-type') ?? '';
  // Every body is refused once it passes what a package may need, before it is buffered.
  const bounded = <T>(read: (body: Response) => Promise<T>) => readBoundedRequest(request, MAX_BLOCK_PACKAGE_BODY_BYTES, blockPackageBodyTooLarge, read);

  try {
    if (ct.startsWith('multipart/form-data')) {
      const form = await bounded(body => body.formData());
      const file = form.get('package');
      if (!(file instanceof File)) {
        return json({ error: 'Multipart field "package" must contain the .tcblocks file.' }, 400);
      }
      buf = Buffer.from(await file.arrayBuffer());
      conflictInput = form.get('on_conflict') ?? conflictInput;
    } else if (ct.startsWith('application/json')) {
      // MCP and the public API push base64 because spawning a multipart request
      // from those clients is cumbersome.
      const body = await bounded(response => response.json()).catch(error => { if (error instanceof BlockPackageError) throw error; return null; }) as { zip_base64?: string; on_conflict?: unknown } | null;
      if (!body?.zip_base64) {
        return json({ error: 'JSON body must include zip_base64.' }, 400);
      }
      buf = Buffer.from(body.zip_base64, 'base64');
      conflictInput = body.on_conflict ?? conflictInput;
    } else if (ct.startsWith('application/zip') || ct.startsWith('application/octet-stream')) {
      buf = Buffer.from(await bounded(body => body.arrayBuffer()));
    } else {
      return json({ error: `Unsupported content-type "${ct}".` }, 415);
    }
  } catch (e) {
    if (e instanceof BlockPackageError) return json({ error: e.message, code: e.code }, 413);
    throw e;
  }
  const onConflict = parseConflictMode(conflictInput);
  if (!onConflict) return json({ error: 'on_conflict must be skip, rename or replace.' }, 400);

  let result;
  try {
    result = await unpackBlockPackage(buf);
  } catch (e) {
    if (e instanceof BlockPackageError) {
      const status = e.code === 'too_large' ? 413 : 400;
      return json({ error: e.message, code: e.code }, status);
    }
    throw e;
  }

  // A human admin in the portal is the trusted author of block scripts.
  const outcome = await importBlockTypePackage(
    { orgId: owner_org_id, siteId: site.id, versionId },
    result.blocks,
    { onConflict, allowScript: true },
  );
  return json({ manifest: result.manifest, on_conflict: onConflict, ...outcome, warnings: result.warnings });
};

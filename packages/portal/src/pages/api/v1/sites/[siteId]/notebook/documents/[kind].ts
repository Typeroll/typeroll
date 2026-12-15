// GET   /api/v1/sites/{siteId}/notebook/documents/{kind}[?section=<heading>]
//       A notebook document (brief, voice, seo or content_plan) as Markdown
//       with its fixed headings; before its first write, the empty template
//       (`exists: false`). With `section`, also that section's content.
// PATCH /api/v1/sites/{siteId}/notebook/documents/{kind}
//       body: { section, content, expected_updated_at? } replaces one section;
//       { markdown, expected_updated_at? } replaces the whole document, which
//       must keep every fixed heading as a level-2 heading. Editors and up.
//       Every write keeps a revision (GET .../records/notebook/{kind}/default/revisions).

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { pathParam } from '../../../../../../../lib/path-param';
import { readSiteDocument, writeSiteDocument } from '../../../../../../../lib/site-records/store';
import { notebookType } from '../../../../../../../lib/site-records/notebook';
import { apiRecordCaller, jsonObject, recordFailure } from '../../../../../../../lib/site-records/api';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  try {
    const definition = notebookType(pathParam(params.kind) ?? '');
    const section = new URL(request.url).searchParams.get('section') ?? undefined;
    return apiResponse(ctx, { document: await readSiteDocument(ctx, definition, ctx.permission, section) });
  } catch (error) { return recordFailure(error, ctx); }
};

export const PATCH: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const body = await jsonObject(request);
  if (!body) return apiError('Invalid JSON body', 400, ctx);
  const unknown = Object.keys(body).filter(key => !['markdown', 'section', 'content', 'expected_updated_at'].includes(key));
  if (unknown.length) return apiError(`Unknown fields: ${unknown.join(', ')}. Send { section, content } or { markdown }, with expected_updated_at.`, 400, ctx);
  try {
    const definition = notebookType(pathParam(params.kind) ?? '');
    const document = await writeSiteDocument(ctx, definition, apiRecordCaller(ctx), {
      markdown: body.markdown, section: body.section, content: body.content,
      ...(typeof body.expected_updated_at === 'string' && body.expected_updated_at ? { expected_updated_at: body.expected_updated_at } : {}),
    });
    return apiResponse(ctx, { document }, 200, { section: body.section ?? null, chars: typeof body.markdown === 'string' ? body.markdown.length : typeof body.content === 'string' ? body.content.length : 0 });
  } catch (error) { return recordFailure(error, ctx); }
};

// GET   /api/sites/{siteId}/records/{namespace}/{type}/{recordId}
//       One record; sensitive fields only for the roles the type allows.
//       For a document type, {recordId} is `default` and the answer is the
//       document (its empty template before the first write).
// PATCH /api/sites/{siteId}/records/{namespace}/{type}/{recordId}
//       body: { data?, page_id?, expected_updated_at? } changes the named
//       fields (null clears one). For a document: { section, content } or
//       { markdown }, with expected_updated_at; the first write creates it.
//       Editors and up; every write keeps a revision.

import type { APIRoute } from 'astro';
import { SITE_RECORD_DOCUMENT_ID } from '@typeroll/shared';
import { json } from '../../../../../../../lib/access';
import { pathParam } from '../../../../../../../lib/path-param';
import { readSiteDocument, readSiteRecord, updateSiteRecord, writeSiteDocument } from '../../../../../../../lib/site-records/store';
import { sessionJsonObject, sessionRecordFailure, sessionRecordRoute } from '../../../../../../../lib/site-records/session';

const notFound = (label: string, id: string) => json({ error: `No ${label.toLowerCase()} ${id} on this Site.`, code: 'record_not_found' }, 404);

export const GET: APIRoute = async (context) => {
  const route = await sessionRecordRoute(context);
  if (route instanceof Response) return route;
  const definition = route.definition!;
  const id = pathParam(context.params.recordId);
  if (!id) return json({ error: 'Missing recordId' }, 400);
  try {
    if (definition.shape === 'document') {
      if (id !== SITE_RECORD_DOCUMENT_ID) return notFound(definition.label, id);
      return json({ document: await readSiteDocument(route.scope, definition, route.ctx.permission) });
    }
    const record = await readSiteRecord(route.scope, definition, route.ctx.permission, id);
    return record ? json({ record }) : notFound(definition.label, id);
  } catch (error) { return sessionRecordFailure(error); }
};

export const PATCH: APIRoute = async (context) => {
  const route = await sessionRecordRoute(context, 'write');
  if (route instanceof Response) return route;
  const definition = route.definition!;
  const id = pathParam(context.params.recordId);
  if (!id) return json({ error: 'Missing recordId' }, 400);
  const body = await sessionJsonObject(context.request);
  if (!body) return json({ error: 'Invalid JSON body' }, 400);
  const expected = typeof body.expected_updated_at === 'string' && body.expected_updated_at ? { expected_updated_at: body.expected_updated_at } : {};
  try {
    if (definition.shape === 'document') {
      if (id !== SITE_RECORD_DOCUMENT_ID) return notFound(definition.label, id);
      const unknown = Object.keys(body).filter(key => !['markdown', 'section', 'content', 'expected_updated_at'].includes(key));
      if (unknown.length) return json({ error: `Unknown fields: ${unknown.join(', ')}. Send { section, content } or { markdown }, with expected_updated_at.` }, 400);
      return json({ document: await writeSiteDocument(route.scope, definition, route.caller, { markdown: body.markdown, section: body.section, content: body.content, ...expected }) });
    }
    const unknown = Object.keys(body).filter(key => !['data', 'page_id', 'expected_updated_at'].includes(key));
    if (unknown.length) return json({ error: `Unknown fields: ${unknown.join(', ')}. Send { data?, page_id?, expected_updated_at? }.` }, 400);
    return json({ record: await updateSiteRecord(route.scope, definition, route.caller, id, { data: body.data, page_id: body.page_id, ...expected }) });
  } catch (error) { return sessionRecordFailure(error); }
};

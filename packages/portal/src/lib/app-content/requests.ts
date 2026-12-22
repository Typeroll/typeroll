// The one implementation behind the portal's session routes and the public
// API for records from outside sources, so both give the same answers.

import { WorkingCopyError } from '../working-copy';
import { OrganizationAccessError } from '../organization-access';
import { acceptProposals, ContentSourceError, fetchContentSource, listContentSources, readContentSource, showSourceRecords, type SourceCtx } from './service';

export type SourceAction = 'list' | 'read' | 'fetch' | 'accept' | 'show';

export async function contentSourceRequest(ctx: SourceCtx, action: SourceAction, installationId: string | undefined, request: Request): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    if (action === 'list') return { status: 200, body: { content_sources: await listContentSources(ctx) } };
    const id = installationId ?? '', body = action === 'read' ? {} : await request.json().catch(() => ({})) as Record<string, unknown>;
    const source = action === 'read' ? await readContentSource(ctx, id) : action === 'fetch' ? await fetchContentSource(ctx, id)
      : action === 'accept' ? await acceptProposals(ctx, id, body ?? {}) : await showSourceRecords(ctx, id, body?.record_ids);
    return { status: 200, body: { content_source: source } };
  } catch (error) {
    if (error instanceof ContentSourceError) return { status: error.status, body: { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) } };
    if (error instanceof WorkingCopyError) return { status: error.status, body: { ...error.toBody() } };
    if (error instanceof OrganizationAccessError) return { status: 403, body: { error: error.message, code: 'organization_access' } };
    throw error;
  }
}

// GET /api/v1/sites/{siteId}
//
// Site metadata: id, name, domain. Doesn't include settings — those have
// their own endpoint at /v1/sites/{siteId}/settings.

import type { APIRoute } from 'astro';
import { apiError, requireApiKey, apiResponse, isAssistantCall } from '../../../../../lib/api-auth';
import { publicUrlsFor } from '../../../../../lib/site-public-urls';
import { getStore } from '../../../../../lib/datastore';
import { siteLifecycleState } from '../../../../../lib/site-lifecycle';
import { parseSiteLanguage, SITE_ID_RE } from '../../../../../lib/site-create-input';
import { paths, siteKind } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';

const SLUG_RE = SITE_ID_RE;

function project(site: Site & { id: string }, versionId: string): Record<string, unknown> {
  return {
    id: site.id,
    name: site.name,
    slug: (site as { slug?: string }).slug,
    domain: (site as { domain?: string }).domain,
    language: (site as { language?: string }).language,
    // "Allow AI to write block scripts" — gates only the in-portal chat
    // assistant; API keys and MCP write block JS under their own authority.
    ai_scripts_enabled: site.ai_scripts_enabled === true,
    lifecycle: siteLifecycleState(site),
    // "site" or "demo" (Site.kind); promote a demo with POST /api/v1/sites/{siteId}/promote.
    kind: siteKind(site),
    version_id: versionId,
    urls: publicUrlsFor(site),
  };
}

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  return apiResponse(ctx, { ...project(ctx.site, ctx.versionId), organization_id: ctx.orgId });
};

/**
 * Edit Site-level fields (separate from per-version settings). v1 allows
 * the agent to set name, slug, language and ai_scripts_enabled ("Allow AI
 * to write block scripts", admin only — the same check as the portal's
 * Settings → Custom code toggle). slug is admin only too and
 * uniqueness-checked across the org. `domain` is owned by the domain
 * lifecycle service (/api/v1/sites/{siteId}/domain) and refused here, like
 * `kind` (a demo becomes an ordinary site through /promote only).
 */
export const PATCH: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const body = (await request.json().catch(() => null)) as Partial<Site> | null;
  if (!body) return apiError('Invalid JSON body');

  if (body.domain !== undefined) {
    return apiError(
      `domain cannot be changed here; use /api/v1/sites/${ctx.site.id}/domain (POST to add, DELETE to remove)`,
      400,
      ctx,
      { code: 'domain_not_writable' },
    );
  }
  if (body.kind !== undefined) {
    // A site is a demo only from its creation, and stops being one only by promotion.
    return apiError(
      `kind cannot be changed here; promote a demo site with POST /api/v1/sites/${ctx.site.id}/promote`,
      400,
      ctx,
      { code: 'kind_not_writable' },
    );
  }
  if (body.slug !== undefined && ctx.permission !== 'admin') {
    return apiError('Insufficient permission (admin required to change slug)', 403, ctx);
  }

  const update: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return apiError('name cannot be empty');
    update.name = name;
  }
  if (body.language !== undefined) {
    const parsed = parseSiteLanguage(body.language);
    if (parsed.error !== undefined) return apiError(parsed.error);
    update.language = parsed.language || undefined;
  }
  if (body.slug !== undefined) {
    const slug = String(body.slug).trim().toLowerCase();
    if (slug && !SLUG_RE.test(slug)) {
      return apiError('slug must be 3-48 lowercase chars, kebab-case [a-z0-9-], starts + ends with alphanumeric');
    }
    // Uniqueness check across the org. Cheap because per-org site count
    // is bounded.
    if (slug) {
      const allSites = await getStore().listDocs<Site>(paths.sites(ctx.orgId));
      const clash = allSites.find((s) => s.id !== ctx.site.id && (s as { slug?: string }).slug === slug);
      if (clash) return apiError(`Slug "${slug}" is already used by another site in this organization`, 409);
    }
    update.slug = slug || undefined;
  }

  if (body.ai_scripts_enabled !== undefined) {
    if (ctx.permission !== 'admin') return apiError('Insufficient permission (admin required)', 403, ctx);
    // The assistant does not decide what the assistant may do.
    if (isAssistantCall(ctx)) return apiError('The built-in assistant cannot change this setting. A site administrator changes it under Settings ("Allow AI to write block scripts").', 403, ctx, { code: 'assistant_setting_refused' });
    if (typeof body.ai_scripts_enabled !== 'boolean') return apiError('ai_scripts_enabled must be boolean');
    update.ai_scripts_enabled = body.ai_scripts_enabled;
  }

  if (Object.keys(update).length === 0) return apiError('No writable fields in body');

  // Replace only the named fields of the current document, so concurrent
  // writers (domain lifecycle, publishing, settings) keep their changes and
  // a cleared field is removed rather than merged.
  const store = getStore();
  const sitePath = paths.site(ctx.orgId, ctx.site.id);
  let fresh: (Site & { id: string }) | null = null;
  for (let attempt = 0; attempt < 3 && !fresh; attempt++) {
    const current = await store.getDoc<Site>(sitePath);
    if (!current) return apiError('Site not found', 404, ctx);
    const { id: _id, ...rest } = current;
    const next: Record<string, unknown> = { ...rest, ...update };
    for (const key of Object.keys(update)) if (next[key] === undefined) delete next[key];
    if (await store.compareAndReplaceDoc(sitePath, current, next)) fresh = { ...(next as unknown as Site), id: current.id };
  }
  if (!fresh) return apiError('Site changed while saving; retry the request', 409, ctx);
  return apiResponse(ctx, project(fresh, ctx.versionId), 200, body);
};

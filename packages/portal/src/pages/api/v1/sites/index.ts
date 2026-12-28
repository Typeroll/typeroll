// GET /api/v1/sites
//
// Returns the site(s) the presented key can access. Site-scoped keys always
// see exactly one entry; org-scoped keys see every site the key reaches —
// sites owned by the issuing org plus sites shared into it via the cross-org
// share index. Agents use this as the uniform "discover what I can see"
// entry point (the MCP stdio server resolves its site binding from it).
//
// `?kind=site` lists only ordinary sites and `?kind=demo` only demo sites
// (Site.kind); without it every site is listed, as before. Each entry
// carries its `kind`, what the caller may do there (`can`), its access group
// and `pending_changes`; `organizations` beside the list says where the
// caller may create a Site (lib/api-site-list.ts).

import { ignoreError } from '../../../../lib/runtime/error-log';
import type { APIRoute } from 'astro';
import type { SiteMemberGrant } from '../../../../lib/site-authority';
import { requireAnyApiKey, listAllowedSites, apiResponse, apiError } from '../../../../lib/api-auth';
import { authorizeSiteCreation, chooseSiteCreationGroup } from '../../../../lib/access-provider/site-creation';
import { parseSiteKind, siteKind, SITE_KINDS } from '@typeroll/shared';
import { publicUrlsFor } from '../../../../lib/site-public-urls';
import { personalSites } from '../../../../lib/personal-site-access';
import { listedOrganizations, siteListDetails, type ListedSite } from '../../../../lib/api-site-list';
import { createSite } from '../../../../lib/site-create';
import { parseNewSiteKind, parseNewSiteOptions, SiteIdTakenError, unknownFieldsError } from '../../../../lib/site-create-input';
import { loadNewSiteSource, parseNewSiteFrom, parseNewSiteImportOptions } from '../../../../lib/packages/new-site-source';
import { apiNewSiteFrom } from '../../../../lib/packages/new-site-requests';
import { packageApiFailure } from '../../../../lib/packages/package-api';
import { inlinePackageTooLarge, MAX_INLINE_PACKAGE_BODY_BYTES, readBoundedRequest } from '../../../../lib/packages/package-requests';
import type { NewSiteFrom } from '../../../../lib/packages/new-site-source';
import { PackageError } from '../../../../lib/packages/package-zip';
import { apiUpdatedBy } from '../../../../lib/snippet-write';

const siteMemberOf = (entry: object): SiteMemberGrant | null =>
  'siteMember' in entry && entry.siteMember ? entry.siteMember as SiteMemberGrant : null;

/** Every field POST /api/v1/sites accepts; any other is refused with 400. */
const CREATE_SITE_FIELDS = ['name', 'id', 'domain', 'language', 'kind', 'from', 'options', 'access_group'] as const;

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const kindParam = new URL(request.url).searchParams.get('kind');
  const kind = kindParam === null || kindParam === '' ? null : parseSiteKind(kindParam);
  if (kindParam && !kind) return apiError(`kind must be one of: ${SITE_KINDS.join(', ')}. Omit it to list every site.`, 400, undefined, { code: 'invalid_kind' });
  const reachable = ctx.personalUserId
    ? (await personalSites(ctx.personalUserId, ctx.personalAllowedOrgIds)).filter(entry => !ctx.personalAllowedOrgIds || ctx.personalAllowedOrgIds.includes(entry.ownerOrgId))
    : await listAllowedSites(ctx.tokenOrgId, ctx.tokenSiteId);
  const allowed: ListedSite[] = kind ? reachable.filter(({ site }) => siteKind(site) === kind) : reachable;
  const [details, organizations] = await Promise.all([siteListDetails(ctx, allowed), listedOrganizations(ctx)]);
  return apiResponse(ctx, {
    // Where the caller works, and whether they may create a Site there (lib/api-site-list.ts).
    organizations,
    // A site id is unique within an organization and not across them, and
    // listAllowedSites already knows which organization owns each entry. The
    // single-site route reports it and this one dropped it, so the cheapest
    // call for a caller to learn where it is pointed was the one that could
    // not answer. It matters most for a shared-in site, whose owner is not
    // the token's organization.
    sites: allowed.map((entry, index) => ({
      permission: entry.permission,
      id: entry.site.id,
      organization_id: entry.ownerOrgId,
      // How a personal connection reaches the site; a site member sees its
      // role and capabilities so an agent knows what it may do there.
      ...('access' in entry ? { access: entry.access } : {}),
      ...(siteMemberOf(entry) ? { site_role: siteMemberOf(entry)!.role, capabilities: siteMemberOf(entry)!.capabilities } : {}),
      // A person limited to some content types changes only pages of these.
      ...(entry.contentTypes ? { content_types: entry.contentTypes } : {}),
      name: entry.site.name,
      domain: (entry.site as { domain?: string }).domain,
      kind: siteKind(entry.site),
      urls: publicUrlsFor(entry.site),
      // What the caller may do here, the Site's access group and whether
      // anything waits for a publication (lib/api-site-list.ts).
      ...details[index]!,
    })),
  });
};

// POST /api/v1/sites — create + bootstrap a new site in the token's org.
// Body: { name, id?, domain?, language?, kind?, from?, options?, access_group? }. `id` defaults
// to the slugified name; `language` (BCP 47, as in PATCH) defaults to the
// source's language, else "en". `kind: "demo"` creates a demo site (listed
// apart until promoted with POST /api/v1/sites/{siteId}/promote); the default
// "site" is an ordinary site. Either kind starts blank or from `from`.
//
// `from` starts the site from a whole-site package or another site instead
// of the blank starter: { site_id, version? } (a site of the token's own
// organization; shared-in sites are refused), { collection_entry } (a
// `package` entry of the organization collection) or { package:
// { data_base64 | source_url } }. `options`: { design?: "full" (default) |
// "styles" | "content", fonts?, font_licence_confirmed? }. The answer adds
// `started_from` { kind, source, report, defaults, warnings }. A failed
// import removes the half-created site again (code site_create_failed or
// the import's own code, details.site_removed).
//
// `access_group` puts the site in that access group of an external access
// provider (null: the default group); the person must hold
// typeroll.site.create there (GET /api/v1/organization/access-groups lists
// them). Without it the site joins the group authorizeSiteCreation decides.
// An Organization API key cannot choose a group while a provider is bound.
//
// Org-scoped keys only: a site-scoped key is bound to one existing site and
// has no authority to mint new ones (its reach is a single siteId, never the
// org tree). The new site lands under the presenting token's org.
//
// A personal connection creates a Site exactly when the same person may in
// the portal: any member of the Organization passes the root guard for this
// route (api-auth.ts SITE_CREATION_ROUTES) and authorizeSiteCreation decides.
// A member who is not an owner or administrator starts from another site or
// the collection only as the portal lets them (new-site-requests.ts).
export const POST: APIRoute = async ({ request }) => {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;

  if (ctx.tokenSiteId !== null) {
    return apiError('Creating sites requires an org-scoped API key. This key is bound to a single site.', 403);
  }
  const creation = await authorizeSiteCreation(ctx.personalUserId ?? null, ctx.tokenOrgId);
  if (!creation.ok) return creation.response;

  let body: Record<string, unknown>;
  try {
    body = await readBoundedRequest(request, MAX_INLINE_PACKAGE_BODY_BYTES, inlinePackageTooLarge, response => response.json()) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof PackageError) return apiError(error.message, error.status, undefined, { code: error.code });
    return apiError('Invalid JSON body. Expected { name, id?, domain?, language?, kind?, from?, options? }.', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('Invalid JSON body. Expected { name, id?, domain?, language?, kind?, from?, options? }.', 400);
  const unknown = unknownFieldsError(body, CREATE_SITE_FIELDS);
  if (unknown) return apiError(unknown, 400, undefined, { code: 'unknown_field' });
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const domain = typeof body.domain === 'string' ? body.domain.trim() || undefined : undefined;
  if (!name) return apiError('name is required.', 400);
  const options = parseNewSiteOptions(body);
  if (options.error !== undefined) return apiError(options.error, 400);
  const kind = parseNewSiteKind(body.kind);
  if (kind.error !== undefined) return apiError(kind.error, 400, undefined, { code: 'invalid_kind' });
  const group = await chooseSiteCreationGroup(ctx.personalUserId ?? null, ctx.tokenOrgId, body.access_group, creation.value);
  if (!group.ok) return group.response;

  let site: Awaited<ReturnType<typeof createSite>>['site'];
  let startedFrom: Awaited<ReturnType<typeof createSite>>['started_from'];
  let fromAudit: Record<string, unknown> | undefined;
  let parsedFrom: NewSiteFrom | undefined;
  try {
    let start: Parameters<typeof createSite>[0]['from'];
    if (body.from !== undefined && body.from !== null) {
      const importOptions = parseNewSiteImportOptions(body.options);
      // A source_url package is written to private storage as it downloads (package-requests.ts).
      parsedFrom = await parseNewSiteFrom(body.from, { allowPackage: true, staging: ctx.tokenOrgId });
      // Only the decoded package is needed from here on; drop the base64 text before the package is read.
      delete body.from;
      const from = await apiNewSiteFrom({
        tokenOrgId: ctx.tokenOrgId,
        ...(ctx.personalUserId && ctx.organizationAdmin === false ? { member: { userId: ctx.personalUserId, allowedOrgIds: ctx.personalAllowedOrgIds } } : {}),
      }, parsedFrom);
      fromAudit = from.kind === 'site' ? { site_id: from.site_id, ...(from.version ? { version: from.version } : {}) } : from.kind === 'collection_entry' ? { collection_entry: from.entry_id } : { package: true };
      start = { source: await loadNewSiteSource(ctx.tokenOrgId, from, importOptions), options: importOptions };
      fromAudit.options = importOptions;
    } else if (body.options !== undefined) {
      return apiError('options apply only with from.', 400, undefined, { code: 'site_source_invalid' });
    }
    ({ site, started_from: startedFrom } = await createSite({
      orgId: ctx.tokenOrgId, name, domain, id: options.id, language: options.language, ...(kind.kind ? { kind: kind.kind } : {}), ...(start ? { from: start } : {}), actor: apiUpdatedBy(ctx.keyPrefix),
      accessGroup: group.value,
    }));
  } catch (error) {
    if (error instanceof SiteIdTakenError) return apiError(error.message, 409, undefined, { code: error.code });
    return packageApiFailure(error, ctx);
  } finally {
    if (parsedFrom?.kind === 'package') await parsedFrom.discard?.().catch(ignoreError('api/v1/sites/POST/discard'));
  }
  return apiResponse(
    ctx,
    {
      // `id` at the top level too: the documented "201 with the new site's id".
      id: site.id,
      site: {
        id: site.id,
        organization_id: ctx.tokenOrgId,
        name: site.name,
        domain: (site as { domain?: string }).domain,
        language: site.language ?? 'en',
        kind: siteKind(site),
        access_group: site.access_group ?? null,
        urls: publicUrlsFor(site),
      },
      ...(startedFrom ? { started_from: startedFrom } : {}),
    },
    201,
    { name, domain, ...(options.id ? { id: options.id } : {}), ...(options.language ? { language: options.language } : {}), ...(kind.kind ? { kind: kind.kind } : {}), ...(group.value ? { access_group: group.value } : {}), ...(fromAudit ? { from: fromAudit } : {}) },
  );
};

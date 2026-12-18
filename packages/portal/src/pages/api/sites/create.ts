// POST /api/sites/create — create a site in the session's organization.
//
//   form post { name, domain?, language?, kind?, access_group? }
//                                                      → a blank site, redirect to it (the New site forms)
//   multipart { name, domain?, language?, package, options? }
//                                                      → a site started from a .typeroll site package
//   JSON { name, domain?, language?, id?, from, options? }
//     from: { site_id, version? } | { collection_entry } → a site started from another site of this
//                                                        organization, or a package of the collection
//
// kind: "demo" creates a demo site, listed apart until it is promoted; any
// of the three bodies accepts it. Default: an ordinary site.
// access_group: the access group of an external access provider the site
// joins (lib/access-provider/site-groups.ts); any of the three bodies
// accepts it. Default: the group authorizeSiteCreation decides.
// options: { design?: "full" (default) | "styles" | "content", fonts?, font_licence_confirmed? }.
// A JSON body, a start from a template or `Accept: application/json` answers
// 201 { id, url, site, started_from? }; a plain form post is redirected to
// the new site. Errors answer { error, code }.
// Who may use which source: lib/packages/new-site-requests.ts.

import type { APIRoute } from 'astro';
import { siteKind } from '@typeroll/shared';
import { json, requireFullSession } from '../../../lib/access';
import { authorizeSiteCreation, chooseSiteCreationGroup } from '../../../lib/access-provider/site-creation';
import { createSite } from '../../../lib/site-create';
import { parseNewSiteKind, parseNewSiteOptions, SiteIdTakenError } from '../../../lib/site-create-input';
import { loadNewSiteSource, parseNewSiteFrom, parseNewSiteImportOptions, type NewSiteFrom } from '../../../lib/packages/new-site-source';
import { sessionNewSiteFrom } from '../../../lib/packages/new-site-requests';
import { discardPackages, packageFailureBody, packageMultipart, readBoundedRequest, type ReceivedPackage } from '../../../lib/packages/package-requests';
import { multipartBoundary } from '../../../lib/packages/multipart-stream';
import { PackageError } from '../../../lib/packages/package-zip';

/** A plain form post (no package file) holds at most this much. */
const MAX_FORM_BYTES = 1024 * 1024;
/** The text fields a multipart start reads; other text fields are dropped while the body is read. */
const NEW_SITE_FORM_FIELDS = ['name', 'domain', 'id', 'language', 'kind', 'from', 'options', 'access_group'] as const;

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  const guard = await requireFullSession(cookies);
  if (!guard.ok) return guard.response;
  const session = guard.value;
  const creation = await authorizeSiteCreation(session.userId, session.orgId);
  if (!creation.ok) return creation.response;
  const type = request.headers.get('content-type') ?? '';
  const isJson = type.includes('application/json');
  const acceptsJson = (request.headers.get('accept') ?? '').includes('application/json');

  let received: ReceivedPackage | null = null;
  try {
    let fields: Record<string, unknown>;
    let from: NewSiteFrom | undefined;
    if (isJson) {
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Send a JSON object { name, from?, options? }', code: 'site_source_invalid' }, 400);
      fields = body as Record<string, unknown>;
      if (fields.from !== undefined && fields.from !== null) from = await parseNewSiteFrom(fields.from, { allowPackage: false });
    } else {
      if (multipartBoundary(type)) {
        // The package file is written to private storage as it arrives (package-requests.ts).
        const form = await packageMultipart(request, session.orgId, 'package', NEW_SITE_FORM_FIELDS);
        fields = form.fields;
        received = form.package;
      } else {
        const form = await readBoundedRequest(request, MAX_FORM_BYTES, () => new PackageError(`The form may be at most ${MAX_FORM_BYTES / 1024 / 1024} MB`, 413, 'package_too_large'), body => body.formData());
        fields = {};
        for (const [key, value] of form.entries()) if (typeof value === 'string') fields[key] = value;
      }
      if (received) {
        from = { kind: 'package', bytes: received.source };
      } else if (typeof fields.from === 'string' && fields.from) {
        let parsed: unknown;
        try { parsed = JSON.parse(fields.from); } catch { return json({ error: 'from must be JSON', code: 'site_source_invalid' }, 400); }
        from = await parseNewSiteFrom(parsed, { allowPackage: false });
      }
    }

    // A plain form post (the blank-site form) is redirected; a JSON body, a template start or Accept: application/json gets JSON.
    const wantsJson = isJson || acceptsJson || from !== undefined;
    const name = typeof fields.name === 'string' ? fields.name.trim() : '';
    const domain = typeof fields.domain === 'string' ? fields.domain.trim() || undefined : undefined;
    if (!name) return wantsJson ? json({ error: 'name is required', code: 'name_required' }, 400) : new Response('name is required', { status: 400 });
    const parsed = parseNewSiteOptions({
      ...(typeof fields.id === 'string' && fields.id ? { id: fields.id } : {}),
      ...(typeof fields.language === 'string' && fields.language ? { language: fields.language } : {}),
    });
    if (parsed.error !== undefined) return json({ error: parsed.error, code: 'site_options_invalid' }, 400);
    const kind = parseNewSiteKind(fields.kind);
    if (kind.error !== undefined) return json({ error: kind.error, code: 'site_options_invalid' }, 400);
    const group = await chooseSiteCreationGroup(session.userId, session.orgId, fields.access_group, creation.value, { form: !isJson });
    if (!group.ok) return group.response;

    let start: Parameters<typeof createSite>[0]['from'];
    if (from) {
      const options = parseNewSiteImportOptions(fields.options);
      const allowed = await sessionNewSiteFrom(cookies, session, from);
      start = { source: await loadNewSiteSource(session.orgId, allowed, options), options };
    }
    const { siteId, site, started_from } = await createSite({
      orgId: session.orgId, name, domain, ...(parsed.id ? { id: parsed.id } : {}), ...(parsed.language ? { language: parsed.language } : {}),
      ...(kind.kind ? { kind: kind.kind } : {}), ...(start ? { from: start } : {}), actor: session.email || session.userId,
      accessGroup: group.value,
    });
    if (!wantsJson) return redirect(`/app/sites/${siteId}`);
    return json({ id: siteId, url: `/app/sites/${encodeURIComponent(siteId)}`, site: { id: siteId, name: site.name, language: site.language ?? 'en', kind: siteKind(site), access_group: site.access_group ?? null }, ...(started_from ? { started_from } : {}) }, 201);
  } catch (error) {
    if (error instanceof SiteIdTakenError) return json({ error: error.message, code: error.code }, 409);
    const refused = packageFailureBody(error);
    if (!refused) throw error;
    return json(refused.body, refused.status);
  } finally {
    await discardPackages(received);
  }
};

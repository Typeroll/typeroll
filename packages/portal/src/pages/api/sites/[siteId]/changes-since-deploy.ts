// What has changed since the live site was last built? Powers the Publish
// menu's "Redeploy full site" section so the user sees exactly what a
// redeploy would ship (and what it wouldn't — drafts stay behind).
//
// Prefer net public-source changes against the selected version's verified
// snapshot. Legacy publications retain an explicitly labeled timestamp estimate.
//
// ?plan=1 adds `plan`: what blocks or slows the next publication and how long
// it usually takes. Both come from one comparison, which reads the whole site.
// The plan is best effort: null when it could not be prepared.

import { logSkipped } from '../../../../lib/runtime/error-log';
import type { APIRoute } from 'astro';
import { previewPublicationImpact } from '../../../../lib/publishing/impact-preview';
import { withLiveChanges } from '../../../../lib/publishing/live-changes';
import { impactForViewer, publicationPlan } from '../../../../lib/publishing/publication-plan';
import { requireSiteAccess, json } from '../../../../lib/access';
import { vstore } from '../../../../lib/version-store';
import { getStore } from '../../../../lib/datastore';
import { paths } from '@typeroll/shared';
import type { SiteVersion } from '@typeroll/shared';

interface Change {
  kind: 'page' | 'partial' | 'template' | 'menu' | 'site_fields';
  id: string;
  title: string;
  date_updated: string;
  status?: string;
  /** Whether the next deploy would actually include this doc. */
  will_deploy: boolean;
  /** On the live site already, in lists that update at once. */
  already_live?: true;
}

const SHIPPING_STATUSES = new Set(['published', 'unlisted']);

export const GET: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { site, versionId, owner_org_id: orgId, is_owner: owner } = guard.value;

  const version = await getStore().getDoc<SiteVersion>(
    paths.version(orgId, site.id, versionId),
  );
  const last = version?.last_deployed_at ?? null;
  const cutoff = version?.last_deployed_content_at ?? last;
  const comparison = previewPublicationImpact(orgId, site.id, versionId, Infinity);
  const pendingPlan = new URL(request.url).searchParams.get('plan') === '1'
    ? publicationPlan(orgId, site.id, versionId, { owner, comparison }).then(({ impact: _impact, ...plan }) => ({ plan }), () => ({ plan: null })) : {};
  let impact;
  // changed_by names the owner organization's actors: a site shared in gets the changes without it.
  try { impact = await withLiveChanges({ orgId, siteId: site.id, versionId }, impactForViewer(await comparison, owner)); }
  catch (error) { logSkipped('changes-since-deploy/GET/impactForViewer', error); return json({ error: 'Saved content could not be compared with the verified publication. Check content and template validity before deploying.', ...await pendingPlan }, 409); }
  if (impact.comparison === 'verified_snapshot') return json({ ...await pendingPlan, last_deployed_at: last, never_deployed: !last, total: impact.total, already_live_total: impact.already_live_total, changes: impact.changes, impact });
  const changedSince = (stamp?: string) => !!stamp && (!cutoff || stamp > cutoff);

  const changes: Change[] = [];

  const pages = await vstore.pageSummaries(orgId, site.id, versionId);
  for (const p of pages) {
    if (!changedSince(p.date_updated)) continue;
    changes.push({
      kind: 'page',
      id: p.id,
      title: p.title || p.slug || p.id,
      date_updated: p.date_updated!,
      status: p.status,
      will_deploy: SHIPPING_STATUSES.has(p.status),
    });
  }

  const partials = await vstore.partials(orgId, site.id, versionId);
  for (const pt of partials) {
    if (!changedSince(pt.date_updated)) continue;
    changes.push({
      kind: 'partial',
      id: pt.id,
      title: pt.name || pt.id,
      date_updated: pt.date_updated!,
      status: pt.status,
      will_deploy: pt.status === 'published',
    });
  }

  const templates = await vstore.pageTemplates(orgId, site.id, versionId);
  for (const t of templates) {
    const stamp = (t as { date_updated?: string }).date_updated;
    if (!changedSince(stamp)) continue;
    changes.push({
      kind: 'template',
      id: t.id,
      title: (t as { name?: string }).name || t.id,
      date_updated: stamp!,
      // Templates always ship — pages decide whether they're used.
      will_deploy: true,
    });
  }

  // Menus are saved directly (no draft), so every saved change ships.
  const menus = await vstore.menus(orgId, site.id, versionId);
  for (const menu of menus) {
    if (!changedSince(menu.updated_at)) continue;
    changes.push({ kind: 'menu', id: menu.id, title: menu.name || menu.id, date_updated: menu.updated_at!, will_deploy: true });
  }

  // Site fields are saved directly too: one entry for the whole document.
  const siteFields = await vstore.siteFields(orgId, site.id, versionId);
  if (changedSince(siteFields.updated_at)) {
    changes.push({ kind: 'site_fields', id: 'site_fields', title: 'Site fields', date_updated: siteFields.updated_at!, will_deploy: true });
  }

  changes.sort((a, b) => (a.date_updated < b.date_updated ? 1 : -1));
  const listed = await withLiveChanges({ orgId, siteId: site.id, versionId }, { changes });
  return json({
    ...await pendingPlan,
    last_deployed_at: last,
    never_deployed: !last,
    impact,
    total: changes.length,
    already_live_total: listed.already_live_total,
    changes: listed.changes,
  });
};

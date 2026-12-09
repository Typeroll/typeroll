import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { pagesBranchHost } from './pages-alias';
import { type ProviderClient } from './providers.mjs';

import { SITE_PREVIEW_BRANCH } from '../../../../../scripts/lib/static-publication.mjs';

export const SITE_PREVIEW_TARGET = '_site-preview';

export function publicationAddressLabel(siteLabel: string, versionId: string): string {
  return versionId === 'main' ? siteLabel : `preview-${siteLabel}`;
}

export function previewTargetId(versionId: string, publication?: { branch?: string } | null): string {
  return versionId !== 'main' && (!publication || publication.branch === SITE_PREVIEW_BRANCH)
    ? SITE_PREVIEW_TARGET : versionId;
}

export async function versionPublication<T>(orgId: string, siteId: string, versionId: string): Promise<T | null> {
  const store = getStore();
  const root = `${paths.site(orgId, siteId)}/publishing_targets`;
  if (versionId !== 'main') {
    const shared = await store.getDoc<{ preview_version_id?: string; last_publication?: T }>(`${root}/${SITE_PREVIEW_TARGET}`);
    if (shared?.preview_version_id === versionId && shared.last_publication) return shared.last_publication;
  }
  return (await store.getDoc<{ last_publication?: T }>(`${root}/${versionId}`))?.last_publication ?? null;
}

interface PreviewDeployment {
  id: string;
  project_name?: string;
  environment?: string;
  created_on?: string;
  aliases?: string[] | null;
  latest_stage?: { name?: string; status?: string };
  deployment_trigger?: { metadata?: { branch?: string } };
}

const isSharedPreview = (row: PreviewDeployment, project: string) =>
  row.project_name === project && row.environment === 'preview' &&
  row.deployment_trigger?.metadata?.branch === SITE_PREVIEW_BRANCH;

/** Delete only superseded, unaliased previews on the reserved branch. */
export async function pruneReplacedSitePreviews(provider: ProviderClient, root: string, project: string, deploymentId: string,
  assertLease: () => Promise<void>) {
  const current: PreviewDeployment | null = await provider(`${root}/deployments/${encodeURIComponent(deploymentId)}`, { missing: true });
  const servingAlias = `https://${pagesBranchHost(project, SITE_PREVIEW_BRANCH)}`;
  const created = Date.parse(current?.created_on ?? '');
  if (!current || current.id !== deploymentId || !isSharedPreview(current, project) ||
    current.latest_stage?.name !== 'deploy' || current.latest_stage.status !== 'success' ||
    !current.aliases?.some(alias => alias.replace(/\/$/, '') === servingAlias) || !Number.isFinite(created)) return;

  // Preview-only listing, with a bounded catch-up window for a provider outage.
  // Read before deleting so offset pagination remains stable.
  const superseded = new Set<string>();
  for (let page = 1; page <= 4; page++) {
    const rows: PreviewDeployment[] = await provider(`${root}/deployments?env=preview&per_page=25&page=${page}`);
    for (const row of rows) {
      if (row.id !== deploymentId && isSharedPreview(row, project) &&
        /^[a-f0-9-]{36}$/i.test(row.id) && !row.aliases?.length && Date.parse(row.created_on ?? '') < created) {
        superseded.add(row.id);
      }
    }
    if (rows.length < 25) break;
  }
  for (const id of [...superseded].slice(0, 10)) {
    await assertLease();
    // Cloudflare refuses deletion if this build has gained an active alias.
    await provider(`${root}/deployments/${id}`, { method: 'DELETE', missing: true });
  }
}

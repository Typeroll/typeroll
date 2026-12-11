// A publication waiting for the approval of a domain change, and a transfer.
//
// The approval is a write beneath the site, which a frozen site refuses. A
// transfer therefore never freezes a site whose publication waits for it: the
// inventory blocks proposing and accepting, the freeze waits, and a drain that
// finds a publication now waiting (it was running at the freeze) unfreezes the
// site again before anything has moved (execute.ts).

import { paths, type DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { siteDomainConfigPath, type DomainConfiguration } from '../publishing/domain-config';

/**
 * Whether a publication of the site waits for the approval of a domain
 * change (its candidate's job is running and traffic has not switched). The
 * approval is a write a frozen site refuses, so a transfer never freezes such
 * a site: the inventory blocks it, and the freeze and the drain step back.
 */
export async function domainCutoverPending(orgId: string, siteId: string): Promise<boolean> {
  const store = getStore();
  const config = await store.getDoc<DomainConfiguration>(siteDomainConfigPath(orgId, siteId));
  const jobId = config?.candidate?.job_id;
  if (!config || !jobId || ['distributing', 'live', 'failed', 'outdated'].includes(config.state)) return false;
  return (await store.getDoc<DeployJob>(paths.deploy(orgId, siteId, jobId)))?.status === 'running';
}

export const DOMAIN_CUTOVER_PENDING_MESSAGE = 'A publication of this site waits for the approval of a domain change. Approve or cancel the domain change first (Publishing › Domain); the site is not frozen meanwhile, and an accepted transfer continues by itself afterwards.';


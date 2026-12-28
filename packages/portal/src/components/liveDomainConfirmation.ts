/**
 * After cutover the site's publication serves its live custom domain, so the
 * deploy routes refuse a production deploy without confirm_live_domains.
 * The Publish controls send it only after a confirmation that names the
 * live domains.
 */

import { confirmInPage } from '../lib/confirm-dialog';
import { publicationConfirmation } from './publishConfirmation';
import { ENGLISH, type CoreT } from './publishing-text';

export interface PublicationTargetsView {
  production: boolean;
  live_domains: string[];
  targets: string[];
}

export const LIVE_DOMAIN_CONFIRMATION_CODE = 'live_domain_confirmation_required';

/**
 * POST a deploy. When the server reports live domains this confirmation did
 * not name (the site went live after the page loaded), ask again with them:
 * with `confirmLive`, or else the portal's own question in the language of `t`.
 */
export async function postDeploy(siteId: string, body: Record<string, unknown>,
  confirmLive?: ((targets: PublicationTargetsView) => boolean | Promise<boolean>) | null, t: CoreT = ENGLISH): Promise<{ res: Response; data: any; cancelled?: true }> {
  confirmLive ??= targets => confirmInPage(publicationConfirmation(targets, t));
  const send = (payload: Record<string, unknown>) => fetch(`/api/sites/${siteId}/deploy`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  let res = await send(body);
  let data = await res.json();
  if (!res.ok && data?.code === LIVE_DOMAIN_CONFIRMATION_CODE && Array.isArray(data.live_domains)) {
    if (!await confirmLive({ production: true, live_domains: data.live_domains, targets: Array.isArray(data.targets) ? data.targets : data.live_domains })) return { res, data, cancelled: true };
    res = await send({ ...body, confirm_live_domains: true });
    data = await res.json();
  }
  return { res, data };
}

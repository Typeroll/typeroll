import { validateDirectReceipt, type DirectReceipt } from './direct-upload.mjs';
import { findPublicationDeployment, type ProviderClient } from '../publishing/providers.mjs';

/**
 * Finalize the official asset manifest; the coordinator never receives the site binary.
 * `recover` searches for a deployment of this exact commit and branch before
 * creating one. It defaults to true; a caller passes false only when no earlier
 * attempt for this publication can have reached the POST.
 */
export async function finalizeDirectUpload(client: ProviderClient, target: { account: string; project: string; branch: string; commit: string }, receipt: DirectReceipt, options: { recover?: boolean } = {}) {
  validateDirectReceipt(receipt);
  const root = `/accounts/${target.account}/pages/projects/${target.project}`;
  if (options.recover !== false) {
    const existing = await findPublicationDeployment(client, root, { ...target, ignoreSkipped: true });
    if (existing) return existing;
  }
  const body = new FormData();
  body.set('manifest', JSON.stringify(receipt.manifest)); body.set('branch', target.branch);
  body.set('commit_hash', target.commit); body.set('commit_dirty', 'false');
  for (const [name, value] of Object.entries(receipt.controls)) body.set(name, new File([new Uint8Array(Buffer.from(value, 'base64'))], name));
  return client(`${root}/deployments`, { method: 'POST', body });
}

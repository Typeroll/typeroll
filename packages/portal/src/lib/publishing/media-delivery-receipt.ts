import { createHash, randomUUID } from 'node:crypto';
import { getStore } from '../datastore';
/** Receipts expire on publication, never through a background monitor. */
export const MEDIA_DELIVERY_RECEIPT_TTL_MS = 24 * 60 * 60_000;
export interface VerifiedMediaCheck { url: string; sha256: string; verified_at: number }
export interface MediaDeliveryReceipt { format: 1; context: string; checks: VerifiedMediaCheck[] }
const prefixId = (prefix: string) => createHash('sha256').update(prefix).digest('hex');
export const mediaDeliveryReceiptPath = (org: string, prefix: string) => `organizations/${org}/media_delivery_receipts/${prefixId(prefix)}`;
/**
 * Progress of one fresh check, such as a domain preparation, which must prove
 * every file itself and so never reads or writes the live receipt above. Only
 * that preparation resumes from it; it is removed when the check finishes.
 */
export const mediaFreshCheckPath = (org: string, prefix: string, preparation: string) =>
  `organizations/${org}/media_delivery_fresh_checks/${createHash('sha256').update(`${prefix}\0${preparation}`).digest('hex')}`;
/**
 * Removing published media changes what a media host serves. Each removal
 * writes a new generation for the Site's media prefix, and the generation is
 * part of a receipt's context, so a receipt written before (or during) a
 * removal never vouches for files after it.
 */
export interface MediaRemovalGeneration { generation: string; removed_at: number }
export const mediaRemovalGenerationPath = (org: string, prefix: string) => `organizations/${org}/media_delivery_removals/${prefixId(prefix)}`;
export async function invalidateMediaDeliveryReceipts(org: string, prefix: string) {
  await getStore().setDoc(mediaRemovalGenerationPath(org, prefix), { generation: randomUUID(), removed_at: Date.now() } satisfies MediaRemovalGeneration);
}
export function reusableMediaChecks(receipt: MediaDeliveryReceipt | null | undefined, context: string, now = Date.now()) {
  const checks = new Map<string, VerifiedMediaCheck>();
  if (receipt?.format !== 1 || receipt.context !== context || !Array.isArray(receipt.checks) || receipt.checks.length > 40000) return checks;
  for (const check of receipt.checks) if (typeof check.url === 'string' && /^[a-f0-9]{64}$/.test(check.sha256) &&
      Number.isFinite(check.verified_at) && check.verified_at <= now && now - check.verified_at < MEDIA_DELIVERY_RECEIPT_TTL_MS)
    checks.set(`${check.url}\0${check.sha256}`, check);
  return checks;
}

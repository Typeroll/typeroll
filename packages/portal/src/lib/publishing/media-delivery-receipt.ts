import { createHash } from 'node:crypto';
/** Receipts expire on publication, never through a background monitor. */
export const MEDIA_DELIVERY_RECEIPT_TTL_MS = 24 * 60 * 60_000;
export interface VerifiedMediaCheck { url: string; sha256: string; verified_at: number }
export interface MediaDeliveryReceipt { format: 1; context: string; checks: VerifiedMediaCheck[] }
export const mediaDeliveryReceiptPath = (org: string, prefix: string) => `organizations/${org}/media_delivery_receipts/${createHash('sha256').update(prefix).digest('hex')}`;
export function reusableMediaChecks(receipt: MediaDeliveryReceipt | null | undefined, context: string, now = Date.now()) {
  const checks = new Map<string, VerifiedMediaCheck>();
  if (receipt?.format !== 1 || receipt.context !== context || !Array.isArray(receipt.checks) || receipt.checks.length > 40000) return checks;
  for (const check of receipt.checks) if (typeof check.url === 'string' && /^[a-f0-9]{64}$/.test(check.sha256) &&
      Number.isFinite(check.verified_at) && check.verified_at <= now && now - check.verified_at < MEDIA_DELIVERY_RECEIPT_TTL_MS)
    checks.set(`${check.url}\0${check.sha256}`, check);
  return checks;
}

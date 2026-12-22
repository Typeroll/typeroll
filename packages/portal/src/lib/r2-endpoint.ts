// S3 endpoint of an R2 bucket. Buckets created in the EU jurisdiction are only
// reachable through the `<account>.eu.` endpoint. Typeroll's own platform
// buckets that live in the EU are listed in R2_EU_BUCKETS (comma separated),
// so a pre-existing default-jurisdiction bucket keeps working until it is
// moved.

import { isLocalE2EMode, isLoopbackUrl } from './local-e2e';

export function r2Endpoint(accountId: string, bucket?: string, env: Record<string, string | undefined> = process.env): string {
  // The local browser suite serves storage itself, so no spec reaches Cloudflare. Impossible on a deployed Worker (local-e2e.ts).
  if (env.R2_LOCAL_ENDPOINT && isLoopbackUrl(env.R2_LOCAL_ENDPOINT) && isLocalE2EMode(env)) return env.R2_LOCAL_ENDPOINT;
  const eu = !!bucket && (env.R2_EU_BUCKETS ?? '').split(',').map(name => name.trim()).filter(Boolean).includes(bucket);
  return `https://${accountId}.${eu ? 'eu.' : ''}r2.cloudflarestorage.com`;
}

import type { APIRoute } from 'astro';
import { releaseManifest } from '../../lib/release';
import { siteTransferHookSigningPublicKey } from '../../lib/site-transfer/hook-signature';

/**
 * The release this Worker serves, and the public half of its site transfer
 * hook signing key (null without one, "invalid" for a key it cannot use), so a
 * deployment can check its hook service lists that key before traffic moves.
 */
export const GET: APIRoute = async () => {
  const signingKey = await siteTransferHookSigningPublicKey().catch(() => 'invalid' as const);
  return new Response(JSON.stringify({ ...releaseManifest(), site_transfer_hook_signing_key: signingKey }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
};

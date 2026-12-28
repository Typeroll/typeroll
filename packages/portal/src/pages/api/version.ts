import { fallBack } from '../../lib/runtime/error-log';
import type { APIRoute } from 'astro';
import { releaseManifest } from '../../lib/release';
import { siteTransferHookSigningPublicKey } from '../../lib/site-transfer/hook-signature';
import { signInMode } from '../../lib/identity/portal-auth';
import { mobileAppDiscovery } from '../../lib/mobile-app';

/**
 * The release this Worker serves, and the public half of its site transfer
 * hook signing key (null without one, "invalid" for a key it cannot use), so a
 * deployment can check its hook service lists that key before traffic moves.
 *
 * `sign_in` says how people sign in, as the sign-in page shows it, so a test
 * harness can choose the flow: `provider_only` (lib/identity/provider-only.ts)
 * with the OpenID Connect provider's id and name, `unavailable` for an access
 * provider without sign-in through it, otherwise `standard`.
 *
 * `mobile_app` is what the Typeroll app needs to sign in here (lib/mobile-app.ts):
 * its client id, callback, scope, the addresses to authorize, exchange and
 * revoke, the names of the device parameters and, when known, where a person
 * deletes their account. Null when this deployment cannot sign the app in.
 */
export const GET: APIRoute = async ({ request }) => {
  const signingKey = await siteTransferHookSigningPublicKey().catch(fallBack('version/GET/siteTransferHookSigningPublicKey', 'invalid' as const));
  const mode = signInMode();
  const signIn = mode.kind === 'provider_only'
    ? { mode: 'provider_only', provider_id: mode.providerId, provider_name: mode.name }
    : { mode: mode.kind === 'misconfigured' ? 'unavailable' : 'standard', provider_id: null, provider_name: null };
  const mobileApp = mobileAppDiscovery(request, signIn.mode as 'standard' | 'provider_only' | 'unavailable');
  return new Response(JSON.stringify({ ...releaseManifest(), site_transfer_hook_signing_key: signingKey, sign_in: signIn, mobile_app: mobileApp }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
};

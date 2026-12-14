// Extension scopes that reach what a site capability guards (form
// submissions and questionnaire answers need `forms`, deployments need
// `publish`). Under built-in access an installation's permission follows its
// scopes and site administrators hold every capability, so nothing changes.
// While an external access provider decides access, the person who grants an
// installation its scopes must hold the capability each of them needs, and the
// installation keeps the capabilities that person held (ExtensionInstallation
// .capabilities), as an organization or site key does (lib/access-provider).
// apiSiteAuthority intersects them with what the installation's permission
// gives. Installations granted before a provider was bound keep what they had.

import { SITE_CAPABILITIES, type ExtensionScope, type SiteCapability } from '@typeroll/shared';

const SCOPE_CAPABILITY: Partial<Record<ExtensionScope, SiteCapability>> = {
  'submissions:read': 'forms',
  'forms:intake:read': 'forms',
  'deploy:request': 'publish',
};

/** The site capability a scope needs from the person granting it, or null. */
export function extensionScopeCapability(scope: ExtensionScope): SiteCapability | null {
  return SCOPE_CAPABILITY[scope] ?? null;
}

/**
 * Check a grant of `scopes` by someone holding `granter` (null under built-in
 * access). Returns the capabilities to store on the installation (null under
 * built-in access), or the first scope the granter cannot give.
 */
export function grantedInstallationCapabilities(scopes: readonly ExtensionScope[], granter: Iterable<SiteCapability> | null | undefined):
  { ok: true; capabilities: SiteCapability[] | null } | { ok: false; scope: ExtensionScope; capability: SiteCapability; message: string } {
  if (!granter) return { ok: true, capabilities: null };
  const held = new Set(granter);
  for (const scope of scopes) {
    const capability = extensionScopeCapability(scope);
    if (capability && !held.has(capability)) {
      return {
        ok: false, scope, capability,
        message: `Granting ${scope} needs the ${capability} capability on the site, which you do not hold. Leave the scope out, or ask someone who holds ${capability} to grant it.`,
      };
    }
  }
  return { ok: true, capabilities: SITE_CAPABILITIES.filter(capability => held.has(capability)) };
}

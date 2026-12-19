// Which parts of a site a site member reaches at all, checked centrally in
// the site guards (requireSiteAccess, loadSiteContext and the API key guard)
// so no route can open them by forgetting a check.
//
// Most routes already refuse a site member through the permission ladder
// (admin) or owner checks (is_owner). These rules add the surfaces a site
// member's role WOULD reach but v1 keeps closed, and the capability-gated
// ones:
//
//   - closed: the built-in AI assistant and workflows (they spend the
//     organization's AI key), apps and Extensions, integrations, email
//     delivery, keys, sharing, the organization collection, packages,
//     migration, export, deletion, lifecycle, promotion and the access group;
//   - `forms`: form submissions and intake responses (personal data);
//   - `dns`: the DNS records of the site's zone.
//
// Paths are matched after `/sites/{siteId}`; site ids, form ids and branch
// names are customer-chosen words, so rules are anchored there.
//
// Astro routes on the fully decoded path with duplicate slashes collapsed, so
// the rules see the path the same way (`/sites/x/%63hat` is the chat route).
// Matching is deliberately broader than routing: an encoded slash counts as a
// slash and letters are matched without regard to case. A path that cannot be
// decoded is refused.

import type { SiteCapability } from '@typeroll/shared';

type Rule = { path: RegExp; capability?: SiteCapability };

const CLOSED = (path: RegExp): Rule => ({ path });

const API_RULES: Rule[] = [
  CLOSED(/^\/(?:workflows|chat|ai-scripts|apps|extensions|integrations|api-keys|shares|collection|packages|clipboard\/import|delivery)(?:\/|$)/i),
  CLOSED(/^\/(?:export|deletion|lifecycle|promote|access-group|content-access|migration-urls|migration-report|migration-preflight|owner-review|embed-settings|form-spam-protection|form-submission-retention)(?:\/|$)/i),
  CLOSED(/^\/members\/audit$/i),
  // Releasing a domain needs the owning organization, like the lifecycle.
  CLOSED(/^\/publishing\/domains\/release(?:\/|$)/i),
  { path: /^\/forms\/[^/]+\/(?:submissions|intake-responses)(?:\/|$)/i, capability: 'forms' },
  // DNS records of the site's zone (lib/publishing/site-dns). Enabling DNS
  // and protection rules stay with the organization: the routes refuse a
  // site member there themselves.
  { path: /^\/dns(?:\/|$)/i, capability: 'dns' },
];

const PAGE_RULES: Rule[] = [
  CLOSED(/^\/(?:ai|workflows|extensions|collection|packages|migration)(?:\/|$|\.)/i),
  CLOSED(/^\/settings\/(?:apps|extensions|integrations|api-keys|sharing|email|owner-review|handover)$/i),
  { path: /^\/settings\/dns(?:\/|$)/i, capability: 'dns' },
];

const SITE_PATH = /^\/(?:api\/(?:v1\/)?)?(?:app\/)?sites\/[^/]+(\/.*)?$/i;

// Astro gives up after this many rounds and answers 400; so do we.
const MAX_DECODE_ROUNDS = 10;

/**
 * The path as the router sees it, or null when it cannot be decoded or holds
 * a dot segment: decoded
 * until it stops changing (as Astro does), encoded slashes as slashes,
 * duplicate and trailing slashes collapsed.
 */
export function routedPath(pathname: string): string | null {
  let current = pathname;
  for (let round = 0; ; round++) {
    let decoded: string;
    try {
      decoded = decodeURI(current);
    } catch {
      return null;
    }
    decoded = decoded.replace(/%2f/gi, '/');
    if (decoded === current) break;
    if (round >= MAX_DECODE_ROUNDS) return null;
    current = decoded;
  }
  const path = current.replace(/\/{2,}/g, '/').replace(/(.)\/+$/, '$1');
  // A decoded dot segment is never a real portal path; refuse rather than
  // guess how a later layer resolves it.
  return path.split('/').some(segment => segment === '.' || segment === '..') ? null : path;
}

export type SurfaceDecision = { allowed: true } | { allowed: false; capability?: SiteCapability };

/**
 * Whether a site member with `capabilities` may use the site route at
 * `pathname` (a portal page, a session API route or a v1 route).
 */
export function siteMemberSurface(pathname: string, capabilities: readonly SiteCapability[]): SurfaceDecision {
  const path = routedPath(pathname);
  if (path === null) return { allowed: false };
  const match = SITE_PATH.exec(path);
  if (!match) return { allowed: true };
  const rest = match[1] ?? '';
  const rules = /^\/app\//i.test(path) ? PAGE_RULES : API_RULES;
  for (const rule of rules) {
    if (!rule.path.test(rest)) continue;
    if (rule.capability && capabilities.includes(rule.capability)) return { allowed: true };
    return { allowed: false, ...(rule.capability ? { capability: rule.capability } : {}) };
  }
  return { allowed: true };
}

export type CapabilityRefusal = { error: string; code: 'capability_required'; capability: SiteCapability; details: { capability: SiteCapability } };

/**
 * The one refusal body for a missing capability, in the portal, the public
 * API and MCP alike. The capability is named at the top level and in
 * `details`, where the public API puts extra fields.
 */
export function capabilityRefusal(capability: SiteCapability): CapabilityRefusal {
  return { error: `This needs the ${capability} capability on the site`, code: 'capability_required', capability, details: { capability } };
}

export function siteMemberSurfaceRefusal(decision: Extract<SurfaceDecision, { allowed: false }>): CapabilityRefusal | { error: string; code: 'site_member_not_allowed' } {
  return decision.capability
    ? capabilityRefusal(decision.capability)
    : { error: 'This part of the site is not available to site members.', code: 'site_member_not_allowed' };
}

// What a person without an organization may open when they are a site member
// of at least one site: the dashboard (their sites), those sites, and their
// own AI connections. Each site page still resolves the membership itself.
const SITE_MEMBER_APP_PATHS = [/^\/app\/?$/, /^\/app\/sites\/(?!new(?:\/|$))[^/]+(?:\/.*)?$/, /^\/app\/settings\/(?:ai-connections|account)\/?$/];

/** Whether an organization-less site member may open this portal page path. */
export function isSiteMemberAppPath(pathname: string): boolean {
  const path = routedPath(pathname);
  return path !== null && SITE_MEMBER_APP_PATHS.some(rule => rule.test(path));
}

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
//     migration, export, deletion, lifecycle and promotion;
//   - `forms`: form submissions and intake responses (personal data).
//
// Paths are matched after `/sites/{siteId}`; site ids, form ids and branch
// names are customer-chosen words, so rules are anchored there.

import type { SiteCapability } from '@typeroll/shared';

type Rule = { path: RegExp; capability?: SiteCapability };

const CLOSED = (path: RegExp): Rule => ({ path });

const API_RULES: Rule[] = [
  CLOSED(/^\/(?:workflows|chat|ai-scripts|apps|extensions|integrations|api-keys|shares|collection|packages|clipboard\/import|delivery)(?:\/|$)/),
  CLOSED(/^\/(?:export|deletion|lifecycle|promote|migration-urls|migration-report|migration-preflight|owner-review|embed-settings|form-spam-protection|form-submission-retention)(?:\/|$)/),
  CLOSED(/^\/members\/audit$/),
  { path: /^\/forms\/[^/]+\/(?:submissions|intake-responses)(?:\/|$)/, capability: 'forms' },
];

const PAGE_RULES: Rule[] = [
  CLOSED(/^\/(?:ai|workflows|extensions|collection|packages|migration)(?:\/|$|\.)/),
  CLOSED(/^\/settings\/(?:apps|extensions|integrations|api-keys|sharing|email|owner-review|handover)$/),
];

const SITE_PATH = /^\/(?:api\/(?:v1\/)?)?(?:app\/)?sites\/[^/]+(\/.*)?$/;

export type SurfaceDecision = { allowed: true } | { allowed: false; capability?: SiteCapability };

/**
 * Whether a site member with `capabilities` may use the site route at
 * `pathname` (a portal page, a session API route or a v1 route).
 */
export function siteMemberSurface(pathname: string, capabilities: readonly SiteCapability[]): SurfaceDecision {
  const match = SITE_PATH.exec(pathname.replace(/\/$/, ''));
  if (!match) return { allowed: true };
  const rest = match[1] ?? '';
  const rules = pathname.startsWith('/app/') ? PAGE_RULES : API_RULES;
  for (const rule of rules) {
    if (!rule.path.test(rest)) continue;
    if (rule.capability && capabilities.includes(rule.capability)) return { allowed: true };
    return { allowed: false, ...(rule.capability ? { capability: rule.capability } : {}) };
  }
  return { allowed: true };
}

export function siteMemberSurfaceRefusal(decision: Extract<SurfaceDecision, { allowed: false }>): { error: string; code: string; capability?: SiteCapability } {
  return decision.capability
    ? { error: `This needs the ${decision.capability} capability on the site`, code: 'capability_required', capability: decision.capability }
    : { error: 'This part of the site is not available to site members.', code: 'site_member_not_allowed' };
}

// What a person without an organization may open when they are a site member
// of at least one site: the dashboard (their sites), those sites, and their
// own AI connections. Each site page still resolves the membership itself.
const SITE_MEMBER_APP_PATHS = [/^\/app\/?$/, /^\/app\/sites\/(?!new(?:\/|$))[^/]+(?:\/.*)?$/, /^\/app\/settings\/ai-connections\/?$/];

/** Whether an organization-less site member may open this portal page path. */
export function isSiteMemberAppPath(pathname: string): boolean {
  return SITE_MEMBER_APP_PATHS.some(path => path.test(pathname));
}

// With an external access provider, Core's own management of people is
// switched off: organization members and roles, organization invitations,
// creating Organizations, Site shares, site members and site invitations.
// Those records no longer decide anything, so reading or changing them here
// would mislead. Their API routes (and MCP, which calls them) answer 409
// `access_managed_externally`; their pages show where people are managed
// instead. The functions that write them refuse as well, whoever calls them.

import { ACCESS_MANAGED_EXTERNALLY } from './errors';
import { accessDecisions, accessProviderDescription } from './index';

/** API routes of Core's own people management. */
const MEMBERSHIP_API_PATHS: RegExp[] = [
  /^\/api\/orgs\/create\/?$/,
  /^\/api\/orgs\/invite(?:\/.*)?$/,
  /^\/api\/orgs\/[^/]+\/(?:members|site-members)(?:\/.*)?$/,
  /^\/api\/site-invites(?:\/.*)?$/,
  /^\/api\/sites\/[^/]+\/(?:members|shares)(?:\/.*)?$/,
  /^\/api\/v1\/organization\/(?:invites|members|site-members)(?:\/.*)?$/,
  /^\/api\/v1\/sites\/[^/]+\/(?:members|shares)(?:\/.*)?$/,
];

/** Pages of Core's own people management. */
const MEMBERSHIP_PAGE_PATHS: RegExp[] = [
  /^\/onboarding\/?$/,
  /^\/join\/(?:organization|site)\/?$/,
  /^\/app\/settings\/(?:members|people)\/?$/,
  /^\/app\/sites\/[^/]+\/settings\/people\/?$/,
];

export const ACCESS_MANAGED_MESSAGE = 'Members, invitations and roles are managed outside Typeroll on this deployment.';

export class AccessManagedExternally extends Error {
  readonly status = 409;
  readonly code = ACCESS_MANAGED_EXTERNALLY;
  constructor() {
    super(ACCESS_MANAGED_MESSAGE);
    this.name = 'AccessManagedExternally';
  }
}

/** Refuse a write to Core's own members, invitations, shares or site members while a provider decides access. */
export function assertCoreManagesMembership(): void {
  if (!accessDecisions().managesMembership) throw new AccessManagedExternally();
}

/** The refusal for a request to Core's own people management, or null when Core manages people or the path is not one. */
export async function membershipManagedResponse(url: URL): Promise<Response | null> {
  if (accessDecisions().managesMembership) return null;
  const api = MEMBERSHIP_API_PATHS.some(path => path.test(url.pathname));
  const page = !api && MEMBERSHIP_PAGE_PATHS.some(path => path.test(url.pathname));
  if (!api && !page) return null;
  return managedResponse(url, api);
}

export async function managedResponse(url: URL, api = url.pathname.startsWith('/api/')): Promise<Response> {
  const provider = await accessProviderDescription();
  // Checked once where the description is read (externalAccessDescription): `https:` or null.
  const manageUrl = provider?.manage_url ?? null;
  const message = provider?.name ? `Members, invitations and roles are managed in ${provider.name}.` : ACCESS_MANAGED_MESSAGE;
  const headers = { 'Cache-Control': 'no-store' };
  if (api) {
    return new Response(JSON.stringify({ error: message, code: ACCESS_MANAGED_EXTERNALLY, ...(manageUrl ? { manage_url: manageUrl } : {}) }), {
      status: 409, headers: { ...headers, 'Content-Type': 'application/json' },
    });
  }
  const link = manageUrl ? `<p><a href="${escapeHtml(manageUrl)}">Open ${escapeHtml(provider?.name ?? 'account management')}</a></p>` : '';
  const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Managed elsewhere</title>`
    + `<main style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>Managed elsewhere</h1><p>${escapeHtml(message)}</p>${link}<p><a href="/app">Back to Typeroll</a></p></main></html>`;
  return new Response(body, { status: 409, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

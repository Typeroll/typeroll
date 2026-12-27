// With an external access provider, Core's own management of people is
// switched off: organization members and roles, organization invitations,
// creating Organizations, Site shares, site members and site invitations.
// Those records no longer decide anything, so reading or changing them here
// would mislead. Their API routes (and MCP, which calls them) answer 409
// `access_managed_externally`; their pages (onboarding, the invitation pages,
// Members, Site access and a Site's People) render in the portal and show
// where people are managed instead. The functions that write them refuse as
// well, whoever calls them; a page that still calls one gets managedResponse.
// Where the provider takes invitations from Core, an owner invites people on
// those pages through other routes (./invitations.ts), which keep no records.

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
  // The Typeroll app's own routes for the same (lib/mobile-account.ts).
  /^\/api\/v1\/account\/(?:organizations|organization-invitations|site-invitations)\/?$/,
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

/** The refusal for an API request to Core's own people management, or null when Core manages people or the path is not one. */
export async function membershipManagedResponse(url: URL): Promise<Response | null> {
  if (accessDecisions().managesMembership) return null;
  return MEMBERSHIP_API_PATHS.some(path => path.test(url.pathname)) ? managedResponse(url, true) : null;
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
  const link = manageUrl ? `<a class="primary" href="${escapeHtml(manageUrl)}">Open ${escapeHtml(provider?.name ?? 'account management')}</a>` : '';
  const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Managed elsewhere — Typeroll</title><style>${PAGE_CSS}</style>`
    + `<header><a href="/" aria-label="Typeroll"><img src="/brand/typeroll-main.svg" alt="Typeroll" height="26"></a></header>`
    + `<main><h1>Managed elsewhere</h1><p>${escapeHtml(message)}</p><p class="actions">${link}<a href="/app">Back to Typeroll</a></p></main></html>`;
  return new Response(body, { status: 409, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
}

/** The look of the portal's public pages (MarketingLayout) for a response made outside Astro. */
const PAGE_CSS = '*{box-sizing:border-box;margin:0}body{font:16px/1.5 -apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Roboto,sans-serif;color:#1c1917;background:#fafaf9}'
  + 'header{max-width:1280px;margin:0 auto;padding:1rem 1.5rem}header img{display:block;height:26px}'
  + 'main{max-width:672px;margin:4rem auto;padding:1.5rem;background:#fff;border:1px solid #e7e5e4;border-radius:.75rem}@media(max-width:720px){main{margin:2rem 1.5rem}}'
  + 'h1{font-size:1.5rem;line-height:1.2;margin-bottom:1rem}a{color:#0f172a}.actions{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;margin-top:1rem}'
  + '.primary{padding:.5rem 1rem;border-radius:.5rem;background:#0f172a;color:#fff;text-decoration:none}';

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

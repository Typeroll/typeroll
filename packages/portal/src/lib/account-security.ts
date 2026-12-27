// A person's own sign-in: their name, ways in and the browsers they are signed
// in on. Never shows a session token: a session is named by its id, and ended
// here on the server.
//
// With provider-only sign-in (lib/identity/provider-only.ts) the name, address
// and password belong to the provider; the sessions here are still Typeroll's.

import type { AstroCookies } from 'astro';
import { paths, type Member, type SiteMember } from '@typeroll/shared';
import { currentAccountSessionId, type Session } from './auth';
import { getStore } from './datastore';
import { getPortalAuth, signInMode } from './identity/portal-auth';
import { indexedOrganizationIds } from './organization-session';

export const MAX_DISPLAY_NAME = 80;

export interface AccountSessionView { id: string; client: string; signed_in_at: string; last_active_at: string; current: boolean }
export interface AccountSecurity {
  /** Whether the person has a Typeroll password they can change here. */
  password: boolean;
  /** Providers they sign in with, by id (`github`, the OpenID Connect provider). */
  providers: string[];
  sessions: AccountSessionView[];
}

type Row = { id: string; token: string; userAgent?: string | null; createdAt: Date | string; updatedAt: Date | string; expiresAt: Date | string };

/** "Safari on iPhone": enough to recognize a device, from the browser's own description. */
export function describeClient(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  const browser = /Edg(?:e|A|iOS)?\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : null;
  return browser && device ? `${browser} on ${device}` : browser ?? device ?? 'Unknown browser';
}

const iso = (value: Date | string) => new Date(value).toISOString();

async function liveSessions(userId: string): Promise<Row[]> {
  const auth = getPortalAuth();
  if (!auth) return [];
  const rows = await (await auth.$context).internalAdapter.listSessions(userId) as unknown as Row[];
  return rows.filter(row => new Date(row.expiresAt).getTime() > Date.now());
}

export async function accountSecurity(cookies: AstroCookies, session: Session): Promise<AccountSecurity> {
  const auth = getPortalAuth();
  if (!auth || session.authSource !== 'account') return { password: false, providers: [], sessions: [] };
  const [accounts, rows, current] = await Promise.all([
    (await auth.$context).internalAdapter.findAccounts(session.userId), liveSessions(session.userId), currentAccountSessionId(cookies),
  ]);
  return {
    password: accounts.some(account => account.providerId === 'credential'),
    providers: [...new Set(accounts.map(account => account.providerId).filter(id => id !== 'credential'))],
    sessions: rows.map(row => sessionView(row, current ?? null))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.last_active_at.localeCompare(a.last_active_at)),
  };
}

/** End one other session, or every other one. The current one ends with Sign out. Returns how many ended. */
export async function endAccountSessions(cookies: AstroCookies, session: Session, which: { id: string } | 'others'): Promise<number> {
  const auth = getPortalAuth();
  const current = await currentAccountSessionId(cookies);
  if (!auth || !current) return 0;
  const { internalAdapter } = await auth.$context;
  const ending = (await liveSessions(session.userId)).filter(row => row.id !== current && (which === 'others' || row.id === which.id));
  for (const row of ending) await internalAdapter.deleteSession(row.token);
  return ending.length;
}

const sessionView = (row: Row, current: string | null): AccountSessionView => ({ id: row.id, client: describeClient(row.userAgent), signed_in_at: iso(row.createdAt), last_active_at: iso(row.updatedAt), current: row.id === current });

/** The person's browser sessions, for a caller that is none of them (a device of the Typeroll app). */
export async function listBrowserSessions(userId: string): Promise<AccountSessionView[]> {
  return (await liveSessions(userId)).map(row => sessionView(row, null)).sort((a, b) => b.last_active_at.localeCompare(a.last_active_at));
}

/** End one browser session of the person by its id. False when they have no such session. */
export async function endBrowserSession(userId: string, sessionId: string): Promise<boolean> {
  const auth = getPortalAuth();
  if (!auth) return false;
  const row = (await liveSessions(userId)).find(candidate => candidate.id === sessionId);
  if (!row) return false;
  await (await auth.$context).internalAdapter.deleteSession(row.token);
  return true;
}

/** Whether the person's name is theirs to change here (a provider's is changed at the provider). */
export const nameManagedHere = (): boolean => signInMode().kind === 'standard';

/** A name as it is stored, or null when it cannot be one. */
export function displayName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return name && name.length <= MAX_DISPLAY_NAME && !/[\x00-\x1f\x7f<>]/.test(name) ? name : null;
}

/** Change the person's name, also where organizations and sites show it. */
export async function changeDisplayName(session: Pick<Session, 'userId'>, name: string): Promise<void> {
  const auth = getPortalAuth();
  if (!auth) return;
  await (await auth.$context).internalAdapter.updateUser(session.userId, { name });
  const store = getStore();
  const sites = await store.listDocs<{ owner_org_id?: string; site_id?: string }>(paths.userSiteMemberships(session.userId));
  // The member documents only show the name: one that changed meanwhile keeps what it has.
  await Promise.all([
    ...(await indexedOrganizationIds(session.userId)).map(orgId => store.compareAndUpdateDoc<Member>(`${paths.members(orgId)}/${session.userId}`, member => !!member.role, { display_name: name })),
    ...sites.filter(entry => entry.owner_org_id && entry.site_id).map(entry => store.compareAndUpdateDoc<SiteMember>(paths.siteMember(entry.owner_org_id!, entry.site_id!, session.userId), member => !!member.role, { display_name: name })),
  ].map(write => write.catch(error => { console.error('[account] a member record kept the earlier name:', error instanceof Error ? error.name : 'unknown error'); })));
}

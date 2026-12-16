import { readFileSync } from 'node:fs';
import type { APIRequestContext, Cookie, Page } from '@playwright/test';
import { detectSignInFlow, signInThroughProvider } from '../../../../../scripts/lib/e2e-sign-in.mjs';

export type CorePersona = 'owner' | 'editor' | 'viewer' | 'outsider' | 'pending' | 'site_editor' | 'site_guest';

const CREDENTIAL_KEYS: Record<CorePersona, { email: string; password: string }> = {
  owner: { email: 'TYPEROLL_E2E_OWNER_EMAIL', password: 'TYPEROLL_E2E_OWNER_PASSWORD' },
  editor: { email: 'TYPEROLL_E2E_EDITOR_EMAIL', password: 'TYPEROLL_E2E_EDITOR_PASSWORD' },
  viewer: { email: 'TYPEROLL_E2E_VIEWER_EMAIL', password: 'TYPEROLL_E2E_VIEWER_PASSWORD' },
  outsider: { email: 'TYPEROLL_E2E_OUTSIDER_EMAIL', password: 'TYPEROLL_E2E_OUTSIDER_PASSWORD' },
  pending: { email: 'TYPEROLL_E2E_PENDING_EMAIL', password: 'TYPEROLL_E2E_PENDING_PASSWORD' },
  // Local only until their remote accounts have credentials (config/e2e-personas.json).
  site_editor: { email: 'TYPEROLL_E2E_SITE_EDITOR_EMAIL', password: 'TYPEROLL_E2E_SITE_EDITOR_PASSWORD' },
  site_guest: { email: 'TYPEROLL_E2E_SITE_GUEST_EMAIL', password: 'TYPEROLL_E2E_SITE_GUEST_PASSWORD' },
};

function required(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is required for remote E2E authentication`);
  return value;
}

/** The fixture organization of each persona, from the shared persona manifest. */
function personaOrganization(persona: CorePersona): string | null {
  const manifest = JSON.parse(readFileSync(new URL('../../../../../config/e2e-personas.json', import.meta.url), 'utf8')) as {
    personas: Array<{ id: string; org_id: string | null }>;
  };
  return manifest.personas.find(({ id }) => id === persona)?.org_id ?? null;
}

export function personaCredentials(persona: CorePersona) {
  const keys = CREDENTIAL_KEYS[persona];
  return { email: required(keys.email), password: required(keys.password) };
}

let remoteFlow: Promise<'password' | 'provider'> | null = null;

/**
 * How the remote target signs people in: with a password, or only through its OpenID Connect provider where an
 * external access provider decides access (provider-only sign-in). TYPEROLL_E2E_SIGN_IN=password|provider names
 * it; otherwise the target's public /api/version answer decides (scripts/lib/e2e-sign-in.mjs). Asked once.
 */
export function remoteSignInFlow(request: APIRequestContext): Promise<'password' | 'provider'> {
  const portalOrigin = process.env.TYPEROLL_E2E_PORTAL_URL ?? 'http://127.0.0.1:4322';
  remoteFlow ??= detectSignInFlow(request, portalOrigin, process.env).catch(error => { remoteFlow = null; throw error; });
  return remoteFlow;
}

export interface AuthenticateOptions {
  /** false creates the same persona with an unconfirmed email address
   *  ("Check your email" state). Local E2E sessions only. */
  emailVerified?: boolean;
  /**
   * Remote targets: open this Organization when the persona works in it, otherwise the persona's own fixture
   * Organization. Where an external access provider decides access there are no Site shares: a persona that
   * reaches a Site through a share elsewhere is a member of the Site's Organization there.
   */
  organization?: string;
}

/**
 * Provider sign-in sessions of this run, per persona: the portal's cookies and the account they belong to. A
 * provider may limit sign-ins per address, and a run signs the same personas in from one machine many times, so
 * each persona signs in there once and later tests reuse its session while the portal still accepts it.
 */
const providerSessions = new Map<CorePersona, { cookies: Cookie[]; userId: string }>();

async function reuseProviderSession(page: Page, persona: CorePersona, portalOrigin: string): Promise<boolean> {
  const saved = providerSessions.get(persona);
  if (!saved) return false;
  await page.context().clearCookies();
  await page.context().addCookies(saved.cookies);
  const response = await page.request.get(`${portalOrigin}/api/auth/get-session`, { maxRedirects: 0 }).catch(() => null);
  const session = response?.status() === 200 ? await response.json().catch(() => null) : null;
  if (session?.user?.id === saved.userId) return true;
  // Signed out, expired or ended by the provider: sign in again.
  providerSessions.delete(persona);
  await page.context().clearCookies();
  return false;
}

export async function authenticatePersona(page: Page, persona: CorePersona, { emailVerified = true, organization }: AuthenticateOptions = {}): Promise<void> {
  const target = process.env.TYPEROLL_E2E_TARGET ?? 'local';
  const portalOrigin = process.env.TYPEROLL_E2E_PORTAL_URL ?? 'http://127.0.0.1:4322';
  if (target === 'local') {
    const response = await page.request.post('/api/auth/e2e-session', {
      headers: {
        Origin: portalOrigin,
        'x-typeroll-e2e-secret': required('TYPEROLL_E2E_AUTH_SECRET'),
      },
      data: emailVerified ? { persona } : { persona, emailVerified: false },
    });
    if (!response.ok()) throw new Error(`Local E2E session exchange failed with ${response.status()}`);
    return;
  }
  // Remote personas are provisioned with confirmed addresses.
  if (!emailVerified) throw new Error('Unconfirmed-email sessions are only available against the local E2E server');

  if (await remoteSignInFlow(page.request) === 'provider') {
    // Provider-only sign-in: the persona signs in at the provider in this
    // page, with TYPEROLL_E2E_<PERSONA>_PROVIDER_PASSWORD, and comes back
    // signed in to its own account.
    if (!await reuseProviderSession(page, persona, portalOrigin)) {
      const { user_id: userId } = await signInThroughProvider(page, { persona, portalOrigin, env: process.env });
      const portalHost = new URL(portalOrigin).hostname;
      const cookies = (await page.context().cookies()).filter(cookie => portalHost === cookie.domain.replace(/^\./u, '') || portalHost.endsWith(cookie.domain));
      providerSessions.set(persona, { cookies, userId });
    }
  } else {
    // Remote targets sign in with the persona's real password through the
    // portal's account sign-in (Better Auth); the session cookie lands in the
    // page's browser context.
    const { email, password } = personaCredentials(persona);
    const response = await page.request.post('/api/auth/sign-in/email', {
      headers: { Origin: portalOrigin },
      data: { email, password },
    });
    if (!response.ok()) throw new Error(`Remote E2E password sign-in failed with ${response.status()}`);
  }

  // A permanent target may give a persona memberships beyond its fixture
  // organization (an operator's own checks use them). Without a selection the
  // session opens the first organization by name, so select the fixture one.
  const orgId = personaOrganization(persona);
  if (organization && organization !== orgId) {
    const preferred = await page.request.post('/api/orgs/switch', { headers: { Origin: portalOrigin }, data: { orgId: organization } });
    if (preferred.ok()) return;
    // Not a member there (403/404): the persona's own Organization below.
    if (![403, 404].includes(preferred.status())) throw new Error(`Remote E2E organization selection failed with ${preferred.status()}`);
  }
  if (!orgId) return;
  const selected = await page.request.post('/api/orgs/switch', { headers: { Origin: portalOrigin }, data: { orgId } });
  if (!selected.ok()) throw new Error(`Remote E2E organization selection failed with ${selected.status()}`);
}

// What /login does before it shows anything (pages/login.astro).
//
// Imports nothing that imports lib/identity/portal-auth.ts.

import type { SignInMode } from './provider-only';

/** The part of a session /login decides on. */
export interface LoginSession {
  emailVerified: boolean;
  orgId?: string | null;
}

/**
 * Where /login sends a browser that already has a session, or null to show the page. It applies with an
 * `?error=` too: a sign-in that failed here after it had already finished (in another tab, or a provider
 * page reloaded or opened again from history) has nothing to report, so the person continues signed in.
 * `next` must already be a safe return path (safeReturnPath).
 *
 * Accounts without a confirmed email go to "Check your email" (not in provider-only sign-in, where signing
 * in through the provider with that verified address takes the account over instead). Pending sessions (no
 * Organization yet) go to onboarding; full sessions go to the app, or back to the page that asked them to
 * sign in.
 */
export function signedInLoginRedirect(session: LoginSession | null, next: string | null, mode: SignInMode['kind']): string | null {
  if (!session) return null;
  const withNext = (path: string) => `${path}${next ? `?next=${encodeURIComponent(next)}` : ''}`;
  if (!session.emailVerified) return mode === 'standard' ? withNext('/verify-email') : null;
  if (session.orgId) return next ?? '/app';
  return next?.startsWith('/onboarding') || next?.startsWith('/join/') ? next : withNext('/onboarding');
}

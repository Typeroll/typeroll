/**
 * A portal path to return to after signing in, or null. Only application
 * pages on this origin are accepted, so a crafted link cannot send a person
 * to another site after authentication. The GitHub publishing callback is the
 * one API path: a GitHub return that found the Typeroll session ended
 * continues there after sign-in. It completes nothing without the person's own
 * flow in this browser, so a crafted link to it can only show a result.
 */
const GITHUB_PUBLISHING_CALLBACK = '/api/orgs/publishing/github/callback';
/** Where a person deletes their own account (lib/account-deletion.ts); outside /app so anyone signed in can open it. */
const ACCOUNT_DELETION_PAGE = '/account/delete';
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 8192 || !value.startsWith('/') || /[\\\x00-\x1f]/.test(value)) return null;
  try {
    const base = 'https://portal.invalid';
    const url = new URL(value, base);
    if (url.origin !== base || !(url.pathname === '/app' || url.pathname.startsWith('/app/') || url.pathname === '/onboarding' || url.pathname === '/join/site' || url.pathname === '/join/organization'
      || url.pathname === '/mcp/consent' || url.pathname === ACCOUNT_DELETION_PAGE || url.pathname === GITHUB_PUBLISHING_CALLBACK)) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return null; }
}

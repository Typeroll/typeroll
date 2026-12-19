/** The version of the site the portal shows: a cookie the middleware reads (middleware.ts). */
export function rememberVersion(versionId: string): void {
  document.cookie = `typeroll_version=${encodeURIComponent(versionId)}; path=/; max-age=${60 * 60 * 24 * 30}; SameSite=Lax`;
}

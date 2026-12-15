// The editors' line for each malformed link a save reports (`validation_issues`
// from the working-copy commit). Browser-safe: no server imports.

/** One line per finding; an error says that publishing is refused until it is fixed. */
export function savedLinkWarnings(issues: unknown): string[] {
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue: { message?: unknown; severity?: unknown }) => typeof issue?.message === 'string' && issue.message
    ? [issue.severity === 'error' ? `${issue.message} Publishing is refused until this link is fixed.` : issue.message] : []);
}

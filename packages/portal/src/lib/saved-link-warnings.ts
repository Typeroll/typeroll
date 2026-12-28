// The editors' line for each malformed link a save reports (`validation_issues`
// from the working-copy commit). Browser-safe: no server imports.
import { englishPublishing, type PublishingT } from './publishing/publishing-words';

/**
 * One line per finding; an error says that publishing is refused until it is fixed.
 * The finding itself is the server's sentence; what the portal adds follows the reader's translator.
 */
export function savedLinkWarnings(issues: unknown, t: PublishingT = englishPublishing): string[] {
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue: { message?: unknown; severity?: unknown }) => typeof issue?.message === 'string' && issue.message
    ? [issue.severity === 'error' ? `${issue.message} ${t('core.publish.link_refused')}` : issue.message] : []);
}

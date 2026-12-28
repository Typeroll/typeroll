// English for the lifecycle words, shared across areas so a model or page script does not bundle a whole
// catalog. The catalogs hold the same keys in every language; a test keeps this table equal to the English catalog.
export const LIFECYCLE_ENGLISH = {
  "site.shared.lifecycle.forbidden.archive": "You do not have permission to archive this site. An administrator of the organization can.",
  "site.shared.lifecycle.forbidden.restore": "You do not have permission to restore this site. An administrator of the organization can.",
  "site.shared.lifecycle.conflict_error.archive": "The site could not be archived: {error}",
  "site.shared.lifecycle.conflict_error.restore": "The site could not be restored: {error}",
  "site.shared.lifecycle.conflict.archive": "The site could not be archived in its current state. Reload the page to see it.",
  "site.shared.lifecycle.conflict.restore": "The site could not be restored in its current state. Reload the page to see it.",
  "site.shared.lifecycle.session_ended": "Your session has ended. Sign in again and retry.",
  "site.shared.lifecycle.failed.archive": "Could not archive the site ({status}). Try again.",
  "site.shared.lifecycle.failed.restore": "Could not restore the site ({status}). Try again.",
  "site.shared.lifecycle.network_error": "network error",
  "site.shared.lifecycle.confirm_title": "Archive this site?",
  "site.shared.lifecycle.confirm_body": "It is hidden from the dashboard and refuses changes and publications until you restore it.",
  "site.shared.lifecycle.confirm_label": "Archive site",
  "site.shared.lifecycle.archiving": "Archiving…",
  "site.shared.lifecycle.restoring": "Restoring…",
} as const;

// English for the account words, shared across areas so a model or page script does not bundle a whole
// catalog. The catalogs hold the same keys in every language; a test keeps this table equal to the English catalog.
export const ACCOUNT_ENGLISH = {
  "core.shared.account_delete.partly_done": "Your account could not be deleted right now. {done}. Try again.",
  "core.shared.account_delete.signed_out": "Your devices, API tokens and AI connections were signed out",
  "core.shared.account_delete.left.one": "you left {count} Organization",
  "core.shared.account_delete.left.other": "you left {count} Organizations",
  "core.shared.account_delete.invitations": "pending invitations were revoked",
  "core.shared.account_delete.and": "{list} and {last}",
  "core.shared.import_storage.required": "Connect and verify your organization’s own storage in Publishing → Media storage before starting an import. An organization owner or admin can complete this setup.",
  "core.shared.import_storage.ready": "Your organization’s storage is ready for imports.",
} as const;

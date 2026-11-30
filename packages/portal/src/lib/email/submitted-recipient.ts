// Whether an email action's recipients come from the submission itself.
//
// An action whose to/cc/bcc contains a `{{field}}` token (an autoresponder
// such as `to: "{{email}}"`) mails an address the visitor typed. Such an
// email never appends the "all submitted values" listing, whatever
// `include_all` says: explicit `{{field}}` tokens in its subject and body are
// still rendered. Notifications to fixed addresses keep `include_all` as
// configured.
//
// Dependency-free so the form editor can use the same rule as delivery.

/** Same token shape the email renderer substitutes (`{{x}}`, and `{{{x}}}` which contains it). */
const FIELD_TOKEN = /\{\{\s*[\w.-]+\s*\}\}/;

export interface EmailRecipientConfig {
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  include_all?: unknown;
}

/** True when to, cc or bcc takes an address from a submitted field. */
export function hasSubmittedRecipient(config: EmailRecipientConfig): boolean {
  return [config.to, config.cc, config.bcc].some((value) => typeof value === 'string' && FIELD_TOKEN.test(value));
}

/** Whether the email appends every submitted value: `include_all`, and only for fixed recipients. */
export function appendsAllValues(config: EmailRecipientConfig): boolean {
  return Boolean(config.include_all) && !hasSubmittedRecipient(config);
}

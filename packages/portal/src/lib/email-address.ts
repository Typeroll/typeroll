// Whether a text is an address an invitation can be sent to.
//
// One check for every place that creates an invitation (a Site's, an
// Organization's, the access provider's), so the same address is accepted or
// refused everywhere. It asks for what a mail server needs to deliver: one
// "@", a local part without empty labels, and a domain of dot-separated
// labels with a top-level name. It does not try to be RFC 5322: quoted local
// parts and address literals ("a b"@x, a@[10.0.0.1]) are refused, which no
// person types into an invitation.

/** The longest address a mail server takes (RFC 5321: 64 + 1 + 255). */
export const MAX_EMAIL_ADDRESS_LENGTH = 320;

/** A local part: printable characters without spaces, "@", angle brackets, quotes or the separators of an address list. */
const LOCAL = /^[^\s@<>"(),:;\\[\]]+$/u;
/** A domain label: letters, digits and marks of any script (an internationalised name, or its xn-- form), hyphens only inside. */
const LABEL = /^[\p{L}\p{N}\p{M}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?$/u;
/** A top-level name is never only digits (a@127.0.0.1 is an address literal without its brackets). */
const NUMERIC = /^\p{N}+$/u;

/**
 * True for an address such as `ada+news@example.co.uk` or `anna@exämple.se`. False for a missing or doubled
 * "@", a local part or domain that starts or ends with a dot or has two in a row, a domain without a dot, and
 * a domain label with other characters than letters, digits and inner hyphens (`a@b`, `x@invalid_domain..com`).
 */
export function isEmailAddress(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > MAX_EMAIL_ADDRESS_LENGTH) return false;
  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) return false;
  const local = value.slice(0, at), domain = value.slice(at + 1);
  if (local.length > 64 || domain.length > 255) return false;
  if (!LOCAL.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  if (!labels.every(label => label.length <= 63 && LABEL.test(label))) return false;
  return !NUMERIC.test(labels[labels.length - 1]!);
}

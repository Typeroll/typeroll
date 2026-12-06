import crypto from 'node:crypto';

// FORMS_HMAC_SECRET signs form submission tokens, form continuation states,
// analytics event tokens and organization invites. Published pages embed
// their form and event tokens, and invite links sit in mailboxes, so a new
// secret alone would reject all of them until every site is republished.
//
// Rotation: move the current value to FORMS_HMAC_SECRET_PREVIOUS and set a
// new FORMS_HMAC_SECRET. New tokens use the new secret; existing ones keep
// verifying against the previous secret. Remove FORMS_HMAC_SECRET_PREVIOUS
// once the sites are republished and the old invites have run out; from then
// on tokens signed with it are rejected.

const MIN_LENGTH = 32;

const usable = (value: string | undefined): value is string => Boolean(value && value.length >= MIN_LENGTH);

/** The secrets a token may be signed with: the current one first, then the previous one. */
export function formsVerificationSecrets(): string[] {
  const current = process.env.FORMS_HMAC_SECRET;
  if (!usable(current)) return [];
  const previous = process.env.FORMS_HMAC_SECRET_PREVIOUS;
  return usable(previous) && previous !== current ? [current, previous] : [current];
}

/** True when `actual` equals the signature `expected` computes under any accepted secret. */
export function signatureMatches(actual: string, expected: (secret: string) => string): boolean {
  const actualBuffer = Buffer.from(actual);
  for (const secret of formsVerificationSecrets()) {
    const expectedBuffer = Buffer.from(expected(secret));
    if (actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return true;
  }
  return false;
}

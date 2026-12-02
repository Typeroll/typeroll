import { createHash, randomBytes } from 'node:crypto';

/** RFC 7636 code verifier (43 characters from 32 random bytes) and its S256 challenge. */
export function createPkce(random = randomBytes) {
  const verifier = Buffer.from(random(32)).toString('base64url');
  return { verifier, challenge: pkceChallenge(verifier), method: 'S256' };
}

export const pkceChallenge = verifier => createHash('sha256').update(verifier, 'ascii').digest('base64url');

/** An unguessable OAuth `state`, checked on the loopback callback. */
export const createState = (random = randomBytes) => Buffer.from(random(16)).toString('base64url');

// One budget per person for checking their password while they are signed in
// (confirming it before a credential is created, and changing it), so a stolen
// session cannot guess it in one place after using up the other. A slot is
// reserved before the password is checked, so concurrent guesses cannot share
// it, and given back when the password was right.

import { ignoreError } from '../runtime/error-log';
import type { ReadWriteStore } from '../datastore';
import { consumeRateLimit, returnRateLimit, type RateLimitResult } from './store-adapter';

const COLLECTION = 'auth_rate_limits';
const ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const key = (userId: string) => `confirm-password:${userId}`;

/** Throws when the store cannot count the attempt; the caller then refuses. */
export const reservePasswordAttempt = (store: ReadWriteStore, userId: string): Promise<RateLimitResult> =>
  consumeRateLimit(store, COLLECTION, key(userId), ATTEMPTS, ATTEMPT_WINDOW_MS);

/** The reserved attempt had the right password. A failure only leaves it counted. */
export const returnPasswordAttempt = async (store: ReadWriteStore, userId: string): Promise<void> => {
  await returnRateLimit(store, COLLECTION, key(userId)).catch(ignoreError('password-attempts/returnPasswordAttempt/returnRateLimit'));
};

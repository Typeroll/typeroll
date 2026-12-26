// The credential the built-in assistant calls the site's REST API with.
//
// The assistant's tools are the MCP tool definitions, and those call
// /api/v1 like any agent. A conversation has no API key of its own, so each
// run gets a sealed, short-lived token that stands for the person the
// conversation belongs to, on that conversation's one site. The API resolves
// it like a personal connection: the person's live access decides every call,
// so a permission removed mid-run ends the run's writes at once.
//
// The token is created and used inside the portal (lib/runtime/loopback.ts).
// It is never sent to the model, a browser or the app, it is not stored, and
// no route that manages an Organization accepts it.

import { decryptSecret, encryptSecret } from '../secret-crypto';

export const CHAT_TURN_PREFIX = 'typeroll_chat_';

/** Long enough for one run of the assistant (its model and tool limits bound it well below this). */
export const CHAT_TURN_TTL_MS = 30 * 60_000;

export interface ChatTurnGrant {
  userId: string;
  orgId: string;
  siteId: string;
  /** When the person's session started the run; credentials revoked after it end the grant. */
  issuedAt: number;
}

interface Sealed { k: 'chat_turn'; u: string; o: string; s: string; i: number; e: number }

export function issueChatTurnToken(grant: Omit<ChatTurnGrant, 'issuedAt'>, now = Date.now()): string {
  const payload: Sealed = { k: 'chat_turn', u: grant.userId, o: grant.orgId, s: grant.siteId, i: now, e: now + CHAT_TURN_TTL_MS };
  return CHAT_TURN_PREFIX + encryptSecret(JSON.stringify(payload));
}

/** The grant of a token this portal issued and that has not expired; null for anything else. */
export function verifyChatTurnToken(token: string, now = Date.now()): ChatTurnGrant | null {
  if (!token.startsWith(CHAT_TURN_PREFIX)) return null;
  try {
    const payload = JSON.parse(decryptSecret(token.slice(CHAT_TURN_PREFIX.length))) as Partial<Sealed>;
    if (payload.k !== 'chat_turn') return null;
    if (typeof payload.u !== 'string' || !payload.u || typeof payload.o !== 'string' || !payload.o || typeof payload.s !== 'string' || !payload.s) return null;
    if (typeof payload.i !== 'number' || typeof payload.e !== 'number' || now >= payload.e || payload.i > now + 60_000) return null;
    return { userId: payload.u, orgId: payload.o, siteId: payload.s, issuedAt: payload.i };
  } catch {
    // Tampered, sealed with another key, or not a sealed value at all.
    return null;
  }
}

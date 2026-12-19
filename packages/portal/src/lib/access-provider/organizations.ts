// Organizations an external access provider names when a person signs in
// (`signedIn` → `organizations`, ./contract.ts).
//
// The provider decides who works in which Organization, but Core only knows
// Organizations that exist here (external.ts drops the others). A person who
// just signed up at the provider, together with a new Organization, would
// otherwise arrive with nowhere to work. Core therefore creates each named
// Organization that is missing, right after the sign-in was handed over:
//
// - with the same data as Core's own Organization creation (api/orgs/create.ts),
//   but without member or invitation records, because the provider keeps the people;
// - marked `created_by_access_provider: true` with the sign-in provider id;
// - idempotently: a second sign-in finds it and changes nothing.
//
// An Organization that already exists is not changed here, whoever created it
// (its name follows the provider's `access` answers, ./external.ts).
// One that Core did not create for the provider is logged as refused, and the
// sign-in continues: the provider already decides who may open every
// Organization here, so creating a missing one is the only new power, and
// the person can still reach their other Organizations. Invalid entries are
// skipped and logged. A storage failure fails the sign-in, so that the next
// attempt creates what is still missing.

import { paths, type Organization } from '@typeroll/shared';
import { getStore } from '../datastore';
import { isIdSegment } from '../id-segment';
import { initialOrganizationAccess, organizationAccessPolicy } from '../organization-access';
import { RESERVED_ORGANIZATION_IDS } from '../org-slug';
import { getHostingGroup } from '../publishing/hosting-groups';
import type { AccessNewOrganization } from './contract';

/** At most this many Organizations per sign-in; the rest are skipped. */
export const MAX_PROVIDER_ORGANIZATIONS = 20;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const NAME_MAX = 80;
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;

export interface ProviderOrganizationsOutcome {
  /** Created by this sign-in. */
  created: string[];
  /** Created earlier for the provider; nothing changed. */
  existing: string[];
  /** Existing Organizations Core did not create for this provider; left unchanged. */
  refused: string[];
  /** Entries skipped as invalid (or beyond MAX_PROVIDER_ORGANIZATIONS). */
  invalid: number;
}

/** The valid, distinct entries of a `signedIn` answer's `organizations`, in order. */
export function checkProviderOrganizations(value: unknown): { valid: AccessNewOrganization[]; invalid: number } {
  if (value === undefined || value === null) return { valid: [], invalid: 0 };
  if (!Array.isArray(value)) return { valid: [], invalid: 1 };
  const valid: AccessNewOrganization[] = [];
  let invalid = 0;
  for (const entry of value) {
    const checked = checkEntry(entry);
    if (!checked || valid.some(known => known.id === checked.id) || valid.length >= MAX_PROVIDER_ORGANIZATIONS) invalid++;
    else valid.push(checked);
  }
  return { valid, invalid };
}

/** An Organization name of the provider's as Core stores it, or null when it cannot be one. */
export function providerOrganizationName(value: unknown): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed && trimmed.length <= NAME_MAX && !CONTROL.test(trimmed) ? trimmed : null;
}

function checkEntry(entry: unknown): AccessNewOrganization | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const { id, name } = entry as { id?: unknown; name?: unknown };
  if (typeof id !== 'string' || !ID.test(id) || !isIdSegment(id) || RESERVED_ORGANIZATION_IDS.has(id.toLowerCase())) return null;
  const checked = providerOrganizationName(name);
  return checked ? { id, name: checked } : null;
}

/**
 * Create the Organizations of `value` (a `signedIn` answer's `organizations`) that do not exist yet. Only called
 * while an external access provider is bound. Throws only when the store fails.
 */
export async function ensureProviderOrganizations(providerId: string, userId: string, value: unknown): Promise<ProviderOrganizationsOutcome> {
  const { valid, invalid } = checkProviderOrganizations(value);
  const outcome: ProviderOrganizationsOutcome = { created: [], existing: [], refused: [], invalid };
  if (invalid) log('access_provider_organization_invalid', { skipped: invalid });
  const policy = organizationAccessPolicy();
  // Each Organization lives in its own store object and is decided on its own: all at once, in order of the answer.
  const results = await Promise.all(valid.map(({ id, name }) => ensureOrganization(providerId, userId, id, name, policy)));
  valid.forEach(({ id }, index) => outcome[results[index]!].push(id));
  return outcome;
}

async function ensureOrganization(providerId: string, userId: string, id: string, name: string,
  policy: ReturnType<typeof organizationAccessPolicy>): Promise<'created' | 'existing' | 'refused'> {
  const store = getStore();
  // Most sign-ins find their Organizations: read first, and create only one that is missing.
  let existing = await store.getDoc<Organization>(paths.org(id));
  if (!existing) {
    const now = new Date();
    const serviceAccess = initialOrganizationAccess(policy, now);
    const created = await store.compareAndReplaceDoc(paths.org(id), null, {
      name,
      slug: id,
      plan: 'free',
      roles_enforced: true,
      ...(serviceAccess ? { service_access: serviceAccess } : {}),
      created_at: now.toISOString(),
      created_by_access_provider: true,
      access_provider_id: providerId,
    } satisfies Omit<Organization, 'id'>);
    if (created) {
      await getHostingGroup(id);
      log('access_provider_organization_created', { organization_id: id, user_id: userId });
      return 'created';
    }
    // Created meanwhile by someone else: decide on what is there now.
    existing = await store.getDoc<Organization>(paths.org(id));
    if (!existing) throw new Error('The Organization could not be created');
  }
  if (existing.created_by_access_provider === true && existing.access_provider_id === providerId) {
    // Finishes a creation that stopped before its hosting group.
    await getHostingGroup(id);
    return 'existing';
  }
  log('access_provider_organization_refused', { organization_id: id, user_id: userId, reason: 'exists' });
  return 'refused';
}

function log(event: string, fields: Record<string, unknown>): void {
  const line = JSON.stringify({ event, ...fields });
  if (event === 'access_provider_organization_created') console.info(line);
  else console.warn(line);
}

// The contract between Core and an external access provider.
//
// Who may work in which Organization, and what they may do on each Site, is
// normally decided by Core itself: organization members and roles, Site
// shares, site members and invitations (the built-in access provider, see
// ./built-in.ts). A deployment may instead bind an external access provider:
// a separate service, reached through the portal Worker's optional
// `ACCESS_PROVIDER` service binding (Workers RPC, entrypoint
// `AccessProvider`). The binding is the credential; there is no HTTP route.
// Without the binding nothing changes.
//
// The provider answers one question per person: which Organizations they
// work in, which access groups of each Organization they belong to, and the
// capabilities they hold in each group. A Site belongs to exactly one access
// group of its Organization (`Site.access_group`, or the Organization's
// default group when unset), and a person's capabilities on the Site are the
// capabilities of that group. Core keeps Sites, content, publishing and data;
// the provider keeps people, memberships, invitations and roles.
//
// Sign-in stays with Core (password, GitHub, or OpenID Connect sign-in,
// lib/identity/portal-auth.ts). After a person signs in through OpenID
// Connect, Core hands the provider tokens to `signedIn` and keeps none of
// them; a provider that needs to act for the person later (for example when
// the person's MCP connection is used) keeps what it needs itself.
//
// Every value crossing the binding is plain data. Every method answers with
// an envelope instead of throwing, because Workers RPC keeps only an error's
// message: `{ ok: true, value }` or `{ ok: false, error }`.
//
// Bump ACCESS_PROVIDER_VERSION on any incompatible change of the methods or
// values below. Implementations copy this contract; they never import Core.

export const ACCESS_PROVIDER_API = 'typeroll-access-provider';
export const ACCESS_PROVIDER_VERSION = 1;
export const ACCESS_PROVIDER_BINDING = 'ACCESS_PROVIDER';
export const ACCESS_PROVIDER_ENTRYPOINT = 'AccessProvider';

/**
 * The capabilities a provider grants in an access group. Core maps each of
 * its decisions to exactly one of them (see ./capabilities.ts):
 *
 * - `typeroll.site.read`: open the Site, read content, settings, versions and publications.
 * - `typeroll.site.write`: change content (pages, blocks, media, menus, versions' content).
 * - `typeroll.site.design`: design work (colours, fonts, styles, Site CSS, field definitions, the collection).
 * - `typeroll.site.publish`: publish and rebuild the Site.
 * - `typeroll.site.dns`: change the Site's DNS records.
 * - `typeroll.site.forms`: read form submissions.
 * - `typeroll.site.admin`: administer the Site (settings, domains, versions, API keys, apps, lifecycle).
 * - `typeroll.site.create`: create Sites in the group. Core honours it only for internal members.
 */
export const ACCESS_CAPABILITIES = [
  'typeroll.site.read',
  'typeroll.site.write',
  'typeroll.site.design',
  'typeroll.site.publish',
  'typeroll.site.dns',
  'typeroll.site.forms',
  'typeroll.site.admin',
  'typeroll.site.create',
] as const;
export type AccessCapability = (typeof ACCESS_CAPABILITIES)[number];

/** A person, by Core's own user id (the id of the signed-in account in this deployment). */
export interface AccessPerson {
  user_id: string;
}

/** What Core hands over after a person signed in through the external OpenID Connect provider. */
export interface AccessSignIn extends AccessPerson {
  /** The sign-in provider id (`OIDC_SIGNIN_PROVIDER_ID`). */
  provider_id: string;
  /** The ID token's `sub`: the person's stable account id at the provider. */
  subject: string;
  email: string | null;
  tokens: {
    access_token: string | null;
    refresh_token: string | null;
    /** ISO 8601, when the provider said. */
    access_token_expires_at: string | null;
    /** The granted scopes, space-separated as in OAuth. */
    scope: string | null;
  };
}

export interface AccessGroup {
  /** The provider's id of the group; stored as `Site.access_group`. */
  id: string;
  name: string;
  /** The group a Site belongs to when it names none. At most one per Organization. */
  default: boolean;
  /**
   * An internal member works for the Organization and may be given every
   * capability. An external member (a client or supplier) is limited to the
   * Sites of the group, like a site member: never the Organization's settings,
   * its AI assistant or apps, and never `typeroll.site.create` or `admin`.
   */
  internal: boolean;
  capabilities: AccessCapability[];
}

export interface AccessOrganization {
  /** Core's Organization id. A provider that uses other ids maps them itself. */
  id: string;
  name: string;
  /**
   * The person's role in the Organization itself, for Organization-wide
   * decisions (Organization settings, connections, Organization API keys):
   * `owner` and `admin` administer the Organization. Null for a person who
   * is only an external member of some of its groups.
   */
  role: 'owner' | 'admin' | 'builder' | 'editor' | null;
  groups: AccessGroup[];
}

export interface PersonAccess {
  organizations: AccessOrganization[];
}

export interface AccessProviderDescription {
  api: typeof ACCESS_PROVIDER_API;
  version: number;
  /** Shown to people where Core's own member management is switched off, e.g. "Managed in <name>". */
  name: string;
  /** Where people manage members, invitations and roles. HTTPS. */
  manage_url: string | null;
}

export interface AccessProviderError {
  /**
   * `sign_in_required`: the provider holds no usable credential for the
   * person (never signed in through it, or the provider refused the stored
   * one); the person must sign in again. Anything else means the provider
   * could not answer, and Core refuses (fails closed).
   */
  code: 'sign_in_required' | 'provider_unavailable' | 'invalid_request' | (string & {});
  status: number;
  message: string;
  retryable?: boolean;
}
export type AccessResult<T> = { ok: true; value: T } | { ok: false; error: AccessProviderError };

/** The RPC surface of the provider's `AccessProvider` entrypoint. */
export interface AccessProviderMethods {
  describe(): Promise<AccessProviderDescription>;
  /** A person signed in through the external OpenID Connect provider. Idempotent. */
  signedIn(input: AccessSignIn): Promise<AccessResult<{ stored: boolean }>>;
  /** The person's Organizations, groups and capabilities, as of now. */
  access(person: AccessPerson): Promise<AccessResult<PersonAccess>>;
}

export const ACCESS_PROVIDER_METHOD_NAMES = ['describe', 'signedIn', 'access'] as const satisfies ReadonlyArray<keyof AccessProviderMethods>;

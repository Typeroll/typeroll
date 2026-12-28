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
// Connect, Core hands the sign-in to `signedIn` and keeps none of the
// provider's tokens. The provider records which of its accounts the person
// is; it answers `access` later, when the person is not signing in (for
// example when their MCP connection is used), with that record and its own
// credentials. When Core removes that link (the OpenID Connect account or the
// whole user is deleted), it calls `forget` first. `signedIn` may also name
// Organizations the person works in that this deployment does not have yet
// (for example after they signed up at the provider); Core creates them
// when the provider decides access (ACCESS_PROVIDER_MODE `enforce`, the
// default). In the mode `link` Core calls only `signedIn` and `forget`.
//
// `members` lists an Organization's people for display and email: who to
// notify, who may change DNS, whose API key this is. It is not an access
// decision; Core decides access only with `access`.
//
// Optional within version 1: a provider that also draws a navigation shared
// by several products describes its script (`describe().navigation`) and
// answers `navigation` for a person and the Organization and group of the
// page; Core renders it at the top of its signed-in pages. Without them Core
// shows only its own navigation.
//
// Optional within version 1: a provider that lets an Organization's owners
// invite people from Core describes the roles they choose between
// (`describe().invitations`) and answers `invitations`, `invite` and
// `revokeInvitation`. The provider stays the only record of invitations and
// decides every request again for the acting person; Core is a second surface.
// Without them Core shows only where people are managed (`manage_url`).
//
// Optional within version 1: a provider that lets an Organization or a group be
// deleted on its side can ask Core first which Sites it still has, over HTTP
// with a request signed by the sign-in provider's keys
// (./organization-sites.ts). Core finds its own Organization for the
// provider's through `organizationFor`.
//
// Optional within version 1: a provider that keeps each person's interface
// language (`describe().language`) shares it with Core: Core adopts the
// `locale` claim of the sign-in's ID token and `AccessNavigation.language`
// afterwards, and saves a choice made in Core with `setLanguage`. Without it
// Core keeps the language itself (lib/interface-language.ts).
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
  'typeroll.site.content',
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

/** The provider's answer to `signedIn`. */
export interface AccessSignedIn {
  stored: boolean;
  /**
   * Optional: Organizations the person works in that this deployment may not have yet, for example the one the
   * provider created when the person signed up. Core creates each missing one right after the sign-in, idempotently,
   * with no members (people stay with the provider), marked `created_by_access_provider`. Core never changes an
   * Organization that already exists. At most 20; an entry with an invalid id or name is skipped.
   */
  organizations?: AccessNewOrganization[];
  /**
   * Optional: the person's access as `access` would answer it at the end of this sign-in. Core uses it as that
   * answer, so the first page after the sign-in does not ask again, and keeps it like one (at most 30 seconds).
   * A provider that leaves it out is asked `access` as before. An answer Core cannot read counts as left out.
   */
  access?: PersonAccess;
}

export interface AccessNewOrganization {
  /**
   * Core's Organization id, as `access` will name it: 1–128 letters, digits, `_` and `-`, starting with a letter
   * or digit. Not `analytics-v1` or `analytics-v2`.
   */
  id: string;
  /** Its name: 1–80 characters after trimming, no control characters. */
  name: string;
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
  /** Optional: where the people of this group are managed. HTTPS. Absent or null: the Organization's `manage_url`. */
  manage_url?: string | null;
}

export interface AccessOrganization {
  /** Core's Organization id. A provider that uses other ids maps them itself. */
  id: string;
  /** Its name at the provider. Core renames its own Organization to it (1–80 characters, no control characters). */
  name: string;
  /**
   * The person's role in the Organization itself, for Organization-wide
   * decisions (Organization settings, connections, Organization API keys):
   * `owner` and `admin` administer the Organization. Null for a person who
   * is only an external member of some of its groups.
   */
  role: 'owner' | 'admin' | 'builder' | 'editor' | null;
  groups: AccessGroup[];
  /** Optional: where the people of this Organization are managed. HTTPS. Absent or null: `describe().manage_url`. */
  manage_url?: string | null;
}

export interface PersonAccess {
  organizations: AccessOrganization[];
}

export interface AccessMembersQuery {
  /** Core's Organization id. */
  organization_id: string;
  /**
   * One access group: the people holding capabilities in it, with them. Without it: the people with a role
   * in the Organization itself (owners, administrators, builders and editors).
   */
  group_id?: string;
  /**
   * True asks for the Organization's default group (the one a Site without an access group belongs to), with
   * the people holding capabilities in it, as `group_id` does. Never sent together with `group_id`.
   */
  default_group?: boolean;
  /** The person on whose behalf Core asks, when there is one. A provider may read with that person's authority. */
  acting_user_id?: string;
}

export interface AccessMember {
  /** Core's user id, when the person has signed in to this deployment; null otherwise. Core leaves those out. */
  user_id: string | null;
  /** The person's stable account id at the provider (the ID token's `sub`). */
  subject: string;
  /** For display only. Core takes email addresses from its own accounts, never from here. */
  name: string | null;
  /** As in AccessOrganization.role. */
  role: 'owner' | 'admin' | 'builder' | 'editor' | null;
  /** With `group_id` or `default_group`: the person's place in that group. */
  group?: { internal: boolean; capabilities: AccessCapability[] };
}

export interface AccessProviderDescription {
  api: typeof ACCESS_PROVIDER_API;
  version: number;
  /** Shown to people where Core's own member management is switched off, e.g. "Managed in <name>". */
  name: string;
  /** Where people manage members, invitations and roles. HTTPS. */
  manage_url: string | null;
  /**
   * Optional (version 1 without it is complete): the script of a shared top navigation, drawn by `navigation`
   * answers. Absent or null: Core shows only its own navigation.
   */
  navigation?: AccessNavigationScript | null;
  /**
   * Optional: owners can list, create and revoke invitations from Core (`invitations`, `invite`,
   * `revokeInvitation`), with these roles. Absent or null: not supported, and Core links to `manage_url`.
   */
  invitations?: { roles: AccessInvitationRole[] } | null;
  /**
   * Optional: what the provider calls an access group, in lower case, e.g. `workspace` and `workspaces`. Core
   * uses it wherever it shows the level to people. Absent or null: "access group". Each 1–40 characters after
   * trimming, no control characters; fields, routes and tool names keep saying `access_group`.
   */
  group_label?: AccessGroupLabel | null;
  /**
   * Optional: the provider's account owns the person's interface language, one of `en`, `sv`, `es`, `de`, `fr`
   * and `nl`. Core then adopts the `locale` claim of the sign-in's ID token and `AccessNavigation.language`
   * afterwards, and saves a choice made in Core with `setLanguage`. `choice_in_navigation: true`: the navigation
   * element offers the choice itself (AccessNavigationScript), so Core hides its own selector wherever that
   * navigation is shown. Absent or null: Core keeps the language itself, as without a provider.
   */
  language?: AccessLanguageSupport | null;
}

export interface AccessLanguageSupport {
  choice_in_navigation?: boolean;
}

/** The provider's word for an access group, singular and plural, in lower case. */
export interface AccessGroupLabel {
  singular: string;
  plural: string;
}

/** A role a person can be invited with. */
export interface AccessInvitationRole {
  /** The provider's id of the role, sent back as `role_id`. */
  id: string;
  name: string;
  description?: string;
  /**
   * Optional: the name and description in other interface languages, by language code (`sv`, `es`, `de`, `fr`,
   * `nl`). Core shows the person's language when it is here, else `name` and `description`.
   */
  translations?: Record<string, { name?: string; description?: string }>;
  /** False: an external member (a client), limited to the Sites of the group. */
  internal: boolean;
  /**
   * The role grants `typeroll.site.content`: Core asks which content types the person may change. It is offered only
   * where one Site is named.
   */
  content_limited?: boolean;
}

/** Which invitations to list, for an owner of the Organization. */
export interface AccessInvitationsQuery {
  /** Core's Organization id. */
  organization_id: string;
  /** One access group. Absent: the Organization's default group. */
  group_id?: string;
  /** The person asking. The provider decides with that person's authority, never with another's. */
  acting_user_id: string;
}

/** One person to invite to one access group. */
export interface AccessInvite extends AccessInvitationsQuery {
  email: string;
  /** One of `describe().invitations.roles`. */
  role_id: string;
  /**
   * A UUID for the submitted form, reused on every retry: the same `request_id` with the same input answers the same
   * invitation and never mails twice.
   */
  request_id: string;
}

export interface AccessInvitationRevocation {
  /** Core's Organization id. */
  organization_id: string;
  invitation_id: string;
  /** The `revision` the person saw; an invitation that changed since is refused (`conflict`). */
  revision: number;
  acting_user_id: string;
}

/** An invitation as the provider records it. Its address is for the acting owner only: never log it. */
export interface AccessInvitation {
  id: string;
  email: string;
  role_id: string;
  group_id: string;
  state: 'pending' | 'accepted' | 'revoked' | 'expired';
  /** ISO 8601. */
  created_at: string;
  /** ISO 8601. */
  expires_at: string;
  revision: number;
  /** Whether the invitation mail went out. `unknown`: sending was not confirmed. */
  email_status: 'sent' | 'failed' | 'unknown' | 'pending';
}

/**
 * A navigation script Core loads on its signed-in pages, with Subresource Integrity, when `navigation` answers.
 * Serve each version byte for byte unchanged; a change is a new URL with a new integrity value.
 */
export interface AccessNavigationScript {
  /** `https:` (an `http:` loopback address only while the portal itself runs on one). Its origin joins Core's `script-src`. */
  script_url: string;
  /** Subresource Integrity of the script: `sha256-`, `sha384-` or `sha512-` and the base64 digest, e.g. `sha384-…`. */
  integrity: string;
  /**
   * The custom element the script defines, e.g. `acme-nav`: lower-case, starting with a letter, with a hyphen.
   * Core sets the person's interface language as its `lang`. An element that offers a language choice
   * (`describe().language.choice_in_navigation`) dispatches `<element>-language` on itself (bubbling, composed)
   * with `detail: { language }`; Core saves the choice (`setLanguage`) and loads the page again.
   */
  element: string;
}

/** Whose navigation, on a page of which Organization and access group. */
export interface AccessNavigationQuery extends AccessPerson {
  /** The Organization of the page: the open Site's, otherwise the person's current Organization. Absent: none. */
  organization_id?: string;
  /**
   * The access group of the page: the open Site's (its `access_group`, else the Organization's default group);
   * without a Site, the group the person stands in. Absent: not known.
   */
  group_id?: string;
}

/** A plain link Core renders inside the element: shown before the script draws, and without JavaScript. */
export interface AccessNavigationLink {
  label: string;
  /** `https:` or a path on Core's own origin (`/…`). */
  url: string;
}

export interface AccessNavigation {
  /** What the element reads: Core writes it, as JSON, into a `<script type="application/json">` child of the element. */
  data: unknown;
  /**
   * Further attributes of the element: lower-case names with hyphens (not `on…`, `style`, `id`, `class`, `slot`,
   * `is`, `part`, `nonce` or other global behaviour attributes), values text or URL templates the script fills in.
   */
  attributes?: Record<string, string>;
  /** The element's fallback links, in order. May be empty. */
  fallback: AccessNavigationLink[];
  /**
   * Optional (`describe().language`): the person's interface language at the provider, as of this answer. Core
   * adopts it when it differs from its own. Absent, null or not one of the six: Core changes nothing.
   */
  language?: string | null;
}

/** A person's choice of interface language, made in Core. */
export interface AccessLanguageChoice extends AccessPerson {
  /** One of `en`, `sv`, `es`, `de`, `fr` and `nl`. */
  language: string;
}

/** Which of the provider's Organizations, by the provider's own id. */
export interface AccessOrganizationForQuery {
  provider_organization_id: string;
}

/** Core's Organization for it, or null when the provider has none here. */
export interface AccessOrganizationFor {
  organization: {
    /** Core's Organization id, as `access` names it. */
    id: string;
    /** The group a Site belongs to when it names none (`AccessGroup.id`), or null when there is none. */
    default_group_id: string | null;
  } | null;
}

export interface AccessProviderError {
  /**
   * `sign_in_required`: the person's link to the provider has ended (they
   * never signed in through it, the link was removed, or the provider
   * refused it for good); the person must sign in again. From `access`,
   * answer it only then, because Core signs out the person's devices of the
   * Typeroll app on it. A refreshable or transient condition (an expired
   * session the provider can renew, an upstream that did not answer) is not
   * that: answer `provider_unavailable`, or keep answering from the
   * provider's own state. `account_deleted` (only from `access`): the account
   * no longer exists at the provider and never will again; Core then removes
   * its own record of the person. A provider that cannot tell the two apart
   * answers `sign_in_required`. Anything else means the provider
   * could not answer, and Core refuses (fails closed). The invitation methods
   * also refuse with `forbidden`, `not_found`, `conflict` and `limit_reached`.
   * `setLanguage` refuses with `not_supported` when the provider's accounts
   * cannot save a language (yet): Core then keeps the choice itself, silently.
   */
  code: 'sign_in_required' | 'account_deleted' | 'provider_unavailable' | 'invalid_request' | (string & {});
  status: number;
  message: string;
  retryable?: boolean;
}
export type AccessResult<T> = { ok: true; value: T } | { ok: false; error: AccessProviderError };

/** The RPC surface of the provider's `AccessProvider` entrypoint. */
export interface AccessProviderMethods {
  describe(): Promise<AccessResult<AccessProviderDescription>>;
  /** A person signed in through the external OpenID Connect provider. Idempotent. */
  signedIn(input: AccessSignIn): Promise<AccessResult<AccessSignedIn>>;
  /** The person's Organizations, groups and capabilities, as of now. */
  access(person: AccessPerson): Promise<AccessResult<PersonAccess>>;
  /** An Organization's people for display and email (AccessMembersQuery), as of now. */
  members(query: AccessMembersQuery): Promise<AccessResult<{ members: AccessMember[] }>>;
  /**
   * Core no longer links this user to the provider: drop what `signedIn` recorded for them, so `access` answers
   * `sign_in_required` until they sign in again. Idempotent; Core does not remove the link unless it succeeds.
   */
  forget(person: AccessPerson): Promise<AccessResult<{ forgotten: boolean }>>;
  /**
   * Optional: the shared navigation for a person on a page of an Organization and group (AccessNavigationQuery),
   * drawn by `describe().navigation`. Core keeps an answer up to a minute and shows its own navigation instead
   * of a refusal, a failure, a slow or an invalid answer.
   */
  navigation?(query: AccessNavigationQuery): Promise<AccessResult<AccessNavigation>>;
  /** Optional: a group's invitations, for an owner. `truncated`: there are more than these. */
  invitations?(query: AccessInvitationsQuery): Promise<AccessResult<{ invitations: AccessInvitation[]; truncated?: boolean }>>;
  /** Optional: invite a person to a group; the provider sends the mail. Idempotent per `request_id`. */
  invite?(input: AccessInvite): Promise<AccessResult<AccessInvitation>>;
  /** Optional: revoke a pending invitation. */
  revokeInvitation?(input: AccessInvitationRevocation): Promise<AccessResult<AccessInvitation>>;
  /** Optional: Core's Organization for one of the provider's, so the provider can ask which Sites it has. */
  organizationFor?(query: AccessOrganizationForQuery): Promise<AccessResult<AccessOrganizationFor>>;
  /**
   * Optional (`describe().language`): save the interface language the person chose in Core, for their whole
   * account at the provider. Idempotent. Core keeps the choice for the browser whatever the answer, and never
   * fails a page on it.
   */
  setLanguage?(input: AccessLanguageChoice): Promise<AccessResult<{ language: string }>>;
}

export const ACCESS_PROVIDER_METHOD_NAMES = ['describe', 'signedIn', 'access', 'members', 'forget'] as const satisfies ReadonlyArray<keyof AccessProviderMethods>;
/** Methods a version 1 provider may leave out. */
export const ACCESS_PROVIDER_OPTIONAL_METHOD_NAMES = ['navigation', 'invitations', 'invite', 'revokeInvitation', 'organizationFor', 'setLanguage'] as const satisfies ReadonlyArray<keyof AccessProviderMethods>;

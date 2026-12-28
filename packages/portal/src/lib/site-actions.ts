// What a caller may do on a Site, for lists that show it before the caller
// tries: GET /api/v1/sites answers it as `can` on every Site.
//
// Nothing is decided here. Each answer asks the functions the routes
// themselves ask, in the order they ask them, so a list cannot say yes where
// the route says no:
//
//   - the site guard's role decision (api-auth.ts apiAccessRefusal), the site
//     member surface (site-member-surface.ts) and the archive and transfer
//     freeze, as resolveApiKey applies them to every write;
//   - `media`: the content limit's own rule for the upload route
//     (content-limit.ts), then the route's permission check;
//   - `publish`: what POST …/deploy checks after the guard (site-authority.ts);
//   - `assistant`: what the conversation routes check (chat/conversations.ts);
//   - `films`: what the film routes check (media/library-films.ts).
//
// A caller's rate limit and the state of the Site's content are not part of
// it: a person limited to some content types who holds `publish` may publish
// only while every saved change is theirs, which the deploy answers.

import { isArchivedSite, siteTransferFrozen, type OrganizationAiSettings, type SharePermission, type Site, type SiteCapability } from '@typeroll/shared';
import { apiAccessRefusal } from './api-auth';
import { chatRefusalWith } from './chat/conversations';
import { contentWriteAllowed } from './content-limit';
import { apiSiteAuthority, canPublishSite, canPublishWithinLimit, hasSiteCapability, type SiteAccessKind, type SiteMemberGrant } from './site-authority';
import { siteMemberSurface } from './site-member-surface';

export interface SiteActions {
  /** Change content and settings the write permission covers. False for a person limited to some content types (see `content_types` on the Site). */
  write: boolean;
  /** Publish the Site (POST …/deploy). */
  publish: boolean;
  /** Upload media. */
  media: boolean;
  /** Talk to the built-in assistant (…/chat/conversations). */
  assistant: boolean;
  /** Send a film too large for the library's own upload (…/media/films): a Site administrator, on a Site with the Advanced Design app. */
  films: boolean;
}

export interface SiteActionsInput {
  site: Site & { id: string };
  /** The Organization that owns the Site. */
  ownerOrgId: string;
  /** The permission the caller's access gives, before a read-only token lowers it. */
  permission: SharePermission;
  access: SiteAccessKind;
  siteMember?: SiteMemberGrant | null;
  /** A person: what an external access provider granted (PersonalSite.capabilities). A key: what it was created with. */
  capabilities?: readonly SiteCapability[];
  /** A person limited to these content types. */
  contentTypes?: readonly string[];
  /** A read-only personal token. */
  readOnly: boolean;
  /** A personal connection; null for an Organization or site API key. */
  personalUserId: string | null;
  /** The owning Organization's AI settings (readAiSettings), read once per Organization by the caller. */
  aiSettings: OrganizationAiSettings | null;
  /** Tests: whether the assistant runs on this server. Default: chatRuntime(). */
  assistantAvailable?: () => boolean;
  /**
   * Whether the Site has an app that takes films (libraryFilmAvailability),
   * asked only for a caller the film routes would let through: it reads the
   * Site's installations, which no other answer here needs.
   */
  filmsAvailable?: () => Promise<boolean>;
}

const route = (siteId: string, rest: string) => `/api/v1/sites/${encodeURIComponent(siteId)}${rest}`;

export async function siteActions(input: SiteActionsInput): Promise<SiteActions> {
  const { site, readOnly } = input;
  const siteMember = input.access === 'site_member' ? input.siteMember ?? { role: 'viewer' as const, capabilities: [] } : null;
  // resolveApiKey: a read-only token reads, whatever the person's role.
  const permission: SharePermission = readOnly ? 'read' : input.permission;
  // An archived Site, or one being transferred, refuses every write.
  const frozen = isArchivedSite(site) || siteTransferFrozen(site);
  const contentTypes = input.personalUserId ? input.contentTypes : undefined;
  const question = { isWrite: true, readOnly, siteMember, contentTypes, providerCapabilities: input.personalUserId ? input.capabilities : undefined };
  const reaches = (path: string) => !siteMember || siteMemberSurface(path, siteMember.capabilities).allowed;
  const allowed = (path: string, asked: SharePermission, capability?: SiteCapability) =>
    !frozen && reaches(path) && apiAccessRefusal({ ...question, permission: asked, capability }) === null;

  // The upload route is open to a limited person (content-limit.ts), who then writes there.
  const uploadPath = route(site.id, '/media/upload-url');
  const uploads: SharePermission = contentTypes && !readOnly && await contentWriteAllowed({
    pathname: uploadPath, method: 'POST', orgId: input.ownerOrgId, siteId: site.id, versionId: 'main', limit: contentTypes, uploaders: [],
  }) ? 'write' : permission;

  // As resolveApiKey: a read-only token keeps only what reading allows.
  const grantedCapabilities = input.capabilities?.filter(capability => !readOnly || capability === 'forms');
  const authority = apiSiteAuthority({
    access: input.access, permission, siteMember, contentTypes: contentTypes ? [...contentTypes] : undefined,
    ...(grantedCapabilities ? { grantedCapabilities } : {}),
  });
  // POST …/deploy after its guard: a limited person with `publish`, a site member with it, or the capability.
  const publishes = canPublishWithinLimit(authority)
    || (siteMember ? hasSiteCapability(authority, 'publish') : canPublishSite(authority));

  const chatPath = route(site.id, '/chat/conversations');
  // The film routes: a write by a Site administrator, then the app.
  const films = permission === 'admin' && allowed(route(site.id, '/media/films'), permission) && !!input.filmsAvailable && await input.filmsAvailable();
  return {
    write: allowed(route(site.id, '/redirects'), permission),
    publish: allowed(route(site.id, '/deploy'), permission, 'publish') && publishes,
    media: allowed(uploadPath, uploads) && uploads !== 'read',
    // A conversation belongs to a person (chat/callers.ts apiCaller).
    assistant: !!input.personalUserId && allowed(chatPath, permission)
      && chatRefusalWith({ permission, siteMember: !!siteMember, site }, () => input.aiSettings, input.assistantAvailable) === null,
    films,
  };
}

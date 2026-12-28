// The words of the portal's shared parts (the `core` area: the layout, the
// sign-in pages and every component used from more than one area) for a client
// component's `labels` prop.
//
// A page that shows a shared component passes
// `labels={coreLabels(language, '<section>')}`: the component's own section
// (keys `core.<section>.…`) and the common words (`core.common.…`, Save,
// Cancel and the like). A component that shows other shared components names
// their sections too; CORE_SECTIONS lists what each one needs.
import type { InterfaceLanguage } from '@typeroll/shared';
import { labelsFor } from './index';
import type { Labels } from './client';

/** The sections (`core.<section>.`) each shared component reads, its nested components included. */
export const CORE_SECTIONS = {
  // Site and Organization settings.
  SiteDnsRecords: ['dns'],
  SiteDnsRecordPage: ['dns'],
  RuleForm: ['dns'],
  PublishingDomains: ['domains', 'domain_guide', 'domain_onboarding', 'domain_setup', 'domain_status'],
  PublishingCloudflareConnection: ['cloudflare', 'cloudflare_update'],
  ConnectionMenu: ['connection_menu'],
  HostingGroups: ['hosting', 'cloudflare', 'cloudflare_update', 'connection_menu'],
  // switchQuestion() of github-return.ts, and the Cloudflare status words of cloudflare-return.ts.
  PublishingGithubConnection: ['github_return'],
  PublishingConnections: ['cloudflare', 'cloudflare_update', 'connection_menu', 'github_return'],
  SiteHostingGroup: ['hosting'],
  AccessInvitations: ['invitations'],
  // inviteProblems(), inviteStateLabel() and memberApiError() of members-model.ts.
  OrganizationMembers: ['members'],
  EmailSettings: ['email_settings'],
  ContentTypeChoice: ['content_choice'],
  PasswordConfirmation: ['password_confirmation'],
  // The portal's own pages.
  NewSiteFromTemplate: ['template', 'new_site', 'dashboard.tabs'],
  DeveloperExtensions: ['developer', 'publish.test'],
} as const satisfies Record<string, readonly string[]>;

export type CoreComponent = keyof typeof CORE_SECTIONS;

/** The labels of one or more `core.<section>.` groups, with the common words. */
export function coreLabels(language: InterfaceLanguage, ...sections: string[]): Labels {
  return labelsFor(language, 'core.common.', ...sections.map(section => `core.${section}.`));
}

/** The labels a shared component needs, by its name. */
export function coreLabelsFor(language: InterfaceLanguage, component: CoreComponent): Labels {
  return coreLabels(language, ...(CORE_SECTIONS[component] as readonly string[]));
}

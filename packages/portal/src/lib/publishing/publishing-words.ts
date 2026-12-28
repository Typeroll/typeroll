// The words of a publication as the portal says them (customer-messages.ts,
// cache-summary.ts, the editors' link and slug lines): the steps of a running
// publication, why it waits, what stopped it and what its history says.
//
// English is here, and not read from the catalog, so a browser bundle and a
// server check get these sentences and nothing else. The portal's catalog
// (i18n/catalogs/en/core.json) repeats them as the source of the other
// languages, and a test keeps the two the same. Pass a translator of the
// `core.publish.` and `core.common.` messages to get another language.
import { translate, type Catalog } from '@typeroll/shared';

export const PUBLISHING_ENGLISH = {
  'core.common.field_required': '{label} is required.',
  'core.common.slug.empty': 'Enter a slug.',
  'core.common.slug.too_long': 'Use at most {max} characters.',
  'core.common.slug.slashes': 'A slug is one part of the address, without slashes.',
  'core.common.slug.format': 'Use lowercase letters, digits and hyphens, for example “{example}”.',
  'core.common.slug.reserved': '“{slug}” is reserved for the homepage.',
  'core.publish.deploy_failed': 'Deploy failed',
  'core.publish.link_refused': 'Publishing is refused until this link is fixed.',
  'core.publish.phase.activating_address': 'Activating your address',
  'core.publish.phase.activating_host': 'Activating {host}',
  'core.publish.phase.waiting_for_host': 'Waiting for {host} to become active',
  'core.publish.phase.other_builds.one': 'Waiting for {count} other build',
  'core.publish.phase.other_builds.other': 'Waiting for {count} other builds',
  'core.publish.phase.other_builds_unknown': 'Waiting for other builds',
  'core.publish.phase.build_agent': 'Waiting for the build agent',
  'core.publish.phase.waiting_to_start': 'Waiting to start',
  'core.publish.queue.previous': 'This publication starts when the one before it has finished, and includes everything saved until then. You can keep working or leave this page.',
  'core.publish.queue.other_builds.one': 'The sites of your organization share one build queue, and {count} other build is ahead of this one, possibly for another site.',
  'core.publish.queue.other_builds.other': 'The sites of your organization share one build queue, and {count} other builds are ahead of this one, possibly for another site.',
  'core.publish.queue.other_builds_unknown': 'The sites of your organization share one build queue, and other builds are ahead of this one, possibly for another site.',
  'core.publish.queue.build_agent': 'Waiting for the build agent on your computer to start the build. If it does not start soon, {provider} builds the site instead.',
  'core.publish.queue.provider': 'Waiting for {provider} to start the build.',
  'core.publish.queue.waited_minutes': 'It has waited {minutes} min.',
  'core.publish.queue.waited_hours': 'It has waited {hours} h.',
  'core.publish.queue.waited_hours_minutes': 'It has waited {hours} h {minutes} min.',
  'core.publish.queue.starts_itself': 'It starts on its own; you can keep working or leave this page.',
  'core.publish.notice.activating': 'Your site address {host} is being activated. This usually takes a few minutes; the publication finishes on its own.',
  'core.publish.notice.secure_activating': '{host} shows the site, and its secure connection is still being activated at the hosting provider, so a browser may not open it yet. This usually takes a few minutes; the publication finishes on its own.',
  'core.publish.notice.unconfirmed': '{host} shows the site, but the hosting provider had not confirmed its secure connection when the publication finished. If a browser cannot open it yet, try again in a few minutes.',
  'core.publish.notice.not_active': '{host} is not active at the hosting provider yet, so it does not show the site. The publication keeps checking on its own.',
  'core.publish.notice.settings_link': 'What to check in Publishing settings',
  'core.publish.error.problems.one': 'The site was not published: one problem needs fixing first. The live site has not changed.',
  'core.publish.error.problems.other': 'The site was not published: {count} problems need fixing first. The live site has not changed.',
  'core.publish.error.pictures.one': 'The site was not published: one picture cannot be read. The live site has not changed.',
  'core.publish.error.pictures.other': 'The site was not published: {count} pictures cannot be read. The live site has not changed.',
  'core.publish.error.picture': '{filename} cannot be read. Its file is probably damaged or incomplete.',
  'core.publish.error.picture_action': 'Replace the picture in the media library, or choose another one where it is used and save. Then publish again.',
  'core.publish.error.open_picture': 'Open the picture',
  'core.publish.error.address_not_activated': 'Your site address {host} could not be activated in time. Publish again to retry.',
  'core.publish.error.host_not_active': '{host} is not active at the hosting provider, so the publication stopped.',
  'core.publish.issue.link_missing': 'A link points to {target}, but no published page has that address.',
  'core.publish.issue.link_missing_unnamed': 'A link points to an address, but no published page has that address.',
  'core.publish.issue.link_missing_action': 'Change the link, or create and publish a page at that address.',
  'core.publish.issue.image_link': 'An image link to {target} has no text that says where it goes.',
  'core.publish.issue.image_link_unnamed': 'An image link has no text that says where it goes.',
  'core.publish.issue.image_link_action': 'Add alt text to the image, or a label to the link.',
  'core.publish.issue.breadcrumb': 'The breadcrumb trail of this page does not match the page addresses.',
  'core.publish.issue.breadcrumb_action': 'Check the address of this page and of the pages above it, then publish again.',
  'core.publish.issue.canonical': 'The canonical address of this page does not match where it is published.',
  'core.publish.issue.canonical_action': 'Check the canonical URL in the page’s SEO settings.',
  'core.publish.plan.media_preparation_stopped': 'Image preparation in the background stopped, so this publication prepares the remaining images itself. That takes longer; there is nothing you need to do.',
  'core.publish.status.live_unverified': 'Live · final check incomplete',
  'core.publish.status.test_build': 'Test build finished',
  'core.publish.status.cache_warning': 'Published · cache warning',
  'core.publish.status.address_unconfirmed': 'Published · address not confirmed',
  'core.publish.status.published': 'Published',
  'core.publish.status.not_published': 'Not published',
  'core.publish.status.publishing': 'Publishing',
  'core.publish.target.nothing': 'nothing was uploaded',
  'core.publish.target.staging': 'staging',
  'core.publish.target.live': 'live website',
  'core.publish.target.test': 'test address',
  'core.publish.by.scheduled': 'scheduled',
  'core.publish.by.api_named': '{name}, through the API',
  'core.publish.by.api': 'started through the API',
  'core.publish.by.workflow': 'started by a workflow',
  'core.publish.by.system': 'started automatically',
  'core.publish.by.domain': 'domain setup',
  'core.publish.cache.missing': 'No previous render cache was available.',
  'core.publish.cache.too_large': 'The previous render cache exceeded its size limit.',
  'core.publish.cache.invalid': 'The previous render cache was incompatible or invalid.',
  'core.publish.cache.renderer_changed': 'Rendering code or dependencies changed.',
  'core.publish.cache.inputs_changed': 'Shared rendering inputs changed.',
  'core.publish.cache.runtime_changed': 'The build environment changed.',
  'core.publish.cache.transfer_failed': 'The previous render cache could not be transferred and verified.',
  'core.publish.cache.partial': 'The cache keeps {retained} routes; {omitted} routes exceeded its budget and will render again.',
  'core.publish.cache.not_saved': 'The build succeeded, but its render cache could not be saved for the next build.',
  'core.publish.cache.saved': 'Render cache saved for {routes} routes.',
  'core.publish.forecast.automatic': 'Build forecast: a compatible previous build is recorded. The build checks its cache file and each route before reusing HTML.',
  'core.publish.forecast.unknown': 'Build forecast: cache reuse cannot be determined yet. The build reports the actual result.',
  'core.publish.forecast.full': 'Build forecast: full HTML render ({reason}).',
  'core.publish.forecast.reason.cache_missing': 'no previous render cache',
  'core.publish.forecast.reason.cache_object_missing': 'the cache file is missing',
  'core.publish.forecast.reason.cache_expired': 'the cache expired',
  'core.publish.forecast.reason.cache_too_large': 'the cache exceeds its size limit',
  'core.publish.forecast.reason.cache_empty': 'the cache has no retained routes',
  'core.publish.forecast.reason.cache_account_changed': 'the storage account changed',
  'core.publish.forecast.reason.renderer_changed': 'rendering code or dependencies changed',
  'core.publish.forecast.reason.global_inputs_changed': 'shared rendering inputs changed',
  'core.publish.forecast.reason.none': 'no reusable baseline',
} as const satisfies Catalog;

type CatalogKey = keyof typeof PUBLISHING_ENGLISH;
/** A key of these words; a plural text is asked for by its base key (`key.one` / `key.other`) with `count`. */
export type PublishingKey = CatalogKey | (CatalogKey extends infer Key ? Key extends `${infer Base}.${'one' | 'other'}` ? Base : never : never);

/** A translator of these words: the portal's catalogs on the server, a component's `labels` in the browser. */
export type PublishingT = (key: PublishingKey, values?: Readonly<Record<string, string | number>>) => string;

const ENGLISH: Catalog = PUBLISHING_ENGLISH;
/** English, which is what every caller without a translator reads. */
export const englishPublishing: PublishingT = (key, values) => translate({ en: ENGLISH }, 'en', key, values);

// Where a page's address comes from and what a valid slug is. Pure, so the
// portal's address form and the server check share one rule.

import { contentPagePath, slugify, type ContentType, type Page, type PageRecord } from '@typeroll/shared';

/** Where a page's public address comes from, which decides what the person can change. */
export type PageAddressSource = 'home' | 'slug' | 'path' | 'fields' | 'none';

export interface PageAddressInfo {
  /** The page's address, or null when it has no public page. */
  address: string | null;
  source: PageAddressSource;
  /** For a slug address: the address with `{slug}` where the slug goes. */
  pattern?: string;
}

/** A slug is one lowercase URL segment: letters, digits and single hyphens. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const MARKER = 'typeroll-slug-marker';

export function pageAddressInfo(page: PageRecord, type: ContentType): PageAddressInfo {
  const address = contentPagePath(page, type);
  if (address === null) return { address, source: 'none' };
  if (address === '/') return { address, source: 'home' };
  if (page.path) return { address, source: 'path' };
  // The slug routes this page when another slug gives another address.
  const probe = contentPagePath({ ...page, slug: MARKER }, type);
  return probe && probe !== address && probe.includes(MARKER)
    ? { address, source: 'slug', pattern: probe.replace(MARKER, '{slug}') }
    : { address, source: 'fields' };
}

/** The slug check the address form and the server share; null when valid. */
export function slugError(slug: string): string | null {
  if (!slug) return 'Enter a slug.';
  if (slug.length > 80) return 'Use at most 80 characters.';
  if (slug.includes('/')) return 'A slug is one part of the address, without slashes.';
  if (!SLUG_PATTERN.test(slug)) return `Use lowercase letters, digits and hyphens, for example “${slugify(slug) || 'new-page'}”.`;
  if (slug === 'home' || slug === 'index') return `“${slug}” is reserved for the homepage.`;
  return null;
}

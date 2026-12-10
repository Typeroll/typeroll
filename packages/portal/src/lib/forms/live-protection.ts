// What a publication's forms carry, recorded on the version when it goes
// live. The submit endpoint reads it from the main version: from render
// version 35 published forms send a per-page-view ticket, so a post without
// one is kept as spam; and pages that carry the site's own Turnstile widget
// require its answer (lib/forms/turnstile.ts).

import { resolveRenderVersion, type SiteVersion } from '@typeroll/shared';

export interface PublicationFormProtection {
  form_render_version?: number;
  form_turnstile_site_key?: string | null;
}

/** The form protection a frozen publication renders. */
export function publicationFormProtection(frozen: { settings?: { render_version?: unknown } | null; forms?: Array<{ turnstile_site_key?: unknown }> | null } | null | undefined): Required<PublicationFormProtection> {
  const key = (frozen?.forms ?? []).map((form) => form.turnstile_site_key).find((value): value is string => typeof value === 'string' && value.length > 0);
  return { form_render_version: resolveRenderVersion(frozen?.settings?.render_version), form_turnstile_site_key: key ?? null };
}

/**
 * The version fields for a publication that just went live. A publication
 * frozen before this was recorded reads as "unknown": no ticket required and
 * no widget recorded (forms then rely on the content checks).
 */
export function liveFormProtection(publication: PublicationFormProtection | null | undefined): Pick<SiteVersion, 'last_deployed_render_version' | 'last_deployed_turnstile_site_key'> {
  const recorded = typeof publication?.form_render_version === 'number';
  return {
    last_deployed_render_version: recorded ? publication!.form_render_version! : null,
    last_deployed_turnstile_site_key: recorded ? publication!.form_turnstile_site_key ?? null : null,
  };
}

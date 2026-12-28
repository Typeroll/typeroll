import { BREAKPOINT_ORDER, footerSpacingError } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { isDesignSettingsSection, isSiteSettingsSection, scopedSettings } from '../../../../lib/site-settings-sections';
import { vstore } from '../../../../lib/version-store';
import { requireSiteAccess, requirePermission, requireDesign } from '../../../../lib/access';
import { getStore } from '../../../../lib/datastore';
import { siteFontsErrors, contentWidthsError, siteTimeZone, timeZoneError, TOKEN_SCALES, TYPOGRAPHY_DEFAULTS, typographyError, designScalesError, responsiveBreakpointsError, seoReviewError, externalRoutesError, defaultSiteSettings, normalizeIframeAllowedHosts, paths, isOnColorValue, ON_COLOR_TOKENS, THEME_COLOR_KEYS, themeColorError, COOKIE_CONSENT_LABEL_KEYS, COOKIE_CONSENT_MANAGE_BUTTONS, normalizeCookieConsentLabels } from '@typeroll/shared';
import type { SiteSettings } from '@typeroll/shared';
import { normalizeOrganization, normalizeStagingUrl, normalizeTwitterHandle } from '../../../../lib/site-settings-fields';
import { fontSettingsWarnings, listSiteFonts } from '../../../../lib/fonts/font-library';
import { handoverWriteErrors, normalizedHandover } from '../../../../lib/site-handover-write';
import { parseSiteLanguage } from '../../../../lib/site-create-input';

export const POST: APIRoute = async ({ request, cookies, params, redirect, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { session, site, versionId, owner_org_id } = guard.value;

  const form = await request.formData();
  const section = form.get('settings_section');
  if (section !== null && !isSiteSettingsSection(section)) return new Response('Unknown settings section.', { status: 400 });
  // The design and general sections (colours, fonts, typography, scales,
  // widths, logo and icons) are design work: administrators and builders.
  // Every other section, and a save of the whole form, stays with
  // administrators: SEO policy, publishing, integrations, scripts and access.
  const check = section !== null && isDesignSettingsSection(section) ? requireDesign(guard.value) : requirePermission(guard.value, 'admin');
  if (!check.ok) return check.response;
  const includesSection = (id: string) => section === null || section === id;
  const store = getStore();
  const existing =
    (await vstore.settings(owner_org_id, site.id, versionId)) ?? defaultSiteSettings;

  // Flatten dotted form keys (e.g. colors.primary) into nested objects.
  const colors = { ...existing.colors };
  const fonts = { ...existing.fonts };

  // sameAs is one URL per line in the textarea.
  const organization = normalizeOrganization({
    name: String(form.get('organization.name') ?? ''),
    logo: String(form.get('organization.logo') ?? ''),
    same_as: String(form.get('organization.same_as') ?? '').split(/\r?\n/),
  });

  // Cookie consent — gated on the enabled checkbox. When unchecked we drop
  // the whole block so the renderer's `cookie_consent?.enabled === true`
  // check short-circuits. Script content is trusted like scripts_head:
  // admin-only via requirePermission('admin') above (the v1 settings PATCH
  // applies the same check), never exposed to the chat AI's
  // update_site_settings tool surface.
  const ccEnabled = form.get('cookie_consent.enabled') === 'on';
  const cookie_consent = ccEnabled
    ? {
        enabled: true,
        text: String(form.get('cookie_consent.text') ?? '') || undefined,
        privacy_policy_url: String(form.get('cookie_consent.privacy_policy_url') ?? '').trim() || undefined,
        scripts_necessary: String(form.get('cookie_consent.scripts_necessary') ?? '') || undefined,
        scripts_optional: String(form.get('cookie_consent.scripts_optional') ?? '') || undefined,
        reload_after_consent: form.get('cookie_consent.reload_after_consent') === 'on',
        // An empty choice stores nothing, so the render version's default applies
        // (the footer link from render version 19, the floating button before).
        manage_button: COOKIE_CONSENT_MANAGE_BUTTONS.find((value) => value === form.get('cookie_consent.manage_button')),
        labels: normalizeCookieConsentLabels(Object.fromEntries(
          COOKIE_CONSENT_LABEL_KEYS.map((key) => [key, String(form.get(`cookie_consent.labels.${key}`) ?? '')]),
        )).labels,
      }
    : undefined;
  const iframeHostCheck = normalizeIframeAllowedHosts(
    String(form.get('iframe_allowed_hosts') ?? '').split(/\r?\n/).map((host) => host.trim()).filter(Boolean),
  );
  if (includesSection('advanced') && iframeHostCheck.invalid.length) {
    return new Response(`Invalid iframe hostnames: ${iframeHostCheck.invalid.join(', ')}`, { status: 400 });
  }

  const lines = (key: string) => String(form.get(key) ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const external_routes = form.has('external_routes') ? lines('external_routes').map(line => {
    const divider = line.indexOf('|');
    return { path: (divider < 0 ? line : line.slice(0, divider)).trim(), owner: divider < 0 ? '' : line.slice(divider + 1).trim() };
  }) : existing.external_routes;
  const routesError = externalRoutesError(external_routes);
  if (includesSection('seo') && routesError) return new Response(routesError, { status: 400 });
  const seo_review = {
    forbidden_markers: lines('seo_review.forbidden_markers'),
    notes: lines('seo_review.notes'),
    claims: lines('seo_review.claims').map(line => { const divider = line.indexOf('|'); return { phrase: divider < 0 ? line : line.slice(0, divider).trim(), guidance: divider < 0 ? '' : line.slice(divider + 1).trim() }; }),
  };
  const reviewError = seoReviewError(seo_review);
  if (includesSection('seo') && reviewError) return new Response(reviewError, { status: 400 });
  const responsive_breakpoints = form.has('responsive_breakpoints.tablet')
    ? Object.fromEntries(['tablet', 'laptop', 'desktop', 'wide'].map(name => [name, Number(form.get(`responsive_breakpoints.${name}`))])) as NonNullable<SiteSettings['responsive_breakpoints']>
    : existing.responsive_breakpoints;
  const breakpointError = responsiveBreakpointsError(responsive_breakpoints);
  if (includesSection('design') && breakpointError) return new Response(breakpointError, { status: 400 });
  const agentInstructions = form.has('agent_instructions') ? String(form.get('agent_instructions') || '') : existing.agent_instructions;
  if (includesSection('access') && agentInstructions && agentInstructions.length > 12000) return new Response('Agent instructions must be at most 12000 characters.', { status: 400 });
  // Empty fields keep the default width; a site stores only the widths it changes.
  const footerEntries = BREAKPOINT_ORDER.flatMap(bp => { const value = String(form.get(`footer_spacing.${bp}`) ?? '').trim(); return value ? [[bp, /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value]] : []; });
  const footer_spacing = footerEntries.length ? Object.fromEntries(footerEntries) as SiteSettings['footer_spacing'] : undefined;
  if (includesSection('design') && footer_spacing !== undefined) { const error = footerSpacingError(footer_spacing); if (error) return new Response(error, { status: 400 }); }
  const footerMinimumEntries = BREAKPOINT_ORDER.flatMap(bp => { const value = String(form.get(`footer_min_spacing.${bp}`) ?? '').trim(); return value ? [[bp, /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value]] : []; });
  const footer_min_spacing = footerMinimumEntries.length ? Object.fromEntries(footerMinimumEntries) as SiteSettings['footer_min_spacing'] : undefined;
  if (includesSection('design') && footer_min_spacing !== undefined) { const error = footerSpacingError(footer_min_spacing); if (error) return new Response(error, { status: 400 }); }
  const contentWidthEntries = (['narrow', 'normal', 'wide'] as const).flatMap(key => {
    const value = String(form.get(`content_widths.${key}`) ?? '').trim();
    return value ? [[key, Number(value)] as const] : [];
  });
  const content_widths = contentWidthEntries.length ? Object.fromEntries(contentWidthEntries) : undefined;
  if (includesSection('design') && content_widths) { const error = contentWidthsError(content_widths); if (error) return new Response(error, { status: 400 }); }
  // General sends a language choice and, optionally, a tag that replaces it
  // (en-GB, de-CH). A save without either keeps the site's language.
  const languageInput = String(form.get('language_tag') ?? '').trim() || String(form.get('language') ?? '').trim();
  let language = existing.language;
  if (languageInput) {
    const parsed = parseSiteLanguage(languageInput);
    if (parsed.error === undefined) language = parsed.language;
    else if (includesSection('general')) return new Response(parsed.error, { status: 400 });
  }
  const next: SiteSettings = {
    ...existing,
    responsive_breakpoints,
    agent_instructions: agentInstructions,
    site_name: String(form.get('site_name') ?? existing.site_name),
    tagline: String(form.get('tagline') ?? '') || undefined,
    logo: String(form.get('logo') ?? '') || undefined,
    favicon: String(form.get('favicon') ?? '') || undefined,
    apple_touch_icon: String(form.get('apple_touch_icon') ?? '') || undefined,
    icon_192: String(form.get('icon_192') ?? '') || undefined,
    trailing_slash: ['always', 'never', 'ignore'].includes(String(form.get('trailing_slash')))
      ? String(form.get('trailing_slash')) as 'always' | 'never' | 'ignore'
      : 'always',
    iframe_allowed_hosts: iframeHostCheck.hosts,
    // Checked: approved raw HTML blocks may be added to Pages.
    allow_html_block: form.get('allow_html_block') === 'on',
    default_seo_suffix: String(form.get('default_seo_suffix') ?? '') || undefined,
    default_meta_description: String(form.get('default_meta_description') ?? '') || undefined,
    image_sizes_default: String(form.get('image_sizes_default') ?? '') || undefined,
    default_og_image: String(form.get('default_og_image') ?? '') || undefined,
    language,
    twitter_handle: normalizeTwitterHandle(String(form.get('twitter_handle') ?? '')),
    organization,
    scripts_head: String(form.get('scripts_head') ?? '') || undefined,
    scripts_body_end: String(form.get('scripts_body_end') ?? '') || undefined,
    robots_txt: String(form.get('robots_txt') ?? '') || undefined,
    // allow_all is the default and is stored as an absent value.
    ai_crawler_policy: ['no_training', 'block_all'].includes(String(form.get('ai_crawler_policy')))
      ? String(form.get('ai_crawler_policy')) as 'no_training' | 'block_all'
      : undefined,
    // static is the default and is stored as an absent value.
    header_behavior: ['sticky', 'reveal_on_scroll_up'].includes(String(form.get('header_behavior')))
      ? String(form.get('header_behavior')) as 'sticky' | 'reveal_on_scroll_up'
      : undefined,
    // files is the default and is stored as an absent value.
    stylesheet_delivery: form.get('stylesheet_delivery') === 'inline' ? 'inline' : undefined,
    // medium is the default and is stored as an absent value.
    date_format: ['long', 'numeric', 'iso'].includes(String(form.get('date_format'))) ? String(form.get('date_format')) : undefined,
    // Never empty: an empty or unknown value keeps the zone the site has (or the usual one for its language).
    // A save without the field (another section) keeps the zone as it is.
    time_zone: (() => { if (!form.has('time_zone')) return existing.time_zone; const value = String(form.get('time_zone') ?? '').trim(); return value && !timeZoneError(value) ? value : siteTimeZone({ time_zone: existing.time_zone, language }); })(),
    content_widths,
    footer_spacing,
    footer_min_spacing,
    // full is the default and is stored as an absent value.
    motion: form.get('motion') === 'reduced' ? 'reduced' : undefined,
    sitewide_noindex: form.get('sitewide_noindex') === 'on',
    seo_review,
    external_routes,
    sitewide_nofollow: form.get('sitewide_nofollow') === 'on',
    cookie_consent,
    colors,
    fonts,
  };

  for (const key of THEME_COLOR_KEYS) {
    const v = form.get(`colors.${key}`);
    if (typeof v !== 'string' || !v) continue;
    const error = themeColorError(key, v);
    if (error) return new Response(error, { status: 400 });
    colors[key] = v;
  }
  // Text on theme colours: "auto" clears the choice, "custom" stores the picked colour.
  for (const key of ON_COLOR_TOKENS) {
    const mode = form.get(`colors.${key}.mode`);
    const value = form.get(`colors.${key}`);
    if (mode === 'auto') delete colors[key];
    else if (mode === 'custom' && includesSection('design')) {
      if (!isOnColorValue(value)) return new Response(`colors.${key} must be a hex colour such as #ffffff`, { status: 400 });
      colors[key] = value.trim();
    }
  }
  const headingFont = form.get('fonts.heading');
  if (typeof headingFont === 'string' && headingFont) fonts.heading = headingFont;
  const bodyFont = form.get('fonts.body');
  if (typeof bodyFont === 'string' && bodyFont) fonts.body = bodyFont;
  const sizeBase = form.get('fonts.size_base');
  if (typeof sizeBase === 'string' && sizeBase) {
    const value = Number(sizeBase);
    if (!Number.isFinite(value) || value < 12 || value > 24) return new Response('Base font size must be from 12 to 24px.', {status:400});
    fonts.size_base = value;
  }
  const smoothing = form.get('fonts.smoothing');
  if (smoothing === 'auto' || smoothing === 'antialiased') fonts.smoothing = smoothing;
  else if (smoothing === '') delete fonts.smoothing;
  const headingWrap = form.get('fonts.heading_wrap');
  if (headingWrap === 'wrap' || headingWrap === 'balance') fonts.heading_wrap = headingWrap;
  else if (headingWrap === '') delete fonts.heading_wrap;
  const delivery = form.get('fonts.delivery');
  if (delivery === 'google') fonts.delivery = 'google';
  else if (delivery === 'self_hosted' || delivery === '') delete fonts.delivery;

  if (includesSection('design') && form.has('colors.surface_hover')) {
    const hover = String(form.get('colors.surface_hover') ?? '').trim();
    if (hover && !/^#[a-fA-F0-9]{3}(?:[a-fA-F0-9]{3})?$/.test(hover)) return new Response('Surface hover must be a hex colour or empty for automatic.', { status: 400 });
    if (hover) colors.surface_hover = hover; else delete colors.surface_hover;
  }
  if (includesSection('design') && form.has('fonts.mono')) {
    const mono = String(form.get('fonts.mono') ?? '').trim();
    if (mono) fonts.mono = mono; else delete fonts.mono;
  }
  // Display and accent roles (render version 15): empty uses the heading and body family.
  for (const role of ['display', 'accent'] as const) {
    if (!includesSection('design') || !form.has(`fonts.${role}`)) continue;
    const family = String(form.get(`fonts.${role}`) ?? '').trim();
    if (family) fonts[role] = family; else delete fonts[role];
  }
  // fonts.services (FontService[]) and fonts.load ({ role: { weights, italic } }) arrive as JSON; empty clears.
  for (const key of ['services', 'load'] as const) {
    if (!includesSection('design') || !form.has(`fonts.${key}`)) continue;
    const raw = String(form.get(`fonts.${key}`) ?? '').trim();
    if (!raw) { delete fonts[key]; continue; }
    try { (fonts as Record<string, unknown>)[key] = JSON.parse(raw); } catch { return new Response(`fonts.${key} must be JSON.`, { status: 400 }); }
    if (key === 'services' && Array.isArray(fonts.services) && !fonts.services.length) delete fonts.services;
  }
  // Validate what this save changes; a family saved before the font library keeps working.
  const changedFonts = Object.fromEntries((['heading', 'body', 'mono', 'display', 'accent', 'load', 'services'] as const)
    .filter(key => JSON.stringify((fonts as Record<string, unknown>)[key]) !== JSON.stringify((existing.fonts as Record<string, unknown> | undefined)?.[key]))
    .map(key => [key, (fonts as Record<string, unknown>)[key]]));
  const fontErrors = siteFontsErrors(changedFonts);
  if (fontErrors.length) return new Response(fontErrors.join(' '), { status: 400 });
  if (includesSection('design') && form.has('design_scales.type_size.xs')) {
    let scales;
    try { scales = Object.fromEntries(Object.entries(TOKEN_SCALES).map(([scale, steps]) => [scale, Object.fromEntries(Object.keys(steps).flatMap(step => {
      const value = String(form.get(`design_scales.${scale}.${step}`) ?? '').trim();
      return value ? [[step, value.startsWith('{') ? JSON.parse(value) : value]] : [];
    }))])); } catch { return new Response('Scale maps must be valid JSON.', { status: 400 }); }
    const error = designScalesError(scales);
    if (error) return new Response(error, { status: 400 });
    next.design_scales = scales;
  }
  if (includesSection('design') && form.has('typography.rhythm')) {
    const typography: Record<string, number | 'none'> = Object.fromEntries(Object.keys(TYPOGRAPHY_DEFAULTS).map(key => [key, Number(form.get(`typography.${key}`))]));
    // "No limit": prose has no reading measure and fills its column.
    if (form.get('typography.line_length_none')) typography.line_length = 'none';
    const error = typographyError(typography);
    if (error) return new Response(error, { status: 400 });
    next.typography = typography;
  }
  const settingsPath = paths.settings(owner_org_id, site.id, versionId);
  if (section === null) await store.setDoc(settingsPath, next as unknown as Record<string, unknown>);
  else if (section !== 'publishing') {
    // A second editor or agent may save another section while this request runs.
    // Replace atomically so cleared optional fields disappear without losing those edits.
    const patch = scopedSettings(next, section);
    // Language and time zone are written only when this request sends them, so
    // a form without them never restores values read earlier.
    if (!languageInput) delete patch.language;
    if (!form.has('time_zone')) delete patch.time_zone;
    let saved = false;
    for (let attempt = 0; attempt < 3 && !saved; attempt++) {
      const current = await store.getDoc<SiteSettings>(settingsPath);
      saved = await store.compareAndReplaceDoc(settingsPath, current, { ...existing, ...current, ...patch });
    }
    if (!saved) return new Response('Settings changed while saving. Your edits are still here; try saving again.', { status: 409 });
  }

  // Staging URL lives on the Site doc, not in versioned settings (so a
  // branch can't reroute it). The `domain` field is owned by the
  // dedicated lifecycle service now — /api/sites/{siteId}/domain — and
  // is NOT accepted here. Submitting a `domain` form field through this
  // endpoint is silently ignored. See docs/domain-lifecycle-plan.md.
  const siteUpdate: Record<string, unknown> = {};
  const stagingRaw = form.get('staging_url');
  if (includesSection('publishing') && typeof stagingRaw === 'string') siteUpdate.staging_url = normalizeStagingUrl(stagingRaw);
  if (Object.keys(siteUpdate).length > 0) {
    await store.updateDoc(paths.site(owner_org_id, site.id), siteUpdate);
  }

  if (request.headers.get('accept') === 'application/json') {
    const warnings = includesSection('design') ? fontSettingsWarnings(fonts, await listSiteFonts(owner_org_id, site.id)) : [];
    return Response.json({ saved: true, section, ...(warnings.length ? { warnings } : {}) });
  }
  return redirect(`/app/sites/${site.id}/settings${section ? `?section=${section}&saved=1` : ''}`);
};

/**
 * PATCH { handover } — the site's handover (shared/src/site-handover.ts),
 * replaced whole; null removes it. Design rights (administrators and
 * builders), as in the v1 settings PATCH.
 */
export const PATCH: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const check = requireDesign(guard.value);
  if (!check.ok) return check.response;
  const { site, versionId, owner_org_id } = guard.value;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'JSON object required' }, { status: 400 });
  const other = Object.keys(body).filter(key => key !== 'handover');
  if (other.length || body.handover === undefined) return Response.json({ error: `This route writes the handover only${other.length ? `; unknown: ${other.join(', ')}` : ''}` }, { status: 400 });
  const ctx = { orgId: owner_org_id, siteId: site.id, versionId };
  const errors = await handoverWriteErrors(ctx, body.handover);
  if (errors.length) return Response.json({ error: errors.join('; '), details: { errors } }, { status: 400 });
  const handover = normalizedHandover(body.handover);
  await vstore.writeSettings(owner_org_id, site.id, versionId, { handover });
  return Response.json({ saved: true, handover: handover ?? null });
};

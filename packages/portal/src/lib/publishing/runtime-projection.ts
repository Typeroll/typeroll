import { paths, type Form, type Site, type SiteApps } from '@typeroll/shared';
import { getStore } from '../datastore';
import { publicAppsSnapshot } from '../apps/config';
import { appDefsFor } from '../apps/registry';
import { buildExtensionRuntimeSnapshot } from '../extensions/runtime-snapshot';
import { formEmbedInfo, formFailureReportUrl, POW_BITS } from '../forms-signing';
import { resolveAppFormEndpoint } from '../apps/form-endpoint';
import { parsePublicHttpsUrl } from '../extensions/public-http';
import { publicTurnstileSiteKey } from '../forms/turnstile';

/** Reuse the same public runtime contracts as preview. No action credentials cross this boundary. */
export async function publicationRuntime(orgId: string, siteId: string, versionId = 'main',
  resolvedExtensions?: Awaited<ReturnType<typeof buildExtensionRuntimeSnapshot>>) {
  const store = getStore();
  const [storedApps, storedForms, extensions, site] = await Promise.all([
    store.getDoc<SiteApps>(paths.apps(orgId, siteId)), store.listDocs<Form>(paths.forms(orgId, siteId)),
    resolvedExtensions ?? buildExtensionRuntimeSnapshot(orgId, siteId, { reconcileBlocks: false, strict: true, versionId }),
    store.getDoc<Site>(paths.site(orgId, siteId)),
  ]);
  const apps = publicAppsSnapshot(storedApps ?? undefined, await appDefsFor(orgId));
  if (apps.apps?.analytics?.enabled) {
    const { analyticsEventEmbedInfo } = await import('../apps/analytics-events');
    apps.apps.analytics.config = { ...apps.apps.analytics.config, ...analyticsEventEmbedInfo(orgId, siteId) };
  }
  const turnstileSiteKey = publicTurnstileSiteKey(site);
  // Where a Core form's failure reports also go (render version 45); an app's endpoint gets none.
  const reportUrl = formFailureReportUrl();
  const forms = await Promise.all(storedForms.map(async form => {
    const endpoint = await resolveAppFormEndpoint(form, { orgId, siteId, portalUrl: (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '') }) ||
      { ...formEmbedInfo(orgId, siteId, form.id), pow_bits: POW_BITS, ...(turnstileSiteKey ? { turnstile_site_key: turnstileSiteKey } : {}), ...(reportUrl ? { report_url: reportUrl } : {}) };
    parsePublicHttpsUrl(endpoint.submit_url);
    return { id: form.id, name: form.name, kind: form.kind, submit_text: form.submit_text, success_message: form.success_message, success_redirect_url: form.success_redirect_url,
      styles: form.styles, steps: form.steps, target: form.target, allow_back: form.allow_back, show_progress: form.show_progress, required_marker: form.required_marker,
      // The renderer marks a form with live choices from this list; the browser then asks
      // /api/forms/options, which reads the stored sources. Only field names are published.
      ...(form.option_sources?.length ? { option_sources: form.option_sources.map(source => ({ field: source.field })) } : {}), ...endpoint };
  }));
  const dependencies = [
    ...forms.map(form => ({ kind: 'forms', id: form.id, endpoint: form.submit_url })),
    ...extensions.installations.map(installation => ({ kind: 'extension', id: installation.extension_id, version: installation.version,
      ...(installation.api ? { endpoint: installation.api.base_url } : {}) })),
    ...Object.keys(apps.apps ?? {}).map(id => ({ kind: 'app', id })),
  ];
  return { apps, forms, extensions, dependencies };
}

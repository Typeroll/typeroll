import { logSkipped } from '../../../../../../lib/runtime/error-log';
import { resolveAppFormEndpoint, installedFormEmbedInfo, validInstallationFormTarget } from '../../../../../../lib/apps/form-endpoint';
// GET    /api/v1/sites/{siteId}/forms/{formId}
// PATCH  /api/v1/sites/{siteId}/forms/{formId}
// DELETE /api/v1/sites/{siteId}/forms/{formId}

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { parsePartialTtlDays } from '../../../../../../lib/forms/partial-ttl';
import { noWritableFieldsError } from '../../../../../../lib/api-body';
import { getStore } from '../../../../../../lib/datastore';
import { extensionIssuer } from '../../../../../../lib/extensions/auth';
import { paths, fieldsToSteps, formStepWarnings, safeFormRedirectUrl, validateFormConversionSetting, formConversionWarnings, resolveRenderVersion } from '@typeroll/shared';
import type { Form, FormField, SiteApps } from '@typeroll/shared';

import { applyFormNavigation, STEPS_ERROR, validateFields, validateFormNavigation, validSteps } from '../../../../../../lib/forms-admin';
import { formActionsPermission, formActionsView, validateFormActionsInput } from '../../../../../../lib/form-actions-api';
import { formEmailTemplateWarnings } from '../../../../../../lib/email/unescaped-values';
import { deleteAllFormSubmissions } from '../../../../../../lib/form-submissions';
import { requireApiSiteCapability } from '../../../../../../lib/site-authority';
import { livePagesReportFailures, readFormDeliveryFailures } from '../../../../../../lib/forms/delivery-failures';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const formId = params.formId;
  if (!formId) return apiError('Missing formId');
  const doc = await getStore().getDoc<Form>(`${paths.forms(ctx.orgId, ctx.siteId)}/${formId}`);
  if (!doc) return apiError('Not found', 404);
  // submit_token + submit_url are what an agent needs to embed a working
  // form: hidden `_token` input + absolute action URL. The token is stable
  // until FORMS_HMAC_SECRET rotates, so baking it into static HTML is fine.
  // An admin is told about triple braces in an email template (lib/email/unescaped-values.ts).
  const warnings = formActionsPermission(ctx) === 'admin' ? formEmailTemplateWarnings(doc.actions) : [];
  // Visitors who could not send the form (lib/forms/delivery-failures.ts). Like
  // submission counts, not for an installation credential.
  const deliveryFailures = ctx.extensionIdentity ? null : {
    ...await readFormDeliveryFailures(ctx.orgId, ctx.siteId, formId),
    reported_by_live_pages: await livePagesReportFailures(ctx.orgId, ctx.siteId),
  };
  return apiResponse(ctx, { form: { ...doc, actions: formActionsView(doc, formActionsPermission(ctx)) }, ...await installedFormEmbedInfo(ctx.orgId, ctx.siteId, doc),
    ...(deliveryFailures ? { delivery_failures: deliveryFailures } : {}), ...(warnings.length ? { warnings } : {}) });
};

export const PATCH: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const formId = params.formId;
  if (!formId) return apiError('Missing formId');
  const store = getStore();
  const existing = await store.getDoc<Form>(`${paths.forms(ctx.orgId, ctx.siteId)}/${formId}`);
  if (!existing) return apiError('Not found', 404);
  const body = (await request.json().catch(() => null)) as Partial<Form> | null;
  if (!body) return apiError('Invalid JSON body');

  // An installation changes only forms that are its own or nobody's. A form
  // bound to another installation belongs to that provider.
  const caller = ctx.extensionIdentity?.installationId;
  if (caller && existing.target && existing.target.installation_id !== caller) {
    return apiError('A provider may change only its own forms', 403);
  }
  const update: Partial<Form> = {};
  if (body.target !== undefined) {
    if (ctx.permission !== 'admin') return apiError('Admin permission required', 403);
    if (caller && body.target?.installation_id !== caller) return apiError('A provider may bind only its own forms', 403);
    // Taking over an existing site form would let the provider run the
    // owner's configured email and webhook actions (forms:execute) with data
    // of its choosing. A provider binds a form it creates, or an unbound
    // form without actions; an administrator binds any other form.
    if (caller && !existing.target && (existing.actions?.length ?? 0) > 0) {
      return apiError('A provider may not bind a form that has actions configured by the site administrator', 403);
    }
    if (!validInstallationFormTarget(body.target)) return apiError('Invalid form target');
    try { await resolveAppFormEndpoint({ target: body.target }, { orgId: ctx.orgId, siteId: ctx.siteId, portalUrl: extensionIssuer() }); }
    catch (error) { logSkipped('api/v1/sites/[siteId]/forms/[formId]/PATCH/resolveAppFormEndpoint', error); return apiError('The target must be a declared endpoint on an enabled installation'); }
    update.target = body.target;
  }
  if (body.name !== undefined) update.name = String(body.name);
  if (body.submit_text !== undefined) update.submit_text = String(body.submit_text);
  if (body.success_message !== undefined) update.success_message = String(body.success_message);
  if (body.conversion !== undefined) {
    // null clears it; see shared/form-conversions.ts.
    const conversionError = validateFormConversionSetting(body.conversion);
    if (conversionError) return apiError(conversionError);
    update.conversion = body.conversion ?? {};
  }
  if (body.success_redirect_url !== undefined) {
    // Empty or null clears the redirect; anything else must be http(s) or root-relative.
    const redirect = body.success_redirect_url ? safeFormRedirectUrl(body.success_redirect_url) : '';
    if (body.success_redirect_url && !redirect) return apiError('success_redirect_url must be an http(s) URL or a path starting with /');
    update.success_redirect_url = redirect;
  }
  if (body.steps !== undefined) {
    if (!validSteps(body.steps)) return apiError(STEPS_ERROR);
    update.steps = body.steps;
  }
  // Email notifications, webhooks and app actions: admins only, validated
  // exactly as in the portal's Forms editor. Secret values may be sent as the
  // mask to keep the stored secret.
  if (body.actions !== undefined) {
    if (formActionsPermission(ctx) !== 'admin') return apiError('Admin permission required to change form actions', 403);
    const actions = await validateFormActionsInput(body.actions, existing.actions, update.steps ?? existing.steps, ctx);
    if (typeof actions === 'string') return apiError(actions, 400);
    update.actions = actions;
  }
  if (body.styles !== undefined) update.styles = String(body.styles);
  if (body.kind !== undefined) update.kind = String(body.kind);
  if (body.partial_ttl_days !== undefined) {
    const ttl = parsePartialTtlDays(body.partial_ttl_days);
    if (typeof ttl === 'string') return apiError(ttl, 400);
    update.partial_ttl_days = ttl;
  }
  // Flat `fields` is authoring sugar: it REPLACES the whole step list with
  // one static step (mirroring how `fields` always replaced the full field
  // list). Explicit `steps` in the same body wins.
  const bodyFields = (body as { fields?: FormField[] }).fields;
  if (body.steps === undefined && bodyFields !== undefined) {
    const fields = validateFields(bodyFields);
    if (typeof fields === 'string') return apiError(fields);
    update.steps = fieldsToSteps(fields);
  }
  const navigation = validateFormNavigation(body as Record<string, unknown>);
  if (typeof navigation === 'string') return apiError(navigation);
  if (Object.keys(update).length === 0 && Object.keys(navigation).length === 0) return apiError(noWritableFieldsError(body));

  if(body.option_sources!==undefined) {
    if(formActionsPermission(ctx) !== 'admin') return apiError('Admin permission required',403);
    update.option_sources=body.option_sources;
  }
  const { validateExtensionFormConfig } = await import('../../../../../../lib/extensions/form-contract');
  const contractError=await validateExtensionFormConfig(ctx.orgId,ctx.siteId,{...existing,...update});
  if(contractError)return apiError(contractError);
  await store.setDoc(
    `${paths.forms(ctx.orgId, ctx.siteId)}/${formId}`,
    applyFormNavigation({ ...existing, ...update }, navigation),
  );
  const fresh = await store.getDoc<Form>(`${paths.forms(ctx.orgId, ctx.siteId)}/${formId}`);
  const [conversionSettings, conversionApps] = await Promise.all([
    getStore().getDoc<{ render_version?: number }>(paths.settings(ctx.orgId, ctx.siteId)),
    getStore().getDoc<SiteApps>(paths.apps(ctx.orgId, ctx.siteId)),
  ]);
  const warnings = [
    ...formStepWarnings(fresh?.steps),
    // Triple braces in an email template (admins only, like the actions themselves).
    ...(fresh && formActionsPermission(ctx) === 'admin' ? formEmailTemplateWarnings(fresh.actions) : []),
    ...(fresh ? formConversionWarnings(fresh, conversionApps?.apps?.integrations, resolveRenderVersion(conversionSettings?.render_version)) : []),
  ];
  return apiResponse(ctx, { form: fresh ? { ...fresh, actions: formActionsView(fresh, formActionsPermission(ctx)) } : fresh, ...await installedFormEmbedInfo(ctx.orgId, ctx.siteId, fresh!), ...(warnings.length ? { warnings } : {}) }, 200, body);
};

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const formId = params.formId;
  if (!formId) return apiError('Missing formId');
  const store = getStore();
  const existing = await store.getDoc<Form>(`${paths.forms(ctx.orgId, ctx.siteId)}/${formId}`);
  if (!existing) return apiError('Not found', 404);
  // Existing submissions stay — they're a record of customer interactions
  // that survive a form being retired. Pass ?delete_submissions=true to
  // also drop them (with their webhook delivery records, as in the portal).
  const url = new URL(request.url);
  const deleteSubmissions = url.searchParams.get('delete_submissions') === 'true';
  // An installation may retire only a form bound to itself, and never erase
  // submitted data: deleting submissions is the site administrator's call.
  if (ctx.extensionIdentity) {
    if (existing.target?.installation_id !== ctx.extensionIdentity.installationId) {
      return apiError('A provider may delete only its own forms', 403);
    }
    if (deleteSubmissions) return apiError('Deleting form submissions requires a site administrator', 403);
  }
  if (deleteSubmissions) {
    // Erasing submissions is work on personal data: the `forms` capability.
    const forms = requireApiSiteCapability(ctx, 'forms');
    if (!forms.ok) return forms.response;
    await deleteAllFormSubmissions(ctx.orgId, ctx.siteId, formId);
  }
  await store.deleteDoc(`${paths.forms(ctx.orgId, ctx.siteId)}/${formId}`);
  return apiResponse(ctx, { ok: true });
};

import { logSkipped } from '../../../../../../lib/runtime/error-log';
import { resolveAppFormEndpoint, installedFormEmbedInfo, validInstallationFormTarget } from '../../../../../../lib/apps/form-endpoint';
// GET  /api/v1/sites/{siteId}/forms      list forms (full shape)
// POST /api/v1/sites/{siteId}/forms      create a new form

import type { APIRoute } from 'astro';
import { parsePartialTtlDays } from '../../../../../../lib/forms/partial-ttl';
import { newFormDefaultTexts } from '../../../../../../lib/forms/default-texts';
import { formActionsPermission, formActionsView, validateFormActionsInput } from '../../../../../../lib/form-actions-api';
import { formEmailTemplateWarnings } from '../../../../../../lib/email/unescaped-values';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { getStore } from '../../../../../../lib/datastore';
import { extensionIssuer } from '../../../../../../lib/extensions/auth';
import { paths, collectStepFields, fieldsToSteps, formStepWarnings, safeFormRedirectUrl, validateFormConversionSetting, formConversionWarnings, resolveRenderVersion } from '@typeroll/shared';
import type { Form, FormStep, SiteApps } from '@typeroll/shared';
import { listFormDeliveryFailures } from '../../../../../../lib/forms/delivery-failures';
import { FORM_ID_RE as ID_RE, applyFormNavigation, STEPS_ERROR, validateFields, validateFormNavigation, validSteps } from '../../../../../../lib/forms-admin';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const store = getStore();
  const forms = await store.listDocs<Form>(paths.forms(ctx.orgId, ctx.siteId));
  // Submission counts, as the portal's forms list shows them. Not for an
  // installation credential, whose forms:read scope does not cover submissions.
  const counts = new Map<string, number>();
  if (!ctx.extensionIdentity) {
    for (const submission of await store.listDocs<{ form_id?: string }>(paths.submissions(ctx.orgId, ctx.siteId))) {
      if (submission.form_id) counts.set(submission.form_id, (counts.get(submission.form_id) ?? 0) + 1);
    }
  }
  return apiResponse(ctx, {
    forms: forms.map((form) => ({
      id: form.id,
      name: form.name,
      steps: form.steps ?? [],
      // Derived wire-field summary (from the step blocks) — handy for
      // agents that just want the field names without walking blocks.
      fields: (form.steps ?? []).flatMap((s) => collectStepFields(s.blocks)),
      submit_text: form.submit_text,
      success_message: form.success_message,
      actions: formActionsView(form, formActionsPermission(ctx)),
      ...(ctx.extensionIdentity ? {} : { submission_count: counts.get(form.id) ?? 0 }),
      created_at: form.created_at,
    })),
    // The forms that visitors could not send in the last seven days (lib/forms/delivery-failures.ts); empty when none.
    ...(ctx.extensionIdentity ? {} : { delivery_failures: (await listFormDeliveryFailures(ctx.orgId, ctx.siteId)).filter(entry => forms.some(form => form.id === entry.form_id)) }),
  });
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const body = (await request.json().catch(() => null)) as Partial<Form> | null;
  if (!body) return apiError('Invalid JSON body');

  const id = String(body.id ?? '').trim();
  if (!id || !ID_RE.test(id)) {
    return apiError('id must be lowercase, start with a letter, [a-z0-9_-] (max 63)');
  }
  if (!body.name || typeof body.name !== 'string') return apiError('name required');

  if (body.steps !== undefined && !validSteps(body.steps)) {
    return apiError(STEPS_ERROR);
  }
  // Steps are the only stored model. A flat `fields` list is authoring
  // sugar for simple forms: validate it, then convert to a single static
  // step. When both are provided, explicit steps win.
  let steps: FormStep[];
  if (body.steps !== undefined && validSteps(body.steps)) {
    steps = body.steps;
  } else {
    const v = validateFields((body as { fields?: unknown }).fields);
    if (typeof v === 'string') return apiError(`Provide steps, or fields (${v})`);
    steps = fieldsToSteps(v);
  }

  const store = getStore();
  const existing = await store.getDoc(`${paths.forms(ctx.orgId, ctx.siteId)}/${id}`);
  if (existing) return apiError(`Form "${id}" already exists`, 409);
  if (body.target !== undefined) {
    if (ctx.permission !== 'admin') return apiError('Admin permission required', 403);
    if (!validInstallationFormTarget(body.target)) return apiError('Invalid form target');
    if (ctx.extensionIdentity && body.target.installation_id !== ctx.extensionIdentity.installationId) return apiError('A provider may bind only its own forms', 403);
    try { await resolveAppFormEndpoint({ target: body.target }, { orgId: ctx.orgId, siteId: ctx.siteId, portalUrl: extensionIssuer() }); }
    catch (error) { logSkipped('api/v1/sites/[siteId]/forms/POST/resolveAppFormEndpoint', error); return apiError('The target must be a declared endpoint on an enabled installation'); }
  }
  const redirect = body.success_redirect_url ? safeFormRedirectUrl(body.success_redirect_url) : '';
  if (body.success_redirect_url && !redirect) return apiError('success_redirect_url must be an http(s) URL or a path starting with /');
  const navigation = validateFormNavigation(body as Record<string, unknown>);
  if (typeof navigation === 'string') return apiError(navigation);
  const conversionError = validateFormConversionSetting(body.conversion);
  if (conversionError) return apiError(conversionError);
  let actions: Form['actions'] = [];
  if (body.actions !== undefined) {
    if (formActionsPermission(ctx) !== 'admin') return apiError('Admin permission required to set form actions', 403);
    const validated = await validateFormActionsInput(body.actions, [], steps, ctx);
    if (typeof validated === 'string') return apiError(validated, 400);
    actions = validated;
  }
  const partialTtl = parsePartialTtlDays(body.partial_ttl_days);
  if (typeof partialTtl === 'string') return apiError(partialTtl, 400);
  const defaults = await newFormDefaultTexts(ctx.orgId, ctx.siteId);
  const doc: Omit<Form, 'id'> = {
    name: body.name,
    ...(body.target ? { target: body.target } : {}),
    actions,
    ...(body.option_sources!==undefined?{option_sources:body.option_sources}:{}),
    submit_text: body.submit_text ?? defaults.submit_text,
    success_message: body.success_message ?? defaults.success_message,
    ...(redirect ? { success_redirect_url: redirect } : {}),
    ...(body.conversion ? { conversion: body.conversion } : {}),
    steps,
    ...(typeof body.styles === 'string' ? { styles: body.styles } : {}),
    ...(typeof body.kind === 'string' ? { kind: body.kind } : {}),
    ...(typeof partialTtl === 'number' ? { partial_ttl_days: partialTtl } : {}),
    created_at: new Date().toISOString(),
  };
  if(body.option_sources!==undefined && formActionsPermission(ctx)!=='admin')return apiError('Admin permission required',403);
  const {validateExtensionFormConfig}=await import('../../../../../../lib/extensions/form-contract');
  const contractError=await validateExtensionFormConfig(ctx.orgId,ctx.siteId,doc);
  if(contractError)return apiError(contractError);
  await store.setDoc(`${paths.forms(ctx.orgId, ctx.siteId)}/${id}`, applyFormNavigation(doc, navigation));
  const fresh = await store.getDoc<Form>(`${paths.forms(ctx.orgId, ctx.siteId)}/${id}`);
  const [conversionSettings, conversionApps] = await Promise.all([
    getStore().getDoc<{ render_version?: number }>(paths.settings(ctx.orgId, ctx.siteId)),
    getStore().getDoc<SiteApps>(paths.apps(ctx.orgId, ctx.siteId)),
  ]);
  const warnings = [
    ...formStepWarnings(steps),
    // Triple braces in an email template (admins only, like the actions themselves).
    ...(fresh && formActionsPermission(ctx) === 'admin' ? formEmailTemplateWarnings(fresh.actions) : []),
    ...(fresh ? formConversionWarnings(fresh, conversionApps?.apps?.integrations, resolveRenderVersion(conversionSettings?.render_version)) : []),
  ];
  // Embed info up front so create→embed is one round-trip; see [formId].ts GET.
  return apiResponse(ctx, { form: fresh ? { ...fresh, actions: formActionsView(fresh, formActionsPermission(ctx)) } : fresh, ...await installedFormEmbedInfo(ctx.orgId, ctx.siteId, fresh!), ...(warnings.length ? { warnings } : {}) }, 201, body);
};

import { readOrganizationAccess } from '../organization-access';
import { resolveSiteEmailConnector } from '../email/configuration';
// Form actions — what happens after a form is submitted.
//
// `Form.actions` is a list of `{ type, config }`, and this is the registry
// that turns a type into behaviour. The point is COMPOSITION: one form's
// actions can come from several sources at once. A directory listing edit
// might send a confirmation email (core), post to Slack (a Slack app), and
// enqueue a moderation task (the directory app) — three actions, three
// owners, one list.
//
// So the action a form runs is decoupled from the endpoint it posts to. The
// directory's edit endpoint doesn't know what an email is; it writes the
// listing and then asks this registry to run whatever the form declared.
//
// Registering: core types are added below; an app adds its own by declaring
// `AppDef.actions`, which the registry picks up. Nothing needs a branch here
// for a new action type or a new app.

import { formMessage, paths } from '@typeroll/shared';
import type { EmailActionConfig, Form, FormAction } from '@typeroll/shared';
import type { AppConfigField } from '../apps/types';
import { getStore } from '../datastore';
import { buildEmailMessage, emailFieldsFromForm } from '../email/render-email';
import { sendViaConnector } from '../email';
import type { EmailMessage } from '../email/types';
import { rateLimit } from '../rate-limit';
import { reserveDailyTransactionalMail } from '../email/delivery';

// Recipients a visitor chooses (`to: "{{email}}"` autoresponders) turn a
// public form into a relay for the site's sender: anyone can make it mail
// any address. Each visitor-chosen address gets a small per-site budget, and
// one submission may name only a few of them. All such mail of a site also
// counts against its daily transactional mail quota, under one sender key.
const VISITOR_RECIPIENT_LIMIT = 3;
const VISITOR_RECIPIENT_WINDOW_MS = 60 * 60 * 1000;
const MAX_VISITOR_RECIPIENTS = 3;
/** Emails to submitted addresses one site may send per UTC day. */
export const VISITOR_RECIPIENT_DAILY_LIMIT = 100;
const VISITOR_RECIPIENT_QUOTA_SENDER = 'core:forms:submitted-recipients';

/** One spelling per mailbox for counting: `A@x.com` and ` a@X.com` share a budget. */
const normalizedAddress = (address: string) => address.trim().toLowerCase();

/**
 * Addresses in a built message that came from submitted values rather than
 * from the action's own configuration (normalized, de-duplicated).
 */
export function visitorChosenRecipients(config: Partial<EmailActionConfig>, message: Pick<EmailMessage, 'to' | 'cc' | 'bcc'>): string[] {
  const out = new Set<string>();
  const pairs: Array<[string | undefined, string | undefined]> = [[config.to, message.to], [config.cc, message.cc], [config.bcc, message.bcc]];
  for (const [template, resolved] of pairs) {
    if (typeof template !== 'string' || !template.includes('{{') || !resolved) continue;
    const configured = new Set(template.replace(/\{\{\{?[^}]*\}?\}\}/g, ',').split(',').map(normalizedAddress).filter(Boolean));
    for (const address of resolved.split(',').map(normalizedAddress).filter(Boolean)) {
      if (!configured.has(address)) out.add(address);
    }
  }
  return [...out];
}

/** Whether an email to these visitor-chosen recipients may go out now; counts it against each address's budget. */
async function visitorRecipientsAllowed(orgId: string, siteId: string, recipients: string[]): Promise<boolean> {
  // Key on the normalized address whatever the caller passed, de-duplicated,
  // so one mailbox never gets a second budget from a different spelling.
  const addresses = [...new Set(recipients.map(normalizedAddress).filter(Boolean))];
  if (addresses.length > MAX_VISITOR_RECIPIENTS) return false;
  let allowed = true;
  for (const address of addresses) {
    const result = await rateLimit(`forms-email-recipient:${orgId}:${siteId}:${address}`, VISITOR_RECIPIENT_LIMIT, VISITOR_RECIPIENT_WINDOW_MS, { scope: paths.site(orgId, siteId) });
    if (!result.allowed) allowed = false;
  }
  return allowed;
}

export interface ActionContext {
  orgId: string;
  siteId: string;
  /** Form id for submission actions. */
  formId?: string;
  /** Field values submitted, for `{{token}}` interpolation in action config. */
  data: Record<string, unknown>;
  /** What the submission was about, when the action's source cares. */
  subject?: { kind: 'submission' | 'page'; content_type?: string; id?: string };
  /**
   * The form's steps, for actions that present the values (the email
   * listing uses its labels). runFormActions fills it from the form it runs.
   */
  form?: Pick<Form, 'steps'>;
  /**
   * Shared by the webhook actions of one run: how many may still make their
   * one attempt inside the request, and the time (epoch ms) by which those
   * attempts must end. The rest are delivered in the background. runFormActions sets it.
   */
  submittedAt?: string;
  syncWebhooks?: { remaining: number; deadline: number };
  /**
   * Campaign values posted with the submission (utm_* only), outside the
   * form's fields. App actions receive them as `attribution`.
   */
  attribution?: Partial<Record<'utm_source' | 'utm_medium' | 'utm_campaign' | 'utm_content' | 'utm_term', string>>;
}

/** Webhooks of one run that may make their first attempt inside the request. */
export const MAX_SYNC_WEBHOOKS = 3;
/** Time after the run starts by which those attempts must end. */
export const SYNC_WEBHOOK_BUDGET_MS = 3_000;

export interface FormActionDef {
  /** `Form.actions[].type` this handles. Namespaced for app-provided ones. */
  type: string;
  /** Human label for the form editor's action picker. */
  label: string;
  description?: string;
  /**
   * Config schema, so the form editor can render ANY action type without
   * knowing it. Without this the editor could only ever handle the types it
   * was hand-coded for — which is how it ended up email-only.
   */
  config_fields?: AppConfigField[];
  /**
   * Marks an action that carries a recipient address or external target.
   * Reading or writing a form's actions requires admin permission in the
   * portal, the v1 API and MCP; the flag is shown in form capabilities so an
   * editor can say so. `email` is the reason this flag exists.
   */
  admin_only?: boolean;
  /**
   * Runs BEFORE the form's own effect (storing a submission, writing a
   * listing). Returning `{ reject }` aborts the submit and surfaces the
   * message to the visitor — the one place a form action can say no.
   *
   * Deliberately separate from `run`: pre-submit failures MUST be visible
   * (they change the outcome), while post-submit failures are swallowed
   * (the thing already happened). Folding both into one hook would mean a
   * bounced confirmation email could roll back a saved listing.
   */
  required?: boolean;
  before?: (action: FormAction, ctx: ActionContext) => Promise<void | { reject: string }>;
  run: (action: FormAction, ctx: ActionContext) => Promise<void | Record<string, unknown>>;
}

const CORE_ACTIONS: FormActionDef[] = [
  {
    type: 'email',
    label: 'Send an email',
    description: 'Notify someone, or send the visitor a confirmation.',
    admin_only: true,
    config_fields: [
      { key: 'to', label: 'To', type: 'text', required: true, help: 'Supports {{field}} — e.g. {{email}} for an autoresponder.' },
      { key: 'subject', label: 'Subject', type: 'text', required: true },
      { key: 'body', label: 'Body', type: 'text', required: true },
      { key: 'include_all', label: 'Append all submitted values', type: 'boolean', default: true, help: 'Ignored when To, Cc or Bcc uses a {{field}}: an email to a submitted address contains only its own subject and body.' },
    ],
    run: async (action, ctx) => {
      const connector = await resolveSiteEmailConnector(ctx.orgId, ctx.siteId);
      const access = await readOrganizationAccess(ctx.orgId);
      if (!connector || (access.own_smtp && connector.type !== 'smtp')) {
        console.warn(`[form action] email skipped — own SMTP not configured for site ${ctx.siteId}`);
        return;
      }
      const { message, error } = buildEmailMessage(
        action.config as unknown as EmailActionConfig,
        ctx.data,
        connector,
        ctx.form ? emailFieldsFromForm(ctx.form) : undefined,
      );
      if (error || !message) {
        console.error('[form action] email not built:', error);
        return;
      }
      const visitorRecipients = visitorChosenRecipients(action.config as Partial<EmailActionConfig>, message);
      if (visitorRecipients.length && !await visitorRecipientsAllowed(ctx.orgId, ctx.siteId, visitorRecipients)) {
        console.warn(`[form action] email skipped — submitted recipient address over its limit for site ${ctx.siteId}`);
        return;
      }
      if (visitorRecipients.length &&
          !await reserveDailyTransactionalMail({ orgId: ctx.orgId, siteId: ctx.siteId }, VISITOR_RECIPIENT_QUOTA_SENDER, VISITOR_RECIPIENT_DAILY_LIMIT)) {
        console.warn(`[form action] email skipped — daily limit for submitted recipient addresses reached for site ${ctx.siteId}`);
        return;
      }
      await sendViaConnector(connector, message);
    },
  },
  {
    type: 'webhook',
    label: 'Send a webhook',
    description: 'Send selected submitted fields to an external HTTPS endpoint.',
    admin_only: true,
    config_fields: [
      { key: 'url', label: 'Endpoint URL', type: 'text', required: true, placeholder: 'https://example.com/webhooks/typeroll' },
      { key: 'fields', label: 'Fields', type: 'text', required: true, help: 'Comma-separated allowlist, for example: email, first_name' },
      { key: 'secret', label: 'Signing secret', type: 'password', secret: true, required: true, help: 'Used for the X-Typeroll-Signature HMAC header.' },
    ],
    run: async (action, ctx) => {
      const { deliverFormWebhook } = await import('./webhook');
      await deliverFormWebhook(action, ctx);
    },
  },
  {
    type: 'mailchimp',
    label: 'Add to a Mailchimp audience',
    description: 'Add the person to a Mailchimp audience. Someone who has unsubscribed stays unsubscribed.',
    admin_only: true,
    config_fields: [
      { key: 'api_key', label: 'API key', type: 'password', secret: true, required: true, help: 'Mailchimp → Profile → Extras → API keys. Ends with the data centre, for example -us21.' },
      { key: 'audience_id', label: 'Audience ID', type: 'text', required: true },
      { key: 'email_field', label: 'Email field', type: 'text', required: true, default: 'email', help: 'The form field that holds the email address.' },
      { key: 'consent_field', label: 'Consent field', type: 'text', help: 'Optional. Only people who ticked this field are added.' },
      { key: 'merge_fields', label: 'Other fields', type: 'text', help: 'Optional. Mailchimp tag = form field, for example: FNAME=first_name, LNAME=last_name' },
      { key: 'tags', label: 'Tags', type: 'text', help: 'Optional, comma-separated.' },
      { key: 'double_opt_in', label: 'Ask new people to confirm by email', type: 'boolean', default: true },
    ],
    run: async (action, ctx) => {
      const { deliverMailchimp } = await import('./webhook');
      await deliverMailchimp(action, ctx);
    },
  },
];

let registry: Map<string, FormActionDef> | null = null;

/**
 * Core types plus every type the enabled apps contribute.
 *
 * Async because the apps registry is imported dynamically — AppDef references
 * FormActionDef from this module, so a static import would be a cycle. It has
 * to be `await import`, never `require`: this is ESM, and a runtime require
 * is the exact pattern that once took the hosted MCP route down.
 */
export async function actionRegistry(orgId?: string, siteId?: string): Promise<Map<string, FormActionDef>> {
  if (orgId && siteId) {
    const base = new Map(await actionRegistry());
    const { extensionActions } = await import('./extension-actions');
    for (const action of await extensionActions(orgId, siteId)) base.set(action.type, action);
    return base;
  }
  if (registry) return registry;
  registry = new Map(CORE_ACTIONS.map((a) => [a.type, a]));
  const { listAppDefs } = await import('../apps/registry');
  for (const app of listAppDefs()) {
    for (const a of app.actions ?? []) {
      // First registration wins, so an app can't shadow a core action type
      // and quietly change what "email" means on every form.
      if (!registry.has(a.type)) registry.set(a.type, a);
    }
  }
  return registry;
}

export function _resetActionRegistryForTests(): void {
  registry = null;
}

/** Action types not flagged admin_only, for a surface that must not write admin-only actions (the portal chat assistant). */
export async function agentWritableActionTypes(): Promise<string[]> {
  return [...(await actionRegistry()).values()]
    .filter((a) => !a.admin_only).map((a) => a.type);
}

/**
 * The actions that belong to a submission itself. Actions triggered by an
 * abandoned partial submission run from lib/forms/abandoned.ts instead.
 */
export function completionActions(form: Pick<Form, 'actions'>): FormAction[] {
  return (form.actions ?? []).filter((action) => (action.trigger ?? 'complete') === 'complete');
}

/**
 * Run a form's actions.
 *
 * Optional notification failures are swallowed per action. Required provider
 * effects must complete before notifications and propagate failure. The form has
 * already happened (a submission stored, a listing updated) before this runs,
 * and a bounced email must never turn that into an error the visitor sees.
 * One action failing also mustn't stop the next — they have different owners.
 * A webhook whose first attempt fails transiently is retried in the
 * background (lib/forms/webhook.ts) and counts as ran, not failed.
 */
export async function runFormActions(
  form: Pick<Form, 'actions' | 'steps'>,
  ctx: ActionContext,
): Promise<{ ran: string[]; failed: string[]; results: Array<{type:string; result:Record<string,unknown>}> }> {
  const reg = await (form.actions?.some(a=>a.type.startsWith('extension:')) ? actionRegistry(ctx.orgId,ctx.siteId) : actionRegistry());
  // Webhooks get one short attempt each, for a bounded number of them, so a
  // slow receiver or a form with many webhooks cannot hold the request.
  const actionCtx: ActionContext = {
    ...ctx,
    ...(form.steps && !ctx.form ? { form: { steps: form.steps } } : {}),
    syncWebhooks: ctx.syncWebhooks ?? { remaining: MAX_SYNC_WEBHOOKS, deadline: Date.now() + SYNC_WEBHOOK_BUDGET_MS },
  };
  const ran: string[] = [];
  const failed: string[] = [];
  const results: Array<{type:string; result:Record<string,unknown>}> = [];
  const ordered = completionActions(form).sort((a,b) => Number(Boolean(reg.get(b.type)?.required)) - Number(Boolean(reg.get(a.type)?.required)));
  for (const action of ordered) {
    const def = reg.get(action.type);
    if (!def) {
      // An action whose app was disabled, or a type from a newer release.
      if (action.type.startsWith('extension:')) throw new RequiredFormActionError('The connected form app is unavailable');
      console.warn(`[form action] no handler for type "${action.type}"`);
      continue;
    }
    try {
      const result = await def.run(action, actionCtx);
      if (result) results.push({ type:action.type, result });
      ran.push(action.type);
    } catch (e) {
      if (def.required) throw new RequiredFormActionError(e instanceof Error ? e.message : 'The connected app could not complete registration');
      failed.push(action.type);
      console.error(`[form action] "${action.type}" failed:`, e);
    }
  }
  return { ran, failed, results };
}

/**
 * Pre-submit pass. Any action returning `{ reject }` stops the submit — and
 * unlike `runFormActions`, a THROWN error also rejects rather than being
 * swallowed: a moderation check that crashes must not be read as approval.
 */
export async function runBeforeActions(
  form: Pick<Form, 'actions'>,
  ctx: ActionContext,
  /** Site language for the visitor-facing message of a failed check. */
  lang?: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const reg = await (form.actions?.some(a=>a.type.startsWith('extension:')) ? actionRegistry(ctx.orgId,ctx.siteId) : actionRegistry());
  for (const action of completionActions(form)) {
    const def = reg.get(action.type);
    if (!def?.before) continue;
    try {
      const verdict = await def.before(action, ctx);
      if (verdict && 'reject' in verdict) return { ok: false, reason: verdict.reject };
    } catch (e) {
      console.error(`[form action] before "${action.type}" failed:`, e);
      return { ok: false, reason: formMessage('action_failed', lang) };
    }
  }
  return { ok: true };
}

/** Required provider effects cannot be reported as a completed registration. */
export class RequiredFormActionError extends Error {}

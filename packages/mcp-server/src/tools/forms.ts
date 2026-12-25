// Forms — agents can create/update/delete forms, manage their email
// notifications and webhooks, and read and export submissions, like the portal.
// The customer-facing submit endpoint is HMAC-signed and lives at
// /api/forms/submit. Agents place forms by reference: core/form in block mode,
// or <x-form id="…" /> in HTML mode. Preview/build expands either reference
// through the same trusted renderer with token, initial state, and runtime.

import { z } from 'zod';
import { fail, ok, withErrorBoundary, type ToolDef } from './helpers.js';

const fieldSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
  type: z.enum([
    'text', 'email', 'tel', 'url', 'number', 'textarea', 'date', 'time',
    'select', 'checkbox', 'boolean', 'radio', 'hidden', 'gdpr_consent',
  ]),
  label: z.string(),
  required: z.boolean().optional(),
  placeholder: z.string().optional(),
  options: z.array(z.string()).optional().describe('Required for type "select" and "radio".'),
  default: z.unknown().optional(),
});

// Forms 2.0 funnel step. `blocks` is a form/* block tree (form/text,
// form/email, form/select, form/consent, … — same shapes add_block uses);
// non-form blocks (core/prose, form/heading, form/help) are allowed for
// copy between fields. Steps swap client-side with no server round-trip.
const stepSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
  title: z.string().optional(),
  render: z.enum(['static', 'dynamic']).optional()
    .describe("Default 'static' (prerendered). 'dynamic' is reserved for app-computed steps."),
  next: z.string().optional().describe('Next step id. Default: next in list; last step submits.'),
  submit_label: z.string().max(80).optional().describe('This step\'s button text. Default: "Continue" ("Fortsätt" on Swedish sites) on every step but the last and submit_text on the last (render version 5+; earlier render versions use submit_text everywhere).'),
  blocks: z.array(z.record(z.string(), z.unknown())).optional()
    .describe('Field and content blocks. A step whose first block is form/heading needs no title: from render version 5 the title is not rendered then (earlier versions show both; the write returns a warning).'),
});

// Multi-step navigation options, on create_form and update_form.
const allowBackSchema = z.boolean().nullable().optional()
  .describe('Multi-step forms: show a Back button from the second step; it returns to the previous step in the browser with the answers kept. Default (omitted or null): on from render version 5, off before.');
const showProgressSchema = z.union([z.boolean(), z.enum(['text', 'bar'])]).optional()
  .describe('Multi-step forms: true or "text" shows "Step X of Y", "bar" a slim progress bar (with the same text for screen readers). Off by default; false turns it off.');
const requiredMarkerSchema = z.boolean().nullable().optional()
  .describe('Show an asterisk (*) after the label of every required field, on every render version. Off by default; false or null turns it off. Required fields carry aria-required either way.');

const targetSchema = z.object({
  context_params: z.array(z.string()).max(8).optional().describe('Explicit URL query keys forwarded to the app hydration endpoint; reserved security keys are rejected.'),
  installation_id: z.string(), path: z.string(), hydrate: z.boolean().optional(), session_param: z.string().optional(), session_exchange: z.literal('confirm_post').optional().describe('Wait for a click and POST the one-time token; prevents GET link scanning from consuming it.'),
}).optional().describe('Admin-only: bind to a declared POST route of an enabled app installation. Read its authenticated guide first.');

// Actions run after a successful submission: email notifications, signed
// webhooks and app-provided action types. Same validation as the portal's
// Forms editor; admin permission required, as in the portal.
const optionSourceSchema = z.object({field:z.string(),type:z.string(),config:z.record(z.string(),z.unknown()),notice_field:z.string().optional()}).strict();
const actionSchema = z.object({
  id: z.string().optional().describe('Keep an existing action\'s id to update it in place (webhooks keep their stored secret).'),
  type: z.string().describe('"email", "webhook", "connector:<tool>" for a connected tool such as "connector:mailchimp", or an action type provided by an installed app (see get_form_capabilities).'),
  config: z.record(z.string(), z.unknown()).describe(
    'email: { to, subject, body, cc?, bcc?, reply_to?, include_all?, format?: "html"|"text", allow_unescaped_values? } — to/subject/body may use {{field}} placeholders, e.g. to: "{{email}}" for a confirmation to the visitor. In an HTML body a submitted value is always HTML-escaped: {{{field}}} behaves like {{field}} unless allow_unescaped_values is true (default false; then {{{field}}} inserts what the visitor submitted as HTML, so leave it off unless the value is HTML you trust). A write or read of a form whose body uses {{{field}}} says so in `warnings`. include_all appends every submitted value, but only when to, cc and bcc are fixed addresses; with a {{field}} recipient it is ignored and the email contains only its subject and body. ' +
    'webhook: { url (https), fields: ["name","email"] (only these values are sent), secret (signing secret; send "••••••••" to keep the stored one) }. ' +
    'connector:<tool>: the config_fields get_form_capabilities lists for it, for example connector:mailchimp { audience_id, email_field: "email", merge_fields?: "FNAME=first_name", tags?: "newsletter, events", double_opt_in?: boolean }. Any of them takes consent_field: nothing is sent unless that field was ticked. Keys are not part of the action: the site connects the tool once (list_integrations, update_integration).',
  ),
  trigger: z.enum(['complete', 'partial_abandoned']).optional().describe(
    'When the action runs. "complete" (default): after the final step. "partial_abandoned" (email actions only, opt-in): once per submission when a partial submission (visitor finished at least one step) has not advanced for after_hours hours; never for completed submissions. The email lists the answers given so far.',
  ),
  after_hours: z.number().int().min(1).max(720).optional().describe('For trigger "partial_abandoned": hours without progress before the email is sent.'),
});
const actionsDescription = 'The complete list of actions after a submission (replaces the current list): email notifications, webhooks, app actions (get_form_capabilities lists the types and their config). Read the form first and send back the actions you keep. Emails send through the provider set with set_email_settings. Requires admin permission, like the portal.';

export const formTools: ToolDef[] = [
  {
    name: 'list_forms',
    description: 'List every form defined on the site with its full field schema. delivery_failures lists the forms with failed attempts to send them in the last seven days, as reported by the browsers of the visitors (see read_form); it is empty when there are none.',
    handler: withErrorBoundary(async (_args, { client, siteId }) => {
      const res = await client.get(siteId, 'forms');
      return ok(res);
    }),
  },
  {
    name: 'get_form_spam_protection',
    description:
      "Read the site's form spam protection. Every form is protected without setup: a honeypot, raw-value checks, a per-page-view ticket (render version 35), the installation's Cloudflare Turnstile when it has one (platform_turnstile_available) and a content filter; suspicious submissions are kept as spam (list_form_submissions with spam) instead of reaching the inbox and running actions. Returns mode (own_widget, platform or server_only), content_filter (standard or off), live_render_version and live_pages_have_ticket for the live deployment (live_pages_published is false for a site that was never published, which gets the ticket with its first publication when site_render_version is 35 or later), the site's own Turnstile widget if any (provider, public site_key, secret_key masked as { set: true }), own_widget_required_on_older_pages and enforced_forms. Admin permission required.",
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'integrations/form-spam-protection'))),
  },
  {
    name: 'set_form_spam_protection',
    description:
      "Change the site's form spam protection. content_filter: \"off\" stops the content filter (links, HTML markup, template-injection probes, spam terms, message templates) from keeping submissions as spam; the honeypot, ticket and Turnstile checks always stay on, and an answer with script markup (a script tag, a tag with an event handler, a javascript: address in an attribute) is kept as spam either way. Or set the site's own Cloudflare Turnstile widget, which replaces the installation's for this site: create it in the site owner's Cloudflare dashboard (Turnstile → Add widget, mode Managed, with every hostname the site is served on) and pass its site key and secret key. The secret is checked with Cloudflare, encrypted and never returned; omit secret_key to keep the stored one for the same site_key. Pages on render version 35 use the widget from their next page view; earlier render versions render it after the next publication and require its answer from then on. Forms that post to an app or Extension are not covered. Admin permission required.",
    inputSchema: {
      content_filter: z.enum(['standard', 'off']).optional().describe('Whether the content filter may keep submissions as spam. Default standard.'),
      site_key: z.string().min(10).optional().describe('The site\'s own Turnstile widget\'s site key (public).'),
      secret_key: z.string().min(10).optional().describe('The Turnstile widget\'s secret key. Required for a new site_key.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      if (args.site_key === undefined && args.content_filter === undefined) return fail('Pass content_filter, or site_key (with secret_key for a new key).');
      return ok(await client.put(siteId, 'integrations/form-spam-protection', {
        ...(args.content_filter !== undefined ? { content_filter: args.content_filter } : {}),
        ...(args.site_key !== undefined ? { provider: 'turnstile', site_key: args.site_key, ...(args.secret_key !== undefined ? { secret_key: args.secret_key } : {}) } : {}),
      }));
    }),
  },
  {
    name: 'delete_form_spam_protection',
    description:
      "Remove the site's own Turnstile widget and delete the stored secret. The site's forms keep the default protection (and the installation's Turnstile, where it has one); republish to remove the widget from pages on render versions before 35. Admin permission required.",
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.del(siteId, 'integrations/form-spam-protection'))),
  },
  {
    name: 'get_form_capabilities',
    description:
      'List the action types a form can run after a submission (core "email" and "webhook", connected tools as "connector:<tool>", and types provided by installed apps) and the prefill sources, each with its config field schema — the same choices as the portal\'s Forms editor. available_integrations names tools the site has not connected yet. Read this before writing `actions` with create_form/update_form. Admin permission required.',
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'form-capabilities'))),
  },
  {
    name: 'read_form',
    description:
      'Read one form by id, including fields/steps, submit_text, success_message and, for admins, its actions (email notifications and webhooks; secrets masked). Place it with a `core/form` block using data.form_id on a block-mode page, or `<x-form id="…" />` in HTML mode. Both references are expanded server-side with validation, signed token, initial state, and the shared runtime. delivery_failures counts the failed attempts to send the form, as reported by the browsers of the visitors (attempts, not people: a visitor who tries twice is two): last_24_hours and last_7_days, each with total, late (reported by a later page view), by_kind (network: the form service could not be reached, often a content blocker or network filter; timeout; http_error; bad_response; security_check_error: the spam check could not load or failed) by_stage (ticket, security_check, submit) and by_reason (stage.kind), plus last_at and notified_at. A ticket.* or submit.* attempt other than submit.timeout sent and stored nothing; submit.timeout may have arrived all the same; after security_check.* a form with one step was sent without the check and is kept as spam, a form with several steps was not sent. reported_by_live_pages is false when the published pages are older than render version 45 and report nothing, so zeros say nothing; null when unknown.',
    inputSchema: { form_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.get(siteId, `forms/${encodeURIComponent(args.form_id)}`);
      return ok(res);
    }),
  },
  {
    name: 'create_form',
    description:
      'Create a form. Steps are the ONLY stored model — a Block[] tree of form/* field blocks per step. Simple forms: pass `fields`, each { name, type, label, required?, placeholder?, options? } (allowed types: text, email, tel, url, number, textarea, date, time, select, checkbox, boolean (Yes/No/unanswered), radio, hidden, gdpr_consent) — the server converts them to a single static step; read_form returns the resulting steps. Multi-step funnels: pass `steps` directly (steps swap client-side, partial submissions persist per step; each step may set submit_label, and allow_back/show_progress control the Back button and progress indicator; `warnings` in the response flags steps whose title duplicates a leading form/heading). PLACING THE FORM: add a `core/form` block with data.form_id on block-mode pages, or `<x-form id="…" />` to HTML-mode page content. Both expand server-side to the same complete signed shell; never hand-write the form or add inline submit scripts.',
    inputSchema: {
      id: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
      name: z.string().min(1),
      fields: z.array(fieldSchema).min(1).optional(),
      steps: z.array(stepSchema).min(1).optional(),
      submit_text: z.string().optional(),
      success_message: z.string().optional().describe('Shown after the final step. May contain basic HTML (links, emphasis); it is sanitized.'),
      success_redirect_url: z.string().optional().describe('After the final step, send the visitor to this absolute http(s) URL or root-relative path (for example a booking or thank-you page) instead of showing success_message. Pass an empty string to clear.'),
      conversion: z.object({
  meta_event: z.enum(['Lead', 'CompleteRegistration', 'Contact', 'Schedule', 'SubmitApplication', 'Subscribe', 'StartTrial', 'none']).optional(),
  ga4_event: z.enum(['generate_lead', 'sign_up', 'contact', 'schedule', 'submit_application', 'subscribe', 'start_trial', 'none']).optional(),
  content_name: z.string().max(100).optional(),
}).nullable().optional().describe('Ad-platform conversion this form sends after a successful submission (Meta Pixel, GA4, Google Tag Manager from the Integrations app, after cookie consent; on by default from render version 20). Not needed for forms whose app action describes the conversion itself (Recurring Events). Parameters are the form id, content_name and utm_* values, never answers. null clears.'),
      actions: z.array(actionSchema).optional().describe(actionsDescription),
      option_sources: z.array(optionSourceSchema).max(20).optional().describe("Live select/radio options from an installed app. Discover types with get_form_capabilities; admin permission required."),
      allow_back: allowBackSchema,
      show_progress: showProgressSchema,
      required_marker: requiredMarkerSchema,
      target: targetSchema,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      if (!args.fields && !args.steps) {
        return ok({ error: 'Provide `fields` (simple form) or `steps` (multi-step funnel).' });
      }
      const res = await client.post(siteId, 'forms', args);
      return ok(res);
    }),
  },
  {
    name: 'update_form',
    description:
      'Patch a form. Provide only what you want to change. Passing `steps` replaces the whole step list; passing `fields` (sugar for simple forms) replaces the whole step list with ONE static step built from them. Passing `actions` replaces the email notifications and webhooks (admin). The existing form_id is immutable.',
    inputSchema: {
      form_id: z.string(),
      patch: z.object({
        name: z.string().optional(),
        fields: z.array(fieldSchema).optional(),
        steps: z.array(stepSchema).optional(),
        submit_text: z.string().optional(),
        success_message: z.string().optional().describe('Shown after the final step. May contain basic HTML (links, emphasis); it is sanitized.'),
        success_redirect_url: z.string().optional().describe('After the final step, send the visitor to this absolute http(s) URL or root-relative path (for example a booking or thank-you page) instead of showing success_message. Pass an empty string to clear.'),
        conversion: z.object({
  meta_event: z.enum(['Lead', 'CompleteRegistration', 'Contact', 'Schedule', 'SubmitApplication', 'Subscribe', 'StartTrial', 'none']).optional(),
  ga4_event: z.enum(['generate_lead', 'sign_up', 'contact', 'schedule', 'submit_application', 'subscribe', 'start_trial', 'none']).optional(),
  content_name: z.string().max(100).optional(),
}).nullable().optional().describe('Ad-platform conversion this form sends after a successful submission (Meta Pixel, GA4, Google Tag Manager from the Integrations app, after cookie consent; on by default from render version 20). Not needed for forms whose app action describes the conversion itself (Recurring Events). Parameters are the form id, content_name and utm_* values, never answers. null clears.'),
        actions: z.array(actionSchema).optional().describe(actionsDescription),
        option_sources: z.array(optionSourceSchema).max(20).optional().describe("Live select/radio options from an installed app. Discover types with get_form_capabilities; admin permission required."),
        allow_back: allowBackSchema,
        show_progress: showProgressSchema,
        required_marker: requiredMarkerSchema,
        target: targetSchema,
      }),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.patch(
        siteId,
        `forms/${encodeURIComponent(args.form_id)}`,
        args.patch,
      );
      return ok(res);
    }),
  },
  {
    name: 'delete_form',
    description:
      'Delete a form. Existing submissions are preserved by default — pass delete_submissions: true to also drop them.',
    inputSchema: {
      form_id: z.string(),
      delete_submissions: z.boolean().optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.del(
        siteId,
        `forms/${encodeURIComponent(args.form_id)}`,
        args.delete_submissions ? { delete_submissions: 'true' } : undefined,
      );
      return ok(res);
    }),
  },
  {
    name: 'list_form_intake_responses',
    description: 'Administrator-only private questionnaire responses linked to one Page. Includes partial answers and notification status; never use for public profile content. Installation access requires forms:intake:read and is restricted to its own form.',
    inputSchema: { form_id: z.string(), page_id: z.string(), after_id: z.string().optional() },
    handler: withErrorBoundary(async ({ form_id, page_id, after_id }, { client, siteId }) =>
      ok(await client.get(siteId, `forms/${encodeURIComponent(form_id)}/intake-responses`, { page_id, after_id }))),
  },
  {
    name: 'retry_form_intake_notification',
    description: 'Explicitly retry one private questionnaire notification after a confirmed failure, or dispatch its pending outbox event. Never resends accepted, in-flight or uncertain delivery. Requires site administrator access; installation callers need forms:intake:read and email:send.',
    inputSchema: { form_id: z.string(), page_id: z.string(), submission_id: z.string().regex(/^[a-f0-9]{64}$/), event: z.enum(['first_answer', 'complete']) },
    handler: withErrorBoundary(async ({ form_id, page_id, submission_id, event }, { client, siteId }) =>
      ok(await client.post(siteId, `forms/${encodeURIComponent(form_id)}/intake-responses`, { submission_id, event }, { page_id }))),
  },
  {
    name: 'list_form_submissions',
    description:
      'List submissions received for a form, newest first, cursor-paginated (cap 200 per page). Admins also see each submission\'s webhook delivery status. Visitor IP addresses are not stored or returned; completed submissions past the site\'s form_submission_retention_days (read_site_settings) are deleted and never listed. Use this to help a customer triage inbound contact / lead submissions; read_form_submission reads one. `data` is keyed by field name; `fields` lists the form\'s current fields (name, label, type, step) to name the answers. A ticked consent checkbox also has its wording in `consents` (text, html, step, accepted_at), recorded from the saved form when the answer arrived; older submissions have none. Submissions kept as spam are left out unless spam is "only" or "include" (admins only); admins get spam_count, and a spam submission carries `spam` (status flagged or marked, score, reasons) and ran no actions. reasons name the signals: honeypot, turnstile_missing, no_ticket, unscripted_post, links, link_markup, link_in_field, html_markup (HTML with an attribute, a closing tag or a comment in an answer), html_tag (only bare tags such as <p>; a weak signal that needs another), template_probe (a template-injection probe such as {{7*7}}), script_markup (a script tag, a tag with an event handler, a javascript: address in an attribute or as a whole value, or an encoded form of one; kept as spam also with the content filter off), spam_terms, price_template, same_value, script_mismatch (text in another writing system than the site\'s) or manual. Release one with set_form_submission_spam. export_form_submissions returns them in the shape of the export file.',
    inputSchema: {
      form_id: z.string(),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().optional(),
      spam: z.enum(['exclude', 'only', 'include']).optional().describe('Which submissions to list: exclude spam (default), only spam, or include both. Admins only.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { form_id, ...query } = args;
      const res = await client.get(
        siteId,
        `forms/${encodeURIComponent(form_id)}/submissions`,
        query,
      );
      return ok(res);
    }),
  },
  {
    name: 'export_form_submissions',
    description:
      'Export a form\'s submissions in the shape of the portal\'s export file, for a spreadsheet, a CRM import or a backup. MCP returns no file: each call answers one bounded page (limit, default 200, at most 1,000 rows) with next_cursor; call again with cursor until complete is true (next_cursor is null). A page can hold few rows or none and still have a next_cursor, for example with from/to on a form with many submissions: that means continue, not done. Never stop on an empty page while complete is false. format "json" (default) returns rows: [{ submission_id, created_at (ISO 8601 UTC), status (complete or partial), spam_status (null, flagged, marked or cleared), spam_reasons, data (one key per column: the form\'s current fields in form order, then keys only older submissions have; values as submitted), consents ({ field: { text, accepted_at } } when recorded) }]. format "csv" returns the same page as CSV text in `csv` (UTF-8 with a byte order mark, RFC 4180 quoting, CRLF line ends, lists joined with ", "), in which a value that starts with =, +, -, @, a tab or a carriage return, also after leading whitespace, has a single quote in front, and so has such a start inside a value after a semicolon, tab or line break, so that a spreadsheet does not run it as a formula; write it to a file unchanged. `columns` names the CSV columns of the page; every page has its own header row. Rows come in id order, which is the order of arrival except for submissions replayed after a site transfer; sort on created_at when the order matters. Spam is left out unless spam is "include" or "only" (admins only); from and to bound when a submission arrived. Not included: visitor IP addresses and browsers, spam scores, retention timestamps, action and webhook state, campaign values and private questionnaire responses. The same file is at GET /api/v1/sites/{siteId}/forms/{formId}/submissions/export?format=csv|json (up to 5,000 rows per response; the Typeroll-Export-Next-Cursor header holds the next cursor). Needs the forms capability, like list_form_submissions.',
    inputSchema: {
      form_id: z.string(),
      format: z.enum(['json', 'csv']).optional().describe('"json" (default): rows with the values as submitted. "csv": the page as CSV text, formulas neutralised.'),
      spam: z.enum(['exclude', 'only', 'include']).optional().describe('Which submissions to export: exclude spam (default), only spam, or include both. Admins only.'),
      from: z.string().optional().describe('Only submissions that arrived at or after this: a date (2026-03-01, UTC) or a time with its offset (2026-03-01T08:00:00Z).'),
      to: z.string().optional().describe('Only submissions that arrived at or before this: a date (the whole UTC day) or a time with its offset.'),
      limit: z.number().int().min(1).max(1000).optional().describe('Rows per call. Default 200.'),
      cursor: z.string().optional().describe('next_cursor of the previous call, with the same form_id, spam, from and to.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { form_id, limit, ...query } = args;
      return ok(await client.get(siteId, `forms/${encodeURIComponent(form_id)}/submissions/export`, {
        ...query, format: args.format ?? 'json', limit: limit ?? 200, envelope: 'true',
      }));
    }),
  },
  {
    name: 'read_form_submission',
    description:
      'Read one submission of a form by id (from list_form_submissions): the submitted values, status (partial or complete), step and timestamps, with expires_at when the submission is due for deletion, `consents` with the wording of each ticked consent checkbox (when recorded) and `fields` with the form\'s field labels. Admins also see its webhook delivery status, as in the portal, and `spam` when it was kept as spam (status, score, reasons, held_actions) or released (status cleared); only admins can read a spam submission.',
    inputSchema: {
      form_id: z.string(),
      submission_id: z.string(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.get(
        siteId,
        `forms/${encodeURIComponent(args.form_id)}/submissions/${encodeURIComponent(args.submission_id)}`,
      );
      return ok(res);
    }),
  },
  {
    name: 'set_form_submission_spam',
    description:
      'Mark a submission as spam, or release one kept as spam to the inbox (spam: false). Releasing runs the actions it held back (e-mail notifications, webhooks, app actions) unless run_actions is false; a submission is released once, so its actions never run twice. Marked spam is deleted after 30 days. Get ids from list_form_submissions with spam "only". Admin permission required.',
    inputSchema: {
      form_id: z.string(),
      submission_id: z.string(),
      spam: z.boolean().describe('true to mark as spam, false to release to the inbox.'),
      run_actions: z.boolean().optional().describe('When releasing: run the held actions. Default true.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.patch(
      siteId,
      `forms/${encodeURIComponent(args.form_id)}/submissions/${encodeURIComponent(args.submission_id)}`,
      { spam: args.spam, ...(args.run_actions !== undefined ? { run_actions: args.run_actions } : {}) },
    ))),
  },
  {
    name: 'delete_form_submission',
    description:
      'Delete a single submission from a form\'s inbox. Use this to remove individual entries (test submissions, spam) without touching the rest — delete_form with delete_submissions is the only way to bulk-delete. Get submission ids from list_form_submissions.',
    inputSchema: {
      form_id: z.string(),
      submission_id: z.string(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.del(
        siteId,
        `forms/${encodeURIComponent(args.form_id)}/submissions/${encodeURIComponent(args.submission_id)}`,
      );
      return ok(res);
    }),
  },
];

---
title: "Add a form to a Typeroll site"
description: "Use when the user wants to add a contact form, newsletter signup, booking form, or other web form to a Typeroll site."
editUrl: "https://github.com/typeroll/typeroll/edit/main/packages/mcp-server/skills/tr-forms.md"
sidebar:
  label: "Forms"
  order: 14
---

<!-- Generated from packages/mcp-server/skills/tr-forms.md by scripts/generate-skill-pages.mjs. Edit the skill, not this page. -->

This is the `tr-forms` recipe exactly as the Typeroll MCP server gives it to agents through `list_skills` and `read_skill`. See [Skills and recipes](../overview/) for how agents load recipes.

Typeroll forms are server-backed. The platform renders the form shell, accepts
signed submissions, validates declared fields, stores submissions, and runs
email and webhook actions configured in the portal or through MCP/API.

## Choose the placement

- Page (every new page is blocks): add `{ type: 'core/form', data: { form_id } }`.
- Existing (imported) HTML page: add `<x-form id="form-id" />` to `html_content`.

Both are authoring references to the same renderer. Static generation expands
them to the complete form HTML, signed token, honeypot, initial step state,
styles, and shared runtime. Previews expand them the same way but in preview
mode (no token, a "Preview – nothing is sent" notice). Never hand-write the
`<form>` shell or paste a token into page HTML.

## Create a simple form

`fields[]` is authoring sugar for one static step:

```json
{
  "id": "newsletter",
  "name": "Newsletter",
  "fields": [
    {"name":"email", "type":"email", "label":"E-postadress", "required":true}
  ],
  "submit_text": "Prenumerera",
  "success_message": "Tack! Du är anmäld."
}
```

`success_message` may contain basic sanitized HTML, such as a link to the next
step. To send the visitor somewhere after the final step instead, set
`success_redirect_url` to a root-relative path (`/tack/`) or an `http(s)` URL,
for example a booking page. Other schemes are rejected; `""` clears it.

Field names must match `[a-z][a-z0-9_-]*`. Labels may be localized. Supported
simple types include `text`, `email`, `tel`, `url`, `number`, `textarea`,
`date`, `time`, `select`, `radio`, `checkbox`, `hidden`, and `gdpr_consent`.

## Place the form

On a page:

```
add_block target={kind:'page', id:'start'}
  block={type:'core/form', data:{form_id:'newsletter'}}
```

On an existing (imported) HTML page:

```html
<section class="newsletter-signup">
  <h2>Få våra nyheter</h2>
  <x-form id="newsletter" />
</section>
```

`<x-form>` is not a browser-side shortcode. It is replaced during server
preview/build, so it also supports multi-step forms and never needs inline JS.

## Multi-step form

For a funnel, write `steps[]` directly. Each step is a block tree containing
`form/*` field blocks and optional content blocks:

```
update_form form_id=ansokan patch={steps:[
  {id:'company', title:'Företag', blocks:[
    {type:'form/text', data:{name:'company', label:'Företag', required:true}},
    {type:'form/email', data:{name:'email', label:'E-post', required:true}}
  ]},
  {id:'details', title:'Detaljer', blocks:[
    {type:'form/textarea', data:{name:'message', label:'Meddelande'}},
    {type:'form/consent', data:{name:'consent', text:'<p>Jag godkänner …</p>'}}
  ]}
]}
```

Submissions accumulate in one partial record and become complete on the final
step. Abandoned partials use `partial_ttl_days` (default 30).

Navigation: a step may set `submit_label`; otherwise (render version 5+) every
step but the last reads "Continue"/"Fortsätt" and the last uses `submit_text`.
`allow_back` (default on from render version 5) shows a Back button that keeps
the answers; `show_progress: true | "text" | "bar"` shows "Step X of Y" or a
bar. Give a step a `title` or a leading `form/heading`, not both; the write
returns a `warnings` entry when a step has both.

## Storage and integrations

Completed submissions appear in Forms → Submissions. Admins can configure
actions in the form editor:

- Email notification or autoresponder through the site's email connector.
- Generic webhook to a public HTTPS endpoint. The admin chooses an explicit
  field allowlist and signing secret. Typeroll signs the exact request body in
  `X-Typeroll-Signature`, sends an idempotency key, retries transient failures,
  and stores delivery status.

Agents manage the same actions with `read_form` (actions with secrets masked)
and `update_form patch={ actions: [...] }`, with admin permission as in the
portal. `actions` replaces the whole list: read the form, change what you need
and send the list back. Examples:

```
update_form form_id=contact patch={ actions: [
  { type: "email", config: { to: "hello@example.com", subject: "New lead: {{name}}",
    body: "<p>{{message}}</p>", include_all: true, reply_to: "{{email}}" } },
  { type: "email", config: { to: "{{email}}", subject: "Thanks, {{name}}",
    body: "<p>We will get back to you within a day.</p>" } }
] }
```

`include_all` appends every submitted value only to emails with fixed
recipients. An email whose `to`, `cc` or `bcc` uses a `{{field}}` (the
confirmation above) contains only its own subject and body; put the values it
should show in the body as `{{field}}` placeholders.

A `{{field}}` in an HTML body inserts the answer as text, HTML-escaped.
`{{{field}}}` does the same: a visitor's answer is never inserted as HTML unless
the action sets `allow_unescaped_values: true`. Do not set it for a value a
visitor types; a form that uses triple braces says so in `warnings`.

An email action with `trigger: "partial_abandoned"` and `after_hours: 2` is
sent once for a multi-step submission that stopped part-way and has not moved
on for two hours (never for completed ones) — opt-in follow-up on leads who
left after step 1.

A webhook needs `url` (https), an explicit `fields` allowlist and a signing
`secret`; send the masked value back to keep a stored secret.
`get_form_capabilities` lists every action type the site offers, including
types from installed apps, with the config fields each one takes.

For installed extension actions (Core 0.2.123 / runtime 0.45.0 and later), read the
app's instructions with `read_app_documentation` and use the exact namespaced
contribution IDs returned by discovery. Pass `option_sources` for live select/radio
choices; its `field` and optional hidden `notice_field` must already be declared.
Set `config.field_map` explicitly on completion actions: only mapped answers go
to that provider. Verify a fresh date/choice without republishing. Required action
failure must display a retry, not success; inspect submission `action_status`.
Do not write ad-tracking scripts for forms. With Meta Pixel, GA4 or Google Tag
Manager set up in the Integrations app, form conversions (render version 20, or
Integrations `form_conversions: "on"`) send one consent-gated event per
successful submission, with campaign values and an `event_id`. App forms such as
Recurring Events describe their own event; set `conversion` on other forms. When
you switch a site over, remove any custom script that fires on
`typeroll:form-success` in the same publication, or conversions count twice. Check
the outcome with `read_conversion_status` and `send_test_conversion`. For other
success integrations use `typeroll:form-success`, never a MutationObserver or CSS
class. Do not include contact identity in public results.

Email actions send through the site's email provider. Check it with
`get_email_settings`; if `email` is null, connect one with `set_email_settings`
(for example `type: "postmark"`, `from`, `enter_secrets_in_portal: true`), give the
user the `enter_secrets_url` it returns and confirm with `send_test_email` when
they have entered the secrets there. Never ask for a key or password in chat. Without a provider, submissions are stored but nobody is
notified. These tools need admin permission, like Settings → Email & notifications.

`list_form_submissions` reads what visitors sent, `read_form_submission` reads
one entry (admins also see webhook delivery status) and `delete_form_submission`
removes one. Suspected spam is kept out of the list and runs no actions; admins
see it with `list_form_submissions spam="only"` (each with its `reasons`) and
release a real enquiry with `set_form_submission_spam spam=false`, which runs
its held notifications and webhooks once.

`export_form_submissions` returns a form's submissions in the shape of the
portal's export file, a bounded page at a time (`next_cursor` until `complete`
is true): `format="json"` for rows with the values as submitted, `format="csv"`
for CSV text in which cells that a spreadsheet would run as a formula are
neutralised with a leading `'`. A page with no rows and a `next_cursor` is not
the end: keep calling until `complete` is true. Rows are in id order; sort on
`created_at` when the order matters. Spam is left out unless asked for; `from` and
`to` bound the dates. To hand a person a file, point them to **Export** on the
form's Submissions tab, or write the `csv` text to a file unchanged.

## Verify

1. `read_form form_id="newsletter"` and confirm the steps/fields.
2. Preview the page (`get_preview_link` or `get_page_preview`) and confirm the
   authoring reference has expanded to a form with `data-tr-form-el` and the
   platform runtime. Click through every step: previews validate, advance steps
   and explicitly report that nothing was sent when the final step is submitted.
   A free account also shows that an upgrade is needed for real submissions. They store nothing and
   run no actions, so keep the runtime in any review copy.
3. Submit a real test entry on a deployed page and confirm it appears in
   Forms → Submissions.
4. If a webhook is configured, confirm its delivery status
   (`read_form_submission`) and the receiving system's idempotency key before
   deploying.
5. If an email action is configured, confirm `get_email_settings` shows a
   provider and the test message arrived.

## Common patterns

Newsletter:

```json
{"fields":[{"name":"email","type":"email","label":"E-postadress","required":true}]}
```

Contact:

```json
{"fields":[
  {"name":"name","type":"text","label":"Namn","required":true},
  {"name":"email","type":"email","label":"E-post","required":true},
  {"name":"message","type":"textarea","label":"Meddelande","required":true}
]}
```

Booking request:

```json
{"fields":[
  {"name":"name","type":"text","label":"Namn","required":true},
  {"name":"email","type":"email","label":"E-post","required":true},
  {"name":"time","type":"select","label":"Tid","options":["09:00","10:00","14:00"]},
  {"name":"notes","type":"textarea","label":"Kommentar"}
]}
```

Campaign tracking: hidden fields named `utm_*` are filled from the same-named
parameter in the page address (`?utm_source=linkedin`); `default` is sent when
the parameter is missing. Only the current address is read and nothing is
stored in the browser, so no consent is needed; the campaign is not carried
across pages. Other hidden fields always send their `default`.

```json
{"fields":[
  {"name":"email","type":"email","label":"E-post","required":true},
  {"name":"utm_source","type":"hidden"},
  {"name":"utm_medium","type":"hidden","default":"website"},
  {"name":"utm_campaign","type":"hidden"}
]}
```

## Pitfalls

- Do not hand-write a form, token, honeypot, or submit script.
- Every form is protected against spam without setup (honeypot, raw-value
  checks, a per-page-view ticket and Turnstile on render version 35, a content
  filter that also catches HTML markup in answers). Do not add a captcha, honeypot or custom Turnstile script to a page.
  If a site still gets spam, check `get_form_spam_protection`: a
  `live_render_version` below 35 means the site needs a render version upgrade
  and a publication. A site may use its own Cloudflare Turnstile widget with
  `set_form_spam_protection`; a site admin can do the same in the portal under
  Forms → Spam protection, and never needs to paste a secret key into the chat.
- If a real enquiry is missing from the inbox, look in spam
  (`list_form_submissions spam="only"`) before anything else. If the content
  filter keeps catching real enquiries, `set_form_spam_protection
  content_filter="off"` turns it off. An answer with script markup (a
  `<script>` tag, a tag with an event handler, a `javascript:` address in an
  attribute) is kept as spam either way (`script_markup`); release a real one
  by hand. A bare tag name in prose (`html_tag`) never keeps an enquiry as
  spam on its own.
- Do not put a raw `<script>` in page HTML; the sanitizer removes it.
- Do not drop existing actions by accident: `actions` replaces the list.
- Do not send every submitted field to a webhook by default; choose the
  smallest allowlist the external register needs.
- Built-in visitor messages (button defaults, validation and error messages,
  the no-JS confirmation page) follow the site's language: Swedish for `sv`, Dutch for `nl` (published
  forms from render version 45), German, French and Spanish for `de`, `fr` and `es` (from render version 46)
  and English otherwise. Do not add `error_messages` only to translate them.
- `submit_token` is stable until the platform rotates its form-signing secret;
  a rebuild refreshes it after rotation.

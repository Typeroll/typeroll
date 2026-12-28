---
title: Forms Tools
description: Server-backed contact, booking and multi-step forms — HMAC-protected, rate-limited, honeypot-guarded.
---

These tools wrap `/api/v1/sites/{siteId}/forms`, with `/{formId}`, `/{formId}/actions` and `/{formId}/submissions` (with `/export`) beneath it,
and `/api/v1/sites/{siteId}/form-capabilities`.
The same API key works over REST; see
[calling the same operations over REST](../overview/#calling-the-same-operations-over-rest).

See [tr-forms](../../skills/tr-forms/) for the full recipe.

## How a form is stored

A form is a list of **steps**. Each step is a group of field blocks shown
together, so a one-page contact form is simply a form with a single step, and a
multi-step funnel is the same structure with more of them.

You rarely need to think about that. Ask for the form you want and the AI agent builds
the right shape:

```
Create a contact form with name, email, phone (optional) and message.
Recipient: hej@acme.se
```

```
Build a three-step quote request: first the property type,
then square metres and timeframe, then contact details.
```

Multi-step forms save partial answers as the visitor advances, so a drop-off
after step one still tells you something. A partial submission is deleted
`partial_ttl_days` (default 30) after its last step; see
[Privacy and retention](../../apps/forms/#privacy-and-retention).

## Multi-step forms

Each step can set its own button text with `submit_label`. Without one, from
[render version 5](../settings/#render-versions) every step but the last reads
"Continue" ("Fortsätt" on Swedish sites) and the last step uses the form's
`submit_text`; earlier render versions use `submit_text` on every step.

Visitors can go back. A "Back" ("Tillbaka") button appears from the second step
and shows the previous step with the answers kept. Going back sends nothing;
sending an earlier step again updates the same partial submission. It is on by
default from render version 5; set the form's `allow_back` to `false` to hide
it, or `true` to show it on an earlier render version.

Set `show_progress` to show where the visitor is: `true` or `"text"` shows
"Step 2 of 3" ("Steg 2 av 3"), `"bar"` a slim progress bar that screen readers
read as the same text. It counts the steps a visitor passes through, following
`next`. It is off by default.

Give each step either a `title` or a leading `form/heading` block, not both.
From render version 5 a step that starts with a `form/heading` block does not
render its title; on earlier render versions both show, and `create_form` and
`update_form` return a warning.

When a step changes, focus moves to its heading (or first label) and a polite
live region announces it, with "Step X of Y" when progress is shown.

```json
{
  "allow_back": true,
  "show_progress": "text",
  "steps": [
    {
      "id": "contact",
      "title": "Kontakt",
      "submit_label": "Nästa: företag",
      "blocks": []
    },
    { "id": "company", "title": "Företag", "blocks": [] },
    { "id": "message", "title": "Meddelande", "blocks": [] }
  ]
}
```

In the portal, **Forms → a form → Overview → Steps** sets the button labels,
the Back button and progress for a multi-step form.

## `create_form`

Creates a form. Give it fields and a recipient email, and the AI agent wraps them in a
single step for you. For a funnel, describe the steps and it builds them out.

## `read_form`

Returns the form definition with its `submit_token` (HMAC-signed) and
`submit_url`. The token does not expire. The AI agent fetches this when
embedding the form on a page.

## `update_form`

Updates the definition — add or remove fields, reorder steps, change the success
message or recipient.

## After a submission

`success_message` is shown in place of the form when the last step is sent. It
accepts basic formatting and links (for example a booking link), and is
sanitized the same way as page text.

Set `success_redirect_url` to send the visitor on instead — a path on the site
(`/tack/`) or an `https://` address such as a booking page. Other schemes are
rejected, and an empty string clears it. Visitors without JavaScript are
redirected too; a path is resolved against the page the form was on.

## `list_forms`

Returns all forms defined for this site.

## `delete_form`

Deletes a form. Any embed referencing it stops accepting submissions.

## Submissions

| Tool                       | REST                                                                      |
| -------------------------- | ------------------------------------------------------------------------- |
| `list_form_submissions`    | `GET /api/v1/sites/{siteId}/forms/{formId}/submissions`                   |
| `read_form_submission`     | `GET /api/v1/sites/{siteId}/forms/{formId}/submissions/{submissionId}`    |
| `set_form_submission_spam` | `PATCH /api/v1/sites/{siteId}/forms/{formId}/submissions/{submissionId}`  |
| `delete_form_submission`   | `DELETE /api/v1/sites/{siteId}/forms/{formId}/submissions/{submissionId}` |
| `export_form_submissions`  | `GET /api/v1/sites/{siteId}/forms/{formId}/submissions/export`            |

`list_form_submissions` reads what visitors sent, newest first, up to 200 per
page (pass `next_cursor` back as `cursor` for the next page).
`read_form_submission` reads one entry. For admins, both also include each
submission's webhook delivery status (`webhook_deliveries`: status
(`pending` while a retry is scheduled, then `delivered` or `failed`), attempts,
response status, last error), as the portal shows it. `delete_form_submission`
removes a single entry (useful for clearing spam or a test submission) together
with its webhook delivery records. `list_forms` includes each form's
`submission_count`. Reading submissions works with read permission; deleting
needs write permission. A [site member](../../guides/teams-and-roles/#site-members)
also needs the `forms` capability for all of them, the export included.

Submissions kept as spam (see [Protection](#protection)) are left out of the
list. Admins pass `spam: "only"` or `"include"` to see them, and get
`spam_count`; each carries `spam` with its `status` (`flagged` by the checks or
`marked` by hand), `score` and `reasons` (see
[what the reasons mean](../../guides/form-spam-protection/#why-a-submission-was-kept-as-spam)).
`set_form_submission_spam` with
`spam: false` releases one to the inbox and runs the actions it held back, once
(`run_actions: false` skips them); `spam: true` marks one as spam. Both need
admin permission.

A submission's `data` is keyed by field name. Both read tools also return
`fields`: the form's current fields in step order, each with `name`, `label`,
`type` and `step`, so you can name answers the way the form does (a consent
checkbox's label is its text without markup). A name that is no longer on the
form has no entry.

When a visitor ticks a consent checkbox (`form/consent`), the submission also
records the wording they agreed to in `consents`, keyed by field name:
`text` (plain text), `html` (as the form renders it, links included),
`step` and `accepted_at`. Typeroll takes the wording from the saved form when
the step is accepted, not from the visitor's browser. Forms have no revision
number, so the text itself is the record. Publish the site right after you
change a consent text: until then published pages still show the old text,
while new submissions record the saved one. Submissions received before Core
0.3.96 have no `consents`.

Submissions contain no visitor IP address or user agent. Entries saved before
this change never return the IP address; only admins see their earlier
`user_agent`, shortened to 256 characters. When the site sets
`form_submission_retention_days`, completed submissions carry `expires_at`, and
an expired submission is deleted rather than listed or read. See
[Forms privacy and retention](../../apps/forms/#privacy-and-retention).

### Export submissions

`GET /api/v1/sites/{siteId}/forms/{formId}/submissions/export` returns a form's
submissions as a file, for a spreadsheet, a CRM import or your own backup. The
portal's **Export** buttons on a form's Submissions tab download the same file.
Whoever may read the submissions may export them: read permission, and for a
site member the `forms` capability. Nothing else is needed, and nothing more is
exported than that person can already read.

| Parameter  | Meaning                                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `format`   | `csv` (default) or `json`.                                                                                                              |
| `spam`     | `exclude` (default), `only` or `include`. Spam is left out unless you ask for it, and only admins may ask.                              |
| `from`     | Only submissions that arrived at or after this. A date (`2026-03-01`, UTC) or a time with its offset (`2026-03-01T08:00:00Z`).          |
| `to`       | Only submissions that arrived at or before this. A date covers the whole UTC day.                                                       |
| `limit`    | Rows in this response, at most 5,000 (the default).                                                                                     |
| `cursor`   | Where the previous response stopped.                                                                                                    |
| `envelope` | `true` returns JSON with `columns`, `row_count`, `complete`, `next_cursor` and the page as `rows` (or as `csv` text) instead of a file. |

A response holds at most 5,000 rows and about 8 MB of answers and consent
wordings (UTF-8). `Typeroll-Export-Complete: false` means there is more: request
again with the value of `Typeroll-Export-Next-Cursor` as `cursor` and the same
other parameters, until a response has no `Typeroll-Export-Next-Cursor`. Do not
stop at a part without rows: Typeroll reads a bounded number of stored
submissions per request, so with `from`, `to` or `spam=only` on a form with many
submissions a part can hold few rows or none and still name a next cursor.

Rows come in the order of their ids. That is the order they arrived in, with
one exception: a submission that was held while the site was being
[transferred](../organization/) and replayed afterwards has an id that does not
start with its time. It is out of place in the file, and one that is replayed
while an export in several parts is running can be missing from that export.
`created_at` is right in every row; sort on it when the order matters, and
export again after a transfer has finished. Every part is a complete file with its own header row;
`Typeroll-Export-Rows` gives the number of rows in it. The portal fetches all
parts for you and saves them as separate files.

The columns are, in this order: `submission_id`, `created_at` (ISO 8601, UTC),
`status` (`complete` or `partial`, for a multi-step form left before the last
step), `spam_status` (empty, `flagged`, `marked` or `cleared`), `spam_reasons`,
then one column per field: the form's current fields in form order, followed by
the names that only older submissions have, in alphabetical order. A field
whose name is the same as one of the first five columns is exported as
`data.<name>`. A consent checkbox with a recorded wording adds
`<name>.consent_text` and `<name>.consent_accepted_at`.

The export leaves out what the inbox does not show or what is not the visitor's
answer: IP addresses and browsers, the spam score, retention timestamps, the
state of emails, webhooks and app actions, campaign values recorded beside the
answers, and private questionnaire responses. An expired submission is not
exported.

The CSV file is UTF-8 with a byte order mark, quoted as RFC 4180 describes, and
its lines end with CRLF. A field with several values is one cell with the
values joined by `, `. A spreadsheet treats a cell that starts with `=`, `+`,
`-` or `@` as a formula, so a visitor could send one. Typeroll therefore puts a
single quote (`'`) in front of every cell that starts with one of those
characters (or its full-width form), with a tab or with a carriage return, also
when spaces come first. The same is done inside a cell after a semicolon, a tab
or a line break, because a spreadsheet set to another separator starts a new
cell there: Excel in Swedish, German or Dutch splits on `;`, so `x;=1+1` is
exported as `x;'=1+1`. A phone number sent as `+46 70 123 45 67` is exported as
`'+46 70 123 45 67`.
Use `format=json` when a program reads the file: it is an array of rows with
`data` holding the values exactly as submitted, and `consents` when recorded.

The response is sent with `Content-Disposition: attachment` (the file is named
after the form and the day, such as `contact-submissions-2026-03-31.csv`),
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

`export_form_submissions` gives an agent the same rows. MCP returns no file, so
each call answers one page (`limit`, default 200, at most 1,000) with
`next_cursor`; call again until `complete` is `true`. A page without rows that
has a `next_cursor` means continue, not done. With `format: "csv"` the page
comes as CSV text in `csv`, neutralised as above.

The export holds one form's submissions.
[Export a site's content](../../guides/export-and-backup/) leaves submissions
out.

## Email notifications and webhooks

A form can email you, send the visitor a confirmation, or post selected fields
to a webhook after every submission. These are the form's `actions`, the same
list the portal's Forms editor manages. Admins read them with `read_form`
(webhook secrets are masked) and set them with `create_form` or
`update_form patch={ actions: [...] }`. The list replaces the current one, so
read the form first and send back every action you keep.

```
update_form form_id=contact patch={ actions: [
  { type: "email", config: { to: "hello@example.com", subject: "New lead: {{name}}",
    body: "<p>{{message}}</p>", include_all: true, reply_to: "{{email}}" } },
  { type: "email", config: { to: "{{email}}", subject: "Thanks, {{name}}",
    body: "<p>We will get back to you within a day.</p>" } }
] }
```

| Type               | Config                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `email`            | `to`, `subject`, `body` (required; `{{field}}` placeholders), `cc`, `bcc`, `reply_to`, `include_all`, `format` (`html` or `text`), `allow_unescaped_values` |
| `webhook`          | `url` (https), `fields` (the field names sent), `secret` (signing secret; send the masked value to keep it)                                                 |
| `connector:<tool>` | The fields `get_form_capabilities` lists for a connected tool, and optional `consent_field`                                                                 |

A `connector:` action sends the submission to a tool the site has connected, for
example `connector:mailchimp` with `audience_id`, `email_field`, `merge_fields`
(`FNAME=first_name`), `tags` and `double_opt_in` (default true). With
`consent_field`, nothing is sent unless the person ticked that field. The key
belongs to the site, not to the action: connect the tool with
`update_integration` first. A failed attempt is tried again in the background,
as for a webhook, and shows in the submission's `webhook_deliveries`. See
[Integrations](../../apps/integrations/).

A webhook receives a signed JSON `POST` with only the listed fields. Up to
three webhooks of a submission get one attempt while the visitor's request is
running, within three seconds in total; the visitor's confirmation waits no
longer than that for webhooks and never depends on their outcome. Further webhooks, and attempts that
time out or get HTTP 408, 429 or 5xx, are retried in the background about 1, 5,
30 and 120 minutes later, five attempts in total, before the delivery is marked
failed. Other 4xx responses fail at once. Every attempt carries the same event
id (`Idempotency-Key`), so deduplicate on it. On a self-hosted installation the
retries run on the same scheduler as scheduled publishing, so their timing
follows its interval.

`to`, `cc`, `bcc` and `reply_to` take one address or a comma-separated list.
After placeholders are filled in, values that are not email addresses are
dropped. An action left without a valid `to` is skipped; an invalid
`reply_to` falls back to the site's default Reply-To.

A `{{field}}` placeholder in an HTML body inserts the submitted value as text:
`<`, `>`, `&` and quotes are escaped, so markup a visitor types is shown, not
rendered. `{{{field}}}` does the same. Until Core 0.3.172 triple braces inserted
the value as HTML, which let a visitor put links or markup of their own into an
email your form sends. An action that needs that sets
`allow_unescaped_values: true` (admins only, default `false`, HTML format only);
leave it off unless the value is HTML you trust, for example HTML an app passes
when it runs the form's actions. A form whose body uses `{{{field}}}` returns a
`warnings` entry when it is read or written, saying whether the value is escaped
or inserted as HTML. A plain-text body (`format: "text"`) is never
HTML-escaped, and subjects and addresses are not HTML at all.

`include_all` appends every submitted value to the email, one row per field
in the order the fields appear in the form. Each row uses the field's label
(the field name when it has none) and choice fields show the label of the
chosen option. Hidden fields with no value, such as `utm_source` when the
visitor did not arrive from a campaign, are left out. Multi-line answers keep
their line breaks.

`include_all` applies only to emails with fixed recipients. When `to`, `cc` or
`bcc` contains a `{{field}}` placeholder, such as a confirmation to
`{{email}}`, the email contains only its own subject and body and
`include_all` is ignored (the stored value is kept). Put the values the
recipient should see in the body as `{{field}}` placeholders. To send yourself
the full list as well, use a separate action addressed to a fixed address.

Reading and writing actions needs admin permission, as in the portal. With
other permissions `read_form` returns `actions: []` and a write that includes
`actions` is refused with `403`.

### Follow up on abandoned multi-step forms

Actions run when a form is completed. An email action can instead run when a
visitor stops part-way: set `trigger: "partial_abandoned"` and `after_hours`
(1–720). It is sent once for each submission that has finished at least one
step and has not moved on for that many hours, so you hear about a lead who
gave their contact details in step 1 but never finished. A visitor who
continues resets the wait, a completed submission never sends it, and form
previews never store submissions, so they never count. The email lists the
answers given so far (`include_all`). A partial submission is kept until at
least a day after its last follow-up is due, even when that is later than the
form's `partial_ttl_days`, so the follow-up always finds it.

```
update_form form_id=lead patch={ actions: [
  { type: "email", config: { to: "sales@example.com", subject: "New lead", body: "<p>Done.</p>", include_all: true } },
  { type: "email", trigger: "partial_abandoned", after_hours: 2,
    config: { to: "sales@example.com", subject: "Unfinished lead: {{email}}",
      body: "<p>{{email}} stopped after the first step.</p>", include_all: true } }
] }
```

In the portal, set **Send** to "When a started form is abandoned" on an email
action of a multi-step form. The check runs on Typeroll's scheduled work, the
same as scheduled publishing: Typeroll Cloud runs it for you, and a self-hosted
installation runs it from its store objects' alarms and the portal's Cron
trigger (see [Self-hosting](../../guides/self-hosting/)). The email goes out
when the check is due, or at the latest on the next five-minute sweep.

### `get_form_capabilities`

Lists every action type the site can use, with the config fields each one
takes: the core `email` and `webhook` types, connected tools (`connector:<tool>`)
and any type an installed app provides. `available_integrations` names tools the
site has not connected yet. It also lists the prefill sources and the action `triggers`
(`complete`, and `partial_abandoned` for email actions with its `after_hours`
range). This is the same list the portal's
Forms editor offers; read it before writing an app-provided action. Admin
permission (`GET /api/v1/sites/{siteId}/form-capabilities`).

### Email provider

Emails go through the site's email provider (Postmark, SMTP or SES), connected
under **Settings → Integrations → Email & notifications** or with the [email tools](../email/):
`get_email_settings` shows whether one is connected, `set_email_settings`
connects it and `send_test_email` checks it. Without a provider, form email
actions are skipped.

## Rendering

Forms render through the `core/form` block: styled inputs, client-side
validation, and the submit token wired in. You don't hand-write form HTML.
The block's `submit_label` replaces the form's `submit_text` on that page
(from Core 0.2.79; earlier it was ignored).

A required radio group or checkbox group is checked by the browser too (Core
0.2.79): a radio group needs a choice, and a checkbox group needs at least one
checked box, before the step can be sent. The server still validates both.

In a multi-step form the browser checks required fields and formats only for
the step that is showing, so a required field in a later step never blocks an
earlier one; it is checked when its step appears. Each step posts only its own
fields, and the server validates them again.

A required text, email, phone, URL, number, date, text area or select field
carries `aria-required="true"` (every render version), so screen readers hear
that it is required also before the forms script has run. To show it too, set
the form's `required_marker` to `true` (**Forms → a form → Overview**): an
asterisk (*) in the error colour follows the label or question of every
required field. It is off by default, applies on every render version, and
site CSS can change its colour with `--form-required-color`. Screen readers
are not read the asterisk where the browser supports it, because the field
already says it is required; say what the asterisk means in a form heading or
help text if your visitors may not know.

A select (`form/select`) can show a `placeholder`, such as "Välj", as its
first answer until the visitor chooses one; from
[render version 30](../settings/#render-versions) it renders as
`<option value="" selected disabled hidden>Välj</option>`, cannot be chosen
and sends nothing. Earlier render versions show an empty first answer. A
choice with the value `""` keeps `value=""`, so choosing it sends an empty
answer, which a required select rejects; a choice without a value sends its
label.

### Visitor messages

Everything a visitor reads that you did not write yourself follows the site's
language (**Settings → General → Site language**): Swedish on sites whose language is `sv`,
Dutch on sites whose language is `nl` (also `nl-NL` or `nl-BE`; published
forms from render version 45), German, French or Spanish on sites whose
language is `de`, `fr` or `es` (also regional tags such as `de-AT`, `fr-CA` or
`es-MX`; published forms from [render version 46](../settings/#render-versions)),
English otherwise. The forms service answers in the site's language on every
render version. These built-in texts cannot
be changed per form. That covers button defaults, validation messages, errors
such as "Vänta en stund och försök igen." for a step sent too quickly, the
fallback when something goes wrong and the confirmation page shown without
JavaScript. The texts are part of the published form, so a static page needs
no extra request for them. Refusals sent before the server knows the site,
such as the per-IP rate limit or an invalid token, follow the visitor's browser
language instead. Your own texts (labels, `success_message`, `error_messages`)
are shown as written. Error `code`s in API responses stay the same in every
language.

### Campaign parameters in hidden fields

A hidden field named `utm_*` (`utm_source`, `utm_medium`, `utm_campaign`,
`utm_term`, `utm_content` or any other `utm_` name) is filled from the
parameter of the same name in the address of the page the form is on. A visit
to `/kontakt/?utm_source=linkedin` stores `utm_source: "linkedin"` with the
submission and lists it in notification emails. The field's own `value` is
sent when the address has no such parameter, so `value: "website"` on
`utm_medium` marks visits without a campaign. Other hidden fields always send
their own value.

Only the current page address is read, and nothing is stored in the visitor's
browser, so this needs no cookie consent. It needs JavaScript; without it the
fields send their own values. A campaign is not carried from one page to the
next: if visitors land on another page first, link to the form page with the
parameters, or use an app that remembers the campaign (which stores it only
with the visitor's consent).

## Forms in previews

Every preview renders forms in preview mode: the editor's preview, **Preview
site**, preview links (`get_preview_link`), page and revision previews and
`get_page_preview`. No page or form setting is needed. A small "Preview –
nothing is sent" notice (Swedish sites: "Förhandsvisning – inget skickas") sits
on the form, and you can click through it as a visitor would:

- each step is validated with the same rules and messages as the server, and
  the next step follows the form's step order and `next` links (dynamic steps
  are shown too);
- the last step clearly reports that nothing was sent. A free account also
  explains that an upgrade is required to accept submissions. Previews do not
  display a successful-submission message or follow a success redirect;
- nothing is sent: no submission or partial answer is stored, no email,
  webhook or app action runs, and nothing counts towards the submissions inbox.

Preview forms carry no submit token, and the submit endpoint refuses anything
posted from one, so even a preview opened without JavaScript cannot create a
submission. Published pages never contain the preview mode, whatever the URL.
Keep the forms runtime when you build a review copy from `get_page_preview`;
there is nothing to strip or stub. Test real submissions on a deployed page.

## Protection

Every form is protected without setup; see
[Form spam protection](../../guides/form-spam-protection/). Each submission
passes these checks:

- **HMAC token**: signed for each form and embedded in the published page, so
  only the site's own forms can post.
- **Raw values**: a line break or control character in a one-line field is
  refused (`invalid_email` or `pattern`); hidden fields are cleaned.
- **Honeypot**: a field people never see.
- **Rate limit** per visitor address.
- **Ticket** (render version 35): a single-use ticket per page view, fetched
  by the forms runtime.
- **Cloudflare Turnstile** (render version 35): the installation's widget in a
  frame from the forms service, or the site's own widget.
- **Content filter**: links, link markup, HTML markup, template-injection
  probes, spam terms, message templates.
- **Script markup**: a script tag, a tag with an event handler, a `javascript:`
  address in an attribute or as a whole value, or an encoded form of one.

A submission that fails the honeypot, ticket or Turnstile check, contains
script markup, or scores too high on the content filter, is kept as spam: hidden from the inbox, with no
e-mail, webhook, app action or conversion, and deleted after 30 days. The visitor
sees the normal confirmation. An invalid Turnstile answer is refused.

`get_form_spam_protection` reads the protection: `mode` (`own_widget`,
`platform` or `server_only`), `content_filter`, `live_render_version` and
`live_pages_have_ticket` for the live deployment, and the site's own widget.
`live_pages_published` is `false` for a site that was never published: it has no
live pages to upgrade, and its forms get the ticket with the first publication
when `site_render_version` is 35 or later.
`set_form_spam_protection` with `content_filter: "off"` stops the content filter
from keeping submissions as spam; the other checks stay on, the one for script
markup included.

To use the site's own Turnstile widget instead of the installation's:

1. In the site owner's Cloudflare dashboard, open **Turnstile → Add widget**.
   Choose the **Managed** mode and add every hostname the site is served on.
2. Call `set_form_spam_protection` with the widget's site key and secret key, or
   let a site admin paste them in the portal under **Forms → Spam protection**.
   The secret is checked with Cloudflare, encrypted and never returned.
3. Forms on render version 35 use it from their next page view. Pages from
   earlier render versions show it after the site is published.

On pages from earlier render versions, a form requires the widget's answer once
the live deployment carried the widget, or once a verified answer has arrived
from its pages; `get_form_spam_protection` lists these under `enforced_forms`.
If Cloudflare cannot be reached, the submission is accepted and logged.
`delete_form_spam_protection` removes the site's widget. Forms that post to an
app or Extension are not covered.

### Forms that could not be sent

From [render version 45](../settings/#render-versions) a published form tells
the visitor when it could not reach the forms service, when the service
answered with an error or refused a ticket and when the spam check failed, and
reports it to
`POST /api/forms/failure` next to the submit URL. `read_form` returns the
counts as `delivery_failures`:

```json
{
  "form_id": "contact",
  "last_24_hours": {
    "total": 3,
    "late": 1,
    "by_kind": { "network": 2, "timeout": 1 },
    "by_stage": { "ticket": 2, "submit": 1 },
    "by_reason": { "ticket.network": 2, "submit.timeout": 1 }
  },
  "last_7_days": {
    "total": 3,
    "late": 1,
    "by_kind": { "network": 2, "timeout": 1 },
    "by_stage": { "ticket": 2, "submit": 1 },
    "by_reason": { "ticket.network": 2, "submit.timeout": 1 }
  },
  "last_at": "2026-12-25T09:14:03.000Z",
  "notified_at": "2026-12-25T09:14:03.000Z",
  "reported_by_live_pages": true
}
```

- `by_kind`: `network` (no answer at all, often a content blocker or network
  filter), `timeout`, `http_error`, `bad_response`, `security_check_error`.
- `total`: failed attempts, not people; a visitor who tries twice is two.
- `by_stage`: `ticket`, `security_check`, `submit`.
- `by_reason`: stage and kind together. `ticket.*` and `submit.*` other than
  `submit.timeout` mean that nothing was sent or stored; `submit.timeout` that
  the submission may have arrived; `security_check.*` that a form with one step
  was sent without the check and is kept as spam, and a form with several
  steps was not sent.
- `late`: reported by a later page view, because no host answered at the time.
- `notified_at`: when the Organization's owners and administrators were last
  told by e-mail (three attempts from different addresses within an hour, at
  most once per form in 24 hours, through the site's e-mail provider).
- `reported_by_live_pages`: `false` when the published pages are older than
  render version 45 and report nothing; `null` when unknown.

`list_forms` returns `delivery_failures` as a list of the forms with such
reports in the last seven days. Counts are kept for seven days. See
[When a form cannot be sent](../../guides/form-spam-protection/#when-a-form-cannot-be-sent)
for the visitor's texts and what the report holds.

### Tickets for custom front ends

A page that posts to `submit_url` with its own script should first `POST` the
form's `submit_token` as `_token` (form data) or `{ "token": … }` (JSON) to
`/api/forms/ticket` on the same host. The answer is
`{ ticket, nonce, min_submit_ms, expires_in_ms, turnstile }`. Post the form no
sooner than `min_submit_ms` later, with the ticket as `_ticket`. A ticket is
used once and is valid for two hours; on `too_fast`, `ticket_used` or
`ticket_expired`, fetch a new one. When `turnstile` is `{ site_key }`, render
that Turnstile widget with the ticket's `nonce` as its cData; when it is
`{ frame_url }`, show that address in an iframe (add `origin=` with the page's
origin) and take the answer from its `typeroll:turnstile` messages. Send the
answer as `cf-turnstile-response`. Without a ticket, a submission to a site
whose live pages use render version 35 is kept as spam.

## Submit token

The `submit_token` embedded in the form HTML does not expire. It is an HMAC of
the organization, site and form ids, so a long-cached static page keeps
working. It stops being valid only when the installation's `FORMS_HMAC_SECRET`
changes. To rotate the secret without breaking published forms, move the old
value to `FORMS_HMAC_SECRET_PREVIOUS` and set a new `FORMS_HMAC_SECRET`; tokens
signed with either are accepted. Remove the previous secret once the sites are
republished.

## Validation messages and completion

Validation uses the site's Settings language. Each native form field can set
`required_message`; API field definitions can supply `error_messages` keyed by
`required`, `invalid_email`, `pattern`, `min`, `max` or `invalid_boolean`.
Custom messages survive conversion to native blocks and work in preview too.
After completion, the browser focuses the confirmation and scrolls it to the
middle of the window.

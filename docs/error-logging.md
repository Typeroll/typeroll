# Error logging

The portal and the forms service write one JSON line per error to the Worker's log (`console.error` and `console.warn`). Each line has an `event`. Lines from the same request share a `request_id`.

## What is logged

| `event` | When |
| --- | --- |
| `request_failed` | Every answer of 400 and up: method, route pattern, status, the reason given to the caller, ids from the route, the person or API key prefix and the client. 5xx are errors, 4xx warnings. |
| `request_error` | The cause behind a 5xx that a route handles itself, with its stack. |
| `request_crashed`, `page_render_failed` | Nothing caught the error, or a page stopped while it was being written. |
| `mcp_call_failed`, `mcp_transport_error` | A tool call that failed. These answer HTTP 200, so `request_failed` does not see them. Holds the tool, the Site and the names of the arguments. |
| `sign_in_failed` | A sign-in provider (GitHub or OpenID Connect) returned to the portal and the sign-in failed, for example `state_mismatch` when the sign-in already finished in another tab or the page was reloaded. Holds the error `code` and the `provider`. These answer with a redirect (to `/login` for a sign-in), so `request_failed` does not see them. Codes that describe the person's situation (cancelled, expired, unverified address) are warnings; others are errors. |
| `site_context_refused` | An assistant sent a `site_context` that could not be used, and why. |
| `publication_failed`, `build_failed` | A publication or a build that ended without result, whatever engine ran it. |
| `scheduled_work_failed` | A background delivery that failed. It is tried again. |
| `media_migration_failed`, `media_file_failed`, `media_preparation_failed`, `workflow_failed`, `form_webhook_failed`, `extension_event_failed`, `mail_send_failed`, `mail_queue_send_failed` | The named background work failed. |
| `operator_api_failed` | An internal operation failed. |
| `step_skipped`, `maintenance_failed` | The work went on without a step, or with a replacement value. `step` is `file/function/call`. |
| `browser_error` | An error in one of the portal's own pages, reported by `public/error-report.js`. |
| `form_client_failure` | A published form (render version 45) reports that a visitor could not send it (`pages/api/forms/failure.ts`): `stage`, `kind`, `status` or `code`, `render_version`, `late`, `age_seconds`. No answer and no address. |
| `form_client_failure_alert` | Three such reports for one form arrived within an hour, from three addresses and not delivered late; at most once per form in 24 hours. `last_hour`, `by_kind` and `by_stage` are that hour's. `notice` says whether the administrators' e-mail was sent, `operator` whether the installation operator's was (`FORM_FAILURE_ALERT_EMAIL`). |

## What is not logged

- Request bodies, argument values, query strings, full addresses, email addresses and credentials. Messages pass through `redactErrorText` and are cut at 500 characters. Only route parameters listed in `ROUTE_IDS` are written, because others may be secrets.
- An unknown address, and a 401, without any session or key. Those are scanners and signed-out visitors.
- Browser errors on published Sites, and those from browser extensions.

## Writing code that can fail

Use `lib/runtime/error-log.ts`:

- `logError(event, error, fields)` when the caller gets an error or the work stops.
- `.catch(ignoreError(step))` or `.catch(fallBack(step, value))` when the work goes on without the step.
- `logFailure(event, message, fields)` for a failure that is recorded as a result.

`error-log.test.ts` fails when a `catch` answers with a server error without logging or throwing its cause. The module needs Node, so browser code must not import it; the same test checks that.

Nothing sends an alert. To read the lines, use the log destination of your deployment, for example Workers Logs or Logpush on Cloudflare.

# Public deployment availability

## Customer-owned shared builds

The shared organization engine uploads only verified static output. The normal
publication queue checks the immutable Pages deployment and the actual website
and media hosts before showing live links. It checks response bodies against
the artifact hashes and requires removed routes to return 404. A new publication
header cannot make an old body or deleted page pass. Work resumes in bounded
batches through the durable event chain. Only visibility checks without a completion signal use short backoff, bounded by the existing 45-minute verification window. Running builds are not periodically restarted. See [Publication event chain](publication-event-chain.md).

Generated cache directives include `no-transform` so Cloudflare's optional
HTML/image transformations do not change the verified output. This is separate
from `X-Robots-Tag: noindex`: attaching a custom domain does not establish that
the zone's body-rewriting features are disabled. Cloudflare also suppresses
transport compression of uncompressed origin responses carrying `no-transform`.
Do not remove the directive solely because a domain is configured or a
performance audit recommends compression; exact decoded body verification
and a proven replacement for the body-rewrite protection are still required.

The one proven replacement is Typeroll's own Configuration Rule
(`http_config_settings` phase, `set_config` with exactly
`response_body_buffering: "none"`, `ref` `typeroll_compression_<16 hex>` from
SHA-256 of the Organization id, a NUL byte and the Site id) for the exact live
website host. Site ids are unique only within an Organization and a zone can
hold several Organizations' hosts. Core 0.3.79 derived the ref from the Site id
alone: a rule with that old ref is the Site's own only when its expression is
exactly the Site's current or previously frozen host set, and is then moved to
the new ref and hosts with one journaled PATCH. Any other rule with the old ref
belongs to someone else and is never modified. Cloudflare then neither changes
nor buffers response bodies on that host while gzip/Brotli still apply. The
coordinator ensures the rule while freezing a `main` publication whose host is
already the active website host, in an automatic-DNS zone of a connection that
grants `config-settings.read`/`config-settings.write`, and reads it back. Only
an exact read-back (one owned rule, no other enabled rule in the phase setting
`response_body_buffering` to anything but `none`) freezes `transport_compression: { hosts, zone_id,
rule_ref }`, which is part of the publication identity. `_headers` then appends,
after every other rule, `https://<host>/*` with a revalidating `Cache-Control`
and `https://<host>/_astro/*` and `https://<host>/_assets/*` with the immutable
policy, each detaching the earlier policy, all without `no-transform`. Last come
`https://<host>/*.<ext>` rules, lower- and upper-case, for binary formats
(every non-SVG media library extension, fonts, PDF and downloads) that only add
`Cache-Control: no-transform`; Pages joins it to the policy before, so images,
video, audio, fonts and PDFs keep their exact bytes and only text is compressed.
The order matters: Pages applies matching rules in file order. If the file would
exceed Pages' 100-rule limit, the host rules are left out and the host keeps
`no-transform`. pages.dev, Version,
previous, redirect and media hosts, domain preparations and every failure keep
`no-transform`; the rule is never created by a recurring job. Right before the
deployment goes live (the direct-upload finalization of an engine build, or the
Git push of a Pages Git build), the coordinator reads the rule once more. If it
no longer reads back exactly, the job records `transport_compression.state:
"degraded"` with `code: "rule_changed"`; the publication is not blocked because
its headers were already frozen. Losing the publication lease during these steps
stops the attempt like any other step: the report is written only by the lease
holder. Decoded-body verification of candidate and current public files is unchanged.
Cache, security,
publication and optional noindex headers share one global rule: Cloudflare's
uploader discards earlier rules when a pattern occurs more than once. Separate
named-placeholder rules cover project and version `pages.dev` hosts without
exceeding the provider's one-wildcard limit. When Cloudflare
prepends its managed policy to `robots.txt`, the original file must still remain
byte-identical after that marked prefix. This exception does not apply to HTML,
assets or removed routes. It does not change the organization's zone settings.

If another operation renews the saved Cloudflare OAuth grant, an existing
provider client retries a definite 401 once with the changed token from the same
account and connection session. It never retries unchanged credentials or
permission errors, and never moves the operation to a replacement account.

## Earlier direct-upload adapter

Cloudflare upload completion is followed by `running / distributing`. A
successful upload alone does not advance the version's live content cutoff or
reveal live links. The editor, overview and page list display **Distributing…**
and resume verification after navigation or reload.

The Cloudflare adapter stamps a random public `X-Typeroll-Publication` response
header in the static `_headers` file. The status endpoints check generated HTML
routes on the public domain (or configured fallback) and the deployment URL.
An old HTTP 200 response cannot pass: the status and publication header must
both match. Empty publications use a small static marker file so deleting the
last page remains supported. This adds no Worker or Pages Function.

Each status request checks at most eight routes concurrently. Successful batches
are saved on the deploy job. The last batch advances the live version only if
that publication still owns the version. The saved content cutoff remains the
snapshot start time, so edits made during the build do not acquire live links.
A main-version staging upload never advances production state.

The build worker returns after upload; it does not wait for edge propagation.
The browser polls every three seconds and refreshes automatically after
confirmation, deferring refresh while the editor has unsaved changes. With no
browser or API poller open, verification resumes on the next status request.
If a check still fails more than five minutes after upload, the job becomes
`failed / availability_timeout`, keeps the link hidden and offers a retry.
Superseded uploads cannot promote the current version.

Checks use public HTTPS destinations and same-origin redirects. DNS failures,
TLS failures, unavailable pages and stale headers keep the publication pending.
This confirms availability from the portal's network location, not every CDN
edge or end-user network worldwide. Proxies that strip the publication header
and domains redirecting to another origin need configuration correction before
the check can pass.

Dry runs and other adapters retain their existing completion behavior. The
customer-owned pipeline above extends this readiness contract with frozen Git
source, customer build execution and actual static body verification.

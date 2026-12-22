# Hosting Groups

## Accepted design

An Organization owns members, permissions, its GitHub connection, and shared
media storage. A Hosting Group owns a Cloudflare hosting connection and a site
address base. Each Site belongs to one Hosting Group and keeps its own source
repository, Pages project, version branches, and optional website/media hosts.

Create a Default group automatically. Existing organizations and sites resolve
to Default without copying credentials, changing URLs, moving files, or
reconnecting integrations. Only show a group choice when more than one exists.
Groups describe hosting infrastructure, not content categories or niches.

The existing organization Cloudflare connection remains the shared media and
DNS connection. Default reuses it for hosting. Additional groups have separately
encrypted, independently refreshed hosting authorizations. GitHub remains
organization-wide. Never copy a rotating OAuth grant into another connection.

## Domains and accounts

For example, Default uses sites.example.com and a second group uses
sites2.example.com. Register each site hostname with its Pages project, then
create its CNAME in the account which owns the DNS zone. DNS account selection
is separate from Pages account selection. External DNS remains supported with
structured instructions and independent verification. No new registered domain
or transfer of root hosting is required for a group's site address base.

Several Organizations may use one Cloudflare account. Joining one requires an
owner or admin of an Organization that already uses it, and a confirmation that
names those Organizations. Each Organization keeps its own generated resource
names and ownership records, buckets and media hostname; disconnecting a group
removes only that group's use of the account. See
`docs/customer-owned-publishing-setup.md` (Shared Cloudflare accounts).

Cloudflare Pages custom branch domains require proxied Cloudflare DNS. Verify
cross-account branch routing independently; never accept a response from the
production branch as a successful branch publication. Unsupported arrangements
must return an actionable requirement rather than silently route to main.

The organization's shared media hostname stays with its R2 account. R2 custom
domains require a zone in that account; separate subdomain zones require
Enterprise. Hosting Groups do not require their own R2 buckets or media zones.

## Media in static publications

Uploads go directly to verified organization R2 storage. Original files remain
private. Editor/preview and retained public media aliases continue using that
storage. No image binaries or credentials are committed to GitHub.

During a customer build, fetch only the frozen publication's required media
using scoped access, verify content hashes and generate required variants. When
the organization has a shared media host and the site has no media host of its
own, the build engine writes images directly to the public R2 bucket and the
Pages deployment carries only pages; its size no longer grows with the media
library. Objects are immutable and written before the deployment is finalized,
so a page never references a missing image. Website-hosted media of earlier
publications moves to its organization-host key, with one `/media/*` redirect.
Customer publishing requires a media host for a site with media, so this is the
normal path. Without any media host (publications by the CMS's own runner),
public assets are included in the static output under the website's own origin
and a safe media path. Retain previously published paths where required by aliases;
reject collisions with pages or reserved output files. Never copy private
originals merely because they exist in the bucket.

Keep separate website and media host settings. A site media host (for example
`media.<site domain>`) is attached to the organization's public R2 bucket with a
path rule mapping it to the site's folder, and is verified by real bytes before
pages reference it. Its zone must be in the bucket's account; never attach it to
a different account's bucket. Website-served `/media` addresses redirect to it. A customer source build remains independent of the CMS once its
source and required media are available.

## Migration and safety

Use idempotent Default initialization and backwards-compatible reads. Freeze the
group, hosting account, domain revision, and media source in each publication.
Changing settings must not redirect an in-flight job to another account. Moving
an already published site between groups is an explicit hosting migration, not
an ordinary metadata edit.

The hosting migration (`guide_site_hosting_migration`,
`/api/v1/sites/{siteId}/publishing/hosting-migration`, the Hosting Group card in
site settings) copies the exact direct-upload output of the live publication to
a new Pages project in the target account; it never rebuilds. Every file is read
from the live immutable deployment URL and checked against the publication
receipt's SHA-256 and size before upload, and the new deployment must pass the
live publication's static checks. Without the build artifact (kept 7 days) the
owner publishes once with current Core, after reviewing its impact, and starts
again. Nothing is registered on the new project before approval. The website
host then moves by switching its one reviewed DNS record (`dns_switch`,
registration at the switch, automatic restore and deregistration after a
deadline) or by moving the zone (`zone_moves`: pending zone, reviewed DNS copy
with proxy status plus an acknowledged list of what does not move, refused for
DNSSEC-signed zones or a DS record at the registrar, approval refused until the
Pages domain and Typeroll rules are in place unless the owner accepts the gap
until activation, owner changes nameservers, `expect_activation` starts checks
at 2/10/30 minutes and then hourly for a day, no monitor).
The site's group, `hosting_project` and main publication are rewritten only
after the new project is proven to serve (active Pages domain, DNS to the new
project, same publication served). Rollback restores the journaled state until
`cleanup`, which re-proves, detaches the old domain, proves again by traffic and
only then removes the old project and the stored receipt copy (batch delete); a
failed re-attach stops in `attention`. Proofs after the commit follow the
site's current publication; `finish` ends a committed migration and keeps the
old project. Rollback after the commit takes the publishing target's lease. An
open migration holds domain changes (in every write path: settings, prepare,
cutover approval and rollback, validation retry, release, previous-host repair)
and deletion; publishing waits until live and during cleanup, at enqueue and
again when the job runs (after it takes the target lease; `start` sets its
marker and then re-checks publications and domain settings, so either side sees
the other). Provider outages are retried with backoff a bounded number of
times. State lives in `sites/{site}/hosting_migrations/{id}` with a marker on
the site, brought up to date on every read. A site transfer to another
Organization refuses to be proposed, accepted or to freeze the site while a
migration is open (`hosting_migration_in_progress`, also in the freeze's
compare-and-set), and a migration refuses to start on a frozen site.

A transfer with `move_domain` runs the same migration with its target in the
receiving Organization (`transfer_id`, `target.org_id`, `target.site_id`; the
migration has the transfer's id). It assigns nothing to the site: a proven move
stops in `proven`, publishing stays held, and the hand-over sets `handing_over`
and transfers the site (`lib/site-transfer/domain-move.ts`,
`docs/plans/move-site-with-domain.md`). Certificates do not follow a zone to
another account; `activation_gap` lists the hosts without one, for both kinds of
move. Registrations are read from `/registrar/registrations`; the older
`/registrar/domains` reached its end of life on 2026-09-27.

Within one Organization a zone still cannot move away from its media host. In a
transfer the site's own media hosts move with the zone: the receiver's public
bucket gets a copy, live files are written to both buckets, and the hosts are
connected there (`lib/publishing/media-host-move.ts`).

Organization admins manage groups/connections; site admins may only select
eligible organization groups for a site within their scope. UI, authenticated
API, and MCP use the same validation. Reject cross-organization identifiers,
stale revisions, unknown groups, and secrets in public responses.

## Delivery and proof

Hosting Groups shipped in Core 0.1.45 and passed the Cloud staging browser
journey on desktop and mobile. Real cross-account qualification is still
in progress; a second account is connected, but its Cloudflare Git installation
has not yet been verified. The complete pilot is not yet qualified.

1. Default migration, group CRUD, authorization and connection isolation.
2. Publishing UI, site assignment, public API and MCP parity.
3. Group-aware Pages operations and independently selected DNS operations.
4. Static media packaging, legacy aliases, branches and rollback.
5. Focused regressions, full Core gate, immutable release and Cloud staging.
6. Real customer account checks, public-domain migration pilot, desktop/mobile
   screenshots, and an evidence report separating passed and unverified cases.

Cloud production remains outside this staging rollout. Cloudflare's provider
limits still apply to each account; multiple groups do not promise unlimited
provider capacity.

## Provider references

- https://developers.cloudflare.com/pages/configuration/custom-domains/
- https://developers.cloudflare.com/pages/how-to/custom-branch-aliases/
- https://developers.cloudflare.com/r2/buckets/public-buckets/
- https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/

## Public cache after deployment

A successful Pages build can coexist with stale responses on its custom domain.
After the exact static deployment and domain are ready, invalidate only the
site hostname through the DNS-owning Cloudflare account, then verify the public
publication. A separately hosted static media hostname receives its own purge.
Never purge the whole zone or unrelated site hosts. Record successful purges per
deployment and hostname; defer provider rate limits without marking the site live.

New OAuth consent includes the optional `cache.purge` scope. Existing connections
need renewed consent with Cache Purge enabled, or API tokens with Zone → Cache
Purge permission. Missing access returns `publishing_cache_access_required` with
UI instructions. External DNS/CDN operators remain responsible for invalidating
any additional cache they place in front of Pages.

Cloudflare documents hostname purges for every plan, including Free:
https://developers.cloudflare.com/cache/how-to/purge-cache/#availability-and-limits

## Organization setup through MCP

Organization publishing tools do not take `site_id`. An organization with no
sites can list and save Hosting Groups, connect hosting, and configure shared
domains/media. Core 0.1.47 / MCP 0.44.20 corrects the transport schema, which
previously required a site even for these organization operations. Organization
API authorization remains enforced by the public routes. Reading or changing a
site's group still requires access to that particular site.

## Connect Git in an additional hosting account

Typeroll's organization GitHub App and Cloudflare's GitHub integration are
separate connections. Connecting a Hosting Group through Cloudflare OAuth does
not install Cloudflare's GitHub integration in that account.

In Cloudflare, select the new hosting account, then go to **Workers & Pages →
Create application → Pages → Connect to Git → + Add account**. Select the same
GitHub account used by Typeroll and authorize access to all repositories so
future generated site repositories are included. Return to Typeroll and retry
publishing; Typeroll creates the site project. Keep the existing Cloudflare Git
installation connected, since other sites can depend on it.

Core 0.1.48 preserves the provider HTTP status, numeric error codes, hosting
account and Hosting Group when project creation fails. Cloudflare code 8000011
identifies the missing Git installation observed during qualification. Other
permission errors, rate limits and service errors have separate instructions.
Raw provider response bodies are never included in application errors or logs.

See the [Cloudflare Git integration guide](https://developers.cloudflare.com/pages/configuration/git-integration/).

## Remaining cache qualification

The current publication marker proves that the new deployment is reachable; it
does not prove that every removed URL is absent. Real lifecycle qualification
found an old HTML response on a custom hostname even after both hostname and
single-URL purges returned success. The corresponding Pages project URL and a
fresh query returned 404. No custom cache rule explained the difference.
From Core 0.3.147 a temporary redirect covers removed page addresses, but not
removed media. The cache itself remains unresolved: do not treat a successful marker probe or purge API
response as evidence that page removal has passed. Do not purge unrelated
customer hosts or switch traffic to bypass this failure. From Core 0.3.55, a
verified static candidate plus cache evidence and an uncached 404 reports such a
URL as a non-blocking `pages_cache_retention` warning (see
`docs/organization-builds.md`); other mismatches still block.

## Analytics in the hosting account

The Analytics app's Cloudflare Web Analytics site belongs to the account that
hosts the site, and Insights reads that same account. This is the site's
Hosting Group connection (Default reuses the Organization connection), on Cloud
and self-hosted installations alike. A site never falls back to the
installation's account. The account a verified beacon belongs to is recorded in the app's
`setup`; a site that later changes accounts reports `analytics_account_mismatch`
instead of an empty report. Web Analytics sites are recorded as
Organization-owned resources so Organizations sharing an account cannot link
each other's sites.

OAuth consent asks for `account-settings.write` (create the site) and
`account-analytics.read` (reports) with every Connect Cloudflare when the
deployment lists them in `TYPEROLL_PUBLISH_CLOUDFLARE_OPTIONAL_SCOPES` (together
with `dynamic-redirect.read` / `dynamic-redirect.write` for redirect rules,
`account-rule-lists.*` / `mass-url-redirects.*` for bulk redirects and
`config-settings.read` / `config-settings.write` for compressed HTML).
Otherwise they are requested only when a person selects **Approve Analytics
access**. Later reconnects keep them; publishing never depends on them. An
existing connection gets newly enabled scopes through **Approve update**
(`action: "approve_update"`), which continues with every other connection of
the Organization that uses the same Cloudflare account. Each connection keeps
its own grant: refresh tokens rotate, so a grant is never shared between
connections or Organizations. Approving enables Analytics for no Site. API token connections need Account Settings Edit and Account
Analytics Read. Missing access returns `analytics_cloudflare_access_required`
with the next step from `update_app`, `read_app` and Insights. The scope
identifiers must be allowed on the publisher's OAuth client before release.

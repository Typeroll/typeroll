# Move a live site with its domain to another Organization and Cloudflare account

Status: design and implementation plan, December 2026. Not qualified on staging.

One guided flow that combines the site transfer (`lib/site-transfer`) and the
hosting migration (`lib/publishing/hosting-migration.ts`). Neither can do it
alone: the transfer leaves the domain behind, and the hosting migration only
moves between Hosting Groups of one Organization.

## The central choice: the domain moves first, the site last

A transfer with `move_domain: true` has one extra step before `freeze`:
`move_domain`. In it the existing hosting migration runs, with its target in the
receiving Organization's account. The site stays with the sender, unfrozen,
until the receiver's account is proven to serve the domain. Only then does the
ordinary transfer run: freeze, backup, copy, verify, revoke, remove.

Why this order:

- The long, uncertain part (a registrar move can wait five days) happens while
  the site is still whole in one Organization. If it is abandoned, nothing has
  moved and nobody owns a site without its domain.
- The receiver's project gets the exact bytes the live site serves. No build
  runs, so nothing changes for visitors at the switch, and images, forms and
  analytics keep working because the site is still the sender's.
- Everything the sender serves is kept until the receiver has published the site
  itself, which is the transfer's own rule today.

The price: publishing waits from the start of the move until the site has been
handed over, as it does in a hosting migration today. Editing does not wait.

## Reused and new

| Part | Reused | New |
| --- | --- | --- |
| Approval | inventory, digest, 14-day expiry, roles | `move_domain` in the inventory and digest; `accept: true` for one person who runs both Organizations |
| Copy and temporary address | receipt copy, byte checks, static checks | target client, project name and claim belong to the receiver |
| Zone | pending zone, adoption, DNS plan and digest, manual items, rule copy | the list of what waits for activation always needs acceptance; certificate cover of redirect hosts; expiry of a pending zone |
| Activation | `armed`, `expect_activation`, `check_activation`, day of checks | Registrar API that replaced the retired one; instructions per kind of registration |
| Proof | `whoServes` | implicit www redirects are part of it |
| Media host in the zone | media id and keys, live files, public bucket | copy to the receiver's public bucket, a second write of every live file, a comparison before each decision, a proof of which bucket serves |
| Hand-over | freeze … hooks, held form posts, forwarding, 30-day backup | states `proven` and `handing_over`; the receiver starts with the live domain settings |
| Cleanup | serving release, project, repository, files, claims, redirects | the old project gives its custom domain up only after the public address answers with the receiver's own publication |

There is one state machine per site. The migration record carries `transfer_id`
and has the transfer's id, so an interrupted start finds itself again.

## States and approvals

| State | Who acts | Visitors | Way back |
| --- | --- | --- | --- |
| Proposed | an owner of the sender, with the digest | unchanged | cancel, decline, expires after 14 days |
| Accepted → `copying`, `preparing` | an owner or administrator of the receiver, same digest, picks the Hosting Group | unchanged | cancel |
| `ready`: create zone, review DNS, copy DNS | an owner or administrator of the receiver; it writes in their account | unchanged; the pending zone answers nobody | cancel |
| `ready` → `armed` (zone) or `switching` (one record) | an **owner of the sender**, `confirm_live_domains`, and the listed gap accepted | zone: unchanged. Record: see below | withdraw / roll back |
| `armed` | the domain is moved at Cloudflare or the nameservers at the registrar; either side reports it | the sender's deployment serves until Cloudflare activates the new zone | withdraw while the old nameservers answer |
| `switching`, `validating` | Typeroll | see the gap below | roll back, with the limit below |
| `proven` | nobody is in a hurry | the receiver's account serves the same bytes | roll back |
| `proven` → `handing_over` | an **owner of the sender**, `confirm_live_domains`, a fresh proof and an unchanged digest | unchanged | cancel until access is revoked: the content returns, the domain stays `proven` |
| Transfer completed | Typeroll | unchanged | none for the content; the old deployment still exists |
| Receiver publishes once | the receiver | the new publication | the receiver's own |
| Cleanup | Typeroll, when the public address answers with the receiver's publication | unchanged | the backup, 30 days |

One person who is an owner of the sender and an owner or administrator of the
receiver can propose and accept in one call (`accept: true`). It asks for the
same inventory and digest. Later steps check that person's role in the
Organization that must decide, whichever Organization is selected.

If people, keys, apps or shares change during the domain phase, the digest
changes. The hand-over then refuses until the receiver has confirmed the new
inventory (`confirm_inventory`).

Members who may decide are read again at every step. A platform operator cannot
start a move with domain: the live steps need the sender's owner.

## Which way the domain moves

- **The zone moves** (`zone_moves`) when the website host is the zone apex.
  Cloudflare Pages serves an apex only from a project in the zone's own account
  [1].
- **One record is switched** (`dns_switch`) when the website host is a
  subdomain. A subdomain does not need its zone in the project's account [1]; a
  CNAME to the project is enough. The zone stays with the sender, or with the
  receiver when it is already there. Afterwards the receiver's site uses external
  DNS when the zone is not in its account. A Cloudflare for SaaS custom hostname
  gives nothing more here: Pages validates its own custom domains, so it is not
  used.
- **A subdomain with a media host of its own in the zone**: moving the zone is
  proposed, when nothing else of the sender uses it, because that is the only way
  the media host can go on. The receiver may choose one record instead
  (`domain_mode`); then the media host stays with the sender.
- The zone is already active in the receiver's account and the host is the apex:
  refused, because the sender's project cannot serve it either.
- Same Cloudflare account on both sides: refused with the ordinary transfer as
  the answer.

## What visitors meet, and the gap

Cloudflare decides per zone activation, not per resolver: until the new zone is
active the old zone serves every visitor, whichever nameserver answered. At
activation three things must work.

1. **DNS and rules.** Written while the zone is pending. DNS records can be
   added to a pending zone; they are answered but not proxied [2][3]. Rules are
   attempted; a refusal is listed as `copy_rules`.
2. **The website host on the new Pages project.** Registered while the zone is
   pending; a refusal is listed as `attach_pages_domain`. Pages validates over
   HTTP and only once the record leads to it, so the custom domain becomes
   active after the zone does (`validate_pages_domain`, always listed). The old
   project keeps its custom domain until cleanup. When one record was switched
   in the staging qualification of `dns_switch`, that kept every request
   answered. **Whether it also holds when the zone changes account is not
   known**; Cloudflare does not document it. The qualification measures it.
3. **Certificates.** The website host has its own certificate from Pages. A
   redirect host such as `www` does not: it is answered by a rule in the zone and
   uses the zone's certificate. Certificates do not move between accounts, and a
   new zone's Universal SSL arrives 15 minutes to 24 hours after activation
   [4][5]. **Until then `https://www…` fails with a certificate error.** It is
   avoided by ordering an advanced certificate for the new zone before the move;
   Cloudflare deploys it when the zone activates [4]. Typeroll reads the new
   zone's certificates and lists `edge_certificate` with the hosts when none
   covers them, or when it may not read them. A connection made with Cloudflare
   sign-in has no certificate permission today, so there the item is always
   listed; an API token with SSL and Certificates read shows a ready one.
   Typeroll does not order one: it costs money.

4. **The site's own media host.** See the next section: `validate_media_domain`,
   or `attach_media_domain` when Cloudflare refuses the address for a pending
   zone.

So the flow cannot promise zero errors for an apex domain with a `www` redirect
unless a certificate was ordered first, nor for images on a media host inside the
zone. The approval names each item and refuses
without `accept_activation_gap: true`.

For one switched record, the existing rules apply: a validation window of 5–45
minutes that the owner accepts, and an automatic restore.

## A media host inside the zone that moves

`media.<domain>` is the default for new sites, so most sites have one. It is an
R2 custom domain on the Organization's public bucket. Cloudflare requires the
domain to be a zone "in the same account as the R2 bucket" [9], so after the
activation only the receiver's bucket can answer it. A site's files are under
`media/<media_id>/`; that id and its keys follow the site, so the same keys are
right in every bucket and no address in a page changes.

**What can be ready before the zone is active**

| Part | Before activation | Why |
| --- | --- | --- |
| Files | Yes. Copied object by object, checked against the MD5 storage answers | Two ordinary buckets |
| Path rule of the host | Tried with the other Typeroll rules; a refusal is `copy_rules` | A zone rule |
| CORS for browsers that read live files | Yes | A bucket setting |
| R2 custom domain | Tried at the approval; a refusal is `attach_media_domain` and it is done right after activation | The API takes a zone id of the same account [10]. The documentation names no required zone status |
| Ownership and certificate of that domain | No | The API reports `ownership` and `ssl` as pending until the zone answers [10]. Cloudflare says the status goes from Initializing to Active in "a few minutes" [9], and a pending zone is not proxied [2] |

So the approval always lists the media host. The sender's bucket keeps its custom
domain until cleanup, but Cloudflare does not say that it answers after its zone
has moved. What avoids the gap: publish with a shared media host in another
domain before the move. The website then does not depend on this address, and old
image addresses are back within the same minutes.

**What is saved while the move is under way**

Publishing waits, so new images of pages do not appear. Live files do change:
snippets, site fields, live lists and their images, and the files apps keep
current. The order of every write is what makes them safe:

1. Before the first file is copied, the site gets a second bucket
   (`live_files/moving`). Every write and removal of a live file goes to the
   sender's bucket first and then to the receiver's.
2. The copy, and every comparison, reads the sender's file again after writing
   the receiver's. If it changed meanwhile, it is copied again. An older version
   cannot stay on top of a newer one.
3. If the second write fails, the content is saved and the editor is told that
   the live file could not be written. The buckets are compared again before the
   approval, right after activation, at every proof and at the hand-over. Each of
   these stops when the comparison cannot be made.

Visitors therefore read a save within the ordinary minute of cache, from the
sender's bucket before the activation and from the receiver's after it.

**Proof.** Both buckets answer the same, so the content does not show which one
serves. Typeroll writes a file with a random name only to the receiver's bucket,
reads it through the host and removes it. A move is `proven` only when that works
for every media host, and the hand-over proves it again.

**When the receiver takes over.** The pages online are still the sender's
publication, with its design of the live lists and its addresses. The receiver's
site starts with a record of both (`live_files/moved`): where those live files
are, and the frozen source the lists are written from. All live files are written
once more from the saved content after the hand-over, so a save that was stored
but not yet written when the site froze is not lost. From then on the receiver's
saves reach the pages online. Its first publication reads its own address, so the
live files are written there and the record is removed.

**When the media host stays** (one record is switched, or the sender's shared
host in another domain): nothing is copied before the hand-over. The receiver's
saves are written into the sender's bucket until its first publication. After
that an address of the sender's stops changing, which matters to people who
subscribe to a calendar there; `media_host_stays` says so and must be accepted.
The sender's public files are then kept, because its zone still answers.

**Way back.** Rolling back removes the custom domain from the receiver's bucket;
the sender's never went away and has every save. Cancelling also ends the second
write and deletes the copies.

**Cleanup.** After the receiver's publication answers, the media host is proven
again, the custom domain is removed from the sender's bucket, it is proven again
in a later run, and only then are the sender's files deleted.

## The new zone must be complete

A zone that was added to the receiving account earlier is adopted, also when it
is empty. The DNS review lists the records it lacks (`missing`), and applying the
plan adds them. The approval reads both zones again: a reviewed record that is
not in the new zone (`target_zone_records_missing`) or a record changed in the
old one (`dns_revision_conflict`) sends the flow back to the review and approves
nothing. Without this, mail would stop at the activation.

## Moving a registration at Cloudflare Registrar

There is no public API for it. The move is described only for the dashboard
[6]. The Registrar API covers search, registration, contacts, renewal settings
and transfers **from another registrar** with an authorization code; its own
eligibility check answers `domain_on_cloudflare` for a domain already there [7].
The published OpenAPI description has no operation for a move between accounts.

What Cloudflare requires: the zone exists in the target account with a plan,
DNSSEC off, registered more than 10 days ago, no lock or pending registrant
change. The sender starts it, the receiver accepts within five days, and the
registration is then locked against transfers for 30 days [6].

The endpoint Typeroll read registrations from (`/registrar/domains`) reached its
end of life on 27 September 2026 [8]. It is replaced by
`/registrar/registrations/{name}`. The new resource has no nameservers and no
reasons why a move is refused, so Typeroll shows Cloudflare's list instead.

## Way back, point by point

- **Before the new zone is active:** withdraw. Nothing changed.
- **After activation, nameservers at another registrar:** set them back. The old
  zone is `moved`; on the Free plan Cloudflare deletes it after 7 days and purges
  it after 7 more, and a zone added again gets other nameservers [3].
- **After a Cloudflare Registrar move:** the domain would have to be moved back
  to the sender's account. Cloudflare locks it for 30 days after a move and does
  not say whether that covers a move back. **Treat an accepted Registrar move as
  final** and repair forward in the new account. The approval says so.
- **One switched record:** restored by Typeroll, also automatically.
- **During the hand-over, before access is revoked:** cancel. The receiver's copy
  is deleted, the site is unfrozen with the sender and the move is `proven`
  again, so the domain can still be rolled back.
- **After access is revoked:** the transfer finishes. The old deployment stays
  until the receiver has published.

If the zone never activates, Typeroll stops checking after a day, the old
deployment serves on, and the status says what is missing and where. A pending
zone on the Free plan is deleted after 28 days [3]; the status shows that date.

## Cleanup

Nothing that serves is removed before both are true: the receiver has published
the site after the transfer, and the public address answers with that
publication. Its id differs from the copied one, so this shows which account
serves. Then the old project gives up the site's own hosts, the address is
checked again, and the transfer's ordinary removal runs. If the check fails the
hosts are attached again and it is tried later.

Until the receiver publishes, the live pages send forms with the sender's tokens,
which the transfer forwards, and load images from the sender's public bucket
unless the media host moved. The receiver is told to publish once.

## Refused, with the reason and the next step

- A media host inside the zone when the receiver's media storage is not connected
  or is in another account than the Hosting Group, when the sender's is not
  connected, or when the host is the sender's shared one and other sites use it.
- Another site, a sites domain or a mail product of the sender in the zone: as in
  the hosting migration.
- A signed zone or a DS record, a publication without a retained artifact, Bulk
  Redirects, a site imported with its own Pages project, a site on Typeroll's
  hosting service.

## Surfaces

- REST: `move_domain` and `accept` on `/api/v1/sites/{siteId}/transfer`;
  `GET|POST /api/v1/organization/site-transfers/{id}/domain`.
- MCP: `move_domain`, `accept` on the inventory and proposal tools; the new tool
  `guide_site_transfer_domain`.
- Portal: `/app/sites/{siteId}/move` to propose and `/app/settings/transfers/{id}`
  for every later step. Both are pages; no form is in a dialog.
- `guide_site_hosting_migration` shows such a move but does not act on it: other
  people decide there.

## Only a person can do

- Start and accept the registration move, or change nameservers at a registrar.
- Order an advanced certificate, activate or remove other pending zones, set up
  what the plan lists as not moved.
- Approve: propose, accept, switch, roll back, hand over, publish once.

## Could not confirm

- Whether requests are answered between zone activation and Pages validation.
- Whether Pages and R2 accept a custom domain, and rulesets accept writes, for a
  pending zone. All are tried and a refusal is handled.
- Whether R2 accepts a host that the sender's bucket still has, and whether the
  sender's bucket answers it between activation and confirmation.
- How long after the registration is accepted a zone activates.
- Whether the 30-day lock stops a move back.
- The number of pending zones an account may have (Cloudflare code 1118).

## Sources

1. https://developers.cloudflare.com/pages/configuration/custom-domains/
2. https://developers.cloudflare.com/dns/proxy-status/limitations/#pending-domains
3. https://developers.cloudflare.com/dns/zone-setups/reference/domain-status/
4. https://developers.cloudflare.com/fundamentals/manage-domains/move-domain/
5. https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/enable-universal-ssl/
6. https://developers.cloudflare.com/registrar/account-options/inter-account-transfer/
7. https://developers.cloudflare.com/registrar/registrar-api/ and the OpenAPI
   description at https://github.com/cloudflare/api-schemas
8. https://developers.cloudflare.com/fundamentals/api/reference/deprecations/
9. https://developers.cloudflare.com/r2/buckets/public-buckets/#custom-domains
10. `POST` and `GET /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom`
    in the OpenAPI description of [7]

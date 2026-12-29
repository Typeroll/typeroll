# Changelog

## 0.3.188

- **Fix: deleting a branch answers quickly on a Site with many old publication records.** The preview removal added in 0.3.187 went through every record of a deleted branch in the same request, one at a time, including the record each dry run leaves, so `delete_branch` could take longer than a client waits. A record that never published is now dropped directly, the pass after a deletion stops starting work after eight seconds, and the rest continues in the background.

## 0.3.187

- **Deleting a branch takes its published preview offline.** Deleting a branch used to remove only its content in Typeroll, so its static preview kept answering in the Organization's Cloudflare account. The deletion (portal, `DELETE /versions/{versionId}`, `delete_branch`) now also removes the DNS record Typeroll made for the preview address, that address on the Site's Pages project and the branch's preview deployments, and answers with a `preview` object (`status`, `removed`, `left`). Only what Typeroll can tie to the Site is removed; the rest is left and named, and the portal shows it. A branch cannot be deleted while a publication of it runs (`409 publication_in_progress`). The same removal runs in the background after each publication of a Site, which clears previews of branches deleted earlier and the separate `v-…` address of a branch that has since published to the Site's shared preview.

## 0.3.186

- **Fix: the leftover review knows when a file moved before Core 0.3.172.** A legacy public copy is compared with when each published version was built, but moves made before 0.3.172 have no `recorded_at`, so every Site with a published preview version kept all its copies (`still_published`). The move wrote its time to the record's `storage.grant_expires_at`; that time is used when `recorded_at` is missing. A preview built before the move still keeps the copies.

## 0.3.185

- **Fix: the leftover review no longer keeps every legacy public copy of a published Site.** In 0.3.184 a file that the latest publication does not use, and whose record therefore never got a published address, was counted as `still_published`, and so was every key in the layout from before media ids (`orgs/<organization>/sites/<site>/`, counted as `key_outside_site`). A published version built after the move now passes by its time; a file without a recorded address counts as unused when another file of the Site has one; and the older key layout is accepted for exactly its own Organization and Site.

## 0.3.184

- **New: a platform administrator's leftover review also removes earlier copies in the legacy public media bucket.** `reviewPlatformStorageLeftovers` used to report every such copy as `legacy_public_storage` and keep it until the media item was deleted. It now removes one when no publication of the Site can still show the file from there: the bucket is `R2_BUCKET` as configured now (with `R2_PUBLIC_BASE_URL`), the key is under the Site's public media prefix, the latest publication of the main version recorded another address for the file or that it does not use it, and every other published version was built after the move. Anything else is counted under the new reason `still_published`. The existing conditions (connected storage, verified copy, grace period, key not shared) apply unchanged, and a Site's own media chain still never removes from the public bucket.

## 0.3.183

- **New: a domain switch requires a decision for every host of the domain.** Reads return `host_checks.plan` (and the domain guide `host_plan` with one `host_decision:<host>` check per host): the zone apex, `www` and every other name in the zone that leads to the same place and answers, each as website, redirect, media, previous or excluded host, with its DNS records. While a change of the website or redirect hosts is ahead, a host that answers and has no decision is the blocker `host_decision_required`: preparing returns 409, and so does approving, which reads the hosts again. Decide by adding the host to `redirect_hosts` (prepared, approved, switched and rolled back together with the website host) or to the new `excluded_hosts` (`[{ host, reason }]`, in `set_publishing_domains`, the guide's `save` action and **Hosts of the domain** in the site's address settings). An excluded host gets no default www redirect. A live site with no change ahead is never blocked.
- **New: after a domain switch every host is checked on several addresses.** The website host and each redirect host are asked for `/`, `/sitemap.xml`, `/robots.txt`, `/wp-login.php` and a random address over https and http. The website host must answer from the site and a redirect host with 301 to the same address. The job waits while another server answers any of them (`host_probes` on the job) and fails with `host_not_served_by_platform` when the validation window ends; with automatic DNS every switched host is then restored. The recurring serving check asks the same addresses, also of the default www redirect, and raises `domain_served_by_other_host` with `failed_addresses` when a host drifts back. An address without an answer never fails a switch or raises an alarm.
- `get_migration_launch_report` returns `hosts` (`not_configured`, `undecided`, `decided`, `unverified` or `verified`). `launch_ready` is false while a host has no decision (issue `host_decision_required`) or a live host is answered by another server (issue `host_not_verified`).
- **Fix: a www counterpart that another server still answers is no longer shown as verified.** The automatic www redirect was accepted as soon as one address answered 301. It now also checks `/robots.txt`, `/sitemap.xml` and an unknown path; when any of them is not redirected, `implicit_redirects` and `host_checks` carry the warning `www_redirect_partial` with the remedy (add the host as a redirect host, or opt out). Nothing is blocked and no DNS is changed.
- An access provider's invitation roles can carry their name and description in the other interface languages (`describe().invitations.roles[].translations`, optional; contract version 1 unchanged). People and Members show the person's language.
- **New: media records say which film they belong to.** The poster and renditions of a film sent to the Media library carry `film: { id, role: poster|rendition, format, width?, height? }` once its job has been read as done, so a client can show one film as one item (`GET /api/v1/sites/{siteId}/media`).
- **Fix: the portal's own language selector comes back when the shared bar cannot offer the language**: when the bar's answer names no language, or its script has not loaded after five seconds. Before, a provider that declared the choice hid the selector even while its bar was missing.
- The domain guide of a live Site lists `search_console_sitemap` (status `external`): submit the sitemap of the new address in Google Search Console and remove the sitemaps of earlier addresses.
- **Fix: drag and drop is announced in the person's interface language.** Every sortable list and block tree (page, template and global block editors, block type fields and composition, repeated fields, menus) gives a screen reader translated instructions and announcements that name the item; before, most used dnd-kit's English defaults with internal ids.
- Fixed: the Organization and Site API key pages failed hydration (React errors 418 and 425) because dates were written in the server's time zone and locale first; the Global blocks, Menus and Pages lists overflowed a 390px screen where the create button's label is long; the Developer page's forms were unstyled and its rows did not wrap on a phone.

## 0.3.182

- **New: the interface language follows the account of an external access provider** that owns it (optional `describe().language`, contract version 1 unchanged): Typeroll adopts the ID token's `locale` claim at sign-in and `language` in the `navigation` answer afterwards, saves a choice made in the portal with the new optional `setLanguage` (a refusal or an unreachable provider keeps the choice in the browser and never fails the page), sets the shared navigation element's `lang`, listens for its `<element>-language` event and hides its own selector where the bar offers the choice. `POST /api/account/language` then also answers `account` (`saved` or `pending`), and `GET /api/v1/account` gains `account.language`. Without such a provider nothing changes.
- **New: what the Organization's AI keys cost.** Owners and admins see the cost of the Organization's own AI keys under AI assistant › **Usage and cost** (`/app/settings/ai-assistant/usage`): the total and each Site for the last 30 days or a calendar month (UTC), with a column per key when more than one was used, and the cost per use (assistant, second check, pictures, AI workflows, site planning). Amounts are estimates in US dollars from the model catalog's list price at the time of use. Counting starts with this release; the page shows the first recorded day. A Site deleted since keeps its row.
- **New: `GET /api/v1/organization/ai/usage?period=30d|YYYY-MM`** (`read_organization_ai_usage`, portal `GET /api/orgs/ai/usage`) returns `period`, `periods`, `recorded_since`, `total`, `sites`, `keys` (provider and last four characters, never the key), `purposes` and `models`, each with requests, tokens by kind, `cost_usd` and `unpriced_requests`. Another period answers `400 invalid_period`. Organization key, or a personal connection of an owner or admin.
- AI workflow and site-planning requests, the second check and pictures are now counted per Site as well as the assistant's own requests. Requests to a model without a list price (pictures) are counted without a cost.
- **New: the whole portal follows the person's interface language** (English, Swedish, Spanish, German, French, Dutch): the Dashboard, sign-in and account pages, the page, template, block type and global block editors with every built-in block's name, fields, help and options, Media, Fonts, Styles, Forms and responses, Site settings, Publishing, domains and DNS, People, Extensions, redirects, the notebook, packages, branches, Site move and transfer, and Organization settings. English is unchanged. One term list per language (`packages/shared/src/i18n/terms/`) keeps the words the same across areas.
- "Turn into block type" stores the built-in field labels in the person's language. A new settings page, Site field and block type starter get their default labels the same way.
- Refusals, warnings and blockers a person can meet in the portal are answered in the caller's language (the portal's language cookie or `Accept-Language`) in `error`, `message`, `warning`, `reason` and the lists `errors`, `warnings`, `problems`, `blockers`, `issues` and `notes`. Codes are unchanged, callers without a language get English as before, and MCP tool texts, API-contract errors and diagnostics stay English.
- E-mail to people follows the recipient's language, else the Site's, else English: Site invitations, transfer proposals, verification, password reset, the trial notice, failed form delivery, test mail, incoming e-mail that needs attention and owner review. No new e-mail is sent and nobody new receives one.
- A new form's first field label, a new field's label and a new notification's subject and text follow the **Site's** language, like the submit button and the thank-you message already did. Stored forms are not changed.
- The owner review page and the upload link page are shown in the Site's language, else the browser's. `GET /api/owner-review` gains `language`.
- Chat: an action row shows the whole visibility sentence (what visitors see, where and from when) in the conversation's language. New actions carry `visibility.facts`; older messages keep the short form.
- Portal layout for longer words: the editor's top bar stays one row from 1024px (the status sentence shortens with an ellipsis), buttons keep their label on one line and their rows wrap as whole buttons, the phone editor's tabs scroll sideways, and block cards hyphenate.
- Fixed: an invitation to an address with consecutive dots or an invalid domain (`x@invalid_domain..com`) was accepted; Site, Organization and provider invitations now share one check. The Migration page failed hydration in every language. The sidebar's group for the website's parts and the Site picker had the same label in five languages.
- Fixed: the block usage panel could fail on a Site with used block types; template and content type lists said "1 blocks", "1 pages" and "1 custom fields"; the migration status showed the raw id `matched_draft`.
- **New: the built-in AI chat follows the person's interface language** (English, Swedish, Spanish, German, French, Dutch): greeting, suggestions, buttons, placeholders, step names, action rows, attachment texts, confirmations and aria-labels.
- The conversations API answers in the caller's language (the portal's language cookie or `Accept-Language`): refusals by `code`, action `description`, `link_label` and `visibility.message`. Codes are unchanged, and callers without a language get English as before. Snapshot messages have `error_code` (`stopped`, `no_answer`, `run_limit`) for the server's own reasons.
- The assistant answers in the person's interface language when a message has no text of its own, and relays tool texts in the user's language. The second check writes its remarks in the conversation's language, in plain words.
- Tables in the assistant's answers are shown as tables. A failed step no longer shows the tool's raw error text.
- The assistant is told to call `list_styles`, `delete_media` and `read_app_documentation` through `call_tool`, which removes a failed first call.
- Media library: a file chosen while media storage is not connected is refused for that reason, with a link to Publishing, instead of advice about its size. This also covers a large film on a Site with the film app.
- Chat: the suggestions in an empty conversation name only pages the Site has.
- Versions: a merged branch carries `last_merged_at` in `GET /versions`, `read_version` and `list_versions`; the branch stays listed until it is deleted. The portal's version menu reads the current list when it opens and marks merged branches.
- Portal: the sidebar's Organization, workspace, Site and Version labels, "All sites" and the main version's name follow the interface language (en, sv, es, de, fr, nl). The term list gains `term.version` and `term.main_version`.
- Extensions: the empty state no longer points to the catalog when the catalog is empty.
- Portal: a Site address opened while working in another of your Organizations opens the Site there; an address that opens nothing shows a notice on the Dashboard instead of the Dashboard alone.

## 0.3.181

- **Fixed: a large film is refused before it is sent when the Media library takes no uploads.** On an Organization without connected media storage the film was uploaded and re-encoded before it failed at the last step. The film routes now answer `409 film_storage_required` when the upload is opened, `GET …/media/films` answers `available: false` with that code, and `can.films` is false. A film already sent can still be followed.
- The Media library names a film that was sent but could not be prepared as that, instead of "Upload failed", and shows the progress while a film is processed.
- The "Media uploads are disabled" notice links to Publishing when the Organization's own storage is the cause; the note about server environment variables shows only when those are missing.

## 0.3.180

- **New: choose the portal's language.** Each person can read the portal in English, Swedish, Spanish, German, French or Dutch, chosen next to their account in the sidebar and saved with the person (`POST /api/account/language`). Without a choice the browser's language decides. This release translates the sidebar; other screens stay in English until they follow. The choice is the person's own and separate from a Site's language, which decides what visitors read. The shared term list (`packages/shared/src/i18n/terms/<language>.json`) holds the one word per language for each product concept, and a check refuses translations that use another word.
- **New: German, French and Spanish form texts.** A Site whose language is `de`, `fr` or `es` (also regional tags such as `de-AT`, `fr-CA`, `es-MX`) gets the built-in form texts in that language, including the default texts of a new form and of a new e-mail to the visitor. Published forms get them from render version 46; the forms service answers in the Site's language at once.
- The unsubscribe page of app e-mails follows the Site's language (English, Swedish, Dutch, German, French, Spanish).
- **New: large films in the Media library.** On a Site with the Advanced Design app, an administrator can send a film of up to 4 GB (MP4, MOV, WebM) from the Media library or through `/api/v1/sites/{siteId}/media/films`. The app re-encodes it and the library gets an MP4, a WebM and a poster. The original is kept in the Organization's own storage when it has one, unless that is turned off in the app's settings. `can.films` in `GET /api/v1/sites` says where a person can do this.
- **Changed behaviour: the assistant makes larger changes in a branch.** When asked for a larger or vague change to a published page (a redesign, several sections, anything that removes content the person did not name), the built-in assistant creates a branch of the Site, makes the change there and asks for approval, then merges the branch itself when the person approves in the conversation. Small, precise changes are saved directly as before. Publishing stays a separate step. A person who may not merge is told so.
- **New: `client` on assistant messages.** `POST …/chat/conversations` and `POST …/messages` accept `client: "portal" | "mobile_app"`; the assistant then refers to the place the person is in (the Typeroll app publishes under More › Publishing) instead of the portal. Another value answers `400 invalid_client`.
- **New: assistant actions say what they changed.** An action carries `item { type, id? }` (page, page template, content type, branch and others), `visibility { state, message, in_next_publication, unsaved_changes }` where the server knows it, and `version` when the change was made in a branch. The existing `target` is unchanged.
- **New: the page list gives `parent`.** Every page of `GET /api/v1/sites/{siteId}/pages` (`list_pages`) carries `parent`, `null` at the top level.
- **Changed behaviour: a page created under another page gets its parent.** `create_page` takes `parent`, and a page created with a `path` directly below an existing page is placed under it (warning `parent_inferred`; `parent: null` opts out). A `parent` that is not a page yet is still stored, now with the warning `parent_not_found`; a malformed one answers `400 invalid_parent`. Before, the assistant could create `/our-menu/catering` without making it a subpage of Our menu.
- **Fixed: a missing font file answered an empty 500.** `GET /api/sites/{siteId}/fonts/{fontId}/file` now answers `404 font_file_missing`.

## 0.3.179

- **New Site setting: stylesheets in each page.** From render version 37 a published page links three stylesheet files (platform, block and Site styles), which a visitor downloads once and which the page waits for before it is drawn. A Site where most visitors read one page can now set `stylesheet_delivery` to `inline`: the publication writes the same CSS, minified from render version 40, into a `<style>` at the place of each link and writes no stylesheet file, so a first visit needs no stylesheet request. Every page is then larger and carries the CSS again. The default, `files`, is unchanged, the pages look the same either way and previews do not change. Set it in **Settings → Advanced → Stylesheets**, with `PATCH /api/v1/sites/{siteId}/settings` or with `update_site_settings` (admin permission; `null` or `files` restores the default). It applies from the next publication and travels with the frozen publication, so it also works on organization build engines that have not been updated.
- **A 768 px image width.** The published widths were 320, 640, 1024 and 1920, so a slot between 640 and 1024 px downloaded the 1024 px file. A raster image at least 1024 px wide now also gets one mid variant 768 px wide, in WebP and AVIF at the same quality, and the page's `srcset` lists `768w` between `640w` and `1024w`. Measured on a real site, the 768 px AVIF is about 40% smaller than the 1024 px one (531 KB → 323 KB for the eight images of a home page). It is chosen by phones about 400 px wide with a pixel density below 2 and by slots 640–768 px wide; a density-3 phone still takes a wider file. The mid variant is a role of its own (`<name>.mid-m1.w768.<hash>.webp`/`.avif` with one receipt, like the logo variants): the media recipe, the existing variants and their URLs are unchanged, so nothing already published is encoded again and no address changes. The first publication after the upgrade reads each image at least 1024 px wide once and writes its two files, which takes longer on a large library; later publications reuse them. Narrower images, animated images, SVG files and images served as uploaded get none. A page lists `768w` only for a file its publication prepared and verified; `<picture>` markup saved in content keeps its list. Deleting or replacing a media file removes its mid variants with its other copies. No render version is needed: nothing changes in how a page looks, and a Site on an older Core keeps publishing as before.
- **Self-hosted Google fonts are smaller.** Google serves a variable family's whole weight range whatever the stylesheet asks for: Inter came as weights 100–900 (48 KB) on a site that uses 400–700. When a publication copies the fonts, the basic Latin file of a variable family is now limited to the weights the stylesheet declares (Inter 400–700: 39 KB, about a fifth less to download before text is drawn). The letters, the metrics and every declared weight are unchanged; other subsets, static families and uploaded fonts are not touched. A file that cannot be limited, or saves less than 5%, is published as copied. Applies from the Site's next publication; the file gets a new name, as after any font change.
- **Fixed: WOFF and WOFF2 files refused in local development.** Since 0.3.166 the font reader allowed decompression exactly the size the file declares. The local Workers runtime (workerd 2026-09-30) refuses that for most file sizes although the data fits, so an uploaded WOFF2 or WOFF font was refused as damaged and a copied Google font got no measured fallback font there. The decompressor now gets room above the declared size, and output longer than declared is still refused. Typeroll Cloud's runtime read these files correctly.
- **New: the Site list says what you may do.** Each Site of `GET /api/v1/sites` (`list_sites`) now carries `can: { write, publish, media, assistant }`, answered by the same checks the routes make, so a client can show or hide actions without trying them; `access_group: { id, name, default }` with an external access provider; `content_types` for a person limited to some; and `pending_changes: { state, count, last_publication }`, where `state` is `never_published` or `unknown` and `count` is always `null`: counting compares everything saved with the publication, which stays with `GET …/publishing/impact` for one Site. Beside the list, `organizations` names where the caller works with `can_create_sites` and, with a provider, `access_group_label`. The list costs one small read more per Site.
- **New: app pages for people below administrator.** `GET /api/v1/sites/{siteId}/extensions` (`list_extension_installations`) answered administrators only. Anyone else who reaches the Site's apps now gets what the portal's sidebar shows them: the enabled apps with at least one admin page their permission opens, each as `{ id, extension_id, name, developer: { name }, status, pages }` and nothing an administrator configures. `pages` (`{ id, label, icon?, minimum_permission, native }`) is on an administrator's entries too. **Changed behaviour:** `POST …/extensions/{installationId}/launch` (`launch_extension_admin_page`) opens a page that asks for `read` also for a caller who only reads the Site, as the portal does; it refused every reader before. Site members still reach no apps. MCP passes `organizations` on from `list_sites`.
- **A preview link no longer counts as a write.** `POST /api/v1/sites/{siteId}/preview-link` (`get_preview_link`) stores nothing but was counted against the 60 writes a minute that saving shares, so a client that previews often could be refused a save. It is now counted with reads (600 a minute). Who may mint a link is unchanged: write permission, and not on an archived Site or one being transferred. A link shows saved content unless it is minted with `include_working_copy: true`, as before.
- **A publication started through the API names the person.** A publication started with a person's own connection (a personal API token) was listed as "started through the API", with `triggered_by: "api-key:…"`. The job now also carries `triggered_by_name`, the person's name or else their email, in `GET /api/v1/sites/{siteId}/deploys`, `…/deploys/{jobId}` and the build report, and the portal's list says "Anna Andersson, through the API". `triggered_by` is unchanged; a key that belongs to no person gets no name.
- **Fixed: creating a Site through the API follows the portal.** `POST /api/v1/sites`, the two `create-and-…` routes and `create_site` refused a personal connection of anyone but an owner or administrator of the Organization, although the same person could create a Site on the **New site** page. They now answer whoever that page answers: every member without an external access provider, and with one a person with a role in the Organization who holds `typeroll.site.create` in a group as an internal member. `GET /api/v1/organization/access-groups` (`list_access_groups`) answers the same people, so they can choose the group; another member gets `403` `site_create_not_allowed`. A member who is not an owner or administrator starts from another Site only when they may open it and from the collection only with design rights, as in the portal. Every other Organization route still needs an owner or administrator.
- **The portal menu has two choices.** Where an Organization has workspaces, the menu showed three boxes: Organization, Workspace and Site. It now shows Workspace and Site; the Organization is changed in the bar above the portal. Without workspaces the menu shows Organization and Site as before.
- **New: sign-in for the Typeroll mobile app.** The official app signs a person in with OAuth 2.1 in the system browser and then uses the REST API as that person, with the access they have in the portal, on Typeroll Cloud and on a self-hosted installation alike. The client is built in (`typeroll-mobile`, callback `typerollmobile://oauth`, scope `mobile`, S256 PKCE required) and cannot be registered by another client; its tokens are accepted on `/api/v1` wherever a personal token is, checked against the device and the account on every request, and refused by MCP, as MCP tokens are refused by the REST API. A device stays signed in until the person signs out in the app, signs it out in the portal, changes their password or loses their account; a refresh token works once, and one that is used twice signs the device out. `GET /api/version` answers `mobile_app` with the addresses and parameter names, and an event stream opened with an access token ends when that token expires, or within about half a minute of the device being signed out or the account losing access. The approval page tells the person to continue only if they started it from the app on that device. Two sign-ins of the same `device_id` exchanged at the same moment leave one signed-in device: one gets tokens, the other `invalid_grant`, and an approval whose code expired unused is no credential. See **Typeroll app sign-in** in the technical documentation. A self-hosted installation needs nothing beyond `MCP_OAUTH_SIGNING_KEY`.
- **New: Devices on the Account page.** A person's devices signed in with the Typeroll app are listed under **Account → Devices** with the date they signed in and were last used, each with **Sign out**. A person has at most 20; one more signs out the device used longest ago. Devices are not AI connections and are not listed there.
- **New: token revocation.** `POST /api/mcp/oauth/revoke` (RFC 7009, listed as `revocation_endpoint` in `/.well-known/oauth-authorization-server`) ends the connection or device a token belongs to, for the client that holds it. It answers 200 also for a token that was already invalid.
- **New: the app's own account routes.** Only a device of the Typeroll app may call `GET`/`PATCH /api/v1/account`, `GET /api/v1/account/devices` and `…/sessions` with `DELETE …/{id}`, `POST /api/v1/account/organizations`, `…/organization-invitations` and `…/site-invitations`: the person's name, devices and browser sessions, creating an Organization and accepting an invitation, with the portal's rules. An API key, a personal token or an AI connection gets `403` `app_device_required`, and none of the routes creates a credential. Where an external access provider decides who belongs to an Organization, the three last answer `409` `access_managed_externally`. Each change is recorded with the device's connection id, as an API key's prefix is: creating an Organization and accepting an invitation in that Organization's or Site's audit log, and every change as an `app_account_change` line in the server log.
- **New: a person can delete their own account.** With Typeroll's own sign-in, **Account → Delete account** (`/account/delete`) deletes the signed-in person's account after they type their email address, and their password when their sign-in is more than ten minutes old. Every session, device, personal API token and AI connection ends, the person leaves their Organizations and Sites, and the account and its logins are erased; their content, the history and audit log entries that name them, and their conversations with the assistant (which nobody else can open, and which are erased with their Site version or Site) stay with the Organization. Owning an Organization never stops it, and only the account is removed, never an Organization or a Site: before the confirmation the page lists the Organizations left without any member (with their Sites and the number of API keys that keep working; published Sites stay online, and pending invitations to such an Organization and its Sites are revoked, whatever role the person had) and those left without an owner (with the number of members who remain and a link to **Members**, recommending to make someone else an owner first; when no owner and no administrator remains, pending invitations to the Organization are revoked too). An Organization API key cannot create an invitation, to the Organization or one of its Sites, while the Organization has no member: `409 organization_without_members`; the key keeps working otherwise. If the deletion cannot finish, the page says what already happened, including the Organizations already left and whether invitations were revoked. Nobody is promoted automatically; an installation's operator can write an owner's member document. Leaving an Organization on the Members page keeps the last-owner rule. An account cannot be deleted through the REST API or MCP. With provider-only sign-in the account is deleted at the identity provider: set `OIDC_SIGNIN_ACCOUNT_DELETION_URL` to its page, and the provider reports the deletion as an access event (below).
- **New: events from an identity provider.** With provider-only sign-in, `POST /api/access-provider/access-events` takes a form-encoded `event_token`: a JWT signed with the provider's ID token keys, with the header `typ` `access-event+jwt`, `iss`, `aud` (Typeroll's client id), `iat`, `exp`, a `jti` not seen before and exactly one event. The two event names are the provider's own and are settings: `ACCESS_PROVIDER_EVENT_ACCESS_CHANGED` (`{ organization_id, account_id?, kind? }`: Typeroll drops the access answers it kept for that person, or for everyone in that Organization, and asks again) and `ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED` (`{ account_id }`, the subject: the account here is removed with its sessions, devices, tokens and AI connections, also when the provider's `forget` answers that the person is already gone). It answers 200 `{ "accepted": true, … }`, 400 for a token that is not valid, 503 with `Retry-After` when it could not finish, and 404 without provider-only sign-in or with neither name set. A lost event is harmless for access: a kept answer lasts 30 seconds, and back-channel logout ends a deleted account's sessions and devices. When a person's access is next asked for and the access provider's `access` answers the new error code `account_deleted`, the account is removed as for the event; on `sign_in_required` the person's app devices are signed out and nothing is deleted. A provider answers `sign_in_required` from `access` only when the person's link has ended; for a session it can refresh or a condition that will pass it answers `provider_unavailable`.
- **New: an https callback for the Typeroll app (app link).** With the app's identities set (`MOBILE_APP_IOS_APP_IDS` as `TEAMID.bundle.id`, and `MOBILE_APP_ANDROID_PACKAGE` with `MOBILE_APP_ANDROID_CERT_FINGERPRINTS`), an https portal also accepts `https://<portal host>/mobile-app/oauth` as the app's callback, which a phone hands only to that app, and serves `/.well-known/apple-app-site-association` (for that path only) and `/.well-known/assetlinks.json` from those values. `GET /api/version` → `mobile_app` then answers it as `redirect_uri` and every accepted callback in the new `redirect_uris`; without the settings both hold `typerollmobile://oauth` as before. A code is bound to the callback it was issued for. A browser that opens the callback sees a page that says to open the app and passes the code to nobody, and no other client can register the path on the portal's own address (the same path on a client's own host or scheme stays that client's). `MOBILE_APP_REQUIRE_APP_LINK=on` (off by default) accepts only the https callback. Values that are not valid identities are logged and no app can sign in until they are corrected.
- **New setting: `OIDC_SIGNIN_APP_PARAM`.** One `name=value` pair (for example `surface=app`) that Typeroll adds to the OpenID Connect provider's sign-in address when the sign-in returns to the Typeroll app's approval page, so the provider can label that session. Only Typeroll sets it: authorization parameters from a browser are refused as before. The name cannot be a standard authorization parameter or token claim (`sub`, `sid`, `iss`, `aud`, `nonce` and the like), so an ordinary logout token never counts as an app session. Unset, nothing is added. The same name and value, as a claim of a back-channel logout token, marks an ended app session (below).
- **Changed behaviour:** back-channel logout of a whole account also signs out app devices. A logout token with `sub` and no `sid` (sign out everywhere, a password reset, a disabled or deleted account) ends every device of the person signed in with the Typeroll app. A token with `sid`, one browser signing out, ends that provider session's Typeroll sessions and leaves devices signed in. The exception needs `OIDC_SIGNIN_APP_PARAM`: a token with `sub`, `sid` and that name and value as a top-level claim (the provider ended the session it listed for the app) also signs out the person's devices that were approved in that provider session, found by the `sid` recorded on the device also when the browser session is already gone. Personal API tokens, API keys and MCP/OAuth connections stay, as before.
- **New: move a page in the site tree.** `PATCH /api/v1/sites/{siteId}/pages/{pageId}` (`update_page`) now takes `parent`: the id of the new parent page, or `null` for the top level. The field was accepted at creation and in batch writes but silently ignored by `PATCH`. The parent gives breadcrumb ancestry and the pages a "children" menu item lists; it is not part of the address, so a move changes no URL and creates no redirect, and the pages below move with their parent. The move is drafted and saved like other content. Refused with `400 invalid_parent`, `400 parent_not_found`, `409 parent_cycle` (the page itself or a page below it) and `403 structure_locked`. `PUT` keeps the parent unless the body names one.
- **Changed behaviour:** the OAuth token endpoint counts refreshes per connection. `POST /api/mcp/oauth/token` allowed 120 requests a minute per address for everything, so people behind one address (a phone carrier's, an office's) could use up each other's budget. A refresh with a refresh token this server signed is now limited to 10 a minute for that connection and 1200 a minute per address; code exchanges and everything else keep 120 a minute per address. Beyond a limit the answer is `429` with `Retry-After`.

## 0.3.178

- **Changed behaviour:** the deploy list is answered in pages. `GET /api/v1/sites/{siteId}/deploys` and `list_deploys` answered the newest 50 jobs at once, which was still 800 KB of summaries on a large site, and older jobs could not be read at all. They now answer 10 jobs, newest first, with `total` and `next_cursor`; `limit` (1–50) sets the page size and `cursor` (the previous `next_cursor`) reads older jobs, back to the first. A summary also leaves out the publication's bookkeeping (`git_publication`, named in `details_omitted`); `?full=true` and one job (`get_deploy_status`) answer it. A `limit` or `cursor` that cannot be read is refused with 400 `invalid_limit` or `invalid_cursor`. MCP 0.45.235.

## 0.3.177

- **Changed behaviour:** the deploy list answers job summaries. `GET /api/v1/sites/{siteId}/deploys` and `list_deploys` returned every job with all its publication check findings, link warnings and changed pages, which was several megabytes for 50 jobs on a large site and more than an AI client can read. Each job is now answered without `seo_report.errors`, `seo_report.warnings`, `link_warnings` and `changed_pages.pages`; the counts stay (`error_count`, `warning_count`, `link_warnings_total`, the totals in `changed_pages`) and `details_omitted` names what was left out. `?full=true` (`full: true`) answers every job whole as before, and one job (`get_deploy_status`) is always whole. MCP 0.45.234.
- **A scheduled page is called Scheduled.** A draft with a set time to become visible was shown as "Draft" in the page list, the editor's top bar and the sentence about what visitors see, so it looked as if nothing was set. The portal now says **Scheduled** with the time (the page list in the Site's time zone), and `visibility.message` reads "Scheduled. Visitors do not see it until …". The stored `status` is still `draft` and `visibility.state` still `scheduled`.
- **The search field loads after the page.** The Search block fetched Pagefind's script and stylesheet as soon as the page was parsed, in competition with the page's first picture and fonts. It now fetches them once the page has loaded and the browser is idle, or at once when a visitor points at or focuses the field. The space for the field is kept free as before, so nothing moves. Applies at every render version from the Site's next publication.

## 0.3.176

- **The built-in AI assistant keeps conversations and works on the server.** The chat has separate conversations per person and Site version (**New conversation**, a list of earlier ones, delete). A message keeps being answered when the page is closed or the connection drops, **Stop** ends a running answer, and the chat shows the steps as they run, with the reason of a step that failed. The assistant now uses the same tools as an agent connected over MCP, with the same checks and warnings. Messages written in the chat before this version are not carried over.
- **New: Assistant conversations API.** `GET/POST /api/v1/sites/{siteId}/chat/conversations`, `…/{id}`, `…/{id}/messages`, `…/{id}/events` (server-sent events), `…/{id}/stop` and `DELETE`, for the portal, a mobile app or a script, with a personal connection. The snapshot reports what the conversation has used and cost at list price (`usage`). See **Assistant conversations** in the technical documentation.
- **New: second check of the assistant's changes.** After a message that changed pages, blocks, templates or styles, a second, small model reads the changes once against the rules for building on Typeroll and the Site's own guidance; its remarks go back to the assistant, which corrects its work. It never edits or blocks. On by default, switched under **Organization settings → AI assistant → Second check**, `PUT /api/v1/organization/ai/review` and `set_organization_ai_review`.
- **New: choose the model family, also from OpenAI.** Under **Models** an Organization chooses a model family for the assistant and, separately, for the second check; the newest model of the family is used. The families, the model each stands for and its list price are read from the model catalog of the release, not fixed in Typeroll (`PUT /api/v1/organization/ai/models`, `set_organization_ai_models`; family ids such as `claude-sonnet`, `claude-opus`, `gpt-sol`). An Organization can add its own OpenAI API key beside the Anthropic key to choose OpenAI families (**OpenAI API key**, `PUT`/`DELETE /api/v1/organization/ai/providers/{provider}/key`, `set_organization_ai_provider_key`, `remove_organization_ai_provider_key`; MCP 0.45.233). Where nothing is chosen the assistant runs on Claude Sonnet and the second check on Claude Haiku, both newer models than before.
- **New: film in the chat, through Advanced Design.** On a Site with the Advanced Design app, a Site administrator can attach an MP4, MOV or WebM film of up to 4 GB to a message; it is uploaded to the app, which prepares it for the web. Without the app the chat takes pictures only.
- **New: the assistant shows pictures in its answers.** Asked what pictures there are ("What pictures do we have of the arena?"), the built-in assistant searches the Media library and shows the ones that fit as thumbnails; selecting one opens it at full size with its filename, size and alt text. In the conversation snapshot these are `media` on the answer.
- **New: Choose a picture in the chat.** The enlarged view of a picture the assistant shows has a **Choose** button. It sends the choice to the assistant as the person's message with the picture attached; for a proposal it is the yes.
- **The assistant sees large pictures and can look at the Media library.** A picture of more than 3.5 MB attached in the chat was uploaded without the assistant seeing it, which is every full-size photo from a phone. It is now shown to the assistant reduced in size: the Media library's prepared smaller version, or for a file uploaded a moment ago a small copy the browser makes (`preview` on the attachment in the conversations API). The assistant can also look at up to twelve pictures of the Media library per message itself, to write alt text they lack or to judge whether a picture fits.
- **New: the assistant makes pictures, shown as a proposal first.** With the Organization's own OpenAI API key the assistant can make a picture on request. It is stored in the Media library with alt text, shown in the answer marked **Proposal** (`proposed: true`), and placed on a page only after the person says yes; after a no the assistant removes it. The image model is the newest one OpenAI offers the key, read at the time of the request. At most four pictures per message; `usage.images` counts them. The tools for showing, looking at and making pictures belong to the built-in assistant only; an agent over MCP uploads pictures it makes itself.
- **New: the access group is a level people see.** With an external access provider deciding access, the portal shows the group a person works in between the Organization and the Site in the sidebar, also when they have only one, and with more than one they choose another there. The dashboard and the site picker list the Sites of that group (Sites shared with the Organization and Sites a person was invited to are always listed), the **New site** page shows the group the Site is created in and preselects the one the person works in, and `GET /app/switch?organization_id=…&group_id=…` selects a group, when it is the person's. The shared navigation is asked with that group on pages without a Site too. Without a provider nothing changes.
- **New: a provider names the level.** `describe()` may answer `group_label: { singular, plural }` (for example `workspace`, `workspaces`); the portal then says that word wherever it shows access groups, and `list_access_groups` and `get_site_access_group` answer it as `label`. Without it Typeroll says "access group". Fields, routes and tool names keep saying `access_group`.
- **Every Site names its access group.** A Site without `access_group` follows the Organization's default group. Typeroll now writes that group's id on such a Site the next time a person whose access answer names the default group lists the Organization's Sites, with an entry in the Site's access history (`access_group_moved` from no group, actor `system`, a new actor kind). Nobody gains or loses access by it. Without a default group in the answer nothing is written.
- **Fixed: a Page with a cleared order could not be published.** Replacing a Page through the API or MCP with `sort_order: null` saved, but every publication of the Site then stopped at "freezing source" with `publication_internal_error`, and the changes since the last publication could not be shown. A cleared order is now read as no order, like a cleared text or flag.
- **Changed behaviour:** what the assistant may write is decided in the API, for every tool. Scripts are refused (`assistant_code_refused`) unless the Site allows AI to write block scripts, and site-wide scripts, cookie consent scripts, iframe hosts, external routes, the raw HTML block switch, the render version and the Site's agent instructions are refused for the assistant (`assistant_setting_refused`). The assistant cannot change its own permission.
- `create_page` accepts `save` and ignores it: a created page is always saved. Deleting a branch or a Site erases its conversations.
- AI workflows (site planning, content generation, content improvement, schema markup, the SEO audit's prioritization) run on the model family the Organization chose for the assistant, also one of OpenAI's. Until now they always used the default model. On a Site without the AI assistant these workflows are no longer listed under **Workflows**; through the API and MCP they still fail with `ai_not_enabled`.
- Fixed: the built-in assistant could say a change was saved when it was not. A model that asked for a block change and `commit_working_copy` in the same step had both run at once, so the save could finish first, find no draft and answer `ok`. The assistant's tools of one step now run in the order asked for, and `commit_working_copy` answers `committed: false` with the new warning `nothing_to_save` when there was no draft (MCP and REST too).
- **The warning `unknown_icon` reaches every write.** An icon name the core set does not have (`wheat`, `cookie`) is stored and shows nothing. The warning was only given for a block's own icon field on a write of a whole tree, so an icon in a Feature grid item, and any icon sent with `create_page`, `add_block` or `update_block`, went missing without a word. All of them now answer with the warning and close names. `create_page` also reports the other warnings of a written block tree (`custom_styling_in_text`, `unknown_field` and the rest), as `update_page` does.
- The second check no longer sends the assistant back for a line that says nothing is wrong.
- The New site page no longer shows **Plan a new site with AI** when the Organization has not given the AI assistant to new Sites (it was shown disabled), and always links to the site starter on GitHub as the recommended way to build a Site with your own agent.
- An answer written after the second check lists what the check remarked on: `review_remarks` in the conversation snapshot, shown in the chat under **After a second check**.
- `get_preview_link` no longer fails with HTTP 500 on a Site with a form when the portal's own address is not public HTTPS (local development): the link only reads the app releases, and what a publication still needs stays in `derivation`.
- The assistant saves the alt text it writes for an attached picture on the picture in the Media library as well as on the block, and offers to create a content type when asked for news or other recurring content the Site has no type for.

## 0.3.175

- **The built-in AI assistant reads the Site's own guidance.** With every message the chat is given the Site's agent instructions and editorial constraints from **Settings**, and the active rules and the voice document of the Site notebook: what `read_site_instructions` returns over MCP. Until now the chat read none of it, so a rule an editor had approved applied to an agent over MCP and not to the chat on the same Site. Up to 100 rules and the first 12,000 characters of the voice document are included, and the assistant is told when there is more. The guidance gives no tools or permissions and does not replace what the editor asks for. When the notebook cannot be read, the chat answers on the settings' instructions alone.
- **`select_site` returns the Site's guidance.** Its answer carries `site_instructions`, the same object `read_site_instructions` returns for the selected version, so an agent has the instructions, rules and voice without a second call it may forget (MCP 0.45.232). When the guidance cannot be read within eight seconds or the read fails, the selection still succeeds and the answer has `site_instructions_error` instead. `read_site_instructions` is unchanged and reads the guidance again. **Changed behaviour:** the answer of `select_site` is larger, by the size of the Site's rules and voice document.
- **New warning `custom_styling_in_text`.** A write that sends a text with styling of its own, a `style` attribute or a `<style>` element, answers with this warning, which names the field and counts what it found and says what to use instead: a block setting, the block's style field, another block type or a custom block type. Nothing is refused or removed, since migrated and specially designed pages depend on such styling. It is reported once per block for the texts the write sent, by `add_block`, `update_block` and every write of a block tree (at most ten blocks per write) in the API and MCP, and by the chat's `add_block` and `update_block`. Raw HTML blocks (`core/html`) and embeds are not checked. See [Styling inside text](https://typeroll.com/docs/tools/blocks/#styling-inside-text).
- **The assistant sees attached pictures.** A picture attached to a chat message was passed to the model as its address only, so the assistant could place it and not describe it. A PNG, JPEG, GIF or WebP of at most 3.5 MB (10 MB for all pictures of one message) is now also sent as the picture, read from the Site's own Media library record; the address in the request is never fetched. Other pictures stay addresses, and the assistant is told that it has not seen them.
- Chat fixes. An earlier message was dropped from the conversation when the person sent the same text again ("yes"); the stored new message is now left out by its id. A failed turn, stored as `__error__: …`, is no longer read back to the model as something the assistant said. A message that was only attachments keeps their addresses in the conversation, and the conversation always starts with the person. The prompt no longer names a database the product does not use, a tool the chat does not have (`get_site_capabilities`) or a deploy step it cannot do: the assistant says that a person publishes the Site. A Site that has turned the raw HTML block off is told so. The tools and the prompt are sent as one cached block, so the up to twelve requests of one message no longer pay for them each time, and a reply may be 8,192 tokens instead of 4,096, enough for the whole body of a long HTML page.

## 0.3.174

- A live site no longer keeps an earlier domain change that asks for an approval nobody can give. A site could be live on its domain and still store a candidate that is not its live publication, with a preparation asking for approval, when the address had become live without that stored change being the one that was switched. Nothing could remove it: approval is refused on a live site and refresh applied only to a waiting candidate. Now the next publication that goes live at the current address removes it, and **Refresh domain setup** (`refresh` in the domain guide, `guide_publishing_domain_change` with `action: "refresh"`) removes it at once, without a build, a publication or a DNS change. The guide shows the check `stale_preparation` and `next_action: "refresh"` while such a change is stored, and the answer carries `stale_preparation: { cleared, candidate_id }`. The domain change of the live publication is not a leftover: it is kept, with the DNS records it lists (with external DNS, the records your administrator applied), the guide says `next_action: "none"`, and a refresh answers `cleared: false` with `kept: "current_publication"`. A change that was approved, switched and later replaced by newer publications is removed by the next publication, or by a refresh you ask for, without a check or a `next_action` of its own, so existing live sites do not start showing `refresh`. Refresh refuses with `409 domain_rollback_available` while the stored change belongs to the live publication whose traffic switch can still be rolled back, with `409 publication_in_progress` while a publication runs, with `409 domain_revision_conflict` when the `revision` or `candidate_id` it is sent is not the stored one, and, as before, with `409 domain_refresh_not_applicable` for a site that is not live and has no waiting candidate. A candidate that waits for approval is never removed. **Changed behaviour:** `refresh` on a live site answered `409 domain_refresh_not_applicable`; it now answers 200, and `next_action` of a live site can be `refresh` instead of `none`.
- The compression report no longer says that the rule acts on a live website host whose DNS record is not proxied. Cloudflare applies a zone's Configuration Rules only to proxied hosts, so with a DNS-only record the rule existed and read back correctly but did nothing. `job.transport_compression` now has `proxied`: `rule_verified` with `proxied: true` means the live host's record was read as proxied, and `rule_verified` without `proxied` is the report of a domain preparation, whose host is not live yet and whose record is not read. When the live host's record is DNS only, the report keeps state `enabled` with the new code `host_not_proxied`, the `records` it read and a `next_step`; the deployment history shows it, and the `compressed_pages` readiness item notes it without changing its status. A wildcard record that answers the host counts as its record. Code `proxy_unverified` means the record could not be read. A DNS-only record is a working setup: it is not a line in the publication's `warnings`, and nothing fails, delays or blocks a publication.
- `read_publishing_domains` and the domain guide say when the record of the live website host is DNS only with DNS managed by Typeroll: `host_checks.notes` (code `website_record_not_proxied`, severity `info`, with `remedy` and `records`), shown in **Publishing** under **About the live site**, and the guide check `website_record_not_proxied:<host>` with the new status `info`, shown as **Note**. It applies to any website host (an apex, `www` or any other subdomain at any depth) and looks only at the records that answer that host. It asks for nothing: no action is required unless you want Cloudflare's proxy features on the host, it never blocks publishing, preparing, approving or switching, and Typeroll does not change the record. With external DNS a DNS-only record is your choice and is not mentioned. The follow-up checks after a domain switch are unchanged. MCP 0.45.231 describes the new check, note, codes and the refresh on a live site in `guide_publishing_domain_change`, `read_publishing_domains` and `get_deploy_status`; no tool or parameter changed. See [Domains](https://typeroll.com/docs/publishing/domains/#a-live-site-that-still-shows-an-unfinished-domain-change).

## 0.3.173

- **New render version 45: a form says when it could not be sent.** A published form whose visitor cannot reach the forms service (no connection, a content blocker or network filter, or no answer in time) now says that the message was not sent and what to check, instead of "Something went wrong". A form is never sent without the ticket of the forms service: when the service refuses one, the form says so (too many requests, or a problem with the service) and nothing is sent. Before, such a form was sent without a ticket, kept as spam (`no_ticket`) and confirmed to the visitor. A server error or unreadable reply reads as a problem with the service. Requests end: 10 seconds for the ticket, 30 for a submission; one that takes more than three seconds says "Sending your message…". When Cloudflare Turnstile asks the visitor to confirm and the visitor has pressed send, a note by the check says so and the form is sent by itself when the check is done, for at most five minutes (a check that runs by itself for more than three seconds says that it is running); before, it waited 30 seconds in silence and was then sent without the answer. When the check cannot load or never answers, a form with one step is still sent and kept as spam as before, but the visitor reads that the check could not be completed and that the message is held for review, not the confirmation or thank-you page; a form with several steps is not sent at all. A visitor who sends again after a submission that got no answer in time, and whose first submission had arrived, sees the confirmation instead of sending twice. The form and what the visitor typed stay in every case. Sites get this when they are upgraded to render version 45 and published; earlier versions render byte for byte as before. A form that posts to an app's endpoint is unchanged.
- **New: Dutch form texts.** A site whose language is `nl` (also `nl-NL`, `nl-BE`) gets the built-in form texts in Dutch: buttons, validation messages, errors, the no-JavaScript confirmation page and the default texts of a new form and of a new e-mail to the visitor. Published forms get them from render version 45; the forms service answers in Dutch at once. Every other language than Swedish and Dutch still reads English.
- **New: failed attempts are reported, counted and shown.** The page reports each failure to `POST /api/forms/failure` (the form's public token, the step, the kind of failure, an HTTP status or Turnstile error code, the render version, its age; never an answer), at once or, kept in the browser's local storage, with the visitor's next visit to a form. When the installation serves the portal and the forms service from different hosts, the portal's host is tried when the forms host does not answer. The forms service writes one `form_client_failure` log line per report and counts reports per form and hour for seven days, storing nothing about the visitor. The form's page and the forms list in the portal show "N attempts to send this form failed" with the reasons and what became of the answers; `read_form` and `list_forms` return it as `delivery_failures`. Three reports for one form within an hour, from three different addresses and not delivered late, write `form_client_failure_alert` and e-mail the Organization's owners and administrators through the site's e-mail provider, at most once per form in 24 hours. Operators get `listFormDeliveryFailures` in the operator API (feature `form_delivery_failures`) and, with the new optional variable `FORM_FAILURE_ALERT_EMAIL` (one to five addresses), a message of their own through `ACCOUNT_EMAIL` at the same threshold, at most one per Organization per hour and six per hour for the whole installation, whether or not the site has an e-mail provider.
- **Changed behaviour:** every publication now needs the Organization's own R2 media storage, also for a Site without images or other files. Until now the publishing check asked for it (`media_storage_required`, **Publishing → Media storage**) only when the Site had media. A Site without media in an Organization whose storage was not set up, for example after its R2 keys were lost in a reconnect, passed the check, got a publication job and failed later in the build with `build_storage_required`; it is now refused before a job is created, with the link to the setting. The check is the same in the portal, `GET /api/v1/sites/{siteId}/publishing`, `POST …/deploy` and the MCP tools `read_publishing_readiness` and `trigger_deploy` (MCP 0.45.230), for customer publishing and for hosted Sites, and an accepted publication is checked again each time it continues. A media host (`media_domain_required`) is still needed only when the Site has media. Setting up a build engine and running a build already needed this storage, so an Organization that follows the documented setup, on Typeroll Cloud or self-hosted, has no new step. Files uploaded before the Organization connects its storage stay in the installation's draft storage: a Site that is never published can keep them there with no time limit, and without a guarantee that they are kept permanently.

## 0.3.172

- Markup in a form answer is treated as spam. An answer with script markup is kept in the Spam tab with the reason `script_markup`, also when the site's content filter is off: a `<script>` tag; an `<iframe>`, `<object>`, `<embed>`, `<base>` or `<meta>` tag with an attribute; an event handler in a tag or after a quote that closes an attribute; an address that starts with `javascript:`, `vbscript:` or `data:text/html` as an attribute's value, in a CSS `url()` or as a whole value; and the same written with HTML entities, percent-encoding or `\u` escapes. Three further reasons belong to the content filter. `html_markup` is HTML written as HTML (a tag with an attribute, a closing tag, a comment or doctype) and is enough on its own. `template_probe` is a template-injection probe such as `{{7*7}}` and is enough on its own. `html_tag` is a submission whose only tags are bare ones such as `<p>` or `<br>`; it is a weak signal that needs another, so "the `<div>` on our homepage is broken" reaches the inbox. Every submitted value is checked, hidden fields included. Ordinary writing is not affected: `a < b and c > d`, `<3`, `5 > 3`, `<-- arrows -->`, `Anna <anna@example.com>`, `List<String>`, `Skills: JavaScript:4`, `my link shows javascript:void(0)`, a referrer with `?q=javascript%3Avoid(0)`, `the <object> of the contract`, `x = ${7*7}` and `"onload=1 is wrong"` pass. Nothing is thrown away: an administrator releases a real enquiry with **Not spam** as before. See [Markup in answers](https://typeroll.com/docs/guides/form-spam-protection/#markup-in-answers).
- **Changed behaviour:** `{{{field}}}` in the HTML body of a form email now inserts the answer HTML-escaped, like `{{field}}`. Until now triple braces inserted the answer as HTML, so a visitor could put links and markup of their own into an email the form sends, for example a confirmation that seems to come from the site. An email action that needs the earlier behaviour sets `allow_unescaped_values: true` (**Advanced → Allow unescaped values** in the form editor; admins only, default off, HTML format only). The form editor, `GET`, `POST` and `PATCH` on a form and the MCP form tools warn when a body uses triple braces and say whether the value is escaped or inserted as HTML. Plain-text emails, subjects and addresses are unchanged. A value inserted as HTML is no longer read for placeholders of its own: an answer containing `{{other_field}}` used to be filled in a second time.
- A form's submissions can be exported as CSV or JSON: **Export** on the form's Submissions tab, `GET /api/v1/sites/{siteId}/forms/{formId}/submissions/export?format=csv|json` and the MCP tool `export_form_submissions` (MCP 0.45.229). Whoever may read the submissions may export them, the `forms` capability included; spam is left out unless an administrator asks for it with `spam=include` or `spam=only`, and `from` and `to` bound the dates. The columns are the submission id, the time it arrived (ISO 8601, UTC), `status`, the spam state and reasons, then the form's current fields in form order followed by fields that only older submissions have, and the wording of each recorded consent. IP addresses, browsers, spam scores, retention timestamps, action and webhook state, campaign values and private questionnaire responses are not exported. The CSV is UTF-8 with a byte order mark, RFC 4180 quoting and CRLF line ends; a cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return, also after leading spaces, gets a single quote in front so that a spreadsheet does not run it as a formula, and so does such a start inside a cell after a semicolon, tab or line break, where a spreadsheet with another separator (Excel in Swedish, German or Dutch reads `;`) begins a new cell (JSON carries the values as submitted). A response holds at most 5,000 rows and about 8 MB and names the cursor of the next part in `Typeroll-Export-Next-Cursor`; follow it until it is absent, since a part can hold few rows or none and still have a next part. The portal fetches every part. Parts are in id order, which is the order of arrival except for submissions that were held during a site transfer and replayed afterwards; such a submission written while an export in several parts is running can be missing from it. Responses are sent as attachments with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The site content export still leaves submissions out. See [Export submissions](https://typeroll.com/docs/tools/forms/#export-submissions).
- Files no longer stay in the installation's private draft storage after an Organization has connected its own storage. A media file that was copied to the Organization's bucket and verified keeps its earlier copy for seven days, so that a migration can still be checked or reverted, and then the earlier copy is removed. It is removed only when the Organization's copy still answers with the recorded size and checksum, the key lies under the Site's own prefix, and no other record or Site uses it; a Site that is being transferred is left alone. Nothing is removed for an Organization without connected storage, and nothing is deleted from an Organization's own bucket, also when that bucket is the one the installation uses as private storage. Files migrated before this release have no recorded time and are not removed by themselves: one operator call with `apply` (below) starts their seven days and schedules the removal. Earlier copies in the public media bucket from before private storage are not removed this way, since published pages may still link to them; they go when the media item is deleted, as before.
- Fonts move with the media migration. A font uploaded before the Organization connected its storage is copied to the Organization's bucket, checked against its recorded size and SHA-256, and its copy in draft storage is removed after the same seven days. Fonts kept in the document store are unchanged. Deleting a font that has moved also deletes its earlier copy.
- The operator API has the feature `platform_storage_leftovers` with `reviewPlatformStorageLeftovers`: for one Site, one Organization or all, it counts what is still in the installation's storage by storage and kind, how much may be removed now, and what is blocked and why. An object that several records name is counted once. It is a dry run unless `apply` is true, and it ignores the seven days only with `ignoreGrace`. See [Files in the installation's private bucket](https://typeroll.com/docs/guides/self-hosting/#files-in-the-installations-private-bucket).

## 0.3.170

- **Settings → Extensions** shows the permissions an installed app's current release asks for and the site has not approved, each with Typeroll's description of the scope, the app's reason, and whether it is optional and sensitive. An administrator of the owning Organization approves one with **Approve**, which saves the grant and reconnects the app in the same step so that its credential carries the new scope; an optional permission that is granted can be revoked. When the grant is saved but the provider does not accept the connection, the page says so and offers **Retry**. Until now an optional permission added by an update could only be approved through the API.
- An installed app is no longer shown as **Active** when its provider holds no working credential. The card says **Not connected** (for example after the provider refused the connection during installation) or **Reconnect needed** (a permission was approved after the app was last connected), describes the failure in general terms without repeating what the provider wrote, and offers **Reconnect**. Installation reads in the API carry the same as `connection` and `requested_permissions`, and the last delivery is kept on the installation as `last_provisioning` (kind of failure and HTTP status only).
- `PATCH /api/v1/sites/{siteId}/extensions/{installationId}` accepts `reconnect: true` (owning Organization only): after the change it delivers a new credential to the app's `auth.provisioning_url` and reports it as `credential_provisioning` (`connected`, `failed` or `not_required`). The new MCP tool `set_extension_permissions` approves or revokes permissions this way. A refused `POST …/connect` now answers with `code: credential_provisioning_failed` and `provisioning` (`code`, `http_status`, `detail`).
- An optional permission in an install request is no longer left out without a word: the installation succeeds without it, as before, and the answer names it in `warnings` (`optional_scopes_not_granted`). The catalog's install form no longer sends optional permissions and says that they are approved afterwards.
- A `config` key that the release's `config_schema` does not declare is refused with `400 extension_config_unknown_key`, naming the key, on install and on update; before, it was dropped and the request answered 200. A key that only a newer published release declares is still not saved and not refused: `warnings` says that the installed release does not have the setting yet (`settings_not_in_installed_release`). Schemas with `additionalProperties: true` are unchanged.

## 0.3.169

- A site whose apps or forms were used recently can be transferred again. The short-lived request counters Core keeps under a site were not known to the transfer, so its inventory refused the site with `unknown_collection (rate_limits)` until they had run out. They now stay behind with the source and are removed with it.

## 0.3.168

- Apps can keep large originals in the Organization's own storage. With the new scope `originals:write` an Extension installation stores a file of up to 5 GiB (video, audio, pictures, PDF) through `POST /api/v1/sites/{siteId}/app-originals`: Core opens a multipart upload in the Organization's connected R2 bucket and signs one address per part, so the file goes from the app to storage and never through Typeroll. `…/complete` joins the parts and checks the stored size against the declared one; `…/content` answers a short-lived signed address to read the file, with byte ranges; `GET` lists and `DELETE` removes. An original is not a media item: it is not in the media library, is never published and has no public address. An installation reaches only what it stored; a site administrator of the owning Organization lists, reads and deletes all of the site's originals with an API key. An Organization without storage of its own is refused with `organization_storage_required`, so nothing is stored in Typeroll's storage instead. An installation holds at most 500 originals and 500 GiB on a site, all apps of a site 1,000 and 1 TiB. An upload that is not completed within 24 hours is aborted. See [Large originals](https://typeroll.com/docs/extensions/originals/).
- A site that holds originals is not transferred to another Organization: the inventory names the blocker `app_originals_present` until they are deleted, and none can be stored while a transfer is open. The deletion inventory of a site lists its originals (`app_originals`); they are deleted with the site's private storage prefix.
- Media copies no longer wait for a request that has ended. The limit on how many copies run at once was counted for the whole Worker; on Cloudflare Workers a request that ended while it held a place never gave it back, so copies of later requests could wait without end. The limit is now counted per request.
- A preview link created by a person no longer outlives that person's access where an external access provider decides it. Core ends links itself when it removes a member, but a provider removes or lowers access on its own side, and such a link kept answering until it expired. A link now names the person who created it (in the portal, or through their own MCP connection or personal API token) and, with a provider deciding access, works only while that person can still open the site: it stops within 30 seconds of the provider no longer giving them access, the time an access answer is reused. While the provider cannot answer, the link is refused like a session and works again afterwards. Links created with Organization or site API keys or by apps, every link where Core decides access itself, and links created by an earlier release (valid for at most 24 hours) are unchanged.
- The inventory of a site transfer no longer tells an owner whether an Organization id exists or what the Organization is called. A transfer can be proposed to an Organization the owner is not in, by its id; reading the inventory, which writes nothing and tells nobody, answered with the Organization's name for any existing id and with `target_not_found` for others. Unless the caller works in the receiving Organization, the inventory now carries `target_organization_verified: false` and the id in place of the name, and is the same for an id that names no Organization; the digest is unchanged, and proposing the transfer checks the id (409 `site_transfer_blocked` with `target_not_found`). What the receiving Organization sees is unchanged.

## 0.3.167

- A signed-in person is no longer told that their session ended, and the sign-in routes no longer answer with an empty error, when another request had ended early. On Cloudflare Workers, work that a request waits for ends with that request. Sign-in started its provider lookup once and let every later request wait for it, so when the request that began it ended first, the others could never finish in that instance of the Worker until it was replaced. Sign-in, the access provider's answers and its navigation, preview derivations, the renderer's identity and media repairs now let a request wait only for work it started itself; finished results are shared as before.

## 0.3.166

- The portal is used over HTTPS only when its address is HTTPS: a plain HTTP request is sent to the same address over HTTPS, and responses carry `Strict-Transport-Security` and `Referrer-Policy`.
- Confirming an email address ends every earlier session, provider login, personal API token and MCP connection of that account. The password chosen at sign-up is kept when the address is confirmed in the browser that signed up; confirmed elsewhere, the person is signed in by the link and sets a password with **Forgot password?**.
- Removing a member or a site member ends the preview links of the sites they could reach. The answer to a removal, and to a change from owner or administrator to a lower role, lists the API keys that person created (`active_api_keys`), and the Members page names them; nothing is revoked automatically.
- Self-hosting: `ORGANIZATION_CREATION=invited` makes an installation by invitation. The first Organization can be created; after that a person joins through an invitation, and the onboarding page says so. The default `open` is unchanged.
- A shared site is offered, not given: the receiving Organization's owner or administrator accepts or declines it under **Sites offered to your organization**, and the share grants nothing before that. Shares that exist today stay as they are. The API has `GET /api/v1/organization/shared-sites` and `POST /api/v1/organization/shared-sites/{shareId}`, and share lists carry `state`. When one site id matches sites of several Organizations, the request is refused with `site_owner_ambiguous` (HTTP 409) until the owner is named with the `Typeroll-Organization` header or one share is declined.
- Only the owning Organization installs Extensions. When a share ends or drops below administrator, credentials of installations the receiving Organization made are revoked.
- Domains: a shared administrator or a site API key from another Organization manages a site's domains as before, but switching a hostname whose DNS record leads somewhere else needs an owner or administrator of the owning Organization (`owner_approval_required`). A hostname that serves another Organization's site is recognised whichever Cloudflare account hosts that site, before anything is registered. Site DNS editing leaves out names that serve other Organizations in a shared account. Unpublishing names the addresses whose DNS records it could not read. An account that other Organizations have used keeps asking for confirmation after they disconnect.
- The publication marker `/.well-known/typeroll/publication.json` holds the publication id only, no longer the list of pages.
- Authored HTML: text in a `<style>` element cannot open markup, wherever the element stands. The forms script enhances only forms the page rendered itself, and a form's success message keeps links and basic formatting only. A form shell pasted by hand into HTML still submits, without the script's enhancements.
- The API audit log masks secrets and email addresses in its request previews; entries written earlier are unchanged. A site transfer exports form submissions without a form in their sanitised form.
- Fonts are refused when they would unpack to more than 40 MB. Upload links and font uploads stop reading at their size limit, and a used or expired upload link is refused before its file is read. `create_media_upload` and `POST …/media/upload-url` require `size` for every kind of storage (HTTP 400 `media_size_required` without it).
- A migration does not hand an address to the scraping service after the portal refused to fetch it.
- Self-hosting: the installer checks the release attestation against the exact bytes it deploys. The plan, apply, doctor, backup and restore say when `TYPEROLL_STORE_TRANSFER_TOKEN` is still set on the portal, since it is only needed during a backup or restore. `GOOGLE_SEARCH_CONSOLE_CREDENTIALS` is a secret, not a variable.
- Publish requests that arrive at the same moment share one publication. Before, two of them could each queue their own.
- Release jobs install dependencies without a shared cache, and the npm client that publishes is verified by checksum.
- A publication is reported live when Cloudflare has activated the address, not when it first answers. A new address, such as a Site's first `site-….sites.<base>`, answered Typeroll's own check about a minute before browsers could connect over HTTPS, because Cloudflare was still issuing its certificate. The job now waits up to 3 minutes with the phase `activating <host>` (**Activating your address…** in the portal) until Cloudflare reports the Pages custom domain active. A job that finishes without that confirmation says so in `verification_message`, and the list of publications shows **Published · address not confirmed**. A switched domain that already serves the publication is still never rolled back.
- Domains: a hostname that another Cloudflare Pages project of the account holds as a custom domain is refused with `pages_domain_attached_elsewhere`, which names that project and says to remove the hostname there. Before, the preparation failed with `provider_request_failed` and Cloudflare's code 8000018. `guide_publishing_domain_change` with `check` finds it first (`pages_domain_elsewhere:<host>`, `can_prepare: false`). A project of another Organization in a shared account is not named.
- A menu item that lists the terms of a taxonomy no longer gives the warning that the taxonomy "does not exist at this render version" on every publication. The publication check did not read the site's taxonomies; the menu itself was always rendered with them.
- Cloudflare connections made with API keys: the form lists every token permission and what it is for, with the zone permissions that site addresses and domains need (Zone: Read, DNS: Edit, Cache Purge: Purge, Single Redirect: Edit) and the optional ones. The guides have the same table under **API token permissions**. When Cloudflare denies domain access to such a connection, `domain_access_required` names the zone permissions to add to the token; **Allow domain access** is offered only where signing in to Cloudflare is possible.
- Self-hosting: media uploads work on a new installation. The installer created its buckets in the EU jurisdiction but did not tell the portal, so every upload was signed for an address those buckets do not answer on and was refused (HTTP 403). The profile now sets `R2_EU_BUCKETS` itself. Apply once to repair an existing installation.
- Self-hosting: the installation's jurisdiction is a choice. `"jurisdiction": "global"` in `self-host.cloudflare.json` creates the store, the three buckets and their bindings without a jurisdiction, and backups follow it; `"eu"` stays the default. The choice is made at the first apply: the plan refuses to move an installed store to another jurisdiction, because the Workers would start on an empty one. `global` needs Core 0.3.166 or later.
- Self-hosting: the plan passes on why Cloudflare refused a request, such as "Please enable R2 through the Cloudflare Dashboard" on a new account, instead of only the HTTP status. It also says when `core_version` in the configuration pins another release than the checkout. The example configuration no longer pins Core 0.3.6.
- Self-hosting: `/api/readyz` has the optional check `publishing_github_app`, and the doctor lists under `notices` that Sites cannot be published until the publisher GitHub App is configured. The guide says up front what a first publication needs, that the Workers Paid plan and R2 are required, and has a new section that walks through registering the GitHub App, with every form field and permission. The permissions Actions and Workflows were missing from the list.
- Render version 44 (No image element without an image): a hero, testimonial, team member, media card, feature row or author line without its picture has no `<img>`, and a logo or a before/after comparison without its pictures is not shown. Before, the page held an image element without an address. Sites on earlier render versions are unchanged until they are upgraded.
- A Cloudflare connection made with API keys reads as connected on an installation without its own Cloudflare sign-in, in the portal, the API and MCP. Before, the card said "Unavailable" beside a working connection. Without any connection the card leads to the API keys. **Finish R2 setup** says why it asks for keys again.
- The Forms page of a site that was never published says so, instead of saying that its live pages are older than render version 35. `read_form_spam_protection` and the API have `live_pages_published` and `site_render_version`.
- The Publish menu lists what is missing once, not twice.
- A content export leaves out uploads that never completed, which had no file and gave broken addresses. `node scripts/build-export.mjs <unpacked export>` builds the site from an export with its pictures and fonts: it downloads private media with an API key, checks each file against the export and fails when a page loads a file that is not in the build. Pictures are served as originals, without the smaller sizes a publication prepares. The guide states the Node.js minimum.
- MCP: `list_block_types` answers with a short list, a few fields per block type; the answer for the core blocks was about 1 MB. `ids`, `category` and `detail` (`summary`, `schema`, `full`) choose what to read; the field schema that used to be in the default answer is now `detail: "schema"`.
- MCP: on a personal connection, tools that act on no site accept `site_context` and ignore it, instead of refusing the call. A write on a site that was never published names `read_publishing_readiness` under `publishing_setup`, because "waits for the first publication" does not say whether publishing is set up. `create_site` and the two workflows that create a site no longer claim to need an organization API key.
- A site that moved with its domain can give the domain up without publishing first. Before, **Release this domain** was refused because no hosting project was recorded for the site, so the site could not be archived or deleted either.
- The sending Organization can confirm that a moved domain is no longer used, also when the receiver never publishes. Typeroll checks that the domain does not reach the site, and then removes the old hosting, files and repository. The domain still listed as deactivated in the old hosting project no longer stops the confirmation; the cleanup detaches it. Forwarding of forms and analytics then ends 30 days after the domain stopped serving the site.
- Dependency updates for published advisories: parse5 8.1.1 and postcss-selector-parser 7.2.1.

## 0.3.163

- The receiver of a site that moved with its domain can publish it. Before, the note that the domain was moving came along with the site, so its first publication was refused, and the sender's old deployment was kept waiting for it. Sites that already moved are corrected by the transfer's next follow-up, within six hours or when either Organization continues the transfer.
- A deploy through the API and MCP that has to wait answers with the reason and what to do, instead of a general error.

## 0.3.162

- Render version 43 (Space between the blocks in a flow container): blocks in a container with the layout Flow stand apart by `--block-gap-tight`, so a button no longer touches the text above it or the next button. The container's Gap and Gap (px) now apply with that layout, also per screen size; before, they did nothing there. Gap none keeps blocks flush, and sections that follow each other still touch.
- Adding or duplicating a button next to another one in the editor offers **Put them side by side**, which puts them in a row that wraps. Writes through the API and MCP answer with the warning `buttons_without_row`. Below render version 43, saving and publishing name the places where buttons touch each other.
- The last redirect host of a site can be removed, and releasing a domain releases its redirect hosts too. Before, the host stayed in the settings, and no other site of the Organization could use it.
- Moving a site with its domain no longer stops when the Cloudflare connection may not read one kind of rule. The rules it could not read are in the list of what the owner handles. A step that Cloudflare refuses for lack of permission says which request it was, instead of asking to try again.
- Values that no longer apply are cleared where they stayed before: the custom domain fields of a site with bound hosting after its domain is removed, the container version a build agent stopped reporting, and the address of an earlier step in the GitHub connection check.

## 0.3.161

- The Site logo can play a brand's frame animation: the frames step forward when a visitor points at the logo or reaches it with the keyboard, and backwards after, also when it is left halfway. Choose an SVG under **Animation on hover (SVG)** (`hover_animation`, and `hover_duration_ms` for the time). Its frames are groups directly under the root whose id starts with `frame`. The picture stays a sharp vector, `currentColor` follows the text, and there is no JavaScript. Touch screens, visitors who prefer reduced motion and sites with reduced motion see the first frame. It works at every render version, also with SVGs that are in the library already. A logo without it renders byte for byte as before.
- The SVG is written into the page, so it passes the upload sanitizer again there, with stricter rules: no script, event handler or outside reference, no id or class name from the file, and CSS that applies inside the picture only. The portal, `read_media` (`logo_animation`), the write warning `site_logo_animation_unusable` and the publication say when a file cannot be used and why. The page then shows the ordinary logo.
- A picture can always be shown as its original file, without a `<picture>` or smaller versions and also as a background, for film strips and the like: **Always show the original file** in the media library, `use_original` in `update_media` and the API, or the attribute `data-use-original` on one `<img>` in HTML.
- `read_media` and `list_media` return `original_url`, the public address of the original file as the latest publication serves it, or `null` with the reason in `original_url_note`. The file's details in the portal say the same.
- Render version 42 (Image files that match the width in the HTML): an `<img>` in HTML with a `width` in pixels and no `sizes` loads a file for that width, at most the width of the screen, instead of the general size. Only a width the author wrote counts. Sites on version 41 or earlier render byte for byte as before.
- A live site can move to another Organization and another Cloudflare account together with its domain, in one guided flow (**Site settings › Advanced › Move the site together with …**, `move_domain` on `create_site_transfer`, and the new `guide_site_transfer_domain`). The domain and its hosting move first and the site is handed over last, so the old hosting serves every visitor until the new account is proven to serve. An owner of the sender approves the switch and the hand-over. A site on a subdomain moves by one DNS record, without moving its zone. A transfer without `move_domain` works as before.
- A site's own media host in the domain, such as `media.example.com`, moves with it. Its images and files are copied to the receiver's media storage and checked before the approval. Snippets, live lists and app files such as calendars are written to both storages during the move, so what is saved reaches visitors from whichever serves them, and nothing saved is lost at the hand-over. The approval names the media host, because Cloudflare confirms it in the new account only after the switch. For a site on a subdomain with such a host the whole domain is proposed; the receiver may choose one record instead (`domain_mode`).
- After a transfer with its domain, the receiver's changes to snippets, live lists and app files reach the pages online also before the receiver has published the site.
- Before the approval of a zone move, also between Hosting Groups, Typeroll reads both zones again. A reviewed DNS record that is missing in the new zone, or one that changed in the old zone after it was copied, sends the move back to the review.
- The page of the move (**Account › Site transfers**) shows one next step and who decides it, for both Organizations. Before the approval it lists what visitors may notice. What is not known to work without an interruption is said there.
- One person who runs both Organizations can propose and accept a transfer at once (`accept: true`), with the same inventory and digest.
- A move of a zone between Cloudflare accounts, also between Hosting Groups, now says that redirect addresses such as `www` have no certificate until Cloudflare has issued the new zone's, 15 minutes to 24 hours after activation, and asks for `accept_activation_gap: true`. An advanced certificate in the new account removes that. Typeroll waits up to a day for such certificates before it stops.
- Typeroll reads domain registrations from Cloudflare's current Registrar API. The endpoint used earlier reached its end of life in September 2026. The guidance says that a Cloudflare Registrar move is made in Cloudflare's dashboard and should be treated as final.
- A hosting migration follows a verified `www` redirect to the new project and proves it. The status shows when Cloudflare deletes a pending zone that was not activated. A step that Cloudflare refused after activation is done again by `check_activation`; before, it was only checked. A zone that holds the Organization's shared media host is refused.
- After a site transfer, Typeroll deletes the sender's public copies of the site's files as documented. Before, its storage client reached only the private bucket, so they were left and listed for removal by hand.
- Files that are streamed to storage from the Workers runtime carry their length. Storage refuses an upload without it, which could stop the copy of a site's media in a transfer.
- Dependency updates for published advisories: sanitize-html 2.18.2, domutils 4.1.2 with css-select 7, and hono 4.13.28.

## 0.3.159

- Render version 41 (Form buttons follow the site's button style): the submit button of a form takes the site's first style with the role Button, as other blocks' buttons do since render version 33. Earlier it had the corners of the form's fields. Another style can be chosen for one form or for all. Sites on version 40 or earlier render byte for byte as before.
- An email account can be set up without a secret in a conversation. `set_email_settings` with `enter_secrets_in_portal: true` stores everything else and returns the portal page where an administrator checks the settings and enters the keys. The current account keeps sending until then.
- `get_organization_api_key_link` gives the page where an owner or administrator creates an organization API key, with a suggested name. The key lists and the refusal to create a key over the API return the same page as `create_url`. A link for another organization than the open one creates nothing.
- While a new domain is prepared, Typeroll warns when its www address has no DNS record or points at another server. Earlier this showed only at the first publication after the switch.
- Before a domain switch, a sharing image at the future address is reported as waiting for DNS (`media_check.status: "waiting_for_dns"`) instead of as failing. Images that visitors see on the page are still reported when they are not served.

## 0.3.158

- Apps can have files on a site that follow every save, such as a calendar people subscribe to, without a database, storage or credentials of their own (manifest `live_files`, Extension runtime 0.50.0). Core sends the app the records visitors may see and writes the `.ics`, `.csv` or `.vcf` files it returns beside the site's live files. A save or a publication never waits for the app. A failed call is tried again, ever further apart, and the files from before stay. They are removed when the app is disabled or uninstalled and when the site is archived. The site needs a media host.
- What visitors see of a record includes such files: it is **Visible** in, for example, a calendar as soon as the file holds the saved version, also when the record's own page waits for a publication. `visibility.shown_in` names the file with `kind: "file"` and its address.
- Editors can fetch records from a system outside the site with an app (manifest `content_sync`): a button on the content type's list and on the app's page. New records become drafts and changes become proposals with both values, on a page of their own. Nothing visitors see changes before the editor uses a proposal or presses **Show on the site**. What an editor changed stays, a record an editor made is only asked about, an answer is remembered until the source says something else, and an old proposal never overwrites a newer edit. A record is not shown there while a required reference is a draft; both can be shown together. Fetching needs the right to change those content types, not to administer the site. There is no scheduled fetching.
- REST and MCP have the same steps with one `content_source` object: `list_content_sources`, `read_content_source`, `fetch_content_source`, `accept_content_proposals` and `show_content_records`. `read_app_files` and `rewrite_app_files` do the same for the files.
- An installed app has a page of its own (**Open** in Extensions) with its files, its source and its settings as a form. Keys are entered in a password field, are never shown again and can be replaced at any time. Installing and activating an app ask for its settings in the same way instead of for JSON. `null` in `config` clears a stored value.
- A form for an app's Site records offers the site's own content types and fields where the record type asks for them (`format: "content_type"` and `"content_field"`).
- Component calls (`component_variants` and `default_markup`) for an app with `live_files` also carry its records and where its files are. The calls to every other app are unchanged.

## 0.3.157

- The editor, the Pages list, the publish menu, the API and MCP say what visitors see now and what waits for a publication, in the same words. A page or record is **Visible** or a **Draft**; only the whole site is published. Stored status values and API values are unchanged (`published` is the value behind **Visible**). Earlier a match in a list that updates without publishing was already public while the editor said "Saved · pending deploy".
- The save button says what a save does: **Save draft**, **Save**, or **Save and show on the site** when visitors see the change at once. The status line follows the save: it says **Visible on the site since** a time, and where, only when the list's file was written with exactly the saved version or the last publication includes it. While a file is being written it says so, and a write that failed is shown with **Try again**. A save never waits for this and never fails because of it.
- A record without a page of its own has a **Visibility** choice at the top of its form.
- Every write to a page or record through the API and MCP answers with `visibility`: `state`, `visible_since`, `shown_in`, `waits_for_publication`, `earlier_version_visible`, `live_on_save`, `settled`, `problem` and a `message` in plain sentences. So do `read_page`, `batch_read_pages`, bulk replacement, a merged branch and the in-app assistant. The new `read_page_visibility` gives the outcome of a save (`GET /pages/{pageId}/visibility`), and `retry_page_visibility` (`POST`) writes again what failed. Existing response fields are unchanged. Tool descriptions, server instructions and skills no longer tell agents that saved means not public.
- What waits for a publication no longer counts records that visitors see already. The publish menu, the overview, `get_publication_impact` and `get_publication_plan` name them apart (`already_live`, `already_live_total`), and say what the publication still updates for them: other pages that show them, search on the site and what search engines read. The buttons say **Publish** where they said **Deploy**.
- A page that a merged branch or a schedule changed counts as changed since the last publication, although it keeps its date. Imported answers, moved answers, approved owner reviews and a changed content type reach lists that update without publishing at once, like other saves; earlier they came with the next save of any record.
- A damaged or cut-off picture is refused when it is uploaded, through every upload path, with 422 `media_damaged` and what to do: a PNG with a wrong checksum or without its end, and a JPEG, GIF or WebP that is not complete by its own structure. Earlier only the first bytes were read, so such a file was accepted and then stopped every publication of the site with "PNG animation could not be verified". `picture_check` in the answer says how much of the picture was looked at.
- A stored picture that cannot be read stops a publication before the build, with `media_unreadable`: the job, the publication plan and the portal name the picture, its file name and what uses it, with links to each. Pictures that nobody has read yet are looked at then, once. `read_media` and the media library say it too. A build that still stops at a picture is reported the same way.
- `upload_media_inline` takes `expected_sha256` and `expected_bytes`, refuses text that is not valid base64, and leaves no media record behind when the file is refused. Its description and the skills tell agents to send generated pictures as files.
- **Where it is shown** counts the 12 items that a list shows when its limit is not set, so a record beyond them is said to be left out.

## 0.3.156

- Colours of the site's own palette (`colors.<name>`, render version 23 and later) are published. Earlier they were saved and shown in the preview, but left out of the publication, so text, styles and blocks that used such a colour fell back to another colour on the live site. A site that uses its own colours gets them the next time it is published.
- Render version 40 (Minified shared stylesheets): the shared stylesheet files that render version 37 introduced are minified. They stay separate files that all pages share, and pages look the same. Sites on version 39 or earlier render byte for byte as before.
- Render version 40 also lets padding follow a card. A call to action shown as a card or in a narrow box uses the shared card padding (`--card-padding`) instead of up to 64px above and below, by its own width, and keeps its roomy padding as a wide band. A container's padding steps follow its own width also when its width setting, its maximum width or the containers beside it on one line make it narrower than the box it sits in. Padding in pixels, styles and custom CSS still win.
- Writes warn (`navigation_heading_font_small`) when menu links use the heading font (`core/navigation_links`, `font: "heading"`) below about 24 px and that font is known to be narrow or heavy. The write is saved. The header and footer starters use the body font, as before.
- The routines for new sites and migrations, the QA checklist and the docs say to give a site its own media host (`media.example.com`) in the same step as its domain, when that is possible, so image addresses change once at most. The platform behaves as before.
- The form of a record without a page of its own shows **Where it is shown**: links to the pages whose lists include it, the templates, header and footer that do, and the records that refer to it. It says when a list leaves the record out and why, and when nothing shows it. Agents and the API read the same with `find_record_appearances` and `GET /pages/{pageId}/appearances`. At most 300 pages' blocks are read for one answer, and the answer says when that was not all of them.
- Pages on `pages.dev` addresses, the project's own and its version addresses, are sent compressed. They kept `no-transform`, which stops compression, although no zone feature can change HTML in Cloudflare's own zone. A Pages project with Web Analytics turned on, which adds a script to the HTML, keeps it, and so does a project that cannot be read (`transport_compression.pages_dev`). Images, video, fonts, PDFs and downloads keep `no-transform` everywhere, and publications are verified byte by byte as before. With external DNS the website host stays uncompressed, and the docs explain why.
- A Cloudflare connection without the Config Settings permission is a clear warning: in the publication's `warnings`, in the publication history also when no single approval fixes it, and on the hosting connection's card before anything is published.
- The launch readiness report (`read_site_readiness`, the API and **Launch readiness** in the portal) says whether the published site is ready to deliver. Each publication's single check now also measures how much HTML a visitor downloads, and the report shows it as `page_weight` (at most 100 kB) beside `compressed_pages` and the new `embeds` (whether each embedded address answers and lets the site show it). `delivery.status` is `failed` or `not_measured` until all three passed. It never stops a publication, and reading the report measures nothing again. It says plainly that LCP on a slow phone, the picture files of the logo and hero, and WebKit need `check_delivery.cjs`, which the workspace's publish step for a new site now runs too.

## 0.3.155

- The first Cloudflare sign-in of an Organization also approves Workers Builds, as Cloudflare is the default build provider. Earlier the Builds card asked for a second approval. An Organization that builds on GitHub Actions is not asked.
- Without a subscription, the publication plan still lists the rest of the setup, such as domains and the build engine, so everything can be done in one go. Earlier it named only the missing subscription.
- The Builds card does its own steps around the Cloudflare build token: it prepares the build project, notices the token without **Refresh status** and then finishes the setup with a test build. The steps match Cloudflare's current dashboard and name the GitHub account to choose there, and when GitHub is already connected the card suggests GitHub Actions, which needs no build token.
- A checkbox in a form, such as **Keep the build engine updated automatically**, sits beside its label instead of in the middle of a full-width row. The choice shows once the build engine exists.
- The HTML parser (parse5) is updated to 8.1.1, which fixes crashes, slow parsing and altered output from malformed HTML.

## 0.3.154

- After a domain change is prepared and before it is switched, the domain guide no longer reports `redirect_capacity` and `bulk_redirects_need_proxied_record` as blocking because the future website host is not proxied yet. The switch still proxies the record, as the preparation recorded (`proxied_at_cutover`). Preparing the domain change again during that wait is no longer refused with `bulk_redirect_hostname_required` for the same reason.
- The address that still carries the site until the switch is shown as waiting for the switch, which adds its 301, instead of as a previous address that needs repair.
- A prepared domain change no longer waits on a stale Cloudflare status. While the candidate waits for approval and its hosts are not validated, the domain guide's `check` and `read_publishing_domains` read the Pages custom domains and DNS again (read only, at most once a minute), and `approve_publishing_domain_cutover` does so before it decides, so it is no longer refused with `domain_certificate_pending` on a status stored minutes earlier. The guide's `next_action` `refresh` is now an action it accepts: it reads Cloudflare again without a build or DNS change. It is offered only while the candidate waits for approval; otherwise `next_action` is `prepare`.
- A host that already serves another website is recognized from the facts, not only from Cloudflare's error text: with automatic DNS, HTTP validation (or no method yet while the domain initializes) and address records that do not point at the Pages project, the preparation reports `domain_prevalidation_unavailable` right away. One such record can be switched with `accept_validation_window`, several need an external DNS change, as before.
- A switched website host goes live as soon as it answers its home page with HTTP 200 and the publication's `X-Typeroll-Publication`, even while Cloudflare's API still reports its Pages custom domain `pending`. The job records `pages_domain.served_at` and continues with the remaining checks; such a host is never rolled back at the validation deadline. Right after go-live, a follow-up check no longer raises `pages_domain_not_active` for a new domain whose status still lags while the host serves the publication.
- The default validation window of a domain switch is 30 minutes instead of 15; 5–45 minutes can still be chosen.
- A domain switch now sends HTML compressed from the moment it goes live. With automatic DNS, preparing the domain ensures and verifies Typeroll's Configuration Rule for the future website host before the build, so the switched publication drops `no-transform` exactly as for an active host. The rule names only that host and acts only on traffic Cloudflare proxies, so it changes nothing before the switch and a rolled-back switch does not need it removed. Preparation leaves the rule waiting (`domain_not_active`) when Cloudflare proxies the host to another origin now or the Site's rule in that zone still serves the live host. As a fallback (external DNS, a missing permission or those cases), the switch sets up the rule when it makes the host live, as a normal publication does, and reports a missing permission the same way; that publication keeps `no-transform`, so `transport_compression` says `next_publication` and HTML is sent compressed from the site's next publication. Neither step ever stops the switch. Before, the switch kept `domain_not_active` and compression stayed off without explanation.
- Images with the auto aspect ratio keep their space before they load, so pages no longer jump while pictures arrive (Lighthouse measured a layout shift of 0.87 on a phone, from header logos in Image blocks that were 0 px tall until loaded). The block CSS declared `aspect-ratio: auto` for them, which outranks the ratio a browser takes from an image's `width` and `height` attributes. Image blocks, Post card images, Team member photos (render version 16 and later) and split hero images (render version 36 and later) with the auto ratio now declare none; every other ratio is declared as before. A ratio per screen width marks the block with `data-responsive-aspect` and keeps its ratio declared at every width, as before, so a width set to auto there still waits for the picture. This fix restores the intended output on every render version, without a new render version: once loaded, every image renders exactly as before, and published pages change only when they are published again. One difference remains on render versions before 14, whose block CSS is not in a cascade layer: a site's own CSS that sets `aspect-ratio` on these images with a less specific selector now applies to auto images too.
- Blocks that a script enhances have their enhanced size from the first paint, so a page no longer jumps when its block scripts run. On a slow phone the browser painted the parsed page before the scripts at the end of `<body>` ran: a Block menu that folds into its menu button showed its links unfolded until then (on a club site a 705 px menu became a 44 px button and the page below moved up by 573 px), and Tabs showed every panel until their script hid all but one. A page with block scripts now sets `data-tr-js` on `<html>` from a short script in `<head>`, and while it is set Block menus (`core/navigation_menu`) and the older Navigation block (`core/navigation`) are folded below their width, Tabs show only the panel their script opens first (marked with the new `data-initial` attribute, also folded below their width), and a Search block keeps the height of Pagefind's search field free until it appears. A block that its script cannot enhance (no modal dialog in the browser, missing parts, or a script that did not run by the time the page is parsed) is marked `data-enhanced="false"` and keeps the layout without JavaScript, so its links stay reachable; without JavaScript nothing changes. This fix restores the intended output on every render version, without a new render version: once the scripts have run every block renders exactly as before, and published pages change only when they are published again. A site's own CSS that styles these blocks through `[data-enhanced="true"]` or `[data-ready]` applies, as before, only once the script has run. A carousel's arrows and dots still appear when its script runs, since whether they show depends on the width of its track.

## 0.3.153

- Preparing a move to a new domain no longer fails with `publication_observation_timeout` on a site with thousands of media files. Its media check started over in every run and stopped near the same file each time, reported as a media host that `did not answer`. The preparation still downloads every file itself, but now saves its own progress, apart from the live site's receipt, and resumes from it.
- A media check downloads at most 1,000 files per run, then saves its progress and continues in a new run at once. Meanwhile `media_delivery.issue` is `checking`, with `progress` (`done` of `total`), and the job shows `checking published media (n of N)`. Each media host is looked up once per check instead of before every file.
- A media host that did not answer is reported with the request error (`media_delivery.error`, also in the `publication_media_pending` log). A run that reaches the platform's request limit reports `request_limit` and continues in a new run instead of calling the host unreachable.

## 0.3.152

- New pages are always built with blocks in their content type's template, so a news item gets its image, date, category and related items without anyone naming a format. `create_page`, `replace_page` and the API refuse whole-page HTML (`html_mode_removed`) and say what to send instead: `blocks`, or `body_html`, which becomes one Text block. Pages that already use HTML keep working and can switch to blocks, but not back.
- An HTML block is for specially designed pages only. Adding one needs the editor's approval with a reason (`html_block_requires_approval`), a Site can turn it off, and a content type's template must make room for it.
- A heading that repeats the title in the body is removed when the template already shows the title (`duplicate_h1`), and a featured image that the page would not show is pointed out (`featured_image_not_rendered`).
- A change that an agent leaves unsaved is reported as `working_copy_unsaved`, with how to save it; saving does not publish. Agents are told to save what an editor asks for and to say that it is saved but not published. A new page with only a title is pointed out as `page_looks_empty`.
- A sign-in that fails on its way back from the provider, for example because it already finished in another tab, returns to the sign-in page with a short explanation and **Sign in again** instead of an error page.
- Preparing a move to a new domain no longer fails with `bulk_redirect_hostname_required` while the domain still points to the old website. The redirects that need Cloudflare Bulk Redirects are checked when the domain is switched, and the domain guide now counts them the same way as the publication. A failed publication's `failure` now carries the message, the next step and what was found.

## 0.3.151

- A link to the Typeroll portal, such as a **Start free** button to its sign-up page, no longer stops a publication as a broken link. Since 0.3.130 the check before a publication counted the portal's address as part of every Site, so such links were looked for among the Site's own pages.

## 0.3.150

- A database read whose connection is lost is asked again instead of failing the request. Starting a publication could answer with HTTP 500 for this reason. Writes are not repeated, since the first one may have been saved.
- A missing Cloudflare permission is approved with one button, **Approve in Cloudflare**, also when the account was connected with an API token. The sign-in replaces the token and keeps the account, hosting, media and R2 keys. Earlier such a connection had to create a new token and paste it with both R2 keys. `permission_issue.action` and the build engine's `issue.next_action` are now `approve_permissions` there too; `rotate_api_token` remains where the installation has no Cloudflare sign-in.
- On a phone, the portal's top bar stays in place all the way down a long page. Earlier it let go after one screen, and the page showed through above the menu bar.

## 0.3.149

- A required field on a content type is now required. A page without the value cannot be published, unlisted or scheduled, and the value cannot be emptied on such a page, in the portal, the API, MCP and the chat assistant alike (400 `required_fields_empty`, with the fields and their choices). Drafts may be incomplete, and pages that were already live without the value can still be edited.
- Content type fields can be **Recommended**: an empty value is pointed out after saving in the editor, and as the warning `recommended_fields_empty` through MCP and the API, but stops nothing.
- The editor no longer shows the first choice of an empty required list, such as a news item's category, as if it were chosen: it says **Choose…** until one is. An optional choice or number can be cleared again.
- Publishing a page and setting its content in the same write (`save: true`) now saves the content first, so the page is never live without it.

## 0.3.148

How a picture is shown is told where it is chosen:

- Under an image field, the page editor says which shape and size work best, where the Site shows the picture, and whether lists crop it. With a picture chosen, it shows the crop. The text comes from the Site's own templates, lists and block types, per screen width. A block's own image field says the same for that block.
- `read_content_type` and `GET /content-types/{name}` return the same as `image_guides`.
- The **Excerpt** field says that it is a summary for lists and cards, and whether the page's template shows it on the page too.

A picture's subject stays in view wherever it is cropped:

- A picture has a **focal point**: mark the most important spot once, and every crop follows it, on the item's own page, in lists and cards, in backgrounds and on every screen size. Set it under an image field, in the file's details, or with `update_media` and `PATCH /media/{mediaId}` (`focal_point`). Pictures without one look as before.
- A focal point that is set on a placed block still wins there, per screen size. In lists and on a template's featured image, where one setting covers many pictures, it now applies only to pictures without their own.
- A Site's own block types are included: the editor reads the crop from their blocks or from `aspect-ratio` and `object-fit` in their CSS, and offers the picture's focal point in every image field. Earlier such a picture was described as shown whole, or not at all.
- Shape, fit and focal point stand right under the picture in the block form instead of under Appearance and Advanced settings, on ordinary pages as well as in templates.
- The skills tell agents to choose and store shape, crop and phone display when they create a template, a list or an image block, and to set each picture's focal point.

The page editor works on a phone:

- The preview scrolls in Safari on iPhone and iPad. Safari never scrolls a frame again after it has once ignored touches, and the editor made it do so while the preview loaded, at every update and while a block was dragged.
- **Structure** starts with a row for what the page itself holds, such as a news item's title, picture and category. The template around it is one closed line at the bottom instead of rows above and below the page's own blocks.
- The details form starts with the title, the content type's fields and the Excerpt. Search and sharing, and address, date and template, are closed groups below.
- The panels are called **Content**, **Preview** and **Details** or **Edit block**. A block's name gets the width of its row, with its actions under `⋯`, and the phone preview uses the whole screen width.

One kind of quote:

- A quote in running text is always stored as `<blockquote><p>…</p></blockquote>`, whether the editor, an assistant, the API or an import writes it. Earlier the editor made a paragraph with the Quote style, so quotes made in different ways looked different and could not be changed in the other place.
- A paragraph with the Quote style (`<p class="s-quote">`), or a Text block with that style, becomes the element when its text is added or changed. Published pages keep their look until someone edits that text, and a Text block no longer offers Quote among its styles.
- To change the look of every quote in running text, give the Site's Quote style the block part `core/prose.quote`.

Pasted text takes the Site's look:

- Text pasted from Word, Google Docs, Apple Notes or a web page keeps its paragraphs, headings, links, bold, italics, lists, quotes, and raised or lowered characters. Fonts, sizes, colours, underlines, pictures and empty lines are left out. Earlier the colours stayed, and nobody could remove them in the editor.
- Lists from Word, which it writes as paragraphs with a drawn bullet, become real lists. Bold from Google Docs is kept. A copied Heading 1 becomes Heading 2.
- Plain text with empty lines becomes paragraphs, and lines that start with • a bullet list. A line that starts with a dash stays as it is, since it is often something that was said.

Previews while others save:

- A preview no longer ends in a server error when someone saves on the Site at the same time. It read the content correctly, but discarded it at every other write to the Site and gave up after five attempts. Drafts that are saved while someone types no longer make a preview or a publication read all content again.

## 0.3.147

Publishing again while a publication runs:

- At most one publication of a version waits behind the running one. It includes everything saved until it starts, and every further request joins it, whether it comes from the portal, MCP, a schedule or a workflow. Earlier each MCP call added a build of the same content, and the portal answered with the running publication, which did not contain the new change.
- The portal offers **Publish later changes too** while a publication runs. The notice after a save offers the same.
- A waiting publication starts as soon as the one before it has finished. It used to wait for its next retry, which could be minutes later.

Every error leaves a trace in the log:

- Each request that fails is logged with its route, status, reason, Site and the person or key, and each 5xx also with its cause. Failed assistant tool calls are logged too; they answer HTTP 200, so nothing showed them before.
- Failed publications, builds, scheduled work, webhooks, mail and media work are logged where they stop, and a step that the portal goes on without says why.
- Errors in the portal's own pages are reported to the same log. Request bodies, email addresses and credentials are never written. See `docs/error-logging.md`.

A removed page stops showing at once:

- Cloudflare can keep serving a removed page at its direct address for up to a week. The publication that removes a page now forwards its address to the nearest published page above it, for 8 days and with a temporary redirect. The site's own redirects win, and publishing the page again ends the forward. Media files are not covered.

A line between cards on a phone (render version 39):

- In a list of plain Post cards with images, such as a news list, a thin line between the cards on a phone shows which text an image belongs to. Existing sites get it when they upgrade their render version. Set **Between cards on a phone** (`mobile_dividers`) to **Only space** (`none`) to leave it out.

Other changes:

- An AI assistant no longer gets stuck right after it has selected a Site. The `site_context` it sends with each call was almost 200 characters of random-looking text, and ChatGPT could copy it wrongly, so every call was refused. It is now short and readable, and a refusal says what to do. Contexts already issued keep working until they expire.
- A new Core version makes fewer Sites render every page again at their next publication. Shared files that no page can depend on, such as types, member and handover code, no longer count as rendering code. A test follows the page renderer's imports and fails when it starts to use one of them. The first publication after this version still renders every page.
- The publication receipt no longer says that published files were compared before the publication went live. Cloudflare serves an ordinary publication as soon as it is uploaded, and the comparison finishes some seconds later. Only a prepared domain change is compared before traffic is switched.
- A **Field list** value shown without a label no longer sits slightly lower than the text beside it, such as a category link next to an article's date.
- On a phone the portal's top bar stays in place when the page scrolls. It used to pass underneath the clock in the phone's status bar.

## 0.3.146

A reload always shows the current lists and snippets:

- Browsers ask for the files of lists, snippets and site fields that update without a publication at every visit, and get a short "unchanged" answer when they already have them. A browser could keep a copy for a minute, or for hours the answer that a new list's file did not exist yet.
- A list's file is read when the page loads, and no longer when a visitor returns to a tab after ten minutes.
- A list of cards with **Update without publishing** was replaced by identical cards at every visit, because the build marks blocks with their names and the file does not. The page now recognizes that it already shows them.

A Site that is published rarely no longer starts over:

- The file that lets a publication reuse unchanged pages is kept until the next publication replaces it. It expired after seven days, so the first publication after a quiet week built every page again. Each Site and branch keeps one file in the Organization's private storage, and it is deleted with the branch or the Site. Files saved by an earlier Core still expire; the next publication saves one that stays.
- A Site that had been built once by a local build agent could not reuse unchanged pages in later cloud builds, because the saved file was still marked as the agent's.

Publishing a change to every page of a large Site takes less time:

- Before a publication goes live, published addresses are compared with the built files. A publication with many changes now compares a sample of about 100 instead of every changed address, which took about three minutes for 5,700. The first publication, and one after a change of domain or Cloudflare account, still compares everything. The home page, the sitemap and every address that a redirect could hide are always compared.
- A build that renders in portions goes on with the next portion in the same run while there is time, using the speed it has just measured. Earlier it always started a new run. A run that stops without an answer continues from its last saved portion.

## 0.3.145

The media library opens faster on Sites with many files. Published Sites render byte for byte as before:

- The **Media library** shows the 60 newest files and loads more as you scroll or choose **Show more files**. It sent every file's record to the browser each time it opened. Search, and the choice of images, videos or other files, cover the whole library as before, and so do the counts.
- `list_media`, the media picker's search and saving an HTML page read only what they need of every file. The answers are unchanged.

## 0.3.144

Publishing one record on a large Site no longer rebuilds every page that lists it:

- Render version 38: a list of records in a page template, header or footer that 50 pages or more share, such as "More news" below every article, follows publications by itself. The browser reads the current records from a small public file that each publication writes; the page keeps the list as it was when the page was last built, and is built again when a record it shows is unpublished or moves. Site search leaves that list's text out. Lists on fewer pages, on a page itself, or with pages, groups or a carousel work as before. Sites on version 37 and earlier render as before.
- **Update without publishing** (`live_updates`) also works with **Exclude current Page**, unless the list has visitor filters.
- A list or snippet that updates without a publication could show content older than the page for up to ten minutes after a publication, also when the page itself was right, such as an image that the publication had just corrected. A page now ignores a list file from before its own publication, and browsers ask for these files again after a minute.
- A menu depends on the pages it shows or adds by itself. Earlier, one new page anywhere made every page with a menu be built again.
- The render cache stores parts that pages have in common once. It did not fit Sites with a few thousand pages, so most of their pages were built again at every publication. The first publication with this Core builds every page once.
- Building pages with previous/next links, breadcrumbs or sorted lists takes far less time on Sites with many records.
- The publication history, the estimate of how long a publication takes and the build's time budget read the latest publications. Earlier the estimate and the budget used the Site's oldest ones, and the history read every publication ever made each time it refreshed.
- `list_pages` reads each content type once instead of once per page.
- Lists of pages (the portal's page list, `list_pages`, menus, categories, templates and the checks when a page is created) no longer read every page's content to show titles and addresses. On a Site with 2,000 pages that is about a tenth of the data.
- The Publish menu compares the Site with what is published once instead of three times, and shows blockers, notes and the time estimate from that comparison. From a Site's next publication it also reads only the parts of the published copy that it compares. The content is checked in full before a publication starts, as before.

## 0.3.143

A media id in an image or file field becomes the file's address, and a value that is no file is refused:

- An assistant that uploaded a picture through an upload link was told to refer to it by its `media_id`. Saved in an image field, the id was published as the address and the picture was missing on the page and in every list. Writing a `media_id` of the same Site in an image or file field now stores that file's address: in a content type's fields, block data, page templates, global blocks, Site fields, a page's sharing image, and the logo, icons and sharing image in Site settings.
- A new value in those fields that is neither an address nor a file in the media library (an unknown id, a bare file name, a description) is refused with 400 `invalid_field_value` and the field's path. A PDF or film in an image field is refused the same way. Values saved earlier stay as they are and do not stop a save; a stored `media_id` is replaced by the address when its content is saved again.
- `create_upload_link` and `get_upload_link` say to use `cdn_url` where content shows the file.

An embed no longer leaves empty space when its iframe gets lower after it has loaded:

- From render version 37 an embed without a **Reserved height** kept its iframe's `height` as a lowest height for good, so a widget whose script makes the iframe lower (a quote form with `height="1400"` that becomes 556 px) had empty space below it. The iframe's height is now kept only until the iframe is shown: while the embed waits for cookie consent, when the published page dropped the iframe, and while the fallback content shows. A correction of version 37, so Sites on it get it with their next publication; an authored **Reserved height** is still never undercut, and Sites on version 36 and earlier render byte for byte as before.

## 0.3.142

People can be limited to some content types, forms in the portal are pages instead of popups, and sign-in, invitations and removal are more reliable. Published Sites render byte for byte as before:

- An editor of a Site can be limited to some content types, such as news. They create, change and delete those pages, upload images and read the rest; with permission to publish they publish while nothing else is waiting. Choose **Only some content types** when inviting or on the person's page under **People**. The limit holds in the portal, the API and MCP (`content_types` on `invite_site_member` and `update_site_member`, and the new tools `list_site_content_access` and `set_site_content_access`). With an external access provider the provider grants the new capability `typeroll.site.content`, or an invitation role with `content_limited`, and the Site's owner chooses the types.
- **Your account** (`/app/settings/account`), also for someone invited to one Site: change name and password, see where you are signed in, and sign out other browsers.
- Someone invited to single Sites before they joined the Organization kept access to those Sites after being removed from it. Joining and removal now both end that access, recorded in each Site's access history.
- An address that changes hands no longer gives the new person the earlier one's account. Signing in with another account at the same provider, with an address an existing account uses, is refused with an explanation. A person's address follows the provider's when it changes there.
- **Sign out** works on an invitation opened with the wrong account and on an app's own page; it ended in an error. From an invitation, and from the page that approves an AI tool, you come back to continue with another account. Both pages show the address you are signed in with, and so does onboarding, which also has **Sign out**.
- Anyone can leave an Organization under **Members**, or with `remove_organization_member` on themselves. Removing someone names the active organization API keys they created, which keep working.
- After signing in, a page opened while signed out opens again. A session that ends while a page is open says so and keeps what was typed, and the editor asks before a page with unsaved changes is closed.
- Many people behind one address can start signing in with a provider at the same time (60 a minute instead of 3 in 10 seconds).
- `batch_read_pages` works with read access, as documented. It required write access.

- The portal no longer uses the browser's own question, prompt and alert boxes. Creating a branch, a page's settings and adding or changing a DNS record are pages with their own address, so Back, reload and links work and a phone's keyboard does not cover the form. A migration redirect and the URL values for an app's preview are filled in where they belong on the page.
- Questions before something is deleted, published or discarded look the same everywhere, say exactly what happens and name the action on the button. **Promote to main** and **Reset from main** list what will change. Deleting a form asks once, with a checkbox for also deleting its submissions, shown only to people who may delete them.
- The version menu shows **New branch**, **Promote**, **Reset** and **Delete** only to administrators of the Site. The API refused others before, after they had filled in a name.
- An external access provider can ask which Sites an Organization or an access group still has (`POST /api/access-provider/sites`, with a token signed by the sign-in provider), and refuse to delete it while Sites remain. The provider supports it with the new optional method `organizationFor`.
- An Organization renamed at the provider gets its new name in Typeroll. Before, it kept the name it was created with.
- The provider can name a page for each Organization and group (`manage_url` in its `access` answer). Typeroll's links for managing people then open the right one instead of the provider's general page.

## 0.3.141

A sign-in that was interrupted no longer ends in an error with an external access provider. Without a provider nothing changes, and published Sites render byte for byte as before:

- Someone who opened Typeroll, left the provider's page and came back another way within a minute, typically from an invitation after creating their account there, was told that signing in did not complete and to check their cookies, although nothing had failed. The sign-in page now starts the sign-in again. It shows that error only after three attempts in a row without a session, so a provider that signs in silently still cannot loop the browser.
- The documentation has a guide for invited editors: editing in the browser or with an AI assistant, preview links, saving, branches and publishing.

## 0.3.140

Inviting people to one Site is easier to find, and a clearer sign-in page with an external access provider. Published Sites render byte for byte as before:

- A Site's menu has **People**, under **Website**, for owners and administrators of its Organization. It was only reachable through **Site settings → Access & AI**. With an external access provider that takes invitations, the card there now says **Manage people** to those who can invite, instead of **See people**.
- Someone whose session is from before the provider, or can no longer be checked by it, was told that their access could not be checked and to **Try again**, although nothing had failed. The page now says that they need to sign in with the provider, and the button names it, such as **Continue with Pulsello**. A sign-in that did fail still offers **Try again**.

## 0.3.139

Invitations and other portal forms are no longer lost when they are sent before the page is ready. Published Sites render byte for byte as before:

- A form in the portal was in the page before the script that handles it had started. Sent in that moment, typically on a slow connection, it became an ordinary browser submit: the page reloaded, nothing was sent and nothing said so. Portal pages now load a small script first (`/form-guard.js`) that stops such a submit, and the invitation form used with an external access provider takes no input until it can send.

## 0.3.138

Pages that work for people whose access an external access provider decides, and two clearer publication warnings. Without a provider nothing changes, and published Sites render byte for byte as before:

- A signed-in person without a Typeroll Organization no longer ends on a bare **Managed elsewhere** page that led back to itself. With an external access provider, `/onboarding` now says that no Organization is shared with them, shows the address they are signed in with, tells them to ask an administrator for access in the provider, and has a working **Sign out**. With `OIDC_SIGNIN_SIGNUP` on it also offers **Create a Typeroll account**. `/signup/provider` opens the provider's sign-up page (`prompt=create`) also for someone signed in without an Organization or Site, instead of sending them round to the portal; anyone with an Organization or a Site goes to the portal as before. A person with access to Sites only, such as a client in one access group, is sent to their Sites from the portal's root, the sign-in page and pages of an Organization, instead of ending on that page. A sign-up that fails or is cancelled returns to the onboarding page with the reason.
- **Settings → Members**, **Settings → Site access** and a Site's **People** page open in the portal with an external access provider, instead of an unstyled page. They list who has access from the provider's `members` answer, to owners and administrators only, and link to the provider for inviting people and changing roles; if the list cannot be read, the link is still there. Old invitation links (`/join/organization`, `/join/site`) explain that invitations are now sent from the provider, with a way on. The API routes answer 409 `access_managed_externally` as before.
- Owners can invite people from Typeroll also when an external access provider manages access, if the provider supports it: **Settings → Members** invites to the Organization's default access group and a Site's **People** page to the Site's group, with the provider's roles. The form names every Site the person will reach, and pending invitations can be revoked there. When a Site shares its group with others, its **People** page says how to give access to only that Site: move it to a group of its own first, linked to **Access group** for those who may move it. The provider keeps the invitations, sends the mail and decides every request again; Typeroll stores none. Changing roles and removing people stay with the provider. API keys, the REST API and MCP keep answering `access_managed_externally`. Access provider contract, compatible addition (version stays 1): `describe().invitations` and the optional methods `invitations`, `invite` and `revokeInvitation`; without them the pages link to the provider as before.
- A Site's **Sharing** page no longer shows a form that its API refuses while an external access provider decides access. It points to the Site's **People** page instead, and **Site settings → Access & AI** has no link to it. The sidebar offers **Join an organization** instead of creating one.
- When an external access provider cannot answer, the page **Try again in a moment** has the portal's ordinary layout, with **Try again** and **Sign out**. It still answers 503 and `no-store`, asks the provider nothing and does not retry by itself. API routes answer as before.
- The placeholder warning of the launch checklist and of publications lists only the sample texts of Typeroll's own starters, such as `[Feature name]`. Before, any bracketed text starting with a capital letter was listed, such as a name an editor had added to a quote. Bracketed text in other templates is no longer listed.
- The portal sums up a publication's link warnings in plain words, one sentence per kind, such as "2 links go through a redirect", instead of codes such as `link_redirected`. The text with the codes is unchanged in `job.warnings` (API and MCP) and is shown under **Technical details**.

## 0.3.137

Faster first pages after a sign-in through an external access provider. Access decisions are unchanged, and published Sites render byte for byte as before:

- Signing in again shortly after signing out (or after an expired session was removed) keeps the access answer the sign-in brings. Before, a sign-in within 5 seconds of the drop discarded it, so the first page asked the provider's `access` again. A drop now records why it happened: a session that ended does not change the person's access, so it gives way to any sign-in that asked the provider after it. A drop that may change access (`forget`, or an Organization a sign-in created) still refuses a sign-in that asked within 5 seconds of it, for other instances' clocks, also when a later sign-out replaced its marker. A kept access answer now also carries the time of such a drop it replaced, so a later sign-out marker cannot hide it. An answer asked for before any drop is still never kept after it.
- The shared navigation of an external access provider is kept in the store, where every Worker instance reads it, instead of only in the instance that asked: one document per person with an entry per Organization, group and script, at most a minute from when it was asked for (as before), so a new instance's first page does not ask `navigation` again. A kept answer is checked again before it is rendered and never answers another person. It is dropped with the person's access answer (sign-out, `forget`, an Organization created at sign-in), and an answer asked for before the drop is not kept or joined by a page after it. Refusals and failures are still kept only in the instance that met them, for 15 seconds. During a rollout, instances still on 0.3.136 do not drop the kept navigation, so a navigation kept by a new instance can outlive a sign-out or `forget` handled by an old one by up to a minute. The access provider contract is unchanged (version 1).

## 0.3.136

Faster sign-in through an external access provider, and signing out in one browser no longer signs the person out of their other devices. Published Sites render byte for byte as before:

- Faster sign-in through an external access provider. A person's access answer is now kept for at most 30 seconds in the store, where every Worker instance reads it, instead of only in the instance that asked; an instance keeps its own copy only until the same moment. Failures and refusals are still never kept. The kept answer is dropped from the store, and from the instance that drops it, when the person signs out (or their session ends otherwise), when Typeroll asks the provider to `forget` them, and when a sign-in creates one of their Organizations; an answer asked for before such a drop is used once and not kept anywhere. A copy another instance already holds may still answer there until it expires, at most 30 seconds after it was asked for. Decisions that must hold at the time of a change (moving a Site to another access group) still ask the provider again, and keep the new answer.
- Access provider contract, compatible addition (version stays 1): the `signedIn` answer may include `access`, the person's access in the shape `access` answers. Typeroll keeps it like an answer to `access`, after creating the Organizations the sign-in names, so the first page after the sign-in does not ask the provider again. A provider that leaves it out is asked `access` as before, and an answer Typeroll cannot read counts as left out.
- The sign-in callback makes fewer store round trips one after another, with the same checks: a write that expects its documents to be absent (a new session, a new rate-limit window, an unclaimed unique value) commits on that condition in one round trip and reads only when it fails; the rate limit opens a new window in one write; and within one auth request, the OAuth state and the provider account are read once and reused for the lookups Better Auth repeats (every write still commits on the stored value, so a reused row can only cause a retry).
- A new Worker instance fetches the OpenID Connect discovery document once instead of twice: the generic OAuth plugin is given the endpoints Typeroll already checked, and the ID token is verified against the checked issuer, JWKS, algorithms and the sign-in's nonce as before.
- The app layout starts the shared navigation before its own reads and reads site memberships, Organizations, the Organization's Sites, Sites shared in and service access together, so a Site page waits for the slowest of them rather than their sum.
- Signing out in one browser no longer signs the person out of their other devices when sign-in goes through an OpenID Connect provider (such as Pulsello). Typeroll deletes the browser's own session first and then sends the person to the provider, whose back-channel logout token names that session's `sid`; finding no session with it, Typeroll ended every session of the person. A token whose `sid` matches no session now ends only the person's sessions that recorded no provider session; one without `sid` still ends them all.

## 0.3.135

A Site logo with both image and text, access groups for Sites, faster sign-in and dashboard, date-only notebook dates and a warning for part styles that cannot render. Sites on render version 36 or earlier render byte for byte as before:

- Docs: ChatGPT is recorded as tested with Typeroll (December 18, 2026, personal Plus plan on the web): adding the custom MCP server, OAuth sign-in, choosing a Site and saving a change.
- A Site logo (`template/site_logo`) can show its image and a text in one link to the home page, such as a club crest with the club's name beside it, on render version 37: `mode: "image_and_text"` (**Image and text** in the editor). The text (`text`, else the site name) names the link, so the image has empty alt text and screen readers read the name once; before, such a header needed two Site logo blocks, two home links and the name read twice. New settings under **Appearance**, for this mode only: `text_style_id` (a text style, whose own breakpoint sizes apply), `text_position` (`end`, beside the image after it in the reading direction, or `below`) and `text_gap_px` (default 8 px), both per breakpoint like `height_px`, and `text_hidden_below` (`tablet`, `laptop`, `desktop` or `wide`), which shows only the image below that width while the text stays in the link, visually hidden, as its name for screen readers. The mode's CSS is added only to pages that show such a logo, so Site logos in the Image or Text mode, and every site that does not use the mode, render byte for byte as before on every render version. Below render version 37 the mode renders as the Image mode (the image with the text as its alt text), and writes warn with `site_logo_mode_unavailable`. The `tr-header-footer` skill and the [Site logo](https://typeroll.com/docs/tools/blocks/library/#site-logo) reference describe it.
- Access groups: with an external access provider (`ACCESS_PROVIDER`, in the mode `enforce` or `link`), a new Site can be created in a chosen access group where the creator holds `typeroll.site.create` (`access_group` on `POST /api/v1/sites`, the `create-and-*` routes and `create_site`, and **Access group** on the New site page), and an existing Site can be moved to another group (`GET`/`POST /api/v1/sites/{site}/access-group`, MCP `get_site_access_group` and `move_site_access_group`, **Site settings › Access & AI › Access group**). A move needs admin on the Site and `typeroll.site.admin` (or the Organization role `owner` or `admin`) in both groups, asked from the provider again at the time of the move; it fails closed (`access_group_move_not_allowed`, `access_group_unknown`, `access_group_requires_person` for API keys, `access_provider_unavailable`) and is recorded in the Site's access history (`access_group_moved`, with `from_group` and `to_group`). `GET /api/v1/organization/access-groups` (MCP `list_access_groups`) lists the groups. Without a provider only the default group exists. Stored site members, shares and API keys are unchanged by a move, published Sites are unaffected, and the access provider contract is unchanged (version 1).
- A Site record field for a date and time, such as a notebook rule's `approved_at`, accepts a date alone (`2026-12-12`) and stores it as the start of that day in UTC. It was refused with "must be an ISO 8601 date and time", although the rule only needs the day it was confirmed.
- A part style that cannot render is no longer accepted silently. On render version 36 or earlier, part styles of Breadcrumbs, Page author, Site logo and Page featured image match nothing, because their root element is named differently from the type; the output of those versions stays byte for byte as before. Block writes (add_block, update_block, page, partial, batch and working-copy writes) that choose such a part style now return a `part_style_needs_render_version` warning naming the block, the part and render version 37, with how to upgrade (preview with `get_preview_link` render_version 37, then Site settings › Advanced or `update_site_settings` render_version). A style whose `parts` lists one of their parts gets the same warning when it is saved and in `list_styles`, and the editor's part style picker shows a note.
- Faster sign-in and dashboard, with fewer store round trips one after another; access checks and their answers are unchanged. The sign-in callback reads the OAuth state with 5 store round trips instead of 7 plus 2 per expired verification row: Better Auth's clean-up of expired verification rows on every lookup is off (`verification.disableCleanup`), since the store removes those rows through their expiry and every reader still checks the expiry, so an expired link is still refused.
- A new identity row (a session, for example) is written in one compare-and-set that expects its unique values to be free. Only when one is taken does it read and decide as before, so a taken value is still refused. `deleteMany` deletes up to eight rows at a time.
- Organizations an access provider names at sign-in are handled in parallel, each read first and created only when missing. External site memberships list the Sites of up to eight Organizations at a time, and only of Organizations where the person has an external group.
- The dashboard reads site memberships, the Organization's Sites and the Sites shared with it together, and starts the shared navigation while it reads them; the layout reuses these reads. The publication targets of a Site take 2 round trips instead of 7, and a Site's storage id is read once on a cold isolate.

## 0.3.134

Much larger Sites can be published with build engines from this release, plus fixes for Tabs, compression and published file counts. Sites on render version 36 or earlier render byte for byte as before:

- A Tabs and links block (`core/tabs`) shows more than six choices on render version 37: link choices (with `href`) after the sixth are shown too, up to 24 in all, and wrap like the others. Each tab with its own panel still uses one of the six panels, so a choice after the sixth without `href` is not shown. Before, every choice after the sixth was dropped without a warning; a write that leaves a choice out now warns with `tabs_choices_not_shown`, naming the choices on both sides of render version 37. Sites on render version 36 or earlier render byte for byte as before.
- Compressed HTML for Sites whose Configuration Rule Core 0.3.79 wrote: the publication no longer PATCHes that rule to the current ref, which Cloudflare refuses, so such Sites stayed uncompressed with `provider_error`. It writes the rule under the current ref first and then deletes the old one, which it may only do for the Site's own hosts; an old rule left behind is deleted by the next publication.
- A refused rule change records Cloudflare's answer in `transport_compression.provider_error` (HTTP status, error codes, operation) and in the message, and the launch checklist item `compressed_pages` says what to do when it repeats.
- The check after publishing no longer reports compressed pages as uncompressed. Cloudflare answers the check's Worker without compression, so a missing `Content-Encoding` proves nothing; the check now records `no_transform` and names only addresses that still carry `Cache-Control: no-transform`. Observations recorded before this release are no longer read as uncompressed.
- The portal logs `access_provider_slow` with the method and duration when a call to the bound access provider (`signed_in`, `access`) takes a second or more, so a slow sign-in can be traced to the provider or ruled out.
- Much larger Sites can be published: a frozen publication too large for the earlier format is now saved one field and one entry (page, record, media entry) at a time, and the media list it carried twice (`media` and `media_manifest.entries`) is stored once, so it no longer has to fit in 250 parts of 120,000 characters (about 30 million characters). The limit is now 4,000 parts, about ten times the largest Site today; above it the publication stops with `publication_snapshot_too_large` (413) instead of a generic "too large" error. Publications frozen before this release, including ones still running during the update, are read as before. Smaller publications are saved exactly as before, so an earlier release can still read them.
- Media preparation for large Sites: the frozen media index of a Site with more than 2,000 media entries is stored as a small head plus content-addressed pages of at most 100 entries, so each media batch reads only the pages it covers instead of the whole index. Builds queued with the single-file index keep reading it, and every engine receives byte-identical media grants. Prepared media metadata above 4 MiB is no longer dropped without a trace: it can travel as content-addressed parts (`prepared_parts`, up to 32 parts of 4 MiB), larger metadata is refused with `prepared_metadata_limit`, and metadata an engine could not keep is recorded and logged as `prepared_metadata_inline_limit`.
- Larger build sources: a build engine from this release reads a build source of up to 512 MiB and 200,000 files (claim capability `source_bytes`), downloading it to disk and decoding it one file at a time; the limits were 32 MiB and 10,000 files. Engines in customer accounts keep the old limits until they are updated, so a source over them is queued only for an updated engine: otherwise the publication stops before building with `build_engine_update_required` (409), saying whether automatic engine updates will update the engine first, and a claim from an older engine or local build agent image is refused (`source_build_engine_update_required`, retried once on the updated engine when automatic updates are on) or given back to the cloud engine. Sources within the old limits are encoded byte for byte as before, so their `source_sha256` is unchanged. Over 512 MiB or 200,000 files a publication fails with `build_source_too_large`. The push of each publication's tree to its GitHub repository still allows at most 10,000 files.
- Build sources in parts (claim capability `source_parts`): for a source over 32 MiB or 10,000 files and an engine from this release, the portal writes the source as content-addressed parts of a few MiB plus a small index whose SHA-256 is the `source_sha256`, one part at a time from the frozen publication instead of building the whole source and its encoding in memory, and reuses the parts an earlier publication already stored. Its media lists leave `publication.json` for pages of 500 entries (`content/media/`, and `content/media-manifest/` when the manifest differs), so a list carried twice is stored once; the frozen renderer reads them back to the same publication, and the built site is byte-identical. The engine downloads the parts in parallel to disk, verifies each one's size and digest and refuses the build on any mismatch. Engines without the capability, and every source within the old limits, get the single file as before, byte for byte; a source only an engine with parts can build stops at queueing with `build_engine_update_required`, and an older engine's claim of a parts source is refused (`source_build_engine_update_required`). Publications frozen with an earlier renderer keep it and get their media inside `publication.json`.
- Freezing a large Site's publication holds far less in memory, with an unchanged publication id and frozen value: the publication id is hashed piece by piece instead of from one `JSON.stringify` text and its UTF-8 copy, only the previous publication's fields that freezing reads are kept (its pages are released before the new ones are projected), a domain change no longer deep-copies the previous pages, and the library's media records and the saved version are released once read. On a synthetic Site of 20,000 pages and 17,000 media entries (153 million characters frozen) these steps peaked at about 210 MB instead of about 575 MB.
- Pushing a large Site's source to GitHub: a publication may hold up to 200,000 files (was 10,000). The tree id is computed locally, so an unchanged publication writes nothing, and only changed directories are written: one GitHub already has is updated with only its changed entries, a new one is listed in requests of at most 2,000 entries and 4 MiB of inline content, and each result must have the computed id. When GitHub truncates the recursive listing, only changed directories are read. Changed files of 256 KiB or more become blobs four at a time; 5xx and transport failures of these content-addressed writes are retried; a push with more than 60 writes is spaced to stay under GitHub's per-minute limit. Editing one page of a 20,000-page Site takes about 8 requests. A file over 100 MiB fails with `build_source_file_too_large`, naming the file, before anything is written. The resulting tree for the same files is unchanged.
- Build engines from this release claim `prepared_parts`: prepared media metadata above 4 MiB is stored as content-addressed parts under the task's own lease, kept through an upload retry, and read back by the next build, so its images are not prepared again. Older engines are answered and served exactly as before. The site build scripts handle large Sites much faster with byte-identical output: on a synthetic Site of 20,000 pages and 17,000 media entries, resolving references took 1.2 s instead of 42 s (290 instead of 565 MiB), share images a few seconds instead of over 8 minutes, and media batch planning parses the publication once instead of once per batch (0.5 s instead of 8.8 s). The first build after the update renders every page once, because the renderer changed.
- `published_files` and `list_published_files` count Pagefind's search index files (`.pf_fragment`, `.pf_index`, `.pf_meta`) as files, not pages. An extension with `_` or `-` made them count as pages, so a site whose texts changed reported thousands of added and removed pages; the publication receipt's changed pages listed them too.

## 0.3.133

Large Sites fit the build source again:

- `publication.json` and `content/metadata/source_impact_snapshot.json` are written with one line per top-level field and per entry below it, instead of indenting every nested value. The value and key order are unchanged, and a diff still shows which media entry or setting changed. A Site with about 1,700 media entries and their variants went from a 35.1 MB build source, over the 32 MiB limit, to 29.9 MB. The next publication of every Site rewrites these two files once in its repository. Build engines parse the files, so engines in customer accounts need no update; the source limit is unchanged because those engines enforce it too.
- A build source over the limit fails with `build_source_too_large` (409), naming the size, the limit and the three largest files, instead of `publication_internal_error` ("Publishing stopped during preparing static build"). A dry run now checks the limit too, so it fails the same way instead of passing.

## 0.3.132

Render version 37 follow-ups. Only sites on render version 37 change; sites on version 36 or earlier render byte for byte as before:

- Button colours per surface nest three levels. A dark section or container inside a light one inside a dark one uses the button style's dark-surface colours again, where 0.3.131 kept the light colours there. The site styles get one more pair of rules per button style (about 0.5 KB for the standard button styles), so the shared `typeroll-site-styles` file of a render version 37 site changes once; pages without such nesting look the same. The render version 37 site style reference is updated for this fix.
- Category pages for lists in global blocks. A `core/page_list` or `core/repeater` with `category_field` inside a global block now gives each Page that shows the global block its category pages, as a list in the Page or its Page template does: route planning and the portal preview read the global blocks the Page shows (with the renderer's depth limit and loop check) and take the first such list in the order the Page shows it. With **Items per page**, that Page also gets the numbered pages its pager links to. A paginated list in a global block without category pages, and every site on render version 36 or earlier, is planned as before.
- Migration URL inventory: `list_migration_urls` (and the portal's URL coverage) counts an old address that a category page will answer as `migrated`, with `generated: "category_page"` and the list Page in `category_list_page_id`, on render version 37. It plans the routes the build plans: the list in the Page, its template or a global block it shows, only values that records use and as many numbered pages as each category fills. A WordPress category section kept at its old addresses (a list on the home page with `category_path: "category"` answers `/category/<slug>/`) no longer needs a redirect per category to leave the work list. A list with category pages and **Items per page** also counts its list Page's numbered pages as `archive_pagination`.
- Part styles reach the Breadcrumbs, Page author, Site logo and Page featured image blocks. Their root element is not `data-block="<type name>"` (`page_breadcrumbs` renders `data-block="breadcrumbs"`), so a part style chosen for their parts, site-wide or in `part_styles`, matched nothing. Part rules for these four types now select their real root; the featured image's is `[data-template-block="page_featured_image"]`, so its part styles never reach an Image block. The page HTML is unchanged; only the part style CSS of sites that chose such a style changes.
- Lists over several content types. `core/page_list` and `core/repeater` take `content_types`, further content type ids merged with `content_type`: their Pages are listed, sorted and paginated together, also in category and term archives and in composed lists' pagination. Without a sort the list uses the types' shared default sort, else the newest first by `date_published`; each item has `{{item.content_type_label}}`, and a post card shows it before the date unless the list sets `show_content_type: false` (**Show each item's content type**); live lists are off for such a list.
- Search signals of numbered archive pages: every `/page/N/` page from 2 (paginated lists, category pages, term archives) gets the title `<title> – Page N`, with "Page" in the page's language, and no meta description, so page 1 alone carries the description.
- Numbered pages for paginated lists in custom block types. A `core/repeater` or `core/page_list` with **Items per page** inside a composed block type showed its pager, but route planning only looked at lists in the Page, its Page template and aliases, so `/page/2/` and on were never generated and publication validation stopped on the pager's broken links. Route planning now also reads the composition of each custom block type the Page shows, as the block renders: the placed block's values for `{{props.…}}` (a bound `paginate` or content type counts), every `core/show_if` inside it evaluated against the Page and site (a hidden list plans no pages), with the renderer's nesting limit and loop check. A list in the Page or its template still comes first, so existing plans keep their pages. The portal preview now serves numbered pages (`/<page>/page/N/`) as the build generates them, for every list, so pagination can be tried before publishing. The migration URL inventory counts these pages as `archive_pagination`. `validate_block_type`, `create_block_type` and `update_block_type` (and the portal's block type editor) warn about a paginated list in a composition on a site on render version 36 or earlier, or when its settings or a show-if around it read `{{item.…}}`, `{{content_type.…}}` or `{{category.…}}`, or when it is repeated inside another repeater. Sites on render version 36 or earlier are planned as before.

Categories and tags (taxonomies), render version 37. Opt-in: sites without a taxonomy, sites that do not use one and sites below render version 37 render byte for byte as before (`scripts/taxonomy-publication.test.mjs`):

- A taxonomy is a site record kept in the version's settings, `settings.taxonomies: [{ id, label, archive_path, terms }]`, so it is versioned, branched, promoted and published with the settings. Its `id` (`^[a-z][a-z0-9_-]{0,62}$`) never changes; `archive_path` ends with `{term}` (such as `/topics/{term}/`) and is unique across taxonomies. Each term has a stable `id` (what Pages store), `label`, `slug` and optional `heading`, `intro`, `seo_title`, `seo_description`, `blocks_before` and `blocks_after`. Limits: 50 taxonomies per site, 500 terms each, 100 kB of blocks per term, 500 kB of term blocks and 800 kB of taxonomies per site. No new collection or field type.
- A content type's top-level choice field links a taxonomy with `taxonomy: "<id>"`: `select` for one term per Page, `multiselect` for tags. Its `options` and `option_labels` mirror the terms by themselves. Several content types can link the same taxonomy (one field per content type), so news, videos and press releases share its terms and archive pages. A content type write keeps a field's link and refuses to add or change one (`409 taxonomy_managed`); a linked field cannot change type or be removed until it is unlinked.
- Converting is explicit and lossless: `create_taxonomy` with `content_type` and `field` (`dry_run` first) makes every choice a term whose id is the stored value, links the field and reports values Pages hold that are no choice as `unmatched_values`; no Page changes. `link_taxonomy_field` links another field: each value (choices and stored Page values) maps to a term by id, else label, else slug; Pages and working copies storing a value matched by label or slug are rewritten to the term id, and unmatched values are reported or, with `add_missing_terms`, added as terms. `unlink_taxonomy_field` makes the field a plain choice field again with the terms as choices; it is refused (`409 taxonomy_archive_host`) while the list making the archive pages uses that field. Deleting a taxonomy is refused while fields link it (`409 taxonomy_linked`) or a menu lists its terms (`409 taxonomy_in_menu`); deleting a term while any saved Page or working copy of any linked content type uses it (`409 term_in_use`).
- Archive pages: the first published list (`core/page_list` or `core/repeater`) whose `category_field` names a field of its `content_type` linked to a taxonomy gives every term, also one no Page has yet, an archive page at `archive_path` (`/topics/sport/`, `/topics/sport/page/2/`), in term order, in the list Page's layout. Each content type the list shows contributes its own linked field, so a shared taxonomy's archive lists every listed type's Pages with the term; counts, numbered pages, `{{category.*}}` and breadcrumbs follow. The page is titled by the term's heading (else its label), uses its SEO title and description, and on its first page only shows the intro (a Text block in `<div class="tr-list-category-intro">`) and the term's `blocks_before` just above the list and its category links, and `blocks_after` just below, so the page reads heading, intro, the term's content, category links, list. A term no Page has yet shows the list's empty-state message, else "Nothing here yet." in the page's language. `{{category.heading}}`, `{{category.intro}}` and `{{category.description}}` bind them. A Page at the same address wins with the `category_page_address_taken` warning.
- A heading, text or button bound to a linked field as text (`{{item.category}}`, `{{page.tags}}`) shows the terms' labels, tags in term order separated by commas, instead of the stored ids; conditions keep comparing ids.
- `core/field_list` links a term to its archive page, on a Page of any linked type (an `item_links` row still wins), and shows tags in term order. A menu item `{ "type": "terms", "taxonomy": "<id>" }` lists every term linked to its archive page; without archive pages or below render version 37 it is left out with a menu warning.
- Search engines: a term archive is always its own canonical address, and one whose term no published Page has is `noindex` and left out of the sitemap. A new slug or `archive_path` writes one automatic 301 per old archive address (and `/page/*` → `/page/:splat`), whichever types use the term, updates earlier automatic rules so they never chain, keeps hand-written rules and skips a rule that would hide a live Page. Deleting a term redirects its archive address (and `/page/*`) to the hosting list Page, or to the archive root when a published Page has that address. Each result lists its `redirects`.
- A term's blocks are published with the settings: their media is selected, their internal links are checked from the archive address (`term:<taxonomy>.<term id>`), their embeds are checked and their block types must exist. The site preview serves term archive pages and their numbered pages.
- REST (`/api/v1/sites/{siteId}/…`, and the same paths under the portal's `/api/sites/{siteId}/…`): `GET /taxonomies?content_type=`, `POST /taxonomies`, `GET/PATCH/DELETE /taxonomies/{taxonomyId}`, `PUT/DELETE /taxonomies/{taxonomyId}/fields/{contentType}/{field}`, `POST /taxonomies/{taxonomyId}/terms`, `PATCH/DELETE …/terms/{termId}`, `PUT /taxonomies/{taxonomyId}/order`. Read access reads, write access (editor) changes.
- MCP: `list_taxonomies`, `read_taxonomy`, `create_taxonomy`, `configure_taxonomy`, `remove_taxonomy`, `link_taxonomy_field`, `unlink_taxonomy_field`, `create_taxonomy_term`, `update_taxonomy_term`, `delete_taxonomy_term` and `reorder_taxonomy_terms`; `update_menu` and `add_menu_item` accept `terms` items.
- Portal: **Categories and tags** in the site navigation lists the site's taxonomies; there you create one, edit its terms and their page content (**Content above the list**, **Content below the list**), change the archive address, see and unlink linked fields, and delete it. In the content type editor a `select` or `multiselect` field can be linked to an existing taxonomy, with a preview of matched and unmatched values, or converted into a new one. The menu editor's **Add items** offers **Categories**. A list's **Category pages for field** is a choice of the content type's fields (linked fields named with their taxonomy) and **Also list these content types** a checklist of the site's content types. **Used by** names content types and fields by their labels (`fields[].content_type_label` and `field_label` in the API), the preview bar shows the address previewed (`/topics/sport/page/2/`), and **Create a template that shows …** starts the template with breadcrumbs and the page title. The `term_in_use` message says to remove a tag, or to give Pages another category.
- Docs: new guide [Categories and tags](https://typeroll.com/docs/guides/categories-and-tags/) and [Taxonomy tools](https://typeroll.com/docs/tools/taxonomies/) reference; the blog, page template, header and editing skills use the taxonomy instead of hand-built category pages, `item_links` and submenus.

Release checks:

- The publication upgrade check (`scripts/publication-upgrade-check.mjs`) prepares its media library a second time with recipe `v3` for every earlier release that has it, and that library has a site logo, so the logo variants (logo recipe `l1`) are prepared, verified from their receipt and published from an earlier release's state. It fails when this source publishes no logo variants for the logo, or writes them again after a release that already wrote them. The legacy `v2` library is checked as before.

Publishing:

- The public media check before a deployment holds far less memory, so on a large site it no longer comes close to the Worker memory limit (128 MB), which ended attempts with "Worker exceeded memory limit". The coordinator reads the frozen publication once for that step, saves the redirect plan first and keeps only the media manifest while it downloads the media files; the whole frozen publication (tens of MB for a site with about 2,000 pages) was held during the check and then read a second time. Reading a frozen publication hashes its chunks one by one and releases them before parsing, which lowers the peak from about 6.8 to about 4 bytes per character (78 to 45 MB for an 11-million-character publication in a local measurement).
- The media check resumes after an interrupted attempt. Every 250 addresses, and before it stops at a failure, it saves what it has verified to the site's media delivery receipt in the same context and with each check's own time, so a retry downloads only one current file per host and the files the earlier attempt did not reach. Every check still runs before the deployment replaces the live site, and saved checks are reused only in their context and within 24 hours. While it runs, the job's phase is `checking published media (n of N)`; an attempt that lost its lease stops the check.
- A publication whose upload stops is uploaded again without building. A build engine with the new `upload_retry` claim capability keeps the checked output in the Organization's private build storage before the upload (one part per upload run, at most 120 MiB and 64 parts, with an index that binds the publication ID, Git commit, frozen source and configuration digests, validation report, tree digest and every file's checksum). Typeroll verifies the index against the validation before it records it, and the retry verifies every file against the index and the recorded tree digest; anything else fails with `artifact_upload_artifact_mismatch` and nothing unchecked is uploaded. Build engine logs show `TYPEROLL_UPLOAD_ARTIFACT`.
- Transient upload failures (`artifact_artifact_upload_failed`, `artifact_transfer_timeout`, a lost connection or process timeout during the upload, coordinator 408/429/5xx) are retried upload-only automatically, at most twice per publication and within its attempt limit. The retry skips parts the host already holds completely; the host skips every file it already stores. `build_progress.upload_recovery { kept, parts, files, uploaded_parts, uploading_again, upload_retries, message }` reports it.
- `job.failure.retry { without_build: true, action, rest, body, scope }` says when a failed job can continue without a build and which call does it: `retry_publication_upload` (scope `upload`) or `retry_deploy_verification` (scope `verification`, for the failure codes it accepts). Additive.
- New MCP tool `retry_publication_upload` and REST body `{ "retry_upload_job_id": "…" }` on `POST /api/v1/sites/{siteId}/deploy` upload a failed publication's kept site again, with the same job, publication and commit. It needs the `publish` capability, the same build engine revision and no newer publication of the Site version; otherwise 409 `upload_retry_unavailable` or `upload_retry_engine_changed`.
- Portal: a failed publication that allows it shows **Retry upload** on the site overview and in the editor's Publish menu, only to people who may publish (`can_publish` on `GET /api/sites/{siteId}/deploy`). It sends the same retry (`retry_upload_job_id`, also accepted by the portal's own deploy route), shows the upload progress with the number of parts that arrived, and when the retry is refused (engine changed, newer publication, kept site gone) or the kept site did not match, says why and offers **Publish again**.
- Portal: Recent deploys offers the retry the latest failed publication of the version allows (**Retry upload** or **Retry verification**), and the editor's Publish menu now offers **Retry verification** as well; the overview's deploy button follows a retry started from the list. A refused retry leaves one action, **Publish again**. The job list (`GET /api/sites/{siteId}/deploy`) carries `upload_recovery` for a failed publication with a kept built site, so the part count shows before the job is polled; `build_progress.upload_recovery.uploading_again` is now `false` once the step has failed.
- Portal: people without the `publish` capability no longer see publishing controls they would be refused: the overview deploy button and the Publish menu's deploy button (replaced by a note), the Rebuild & deploy workflow, the domain form's "Publish now" (the domain is set without publishing) and the media library's **Publish PDF**/**Publish file**, which now also needs `publish` besides admin permission, as the server already required.
- Domain changes that publish or switch live traffic need the `publish` capability on top of site admin permission, like a deploy: preparing a domain change (`POST /api/v1/sites/{siteId}/publishing/prepare`, `prepare_publishing_domain_change`), approving its cutover (`…/publishing/cutover`, `approve_publishing_domain_cutover`), the `prepare`, `approve` and `rollback` actions of `…/publishing/domain-guide` (`guide_publishing_domain_change`) and activating a legacy hosted domain (`…/domain/activate`, `activate_domain`, now with or without `auto_deploy`). Without it they answer `403 capability_required` before anything changes. Reading domains and checks, previews and saving future hosts stay at admin. The portal's domain journey hides those actions from administrators without `publish` and says who can continue.
- Removing a site's domain (`DELETE /api/v1/sites/{siteId}/domain`, `remove_domain`) and approving or rolling back a hosting migration (the `approve` and `rollback` actions of `…/publishing/hosting-migration`, `guide_site_hosting_migration`) change what is live, so they need the `publish` capability too, on top of admin or owner admin; without it they answer `403 capability_required` before anything changes. Cleanup, finishing, cancelling and the other migration steps are unchanged. The portal hides **Remove domain**, the migration's approval and **Roll back**/**Withdraw approval** from people without `publish` and says who can continue.
- Portal: above 1000 px the editor's Publish menu is no taller than the space below its button; long warnings and setup notices scroll inside it, so the deploy buttons stay on screen.
- The public deploy list (`GET /api/v1/sites/{siteId}/deploys`, MCP `list_deploys`) carries `upload_recovery { kept, parts, files, uploaded_parts, uploading_again, upload_retries, message }` on a failed publication whose built site is kept for an upload retry, like the portal's job list. Additive; every other job is unchanged.
- The kept site is deleted (batched `DeleteObjects`) once its upload succeeded or a newer publication of the same Site version starts its build; retries are possible for six days and the seven-day build object lifecycle removes anything missed.
- Needs a build engine update. Older engines are unchanged: they do not keep the built site and a failed upload still needs a new build.

Publication receipt:

- A succeeded publication says what Typeroll verified, so an agent no longer re-checks a whole site by requesting it (on a site with about 3,000 media files, an agent requested over 13,000 `srcset` addresses that the publication had already checked). `get_deploy_status` and `GET /api/v1/sites/{siteId}/deploys/{jobId}` return `publication_receipt` at the top level next to `job` (`null` while running, for failures and dry runs): `checks.pages`, `checks.internal_links`, `checks.published_files`, `checks.media` and `checks.redirects`, each `{ status, count, checked_at, summary, details }`, built only from what the publication recorded. A check that did not run is `not_checked`, one the job left no record of (older jobs) is `not_recorded`, redirect rules deployed in the `_redirects` file but not requested one by one make redirects `partial`; none of these counts as passed (`all_verified`). The receipt also has `changed_pages`, `remaining_checks` (visual review, content correctness, external links, a redirect sample, each with a `sample_size`) and `request_policy` (at most 2 requests at a time, 1 per second, 100 in total). Additive.
- New job fields recorded by the publication, all additive: `link_check` (what the pre-build link check read when it passed), `build_receipt_at`, `published_files` (pages, files, bytes, redirects, removed addresses, how many entries the build engine compared at the exact deployment, and the changes since the previous publication), `changed_pages` (pages whose built HTML changed since the previous publication of the version, at most 200) and `static_verifications` (each completed byte check: address, scope `candidate` or `public`, files compared, time). `redirect_checks` entries and a verified `redirect_overflow_checks` now carry `checked_at`. They come from lists the publication already reads; nothing new is requested and no site output changes.
- New MCP tool `list_published_files` and `GET /api/v1/sites/{siteId}/deploys/{jobId}/files`: every published file with path, kind (`page`, `file`, `redirect`, `removed`), size and SHA-256, read from the file list the publication saved before its upload, sorted by path and paginated (`cursor`, `limit` up to 2000, `changed_only`, `kind`, `prefix`). With a previous publication each file has `change` (`added`, `changed`, `unchanged`, `removed`). 409 `published_files_pending`, `published_files_unavailable` or `published_files_not_compared` say why a job has no list.
- Portal: Recent deploys and the editor's Publish menu show the receipt of a succeeded publication (collapsed): every check with its result, the changed pages, what remains to check with sample sizes, and **Show published files** with **Changed only** and **Load more**.
- Skills: `tr-edit-site` has a rule for after a publication: read the receipt, make no mass requests against published addresses, stay within `request_policy`, start with `changed_pages` and use `list_published_files` to confirm the files. `tr-migrate-wp`, the agent guide (`read_guide`) and the workspace QA checklist no longer ask to check every live image.

## 0.3.131

Publishing:

- Large sites no longer lose a build run to a render estimate that was too tight. The build engine renders everything in one run only when the estimate × 1.25 plus the time the checks after rendering need fits the time left (`required_ms` in `TYPEROLL_BUILD_BUDGET`); otherwise it renders in portions, sized with the same margin. A measured rate is trusted only from a full render of at least 80 % of the current pages (scaled up when the site grew); a partial render, a much smaller site or a measurement without a route count plans with at least 400 ms a page (`rate_source` `measured_partial`, `measured_smaller`). `render_rate` from the coordinator now includes the measured `routes`.
- The dry-run and publication-plan `build_budget` subtracts what every run spends before rendering (`pre_render_ms`, `pre_render_source`: 2 minutes plus 50 ms for each prepared media file, or the last measured preparation when longer) and `fits` requires the same margin (`margin`, `required_render_ms`). A site like the 2,043-page, 1,680-image case that was reported as fitting one run is now reported as about 2 runs.
- A render that runs out of time (`build_render_timeout`, `build_validation_timeout`) on a build engine with render checkpoints (Core 0.3.130 and later) is queued again automatically in portions instead of failing the publication; a portion that runs out of time is retried at about half its size. Forcing portions happens once per publication and at most three timeouts are retried, within the attempt limit. `build_progress.render_recovery { forced_batching, render_timeouts, ms_per_page_floor, message }` reports it. On older engines, which report such a timeout as `build_process_exit_1`, the coordinator recognizes the renderer's `TYPEROLL_BUILD_FAILURE` line and fails with `rendering_build_render_timeout`, whose message asks to update the build engine. All new fields are additive.
- Large sites upload again. Build engines up to Core 0.3.130 read the publication marker (`.well-known/typeroll/publication.json`, which lists every page route) with a 64 KiB limit, so a site of about 2,000 pages failed after uploading everything with `artifact_unsafe_build_work_file`. The engine now reads the marker before the upload, up to the 25 MiB file limit, and checks it against the hashed output. Needs a build engine update; with automatic engine updates on, that failure from an older engine updates the engine and retries the publication once.
- A refused build file is named. `unsafe_build_work_file` and `unsafe_build_output` carry the path relative to the build directory and the rule (symbolic link, hard link, special file, parent not a real directory, size limit) in the build log and `job.failure.diagnostic`. Before uploading, the engine logs `output check passed` with the file count and size. Needs a build engine update.
- Prepared images are reused on a retry. A build that finished preparing images proves that preparation for its media scope even when a later step fails, so publishing the same content again, or retrying the same publication after an engine update, skips image preparation. Materialization still verifies every prepared file, and a missing one holds the site to a full preparation as before.
- The Publish menu lists link warnings (`job.link_warnings`, `job.link_warnings_total`) in a collapsed list with the message, the link, the page, the block and the field.

Site notebook and Site records:

- Site records: a store for a Site's working data, records that describe or support the Site but are never published. Records live at `organizations/{org}/sites/{site}/records/{namespace}/{type}/{id}`, grouped by namespace, with an index document per namespace (`records/{namespace}`) that keeps counts, sizes and last changes and makes every write atomic. Each record type is declared with a JSON Schema (fields, formats, enums, required fields and `anyOf` groups), a shape (`document` with the single record `default`, or `entry`), filterable fields, `sensitive` fields (left out of lists and audit logs, shown only to the role in `permissions.sensitive_read`, admin by default), an optional Page link and per-type `permissions` (`read`, `write`) on the Site ladder read < write < admin. Limits: 50,000 records per namespace, 16 KB per app record, 50 types per namespace.
- Every write keeps a revision (time, actor, action and the previous value; the last 100 per record). There is no delete: rules and decisions are superseded (`supersedes` on add sets `superseded_by` on the old one), and append-only types refuse changes. Administrators restore a revision, which returns the record to its value before that revision and is itself a revision.
- The Site notebook is Core's namespace (`notebook`): the documents `brief`, `voice`, `seo` and `content_plan` (Markdown with fixed level-2 headings, at most 40,000 characters) and the entries `rule`, `decision`, `log` (append-only; the server sets `at` and `actor`), `question`, `source` and `page_note` (at most 4,000 characters and 2,000 per kind). Everyone with access to the Site reads it, viewers and site members included; editors and up write.
- Records are never build input: no publication, preview or content snapshot reads them. They are part of the content export (`records/<namespace>/<type>/<id>.json`, counted in `site_records` in the manifest, without revisions), move with the Site at transfer with their revisions, and a Site created from another Site copies the notebook's documents and active rules unless `options.notebook` is `false` (`copy_notebook` in `create_site`).
- `registerSiteRecordTypeSource` in `lib/site-records/registry.ts` lets a later source declare app namespaces; invalid declarations, the `notebook` namespace and duplicates are ignored. Core registers the app source itself (below).
- REST: `GET /records`, `GET`/`POST /records/{namespace}/{type}`, `GET`/`PATCH /records/{namespace}/{type}/{id}`, its `revisions`, one revision and `POST …/revisions/{revisionId}/restore`; `GET /notebook` (the summary) and `GET`/`PATCH /notebook/documents/{kind}` (one section or the whole document).
- MCP: `list_site_record_types`, `list_site_records`, `read_site_record`, `add_site_record` and `update_site_record`, and the notebook tools `read_notebook_document`, `list_notebook_entries`, `update_notebook_document`, `add_notebook_entry`, `update_notebook_entry`, `list_notebook_revisions` and `restore_notebook_revision` (admin), also in compact mode. `read_site_instructions` keeps its fields and adds `active_rules`, `active_rules_truncated`, `voice` and `notebook` (the index; `null` from a server without the notebook). The server instructions tell agents to call it right after `select_site` and to record confirmed rules, decisions and sources in the notebook; `tr-edit-site`, `tr-seo`, `tr-design-review` and the other skills that pointed at local `brief/`, `decisions.md`, `sources/` or `pages/` notes now use the notebook.
- Local workspace: `typeroll init` no longer writes `brief/`, `decisions.md`, `sources/README.md` or `pages/` notes, nor `workflows/page-notes.md` and `scripts/typeroll/page_notes.py`; editor knowledge lives in the Site notebook. The generated `AGENTS.md`, `README.md`, `workflows/` routines, `qa/checklist.md` and the `typeroll-migrate` skill point at `read_site_instructions` and the notebook tools, and the migration brief moves to `migration/brief.md` (`text_intent` and `design_intent` are notebook decisions). The workspace keeps the builder's files: migration material, structure and design routines, scripts, QA and `sources/private/` for originals. `init --update` never deletes the older files; when they hold content it lists them as `notebook_import` and points to the import.
- CLI: `typeroll notebook import [dir] [--dry-run] [--json]` uploads an older workspace's `brief/*.md` sections (to the `brief`, `voice`, `seo` and `content_plan` documents), rules with an approver and date from `brief/rules.md`, dated decisions from `decisions.md`, sources with a URL from `sources/README.md` and `pages/<page-id>.md` notes (as `page_note`, for Pages that exist) through the REST API, with the workspace binding and `TYPEROLL_API_KEY` like `doctor`. It writes only what it can map, leaves template text out, never overwrites a section with other text, skips entries already in the notebook and lists everything it left with the reason. `typeroll notebook pull [dir]` writes a read-only, generated snapshot to `notebook/` (documents, one file per entry kind, an index and `snapshot.json`); there is no two-way sync. Docs: Start an agent workspace.
- App record types: an Extension manifest may declare `record_types` in the app's own namespace, its id (the fields of Core's types; defaults `page_link: none`, `history: editable`, read and write permissions, 4,000 characters and 10,000 records; at most 50 types). Two fields are for apps only: `shareable` (other apps may read the records without their sensitive fields) and `publishable` (sensitive fields the app's own derivation may read). Record type fields take a `title`, used as the label in the portal; every notebook field has one. Publishing a release whose types are not a superset of an earlier published or deprecated release of the same contract (a type or field removed or renamed, a changed field type, a removed enum value, a lower limit, a new required field, a field no longer sensitive, a narrower `page_link` or `sensitive_read`) answers 409 `record_types_not_additive` with every change.
- Extension scopes `site:notebook:read`, `site:notebook:write`, `site:records:read`, `site:records:write`, `site:records:sensitive:read` (site administrator approval) and `site:records:shared:read`. An installation reads and writes its own namespace as a viewer or editor (an administrator for reads with the sensitive scope), reads only `shareable` types of other apps and never their sensitive fields, and writes the notebook as an editor. Other requests answer 403 `record_scope_denied`. Restoring a revision stays with people.
- A disabled app's records are read-only (409 `record_type_read_only`). An uninstalled app's records stay readable and in the export for 30 days (`read_only.delete_after`), then are deleted the next time the Site's records are read, at export or when the app is installed again (audit event `extension.records_deleted`); there is no background job. Reinstalling within the 30 days keeps them.
- `GET /records` lists app types with `app` (`id`, `name`, `status`), `read_only` and `writable`, and an `apps` array with each app's `guidance` (its `documentation.agent_instructions`) and `documentation_url`; `list_site_record_types` passes them on. An app credential sees the namespaces its grants reach.
- Newest-first lists: `?order=newest` on `GET /records/{namespace}/{type}` (MCP `order` on `list_site_records` and `list_notebook_entries`, where `log` starts with the newest). Records hold their place in the order of adding (`_seq`, never returned); records added before this change are not in newest-first lists. The portal lists the log newest first.
- Portal: the Notebook area lists each app's types under the app's name with the same lists and forms, and says when the app is disabled or uninstalled and when its records will be deleted.
- Build derivation: `build_derivation.record_types` names types of the app's own namespace. Their records (`{id, page_id, data, updated_at}` by type, superseded records and sensitive fields not in `publishable` left out) are sent as `records` with `records_digest`, which then joins the input digest; other providers' digests are unchanged. Records still never enter the content snapshot. The preview derivation cache key includes the records digest.
- Docs: the Site notebook guide, the notebook and Site record tools, and Export and backup, Transfer a site, Teams and roles and Personal AI connections; record types in the Extension manifest reference and Build-time derived data.

Sign-in with an access provider:

- Provider-only sign-in: while an external access provider decides access (`ACCESS_PROVIDER` bound, `ACCESS_PROVIDER_MODE=enforce`, the default), signing in through the configured OpenID Connect provider is the only way in, whatever `AUTH_PASSWORD_SIGNIN` and `AUTH_PASSWORD_SIGNUP` say. `/login`, and every portal page that needs a session (`/app…`, which now passes itself as `next`), start the provider's redirect flow (state, PKCE, nonce) and return to the page that asked, MCP consent included; `/login?mode=signup` asks for the provider's sign-up page with `OIDC_SIGNIN_SIGNUP` on. Typeroll's own page appears only after a failed sign-in (the error and **Try again**, which keeps `next` and `mode=signup`) and after signing out (**You are signed out**: sign-out now lands on `/login?signed_out=1`, because continuing would sign the person in again at the provider); neither has a password field. A flow `/login` started that comes back to `/login` within a minute without a session (for example a cookie the browser refused) shows `sign_in_not_completed` instead of starting again, so a provider that signs in silently cannot loop the browser.
- In that mode every other Better Auth route that could start a session or add a way in is closed with 403 `sign_in_managed_externally` (also with `AUTH_PASSWORD_SIGNIN=off`, where the password routes otherwise answer 404): password sign-in and sign-up, email confirmation links and resending them (`/api/auth/verification-email` too), password reset and change, changing the email address, deleting the account, GitHub sign-in and linking GitHub. A link or provider return opened in a browser lands on `/login` with the error, keeping its `callbackURL` as `next` when that is a portal page. Only the OpenID Connect provider's flow (`/sign-in/social`, `/link-social`, `/callback/<provider id>`) and the routes of existing sessions (get, list, revoke and end sessions, `update-user`, `list-accounts`, `account-info`, `unlink-account`) stay open, so a route a later Better Auth release adds is closed as well. `/api/auth/unlink-account` refuses to remove the person's OpenID Connect login. The reset-password and "Check your email" pages send people to `/login`.
- Kept: existing sessions, password ones included (no forced sign-out); personal API tokens, Organization and Site API keys and MCP/OAuth connections. A signed-in person creates them (and approves MCP connections) without a password and without signing in again, however old the sign-in, as with `AUTH_PASSWORD_SIGNIN=off`. In the mode `link` and without a provider nothing changes, so people who are not linked yet and test accounts keep signing in with passwords.
- `enforce` without OpenID Connect sign-in (or without `AUTH_SECRET`, or with an OIDC setting that cannot be read) fails closed: `/login` shows **Sign-in is unavailable** (503) and every route that would start a session answers 503 `sign_in_not_configured`, never falling back to passwords. Existing sessions keep working. The development user and the local E2E session exchange are off while a provider decides access.
- Signing out with the OpenID Connect provider, in every sign-in mode (also without an access provider), following the OpenID Connect standards only. RP-Initiated Logout 1.0: a session that began at the provider now records it, the ID token's `sid` (when present) and the ID token itself, encrypted with `AUTH_SECRET` (8 KB at most); none of them is returned to the browser. Signing it out of Typeroll ends the session, then sends the browser (303) to the provider's `end_session_endpoint` from discovery with `id_token_hint` (only when the token's `iss` and `aud` are the configured provider and client; otherwise, and for older sessions, without it), `client_id`, `post_logout_redirect_uri=<portal>/login?signed_out=1` and a random `state`. No new sign-in is asked for. Sign-out stays `POST /api/auth/logout` only, refused (403) without the portal's `Origin`; a `GET` has no handler, so another site cannot sign anyone out. Without that endpoint (or with one that is not HTTPS), and for password and GitHub sessions, sign-out stays local as before. Back-Channel Logout 1.0: `POST /api/auth/backchannel-logout` (register it as `backchannel_logout_uri`) takes a form-encoded `logout_token`, verified against the provider's JWKS and ID token algorithms, requiring `iss`, `aud` (the client id), `iat` (at most five minutes old), a `jti` not seen before, `events` with `http://schemas.openid.net/event/backchannel-logout`, `sub` and/or `sid`, and no `nonce` (`exp` checked when present; `typ`, when set, `logout+jwt` or `JWT`). It ends the sessions of that `sid`, or every session of the `sub`'s person, and nothing else; it answers 200 or 400 (`invalid_request`), 404 without OpenID Connect sign-in, and needs no `Origin`.
- `/api/version` reports `sign_in`: `{ mode: "provider_only", provider_id, provider_name }`, `{ mode: "unavailable" }` for the misconfiguration, otherwise `{ mode: "standard" }`.
- Remote E2E: with a provider-only target, personas sign in through the provider's own form (`scripts/lib/e2e-sign-in.mjs`). `TYPEROLL_E2E_SIGN_IN` (`auto` reads `/api/version`, or `password`/`provider`), `TYPEROLL_E2E_<PERSONA>_PROVIDER_PASSWORD`, optional `TYPEROLL_E2E_<PERSONA>_PROVIDER_EMAIL` and `TYPEROLL_E2E_PROVIDER_{EMAIL,PASSWORD,SUBMIT,CONSENT}_SELECTOR`. The helper clears the browser context's cookies first, so switching personas works, and submits a password once: a provider that shows its password field again fails the sign-in at once. The target contract checks provider login and logout on such a target, a round trip through the provider's `end_session_endpoint` included. Local runs are unchanged and offline.
- Docs: Self-hosting (Signing out with the provider, Sign-in with an access provider), testing guide (Provider-only sign-in targets), and the API key, AI connection and MCP guides on the skipped password confirmation.

Render version 37 (Shared stylesheets, steady embeds and sharper logos), from Core 0.3.131. Every change to existing output is gated to version 37; sites on version 36 or earlier render byte for byte as before and move only through the normal render version upgrade:

- A stacked hero (centred, or a split hero stacked on a narrow screen or in a narrow column) keeps 1rem between its text and image instead of 2rem to 3rem, less than the space between blocks. The hero's `gap` setting still applies.
- Shared stylesheets: the platform CSS every page repeats (reset, base, theme and content well as `typeroll-platform`, the block styles of a page's block types as `typeroll-blocks`, and the site's styles as `typeroll-site-styles`) is published as content-hashed files under `/_astro/` on the website's own address with one-year immutable caching, linked where the inline `<style>` was, so the cascade is unchanged. A block's own CSS, site and page CSS, footer spacing and font rules stay inline. On a four-page test site the home page's HTML goes from 118.8 KB to 22.8 KB (24.0 KB to 6.5 KB gzipped). The frozen postprocess writes the files from every page, including pages reused from the render cache, so it works on organization build engines that have not been updated. Publication checks fail when a page links a missing or altered shared stylesheet (`stylesheet_missing`, `stylesheet_mismatch`); a missing stylesheet a site links itself is a warning. The validator version is 5, so render caches are rebuilt once.
- Embeds keep their space and can show fallback content. `core/embed` gets **Reserved height** (`reserved_height`: pixels, rem or vh; empty keeps the tallest pixel height its iframes set) and **Fallback content** (`fallback`, rich text). The fallback replaces the embed when its iframe has not loaded four seconds after the block came into view, when the published page dropped the iframe's address (host not allowed) or when a script widget drew nothing; the iframe comes back if it loads later. Only embeds with fallback content add a script. Reproduced in WebKit at iPhone size: a plain or lazy iframe from an allowed host loads; an iframe that needs third-party cookies loads blank, because WebKit blocks them, which the page cannot detect. The docs say so and recommend the vendor's link for such widgets.
- Sharper, smaller site logos. Publication prepares logo variants 80, 160 and 240 px wide (WebP and AVIF, never upscaled) for the image set as the site logo, as a separate role (`logo_source` on its manifest entry, recipe `l1`, keys `<name>.logo-l1.w<width>.<hash>.webp|avif` with one receipt and exact R2 grants). The ordinary variants, `MEDIA_RECIPE_VERSION` and every other image's prepared-entry key are unchanged, so nothing else is prepared again. A site logo image in the header or footer lists the logo variants its publication verified in its `srcset`, so a logo shown 40 to 60 px tall no longer downloads a 320 px or wider file; without them it keeps its markup. `PREPARED_ENTRY_KEY_FORMAT` is now 4.
- Button colours per surface. A button style (targets include `button`) can set `on_dark` (`background`, `color`, `hover_background`, `hover_color`) beside its base and hover colours, in the style editor, the REST API and MCP (`create_style`, `update_style`, merged per colour). `core/section` and `core/container` carry `data-surface="light"` or `"dark"`: dark when their background colour (or both gradient colours) prefers white text by the on-colour measure and white reaches 4.5:1, or as **Surface for buttons** (`surface_tone`: auto, light, dark) says. `core/hero` and `core/cta` carry it too, with the same field: measured from their background colour (a call to action without one is the primary colour) under the hero's overlay; over an image or background video only an even overlay that is dark over white counts. Inside a dark surface a button uses `on_dark`, or colours derived from the style that reach 4.5:1 with a visibly different hover; a light surface inside a dark one restores the light colours. The rules are written once per style in the site styles (about 1 KB for the standard button styles); default-role block button rules get them only on pages with a dark surface. Only a pair the author set below 4.5:1 is reported in `warnings`. A publication carries `on_dark` from render version 37 only.
- Category pages for lists of Pages. `core/page_list` and `core/repeater` get **Category pages for field** (`category_field`), with `category_path` and `category_label`: each value of a reference, choice or text field gets a static page at `/<list page>/<segment>/<value>/` (and `…/page/N/` with **Items per page**) showing only its records in the list page's layout, and the list links to them with plain links instead of a visitor filter on that field. Category pages follow archive pages: self-canonical, in the sitemap, the list Page's `noindex`; a Page at the same address wins. A category page's title and meta description are `<list title>: <category>`, and the list Page's blocks, SEO title and description can use `{{category.label}}`, `{{category.slug}}`, `{{category.value}}`, `{{category.count}}` and `{{category.page}}` (empty on the list page itself). When a Page already has a category page's address, the category gets no page and publication validation warns (`category_page_address_taken`, not blocking) with the address, the list Page and that Page. Off by default; lists without it are unchanged.

Publishing and imports:

- Page writes see the publication's content check as well as its link check before a page is saved: `create_page`, `update_page`, `batch_update_pages` and working-copy saves (REST and MCP) also list content findings the publication refuses, such as a linked image without alt text (`image_link_unnamed`), in the same `validation_issues` as link findings (page, block, block type and field). They are warnings: the page is written, and a publication refuses it until they are fixed. The starter's `write_pages.py` runs the same check on the pages it is about to write and lists every finding, its own and Typeroll's, in its output.
- After a publication goes live, the single compression check also reads the publication's heaviest other page and one of its own stylesheets (or a script), and records them as `transport_compression.observed_pages` and `observed_assets` next to `observed`. Readiness item `compressed_pages` and the job message name any of them that came uncompressed. Still once per publication; there is no recurring check.
- Fonts: catalogue families and uploaded files say whether a face is condensed (`condensed: true`; for uploads from the file's OS/2 width class, `width_class`, or its name). Choosing a condensed face for body text is saved with a warning in the portal, the API and MCP (`set_site_fonts`). Rendering is unchanged.

## 0.3.130

Publishing:

- Links are checked before the build. Every publication and dry run runs one shared link check (`packages/shared/src/link-validation.mjs`) right after the source is frozen, before media preparation and before a build is queued. It refuses exactly what post-build validation refuses (`link_invalid`, `link_target_missing`, `link_redirect_loop`) with every finding at once (`publication_validation_failed`, `validation_issues` with page, block and field). Malformed links the build tolerates (empty, whitespace, doubled or unknown schemes, invalid hosts, relative without a slash, redirects, missing fragments such as `/#x` for a same-page anchor) are warnings in `job.warnings` and `job.link_warnings`. `check_internal_links`, page writes, imports and working-copy saves use the same rules and return `validation_issues`; the page editors show them after a save. Post-build validation keeps its codes and verdicts.
- Large sites render in portions. A publication whose estimated rendering (pages × the site's last measured rate, or 400 ms per page) does not fit one provider run renders a portion of its pages per run, saves them as a render checkpoint for that publication and continues in a fresh run; the last run reuses every rendered page and validates and uploads as before, with byte-identical output. Small sites take the same path as before. Needs a build engine on this release; older engines render in one run.
- Build time limits follow the run. The render step and the renderer's Astro and validation sub-steps get their time from the job deadline and the provider's run limit (Workers Builds: 20 minutes) instead of fixed limits. Renderer failures name their cause: `build_render_timeout`, `build_render_killed`, `build_render_out_of_memory`, `build_validation_timeout`, `build_validation_killed`, `build_validation_out_of_memory` and `build_out_of_memory`, with elapsed time, limit and page count in the log (`TYPEROLL_BUILD_FAILURE`), instead of `build_process_exit_1`.
- The build time budget is shown before and during the build: `build_budget` in the publication plan, `build_outlook.build_budget` in dry runs, and `render_continuations`, `rendering { routes, completed, remaining }` and `build_time` in build progress.

Cloudflare connection:

- Cloudflare connection: when build engine setup or update, or media transfer setup, is denied at Workers Scripts (HTTP 401/403), or an OAuth approval lacks the Workers Scripts permission, the Default connection records it. The Cloudflare account card shows "Connected to _account_ — missing Workers Scripts: Edit" with one action: Rotate API and R2 keys for an API token connection, Approve in Cloudflare for OAuth. A later successful Workers Scripts change, rotated keys or a new approval clear it; nothing checks it on a schedule. `cloudflare.permission_issue` in `GET /api/v1/publishing/connections` and `cloudflare_permission_issue` in `GET /api/v1/publishing/builds` (MCP `read_organization_publishing_connections`, `read_organization_build_engine`) report it.
- Media transfer setup denied at Workers Scripts on an API token connection says the token lacks Workers Scripts: Edit and points to Rotate API and R2 keys (`media_transfer_permission_required`, HTTP 409); OAuth connections keep "Allow media transfers". A denial at R2 lifecycle rules names that step instead of Workers Scripts.
- Build permission messages follow the connection: an API token connection is pointed to Rotate API and R2 keys (`issue.next_action: rotate_api_token`) instead of Approve build permissions. Workers Builds refusing an account-owned API token (HTTP 401, code 12006) asks for a user API token from My Profile → API Tokens.
- A build engine status check no longer clears a `build_engine_update_failed` issue while `update_available` is still true; the issue keeps `failed_at` until an update succeeds or the check finds another cause.

## 0.3.129

Publishing and the portal:

- Large sites publish again. Publication validation no longer keeps every page's HTML in memory: the strings it retains are copied instead of being slices of the page source, each page is read once, and validation runs in a separate Node process with only the data it needs (`validation-input.json`). It travels in the frozen publication scripts, so it also works on organization build engines that have not been updated. A build that still runs out of memory says so in its failure message instead of only naming exit code 134.
- Pages are always sent compressed: the temporary address (`<label>.<sites_domain>`) also gets the Configuration Rule that turns off response buffering while the site has no website host of its own. After a publication goes live, the home page is read once and its `Content-Encoding` is recorded on the job (`transport_compression.observed`); new readiness item `compressed_pages`. There is no recurring check.
- External iframes: right after a publication goes live, each `core/embed` iframe address (at most 20) is read once and the job records whether its host is allowed and whether `X-Frame-Options` or `frame-ancestors` lets this website frame it (`embed_checks`).
- The media library accepts Word, Excel and PowerPoint files (DOCX, DOC, XLSX, PPTX, media kind `document`). Macro-enabled types are refused. Documents are served as attachments and stay byte-exact on compressed hosts.
- A failed job lists every validation finding (`failure.validation_issues`, up to 100, plus a total). The job phase follows saved build progress while media is being prepared.
- Records without their own page open as a form of their fields. The preview embed note sits over the embed instead of in the page flow and is left out of `frame_url`. Block custom CSS with declarations outside any rule gets a warning, and part style contrast is measured on palette colour backgrounds.

Render version 36 (Calmer card hover, fluid spacing and complete lists). Every change to existing output is gated to version 36; sites on version 35 or earlier render as before and move only through the normal render version upgrade:

- Cards: hover and taps tint the background and/or colour a border that is always there instead of animating a dark outline, which is now only the keyboard focus ring. New `hover_effect` (`auto`, `none`, `underline`, `background`, `border`) and `title_display: "without_image"` for logo lists. `image_fit: contain` also applies inside the image frame, a card without a title writes no empty heading, the meta line wraps between date and author in the small text size, card padding follows the card's own width, Swedish cards without a site date format write the month in full, and in lists of Pages a post card's date defaults to `date_published`.
- Spacing and type: fluid section and container padding, a minimum grid cell width, split heroes that stack below about 768px of their own width, at least 16px between text and a following button, the same heading spacing in columns as in sections, side padding in navigation dropdowns, no automatic heading hyphenation, whole words in button labels, `text-wrap: pretty` on running text, and small type steps of at least 14px and 12px.
- Focus rings show after keyboard input only (`<html data-tr-input>`). The site logo gets `sizes` from its height and aspect ratio, loads first in the header and lazily in the footer, and never takes the page's leading image slot.
- Blocks and lists: responsive repeater columns apply to every root of a grouped or filtered list; choice settings such as gap apply per screen width; `custom_css` and `part_styles` inside custom block types are collected, also through global blocks; custom block types built from a section can span the page and fill grid cells; an empty Heading or Image renders nothing; conditions accept bindings; a hero's aspect ratio per screen width shapes its image in split layout. New `min_item_width_px` on grid lists and `row_gap_px` on navigation links. Lists of Pages take `filter_values` and `order_by_filter_values`; related and backlink lists apply their own filter; groups of a choice field follow the order of the choices. The logo cloud can list Pages (logo, name and link fields, link rel and new tab, filter, sort, limit, per-breakpoint columns and `display: "tiles"`).
- Not gated: a repeater whose children are its item template passes the publish check, draft previews show draft backlinks, removed content-type fields can be cleared and are skipped by the link check, and `applies_to` accepts a content type id.

Agent workspace (MCP, generated starter):

- Migration content change log: `content_changes.py` keeps one log of every content change compared with the old site (corrected, rewritten, left out, added, moved, reformatted), suggestions for the owner and temporary solutions to replace or confirm. `content_changes.py labels` translates its headings into the owner's language, `write` makes `qa/migration/content-changes.md` for the owner before the content review, and `migration.py handover` refuses without it.
- Pictures with text (price lists, timetables, posters, sales text, press cuttings): `text_pictures.py` lists them with page and kind, and records the owner's choice for the whole site or per picture: keep the picture (the default without an answer), make it text, or both. `write_pages.py` waits until the owner was asked, and `verify_migration.py` compares the new pages with the choice: pictures that should have become text, missing alt text or links to full size, and old pictures that are missing.
- Very long pages no longer stop the migration inventory. `read_pages.cjs` pictures a page taller than 8000 px in parts (at most five), reports what was left out and always saves the text; an empty or failed picture is reported instead of losing the page.
- The browser tools fall back to an installed Google Chrome or Microsoft Edge when Playwright's Chromium is missing. `node scripts/typeroll/browser.cjs --check` tests it, and `write_pages.py` stops before writing anything when no browser starts.
- Import: a redirect from the old site to the site's own domain (or an alias) stays on the site instead of becoming an external redirect.
- Import: an existing content type with another route, template or sort order stops the import with a question for the owner, instead of being used as it is.
- The tools read websites with an honest identity (`Mozilla/5.0 (compatible; Typeroll-Starter/1.0; …)`; the browser adds `Typeroll-Starter/1.0` to its own), which `TYPEROLL_USER_AGENT` replaces. `media_fit.py` is paced like the other tools. The migration guide describes how to read an old site politely and what to try before concluding that it refuses tools.
- New `check_delivery.cjs`, run on the published address after every publication: compression of the site's own HTML, CSS and JavaScript, transferred size of the HTML and of the page, LCP on a slow mobile connection, the file chosen for the logo and hero picture against the shown width at 390 and 1280 px, and every embed (answer, `X-Frame-Options`, `frame-ancestors`, blank or not), in Chromium and in WebKit at iPhone size. A failure or a check that could not run means the site is not ready to deliver; it does not stop publication to a test address.
- Design and QA: a word broken in the middle is a layout defect; check at about 480, 640 and 900 px, hover states, open dialogs and empty lists.
- New workspaces ignore pictures, videos, PDFs and archives in Git (upload them to the media library), and `doctor` reports the hosted MCP connection as skipped, not failed, without `TYPEROLL_API_KEY`.

## 0.3.128

- Optional sign-in with an external OpenID Connect provider ("Continue with <name>"), configured by `OIDC_SIGNIN_ISSUER`, `OIDC_SIGNIN_CLIENT_ID` and the secret `OIDC_SIGNIN_CLIENT_SECRET`, with `OIDC_SIGNIN_PROVIDER_ID` (default `oidc`), `OIDC_SIGNIN_NAME` (default `SSO`) and `OIDC_SIGNIN_DISCOVERY_URL` (default `<issuer>/.well-known/openid-configuration`). It uses Better Auth's generic OAuth plugin: authorization code with PKCE (S256) and a nonce, `client_secret_basic`, scopes `openid profile email`, and ID tokens verified against the discovered JWKS with the algorithms the provider lists (EdDSA/Ed25519 tested). The callback is `/api/auth/callback/<provider id>`; the account belongs to the token's `sub`.
- The discovery document must name exactly the configured issuer, use HTTPS for its authorization, token, userinfo and JWKS endpoints and list signature algorithms; otherwise the provider is left out with a logged reason. Only the redirect flow signs in or links: an ID token posted to `/api/auth/sign-in/social` or `/api/auth/link-social` is refused (`ID_TOKEN_SIGN_IN_NOT_SUPPORTED`), for every provider. Provider ID, access and refresh tokens are no longer stored (GitHub's included).
- Provider sign-in needs an address the provider has verified, GitHub included: an existing account is linked only with `email_verified: true` (the provider is not a trusted provider in Better Auth, which would link unverified addresses), and a new account is created only for a verified address (otherwise `email_not_verified`, back on `/login`). Before, an unverified GitHub address created an unconfirmed account.
- Security: when a verified owner takes over an account whose address was never confirmed, every account linked to it is removed, GitHub and OIDC logins included, not only its password; its sessions and delegated credentials end. Before, a provider login planted on such an account kept access after the owner claimed it.
- Provider discovery that fails or takes longer than five seconds no longer holds up the portal: sessions and password sign-in keep working, and the provider is discovered again at its next sign-in.
- `AUTH_PASSWORD_SIGNUP=off` turns password sign-up off; `AUTH_PASSWORD_SIGNIN=off` turns password sign-in, sign-up, reset and change off (404) and shows only the providers on `/login`. Both stay on by default, accept `on`/`off`/`true`/`false`/`1`/`0` and throw on any other value. Existing sessions keep working. With password sign-in off, approving an MCP or API connection after an older sign-in no longer asks for a password, and `/api/auth/unlink-account` refuses to remove a person's last GitHub or OIDC login.
- Docs: the self-hosting guide describes OpenID Connect sign-in, its callback URL, discovery checks and verified-address rule, and provider-only sign-in; the Cloud, REST API, AI connections and MCP guides say when the password confirmation is skipped.
- Identity and access interface: every decision about who may work in an Organization and what they may do on a Site (portal, REST API and MCP, which calls the REST API) now goes through one interface, `accessDecisions()` in `lib/access-provider`. The built-in implementation is Core's own members, roles, shares, site members and invitations, unchanged. A deployment can bind an external access provider to the portal Worker as the service `ACCESS_PROVIDER` (entrypoint `AccessProvider`, contract `typeroll-access-provider` version 1: `describe()`, `signedIn(input)`, `access({ user_id })`, `members(query)` and `forget({ user_id })`, every answer an `{ ok, value | error }` envelope). The release manifest names it as `access_provider_version`. Without the binding nothing changes.
- With a provider, a person's access is its answer: their Organizations with a role (`owner` and `admin` administer the Organization), and groups of Sites with capabilities `typeroll.site.read`, `write`, `design`, `publish`, `dns`, `forms`, `admin` and `create`. A Site belongs to the group in its new optional `access_group` field, or to the default group. Publish, DNS and form submissions need their own capability, also with `admin`. External groups (`internal: false`) are treated like site members and never get `admin` or `create`. Site creation needs `typeroll.site.create` and records the group (`site_create_not_allowed` otherwise); a transferred Site joins the receiver's default group. Answers are kept 30 seconds per person; failures are not.
- With a provider, the people Core mails or shows come from it too (`members`), joined to Core's own accounts for email addresses (confirmed ones only): trial and access notices, incoming site transfer mail, the people who may change a Site's DNS, the owner check of the Organization email API and the attribution of older API keys. Before, they read Core's member records, which a provider leaves empty, so the mail reached nobody. Removing a person's identity-provider login, or their account, first asks the provider to `forget` them and stops when it cannot.
- The external provider fails closed, never falling back to Core's members: a provider that cannot answer gives 503 `access_provider_unavailable` (with `Retry-After`) on the API and a retry page elsewhere; `sign_in_required` gives 401 `access_sign_in_required` and sends pages to sign in again.
- With a provider, Core's own people management is switched off, reading included, because its records no longer decide access: Organization members, roles, invitations and creation, site members and site invitations, and Site shares answer 409 `access_managed_externally` with the provider's `manage_url`, their pages show **Managed elsewhere**, and the library functions that write them refuse. Stored records are kept. A personal API token or MCP connection needs access to at least one Organization or Site (`no_access`, 403).
- OpenID Connect sign-in: `OIDC_SIGNIN_SCOPES` requests scopes besides `openid profile email` (for example `offline_access`), and `OIDC_SIGNIN_RESOURCE` sends an RFC 8707 `resource` with the authorization and token requests. With an external access provider bound, each such sign-in hands its tokens to `signedIn` before Core drops them; Core still stores none, and a refused hand-over fails the sign-in (`access_provider_unavailable`).
- With a provider, its site capabilities decide for every caller. Form submissions (list, read, delete, erase with the form) and questionnaire answers need `forms`, also for Organization members and administrators; with built-in access, Organization members keep reading them as before. Publishing on the portal deploy route and Rebuild & deploy (start and cancel, portal and API) need `write` and `publish` instead of `admin`; with built-in access only `admin` holds `publish`, so nothing changes there. The workflow list gains `required_capability: "publish"` for `rebuild_deploy`. Someone the provider grants `dns` on a Site changes its DNS records (`edit`), and the DNS access list shows who holds `dns` in the Site's group, the default group included (`members` gains `default_group: true`). MCP chooses a person's tools from the provider's design and capability grant.
- With a provider, an Organization or Site API key created in the portal holds the site capabilities its creator held then (on the Site, or in the default group for an Organization key; stored as `capabilities` on the key). Keys created before keep every capability. Lists of Sites on the new-site page and the collection page show only Sites the person may open. A failed `describe()` is asked again instead of being kept for the Worker instance's lifetime.
- `ACCESS_PROVIDER_MODE=link` binds an access provider only to link people: Core hands it every OpenID Connect sign-in (`signedIn`) and asks it to `forget` a person, while every access decision, Core's member, invitation and role management and Organization creation stay built in. `enforce`, the default, lets the provider decide as before; any other value fails closed.
- The release manifest names `access_provider_version`. Docs: Self-hosting (External access provider, OpenID Connect scopes and resource; credentials created before a provider keep their rights), Teams and roles.
- Site transfers with an external access provider: the receiving Organization's people, which decide whether a moving site member keeps access through a role there (the copy drops that site membership and revokes pending invitations to their addresses), now come from the provider's `members` in the copy (`write_indexes`), the verification and the removal from the sender, instead of Core's member records. Proposing, accepting and the other actions already read the provider's role. Pending site invitations are no longer sent again after the move (they decide nothing with a provider; the transfer notes it), and the inventory says so for site members, invitations and the Organization's people and adds `access_group`. A provider that cannot answer stops the run with a retryable 503 `access_provider_unavailable` before anything is removed from the sender, also through the operator API, and the scheduled run continues once it answers. Built-in access is unchanged. Docs: Self-hosting (External access provider).
- With an external access provider, the Site transfers settings page tells a person who is not an owner or administrator who can act and links the provider's management page, instead of sending them to the members page, which only says **Managed elsewhere**.
- Optional shared top navigation from an external access provider (contract `typeroll-access-provider` version 1, optional members): `describe()` may name `navigation: { script_url, integrity, element }` (an https script with Subresource Integrity and its custom element) and the provider may implement `navigation({ user_id, organization_id?, group_id? })`, answering `{ data, attributes?, fallback: [{ label, url }] }`. Signed-in pages then render the pinned script (`crossorigin="anonymous" defer`) and the element with its attributes, the answer as escaped JSON in a `<script type="application/json">` child and the fallback links in a `<nav>`, above the portal's own navigation; the script's origin joins the `script-src` of `/app` pages only while a valid script is described. Core asks with the page's Organization and the open Site's access group (or the default group), keeps answers a minute per person, Organization and group, and shows only its own navigation on a refusal, failure or invalid answer (asked again after 15 seconds) and after waiting 1.5 seconds (a late answer is kept). Validation: https only (http for loopback while the portal runs on loopback), `sha256`/`sha384`/`sha512` integrity, a valid custom element name, no behaviour attributes or script-scheme values, https or own-origin links. New `GET /app/switch?organization_id=…` selects one of the person's Organizations and opens its dashboard, for such links. Without a provider, or a provider without navigation, nothing changes. Docs: Self-hosting (Shared navigation).
- Optional account creation at the OpenID Connect provider: with `OIDC_SIGNIN_SIGNUP=on` (default off; `on`/`off`/`true`/`false`/`1`/`0`, anything else is an error), account creation on `/login` (**Need an account? Sign up**, `?mode=signup`, the invitation pages' **Create an account**) offers **Create an account with <name>**, the same redirect flow with state, PKCE and nonce plus `prompt=create` (OpenID Connect Prompt Create). New `GET /signup/provider[?next=/app/…]` starts it from a plain link, for example a marketing site's **Get started**; with the switch off it opens account creation on `/login`, and a signed-in person goes to the portal. With password sign-up off, account creation shows only the provider; `AUTH_PASSWORD_SIGNUP` is unchanged. For the OpenID Connect provider, `/api/auth/sign-in/social` and `/api/auth/link-social` now refuse `additionalParams` other than `{ "prompt": "create" }` when signing up (`AUTHORIZATION_PARAMS_NOT_ALLOWED`), so a caller can no longer replace `OIDC_SIGNIN_RESOURCE`; other providers are unchanged.
- The external access provider's `signedIn` answer may name the person's Organizations (contract version 1, optional): `{ stored, organizations?: [{ id, name }] }`. Right after the hand-over Core creates each one that does not exist, with the data of its own Organization creation (name, slug equal to the id, `free` plan, enforced roles, the new-Organization access period, default hosting group) but no members or invitations, marked `created_by_access_provider: true` and `access_provider_id` (the sign-in provider id). It is idempotent and never changes an existing Organization: one Core did not create for the provider is logged as `access_provider_organization_refused` and the sign-in continues. At most 20 per sign-in; ids of 1–128 letters, digits, `_` and `-` (not `analytics-v1`/`analytics-v2`) and names of 1–80 characters without control characters, invalid entries skipped and logged. A storage failure fails the sign-in (`access_provider_unavailable`), and the next one creates what is missing. Only with a provider bound. Docs: Self-hosting (OpenID Connect sign-in, Organizations named at sign-in).
- In the mode `ACCESS_PROVIDER_MODE=link` the Organizations a `signedIn` answer names are not created (logged as `access_provider_organizations_ignored`); the sign-in continues.
- GitHub: a **Check again** limited to the installation named in a return without Typeroll's state (`installation_returned` with `installation_id`, which any link can carry) replaced the accounts the person's sign-in had shown with just that one, or with none when the person did not own it. Later checks without the hint then no longer re-read those accounts. The identity now keeps them; a hinted check only adds an account the person proves they own.
- GitHub: the `setup_url_missing` note said the publisher's App may be missing its Setup URL when that was not the cause. A check after a return to the Setup URL (the hinted check above) no longer adds it, and neither does an account that already had the App, for which GitHub never returns from its settings page. The note now needs an installation on an account the person owns that GitHub created or updated after they started the installation here (`created_at` or `updated_at`). Docs: GitHub connection troubleshooting, customer-owned publishing setup.
- Site transfer: a deployment can sign its site transfer hook events, so what its `SITE_TRANSFER_HOOK` service calls next (Typeroll Cloud's apps) can verify the transfer and both sides itself instead of trusting the binding alone. With the optional portal secret `SITE_TRANSFER_HOOK_SIGNING_KEY` (a private Ed25519 JWK with a `kid`), the event gets `signed_event`: a compact JWS (`alg` `Ed25519`, `typ` `typeroll-site-transfer-hook+jws`, `kid`) whose claims are `iss` (the portal's issuer), `aud` `site_transfer_hook`, `iat`, `exp` (five minutes), `jti`, `transfer_id`, `step` (`hooks`), `from`, `to` and `installations`. It is signed again on every run, so a retry never sends an expired event. A key that is set but unusable fails the `hooks` step (`site_transfer_hook_failed`, retried) without calling the service; Core never falls back to an unsigned event. Without the secret nothing changes. Rotation: the receiver lists several public keys by `kid`. `verifySiteTransferHookEvent` in `lib/site-transfer/hook-signature.ts` verifies one, and refuses decisions outside a `repair`. `/api/version` reports the public half of the key as `site_transfer_hook_signing_key` (`null` without one, `"invalid"` for a key it cannot use; a key whose `x` does not belong to its `d` is unusable), and the release manifest declares `site_transfer_hook_version` 1, the event contract a hook service receives. The self-hosting profile accepts the secret.
- Operator API: new feature `site_transfer_hook_events` with `getSiteTransferHookEvent({ operator, transferId, decisions? })`. For a completed transfer, or one in its `hooks` step, it returns `{ event, signed }`: Core's record of the transfer as the portal sends it to its hook service (the target site's installations and the portal's `issuer`), with the administrator's `decisions` (each `source` or `target`, only for installations of the target site) and, when the deployment signs, `signed_event` signed at that moment with `step` `repair`. Other transfers answer 409 `site_transfer_not_completed`. An operator's repair run uses it so a hook service that requires signed events accepts the event. Docs: Self-hosting (signed hook events, Operator API, settings reference).
- MCP 0.45.201 has handover tools, so an agent can apply a checklist kept in a repository instead of going through an app. `get_site_handover` (read) returns the checklist, start page, structure lock, handed-over date and progress; anyone with access to the site may read it. `set_site_handover` (admin, and builders through design rights, as in the portal's Handover editor) changes only the fields it is given: `checklist` replaces the whole list with each item's `done` flag, `start_page` (null clears) and `lock_structure`, with `action` `save`, `hand_over` (sets `handed_over_at` to now), `reopen` (removes it) or `remove` (deletes the handover). Validation and permissions are Core's: the v1 settings route checks the object with `siteHandoverErrors` (at most 40 items, slug ids, portal-path `href`) and refuses editors and read shares with 403. The tool descriptions ask agents to confirm with the user before locking the structure, handing over or removing.
- Docs: the handover guide and the settings tool reference describe both tools; the REST reference notes that `set_site_handover` sends the whole `handover` object in the settings PATCH.
- Site transfers with an external access provider: a share the Site still had (from before the provider was bound) no longer stops the transfer past the point of no return. Ending the sender's shares after the commit used the guard that refuses Core's own people management, so the run failed with `internal_error` and the Site stayed frozen. The transfer now ends shares without that guard; the API routes still refuse with `access_managed_externally`.
- With an external access provider, declaring or activating a custom domain with `auto_deploy` (the default) needs the `publish` capability as well as `admin`, because it queues a production deploy; without it the call is refused with 403 `capability_required` before anything changes, and `auto_deploy: false` changes the domain without publishing. Publishing a PDF to the media host needs `publish` too. Portal, REST API and MCP; with built-in access `admin` holds `publish`, so nothing changes. Docs: Self-hosting (Capabilities), MCP `add_domain`, `activate_domain` and `publish_media_file`.
- With an external access provider, an Extension installation holds no site capability its granter lacked: granting `submissions:read` or `forms:intake:read` needs `forms`, and `deploy:request` needs `publish`, at installation and when the scopes change later (403 `capability_required`, portal and API). The installation stores the granter's capabilities (`capabilities`) and every request intersects them with what its scopes give. Installations granted before a provider was bound keep what they had. Docs: Self-hosting, Extension manifest.
- The provider's `manage_url` is checked once where its description is read: anything but an `https:` address is dropped, so the Site transfers page no longer links an unchecked address.
- Security: when a verified owner claims an unconfirmed account, its sessions and delegated credentials now end before the earlier logins are removed, so a removal that fails part way (an access provider that cannot forget the person) leaves none of them valid.
- `GET /app/switch` linked from another site (`Sec-Fetch-Site: cross-site`) asks the person to confirm before it selects the Organization, so another site cannot change the selection unnoticed; links from Typeroll itself and the same site switch at once. Docs: Self-hosting (Shared navigation).
- Site handover: a checklist link starting with `/\` (for example `/\evil.example`, which browsers open on another host) is refused by the settings route and the MCP tools, and a stored one shows as text on the start view.

## 0.3.127

- GitHub: Connect GitHub no longer loops when the App is already installed on the account. GitHub's installation page then shows the installation's settings, where **Save** stays disabled until something changes, so GitHub never returned to Typeroll and the card offered **Connect GitHub** again, which opened the same page. While an installation started from the card has not come back (`github_attempt.installation_started_at`), the card now says “Already installed on GitHub? Continue with GitHub to connect it.” with **Continue with GitHub** (the PKCE sign-in, which finds the installations the person owns and connects one or asks which) and a quiet **Install on another account**. The repository access question shows the same quiet link, “Typeroll is already installed on the account? Continue with GitHub”. A page restored with the browser's Back button from GitHub's page no longer stays on “Opening GitHub…”: it reads the current state again. Organization binding, PKCE, account claims, selected installations and the question before switching accounts are unchanged.
- The connected GitHub card no longer shows a lone orange ring under its status line after the return from GitHub. It was the focus ring of the card's empty body, which receives focus so the result is announced; that collapsed body no longer draws one.

## 0.3.126

- Site transfer: owners could propose and accept the transfer of a site with apps of a trusted developer (`TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS`, Typeroll Cloud's private apps) on a deployment where no site transfer hook was in effect (no hook registered, or `SITE_TRANSFER_HOOK` not bound). The apps' own records, which only the hook moves, then stayed behind with the sender, orphaned. The inventory now lists the blocker `site_transfer_hook_required` with the apps (message and `details.apps`), so propose, accept and the operator's `executeSiteTransfer` are refused (`site_transfer_blocked`) before anyone approves, matching Typeroll Cloud's operator check. A run before the point of no return refuses with `site_transfer_hook_required` (not retryable) and moves nothing more until the hook is in effect or the transfer is cancelled; a transfer past the point of no return, including one in the `hooks` step, goes on as before. Sites without such apps, and deployments that trust no app developer, are not affected. A bound-service hook counts as in effect only while its service is bound (`activeSiteTransferHooks`). Docs: Self-hosting (deployment hooks), Transfer a site (answers).

## 0.3.125

- Site transfer: a deployment hook (the `hooks` step, for example Typeroll Cloud's `SITE_TRANSFER_HOOK` service) had no way to say that it needs a person's decision. Every failure was retryable, so such a transfer was retried every two minutes and the decision was only visible as an error text. A hook can now resolve with `{ status: "decision_required", message, decisions: [{ code, message, installation_id?, extension_id?, details? }] }` (in process it may also throw `SiteTransferDecisionRequired`). The run answers 409 `site_transfer_decision_required` (not retryable), the transfer gets `attention.needs_operator: true` at once with `attention.decisions` (each with the hook's name), the needs-operator audit lists them, and the scheduled run is parked: nothing is retried until someone continues the transfer after deciding. The other hooks still run in the same pass. A thrown error stays an ordinary failure: retried every two minutes, and `needs_operator` after 5 failed runs in a row (`SITE_TRANSFER_ATTENTION_ATTEMPTS`), as for other steps; its message now says so.
- Site transfer: `attention.message` and `attention.decisions` keep a hook's full text and decision list; Core shortens nothing in storage, so views shorten for display only. A non-`Error` throw keeps its text. Docs: Self-hosting (deployment hooks), Transfer a site, Organization tools; MCP `continue_site_transfer` description.

## 0.3.124

- Organization invite links open their own page, `/join/organization?invite=…`, like site invites. It says “You are invited to join _organization_”, the role with what it allows, and the invited address when the invite is bound to one, with one **Join organization** button (the existing `POST /api/orgs/invite/join`). Nothing is used up until the person joins. Signed out, it offers **Create an account** and **Sign in** and comes back; signed in with another address than the bound one, it says so and offers **Sign out**; an existing member gets **Open _organization_**. Used, expired, withdrawn and invalid links each get a plain message. People who already work in Typeroll get a quiet **Not now, back to Typeroll** link. The page only describes the link (`describeInvite`: organization name, role, bound address, state) and is served with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
- New invites link to `/join/organization`; links to `/onboarding?invite=…` redirect there, so every link already sent keeps working. `invite_url` from the API and MCP changes accordingly.
- Onboarding no longer shows the organization switcher, which read as if joining meant picking one of your own organizations. Creating an organization and pasting an invite link or code work as before. A person without an active organization (for example, after being removed from it) who still belongs to others gets **Continue in an organization you belong to** with one **Open _organization_** button each.

## 0.3.123

- Site transfer: a deployment that runs the released portal bundle unchanged can now take part in a transfer. When the portal Worker has a `SITE_TRANSFER_HOOK` service binding, the `hooks` step calls its `siteTransferred(event)` as the hook `deployment`, with the transfer event plus `issuer` (the portal's Extension issuer). Without the binding nothing changes. The service follows the hook rules: idempotent, and a throw stops the step (`site_transfer_hook_failed`, retryable). Typeroll Cloud uses it to re-key its private app bindings. Docs: self-hosting, Operator API and deployment hooks.
- Site transfer: the permission of a trusted developer's private app now follows a transferred site (owner decision 2026-12-13). In the `hooks` step, before the deployment hooks, each installed app whose Extension is `private` and whose developer is in `TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS` gets the source site's `allowed_site_ids` entry replaced by the target's (a bare site id within the developer's own Organization, otherwise `org/site`). An Organization-wide grant of the source (`allowed_org_ids`) gives the target only a site entry; no Organization grant is ever added. The write is conditional on the lists read and idempotent; a concurrent change refuses it (`site_transfer_app_grant_conflict`, 503, retryable) and the step retries. When the list already holds 500 entries and the entry would be added, nothing is written and the audit says the developer has to allow the site. Apps of other developers are unchanged. The inventory's `private_app` item says which applies. Docs: Transfer a site, extensions.
- Site transfer: application mail could be sent twice after a transfer. `sendApplicationEmail` and the email queue derive a receipt's id from the Organization, site, installation and idempotency key, and receipts move with their old ids, so the same key in the receiving Organization found no receipt and sent the message again. Receipt lookups (`POST` and `GET /delivery/email`, the queue's interrupted-send and reconcile checks) now also try the ids derived from the site's earlier identities (`transferred_from`), as suppressions already did: a repeated key returns the earlier receipt and sends nothing, a key reused with another message is still refused, and a new key sends as before. Docs: Transfer a site, Extensions backend.

## 0.3.122

- Hosting migration (`zone_moves`): `create_zone` turned Cloudflare's refusals into a bare 502 ("Cloudflare request failed (HTTP 429)") and recorded nothing. Found in a staging qualification of 0.3.121, where the target account had 4 zones pending activation. Cloudflare's code 1118 (too many zones waiting for activation) is now `target_zone_limit` (409) with the pending zones the connection can see (`details.pending_zones`) and the next step: activate or remove pending zones, or add the zone yourself. Any other 429 is `zone_create_rate_limited` (503, retryable) with Cloudflare's Retry-After as `details.retry_after_seconds` and a `Retry-After` header (Cloudflare errors now carry Retry-After like GitHub's). Code 1061 (the zone exists but the connection cannot see it) is `target_zone_not_visible`. Every refusal is recorded on the migration (`zone.create_refusal`, a history entry) and shown in `next_step`.
- Hosting migration (`zone_moves`): a zone already pending in the target account, also one added outside Typeroll, is adopted as before and never deleted; its records are now part of `review_dns`. Records identical to the plan are kept, records the plan does not have are listed under `manual` ("already in the new zone": they stay and go live with the zone, so the owner acknowledges them), and clashing records are named in the plan's warnings and make `apply_dns` refuse (`target_zone_records_conflict`). A change to those records after the review makes `apply_dns` refuse with `dns_revision_conflict`. A CNAME at the zone apex no longer counts as clashing with TXT or MX records there (Cloudflare flattens it).
- Hosting migration (`zone_moves`): a domain registered with Cloudflare Registrar was told to "change the nameservers at the registrar". `check` now reads the registration (`zone.registrar`), warns `cloudflare_registrar_move` with the real steps (start the move to the target account in the current account, accept it in the target account within 5 days, a 30-day transfer lock follows, call `expect_activation` after accepting), blocks with `registrar_move_ineligible` when Cloudflare names a reason it cannot move, and warns `registrar_unverified` when the registration cannot be read. DNSSEC: leave it off in the current zone; once the migration has committed, `next_step` says it can be enabled in the new zone. `check_activation` compares the registration's nameservers (target account, else current) with the new zone's and explains the result in `activation.last.registrar`; activation itself is still decided by the zone and public DNS.
- Build engine: a GitHub build engine whose generated runner repository (`typeroll-github-builder-…`) or `.github/workflows/build.yml` was deleted on GitHub kept reporting `ready`, and `check_organization_build_access` failed with HTTP 502 ("GitHub request failed (HTTP 404)"). Found in the same qualification; only `setup` recovered it. Check, the status read (`read_organization_build_engine`, checking GitHub at most once a minute), new publications and build dispatch now report `setup_required` with `runner_repo_missing` or `runner_workflow_missing`, naming the fix: run `setup_organization_build_engine` with `provider: "github"` (**Finish build setup** in Publishing → Builds), which recreates the runner and verifies it. A GitHub 404 from engine check or setup is never reported as HTTP 502; a missing App installation is a 409 `github_resource_missing`.
- Media: when the organization's media transfer Worker had been deleted in Cloudflare, finalize, imports and migration copies failed with `media_transfer_unavailable` (HTTP 404) until someone ran `prepare_transfer` with `recheck: true`. Found in the same qualification. Typeroll now recreates the Worker once and continues; `prepare_transfer` without `recheck` also detects a deleted Worker. When it cannot be recreated, the request answers `media_transfer_worker_missing` with `details.action` naming `POST /api/v1/publishing/media-migration {"action":"prepare_transfer","recheck":true}` (MCP `retry_organization_media_migration` with `prepare_transfer: true`).
- Media: a failed finalize left an orphan media record in the library. An upload that was never finalized is no longer listed in media lists, the picker or the library, but finalize can still be retried on the same `media_id` until a day after its upload URL expired. After that the next upload on the Site removes the record and its uploaded object, and media migration no longer waits for it.
- Docs: "Move a site to another hosting account" (creating the zone, Cloudflare Registrar domains), Customer publishing (a deleted GitHub runner, the media transfer Worker), Media and Organization tool pages. MCP: `guide_site_hosting_migration`, build engine and media tool descriptions.

## 0.3.121

- Domain release: `release_publishing_domain` could never release a domain whose DNS records were gone. It required another host to answer, and a host that does not resolve answers nobody, so the check stayed `domain_release_inconclusive` ("Destination host could not be resolved"). Found in a staging qualification of 0.3.120, after a hosting migration's cleanup deleted the last record of the zone. A host that gives no HTTP answer at all now counts as not serving the site when DNS proves it resolves to nothing: Cloudflare DNS and Google Public DNS (DNS over HTTPS) both answer NXDOMAIN or no address for A and AAAA, or the host's Cloudflare zone (read through the organization's or a Hosting Group's connection, active) has no A, AAAA or CNAME record for it, no wildcard above it and no delegation, and one of those resolvers agrees. A lookup that fails, times out, answers SERVFAIL or another DNS status, or any source that still sees an address or record, keeps it inconclusive. The evidence lists each source's answer under `dns`; such an observation reports `release_status: "unserved"`. The same applies to custom redirect and previous addresses, and to the check a site transfer runs on a snapshot.
- Domain release: a previous address that a hosting migration retired (`retired_previous_hosts`) was still listed under `held_hosts` and `would_release`, because an older publication's hosts in `media_aliases` still named it. Retired addresses are no longer held by the site (they are left out of its host set for conflicts and claims too); a release also drops any claim or runtime origin they left behind. Docs: Custom domains (Release a domain the site no longer serves), MCP tool description.

## 0.3.120

- Hosting migration: the first publication after a `dns_switch` migration went live built and served on the website host, but then waited in `verifying previous website addresses` (`previous_host_unprotected`) until it timed out. Found in a staging qualification of 0.3.119. A migration moves only the website host: the site's previous addresses (its old generated address, older custom hosts) stay custom domains of the old project and keep serving the copied publication, with its noindex header when the connection lacks Single Redirect. The check accepted a noindex only from the current publication, which an address on the old project can never serve.
- Previous addresses now stay with the old project until cleanup, with the protection they had before the move. Publications, the domain guide, Publishing and `check_site_indexing` accept the noindex of the publication that a committed migration's old project serves (`previous_hosts[].retained_by`), until cleanup removed that project; after `finish` the kept project's protection keeps counting, after a rollback it does not. The 301 is a rule in the address's zone, so each publication after the switch still tries it: ownership is checked against the old project that holds the address (its active Pages domain and its CNAME), not only the current one. Moving the addresses to the new project was rejected: it would change unreviewed DNS and leave them unanswered until Cloudflare validates them again, for no gain over a 301.
- `check` (and so `start`) warns before approval: `previous_hosts_stay_on_old_project` names each previous address and its protection, and `previous_host_<issue>` (for example `previous_host_redirect_permission_missing`) names addresses without a 301, why, and the remedy. The migration records them in `previous_hosts`, and the `approve` and `live` next steps say they stay on the old project until cleanup.
- `cleanup`, after deleting the old project, checks every previous address for up to about ten minutes: a redirected one keeps its 301, one that no longer answers (no DNS answer or an error status) is retired (`retired_previous_hosts` in the domain settings) and never checked again, one that still serves pages is listed under `leftovers`. The migration records `source_removed_at`.
- Publications no longer hold the live site's bookkeeping hostage to a previous address. A publication at an address that was already live waits up to ten minutes for a previous address to show its 301 or a valid noindex, then finishes with the phase `previous address unprotected` and names it; the domain settings list it as pending with `repair_previous_host_redirects`. A traffic switch still waits.
- A failed publication never says "The live site is unchanged" when its website host serves it: the failure observes what the website serves and then says that the website already serves this publication and that verification can be retried. `continuation_budget_exceeded` no longer claims anything about the live site by itself, and verification can be retried after it when the website serves the publication.
- Recovery: a publication that stopped while checking previous addresses (`publication_observation_timeout` or `continuation_budget_exceeded`) although its website served it resumes its verification once, without a build, when its status or the site's hosting migration is read. A publication still waiting there finishes on its next check.
- Site transfer: a site with a hosting migration record (`hosting_migrations`) could not be transferred (`unknown_collection`), because the transfer registry did not know that collection. Its records now stay with the source, like domain cutovers; a transfer still waits while a migration is open.
- Docs: "Move a site to another hosting account" has a **Previous addresses** section and the new warnings; Domains describes the bounded wait. MCP: `guide_site_hosting_migration` describes the warnings and the cleanup check.

## 0.3.119

- Hosting migration: a `dns_switch` migration stopped after approval. `approve` switched the record and moved to `validating`, but no scheduled run was created for that state (the copy's run had ended at `ready`), so the proof never ran and the 15-minute deadline passed without a commit or a restore. Found in a staging qualification of 0.3.118; the unit tests hid it because they called the runner directly. The same gap affected `expect_activation` and `check_activation` (the activation checks and the switch after activation of a `zone_moves` migration) and `cleanup` (it stopped after detaching the domain from the old project).
- Every action, and every status read (`check`, `GET`), now makes sure a migration in a state that Typeroll advances by itself (`copying`, `preparing`, `switching`, `validating`, `cleaning`, and `armed` after `expect_activation`) has a pending run, scheduled through the migration's own scheduled work. A migration that lost its run, including one stopped by 0.3.118, resumes on its next status read. A pending run is never postponed by reads, and nothing is scheduled while the migration waits for the owner. No sweep over migrations or websites was added. New response field `next_run_at`: when Typeroll next advances the migration, or `null`.
- `dns_switch`: only a proof within the approved validation window commits. After the deadline Typeroll restores the previous record even if the new project serves by then, returns to `ready` with `validation_timeout` (the message says when the new project served too late), removes the host from the new project, and checks once that the old project's custom domain is active, retrying its validation if not. The restore puts back only what the switch changed (type, content, proxy status, TTL and the switch's own DNS comment), so tags, settings and comments the owner wrote during the window stay, and approving again is no longer refused with `dns_revision_conflict` because of the switch's comment. Reviews now keep the record's comment, tags and settings; for a migration reviewed by 0.3.118 the reviewed fingerprint decides whether the comment is cleared. No automatic restore happens once a commit has started (it is finished instead, also after the deadline) or when the live publication is no longer the copied one (`attention`).
- Hosting migration: a switch whose record change reached Cloudflare but whose run stopped before recording it is now recognized as switched on the next run, instead of being refused as a changed record, which detached the host from the new project while DNS pointed there and reported that nothing had changed. A refused switch reports "nothing changed" only when the record demonstrably does not point at the new project; otherwise it stops in `attention` and `retry` restores. A re-review never adopts a record that already points at the new project (`website_record_points_at_target`). A commit that stopped part-way is finished idempotently, and `rollback` also undoes it. A status read or action during the delivery of the previous run replaces that run instead of trusting it, so it cannot be lost.
- Hosting migration: after a `dns_switch` was refused with `dns_revision_conflict` (the website record changed after review), the message said to retry, but `retry` was refused in `ready`, so only cancelling and starting over helped. `retry` now reviews the record again (`preparing`, then `ready` with the new review), `next_action` is `retry` in that case, and the switch needs a new `approve`.
- Hosting migration: `cancel` never removes, or detaches the host from, a target project that is in use. In every state where cancel is allowed it is refused with `target_project_in_use` (and what uses it) while the website's live DNS record points at that project, or the site's `last_publication` or Hosting Group refers to it, and with `target_project_unverified` when the record cannot be read; nothing is removed, and the next step is `rollback` or pointing the record back. A zone move whose public nameservers cannot be read is refused with `nameservers_unreadable` instead of being cancelled.
- Tests: the hosting migration tests deliver only runs that were actually scheduled, through the scheduled-work executor, and cover each transition, recovery of a stopped migration (also past its deadline) and the restore.

## 0.3.118

- Hosting migration: a published site moves to another Hosting Group and its Cloudflare account without being rebuilt. The exact output of the live publication is read from its immutable deployment URL, checked file by file against the publication receipt (SHA-256 and size; the not-found page through a missing route), uploaded to a new Pages project in the target account and deployed with the same manifest and control files; the new deployment must pass the live publication's own static checks. When the build artifact is gone (kept 7 days) the check answers `artifact_unavailable`: review `get_publication_impact`, publish once with current Core and migrate within 7 days. Nothing is re-rendered silently. Media stays in the organization's storage.
- Two modes. Nothing is registered on the new project before approval. `dns_switch` keeps the zone: before approval only the website host's one record is reviewed; after approval with `confirm_live_domains` and `accept_validation_window` the host is registered on the new project and exactly that record is switched (refused if it changed since); without proof within 5 to 45 minutes (default 15) the previous record is restored and the host removed from the new project. `zone_moves` (needed for an apex in another account) creates the zone pending in the target account and shows every record it will copy with its proxy status (`review_dns`) plus everything that does not move: read-only records of other products, rules that are not Typeroll's, page rules, Workers routes, Email Routing, SSL/TLS mode, HSTS, Always Use HTTPS, minimum TLS version and anything unreadable. `apply_dns` copies exactly the reviewed plan (`plan_digest`, `acknowledge_manual_items`; a changed source zone is refused). DNSSEC on, a DS record at the registrar or an unreadable DNSSEC state blocks the zone move. At approval the Pages domain is registered and Typeroll's own rules are copied; a step Cloudflare refuses on the pending zone is listed under `after_activation`, and approval then needs `accept_activation_gap`. The owner changes the nameservers and signals `expect_activation`, which checks after 2, 10 and 30 minutes and then hourly for a day; `check_activation` checks once at any time. There is no recurring monitor.
- The site's Hosting Group, its `hosting_project` and the main publication move only after the new account is proven to serve: active Pages domain, DNS to the new project and the same publication answering. Until `cleanup` a `rollback` restores the journaled publication, group and DNS record (after a zone move, once the nameservers point back). `cleanup` proves again, detaches the domain from the old project, proves once more and only then removes the old project (when Typeroll created it for this site) and the stored receipt copy (batch delete); a failed proof attaches the domain again and removes nothing, and a failed re-attach stops in `attention` with what to attach by hand. Proofs after the switch follow the site's current publication. `finish` ends a moved migration without cleanup and keeps the old project as a leftover. A rollback after the switch holds the publishing target's lease and is refused while a publication runs. Provider outages are retried with backoff a bounded number of times, deployment waits are capped, and both end in `failed` or `attention`; `cancel` deletes the new project only if the migration created it. Leftovers are reported, including the old Web Analytics site, which keeps receiving visits from the copied pages until the next publication and is never deleted.
- An open migration holds domain changes in every write path (settings, prepare, cutover approval and rollback, validation retry, release, previous-host repair) and site deletion (`hosting_migration_in_progress`, deletion blocker of the same name). Publishing waits until the new account serves and again during cleanup, both at enqueue and when a queued job runs. `start` sets its marker and then re-checks publications and domain settings, and the site marker is brought up to date on every read. `set_site_hosting_group` on a published site answers `hosting_migration_required` with `next_tool: guide_site_hosting_migration`. Sites still on their originally migrated Pages project and sites with Bulk Redirects are refused for now.
- REST `GET`/`POST /api/v1/sites/{siteId}/publishing/hosting-migration`, MCP tool `guide_site_hosting_migration` (site admin) and a guided card in Site settings › Publishing › Hosting Group in the style of the publishing cards: one sentence about the next step (or the chosen target's first problem), one button, rollback, finish and cancel under **Other options** and the API step, codes, DNS plan, proofs and leftovers under a collapsed **Details**. Docs: "Move a site to another hosting account".
- Site transfers and hosting migrations exclude each other: a transfer cannot be proposed or accepted while a hosting migration of the site is open (inventory blocker `hosting_migration_in_progress`), and an accepted transfer does not freeze the site meanwhile (it waits unfrozen and continues by itself once the migration is completed or cancelled; the freeze's compare-and-set also requires no open migration). A migration does not start while a transfer freezes the site.

## 0.3.117

- GitHub App installations with **Only select repositories** are supported. Before, Core refused them with `repository_selection_limited` (“Typeroll needs access to all repositories”, **Allow all repositories**). GitHub adds every repository the App creates to the selection, so site repositories and build engine runner repositories need no step from the person (verified on 2026-12-12 against a selected installation: creation with an installation token, the new repository in `GET /installation/repositories`, contents writes with the token minted before and after it, a token scoped to it, and deletion). Connection, re-check, account selection and the publishing paths accept `repository_selection: "selected"`; `assertInstallation` still refuses anything else.
- Existing repositories Typeroll relies on must be selected. For a selected installation on the account the organization already publishes with, connecting, saving a choice and **Check again** list the installation's repositories (paginated) and compare them with the repository of each customer-publishing site that has published, a generated repository a site transfer still has to delete, and the runner repository of a Cloudflare or GitHub build engine. Missing ones give the new blocker `repository_not_selected` with `repositories` (their names), one sentence such as “Select typeroll-shop for Typeroll on GitHub.” and **Select on GitHub** (the installation's settings). A connected organization shows it as needs attention. Another account is not asked for the previous account's repositories.
- A publication or build setup that finds its repository name taken by a repository the installation cannot reach (GitHub hides it and refuses to create another) stops with `repository_not_selected` naming it, instead of a GitHub validation error. A repository Typeroll has just created is read again through 404 and 403 answers for a few seconds; a publication records when it created it (`repository_created_at`) and waits for it for up to 5 minutes, without creating it again, like `deployment_recorded_at`. Build setup answers `github_repository_pending` in that case. Site transfer cleanup no longer reports a repository outside the selection as already deleted: it stays `remaining` with what to do, and is retried.
- **Connect GitHub** and **Change** first ask one question: how should Typeroll reach your repositories? **Create a placeholder repository** (recommended; GitHub needs at least one selected repository) opens GitHub's new-repository page with the name `typeroll`, **Private** and a description filled in (documented URL query parameters; the person chooses the owner, since the account is not known before the installation), then **Install Typeroll** with “select only typeroll”. **Choose existing repositories** and **All repositories** each show their instruction, then **Continue to GitHub**. The choice is guidance only: the selection made on GitHub is what counts. Typeroll cannot create the placeholder itself, because no token reaches an account before the App is installed there.
- API changes: `repository_selection_limited` is removed from the GitHub blocker codes; nothing returns it any more. New: the blocker `repository_not_selected` with `repositories`, and `diagnosis.repository_access` (in `GET /api/v1/publishing/github-diagnosis`, the 409 of `POST /api/v1/publishing/connections/github`, the portal and MCP `diagnose_organization_github_connection`): the three access modes `placeholder`, `existing` and `all`, each with `label`, `summary`, `instruction` and, for the placeholder, `create_url` and `create_instruction`. Publications and build setup can stop with `repository_not_selected`, and build setup with `github_repository_pending`.
- Docs: GitHub troubleshooting has a **Repository access** section and `repository_not_selected`; customer publishing says that Only select repositories is supported.

## 0.3.116

- Security: a GitHub account could be connected to a Typeroll organization the person never chose. Incident: a person started **Connect GitHub** in one organization and installed the App on GitHub; GitHub returned without Typeroll's state (or after the Typeroll session had ended), the person landed in their default organization, and the card's **Continue on GitHub** connected the installation there without asking, because a sign-in that finds one usable account saves it. Now a GitHub flow completes only in the organization where it started: sign-in and installation records, account choices and pending installations carry that organization (`org_id`) and match nothing elsewhere; records without it from before this release match nothing (start again).
- A return from GitHub with valid state while another organization is active continues in the organization where the flow started and makes it active again, like the organization switcher, when the person is still an owner or admin there; otherwise it ends with `state_expired` and nothing is saved anywhere.
- Signed out of Typeroll while on GitHub: after signing in, the person comes back to the callback (now the one API path `next` accepts) with the browser binding kept, so an installation continues in the organization where it started. GitHub's OAuth code is never carried through the Typeroll sign-in, so a sign-in cannot continue: it is closed (single use) and the starting organization's card says `session_expired` with **Try again**. Previously the person landed on the default organization's card.
- A return without Typeroll's state (installed on GitHub directly) never connects by itself. The card asks one question naming both sides, such as “Connect Pulsello to Autopilot Sverige AB?”, with **Connect** and **Choose another organization**, which lists the person's other organizations where they are an owner or admin and asks there. The sign-in behind **Continue on GitHub** (`chosen_installation_id`) proves who the person is and offers the account as a choice (`?github=choose`) instead of connecting it. Every account choice in the card now names the organization it connects to; `GET /api/orgs/publishing` returns `github_organization` for that. PKCE, single-use state, ownership proof, claims and the rule that an installation id alone never reveals an account are unchanged.

## 0.3.115

- GitHub: when every GitHub account the person owns with the App already publishes for another Typeroll organization, the card no longer says “This account cannot be connected yet”. There is nothing to fix on those accounts, so it says “Choose the GitHub account that stores your sites.” with one **Connect GitHub** button, which opens GitHub's installation page to install the App on the account for this organization. `no_installation` keeps its code; its action label is now **Connect GitHub** in this case. An owned account with something to fix (suspended, limited repository access, missing permissions) still gets the fix first.

## 0.3.114

- A publication no longer fails when Cloudflare does not find a deployment it has just created. Right after finalizing a direct upload, Cloudflare Pages can answer 404 (code 8000009) when the new deployment is read; the job then failed although the deployment went live, so the live site changed while the job said it had not. The publication now records when it saved the deployment id (`deployment_recorded_at`) and waits for up to 5 minutes for the deployment to become readable, without finalizing again (which could create a second deployment). After that, or for a job saved before this release, it fails with `deployment_not_found` and says so. The build status no longer fails on such a read either: it shows no deployment yet.

## 0.3.113

- Security: a GitHub account connected before account claims existed could be offered to, and connected by, another Typeroll organization. Every organization's saved GitHub connection, connected or disconnected, now holds its account, and such an account is refused elsewhere with `claimed_by_other_organization` and never offered. A backfill gives each connection saved before claims a claim, in bounded steps that resume where they stopped (state in `publishing_account_claims/_github_connections_backfill_v1`), under a lease so one request at a time advances it; the scheduled five-minute sweep and requests that meet an unclaimed account both advance it. Until it is complete, an account another organization saved is held by it, claimed accounts work as before, and an account nobody holds yet gets the new retryable code `account_check_pending` instead of a guess. An existing claim is never replaced. When several organizations saved the same account, a connected one keeps it, then the earliest known first connection (`first_connected_at`, now kept on the GitHub connection; older connections only know their latest `connected_at`), then the lower organization id. Accounts that more than one organization holds are recorded, with the current claim holder, in `publishing_account_claim_conflicts/github-<account id>`, readable (and listable) through the operator API, as are `publishing_account_claims/*`; nothing is moved automatically.
- The GitHub card says one thing and offers one button. Not connected: one line and **Connect GitHub**. Connected: the card's status line reads **Connected to _account_ ✓** with a quiet **Change** link, and the body does not repeat it; **Disconnect GitHub** moved to a **…** menu and asks for confirmation, saying what stops working. A problem is one plain sentence about the account the person chose, with the one button that fixes it (usually **Choose another account**); the code and technical text are under a collapsed **Details**. Removed: the numbered steps, **Who acts**, the **Back from GitHub?** hint and **Check again** (the card checks by itself on return and when its tab regains focus). Back from GitHub without Typeroll's state and without a recent sign-in, the one button is **Continue on GitHub**, bound to the installation the person chose.
- Changing the GitHub account no longer needs a disconnect. After **Connect GitHub** or **Change** (`POST /api/orgs/publishing/github` with `{ "action": "install", "intent": "connect" | "change" }`; the intent is kept through GitHub's installation page and sign-in), Typeroll switches without a question while nothing uses the current account. Something uses it when a customer-publishing site has a repository or a deployment, a transfer or a deletion is working on such a site, a site that left in a transfer still has its generated repository there to delete, or the GitHub build engine runs in its installation. Then the card asks one question, such as “Switch to moveria-ab? 3 sites keep their repositories in Pulsello.”, with **Switch** and **Keep Pulsello**. Every other start (**Try again**, **Reconnect**, **Continue on GitHub**, a recheck, an API call without `intent`) asks by name even when nothing uses the account: “Use moveria-ab instead of Pulsello?” with **Use moveria-ab**. **Continue on GitHub** names the account when the page already showed it. **Keep** sends `{ "action": "dismiss_choice" }`, which ends that choice. `locked_to_account` now carries `dependent_sites` and, when the build engine runs in the previous account, `build_engine: true`; `github_choices[].account_change` carries `dependent_sites`.
- Diagnosis `message`s are one plain sentence; the previous explanation moved to a new optional `detail`. Codes, `who` and outcomes are unchanged for the API and MCP, except the new `account_check_pending` (outcome `retryable_error`). Some actions changed, so clients that act on `action.kind` should check: `not_org_owner` and `claimed_by_other_organization` now return `install` (**Choose another account**) instead of `link`; `install_request_pending` returns `install` instead of `retry`; the flow errors `oauth_cancelled`, `state_expired`, `session_expired` and `wrong_browser` return `install` (**Try again**) instead of `sign_in`; `expiring_tokens_disabled` returns `install` instead of `contact_publisher`; and on a connected organization, `locked_to_account` now offers `confirm_account_change`. PKCE, single-use state, ownership verification and claims work as before.
- The Cloudflare card follows the same rules: one sentence, one button, technical reasons under **Details**, no steps or **Who acts**, and it checks again by itself when its tab regains focus after an administrator fixed access. **Reconnect Cloudflare** and **Disconnect Cloudflare** are in its **…** menu (Hosting Group cards: **Renew Cloudflare authorization** and **Disconnect Cloudflare**). Connected, its status line reads **Connected to _account_ ✓** and the body does not repeat it; other statuses are single words, such as **Not connected**. Its security behaviour is unchanged.

## 0.3.112

- Site transfers no longer refuse a site that has media import or storage-copy records (`media_transfers`) with `unknown_collection`; those records stay with the sender and are removed with it.

## 0.3.111

- Site transfers: a site moves from one Organization to another when both agree. An owner of the Organization that owns it proposes the transfer against an inventory of what moves, stays with the sender, is revoked and must be connected again, and chooses whether existing form submissions follow the site or are exported for the sender and then deleted. An owner or administrator of the receiving Organization accepts the same inventory, confirmed by its digest; nothing moves before that. A proposal expires after 14 days, the receiver declines it, and either side cancels it, also while it moves until access is revoked after the verification: the receiver's copy is then removed, the site unfrozen with the sender and the form posts held meanwhile delivered there (202 `cancelling`, then `cancelled`); later, cancelling answers `site_transfer_committed`. A changed site (people, keys, shares, apps, domain or the lists) refuses the acceptance (`site_transfer_inventory_changed`); an id the receiver has or had needs a new one (`site_id_taken`, with a suggestion).
- Content, versions, media, forms, apps and their settings, site members with their roles and a hosted site's hosting move; every file a media or font record names in the sender's own R2 storage (also outside the site's prefix) is copied into the receiver's, which must be connected first, and the sender's connection must read every bucket the records name (`source_media_storage_unavailable` otherwise). Site API keys, shares, preview and upload links and the site's DNS management are revoked, only after the verification passed. Pending site invites are sent again by the person who accepts. Publishing connections stay with the sender, and what serves its published site (deployment, custom domain, Git repository) stays until the receiver serves the site: the old address keeps serving meanwhile, and its form, analytics and app tokens are forwarded to the moved site while the sender's deployment serves it, and until the later of 30 days after the receiver's first production publication and 7 days after that deployment was released. Its Bulk Redirect entries and domain host claims stay the sender's through the forwarding hold until that is released. Bounce and complaint suppressions recorded before the move keep applying.
- A transfer is backup, copy, verification, then removal from the sender. Before anything moves, a complete backup of the frozen site is taken (every document: all versions and revisions, settings, forms, submissions, members and invites, apps, audit trails, the site document; and every media and font file under the site's storage prefixes and every file a record names elsewhere, byte for byte) in the sender's own storage, else the platform's private storage, else the datastore. Every part is read back (size, sha256, CRC-32) and the backup must hold as many documents as the site and every listed file; otherwise the transfer stops with `site_transfer_backup_failed` and nothing has moved. A bucket the records name that the sender's connection cannot read stops it with `backup_media_storage_unavailable`; a file a record names that the bucket lacks is listed as `missing_in_source`. Counts come from the recorded parts, so an interrupted part is not counted twice. The sender's owners and administrators download a verified backup (one zip or part by part; a failed one is refused) until 30 days after the transfer completed or was cancelled; then it is deleted automatically. When the submissions follow the site, those in the backup are for the sender's owners only (`site_transfer_backup_owner_only`, listed as `withheld` for administrators), as the inventory says. The receiver sees its summary.
- After the copy, the receiver's copy is verified against the sender's: every document per collection (allowing for the transfer's own rewrites), every media and font record pointing at the receiver's storage with every file it names present there (HEAD), each copied file's sha256 (taken while it was sent) equal to the backup's, the submissions as chosen (with an export: every submission the sender holds, as it is now, is in the export; one written or changed after the export was taken is added to it as a later part before the verification and again before the removal, audited as `reconciled`; an expired or deleted one is not waited for), the site members, and that form tokens in pages the sender still serves reach the receiver. The report is kept on the transfer. A failure stops before anything is removed from the sender (`site_transfer_verification_failed`); continuing copies again (a file found missing or different is sent again) and verifies again. The sender's documents are deleted only after a passed verification, and each is compared again first: one written after the verification is copied to the still frozen receiver and compared again before it is deleted (audited as `reconciled`); only one that still differs stops the removal (`source_changed_after_verification`).
- Removal from the sender: right after the verification its documents, indexes and DNS binding, and the original files in its own R2 storage; once the receiver serves the site (published, and serving every custom host the sender served for it — domain, alias, redirect and media hosts, listed as `served_hosts` — or the sender confirmed they moved elsewhere, which is checked live and refused while any still reaches the sender's deployment), the public copies of the files with a cache purge, the Cloudflare Pages project Typeroll created for the site with its generated addresses and DNS records, the generated Git repository, the site's domain claims and Bulk Redirect entries. Typeroll removes only what it can prove it created for the site, and never touches the platform's shared buckets. A media sweep counts only when a final listing is empty; a refused or held one stays pending. After the removal, anything still under the sender's site path is reported as remaining. Anything it cannot remove is reported as remaining with what to do and retried every six hours (scheduled work `site_transfer_upkeep`) and whenever either side continues the transfer; the transfer reports `clean` only when nothing is left. Forwarding ends at the later of 30 days after the receiver first publishes and 7 days after the sender's deployment was released (never while it still serves the site, and never before the release is recorded on the forwarding record, which the upkeep writes again if it failed), leaving the id reserved without data. The inventory lists `backup` and `removed_from_source`, and both are covered by its digest.
- While it moves the site is frozen (no edits or publications; it cannot be archived, deleted or promoted; scheduled publications, app email queues, upload links and media work on the site wait), and the move waits for a publication that is queued, running or holds the site's publishing target, and for a media migration, preparation or import of the site, and for a form post that started storing before the freeze (`form_post_in_progress`; each post opens a short-lived write fence beneath the site in one transaction with a check that the site is not frozen, so a post either is waited for or is held). A site whose publication waits for the approval of a domain change cannot be proposed or accepted, and is not frozen (`domain_cutover_pending`): the approval is a write a frozen site refuses. A publication that reaches that approval while the move waits for it at the drain unfreezes the site again before anything moved, and form posts held meanwhile are delivered to it at once; the transfer continues by itself once the approval is settled. Before the commit, the backup, copy, verification and revocation run only while the transfer still freezes the site (otherwise `site_transfer_not_frozen`: cancel, nothing moved). The Turnstile enforcement a post records and first-party analytics events are written under the same fence; a fence that cannot be opened answers 503 with `Retry-After` (`form_write_busy`, the form shows its try-again message). Expired submissions are not purged while the site is frozen. Webhook retries and abandoned-partial actions of submissions that follow the site are scheduled again for the receiver's copy and wait until the move finished. Public form posts are checked and held by the transfer, then delivered once to the site where it is after the move (or back to the sender on cancel); a post the form refuses then is kept as failed and not retried. Posts still held when a cancelled transfer was rolled back (also without a backup) are delivered by its upkeep, which comes back every five minutes until none is left. It runs in bounded, recorded steps that continue where they stopped, one run at a time, and Typeroll continues it by itself (scheduled work `site_transfer_run`); continuing only runs the next part sooner. Runs that fail in a row are counted on the transfer (`attention`), also runs that stop on an unexpected error and runs that make no progress; past the point of no return, five in a row, or one a retry cannot fix, mark it `needs_operator` (audited once, logged, and filterable in the operator API) while Typeroll keeps retrying. Form posts held for a site that no longer exists stop the upkeep from coming back for them and mark the transfer `needs_operator` (`held_posts_undeliverable`); they stay with the transfer. The sender's id stays reserved in its Organization. Deleting a site ends a transfer of it that was still waiting for the receiver. Both Organizations keep the transfer's history for two years.
- Portal: **Transfer this site** under Site settings › Advanced (owners) and **Account › Site transfers** (owners and administrators), with the backup, the verification report and what was removed from the sender (or remains, with what to do), the backup and the export of deleted submissions to download, and **The domain moved** for the sender. The receiving Organization's owners and administrators are emailed.
- REST API: `GET`/`POST /api/v1/sites/{siteId}/transfer`, `GET /api/v1/organization/site-transfers`, `GET …/site-transfers/{id}`, `POST …/site-transfers/{id}/accept|decline|cancel|continue|confirm_domain_moved`, `GET …/site-transfers/{id}/backup` (manifest, `?part=`, `?format=zip`) and `GET …/site-transfers/{id}/submissions-export`. They need a personal connection; organization and site API keys are refused.
- MCP: `get_site_transfer_inventory`, `create_site_transfer`, `list_site_transfers`, `get_site_transfer`, `accept_site_transfer`, `continue_site_transfer`, `decline_site_transfer`, `cancel_site_transfer`, `get_site_transfer_backup` and `confirm_site_transfer_domain_moved`.
- Operator API (feature `site_transfers`): platform administrators list (also only those that need an operator, `needsOperator`), read and cancel transfers, continue one, confirm that a sender's custom domain moved, propose one on the sender's behalf, and execute a pending transfer on recorded evidence (both parties' approval outside Typeroll, or an authority's decision) with a reason, recorded in both Organizations' history; executing is refused when the site changed since the proposal. A deployment can register a hook (`registerSiteTransferHook`) to re-key its own records when a site moves.
- Self-hosted installations: the self-hosting guide describes what transfers need there (a store that lists a site's documents, account mail, `FORMS_HMAC_SECRET`, media storage on both sides, where the backup is kept, the scheduled continuation and upkeep and the sender connections its removal uses), the operator methods and the hook. The client sites guide no longer says that sites cannot change Organization.

## 0.3.110

- Connect GitHub connects the account the person chooses on GitHub. **Connect GitHub** opens the publisher App's installation page; the setup return with `installation_id` starts a PKCE sign-in bound to that one installation (without GitHub's account picker, since the person just installed as that account), which proves the person owns or administers the account and connects it immediately. Other installations of the App are not evaluated or shown. Without an attempt, `primary_action` is now `{ kind: "install", label: "Connect GitHub" }` in the portal, the API and MCP.
- A setup return without Typeroll's state (installed or saved from GitHub directly) passes `installation_id` on to the card as a hint: **Check again** looks only at that installation and explains it only once the person's proven GitHub identity owns its account; otherwise the answer is the same whether or not it exists. Without a sign-in within the hour, the card's sign-in is bound to that installation (`chosen_installation_id`). Nothing is connected without the person's confirmation.
- When nothing can be connected, the diagnosis always has the top-level `no_installation` reason with the person's own next step (install, or **Choose another account**). Before, an account the person owned but that another Typeroll organization used left no way forward, and another owner's organization (`not_org_owner`) became the next step. A fix for an account the person owns still ranks first. The reason never names an account.
- `claimed_by_other_organization` names the Typeroll organization that uses the account when the person is a member of it, and says that a disconnect there does not free the account. `other_users_personal_account` now offers **Choose another account** (`install`); `switch_account` is no longer returned.
- The GitHub card no longer shows **Use a different GitHub account** (Typeroll cannot change the account a browser is signed in to on GitHub, so it re-used the same account and appeared to do nothing) or the **Installed the App on another organization?** form. Every remaining button is covered in Chromium, Firefox and WebKit at phone size.

## 0.3.109

- Storage cleanup deletes in batches: objects are removed with S3 `DeleteObjects`, up to 1000 keys per request, instead of one request per file. Media deletion, public copies, `purge_site_media`, font files and package chunks use it. Per-key errors are kept as failures with their S3 code; a store without `DeleteObjects` (HTTP 501 `NotImplemented` or 405, some S3-compatible stores used for self-hosting) falls back to single deletes.
- `purge_site_media` handles 50 records per call (was 20): a call's objects go in one batch per bucket and the cache is purged once per media host by the site's prefix (falling back to file purges), so a full call stays well inside a Worker's subrequest budget. It is still bounded and resumable; claims on shared keys, the `legacy_r2` rules and protected and unrecognized copies work as before.
- Media deletion also finds the copies website-host static delivery wrote at `media/<media_id>/media/<name>` in the public bucket. Published output and render versions are unchanged.
- Site deletion empties the site's media storage: after the media records are gone it sweeps `media/<media_id>/` in public buckets and `private/media/<media_id>/` in private buckets (the Organization's R2, and on Cloud the draft and managed buckets) and then purges the site's media cache by prefix. This removes copies no record names, including unrecognized ones that single deletion reports and keeps. The deletion inventory lists each prefix under `also_removed` (`media_storage_prefix`) and the cache purge (`media_cache`), so the confirmed digest covers the sweep, and font files per bucket: deleted with an emptied prefix, with the site's content when they are in the datastore, or kept. A prefix counts as emptied only when a final listing finds nothing; the cache purge is recorded as pending before anything is deleted and runs once the public prefix is empty. The final answer lists a prefix, the cache or fonts as removed only when the progress of the confirmed plan says so; everything else is listed under `untouched` with the reason.
- The sweep is refused when another site uses the same `media_id` (checked when the inventory is read and once when the sweep starts; a check that fails three times gives the sweep up, reported) and only an exact media id (10 of `[0-9a-z]`) and prefix shape is swept. It waits for a running publication (409 `publication_in_progress`). Storage that refuses access, or still lists files after three attempts, leaves the prefix under `untouched` and the site is still deleted; a sweep that needs more time answers 202 with `media_sweep` progress, and unreachable storage answers 503 `media_storage_unreachable`.
- An installation started with `TYPEROLL_SCHEDULED_WORK=hold` (a replacement being restored from another installation's data) deletes no stored files through batch deletion or the sweep: its storage credentials and buckets may belong to the installation it was restored from.
- DeleteObjects answers are checked strictly: a 2xx answer that is not a `DeleteResult`, or an error for a key the request did not name, fails the whole request; keys with a carriage return are deleted singly.

## 0.3.108

- Media deletion removes a migrated file's earlier copy in legacy platform storage (`migration_source.provider: "legacy_r2"`, the managed bucket from before organizations had their own storage). It was treated as the organization's own R2 and always failed with `media_storage_unavailable` ("Reconnect the organization's original R2 storage"), so `delete_media` kept a pending removal and `purge_site_media` kept the record, which left site deletion blocked by `media_present`. The copy is now deleted with the platform's current managed storage credentials (`R2_ACCOUNT_ID`), and only when the recorded bucket is the configured `R2_BUCKET`. The recorded account is not matched: it is the platform's account at migration time, and the legacy bucket moves with the platform when it changes Cloudflare account. Nothing is deleted in the recorded account itself. When the bucket differs, or managed storage is not configured, the object fails with a reason that names legacy platform storage and the record is kept. A key another record still uses is kept as before.

## 0.3.107

- Release a stale custom domain: a site that publishes through the Organization's accounts can let go of a custom domain it no longer serves, when the domain moved to another site, account or host and the site cannot publish to clear it (the stale domain blocked archiving and deletion with `domain_serving`). Fresh read-only checks must prove that the website host does not serve the site (another host answers, or a publication the site's publication history proves foreign), that no redirect or previous address reaches it, that no custom host it holds is a custom domain of any Cloudflare Pages project it published to (domain or project missing), and that no publication is queued, running or waiting; anything else, including an inconclusive check, is refused with a code and the evidence. The release holds the site's publication target while it writes, clears the site's domain fields, domain settings, host claims and runtime origins for those hosts, and records the previous values in `organizations/{org}/domain_releases`; a release that stopped part-way (`domain_release_incomplete`) is finished by the next call. It changes nothing at Cloudflare and touches no other site. Owner-organization admin, as for archiving; hosted sites keep `remove_domain`.
- REST `POST /api/v1/sites/{siteId}/publishing/domains/release` (with `dry_run` and `confirm_website_host`), MCP tool `release_publishing_domain`, and **Release this domain** in the Publishing domain guide. The archive refusal and the deletion blocker `domain_serving` now point to it for such sites; the archive refusal also carries `code: "domain_serving"`.

## 0.3.106

- Site DNS records: customers manage their own domain's DNS records in Typeroll without a Cloudflare login (Site settings › Publishing › DNS records; Account › Site DNS for the Organization). An owner or administrator turns DNS management on per site; the zone holding the website host is bound through the Hosting Group's connection first, then the Organization's. Owners and administrators manage records (including CAA), enabling and protection rules; site members with the `dns` capability edit records; API keys read only. Typeroll's own publishing records (website host, its www counterpart, redirects, media and certificate validation names) can never be changed, and organization and site protection rules include a one-click e-mail preset (MX, SPF, DKIM, DMARC). The scope is the whole zone, or a subtree when other sites of the Organization use the same zone. Changes carry `record_version`, quota follows Cloudflare's usage with a reserve of 5 records for administrators, and every applied, refused or failed change is logged for two years.
- REST API routes under `/api/v1/sites/{siteId}/dns` and `/api/v1/organization/dns`, 9 MCP tools and the operator API feature `site_dns`. The installation flag `TYPEROLL_SITE_DNS_RECORDS` turns the feature off when set to `off`.
- Self-hosted installations: the self-hosting guide describes what customer DNS records need there (zone read and DNS edit access, the flag), the limits and how long the DNS log is kept, and lists the optional variables `FORMS_TURNSTILE_SITE_KEY` and `TYPEROLL_SITE_DNS_RECORDS`.

## 0.3.105

- Site members: invite a person by email to one site without making them a member of the Organization (Site settings › Access & AI › People). They are free and unlimited; the owning Organization's plan and Cloud access apply. A site member has a role (Viewer, Editor or Builder) and optional capabilities that never come with a role: `publish` (publish the site), `dns` (the site's DNS records) and `forms` (see and export form submissions; deleting one also needs the Editor or Builder role). Organization members and shares keep their access: admin permission holds every capability and lower permissions hold `forms`.
- Only owners and administrators of the owning Organization, or its organization API key, invite, change and remove site members; a site member can leave. Site API keys and shares, also admin shares, cannot manage site members.
- Site members never see the Organization's other sites, members, billing and access, publishing connections, API keys or settings, nor the site's sharing, integrations, email delivery, Extensions and apps, packages, migration, export, deletion or lifecycle. The built-in AI assistant and workflows stay closed to them (they use the Organization's AI key).
- Invitations are bound to one email address, used once and expire after 7 days by default (`ttl_days` 1–30). A site holds at most 50 pending invitations and an Organization sends at most 60 per hour. The email comes from the platform address and names the Organization and the site; the person signs in or creates an account with that confirmed address at `/join/site?invite=…`. A member of the owning Organization cannot be invited (`already_org_member`), and a second invited site with the same site id from another Organization is refused (`site_id_conflict`).
- People without an Organization can use the portal as site members: the dashboard lists **Sites you were invited to**, and they open those sites and **Account → AI connections**. They can create an Organization later.
- Every invitation, resend, withdrawal, acceptance, change, removal and departure is recorded on the site with the actor, the surface (`portal`, `api` or `operator`) and, for platform administrators, a required reason. Records are kept for two years and then deleted. Owners and administrators see them under People › Access history.
- Account › Site access lists every site member and pending site invitation across the Organization's sites.
- REST API: `GET /api/v1/sites/{siteId}/members`, `POST …/members/invites`, `POST …/members/invites/{inviteId}/resend`, `DELETE …/members/invites/{inviteId}`, `PATCH …/members/{userId}`, `DELETE …/members/{userId}` (remove, or leave), `GET …/members/audit` and `GET /api/v1/organization/site-members`. With a personal token, `GET /api/v1/sites` reports `access` for each site, and `site_role` and `capabilities` for sites reached as a site member.
- MCP: `list_site_members`, `invite_site_member`, `resend_site_member_invite`, `revoke_site_member_invite`, `update_site_member`, `remove_site_member`, `read_site_member_audit` and `list_organization_site_members`. Personal connections work for site members, and `select_site` returns `access`, `site_role` and `capabilities`. `trigger_deploy` and `retry_deploy_verification` need `publish`, and `list_form_submissions`, `read_form_submission`, `set_form_submission_spam` and `delete_form_submission` need `forms`; a tool without its capability is refused with a message naming it.
- Operator API (feature `site_members`): platform administrators list site members and invitations per site, Organization or person, change roles and capabilities, remove members and withdraw invitations with a required reason, and read the access history. They cannot invite.
- An Organization with an admin share of a site now sees only its own share when it lists the site's shares, not the owner's other shares, in the portal and through `GET /api/v1/sites/{siteId}/shares` and `list_site_shares`.
- Self-hosted installations: the self-hosting guide describes what site members need there (account mail, `FORMS_HMAC_SECRET`) and how long the access history is kept.

## 0.3.104

- Every form on every site is protected against spam by default, with no setup:
  - On all render versions, the forms service refuses a line break or control character in a one-line field (text, email, tel, url, number, date, time), cleans hidden fields and stores e-mail trimmed. A spam score combines protocol signals (honeypot, missing page-view ticket or Turnstile answer, unscripted post) with a content filter (links, link markup, spam phrases, the same value in every field, text in another script). A submission that scores 5 or more is kept as spam instead of being dropped: it is hidden from the inbox, list and API by default, sends no e-mail, webhook, app action or conversion, and is deleted after 30 days. The visitor sees the normal confirmation.
  - Owners and administrators list spam (`spam=only|include`, `spam_count`), release a submission (`PATCH … {"spam": false}`, which runs its held actions once unless `run_actions: false`) or mark one as spam, in the portal's Forms pages, the REST API and MCP (`set_form_submission_spam`; `list_form_submissions` takes the spam filter). Owners can turn the content filter off (`content_filter: "off"`), not the platform checks.
- Render version 35 (opt in with `render_version: 35` in site settings; sites on older versions render exactly as before): each page view gets a single-use, signed ticket from `POST /api/forms/ticket` (at least 3 seconds old, valid for 2 hours) that names the Turnstile check, the site's own widget or the installation's widget in a frame served by the forms host (`/api/forms/turnstile-frame`). A post without a ticket is kept as spam once the live pages carry tickets. The honeypot is a hidden text field with a plausible name, and proof-of-work is gone. Custom JSON front ends on a version 35 site must fetch a ticket first (see Forms in the docs).
- Already published pages stay byte for byte the same; a site's own Turnstile widget is enforced from its deployment record.
- Self-hosted installations: the Cloudflare self-host profile accepts `FORMS_TURNSTILE_SECRET_KEY` (portal and Forms); the self-hosting guide describes form spam protection and the installation widget.

## 0.3.103

- Demo sites publish links to pages that are not built yet as planned links: the link keeps its look, and a click (or Enter or Space) opens a short "not built yet" notice in the site's language instead of a missing page. Publication reports them as `internal_target_planned` warnings, also listed in the job warnings and `trigger_deploy` dry runs, instead of failing; every other check still blocks. Previews of a demo show the same. Ordinary sites, including a promoted demo, still fail on broken internal targets, and their output does not change.
- `SEO_VALIDATOR_VERSION` is now 4, so the next build of each site renders all its pages once more; the output is the same.

## 0.3.102

- Render version 34 (opt in with `render_version: 34` in site settings; sites on older versions render exactly as before): a plain Post card (`appearance: "plain"`, the default, also the cards of a Page list or Repeater) whose title links no longer gets a tinted box and a primary-coloured frame on hover, press or keyboard focus. Its title link is underlined instead, and a focused link keeps its own focus ring. A card with `appearance: "card"`, or a plain card that sets its own `hover_background` or `hover_border_color`, keeps the box. Nothing moves: only colour, underline and one focus-ring offset change.

## 0.3.101

- Render version 33 (opt in with `render_version: 33` in site settings; sites on older versions render exactly as before):
  - A section without a background after a section that frames a full-bleed band (a hero, a call to action, a feature row with a background or a full-width container, last in a section with `padding_y: none`) keeps its top padding, so the text after a full-bleed hero no longer touches it.
  - Paragraphs, lists and quotes in the text of a Feature row, Hero, CTA, Media card, Icon box, Team member bio, Step card or Testimonial are spaced by the page's paragraph spacing, as in a Text block.
  - A Hero's heading follows the site's heading style for its level (size, weight, line height) instead of a fixed H1 size capped at 9% of the hero's width. A hero inside a column, grid cell, tab or container still scales its heading down.
  - Post cards without their own image settings show the picture at 16:9, cropped to fill (`image_aspect: landscape`, `image_fit: cover`), so a portrait picture no longer makes a row of cards uneven.
  - A Block menu lays out its desktop links and buttons in one row, and a button in a container or menu row keeps the width of its label instead of breaking mid-word.
  - Buttons in Hero, Feature row and Media card blocks and primary and secondary Button blocks take the site's first button and secondary button styles when the block chooses none. A part style or a style on the block still wins; Call to action buttons keep their look. Block types can declare this with `default_role` on a part.
  - Headings in a font without a bold face show the heaviest weight the font has instead of a faked bold.
- An anchor-like key in block data (`anchor`, `id`, `html_id` and similar) on a block without such a field is still refused as an unknown field, and the refusal now points to `style_overrides.html_id`, where every block's anchor goes.
- Site styles take an optional `surface` (a colour token or hex colour): the background the style's text is checked against when the style sets none, for a style used only on a dark band. It is used for contrast checks only and never published. A contrast refusal on the page background now names this option.
- Style changes report font weights the site's fonts do not have, and the standard styles a site gets are clamped to the weights its fonts load.

## 0.3.100

- Demo sites: create a site as a demo to show a prospective customer (portal New site › Demo site, or from a template with "Create it as a demo site"; `POST /api/v1/sites` with `"kind": "demo"`; MCP `create_site` with `kind: "demo"`). A demo starts like any new site and can have any number of pages. Demos, also those shared with you, are listed under Dashboard › Demo sites (newest first, with search and pages) instead of the main list, and the site switcher leaves them out. `GET /api/v1/sites` and MCP `list_sites` take an optional `kind` filter (`site` or `demo`); without it they list every site as before, and every site reports its `kind`.
- Make a demo a website with **Make it a website** on its overview, `POST /api/v1/sites/{siteId}/promote` or MCP `promote_demo_site` (owner-organization admin, as for archiving). Only the kind changes; content, address and history stay, and it cannot be undone.
- Delete a site in one step in the portal: Site settings › Advanced › Delete this site (organization owners) lists what is deleted, what else is removed and what stays in your own accounts, and asks for the site's name. Typeroll then archives the site, removes its media (retrying files that cannot be removed yet, then reporting them) and deletes it, continuing where it stopped if the run is interrupted. A live custom domain or a share with another organization still stops it before anything changes. The API and MCP keep their two-step confirmation.
- Deleting a site takes its test address offline: the Cloudflare Pages project Typeroll created for that site is deleted with its generated addresses and the DNS records Typeroll made for them, before any content is deleted, and only when the confirmed inventory listed it under `also_removed`. A project Typeroll did not create for the site, one that serves any other hostname, or one whose records cannot be read is left and listed under `untouched`. The Git repository is never touched. New answers: 503 `pages_project_unreachable` and 409 `publication_in_progress` (send the same request again), and a `pages_project` field in the result.
- A new `tr-demo-site` skill guides an agent through a demo site for a prospective customer using MCP alone: research the business from public sources with a source list, study the current website, plan the message, choose how faithful the design stays (`preserve`, `refresh` by default, or `reimagine`), build one editable homepage on a demo site, publish it to its test address only, review it at 390, 768, 1024 and 1440 px and end with a summary for the sales conversation. It also covers a business without a website, turning a demo into a website and deleting it.

## 0.3.99

- Share a signed preview from the Site overview without a build. On customer-owned Cloudflare Pages, static previews share one address per Site. A new preview replaces the previous revision at that address and triggers cleanup of superseded builds.
- Migration workspace: `verify_migration.py` pairs the old and the new page's elements by text and kind first, a heading with a heading of the same level and a button with a button, so a sub-menu item or a paragraph around a button with the same text no longer takes their place. A paragraph that became a heading still pairs. A paragraph or list item that only holds a button is measured once, as the button. A heading or text whose box is wider or narrower than on the old site is no difference while the text itself stays in place (its left edge, centre or right edge, by its alignment).

## 0.3.98

- The form conversion script (`window.typerollConversions`) runs again on every published page with conversions on. Since conversions came in 0.3.29 the inline script reached the browser with raw control characters and `/s+/` in place of its escapes, so it stopped with a SyntaxError and no form sent `generate_lead` to Google Analytics or `Lead` to the Meta pixel; submissions themselves were stored. The fix restores the intended script on every render version, so published pages change only when they are published again. A test now checks that every inline script Core ships parses and holds no control characters.
- A form's `required_marker` setting reaches the published page. The publication projection dropped it, so the asterisk on required fields showed in the preview only.
- Site settings take `fonts.heading_wrap`: `"balance"` (the default from render version 14, H1 to H4 lines of similar length) or `"wrap"` (each line filled, as most websites do). Use `"wrap"` to keep a migrated site's heading line breaks. Site settings › Design has a "Heading line breaks" choice; the REST API, MCP and site copies carry the setting, and null clears it.
- Add render version 32: the Page title block of a Page template (`template/page_title`) takes a heading style (`style_id`), like a Heading block. Before, a style chosen for a page title was saved but not applied. Render versions up to 31 are unchanged.
- Render version 32: a Button block (`core/button`) in a column no longer adds its 1rem margins to the gap that already spaces the column's blocks, so a button last in a column no longer leaves 16 px below it. The same holds in a container, grid cell or tab panel, and a button first or last among its siblings has no margin on that side.
- The Styles editor sets a style's border (width, line, colour and sides), for example a 1 px transparent border that keeps a button the same size as one with a visible border. The API and MCP already took `border`.
- Visitor filters of a list can hide their label from sight (`label_visibility: "hidden"`; screen readers still read it), keep the choices in list order (`order: "list"`: referenced pages by their sort order, other values as the items first show them) instead of alphabetical, and take a container style for the filter menus (`filter_select_style_id`). Lists without these settings render as before.
- Migration workspace: `page_source.py` and `compare_text.py` report empty lines of the old page (line breaks at the end of a text, empty paragraphs) and mark the text they follow, so the spacing can be kept with an HTML copy or `space_after`. `page_source.py` no longer hides the text after a `<meta>` or `<embed>` inside a hidden part.
- Migration workspace: `verify_migration.py` compares sample pages with the old site element by element at 390, 768, 1024 and 1440 px (position, size, font size, line height and the gap to the previous element) and saves side-by-side old | new pictures with the differences marked. Findings are notes unless `--strict-layout` is given; `--no-layout` skips the comparison.

## 0.3.97

- Store backups preserve pending scheduled work. An installation can hold scheduled work while it restores a backup and checks the restored data.
- A resumed restore uses the verified backup already in the bucket. A different backup requires a new run name, and a replacement upload must pass verification before the restore can continue.
- An authorized restore can install the data schema in a new Cloud installation. Store exports still require the installed schema to be ready.

## 0.3.96

- The media library takes audio: MP3 (`audio/mpeg`), M4A (`audio/mp4`, `audio/x-m4a`) and OGG (`audio/ogg`) files up to 25 MB, in the library, the picker, upload links, the API, MCP uploads and site packages. Publishing serves them as passive files with their own Content-Type under `.mp3`, `.m4a` or `.ogg`. An Audio block's file field gets Upload, and the picker opened for audio offers it. A picker that takes one kind of file says so next to the file when it is given another, before anything is sent, instead of taking a sound file as a picture.
- A refused upload says what works instead of `Unsupported content type`: an iPhone or iPad MOV video answers `MOV videos are not supported. Export the video as MP4 (H.264) or WebM and upload that.`, other video, audio and file types name the accepted formats, and a file over 25 MB gives its size in MB instead of `max 26214400 bytes`. The API answers 415 `media_type_unsupported` and 413 `media_too_large`; the library, the picker and media fields say the same before sending the file, also when several files are uploaded at once. MOV is still not converted.
- The media picker and its dialogs open centred instead of pinned to the top-left corner on wide screens.
- The Video block's Source options read YouTube, Vimeo and Video file (stored values stay `youtube`, `vimeo` and `url`), and its address help is shown once instead of twice.
- Add render version 31: a Video block (`core/video`) plays its address the way the address calls for. A video file (an `.mp4`, `.webm`, `.m4v`, `.mov` or `.ogv` address or a media library file) plays in the browser's player even with Source left at its default YouTube, and a YouTube or Vimeo address embeds even with Source set to Video file; `data-source` names what plays. Before, an uploaded MP4 with Source YouTube rendered an empty frame in the editor and on the published page. Render versions up to 30 are unchanged.
- Render version 31: a menu with `auto_add_pages` (on in a new site's primary menu) adds ordinary Pages only. Records of a content type with their own address, such as news posts at `/nyheter/{slug}`, no longer each become a top-level header item when published; a record the menu links itself stays. The menu editor's preview and help follow the site's render version. Render versions up to 30 are unchanged.
- The Embed block (`core/embed`) says when it cannot show on the published site. Set to load after cookie consent on a site whose cookie banner is off, its inspector says visitors only see the note and links to Site settings › Integrations. An iframe on a host the published page does not allow (OpenStreetMap, for example) is named under the HTML field with a link to Site settings › Advanced › Additional iframe hosts, and page, block and partial writes return an `embed_iframe_host_blocked` warning with the host. Such an iframe's address was dropped by the sanitizer, so the map stayed an empty box, also after "Accept all"; the consent runtime itself loads gated embeds after consent as documented, and published output is unchanged.
- Archive this site and Restore this site (Site settings › Advanced) work in the page instead of leaving the browser on the API's JSON. Archiving asks for confirmation first, the page then says "Site archived" or "Site restored", and a refusal such as a 409 is shown with its reason. A form post without the page script returns to the settings page with the outcome.
- A site created before new sites got an explicit root homepage (Home with slug `home` and no path, served at `/home`) publishes again: when no page of the site is at `/`, the publication serves that Home at `/`, where its starter header, footer, 404 page and breadcrumbs link. Before, the first publication failed with `Broken internal target: /` and, after a redirect, `Breadcrumb 1 points to …/`. A site with a page at `/` publishes exactly as before; the stored page is not changed.
- Editing a list item's text in the editor canvas (a card, feature or FAQ item of a static list) stores it in that item. Before, the text looked changed but was never saved, and quick edits of two items now both stay. Text the canvas cannot store in place, such as a listed page's title, says where to edit it instead of looking edited.
- The page editor fits the screen on iPad and phone: the header and panel tabs stay in place in portrait, a field low in a panel stays visible above the on-screen keyboard, and the page itself no longer scrolls under the editor. Template and header/footer editors behave the same.
- A form field's Options keep what you type, commas and spaces included, while each option is saved as you type. Before, typing `A, B, C` gave one option `ABC`.
- Choosing a Status in the Publish menu while the page, entry or partial has unsaved changes saves those changes together with the status. Before, only the status was stored while the "Saved" notice appeared, so leaving or publishing then lost the edits.
- Upload links, the API and URL imports take common alternative names for accepted types (`audio/mp3`, `audio/m4a`, `application/ogg`) as their standard type instead of refusing them.
- The header, footer, global block and page-template editor uses the page editor's one-panel layout (Blocks, Preview, Edit block) at 1000 px and below, with block names readable in full on a tablet, and shows a read-only preview of the header, footer, global block or template on a real page of the site, refreshed after each save. The editor says that its changes save as you edit, without a Publish step, and header, footer and global blocks get a History button that restores an earlier saved version.
- The portal no longer shows hosting diagnostics meant for operators after a deploy. While a site's assigned test address is being activated, the Overview, Pages list and Publish menu say so in one sentence and the deploy button reads "Activating your address…"; for a domain you configured they link to Site settings › Publishing, where the full guidance remains without MCP tool names. API and MCP responses keep the complete messages. The Publish menu no longer says "No live URL yet" for a deployed page with newer saved changes.
- The Publish menu's deploy button says what it will do: "Deploy site" before the first deploy, "Deploy N changes" when saved changes wait, "Retry deploy" after a failure, and a disabled "Deployed ✓" only right after a deploy that finished there; otherwise "Redeploy site" stays available, since the change list cannot see every change (a new Core release, for example). The Overview button no longer shows "Deployed ✓" while changes are pending. A stopped background image preparation is explained in plain language, with its code on a technical line.
- When publication checks stop a deploy, the Publish menu and Overview say the site was not published and list each problem in plain language, with the pages it was found on linked to the editor; the validator's own message is under Technical details. The Overview shows it on its own row below the status and deploy button.
- The Form block lets you choose one of the site's forms by name instead of typing "Form id (from create_form)", links to Forms to create or edit a form, and keeps a stored id that matches no form while marking it as not found. Submit button label says that, left empty, the button uses the form's own text, which it shows as the placeholder. Alignment and button options have plain labels (Left, Center, Right; Fit the text, Full width); stored values are unchanged.
- Render version 31: a form's select field is as tall as the text fields beside it, with their padding, border and corners and a chevron in the text colour. Safari, also on iPhone, drew it about 23 px tall. Windows contrast themes keep the browser's own select.
- Uploads refuse a file whose content is not a picture although its name or type says it is: HTTP 422 `media_not_an_image`, or `media_heic_renamed` for HEIC data under another type. The check reads the first 64 bytes, before sending, when an upload is finalized and when a URL or WordPress import is stored; a refused upload through an upload link or the API leaves no pending record behind, and neither does one that storage refused.
- HEIC pictures are accepted with a warning at upload, in the file's details, under image fields and in publication warnings: most browsers cannot show them and the build engine cannot make web versions of them. Export them as JPEG instead.
- The media library's header count and filter counts follow uploads and deletions, the image preparation box is neutral while working and quiet when done (no longer the previous round's numbers for a new batch), and thumbnails show a placeholder while loading and a "No preview" card when the browser cannot show the file.
- Gallery items without their own text are named in the inspector by the picture's library alt text or file name, with a thumbnail.
- Render version 31: an Image block or Gallery picture with empty alt text uses the alt text the picture has in the media library; alt text written in the block still wins. Previews show the same alt text. A decorative picture keeps empty alt text only when its library alt text is empty too.
- Storage reads pinned to an uploaded version (If-Match) now send that condition, so an SVG is sanitized from exactly the version that was uploaded.
- The media upload form no longer asks for a file name or alt text when the chosen file is refused because it is not really a picture, the same as other refused files.
- Render version 31: a Hero with its image beside or above the text applies its Aspect ratio to the image instead of the whole hero, so a 4:3 split hero is no longer 1080 px tall on desktop and no longer cuts off its image on phones.
- Render version 31: published Before and after pictures with smaller files fill both halves. The editor Preview shows the slider, and at phone width the header's menu button, as the published page does.
- Render version 31: a testimonial's role and company are separated by a comma only when both are set.
- Render version 31: a video file without a poster shows its first frame instead of a black box, an Audio block without a file is not published, and empty list blocks and timelines no longer leave a gap.
- Publishing asks in the page instead of a browser dialog: the question names the test address, or the live domain once the site is live, says what happens, and has large buttons on touch screens. The Overview shows a site's test address instead of "No domain · no domain".
- After Publish now the notice shows the progress and links to the Overview. A build waiting in the organization's queue says how many builds are ahead and that it starts on its own, and the deploy button shows a short label instead of a cut-off one.
- Launch readiness speaks to editors: plain-language actions with a button to the setting or screen that fixes each item, and short lists of affected pages shown open. A site created before new sites got a page at `/` no longer gets a false "no home page" warning, and a missing home page is marked as blocking publishing. API and MCP keep their text.
- The Redirects page shows a refused rule (a redirect loop, for example) next to the form with its reason and the entered addresses instead of the API's plain-text error, and a deleted redirect can be restored with Undo.
- A new site asks for its language in the New site form, suggesting the language the organization's sites (or the browser) use, instead of always starting in English. Site settings › General has a Site language choice (plus a field for tags like `en-GB`) and the time zone, and says that the live site's cookie banner, 404 page and other built-in texts change language only at the next deploy. Builders can change both, as part of General; the settings API and AI tool accept them from builder keys too.
- When a page's template already shows the title as the H1, the save error names the page's own H1 heading and how to fix it. The template picker can offer a one-step fix: it removes a heading that only repeats the title and changes other H1s to H2.
- The content type editor shows which custom fields the default template leaves off the page ("Page body only" shows none) and adds them in one step: to the default template before the page content, or in a new default template that shows them.
- New pages start with an empty Text block instead of the literal text "Start writing…", which used to be saved and published unless deleted.
- The Pages list and the page settings in the editor can change a page's slug or path (with an automatic 301 from the old address), set its publication date, duplicate it as a draft and delete it with a confirmation that explains the effect on the live site. The first publication from the portal now sets an empty publication date.
- New content type generates its ID, URL pattern and field IDs from the names, validates IDs in the browser and shows errors at the field, uses readable field type names and a less prominent Remove field button, confirms the save, and no longer logs hydration errors.
- Secondary buttons that used an undefined class name (Dismiss after a slug change, Open Publishing → Media storage, Test conversion) now look like secondary buttons.
- The page editor works on touch screens: a tap in the canvas selects a block and a second tap on its text edits it in place, while swiping still scrolls the page. On phones and tablets the canvas stays in view, with a bar that names the selected block and offers Edit block and Delete. The block panel now shows text edited in the canvas, and the result of undo and redo, straight away.
- Structure tree names use the row's full width on wide screens and on iPad in landscape: a row's Duplicate, Copy, Paste and Delete buttons show on the selected or hovered row, and on touch screens on the selected row only. "Meet the footer edge to edge" uses the same label size as the other options.
- Delete or Backspace deletes the block selected in the editor canvas and ⌘D/Ctrl+D duplicates it, as in the Structure tree, and the block panel has a Delete button. Deleting no longer asks for confirmation: the notice offers Undo.
- The page editor's title bar shows the page's real address (a record's comes from its content type) instead of its slug.
- `update_page`, `PATCH /api/v1/sites/{siteId}/pages/{pageId}` and the AI chat refuse a slug or path another page already holds (`409` with `slug_in_use` or `path_in_use` and that page in `details`), as page creation and the Pages list do. Publishing an undated page through them sets its publication date, as publishing in the portal does.
- The page editors' sharing image (`og_image`) is chosen from the media library, with a thumbnail, Remove and a "Use a URL instead" address field. The stored value is still the image address, so pages with external URLs keep working.
- The page template, global block, header and footer editor deletes a block without asking, like the page editor: Delete/Backspace, the panel's Delete button and Cmd/Ctrl+D work on the selected block, an edit typed just before is saved first, and the "Deleted …" notice offers Undo. Its saves now run in order, so a field saved as a block is deleted no longer brings the block back.
- The Publish menu speaks plainly: one summary sentence of what the next publication contains, with build forecasts, comparison methods and cache details behind "Technical details". Scheduled publishing shows "Not scheduled" or the time in your own format, with separate Date and Time fields only while you set one.
- Overview: Recent pages lists the most recently edited pages at their real address, so records get their content-type prefix (for example /news/…). Recent deploys use plain status words and warnings that name files instead of ids, keep engine details under "Technical details", and update while a publication runs. Dashboard cards name the test address instead of "No domain set".
- The Saved notice is a compact bar on phones, hides while the Publish menu is open, goes away on its own after a few seconds unless you point at or focus it, and its "Publish now" button no longer looks disabled while the setup is checked.
- Review changes is fully in English with block and field names ("Added: Section", "Changed: Heading (Subtitle)"), and phones show one version at a time with a Saved / Unsaved changes switch.
- Publication checks warn about blocks with a required field left empty (an image, video or audio without a file, a button without a link, a form block without a form), also in page templates and global blocks. The warning names the page and the block and links to it in the editor (readiness, deploy warnings, and `empty_required_fields` on the deploy job); it never stops a publication. Links to a block in a template or global block open it selected.
- In Safari (iPhone, iPad, Mac), HEIC photos are converted to JPEG in the browser before upload in the media library and the upload dialog, keeping their name with .jpg and the alt text; the upload says "Converted from HEIC to JPEG". Other browsers upload the HEIC as before, with the warning. API and MCP uploads are not converted.
- The rich text toolbar in the inspector is one row of compact, named icon buttons, and its text is the same size as the other fields.
- Inspector selects, checkboxes and buttons are 44 px touch targets on iPad and iPhone, including WebKit selects, and link address inputs are labelled.
- Inspector selects show words instead of stored values (Top/Middle/Bottom, Small/Medium/Large, Heading 2, ratios such as 2 : 1 (left wider)); stored values and published pages are unchanged. The Button block's two Style selects read Style and Variant.
- Description fields use the normal font; only code fields are monospace.
- Site settings › General: choose the logo, favicon and home-screen icons from the media library, with a thumbnail, Upload, and "Use a URL instead". The stored value is still the image address.
- Site settings › Design is split into cards with jump links and a save bar that stays in view. Colours have plain names and show their hex value, and rendering versions are mentioned only when the site is on an older one.
- The phone and tablet navigation drawer has a Close button, and Sign out sits last, below the account card and apart from the navigation. The title bar at the top is no longer see-through.
- An unknown portal address shows a Typeroll "Page not found" page with links back to the site, its settings or your sites, instead of the framework's 404.
- A review link can be copied with one click and fits its box. Site Publishing says which address the site is published at before it has its own, and the www redirect checkbox sits next to its label.
- Menus: the Menus list counts the entries visitors get, including pages added automatically, and dates changes in the site's format. The editor marks pages already in the menu, names its location in words, and has 44 px item controls with Remove set apart.
- HTML mode: the page editor in HTML mode uses the block editor's dark panels, labels Slug, Page order and its SEO fields, and fits its tabs on one row. Switching between HTML and blocks asks in the page and says what is removed, where the copy is kept and what the live site shows.
- New site: creating a site keeps the form on screen with a disabled "Creating your site…" button and a status line. The page's cards no longer stretch, and its fields, selects and radios are touch-sized.
- Render version 31: blocks placed directly in a page keep the page margin outside their own box, so cards such as Audio and Accordion line up with the blocks around them. Calls to action and other bands still reach into the margin like sections.
- Render version 31: blocks after a plain narrow section keep its width, so a button or text added after a page template's title frame lines up with the title.
- Render version 31: an empty half of Two columns no longer leaves half the row blank; the other column fills it, and two empty columns are hidden.
- Render version 31: a form's consent checkbox is 24px with a 44px tap target, and a field that fails validation scrolls into view with its label below a sticky header.
- Forms can have date and time fields, a new form's texts follow the site language, the editor warns when the success message promises an e-mail the form never sends, and (render version 31) a select shows "Välj…" or "Choose…" instead of an empty first answer.
- The page editor's preview keeps the previous version on screen, with its scroll position and selected block, while an edit loads, and says "Updating preview…" meanwhile.
- Empty blocks show their name and what to add in the canvas (for example "Video · + Add a video"), and empty buttons such as a hero's unused second button are no longer drawn in the editor preview. The block library says where a new block will go and lets you change it; a block added while another is selected lands right after it.
- Structure has an "Add block here" button in empty lists and shows the page template's blocks greyed and read-only around the page's own, with an Edit template link.
- On phones the page editor has one compact top bar with Redo and Page settings under More actions and the preview width as a menu; in landscape the bars hide while you type. The chosen preview width is remembered for the browser session.
- Block search matches common words such as "faq" and "map" and says when nothing matches. Screen readers hear block names while dragging, Undo and Redo have names, and the inspector header no longer shows the internal block type id.
- Switching a page from blocks to HTML names how many blocks are removed and saves pending edits first.
- Form submissions now store the wording of each consent checkbox the visitor ticked (`consents`: text, html with links, step, accepted_at), taken from the saved form on the server. Forms → Submissions shows it under the answer, and the REST and MCP read tools return it. Older submissions are unchanged.
- Forms → Submissions names each answer by its field label, with the field name beside it. Submission list and read responses also return `fields` (name, label, type, step).
- Forms manager: the intro reads correctly, a new form asks for its name first and suggests the ID from it, and the field builder names types in words (for example "Consent checkbox") with a taller type select.
- The block library lists the blocks first and the organization's Collection last. A template that is also in the Collection says so on both cards, blocks with a near namesake (Testimonial/Testimonials, Show if/Show if…) say how they differ, and Collection thumbnails stay small on iPad.
- The template editor shows where new blocks go, like the page editor. With nothing selected, a template whose blocks sit in one frame section gets new blocks inside that frame, so they line up with the title.
- The template and global block preview keeps the current page on screen while a save reloads it.
- Gallery, Content type List and Repeater have an Image shape option (Original, Square 1:1, Landscape 4:3, Wide 16:9, Portrait 3:4) that crops every picture evenly, so mixed portrait and landscape pictures line up and card titles align (render version 31). Original, the default, leaves existing output byte-identical at every render version.
- At render version 31 a Block menu without a chosen "Collapse below" collapses by its number of links: up to 3 stay inline from 768 px (iPad portrait), 4–5 below 1024 px, 6 or more below 1280 px. A chosen width still wins; older versions keep 1024 px. The header skill no longer sets a fixed width in its example.
- The page editors have a visible Save changes button beside Publish and a disabled "Saved" when nothing is unsaved; ⌘S / Ctrl+S works while typing in a field. On phones it leads the More actions menu.
- Undoing back to the saved version no longer leaves "Unsaved changes": the editor discards the redundant draft. The status line says "not on the live site until the first deploy" instead of "published, never deployed".
- The Publish sheet uses the full screen height on phones; in landscape it scrolls as one with Deploy pinned at the bottom. iPad landscape (from 1024 px) keeps canvas and inspector side by side.
- The site sidebar groups its links into Content, Design and Website (Site settings, Publishing, Redirects), fades at an edge where the list goes on and opens with the current page's link in view. Every Account link has an icon.
- The organization switcher is a menu: the organization changes only when you pick one, and the next page says "Switched to …". "Create or join organization" is in the menu.
- Every Site settings section has one "Save changes" button; on Publishing it saves the preview address, and the domains keep their own "Save domain settings". Access & AI saves "Allow AI to write block scripts" with the rest of the section, and the Hosting Group button reads "Change Hosting Group".
- Keyboard focus has one amber ring throughout the portal: the bright accent on the dark sidebar and editors, a darker amber with 3:1 contrast on light pages.
- English font previews also show Å, Ä and Ö, the Fonts upload has a styled file button that names the chosen file, and portal selects in form fields are at least 2.5rem tall, also on iOS.
- Publish MCP 0.45.180 with `list_menus` and `update_menu` saying that `auto_add_pages` adds ordinary Pages only from render version 31, media uploads naming MP3, M4A and OGG audio, and `finalize_media` describing the 422 codes and HEIC; existing tool contracts remain compatible.

## 0.3.95

- The media picker uploads too, made for phones: Upload opens the device's photos, camera or files, and a short form names the file (a phone calls most photos `image.jpg`), takes alt text for a picture, shows progress and verifies the upload before the new file is chosen. A temporary verification failure keeps the upload so it can be retried. A media field's Upload and a single file chosen in the media library go through the same form; several files at once upload as before.
- The picker says why a file cannot be uploaded before sending it: a MOV video (what iPhones record), another unsupported type, or a file over 25 MB.
- On a narrow screen the picker fills the screen, its inputs no longer make iOS zoom in, its buttons are large enough to tap, and opening it does not bring up the keyboard.
- Clicking a file in the picker or the media library opens its details: a preview in the file's own proportions, its pixels, proportions, type, size and upload date, its address with Open in new tab and Copy address, and two tabs. Edit (the default) changes the name (its extension stays), public path, alt text, title and caption, and has Delete; Create variant makes a copy. In the picker the details have Choose, Space chooses a file without opening them, and when several files can be chosen a round button on each file adds or removes it. A media field's Edit opens the same details, which replace the library's file drawer. Tiles no longer show file sizes.
- Create variant saves a copy under a new name: the number at the end counts up (`hall-2` becomes `hall-3`), or `-2` is added, past names already in the library. A picture can be cropped first: choose a shape (original, square, 4:5, 3:2, 16:9, 9:16) or type an exact size in pixels, then drag the picture under the frame and pinch, scroll or use the slider to scale it; arrow keys and + and − work too. An exact size larger than the crop is enlarged, with a warning. Descriptions are copied and can be changed. Very large crops are made smaller to fit what browsers can draw.
- Delete shows first where the file is used (pages, partials, menus, site settings and redirects, from the new `GET /api/sites/{site}/media/{id}/references`). A file that has been published can have its address forwarded to another library file or an address, so old links keep working. The places that use the file can show another library file or an address instead, by default where it is forwarded; the picker opens to choose the file, and a new one can be uploaded there. Delete is a screen of its own that lists what will happen before anything does; forwarding or showing another file takes effect when the site is published, so it is confirmed together with a build and publication that start at once, naming the live domains and the other unpublished changes that go with it. A deleted file is kept out of sight, so it can be replaced later: the media library's Deleted files lists them, and a media field that shows a deleted file says so and offers Replace, which forwards its old address and points the places that use it at a new file, another file or an address, with the same confirmed publication. A file that stands in for others cannot be deleted.
- `sdk.media.pick` takes `upload: false` to hide Upload and `manage: false` to choose a file on click instead of opening its details.
- Confirming several files in the picker could list a file twice when it had been chosen before the library reloaded.
- A deleted file that pages still use no longer stops a publication (`media_reference_unresolved`, `media_reference_deleted`). Its references are left empty, or keep its old public address, and the publication's warnings name the file so it can be replaced under Deleted files. Other unknown private media addresses are still refused.
- `FORMS_HMAC_SECRET_PREVIOUS` keeps form tokens, analytics event tokens and invites signed with the previous secret valid while `FORMS_HMAC_SECRET` is rotated. Before, a new secret rejected every published form and analytics token until the site was republished.
- Content type List (`core/page_list`) shows Items per page (archive) and Page link style (archive) in the editor. The fields already worked through the API.
- Publish MCP 0.45.179, whose `create_form` and `update_form` accept `required_marker` and whose `read_published_page` returns the published body; existing tool contracts remain compatible.
- Add render version 30: the button of a YouTube or Vimeo video that loads after a click (`core/video` with `click_to_load`) is named in the page language, "Spela video: <title>" on a Swedish site instead of "Load video: <title>". Without a title, or with the English default "Video", it reads and shows "Play video" in that language instead of "Load video: Video". Render versions up to 29 are unchanged.
- Render version 30: that button's focus ring is white inside and near-black outside (`outline: 3px solid #111` with a 3px white ring), so it reaches 3:1 against a light or a dark page. Before, it was a 3px white outline that disappeared on light backgrounds.
- Render version 30: `form/select` has a `placeholder` setting. It shows as the first answer, `<option value="" selected disabled hidden>Välj</option>`, until the visitor chooses one, and sends nothing. Before, the first answer was always empty, also when a form created from a `fields` list stored a placeholder on the select. A choice with the value `""` keeps `value=""` on every render version, so choosing it never sends its label.
- Required text, email, phone, URL, number, date, text area and select fields carry `aria-required="true"` on every render version, so their static markup says they are required before the forms script sets the native property. The native `required` attribute is still left to the script, because hidden steps of a multi-step form would otherwise block every submit. Optional fields render as before.
- Forms take `required_marker` (portal Forms → Overview, the forms API and MCP `create_form`/`update_form`): `true` shows an asterisk after the label or question of every required field, hidden from screen readers where the browser supports it, coloured by `--form-required-color` (the error colour by default). It is off by default and applies on every render version; forms without it render byte for byte as before.

## 0.3.94

- Publish MCP 0.45.178, whose `list_media` accepts `q` and `type`; existing tool contracts remain compatible.
- The media library can be searched over the API: `GET /api/v1/sites/{site}/media` and MCP `list_media` accept `q`, which keeps files whose filename, title, alt text or caption contain every word, ignoring case and accents, and `type` (`image`, `video`, `pdf`, `audio`, `other`; the API also takes several separated by commas), which keeps those kinds of file. Both apply before the cursor, so pages of a search stay complete. Without them the list is unchanged.
- One media picker for the whole portal: choosing an image, a video or a file in the editors opens a dialog that searches the whole library on the server as you type (filename, title, alt text and caption), filters by kind, loads more as you scroll and works with the keyboard. It used to load the entire library into a small panel and search only file names. A media field now shows its chosen file's thumbnail and readiness without opening the picker.
- Native app admins can open the same picker with `sdk.media.pick({ kinds, multiple, title, confirmLabel, selected, marks })`. It resolves with the chosen files' id, library address and descriptive fields, never their storage details.
- The publication impact estimate (`get_publication_impact`, `get_publication_plan`) asks each app for its default markup as a publication does, once and without retries, and keeps the previous publication's markup for any mount the app does not answer. Media an app shows only through that markup, such as the files of an Advanced Design variant, were listed as removed although the build publishes them.

## 0.3.93

- Publish MCP 0.45.177, which accepts render version 29 and the new fields `video_phone` (`core/scroll_film`, `core/hero`) and `phone_layout` (`core/stats`); existing tool contracts remain compatible.
- Add render version 29: inactive scroll steps (`core/scroll_steps`) are faded only as far as their text keeps WCAG 2 AA contrast against the solid colour behind it, 4.5:1 or 3:1 for large text (24px, or 18.66px bold). The step script measures the page's own colours for each title, text and link and raises `--steps-inactive` to the faintest fade that passes; a fade from site CSS that already reads well is kept, and text over a picture, gradient or translucent layer keeps the fade. Before, inactive steps faded to 40%, which Lighthouse measured as #a0a0a0 on #fafaf7 (2.5:1). Render versions up to 28 are unchanged.
- Render version 29: a scroll film's video is still found a screen ahead, but if the page has not finished loading by then, its download waits for the window `load` event and a short idle moment (at most 500 ms), unless the film reaches the screen first. A film no longer competes with the page's first paint and is never later than before. Films made of frames, and every image, load as before. A film without a still image no longer renders an image with an empty address.
- Add `video_phone` to `core/scroll_film` on every render version: an optional smaller copy of the video for screens up to 767 px wide, usually upright and about 720 px wide, as phone frames are. Phones then download it, also on iOS, where the film downloads the whole file, instead of the large video. A film without it renders exactly as before.
- Render version 29: `core/stats` has a new setting, `phone_layout`. With `beside`, a block narrower than 36rem (a phone, a narrow column) shows one figure per row, the figure on the left and its label and description beside it, aligned at the top; the figures share one column, so every label starts on the same line. The default, `stacked`, renders as before, and wider blocks keep their columns.
- Keep the pause button of a looping `core/svg_animation` reachable by screen readers on every render version: the button was added inside the drawing's wrapper, which is `aria-hidden` (no label) or `role="img"` (a label), so assistive technology could not announce it (Lighthouse `aria-hidden-focus`). The script now moves those attributes from the wrapper to the drawing when it adds the button. Nothing looks different, and the published markup before the script runs is unchanged.
- Render version 29: secondary text in blocks (eyebrows, subtitles, roles, captions, card and pricing text, page dates, the pager's ellipsis, the cookie settings button) uses the full text colour instead of a fixed fade, so it keeps WCAG 2 AA contrast on any readable theme. A button underlines its label on hover instead of fading. Key figure descriptions and SVG animation captions use the surrounding text colour instead of `--color-text-light`.
- Render version 29: text over pictures and videos keeps WCAG 2 AA contrast over any picture. A full-image hero with text gets a 55% dark scrim under its overlay (`--hero-scrim`), the team member overlay gradient is at least 60% dark where its text starts, secondary text over background media and on dark plates is white, the dark glass plate and the full-width band darken to 58%, secondary text on the light glass plate is as dark as its text, and scroll film captions get a 62% panel, a scrim behind headline captions and, for the dark tone, a panel measured against the site's text colour.
- Render version 29: carousel dots, form field outlines and unchecked toggles reach 3:1 non-text contrast; the gallery lightbox's previous and next buttons show over light pictures and sit below the caption on phones. Dividers and breadcrumb separators are decorative and unchanged; disabled controls are exempt and unchanged.
- Render version 29: a hero video and a video that autoplays and loops without controls pause while entirely off-screen and show their poster or first frame for visitors who prefer reduced motion; SVG animations show the finished drawing for reduced motion, when it is turned on mid-animation, and while a loop is paused. No pause buttons were added to decorative films.
- Render version 29: wide scroll steps keep each picture's description for screen readers, and an element with an entrance animation at the very end of the page enters when the page is scrolled to its end.
- Add `video_phone` to `core/hero` on every render version: an optional smaller copy of the hero video, chosen by the browser through `<source media>`, so phones no longer download the large video. A hero without it renders exactly as before.
- After a visitor activates a YouTube or Vimeo facade, keyboard users can reach the player's own controls (every render version).
- On iOS a scroll film releases its downloaded copy of the video when the film is removed or the page is discarded, and keeps it for a page restored with the back button (every render version).
- Published pages at render version 29 include their self-hosted @font-face rules and preload the body and heading font files, and editor previews load fonts the same way from cacheable Google font URLs that every portal instance can serve, which fixes fonts that sometimes failed to load in previews.

## 0.3.92

- Publish MCP 0.45.176, which accepts render version 28; existing tool contracts remain compatible.
- Add render version 28: a text size in a style's own CSS (`css`), such as a larger section title between 381 and 767 pixels, applies again where the block has no size of its own. Render version 25 raised the specificity of the style's size rule (`:not([data-own-size])`), so the style's base size overrode its own CSS and such headings shrank to the base size on phones. The exclusion is now wrapped in `:where()` and adds no specificity. A block's own `font_size_px` still wins over both. Render versions 25 to 27 are unchanged.
- Give the standard Heading 1 and Heading 2 styles line height 1.2 instead of `tight` (1.1) from render version 28, so headings that wrap onto several lines are easier to read. New sites get it; restoring or adding standard styles on a site below render version 28 still writes `tight`, and a site's stored styles do not change when it upgrades.
- Hyphenate headings from render version 28: H1 to H6 break words of at least 10 letters with a hyphen in the page language (`hyphens: auto`, `hyphenate-limit-chars: 10 4 4`), so long compounds no longer break at an arbitrary letter or overflow on phones. The rule has zero specificity, so a style's own CSS can turn it off.
- Document render versions 23 to 28 in the settings reference. A test now fails when a render version is missing from its Render versions table, so a version cannot ship undocumented.

## 0.3.91

- Publish MCP 0.45.175 with the new block fields `background_video_pause`, `background_video_sound` and `background_video_start_muted` (section, container, call to action and hero); existing tool contracts remain compatible.
- Add render version 27: a background video (a hero's video file and the background video of sections, containers and calls to action) has no pause button unless its block turns one on with `background_video_pause: true`. A decorative, silent loop plays without a control on top. Visitors who prefer reduced motion still never see it play, a section's video still pauses out of view, and the button's styles and script ship only on pages where a video has one. On earlier render versions a video keeps its pause button unless `background_video_pause` is `false`; the editor shows the default of the site's render version.
- Render version 27: a background video stays silent unless its block turns sound on (`background_video_sound: true`). Then it gets a mute button (`aria-pressed` while muted) and a labelled volume slider in the corner, beside the pause button when there is one. It still starts muted, because browsers block autoplay with sound; `background_video_start_muted: false` turns the sound on at the visitor's first click, tap or key press. The controls are hidden for reduced motion, and their styles and script ship only on pages that use them. Earlier render versions are unchanged.

## 0.3.90

- Publish MCP 0.45.174 with the new block fields `clickable` (container) and `progress`, `markers`, `progress_color`, `marker_text_color` and the event `color` (timeline), and `caption_look` and `caption_tone` (scroll film); existing tool contracts remain compatible.
- Add render version 26: a card in a grid (a container directly in a `core/grid`) whose links all go to one address opens it from anywhere on the card, including its image and heading. The card's own link is stretched over the card, so keyboard and screen reader users meet the same links as before; buttons in the card keep working, and the card shows a focus outline while its link has keyboard focus. Cards with links to several addresses, form fields or embedded players stay as they are, and `clickable: "off"` turns it off for one container. The editor canvas still selects the block under the pointer.
- Render version 26: a timeline can fill in as the visitor scrolls (`progress: "scroll"`): the line fills with colour as each event passes the middle of the screen and each marker fills when reached, with the browser's scroll-driven animations and no script. Without them, with reduced motion or on a site with reduced motion it shows filled. `markers: "number"` shows step numbers in larger circles. `progress_color`, an event's `color` and `marker_text_color` set the colours; site CSS can set `--timeline-progress` and `--timeline-marker-1` to `--timeline-marker-3`.
- Render version 26: the before/after divider moves to where a finger taps or a mouse presses on the images and follows a sideways drag, also on iPhone and iPad, where only the range's invisible thumb could move it. Swiping up or down still scrolls the page, the arrow keys still work and the knob is at least 44px.
- Render version 26: a scroll film's captions can be large headlines in the heading font straight on the film (`caption_look: "headline"`, up to 7rem, without the dark panel, also in the still version without script or with reduced motion), and `caption_tone: "dark"` sets captions in the site's text colour for a light film. The default stays the white panel.
- Stop a publication instead of publishing empty app components. When an app's default markup call fails, the publication now retries a transient failure (name resolution, connection, timeout, HTTP 408, 429 or 5xx) up to three times within about six seconds. If a mount still has no markup and the previous publication has none to reuse, the publication fails before anything goes live with `extension_default_markup_unavailable`; `job.error` names the app, component, page and cause and `job.failure.missing_extension_markup` lists the mounts. Before, such a publication succeeded with a warning and the components stayed empty. A successful publication's output is unchanged.
- Give the organization's public media bucket a read-only CORS rule (`typeroll-public-media-read`: GET and HEAD from any origin without credentials, the `Range` request header, and `Content-Range`, `Content-Length` and `Accept-Ranges` exposed), so pages can read media with `fetch()`, such as the scroll film's whole-video download on iOS. Before, only sites with live content had a rule, and a scroll film on the media host fell back to streaming. Typeroll adds the rule first in the bucket's policy when the media host is set up and when a site's media is published, keeps every other rule, and writes only when it is missing or different. A media file already in Cloudflare's cache gets the header once its cached copy expires or is purged.
- Render version 26: key figures take the text colour of a section or container that sets one (`text_color`) instead of the theme's primary colour, so white text over a dark background or video has white figures too. A figure colour of their own (`value_color`) and the `cards` look keep their colours. A section with its own text colour carries `data-text-color`.
- Sites change only when they upgrade, with one fix that applies to every render version when a site is next published: a scroll film with a video keeps its still image until the video has painted a frame. iOS Safari reported a seek as done before it had decoded anything, so the film showed only its dark background on iPhone. The film now starts the decoder with one muted play and pause, and Safari, or a browser whose first seek paints nothing within 1.5 seconds, downloads the whole video before scrubbing it; if that download fails the video streams as before.

## 0.3.89

- Publish MCP 0.45.173 with clearer descriptions for `install_extension` and `call_extension_admin`; existing tool contracts remain compatible.
- Show app components in previews. Preview links and revision previews now ask the app for the markup of its component mounts, as a publication does, so morphing shapes, Lottie animations and parallax layers are visible before publishing. When the app does not answer, the mounts stay empty and the preview shows an `app-markup-unavailable` notice. The editor canvas still shows the placeholder.
- Name the release that was asked for when an Extension cannot be installed, and say that it takes a release version such as 1.2.0, not a site version such as `main`.
- Stop the workspace's `trlib` binding from filling or checking `version` on tools where it names an Extension release or a package (`install_extension`, `activate_extension_release`, `publish_extension_version`, `set_extension_version_lifecycle`, `export_block_types`). Before, it replaced the release with the site version, such as `main`.
- Record each source video's role in the migration workflow, and send large and background videos through a video Extension.

## 0.3.88

- Let a file reach an upload link: the PUT to `/upload/{id}.{secret}` no longer needs the portal's Origin. Agents sending it with curl and the link's own page (which sends `Origin: null`) were refused with 403 by the CSRF check. The secret in the address is the authorization; other methods still need the portal Origin.

## 0.3.87

- Publish MCP 0.45.172 with `create_upload_link` and `get_upload_link`; existing tool contracts remain compatible.
- Add upload links: a single-use address on the portal that takes one file into a site's media library. The person opens it and drops the file there, or an agent whose environment cannot reach the storage host sends the file to it with a PUT. Typeroll checks the file's sha256 before storing it, and the link reports the media id. This is the way in for a picture attached in a chat, which has no public address.
- Say in the MCP upload tools when to use an upload link, and in `trigger_deploy` that a publication takes every saved change of the version: publish one page while a larger change is under way by keeping that change on a branch.

## 0.3.86

- Publish MCP 0.45.171 with the new block field `hover_zoom`; existing tool contracts remain compatible.
- Open a record of a content type with an address prefix (`/artiklar/{slug}`) in the editor at that address. Before, an imported record without a stored path showed "No page at" in the canvas.
- Give the AI chat's preview links to such records their content-type address too.
- Add an "Add to ChatGPT" button to AI connections. It copies the endpoint and shows the steps, since ChatGPT has no link that fills them in.
- Add render version 25: a block's own text size (`font_size_px`) wins over the size of the style it uses. Before, the style's size won.
- Render version 25: containers, images and post cards can zoom their image on hover (`hover_zoom`, in percent). The image grows inside its frame while the box and text stay still. It also zooms on keyboard focus, and never with reduced motion.
- Render version 25: background images of sections, containers and calls to action load as the smaller AVIF and WebP versions that image blocks use, sized for phones and larger screens, instead of the uploaded original. The first section's background is preloaded in that version.
- Sites change only when they upgrade.

## 0.3.85

- Publish MCP 0.45.170 with the new block field; existing tool contracts remain compatible.
- Add render version 24: navigation links can align their links and group label to the start, centre or end (`link_align`), per screen size, so a footer column can centre every line on phones. Before, links in a column always sat at the start. Sites change only when they upgrade.

## 0.3.84

- Publish MCP 0.45.169: `date_published` in `update_page`, null removes an own palette colour, `set_site_fonts` may load only some roles, and the launch report lists content types without a template. New tools: `list_integrations`, `update_integration`, `install_integration` and `remove_integration`. Existing tool contracts remain compatible. The migration recipes for WordPress, Astro and multisite are shorter and point to the starter.
- Stop a publication when a published page, global block or used template refers to a global block that does not exist, instead of leaving the place empty. A global block that exists as a draft is a warning. Dry runs and the publication plan say the same.
- Name the missing content when a preview cannot be made, and answer 404 for an unknown block type.
- Give images in signed previews and the editor canvas the same markup as in publications, so that a preview shows a wrong size or crop before the site is published.
- Add render version 23: `{{page.x}}`, `{{item.x}}`, `{{props.x}}` and `{{content_type.x}}` also work among other text in text, long text, link and email fields. Sites change only when they upgrade.
- Render version 23: every colour of a site's own palette (such as `blush`) is written as `--color-blush`, and colour fields of blocks accept its name, so a container or section background `"blush"` shows. Settings refuse an own colour with an unusable name (not lowercase letters, digits and underscores, or a CSS colour name such as `teal`) or value; `null` still removes one. Block writes no longer warn about such a name once the site is on version 23.
- Render version 23: in a container with the article rhythm, `heading_before_px` and `heading_after_px` decide the space before and after its headings, also when the container is semantic (a flowing `article`). Before, the gap between blocks and the heading block's own space were added, so a heading set to 24px had about 90px above it. Without these values the spacing is unchanged.
- Render version 23: in a container, `heading_before_px` and `heading_after_px` set only from a larger screen size (`{ "desktop": 24 }`) apply from there; smaller screens keep the heading space of a container without them. Before, the first value set also applied on phones, where a flex article container then lost its gap.
- Render version 23: site styles accept a colour of the site's own palette by its name (`"background": "blush"`), in the base, hover and each screen size, and check contrast with its value. A name the site does not have is still refused.
- Render version 23: the root element of a site block type written as a template gets `data-block="<name>"` when the template sets no `data-block`, so its styles (scoped to that attribute and `:scope`) apply. Validating, creating and updating such a type warn on every version when its styles would match nothing at the site's render version.
- Document the render version 23 options: responsive `min_height`, article heading spacing, `icon_position`, share button `variant` and `shape`, `empty_state_align`, own palette colours and the large-text contrast of named sizes.
- Render version 23: a section's `min_height` can differ per screen size, like other responsive settings.
- Render version 23: a list's empty-state message can be centred or right-aligned (`empty_state_align` on `core/page_list` and `core/repeater`).
- Render version 23: share buttons can be filled in each service's colour with a white symbol (`variant: "brand"`; email and Copy link use the primary colour) and be round, rounded or square (`shape`).
- Render version 23: a button can show its icon before the label (`icon_position: "before"`), such as a document symbol before "Download".
- Check the contrast of a style with a named text size (`xl`) or a fluid size at that size, so large text needs the large-text level (WCAG 2 3:1). Before, such a style was checked as 16px text, and a readable large quote was refused.
- Show email, date and date-time fields in the Page field list.
- Gather third-party tools on one Integrations page, for pages and for forms. A site connects a tool once, and forms then use it without a key of their own. Each tool is a description file, and an organization can add its own without a release (`install_integration`). Tags of existing tools are unchanged. A saved secret is only ever sent to the hosts that were listed when it was entered.
- Let forms add people to a Mailchimp audience, as the first tool for forms.
- Warn about an unknown icon and about a flow container whose background is not shown. Add the quote icon.
- Warn in the launch report when many pages of one content type repeat a layout without a template.
- Add a six-step migration to the starter, driven by the migrating agent: skills for Claude Code and Codex from one text, a `CLAUDE.md`, and small helper scripts. The scripts save every old page with pictures, hand out exact text, write the pages the agent made as drafts, and compare the result; none of them judges or converts content. The agent answers for every page before any page is made, and says what it compared for every new page. Each step saves its result, and the owner approves the content model and the prototype before the work goes on.
- Warn in `create_page` (`repeated_page_without_type`, `repeated_layout_without_template`) when new pages look like a series without a content type or template.
- Let parallel calls in the starter's MCP helper wait for each other.
- Let a migration make every redirect itself: skipped and moved pages, the old site's own redirects (aimed at the new spelling of their target) and addresses with characters Typeroll cannot take, which get a safe address. Redirects are checked in the prototype and written in the import, all or nothing. Gone pages get none; both slash forms are served by the site.
- Create every content type the owner approved in a migration model, also one without pages yet.
- Copy a file the media library refuses in a migration from the agent's machine instead: a shorter name, pictures at most 2560 px wide and films under 24 MB (`media_fit.py`, ffmpeg). The reason is shown when that fails too.
- Copy MP4 and WebM films from an address, as the media library already accepted them. The organization's transfer Worker updates itself.
- Keep a file's extension when a long name is shortened, so a long PDF name is no longer refused.
- Let preview links show draft pages and records in lists (`drafts_in_lists`), so a site made of drafts can be checked before anything is published.
- List parts from other sites (badges, widgets) and pictures with clickable regions in the migration inventory (`outside`), and model fields no page fills (`empty_fields`).
- Find reserved field names before a migration model is approved, let migrated fields accept imports, say why a page was not written, wait out the request limit, and keep the approved model unchanged when a page is noted again.
- Give a section the background picture styles also when a template binds the picture (`{{page.hero_image}}`).
- Remove `field: "body"` from the page content slot in composition starters; the slot has no such field.
- Offer a site's own colours by name in the editor's colour fields from render version 23; a name the site does not have stays an unknown colour.
- Load the portal's own fonts (Geist and Fraunces) from the portal instead of Google.
- Show the catalog in the font picker with small bundled samples, and load a chosen family in the picker and the settings previews through Typeroll. The browser no longer contacts Google in the portal, except in previews of a site that chose Google delivery. Published sites are unchanged: fonts are copied into the site unless `delivery: "google"` is chosen.

## 0.3.83

- Answer build claims without opening the whole frozen source. On large sites that could exhaust the memory of the process that answers claims, and the publication failed with `coordinator_503` or a lost build connection.

## 0.3.82

- Say after every save in the portal when visitors see the change, with the choice to publish now or make more changes. Drafts, removed content, other versions, lists that update without publishing and people who may not publish get their own wording.
- Ask about unsaved edits also when publishing from Overview, as the Publish menu does.
- Keep the browser's Back button working when a typography, style or block type preview updates: previews no longer add steps to the history.

## 0.3.81

- Publish MCP 0.45.168 with `own_page` on page tools; existing tool contracts remain compatible.
- Let visitors filter lists of records with menus or buttons (`visitor_filters`), with the choice in the page address and an event for site scripts. Lists are complete without JavaScript.
- Show upcoming or past records by a date field (`date_condition`), checked in the visitor's browser, and hide the whole section when the list is empty (`hide_section_when_empty`).
- Let a record do without its own page (`own_page: false`): no address, page, link or sitemap entry.
- Update lists without a publication (`live_updates`): a record saved on main reaches the live list through a public file beside the live snippets, rendered with the published design and cleaned again in the browser. Records with their own page enter at the next publication. Publications warn about a list that cannot be live.
- Add the Share buttons block (`core/share_buttons`): plain links and Copy link, no vendor scripts.
- Give filter buttons a style field (`filter_button_style_id`).
- Fix two build agents starting with the same sign-in at the same moment after a killed one (Build Agent 0.1.1).
- Fix published images that collapsed to nothing when their width is automatic, such as logos, and background images that did not cover their block.

## 0.3.80

- Publish MCP 0.45.167 with the build agent management tools; existing tool contracts remain compatible.
- Give a build agent's step back once, to the cloud engine only, when its container exits or is killed or its lease expires (sleep, lost connection, crash or revocation), instead of failing the publication.
- Log one fixed-shape `build_runner_usage` line when a step is claimed and when it completes or fails: build method (`agent`, `cloudflare`, `github`), engine provider and revision, executor source digest prefix, Node version, negotiated capabilities, Core version, attempt and duration, plus a build agent's release, platform, architecture and sandbox (`bubblewrap` or `container`). No content, credentials, URLs or personal data.
- Require a minimum Typeroll Build Agent release: agents send `Typeroll-Build-Agent-Version`; heartbeats answer `min_version`, `latest_version` and `update_required`, an outdated agent's claims answer 426 `build_agent_update_required` and it never holds a step back from the cloud engine.
- Add local build agents: the Typeroll Build Agent app builds an Organization's publications on a member's own computer (macOS, Windows or Linux) in a Linux container, through the existing pull-based runner protocol and the attempt-scoped grants engines already use. It never receives Cloudflare, GitHub or storage credentials. Contract: `docs/local-build-agents.md`; guide: Build on your own computer.
- Add the OAuth scope `build_agent` to the portal's authorization server. Its consent screen asks for the password after an older sign-in and lets an Organization owner or admin approve an Organization agent, or a Site administrator one Site's agent (through an enforced role with the Site `admin` permission), from a loopback callback only. The grant is a read-only personal connection limited to that Organization, its single access token has its own audience and is accepted only by `POST /api/build-agents`; MCP and the API refuse it, and the registration endpoint refuses MCP tokens and API keys.
- Register agents at `POST /api/build-agents` and authenticate them with `Authorization: Agent <id>.<secret>` (hashed, compared in constant time, per-agent rate limits) for `POST /api/build-agents/{id}/heartbeat`, `GET /api/build-agents/{id}/queue` and claims with `provider: "agent"` on the runner endpoint. Agents claim only queued `publication`, `static_verification` and `media_preparation` steps of the Sites they may build, up to their concurrency (1–8), and may give a step back with the new `release` runner action. Revoking an agent, its sign-in, or the approver's membership or role stops it at its next heartbeat or claim.
- Add Organization `local_builds` settings (`enabled`, `sites`: `all` or a list of the Organization's Sites, `fallback_ms` 15–600 s, default 60 s) to `GET/POST /api/v1/publishing/builds` (action `local_builds`), Publishing → Builds and MCP (`set_organization_local_builds`), and agent management for owners and admins at `GET/DELETE /api/v1/publishing/build-agents[/{id}]`, the new Build agents card and MCP (`list_organization_build_agents`, `revoke_organization_build_agent`).
- Keep a queued step of a Site enabled for local builds for agents while one that may build it is online with a free slot: the cloud engine is not dispatched or prewarmed and its runners leave the step alone until `fallback_ms` after it was queued, when the publication's existing recheck dispatches the cloud engine. The queue reports `waiting_for_build_agent` with `fallback_at`. Claimed agent steps are never cancelled, agent claims never count toward dispatch attempts or as a provider runner serving another step, and steps running on agents no longer delay other Sites' cloud dispatches. Engine claims and their responses are unchanged.
- Record the build agent that claimed a step on the step and on its publication job (`runner`), list it with active builds and show "Built on" in deployment history.
- Keep local build agents away from the Organization's shared dependency cache: an agent claim never restores it or binds a cache lease, `dependency-cache-upload` for an agent's step answers 403 `build_agent_cache_write_refused`, and an agent's `dependency_cache_*` fields on `complete` (install-graph and legacy) are ignored.
- Mark render and asset cache pointers that an agent's build writes with `writer: { type: "agent", agent_id }`; cloud engine claims ignore them as if missing, agents may use any, and revoking an agent deletes the pointers it wrote.
- Require role enforcement for Site build agents approved by members who are not Organization owners or admins: their role must carry the Site `admin` permission, at approval, registration and every heartbeat and claim. Without role enforcement only owners and admins approve build agents.
- Make an agent's `release` give back the claim's attempt and keep the step's original queue time, so it does not restart the agent hold; the second release of a step by agents makes it cloud-only, and the publication job's `runner` is reset.
- Never keep a build agent's runner warm: `keep_warm` on an agent's completion is ignored (no `warm_verification`) and `warm-claim` for a publication an agent built returns null.
- Keep a build agent signed in without a time limit. Organization owners and admins can deactivate an agent, which stops its builds at once and keeps its sign-in, and activate it again: Build agents card, `POST /api/v1/publishing/build-agents/{agent_id}` and MCP `set_organization_build_agent_active`. Revoked heartbeats now name their `reason`.
- Build on an agent only inside bubblewrap with its network rules: an engine that cannot start them builds nothing, and the app probes it again every 30 seconds. Also reject multicast, reserved, benchmark, protocol-assignment and IPv4-carrying IPv6 ranges, and the computer's own addresses.
- Stop a step an agent is building as soon as its approver loses the role or its sign-in ends, at the next lease call; signing out in the app revokes the agent (`POST /api/build-agents/{agent_id}/sign-out`).
- Make the app-managed macOS runtime work: short VM folder, build context on stdin and name lookups. Package Linux with a valid name and its libraries, and name release files so that automatic updates find them.
- Run the build agent without a window on Linux servers: an archive with its own Node runtime, sign-in with a browser on another computer, and `service install` for a systemd user service. Command line sign-out revokes the computer.
- Give the build agent's window the portal's look, the Typeroll logos and app icon, and the T-wheel animation while work is in progress.
- Close Better Auth's unused `/api/auth/verify-password`, which checked passwords outside the shared attempt limit, and refuse a password change whose session cannot be read.
- Always block all of a computer's public addresses from build code, also on servers with many addresses or with public ones on the loopback interface; more than 256 public addresses stop builds.
- Document the accepted residual risks of local build agents: transfer grants issued before revocation stay valid until their short expiry, images an agent prepared stay in use, and a self-reported ready state can delay the cloud fallback by at most `fallback_ms`.
- Ask before JavaScript from outside the Site is added: importing a package, creating a Site from a template, inserting a collection entry and pasting blocks answer 400 `package_scripts_confirmation_required` with `details.scripts` until the request says `allow_scripts: true`. Previews, `copy_blocks` and `read_collection_entry` list the scripts; the portal shows them and asks. MCP `import_package`, `create_site`, `insert_from_collection` and `paste_blocks` take `allow_scripts`.
- Derive the transport compression rule `ref` from the Organization and the Site, so Sites of different Organizations in one Cloudflare zone never share a rule. A Core 0.3.79 rule for exactly the Site's hosts is moved in place; any other rule is left alone.
- Keep `no-transform` on images, video, audio, fonts, PDFs and downloads of a compressed host, stay within the Pages limit of 100 header rules, and read the rule once more before the deployment goes live: a changed rule is reported as `degraded` (`rule_changed`), also in deployment history.
- Send at most six media delivery requests at once and start each deadline only when its request is sent, so a large library is not reported as unreachable.
- Retire a Site's media delivery receipts when published media is removed, and prepare a Site's media in full again after a build that reused an earlier preparation failed in its media step.
- Negotiate narrowed media grants by the frozen renderer's prepared-entry format, so an older engine or renderer never misses an object it needs.
- Match Cloudflare Web Analytics sites by zone and `*.` wildcard, and answer 200 with `setup.code: "analytics_site_disabled"` when Cloudflare has turned the saved site off.
- Confirm the password in the same form, instead of signing in again, to create an API key or personal token or approve an MCP connection or build agent more than ten minutes after signing in. Accounts without a password are not asked. Organization and Site API keys are now covered too. Wrong passwords are limited per person together with those of a password change, and the consent page keeps the chosen build agent target.
- End personal API tokens and MCP connections on every password change, make each refresh token work once, with one minute to repeat a request whose answer was lost, and limit sign-up notices to one per address and hour.
- Give the editor canvas its own preview origin, accept inline edits only for fields marked editable, and rewrite preview links with an HTML parser instead of a pattern over the raw tag.
- Require Site admin permission to publish a media file and the owning Organization to select a Site's hosting group; hide the owner's actors and other Sites' builds from shared callers.
- Keep a stored email secret only while its provider and other settings are unchanged (`email_secret_required`), require an owner's personal connection to change the Organization email account, limit test sends to one recipient within the daily allowance, and check ungrouped bulk mail against the opt-out group `default`.
- Accept the unsubscribe confirmation from its no-referrer page, count one autoresponder budget per mailbox however the address is written, and choose server-side conversions by the Site's stored render version.
- Bind each `portal_admin` proof to one request with `method`, `path` and `body_sha256`; apps that ignore the claims keep working.
- Own Bulk Redirect overflow by Site and Version, and remove entries of deleted Sites, deleted Versions and released hosts.
- Leave out redirects whose path contains whitespace or a control character from `_redirects`, and skip them during WordPress migration with `redirects_skipped_invalid`.
- Bound multipart package uploads by parts and header bytes, and hold packages from read-only callers in memory (at most 16 MB).
- Audit what the desktop build agent ships as part of the release.

## 0.3.79

- Publish MCP 0.45.166 with the updated Analytics setup and readiness descriptions; tool request and response contracts remain compatible.
- Send published HTML compressed on a Site's custom website host when the hosting connection grants the new optional Cloudflare scopes `config-settings.read` and `config-settings.write`. Typeroll keeps one Configuration Rule per Site in the host's zone (`response_body_buffering: "none"`, identified by its `ref`), reads it back exactly and only then freezes `transport_compression` into the publication, whose `_headers` drops `no-transform` for that host alone. Foreign rules are never modified, reordered or deleted; a duplicate, conflicting or mismatched rule, a missing permission or a provider error keeps `no-transform` and never blocks the publication.
- Report the result as `job.transport_compression` (`enabled`, `permission_required`, `unavailable` or `not_applicable`, with a reason code) in deployment history, the API and MCP, and list `transport_compression` among the optional Cloudflare capabilities with the existing **Approve update** flow. Pages.dev addresses, previous and redirect hosts, Version addresses and domain preparations keep `no-transform`. Publications frozen without the field produce byte-identical `_headers`, and exact decoded-body verification is unchanged.
- Check that Cloudflare actually measures a Site's Analytics: creating its Web Analytics site or resolving a pasted token now reads Cloudflare's enabled state and host. A site Cloudflare has turned off reports `analytics_site_disabled` (`update_app` answers 409 with the token saved) and a site labelled with another host reports `analytics_site_host_mismatch`, each with the next step. Published pages keep relying on Typeroll's own beacon; Cloudflare's zone-level automatic injection is not used.
- Add the launch readiness item `analytics_setup` with a `code`: a bounded, read-only live check of the enabled Analytics app's Web Analytics site (`analytics_site_disabled`, `analytics_site_not_found`, `analytics_site_host_mismatch`; a provider or permission failure is a suggestion and never fails the report), and `analytics_events_not_recorded` when Analytics is disabled but still has event rules.
- Report a disabled Analytics app that still has `event_rules` as a non-blocking setup `status: "warning"` (`analytics_events_not_recorded`) in `read_app`, `update_app`, the module card and the Organization's Analytics list: events that installed apps send for those rules are not recorded until Analytics is enabled and the Site published.

## 0.3.78

- Start an updated Cloudflare organization engine's runner while the publication is being frozen and pushed to Git, then let the enqueued step adopt that exact dispatch. The coordinator answers a waiting runner `pending` for at most 75 seconds; older engines, GitHub engines, a due automatic engine update and a busy queue keep the current dispatch path.
- Install the locked static uploader alongside claiming, restoring and rendering in updated engines, and await it only before qualification or the Pages upload. Engines restored to an older runner commit still install it first. Poll a warm verification claim every second instead of every three seconds.
- Remove redundant coordinator provider reads for shared engine publications: the Pages project is read only when a deployment omits its static-only flag, a resumed attempt reuses the already checked deployment for the same identity, and a first finalization creates the deployment without searching history. A resume after saved checks still recovers a lost finalization response.
- Read media share receipts sixteen at a time while full copy downloads remain limited to six.

## 0.3.77

- Publish MCP 0.45.165 with optional negotiated dependency-cache format diagnostics; older reports remain compatible.
- Reuse verified npm installations across source-only workspace changes when the engine negotiates the installation-graph cache. Require exact links to fresh frozen workspaces, exclude script-dependent installations and retain native/archive integrity checks and older engines' source-bound cache.
- Preserve fresh public-media byte checks through same-account credential renewal while retaining current provider authorization, domain checks, origin probes, exact URL/hash matching and the original 24-hour receipt lifetime.

## 0.3.76

- Publish MCP 0.45.164 with the updated shared package; tool request and response contracts remain compatible.
- Keep unchanged routes reusable when a publication records already verified current image variants as aliases. Preserve authored source ordering and retain dependency checks for real variant changes, legacy or moved aliases, custom sources and ambiguous or incomplete proof.

## 0.3.75

- Publish MCP 0.45.163 with the updated shared package; tool request and response contracts remain compatible.
- Prepare new image variants with camera orientation applied and preserve animated originals instead of flattening them. Freeze the image recipe explicitly so older publications and immutable image URLs keep their original bytes.
- Reuse verified private image metadata in previews and smaller editor thumbnails; support authenticated prepared-variant reads through the API and optional MCP diagnostic argument.
- Make choose/upload/preview the primary media-field flow, keep addresses optional, show each verified upload immediately and cap concurrent uploads at four. Recover transient verification failures on the same upload.
- Measure automatic image sizes before early loading and when layout changes, avoiding fallback overfetch while preserving authored image rules.
- Omit a smaller responsive candidate only when a wider variant of the same image and format has a verified equal or lower byte cost; preserve real widths, public files and unknown custom picture sources.
- Assign automatic image loading after Page template and body composition instead of persisting leading-image defaults on saved HTML fragments. Match signed preview to publication while retaining explicit author choices.
- Preconnect one proven external HTTPS origin for the composed body's first high-priority image, preserving existing hints and skipping ambiguous or custom-CORS images.
- Reuse the exact SHA-pinned sandbox package from verified private dependency caches in updated build engines. Keep cold and older-cache downloads, reject corrupt packages, and retain sandbox extraction and host-isolation checks.
- Overlap independent final artifact and optional render-cache uploads after output qualification, draining both before completion or failure cleanup.
- Read independent current Cloudflare domain/DNS and Bulk Redirect configuration in parallel before mutations; refresh DNS after domain registration and retain fresh traffic, ownership and activation checks.
- Obtain the exact Git branch head and parent tree in one validated read while preserving complete tree replacement, blob verification and non-forced concurrent-update protection.

## 0.3.74

- Limit the initial Pages availability probe to proven reusable media files and omit its upload grant when the verified current metadata needs no Pages files. Preserve complete cache validation, cold and legacy fallbacks, final reused-file checks and static-output qualification.
- In partially reusable media windows, let compatible engines request read-only access only for independently verified cache misses. Validate the optional bounded subset without changing preparation, cursors or checkpoints; older runtimes, engines and frozen sources retain full-window grants.

## 0.3.73

- Retry a transient 502/503/504 response once when reading a Pages asset-upload grant, without replaying publication mutations or rebuilding a completed artifact.
- Expose optional bounded media-batching operation counts in deployment build reports; older engine reports remain compatible. Update the shared MCP contract accordingly.
- Skip complete reusable media windows in updated organization engines after a credential-free prepass and independent source/role/storage identity checks; retain bounded grants for cold inputs, icons and required fallbacks. Existing engines keep their compatible path.
- Pass exact compressed render-cache snapshots between renderer processes, serialize retained entries once and reuse immutable dependency hashes within one route-selection pass. Preserve cache format, byte limits, corruption fallback and complete output validation.
- Compute static verification lists together from one authoritative prior read, deduplicate immutable writes and drain all writes before publishing their references. Preserve removals, scope guards, probe budgets and existing job formats.
- Attribute source preparation, repository/Git operations, engine enqueue and awaited scheduling to fixed timing labels without changing publication identity or exposing content.

## 0.3.72

- Update the storage XML parser to 5.12.1 to fix malformed-attribute validation denial of service; retain the current Firebase and storage SDK versions.
- Reuse prepared remote share-image metadata when the frozen redirect-capacity proof makes local fallbacks unnecessary. Verify cold/new inputs, preserve icons and exhausted-capacity fallbacks, and refuse a changed offline redirect budget.
- Preserve unchanged Bulk Redirect mappings without rewriting publication comments; retain current provider-state checks and protect newer ownership from stale rollback.
- Remove redundant shared-build Pages discovery and reuse completed same-job domain preparation while retaining exact candidate/file verification and recovery.

## 0.3.71

- Update the WebSocket toolchain to ws 8.23.1 and Firebase's existing WebSocket driver to 0.8.3, retaining the current Node runtime and Firebase SDK versions.
- Measure individual publication-coordinator operations and cleanup in fixed-label logs, separating measured wall time from unattributed work without exposing content, credentials or provider addresses. Preserve publication results and retries when logging fails.

## 0.3.70

- Reuse byte-verified remote share copies for offline fallbacks, avoiding redundant original/variant downloads while preserving icon inputs and missing/corrupt-copy checks.
- Restore unchanged routes from compact, snapshot-bound cache receipts instead of transferring duplicate HTML through the renderer. Preserve exact output bytes and complete publication validation.
- Report bounded media-role I/O and render-phase timings without media addresses or Page content.

## 0.3.69

- Invalidate prepared media metadata when a PNG/JPEG/WebP is newly selected as a share image, so repeat builds retain the verified local input needed for its share derivative.

## 0.3.68

- Reuse source-bound prepared media metadata and available Pages assets during repeat publications, without repeating per-image receipt downloads. Keep local favicon/share inputs and missing-asset recovery.
- Verify a finished static candidate on the same trusted runner when available; scope its short-lived reservation to the exact publication and retain durable cold-runner fallback.
- Reuse unchanged external-media delivery proofs for up to 24 hours, with current origin probes, source-bound share receipts and connection/domain invalidation; report actual checked and reused counts. Explicit verification and domain changes remain exhaustive.
- Restore bounded, integrity-checked locked npm dependencies captured before site scripts execute, and expose dependency-cache and warm-verification diagnostics.

## 0.3.67

- Bound estimated native regex work before execution, including unanchored repetition and expanded alternative paths; preserve captures and global replacement behavior within the budget.

- Read and write packages as streams, so a package larger than the memory of one request can be imported, exported, added to the collection and used to start a site. An uploaded package and a `source_url` download are written to private storage (the Organization's R2, the platform's private bucket, or the datastore on a portal without R2) as they arrive, read back by range with the manifest first and one media or font file at a time, and removed when the request ends; an export is written there as it is generated and served from there. The limits are 200 MB per package file, 400 MB unpacked, 8 MB for the manifest, 25 MB per media file (the Media library's limit) and 16 MB for `data_base64`; earlier versions accepted a 20 MB manifest and 50 MB media files in a package. A body over a limit is refused with `package_too_large` by its `Content-Length` or as soon as it passes the limit, an entry that inflates beyond its declared size is refused while it is read, and ZIP64 archives are refused. Export refuses a package that import would refuse.
- `.tcblocks` block type packages may be at most 8 MB and unpack to at most 24 MB (previously 50 MB and 200 MB); a larger request body is refused with HTTP 413 before it is buffered.
- Limit package and collection media to the image, PDF and video types the Media library accepts, serve collection files under a sandbox policy, and require http(s) author and licence links. Exports leave out media of other types with a warning.
- Validate site colors and base font size on every write path and when rendering the theme.
- Require a sign-in within the last 10 minutes to create personal API tokens or approve MCP connections. A password reset or a password change that signs out other sessions also ends personal tokens and MCP connections.
- Accept cookie-authenticated writes only from the exact `PORTAL_PUBLIC_URL` origin, and mark cookies secure from its scheme.
- Bound regex search and bulk replace. `PATCH /api/v1/sites/{id}` no longer sets `domain`; use the domain endpoint.
- Apply personal token organization limits to shared sites and MCP site selection, keep owner-only actions with owner keys, and show share recipients only what they need of owner hosting groups and API keys.
- End preview links when a share is revoked or lowered, or when a site or organization API key is revoked, and keep preview media URLs within the documented grace period. Removing a member or lowering their role keeps the preview links, API keys and invitations they created.
- Cap form mail to visitor-entered addresses per site and day, group IPv6 rate limits by /64, and validate reply-to addresses.
- Sign `Content-Type` and `Content-Length` on media upload URLs; `create_upload_url` requires `size` for platform storage.
- Send the WordPress helper key only over HTTPS, clear it when a migration ends, and refuse a host that another site of the Organization uses.
- Extension delegated tokens carry `token_use: delegated_user`; `build_derivation` proofs carry the request body digest.
- Extension installation credentials cannot add or change executable code: a block type's `script` (create, update, validate, preview, package import) or a block field a type declares as code, such as `js` on `core/embed`, in any page, partial, template, block template, content type or composition. They may clear such code or send back the stored value; the refusal is HTTP 403 `installation_code_refused` with the JSON paths.
- Sign-up no longer reveals whether an address has an account: it starts no session and answers the same for an existing address, whose owner receives a notice to sign in or reset the password instead. A new account signs in through its confirmation link.
- GitHub sign-in with a GitHub-verified address takes over a password account with the same address that never confirmed it, removing that password and ending its sessions and personal tokens.
- Portal pages send a Content Security Policy whose `script-src` allows only the portal's own and hashed scripts (and verified Extension native admin modules), and every portal response sends `X-Content-Type-Options: nosniff`.
- Make the check that a host is unused by other sites of the Organization atomic: when two sites save the same host at the same time, one succeeds and the other receives `domain_host_in_use`. A domain typed when creating a site is dropped with a warning, never failing the new site, when another site uses it.
- Custom domain status (`GET`/`POST /api/v1/sites/{id}/domain`, `domain/poll`, `read_domain`, `add_domain`, `poll_domain` and the domain panel) lists `requirements`, the DNS records to add with whether each was found, including ownership records, and `notes`, also for the alias. A hostname waiting for DNS records is pending, not failed.
- Form emails to an address from a submitted field (`to`, `cc` or `bcc` with a `{{field}}`, such as a confirmation to `{{email}}`) no longer append all submitted values; `include_all` is ignored for them and `{{field}}` placeholders in the subject and body still apply. Notifications to fixed addresses are unchanged. The Forms editor shows this on the action.
- Cloudflare Pages projects that build without a shared build engine install with `npm ci --ignore-scripts && npm run build`. Projects created earlier switch to it at their next publication, and the media grant is removed from the project's environment once its build has finished.

## 0.3.66

- Start bounded build-forecast metadata reads alongside source loading, before projecting and fingerprinting large sites. Stop further metadata requests after a timeout and preserve known full-build invalidations.
- Find referenced media across publication source in one pass using the publisher's URL boundaries instead of scanning every Page again for each library address, alias and variant.

## 0.3.65

- Forecast publication reuse from a scoped completed-build receipt and active storage account without waiting for external object storage. Report that object availability is not checked; retain full cache download, integrity and dependency checks in the real build.

## 0.3.64

- Compile redirect matching rules once per publication check and reuse matches for repeated targets. Preserve rule order, captures, loop detection and per-link findings while validating the complete current output, including reused HTML, on existing organization engines.

## 0.3.63

- Keep artifact handoff failures in the artifact recovery phase while recording build timings. Recognize the `complete` phase reported by installed 0.3.62 engines, retain prepared media and retry a timed-out handoff only once. Permanent and integrity failures remain terminal.

## 0.3.62

- Check publication forecasts through a bounded, cancellable storage metadata request without refreshing Cloudflare OAuth.
- Read a hash-bound media index instead of the full frozen source for every media batch, and issue read-only grants after preparation completes. Existing build engines remain supported.
- Verify public media in bounded concurrent groups using streaming SHA-256 checks instead of reading every address sequentially; keep all current-byte and retained-alias checks.
- Record numeric build phase and media transfer measurements; recover older Cloudflare engines' existing media measurements through explicit API/MCP diagnostics.
- Retry transient Extension asset transfers in frozen builds while preserving digest, size and public-destination checks; report aborted transfers accurately.

## 0.3.61

- Retry saving rotated Cloudflare OAuth credentials without repeating the
  successful exchange, and recognize committed writes whose acknowledgements
  were lost. Preserve a durable guard after an uncertain renewal so another
  instance cannot replay the old refresh token.
- Log secret-free refresh exchange and persistence stages with correlation
  identifiers and fixed provider error codes. Distinguish a pending renewal,
  failed save and uncertain outcome from a rejected authorization, without
  claiming that the account owner revoked access.

## 0.3.60

- Keep native Grid column sizing consistent with a selected Style's column gap,
  including responsive gaps and centered partial rows. Grids without a selected
  Style keep their existing spacing.

## 0.3.59

- Let native Grid blocks select container Styles for editable spacing and
  presentation instead of silently ignoring their selected style.
- Keep live website redirect hosts out of separate Version publications and
  repair inherited checks when an older publication checkpoint resumes.
- Publish deterministic, versioned Agent Plugins and Claude plugin downloads
  with checksum receipts. Release reruns verify existing bytes without
  replacing assets. MCP advances to 0.45.157.

## 0.3.58

- Return early Form refusals as JSON to the multipart JavaScript runtime, so
  subscription-upgrade errors are displayed instead of a generic retry message.
  Plain browser form posts continue to receive a readable HTML error page.

- Keep responsive and share-image addresses separate from original-file aliases
  during publication. Repeated publication of WebP/AVIF images no longer tries
  to overwrite a prepared variant with the original bytes; existing public
  files and byte-integrity checks are preserved.

## 0.3.57 (candidate, MCP 0.45.156)

- Support a host policy with unlimited free editing, export and temporary
  previews, with separate publishing, Forms and app entitlements. Expired
  subscriptions return to free editing; reviewed Site app pilots stay scoped.
- Show an explicit non-delivery message after preview form attempts, and explain
  the required account upgrade when a published form cannot receive answers.
  Preview forms never save, send, redirect or report a successful submission.
- Add a shareable preview-link control on the Site overview. Retain existing
  account verification and rate limits without adding usage caps.
- Support browser generic font families as local theme roles without fetching
  them from a webfont provider. Identify workspace API clients and preserve
  plain-text MCP guide and skill responses.

## 0.3.56 (candidate, MCP 0.45.155)

- Add scoped same-Site app invocation (Extension runtime 0.49.0): declared
  operations, admin-approved caller permission and body-bound Core assertions.
  Receivers retain participant, purpose and idempotency policy.

- Reduce preview datastore round trips by sharing reads within each authenticated
  request and loading referenced image metadata in bounded owner batches. New
  requests still validate current content, and publication snapshots remain isolated.
- Reuse the already resolved Extension runtime when deriving preview data.
- Report known full-build invalidations before slow storage checks, keeping
  unchecked cache availability distinct from missing or unavailable storage.
- Freeze publication dependencies offline from the reviewed repository lock.
  Unrelated Core builds no longer resolve newer transitive packages and
  invalidate all rendered HTML merely because the registry changed.

## 0.3.55 (candidate, MCP 0.45.154)

- Qualify Cloudflare Pages against its documented retention of removed public
  URLs. Require the exact verified static candidate, current public-file bytes,
  cache evidence and an uncached 404, then report retained public 200 responses
  as durable `pages_cache_retention` warnings without another build. Keep
  missing candidate proof, wrong current content and unknown responses blocking.
- Show completed cache warnings in the Publish menu, page list, deployment
  history, REST and MCP. Explain that publication does not confirm immediate
  public removal. Document the same policy for Cloud and self-hosted Pages
  publishing, without adding website monitors, Functions or zone-wide purges.

## 0.3.54 (candidate, MCP 0.45.153)

- Preserve reviewed linked-text formatting through durable application queues
  (Extension runtime 0.48.0), including protected retries and receipt recovery.
- Detect aged upstream HTML when the outer cache reports DYNAMIC or BYPASS.
  Bound path-specific recovery and report the stale layer without accepting a
  removed page, waiting for the full timeout or starting another build.
- Restore owner-validated preview collection caching through the production
  timing transport. Reuse frozen content revisions only after validating the
  storage owner's epoch and current content, with bounded shared memory.
- Read referenced preview media concurrently with bounded fan-out. Move legacy
  image-width receipt hydration off the Worker response path and capture widths
  when background preparation completes. Serve originals while metadata is
  unavailable, and measure the responsive-media stage separately.

## 0.3.53 (candidate, MCP 0.45.152)

- Reuse HTML across Core provenance-only updates when frozen rendering source,
  runtime and actual content dependencies are identical. Keep complete output
  validation, changed-code invalidation and removed-route checks.
- Compress render caches within the existing transfer budget, bound decoded
  size, and retain useful routes when a large site exceeds the cache budget.
  Report read/save state, omitted routes, input invalidation and transfer failures.
- Add scoped, time-bounded publication cache forecasts to impact API/MCP and the
  editor. Keep forecasts provisional until actual route dependencies are checked.
- Reuse media preparation after deletions when every remaining immutable receipt
  is proven by the previous verified publication. Older cache-transfer engines
  remain compatible; additional transfer diagnostics use the updated engine.

## 0.3.52 (candidate, MCP 0.45.151)

- Add reusable durable application email queues with explicit review/start,
  pause/resume/cancel, pacing, category opt-outs and receipt reconciliation.
  Preserve protected message identity when dispatch is uncertain.
- Configure campaign allowance and spacing per Site, separately from
  transactional mail. Let Organization owners explicitly share a canonical
  email account with selected Sites; revoke without automatic fallback.
- Expose verified published public facts for external message preparation,
  excluding working copies, private fields and pending proposals. Add owner
  account-management MCP tools and Extension runtime 0.47.0 capabilities.

## 0.3.51 (candidate, MCP 0.45.150)

- Wait for earlier queued or active organization work before requesting a
  shared Cloudflare runner. Keep busy queues from exhausting build-start
  attempts before their turn, while retaining real start failures and queue
  deadlines. No customer build-engine update is required.

## 0.3.50 (candidate, MCP 0.45.150)

- Preserve matching server and browser CSS in the media library and picker,
  avoiding React hydration recovery when opening the media library.

## 0.3.49 (candidate, MCP 0.45.150)

- Reconcile editor, API/MCP, migration, backup and developer media guidance:
  private originals, upload verification, background preparation, readable names,
  alias retention, Pages/Bulk routing, PDF sharing and incomplete deletion.
  Remove obsolete claims of immediate public uploads or synchronous variants.

- Use readable immutable public media names. New uploads default to the media
  root without date folders; explicit folders and WordPress upload-relative
  folders are preserved. Allocate permanent numeric collision names atomically
  and keep old safe public URLs as static copies instead of per-image redirects.
- Map declared WordPress uploads namespaces to the new media host with exact
  filename exceptions. Preserve authored rules and protect live page routes;
  use exact mappings when a safe prefix or dynamic capacity is unavailable.
- Expose the optional public path in file details and document naming, folder,
  replacement and migration behavior for editors, REST and MCP agents.

## 0.3.48 (candidate, MCP 0.45.149)

- Omit equivalent per-file redirect lines already covered by existing patterns
  in frozen publications, retaining authored rules, exceptions, status codes and
  pattern precedence. Document public media URL continuity, the Pages/Bulk
  hybrid, account quotas and staging capacity in the public guides and recipes.
- Keep unfinished imports visible for repair while disabling selection and
  previews. Report media readiness in REST/MCP lists and individual reads;
  pending imports return no file URL and do not count as completed batch uploads.
- Refuse new private media references in Page creation and Page/partial drafts
  until the file is verified, including drafts saved by older releases. Preserve
  existing broken references during unrelated edits so they can be repaired.
- Stop automatic retries when a pending re-import receives a permanent failure,
  preserving its identity and actionable source error. Distinguish files set
  aside from transfers that are still running in Publishing.

## 0.3.46 (candidate, MCP 0.45.148 unchanged)

- Respect Cloudflare's 500-item page limit when reading Bulk Redirect lists.
  Normalize the provider's decoded Unicode and unreserved source bytes before
  comparing staged contents, while retaining encoded reserved delimiters such
  as `%2F`. Preserve every authored rule and keep other Sites' entries intact.
- Cover multi-page lists and the provider's URL presentation in offline
  regression fixtures before activating redirect overflow.

## 0.3.45 (candidate, MCP 0.45.148)

- Publish exact-path redirect overflow with account-scoped Cloudflare Bulk
  Redirects, retaining slash aliases, destinations and statuses. Stage shared
  lists before replacing Pages output, verify activation and public redirects,
  and restore only the affected publication on domain rollback. Keep sites
  static and customer-owned rules intact; report missing consent and quotas.
- Skip the preparation pass when a completed previous publication proves an
  unchanged media scope and recipe. Continue normal materialization and byte
  verification, including on older build engines.
- Fix phone date-field overflow with shrinkable form fields, bounded border-box
  inputs and the WebKit date appearance reset. This corrects the intended
  layout across existing render versions; update their reference output.
- Add responsive theme-level `footer_min_spacing`, including for zero-padded
  final containers, with an intentional Page edge-to-edge opt-out.
- Explain provider-blocked preview embeds visibly, resolve PDF aliases to
  private preview media, and open files in isolated new tabs without an opener.
- Add bounded batch media deletion with per-item results and explicit protected
  file owners/URLs. Overlap independent storage lookups and object removals.
- Recognize legacy prose font size in pixels and paragraph spacing in em;
  prefer canonical pixel fields without converting units or dropping values.
  This restores intended imported presentation on existing render versions.
- Preserve existing Page block heading anchors when text changes. Explicit ids
  and null regeneration remain available; prose/HTML still report anchor changes.

## 0.3.43 (candidate, MCP 0.45.146)

- Report the observed live publication separately from final verification, in
  the portal, history and deployment API. Never infer live state from an upload.
- Retry definitively stopped verification starts with bounded backoff and a
  queue deadline, without duplicating uncertain or running provider attempts.
- Resume missing candidate verification for already-served output through the
  existing retry API, without rebuilding, uploading, changing DNS or applying
  later edits. Reject superseded publications and preserve identity checks.

## 0.3.42 (candidate, MCP 0.45.145 unchanged)

- Exclude deleted and unused media history from new publication manifests,
  including domain-only publications, before older build engines receive them.
  Keep aliases of referenced library files and reject genuine deleted references.
- Stop transient background media preparation after three automatic retries,
  preserving an actionable failure instead of repeatedly consuming build slots.

## 0.3.41 (candidate, MCP 0.45.145 unchanged)

- Support operator-configured isolated preview origins per Organization, Site
  and Version, with signed read-only links and exact-origin editor messaging.
- Keep portal-origin previews opaque, reject portal/auth/write routes on preview
  hosts and prevent session cookies or service workers on the preview surface.
- Add preview-only external embed help, including collapsed iframe guidance,
  without claiming that third-party content loaded or bypassing consent.
- Add optional self-host wildcard routing and document DNS/TLS qualification.
  Separate-origin previews remain disabled until configured by the installation.

## 0.3.40 (candidate, MCP 0.45.145)

- Commit saved Pages, revision snapshots and guarded draft cleanup together;
  the changed-field probe uses 12 storage calls / two commits instead of 18 / five.
- Revalidate bounded preview collection caches at the storage owner on every read,
  transferring unchanged libraries as version tokens. No HTML or auth is cached.
- Coalesce editor preview refreshes and avoid reloading the visual canvas for
  head-only metadata; HTML autosaves send only changed fields.

- Add opt-in responsive site footer spacing using space tokens or explicit px,
  shared by static output and previews. Explicit final-block spacing wins,
  including zero; historical layouts remain unchanged until opted in.
- Page metadata can deliberately meet the footer edge to edge. Layout saves
  warn about text/form endings with explicit zero bottom spacing, with block
  and breakpoint locators, without blocking Save or slowing field-only edits.
- Expose the settings and Page choice in the portal, API, MCP, publication
  projection and package exchange; document them in guides and starter QA.

## 0.3.39 (candidate, MCP 0.45.144 unchanged)

- Preview navigation uses native browser history and server-rendered frame URLs
  so Back and Forward preserve scroll instead of replacing the restored frame.
  Fragment navigation and the scoped Extension bridge survive history traversal.
- Preview rendering reuses route input reads, overlaps independent content reads
  and signs private media URLs with bounded concurrency without duplicate reads.
  It does not cache content or authorization across requests.
- Authorized preview responses include phase and storage timings to distinguish
  route/content reads, rendering, media, fonts and app derivation.

## 0.3.38 (candidate, MCP 0.45.144)

- Page saves reuse document reads within the write, while conditional writes still
  check current storage. Field-only updates skip unchanged body/template and route
  work. Revision snapshots remain synchronous; optional old-history pruning runs
  after the response on Workers. The synthetic field-save probe drops from 50 to
  18 storage transport calls; this is not a production latency claim.
- Batch Page writes keep result order with four concurrent writers, reject duplicate
  Page IDs before writing, and do not load the block registry for field-only patches.
- Authenticated Page read/save responses include Server-Timing and a timing ID.
  Slow requests log phase timings, storage RPC waits/counts and transaction conflicts
  without customer content or credentials; detached maintenance is excluded.
- Site administrators can use `replace_media` with a dry run to point a library item
  at another ready file on the same Site. All-version previews and future normal
  publications resolve the replacement without saving Pages. Page-specific alt text
  stays unchanged; frozen domain rebuilds retain their original media.

## 0.3.37 (candidate, MCP 0.45.143)

- Back in a preview link returns to the previous page in one step on iOS
  Safari and in-app browsers too. The review wrapper used to move its framed
  page with `location.replace`, and WebKit still recorded a history entry for
  the frame alone, so Back reloaded the same page first. Each page now opens
  in a new frame. A new frame's first load never enters the history, so the
  wrapper's address is the only entry for each page.
- Render version 22: a Post card with `whole_card_link` on links the entire
  card also when it shows an action label such as "Read more", because the
  label goes to the same page as the title. Clicking anywhere on the card
  opens the page, and the title and label stay links for keyboard and screen
  reader users. A download link or an unlinked title still keeps separate
  links. Up to render version 21 an action label turns the whole-card link
  off, as before.

## 0.3.36 (candidate, MCP 0.45.142)

- `get_publication_plan` (`GET /api/v1/sites/{siteId}/publishing/plan`) gives
  one read-only answer before publishing. It reports:
  - `verdict`: `ready`, `ready_with_notes` or `blocked`;
  - `blockers`: setup, a build engine whose Node.js is too old, a
    publication of the site already running, or content that cannot be
    compared;
  - `notes`: the engine is updated first, images are still being prepared,
    other builds go first, or every page is rebuilt;
  - `steps`: what is left, in order, each with its tool;
  - `estimate`: from the site's last successful publications;
  - `build_engine` and the full impact comparison.
  The plan starts nothing. The Publish menu shows its blockers, notes and
  estimate.
- Configuration changes in `get_publication_impact` name what changed. Each
  changed configuration entry lists `details`, the setting paths that
  changed:
  - Technical settings the built site publishes (extension versions and
    endpoints, form endpoints, apps, addresses) show before and after values.
  - Site settings show only the path, because their values can hold anything
    the owner typed.
  The entry also lists `changed_by`, the records that changed after the
  baseline was published:
  - an extension version its developer published and the installation uses
    automatically;
  - installation and app changes;
  - extension audit events;
  - API and MCP writes;
  - endpoint addresses derived from the Typeroll installation.
  Sources carry times and actor ids, never request bodies or IP addresses.
  A baseline published before this release has no recorded paths and says so
  (`details_unavailable: baseline_predates_details`). The Publish menu lists
  the paths and sources under each configuration change.

## 0.3.35 (candidate, MCP 0.45.141)

- A publication no longer builds on an organization build engine whose
  Node.js cannot build this Typeroll. Before, an engine left on Node.js
  22.23.1 (for example after a failed automatic update restored it) took the
  build about seven minutes into Astro before failing with
  `rendering_build_process_exit_1`. Now publishing readiness refuses the
  publication up front with `build_engine_update_required`, naming the
  engine's and the required Node.js version, unless automatic engine updates
  are on. With automatic updates on, the publication waits for other builds
  and updates the engine first, instead of skipping the update. If that update
  fails and the old engine comes back, the publication stops before building
  and says why.
- `read_organization_build_engine` reports the Node.js version builds run on
  (`node_version`, from the engine configuration) and the one this Typeroll
  builds with (`required_node_version`). The saved engine document kept the
  version of its first setup, so an updated engine still read 22.23.1.
  `get_publication_impact` adds `build_engine` with both versions,
  `update_reason`, `auto_update` and `blocks_publication`.
- After a failed engine update restores an engine on an older Node.js, its
  status no longer says that publishing "works as before".
- A stale-revision `409 build_settings_changed` from build engine setup, check
  or provider selection carries `details.current_revision` to retry with.
- A dry run no longer reports only "source verified" when the real publication
  would be refused. It checks what the publication would be refused for or
  slowed by now: build setup, the engine and its Node.js version, and image
  preparation. The result is recorded on the job as `build_outlook`
  (`would_fail`, `blockers`, `notes`, `build_engine`). When the publication
  would be refused, the job sets `would_fail: true` and its phase starts with
  "publication would fail:" and the reasons. The job itself still succeeds,
  because it validated the source and a site's publishing may not be set up
  yet.
- An engine update's verification build is retried once when handing over its
  artifact timed out or build storage refused it, as publication builds
  already were. Before, one dropped hand-over (`transfer_timeout`) discarded
  the update and restored the old engine.

## 0.3.34 (candidate, MCP 0.45.140)

- Builds run on Node.js 22.23.5 (was 22.23.1), and Astro is 7.4.12 in the
  portal, site template and documentation (was 7.3.3). This fixes
  GHSA-mh32-jxcr-mh9f and GHSA-r3h5-4585-7x3w, whose temporary approvals are
  removed; so is the `uuid` approval, which no longer matched any installed
  package. The dependency audit now runs with no approvals.
- An organization build engine installed by an earlier Core runs Node.js
  22.23.1 and reports `capability_missing` (`build_engine_update_required`):
  with automatic engine updates on, the next publication updates it first;
  otherwise publishing waits for **Update build engine**. Engine
  configurations record `node_version` from now on. Background image
  preparation waits for the update instead of failing rounds on the old engine.
- A Cloudflare Pages project that builds publications itself gets
  `NODE_VERSION` set to the build runtime before each build, so projects created
  by earlier releases do not build the new template on the old runtime.

## 0.3.33 (candidate, MCP 0.45.140)

- Lazy images load before they are scrolled in. Published pages and previews
  start each `loading="lazy"` image when it comes within two screen heights
  (an inline IntersectionObserver with the document as root, so it also works
  in the framed preview), instead of at the browser's own, often late,
  threshold. The first image is still loaded at once with high priority.
- Preview images are the published ones. A review preview gives each prepared
  private image the publication's `<picture>` with AVIF and WebP sizes from
  its prepared variants (`/preview/{siteId}/media/{id}?variant=w640.avif`),
  `srcset`, dimensions and loading rules, instead of the full original. The
  browser keeps these files for up to an hour within the link's validity, so
  the next page does not download them again. Images not prepared yet keep the
  original file. No image is prepared again for this: an image stored without
  dimensions takes its width from its preparation receipt, read once and kept
  as `prepared_width`.
- A preview `frame_url` opened on its own in a browser tab no longer swallows
  every click. Its bridge, which hands clicks to the review wrapper, now stays
  out when the page has no parent window, so links open the matching review
  (`url`) pages. In the wrapper and in editor iframes nothing changes, and
  screenshots of `frame_url` render as before.
- The review preview (`url`) keeps a cookie banner answer for the rest of the
  session. The sandboxed frame has no cookies, so the banner came back on every
  page; the bridge now hands the answer to the review wrapper, which carries it
  like `?consent=` to every next page, Back and a reload (also on sites that
  reload after the answer). "Reject" counts as necessary cookies only.
  Published sites are unchanged.
- `get_preview_link` and `POST /api/v1/sites/{siteId}/preview-link` return
  `frame_url` (and `frame_limitations`) only with `include_frame_url: true`.
  The default response has just `url`, the review address to give people, so a
  link handed on from it always works. Agents that screenshot `frame_url` add
  the flag; the design-review, edit-site and upgrade-rendering skills do.

## 0.3.32 (candidate, MCP 0.45.139)

- A queued build step no longer fails with `shared_runner_start_failed` while
  the organization's build account is busy. Shared Cloudflare runners take the
  organization's next step, not necessarily the one they were started for; a
  dispatch whose runner served another step now waits its turn instead of
  counting as a failed start. Only a dispatch after which no runner claimed
  any step counts toward the limit. Steps record `claimed_at` for this.
- Background image preparation cancels the queued step of a round it starts
  again. Before, each passing stop left the old step queued for up to six
  hours, where runners could still take it, so a busy organization's queue grew
  with steps no round would read.
- The release journeys follow the queue contract: time a step waits for a
  runner (`build_progress.queue`) no longer counts against their working
  budget, and a stop says whether the job was waiting in the provider's queue
  or working, with the platform's own expiry.

## 0.3.31 (candidate, MCP 0.45.139)

- `template/page_featured_image` takes new settings on every render version:
  `alt_field` (the page field with the alt text, for example
  `featured_image_alt`; empty falls back to the page title), `loading`
  (`auto`, `eager` with `fetchpriority="high"`, `lazy`), `aspect_ratio` per
  screen width and the ratio `21:9`, `max_height_px` per screen width, and
  `mobile_field` with `mobile_src_below` / `mobile_src_below_px` for a mobile
  image from another page field. A responsive `aspect_ratio` used to render
  `data-aspect="[object Object]"` and no ratio.
- The featured image's `sizes` follows its `width` (`narrow` 512 px, `normal`
  768 px, `wide` 1024 px), so a narrow image inside a column no longer asks
  for a column-wide file. This changes only which file the browser downloads.
- Published pages keep `fetchpriority` on images; the sanitizer used to drop
  it before the build added it back to the first image only.
- Render version 21: without `alt_field`, the featured image reads the
  `<image field>_alt` page field (`featured_image_alt` for `featured_image`)
  when it has a value, before falling back to the page title.

## 0.3.30 (candidate, MCP 0.45.138)

- Deleting media removes its published copies: `delete_media` and both delete
  routes remove the stored original, prepared variants and every copy a
  publication wrote to the organization's public R2 bucket (variants,
  receipts, share copies, every media-host address), purge Cloudflare's cache
  for each URL and keep objects another record still uses. The record is
  deleted at once; anything left (HTTP 207, `public_copies.failed`,
  `purge_unavailable`) stays retryable from a tombstone. Warnings name
  redirects and content that still point at the file. Deleting one of two
  identical imports no longer removes the shared original, and
  `purge_site_media` also removes published copies.
- New admin tool `remove_published_media_copies`
  (`POST /api/v1/sites/{siteId}/media/published-copies`) removes copies of
  media deleted before this release, by media id (tombstones and publication
  manifests) or exact URL, with `dry_run`, `purge_prefixes` and batched
  publication reads (`publications_after`). Cache purge needs the Cloudflare
  connection's optional Cache Purge permission.
- Media removal reports `complete` and `incomplete_reasons`: HTTP 200 only when
  everything requested was removed and purged, otherwise 207. Unknown keys
  under a published file name are reported as `unrecognized` and never removed
  automatically. Tombstones record every planned object and URL before anything
  is deleted. `purge_site_media` handles 20 records per call (`after`).
  `DELETE …/media/{id}` refuses Extension credentials, and the removal tool
  refuses site keys minted outside the owning organization.
- Unfinished (partial) form submissions are deleted `partial_ttl_days` after
  their last step instead of being kept forever, and kept until a day after a
  later abandoned-partial follow-up is due. Expired partials can no longer be
  resumed or listed; unanswered app questionnaires are deleted after 30 days.
  `partial_ttl_days` must be a whole number from 1 to 3650.
- Block editor Save reloads the canvas after the commit, so it shows the saved
  page.

## 0.3.29 (candidate, MCP 0.45.137)

- Render version 20, form conversions: with Meta Pixel, Google Analytics 4 or
  Google Tag Manager set up in the Integrations app, a successful form
  submission sends one conversion event with no site script. Meta gets
  `fbq('track', …, {eventID})`, GA4 `gtag('event', …, {event_id})` and GTM a
  `typeroll_conversion` dataLayer push. `event_id` is `tr_` plus the submission
  id, so a retry counts once and a second sign-up counts again. Recurring
  Events registrations send `CompleteRegistration` / `sign_up`, and an
  interest-only sign-up sends `Lead` / `generate_lead`. Other forms send what
  their new `conversion` setting names. Parameters are identifiers and `utm_*`
  values, never answers. With the cookie banner on, the event waits in memory
  and fires once if the visitor accepts on the same page view. The banner
  dispatches `typeroll:consent-activated` after starting the gated tags. The
  Integrations setting `form_conversions` (`auto`, `on`, `off`) turns this on
  at any render version. Remove custom `typeroll:form-success` tracking
  scripts in the same publication, or conversions count twice.
- `window.typerollConversions.report(descriptor)`, with
  `context.conversions.report()` for Extension components, is the one way
  apps, components and site scripts report conversions with the same consent
  and dedup rules. Forms that post to an app endpoint report the `conversion`
  in the app's reply, and `context.forms.submit()` reports its own.
- Every submission to Core's Forms endpoint carries the page's `utm_*` values,
  or else the Attribution app's last- or first-touch cookie values. They are
  stored on the submission as `attribution` and passed to app actions outside
  the field map.
- Optional Meta Conversions API in the Integrations app (an encrypted access
  token). After a submission is saved, its conversion is sent server-side with
  the same `event_id`, once. `fbp`, `fbc`, IP and user agent are added only
  under cookie consent. Matching by hashed email is a separate opt-in that
  needs a notice shown on the forms. `send_test_conversion` sends a synthetic
  event with the test event code. `read_conversion_status` (and the
  Integrations card) shows the last 50 outcomes without contact data. Saving
  Integrations without a new secret no longer needs `INTEGRATIONS_SECRET_KEY`.
- A form action's `redirect` path (a Recurring Events thank-you page) becomes
  the success redirect from render version 20 when the form has none.

## 0.3.28 (candidate, MCP 0.45.136)

- Render version 19: with the cookie banner on, visitors reopen it from a
  small "Cookie settings" link ("Cookie-inställningar" on Swedish pages) at the
  end of the site footer instead of the floating "Cookies" button, which could
  cover forms and buttons on phones. The link sits inside the `<footer>`, takes
  the footer's colour and font from layered base CSS, and site CSS restyles it
  through `.tr-consent-footer-link`. A footer that already links to
  `#cookie-settings` or has a `data-tr-open-consent` element gets no second
  link. `cookie_consent.manage_button` takes `"footer"` for this link on any
  render version; `"floating"` keeps the button and `"none"` still leaves both
  out. `cookie_consent.labels.footer_link` replaces the link text. A preview
  without a footer partial keeps the floating button. Sites on render version
  18 or older are unchanged until they upgrade.
- The REST reference shows the bodies REST takes. A block in a partial or
  PageTemplate is changed at `/api/v1/sites/{site}/containers/{kind}/{id}/blocks`
  (for example `PATCH .../containers/partial/footer/blocks` with
  `{ "block_id", "data" }`); the reference listed the MCP `target` argument as
  a body key of `/pages/{id}/blocks`, which refused it as an unknown key. That
  address now refuses `target` with `400` naming the containers address.
  `PATCH /partials/{id}`, `/pages/{id}` and `/forms/{id}` take their fields at
  the top level, as the reference now lists them; a body that wraps them in
  `patch` is told so instead of "No writable fields in body". Single-block
  write answers without `response` keep the tree and now also carry `block`,
  `parent_id`, `slot_index`, `position` and `has_unsaved_changes`. Reported
  by Moveria on Core 0.3.27.
- Publication impact (`GET /api/v1/sites/{site}/publishing/impact`, MCP
  `get_publication_impact`, a job's `build_impact`) lists what Typeroll itself
  changed in a new `platform_changes` list (`core_commit`, `extension_runtime`
  with `before`, `after` and `affects_output`), never in `changes` or `total`.
  The Extension runtime version no longer enters the site's
  `configuration/extensions` fingerprint, which now covers only its
  installations: after Core 0.3.27 raised the runtime to 0.46.0, every site
  listed that entry as changed, also sites without installations. Baselines
  recorded before this release are read with their own runtime versions, so
  the entry appears only when the installations changed.
- A build whose request to Typeroll or build storage timed out while it handed
  over the built site (`artifact_transfer_timeout`; engines before this release
  report `artifact_build_failed` with `TimeoutError: The operation was aborted
  due to timeout`) is run once more automatically, like a refused artifact
  upload. Other `artifact_build_failed` causes are not retried.
- A publication stores its frozen renderer before its source snapshot is saved.
  During a gradual Typeroll Cloud rollout the previous release could take the
  next step of a job the new release had frozen and failed it with
  `publication_internal_error` ("The original publication renderer is
  unavailable"). That case is now `publication_renderer_unavailable`, which the
  publication waits out and retries (up to five times) instead of failing.
- A build that build storage (R2) refused to accept at the end
  (`artifact_artifact_upload_failed`, typically HTTP 5xx during a short storage
  outage) is run once more automatically, on every build engine revision; its
  prepared media is reused and a second refusal fails the publication as
  before. Updated build engines also repeat the artifact upload up to three
  times within a few seconds, report what storage answered as the failure's
  cause, and name the reason on the optional `TYPEROLL_RENDER_CACHE` and
  `TYPEROLL_MEDIA_CACHE` "unavailable" log lines. The failure message says the
  live site is unchanged and to publish again; the code is documented in the
  customer publishing guide.
- A background image preparation that stopped under Core 0.2.149 or earlier
  no longer reports "Background image preparation stopped (unknown)" on every
  publication. `GET media/preparation` and the publication warning read the
  code from the build that stopped it (for example `build_queue_timeout` or
  `build_cancelled`), name its cause in `error` and `failed_build_task`, and
  say `media_preparation_cause_unrecorded` when that build never ended.
- `GET /api/v1/sites/{site}/publishing/impact` (MCP `get_publication_impact`)
  and each job's `build_impact` say when nothing was compared: `changes_known`
  is `false` and `baseline` gives `reason` (`not_published`,
  `publication_not_verified`, `snapshot_without_source_baseline`,
  `baseline_snapshot_unreadable`, `baseline_identity_mismatch`) and a message
  with what to do; `total` stays `0` for older clients. A domain change now
  records the source of the publication it republishes, with only its
  addresses replaced, so the next comparison has a baseline. Sites whose last
  publication was a domain change prepared by an earlier release are compared
  with the publication it was built from (reason
  `baseline_predates_domain_change`) instead of answering
  `verified_source_baseline_unavailable` until their next publication.
- `GET /api/v1/publishing/builds` (MCP `read_organization_build_engine`)
  reports `update_available` (now always a boolean) and `update_reason`
  (`engine_source_changed`, `capability_missing` or `null`) for every engine and
  the selected one, computed the same way a publication decides to update the
  engine. The Builds card shows **Build engine update available** for both
  reasons and, with automatic updates on, that the next publication installs it
  first.

## 0.3.27 (candidate, MCP 0.45.135)

- App contracts (Extension runtime 0.46.0, template capabilities 0.58.0) let
  official apps update without publishing sites. A manifest may declare
  `contract` (an integer) when its developer organization is listed in the new
  host setting `TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS`; otherwise save and publish
  answer 403 `contract_developer_untrusted`, and contract releases stop running
  for an organization removed from the list. An installation stores its
  `contract` and always runs the newest published release of it; moving to
  another contract (including an app's first) is the only explicit activation,
  and `GET /extensions/self` returns `contract`. Every assertion and token
  Core signs for a contract installation carries a `contract` claim next to
  the resolved `version`. A release that removes a
  component or requires a new permission of its contract is refused with 409
  `contract_broken`; permissions may be `optional: true` and are then not
  granted on install.
- Components with `render_mode: "contract_component"` load `entry.module_url`
  (no hash, no vendoring) live in the browser, on published sites and in
  previews, and call `mount(element, { variant }, context)` with
  `context.variant`. Without `module_url` a component is static. Their blocks
  store a `variant` (default `standard`) and optional `reserve_px` instead of
  props; the mount carries `data-tr-extension-variant`, an optional
  `min-height` and no `data-block-data`, also for `<x-extension variant="…">`.
  The app lists variants through `variants` (`component_variants` assertion);
  `GET /api/v1/sites/{siteId}/extensions/{installationId}/variants` and MCP
  `list_extension_variants` return them, and the editor's variant field is a
  select fed by it.
- Each publication asks every contract app once for the default markup of all
  its mounts (`default_markup`, by component, variant and page language) and
  writes it, unfiltered, inside the mounts of the built pages, together with
  returned files under `/_assets/apps/…` (`{{asset:name}}` placeholders) and
  stylesheets linked before the site's CSS. When an app does not answer, the
  previous publication's markup, files and styles are reused, else the mounts
  stay empty; the publication records an `extension_default_markup_unavailable`
  warning and never fails on it. Apps without a contract behave as before.

## 0.3.26 (candidate, MCP 0.45.134)

- Transient storage errors from R2 (HTTP 5xx, `InternalError`, `SlowDown`,
  network errors) are retried up to three times with backoff instead of
  failing the request. On moveria.nl a publication failed with
  `media_coordinator_500` because R2 answered "internal connectivity issue"
  while the build's media grants were written. Conditional writes and
  streamed bodies are not repeated.

## 0.3.25 (candidate, MCP 0.45.134)

- The media transfer Worker in the customer's Cloudflare account hashes each
  file once, on the way into R2, and no longer downloads the stored copy to hash
  it a second time. It reads the source in 256 KiB pieces instead of passing
  every 4 KiB network chunk through JavaScript. A 4 MiB copy used about 24 ms of
  CPU in local workerd and now uses about 2 ms; on Workers Free (10 ms per
  request) Moveria's 3–6 MB images were stopped with error 1102 and 99 files
  were left uncopied. The integrity guarantee is unchanged: the hashed bytes
  are the uploaded bytes, the PUT has an exact length, and the digest and size
  are checked before a receipt is issued. The portal redeploys the Worker on
  its next use; older Workers keep working until then.
- A 503 from the transfer Worker without its own error code (Cloudflare
  stopping it at the plan's CPU limit) is now `media_transfer_resources_exceeded`.
  Typeroll retries it once after a pause and copies that organization's files
  one at a time until copies succeed again, instead of retrying three times at
  full concurrency. If it persists, the file's error says that the Workers plan
  stopped the copy and that Workers Paid raises the limit.
- Publishing checks once per publication, dry runs included, that every
  referenced media file is in the site's media storage. Files whose copy failed
  and was set aside (`migration_failed`), rejected imports and files with no
  stored copy fail the job with `media_missing`; `job.failure.missing_media`
  lists them (`media_id`, `filename`, `source_host`, `code`, `reason`; at most
  100) and `missing_media_total` counts them all. `POST
  /api/v1/sites/{siteId}/deploy` and MCP `trigger_deploy` accept
  `accept_missing_media: true` to publish without those files: their
  references are left empty and each one is reported in `job.warnings`. Files
  still uploading or migrating keep failing with `media_migration_pending`,
  which now gives their count.
- A media migration that set files aside no longer reports `complete`: the
  site and the overall status report `complete_with_failures`, and both carry
  `ok` (`true` only for `complete` without set-aside files), so a client that
  knows only `complete` can check `ok` or `failed_files`. `failed_media` now
  lists every set-aside file of every site, 100 per call with
  `failed_media_total` and a `failed_media_next` cursor (`failed_after` in
  `GET /publishing/media-migration` and `read_organization_media_migration`),
  with `source_host` and `source_url` without its query. Counts and the list are
  both read from the media records. Before, job counters (including that of an
  organization-wide pass from before per-site jobs) could report skipped files
  that `failed_media`, at most 50 per site and 100 in all, did not list: Moveria
  saw 99 skipped files and 12 listed. A copy of a stored file
  that fails for a passing reason (Workers plan CPU limit, 5xx, timeout) is
  retried after 1, 5, 15, 30 and 60 minutes like a pending import, instead of
  three times within seconds; only then is it set aside, marked
  `transient: true`. Refused sources and integrity failures are still set aside
  at once. Publishing → Media storage lists the files and offers a retry.

- The www counterpart of a site's website host now redirects to it by default:
  with `www.example.com` as the website host, `example.com` answers 301 (path
  and query kept), and the other way round. Before, the counterpart had to be
  added as a redirect host by hand; on autopilot.se nobody had, so the apex
  served the site directly, every app call from it got 403 (app backends allow
  only `https://www.autopilot.se`), and search engines saw duplicate content.
  Other subdomains get nothing implicit; a domain such as `example.co.uk` is
  paired through its Cloudflare zone.
- It is derived, not stored, so existing sites get it without a settings
  change. Reads add `www_redirect` (default `true`), `implicit_redirect_hosts`
  beside `redirect_hosts` in `desired` and `active` (omitted when empty), and
  `implicit_redirects` with `source: "default"`, `status` and any `issue`; the
  domain guide shows `www_redirect:<host>` and issues also appear as
  `host_checks` warnings. Save `www_redirect: false` to opt out (portal,
  `set_publishing_domains`, guide `save`); it changes no revision or approval,
  and the next publication or repair removes the host from Typeroll's rule.
- With automatic DNS, the next publication of a live site (also an unchanged
  one, without a rebuild) or `repair_previous_host_redirects` adds the
  counterpart to the website host's existing Single Redirect rule
  (`typeroll_previous_t_…`), journaled, idempotent and quota-checked, and never
  changes DNS. It does so only while the counterpart is proxied to the site's
  own Pages project or to `192.0.2.1`; a counterpart serving anything else is
  reported as `www_redirect_host_in_use` and left alone. With external DNS the
  301 is verified and otherwise reported with instructions. Every problem is a
  warning; a publication never fails because of it, and nothing is checked in
  the background.

- Changing an app installation's version no longer breaks the live site until
  the next publication. Each publication records the app versions it was built
  with (`extension_versions`), and `GET /extensions/self` returns
  `published_version`, so an app backend can keep serving the published pages
  until the next publication activates. Found on autopilot.se, whose event box
  failed for minutes after an app upgrade.

- A form that posts to an app endpoint the installed app version does not
  declare now fails publication with `form_app_endpoint_unavailable` and a
  message naming the form, path and version, instead of an unclassified
  internal error. Changing the installation to such a version is refused with
  `form_targets_undeclared` and `affected_forms` unless `confirm_form_targets:
  true` is sent.

- Render version 18: a Heading, Rich heading or Text block that opens the page
  has no space above its heading. Before, its 1.6em space collapsed through
  `<main>` and moved the whole page down.

- Frame previews (`frame_url`) no longer insert the "content changed" or
  derivation notices into the page, so they never shift the layout of a
  screenshot. The frame reports them in an `X-Typeroll-Preview-State` header
  and meta tags; the full preview shows them as an overlay.

- `typography` and `design_scales` in a settings update merge with the saved
  values, as colors and fonts already did. Before, `{ "typography": {
  "line_length": "none" } }` silently reset every other typography control.
  `null` resets one control, or all of them.

- Migration fetches from the old site honour `Retry-After` and back off on 429
  and 503, and sequential crawls pause briefly between requests. URL parity
  checks default to 4 parallel requests instead of 6.

- The site starter's check scripts run at a slow, polite pace on your own
  computer (2 at a time, 300 ms apart per host) and faster in cloud sessions
  and CI, retry 429 and 5xx with backoff, and say which pace they use
  (`TYPEROLL_REQUEST_PROFILE`, `TYPEROLL_REQUEST_CONCURRENCY`). Home internet
  providers can throttle or block many rapid requests. The docs, starter and
  skills now also say to dry-run before publishing, compare render upgrades
  against captures from before the upgrade, and check failed media before
  calling a migration done.

## 0.3.24 (candidate, MCP 0.45.133)

- A link to `#cookie-settings` now opens the cookie banner even after another
  script has made its href absolute, as long as it points at the same page
  (query and all). Before, the banner listened only for the literal
  `href="#cookie-settings"`, so on autopilot.se the footer link did nothing on
  a page where the attribution app adds tracking parameters to links. The
  banner also opens when the hash changes to `#cookie-settings`.

- Apps can send email with links that hide their address. `POST
  /delivery/email` takes `format: "linked_text"`: `[label](https://…)` in the
  text becomes a link in an HTML part that Core builds itself (everything else
  is escaped, so apps still cannot send their own HTML), and the plain-text
  part reads `label (url)`. A backslash escapes brackets. Without `format`
  nothing changes. Asked for by autopilot.se, whose event emails showed a long
  unsubscribe address.

- Published pages and the site preview no longer show an app component's
  editor placeholder ("Next occurrence loads on the published site.") to
  visitors. The text, always in English, showed until the Extension runtime
  replaced it, and for good when the script did not load. Pages with an
  Extension mount, as a block or an `<x-extension>` in a partial, now hide
  it with platform CSS, which also covers block types provisioned by
  existing installations. The mount takes no space until the component
  renders; what the component renders is unchanged. The editor canvas still
  shows the placeholder where the component sits. A bug fix of leaked editor
  UI, so it applies on every render version. Found on autopilot.se.

## 0.3.23 (candidate, MCP 0.45.132)

- The page list (`GET /api/v1/sites/{siteId}/pages`, MCP `list_pages`) reports
  `has_unsaved_changes` for every page, as reading one page already did. Before,
  the field was missing from the list, so a pre-publish check that read it as
  false missed drafts made with block edits. Found on moveria.nl.

- `cookie_consent.manage_button: "none"` leaves out the floating "Cookies"
  button (and its CSS) that reopens the banner; `"floating"`, the default,
  renders as before. Any link to `#cookie-settings`, such as a footer menu
  item, now opens the banner without custom attributes, as does a page opened
  at `#cookie-settings`; `check_internal_links` accepts the fragment. A
  settings write, and the publication's job `warnings`, report
  `cookie_reopen_link_missing` when the button is off and no partial or menu
  links to `#cookie-settings` or has a `data-tr-open-consent` element, since
  visitors must be able to withdraw consent as easily as they gave it. The
  portal's cookie settings have a "Reopen button" choice. Found on
  autopilot.se, where the floating button covered form options on mobile.

- Per-route block settings (`route_overrides`) now reach the published site.
  The publication projection carried every other block field but dropped this
  one, so a header block that is primary on the home page previewed correctly
  and published with its base settings on every route. Route overrides are
  projected like `responsive` data overrides (declared, rendered fields only),
  and a test now fails when a new Block field is neither projected nor
  declared editorial. Republish to apply. Found on moveria.nl.

## 0.3.22 (candidate, MCP 0.45.131)

- Organization owners can permanently delete an archived site themselves,
  through the API or an AI agent acting for them; until now only the platform
  operator could. `GET /api/v1/sites/{siteId}/deletion` (MCP
  `get_site_deletion_inventory`) writes nothing and returns document counts per
  collection and version, blockers (`not_archived`, `domain_serving`,
  `shared_with_other_orgs`, `media_present`, `hosting_service_unavailable`),
  the resources left untouched in the owner's own accounts (Git repository,
  the Pages project that keeps serving the last publication, DNS, app data) and
  a digest. `POST /api/v1/sites/{siteId}/deletion` (MCP `delete_site`) takes
  `confirm_site_id` and `confirm_digest` and refuses another site, a stale
  digest or a blocked site. It revokes the site's API keys, removes stale share
  index entries, deletes leaf first with the site document last, answers 202
  `in_progress` for a large site (repeat the same request), records an audit
  entry on the organization (`audit_id`) and retires a hosted site on its
  hosting service. Only an owner's personal connection may do this;
  administrators, organization and site API keys, shares and apps are refused
  with 403 `owner_authority_required`. A site whose deletion has started cannot
  be restored (409 `site_deletion_in_progress`). Guide: Delete a site.
- Datastores can list the documents beneath a path (`listTree`) on fixtures,
  SQLite and the Durable Object store.
- `core/embed` can wait for cookie consent: with `consent: "optional"` its
  HTML (iframes and images included) and `js` stay off until the visitor
  accepts all cookies in the banner, and a note with a button that opens the
  banner shows until then (`consent_placeholder`, otherwise a built-in
  sentence in the page language). Stored consent loads it at once; "necessary
  only" and "decline" keep it off. A write that gates an embed on a site
  without the banner returns `consent_embed_without_banner`. The default,
  `"none"`, renders as before. Found on moveria.nl, where an embedded energy
  comparer set its `v` and `vc` cookies before the visitor answered.

## 0.3.21 (candidate, MCP 0.45.130)

- Docs: render versions 16 and 17 in the settings table, styling the cookie
  banner, the version 16 `.form-actions` row, and what `tr-upgrade-rendering`
  checks for versions 16 and 17.
- Render version 17 also counts the font weights in the CSS of a site's own
  block types (`<style>` in the template, and `styles`), as its notes say for
  `<style>` elements in HTML. Found on autopilot.se, where a FAQ marker drawn
  at 400 in a layout block's template was not loaded without `fonts.load`.
- Archiving a site is no longer refused for its generated address
  (`site-….<sites domain>`); a live custom domain still blocks it.
- `typography.line_length: "none"`: prose fills its column.
- `route_overrides` on a block: settings per route kind (home, item, page,
  facet), for example a shared header section that is primary on the home page.
- Block writes refuse a new or changed select value outside its options with
  400 `invalid_field_value` (block, field, allowed values); a legacy value that
  is already stored stays editable and keeps its warning. Found on moveria-nl,
  where `level: 2` was saved and rendered as a `<div>`.
- A write that changes a published heading's generated id returns a
  `heading_anchor_changed` warning with the old and new id and how to keep it.
- `check_internal_links` checks `#fragment` and `/path#fragment` against the
  ids the target Page renders (`missing_fragment`); the migration launch report
  lists them as a non-blocking warning.
- Article JSON-LD `articleBody` (and FAQ answers) are plain text without
  `<style>`, `<script>` or markup.

## 0.3.20 (candidate, MCP 0.45.129)

- Site and page custom CSS accept `scroll-behavior` and `overscroll-behavior`.
  The check for the old Internet Explorer `behavior:` property also matched
  them, so `html{scroll-behavior:smooth}` was refused.
- Render version 17, found on autopilot.se:
  - Font weights and italics written in CSS count as in use: site and page
    custom CSS, block custom CSS, `<style>` elements and `style` attributes in
    HTML. Before, a weight used only there (a 600 menu) was not loaded and the
    browser drew a nearby or synthesized weight unless `fonts.load` listed it.
  - Bare element rules in site CSS (`h2`, `p`, `a`, `button`) no longer
    restyle the cookie banner; class rules such as `.tr-consent__title` still
    do. Its buttons use the body font at weight 600 instead of the browser's
    button font, because their `font` shorthand was invalid.
- The render version 16 notes say that a form's buttons sit in a
  `.form-actions` row, so CSS that placed the button in the form grid must
  target `form > .form-actions`.

## 0.3.19 (candidate, MCP 0.45.128)

- Media imports from a URL no longer lose files to passing transfer failures
  (found on moveria-de, where about 38% of 3–5 MB PNG imports answered 503
  `media_transfer_unavailable` but left an uncopied record behind):
  - `POST media/import` answers **202** once the media record exists and the
    copy failed for a passing reason, with `media_id`, `finalize: null` and
    `import: { state: 'pending', error_code, message, retry: { automatic: true,
    next_attempt_at, failed_attempts }, details }`. Successful imports report
    `import.state` `complete`. `GET media/{id}` (`read_media`) returns the same
    `import` state, so agents poll instead of importing again.
  - A refused source or file (4xx) is still an error and no longer leaves a
    new, empty media record behind; a pending record from an earlier import is
    kept as it was.
  - The Site's media migration retries a pending import after 1, 5, 15, 30 and
    60 minutes instead of three times in a row, and sets it aside only after
    the last attempt. The job stays `queued` until the next planned attempt.
  - Transfer Worker answers keep their own codes
    (`media_source_temporarily_unavailable`, `media_transfer_interrupted`,
    `media_transfer_timeout`, `media_transfer_busy`) instead of collapsing into
    `media_transfer_unavailable`, with the upstream HTTP status and Worker code
    in `details` and in the retry and failure logs. Error messages no longer
    tell an import to "retry the migration".
  - A Cloudflare 5xx error page (larger than a receipt) is retried like any
    other 5xx instead of failing at once as an invalid receipt, and 5xx/429
    answers lower the number of concurrent remote copies for a while.
  - A successful copy clears earlier `migration_failed` flags, and files already
    in organization storage are no longer counted as skipped in the migration
    status.
  - `upload_media_batch_from_urls` marks pending results `pending: true` and
    counts them in `pending`.
- A build that waits in the build provider's queue no longer fails the
  publication after 15 minutes (found on staging, where a static verification
  step waited behind the Organization's background media preparation and
  failed with `build_queue_timeout` when Cloudflare started it 15 minutes
  later):
  - A queued step does not expire while its provider build is pending. A
    provider build that stopped before anyone claimed the step is dispatched
    again, as before, within the existing attempt limit. Only a step that no
    runner claims within 6 hours (`QUEUED_BUILD_LIMIT_MS`, replacing
    `BUILD_QUEUE_WAIT_MS`) fails, with `build_queue_timeout` and a message
    saying the provider never started a runner for it.
  - A step's working time starts when a runner claims it: the claim moves the
    stored deadline by the time the step waited, so a long queue no longer
    shortens the build or a media window. The claim response keeps its shape;
    engines read only `deadline`, so older engines work unchanged.
  - The publication rechecks its own queued step (after 15 seconds, then
    every minute) until a runner claims it: it reads the step's provider
    build, records `provider_status`, starts a stopped one again and sets the
    job's phase, for example "waiting for Cloudflare to start the verification
    build (queued 6 min; this organization's background media preparation is
    running on the same build account)" or "waiting for 1 other build in this
    organization". The working phase returns once the step is claimed. A
    queued build or verification step no longer counts toward the 45-minute
    publication observation limit.
  - `build_progress.queue` in the deploy status (`get_deploy_status`) and
    `queue` on queued jobs in `GET /api/v1/publishing/builds`
    (`read_organization_build_engine`) report `state`
    (`waiting_for_provider` or `waiting_for_other_builds`), `message`,
    `queued_at`, `queued_for_seconds`, `provider`, `provider_status`,
    `provider_status_at`, `ahead`, `ahead_kinds`, `running_kinds` and
    `expires_at`. `build_progress.deadline` is null while the step is queued.
    The Publish menu and Publishing → Builds show the message.
  - `trigger_deploy`, `get_deploy_status` and `read_organization_build_engine`
    tell agents that a queued build is normal and must not be retriggered.

## 0.3.18 (candidate, MCP 0.45.127)

- Previews derive app data the way the next publication would. Core freezes
  the version's saved, published content with the publication projection
  (no drafts, working copies, pending proposals or private fields), calls the
  same app release with the same signed request and validates the result.
  Derived listings, counts and `{{site.derived_data_url}}` datasets for
  browser filters now work in preview. Results are reused only for identical
  frozen content, public app configuration and releases. A failed derivation
  shows a notice on every preview page instead of empty lists.
- `get_preview_link` reports what a link shows: `render_version`,
  `site_render_version`, `content_revision`, installed `apps` and the
  `derivation` receipt (`status`, `data_digest`, `receipts`, `cache_keys`,
  `skipped`, `error`). Links sign their content revision, and a preview page
  whose content changed afterwards says so, so render versions can be compared
  on identical content.
- Publications and dry runs record `derivation_receipt` on the deploy job, so a
  derivation can be verified with `trigger_deploy` `dry_run: true` without
  publishing or activating another app release.
- Render versions 14–16 fix found by comparing the Moveria sites: the webfont
  fallback stylesheet sits outside the cascade layers, so its `body` and
  `h1`–`h6` font rules overrode every layered font rule. A card title set to
  the body font rendered in the heading font. From 14 the stylesheet declares
  only the fallback faces; `--font-*` already carry the fallback.
- Font plans include the regular weight for text set in another role's font
  (for example tab labels in the heading font), which drew at the nearest
  planned weight and looked bolder.
- Preview fonts: Google font files are served by a hash of their full URL, so
  `l/font?kit=…` files load, and a file another portal instance's stylesheet
  named refetches the stylesheet once instead of answering 404.

## 0.3.17 (candidate, MCP 0.45.126)

- Render versions 14–16 fixes found by comparing the Moveria sites with
  versions 11–13. Each restores the intended output, so sites on 14–16 change
  where they were broken:
  - A grid, container or list with gap `none` keeps its columns. The gap was
    a unitless `0` inside `calc()`, which dropped the column rule and stacked
    the grid (all versions; visible from 14).
  - A block holding grid cells, columns, tab panels or another size container
    fills its container instead of shrinking to a few pixels in a centring or
    row container.
  - A list grid with fewer items than columns keeps one column per item
    instead of stretching one card across the row.
  - A list's pager keeps its distance from the items inside a container.
  - Button labels, step labels and table cells no longer hyphenate words that
    fit; breadcrumb and table-of-contents links wrap with the text again.
  - A plain section inside a container keeps padding chosen for it; only the
    automatic padding is removed.
  - A page that ends with a full-width container gets no extra space before
    the footer, like a page that ends with a section.
  - Render version 16 icon pairing pairs an icon with the next block, not
    with the icon's own instance style element.

## 0.3.8 (candidate, MCP 0.45.121)

- **Render version 14** is the default for new sites. Platform CSS is layered
  (`@layer`), so a site's own CSS wins without `!important`; every block gets
  responsive defaults; sites can set `content_widths` and `date_format`; and
  interface labels and dates follow the page language. Versions 1–13 render
  exactly as before. See [settings](packages/docs-site/src/content/docs/tools/settings.md#render-versions).
- **Motion and background media** (render version 14): `motion` entrance
  animation on sections, containers, lists and content blocks; background
  images and muted looping MP4/WebM videos on sections, containers and CTAs,
  with several sizes and a phone choice; text over images with gradients,
  translucent or glass panels, shaped plates and per-breakpoint positions. A
  site setting `motion: reduced` turns movement off. Runtimes ship only on
  pages that use them.
- **Story blocks:** `core/stats` (count-up figures), `core/timeline`,
  `core/audio`, `core/before_after`, `core/announcement_bar`,
  `core/scroll_steps`, `core/scroll_film` (scroll-driven frames or video with
  captions) and `core/svg_animation` (draw, sequence or reveal on enter, at a
  position, with scroll or in a loop). Galleries gain a lightbox and logo
  clouds a moving row. CSS variables, attributes and events let a site's own
  CSS and scripts hook in.
- The media library accepts MP4 and WebM up to 25 MB, filters by type, shows
  thumbnails and previews videos; the picker in the block editor does the same.
- From render version 14 a navigation link's minimum height includes its
  vertical padding (a one-line link is 44 px, not 60 px), so a heading above
  stacked links stays further from them than they are from each other.
- Restoring standard styles on a site below render version 14 writes the
  heading spacing that version had (1em before, 0.5em after), so the site's
  output does not change.

## 0.3.7 (candidate, MCP 0.45.120)

- Frozen publication snapshots are pruned at the end of each publication of
  the site: snapshots of publications that are no longer running, recent, among
  the three latest per version or referenced are removed, and the deploy
  record stays. See [customer-owned publishing](docs/customer-owned-publishing.md).
- Published sites get a home screen icon for iPhone and iPad and a 512 pixel
  manifest icon, generated from the favicon unless `apple_touch_icon` is set.
  Before, a site without a separately uploaded 180 pixel PNG showed a letter
  on the home screen. The portal has the same icon.
- The MCP server names itself "Typeroll CMS" and declares icons served by the
  portal, a white tile with a margin around the symbol, so connector lists such
  as Claude's no longer show the tightly cropped favicon. The portal also
  serves `/favicon.ico` and a web manifest.

## 0.3.6 (candidate, MCP 0.45.119)

- A new site can be published as it is: its seeded Home page is published,
  and the starter header and footer link only to it. Before, the first
  publication of a site created through the API or MCP failed validation,
  because the Home page was a draft and the starter links pointed to
  `/about`, `/contact` and `/team`, which a new site does not have.

## 0.3.5 (candidate, MCP 0.45.118)

- A test installation can set `MAIL_ALLOWED_RECIPIENT_DOMAINS` (comma-separated
  domains). Account and site mail then go only to recipients in those domains;
  others are removed, and a message with no allowed recipient is not sent.
  Withheld mail is logged without its recipients or links.
- Reconnecting Cloudflare keeps its build permissions while the organization
  builds on Cloudflare, also when the previous connection was an API token or
  its authorization was revoked, so publishing does not stop at the engine.

## 0.3.4 (candidate, MCP 0.45.118)

- **Typeroll-managed publishing is removed.** Core publishes every site through
  its organization's own GitHub and Cloudflare accounts. A site without a
  publishing mode, or with the former `managed` one, now uses customer
  publishing and needs its normal publishing setup like a new site; it is no
  longer refused with `managed_publishing_migration_required`. Sites migrated
  earlier keep publishing to their original Pages project.
- Site creation no longer provisions a Pages project or a fallback subdomain on
  the installation's Cloudflare account, and changing a site's slug no longer
  reprovisions one: `PATCH /api/v1/sites/{siteId}` no longer returns `dns_note`
  or `dns_warning`, and `urls.fallback` and `urls.staging` are null. The legacy
  custom-domain service on the installation's account is removed; the
  `/api/v1/sites/{siteId}/domain` routes answer `409` and point to
  `/api/v1/sites/{siteId}/publishing/domains`.
- The data import gives such sites `publishing_mode: "customer_git"` (the
  read-compare applies the same rule), and its report no longer has
  `managedSites`.
- The managed-site migration is removed: the MCP tools
  `check_managed_site_migration` and `migrate_managed_site_publishing`, the
  `/api/v1/sites/{siteId}/publishing/managed-migration` route and the site
  settings card.
- The remote E2E journeys that publish (`e2e:agent`, `e2e:fallback-indexing`)
  run on a site named by `TYPEROLL_E2E_JOURNEY_SITE` with a key in
  `TYPEROLL_E2E_JOURNEY_API_KEY`, since the persona fixture site no longer
  publishes. The indexing check finds the temporary address by origin.

## 0.3.3 (candidate, MCP 0.45.117)

- The hosted MCP server works on Workers. Its tools call the portal's REST API
  on the portal's own origin, which a Worker cannot fetch (Cloudflare answers
  522); those requests now run in process through the existing `SCHEDULER`
  self binding. No configuration changes.
- Remote E2E personas select their fixture organization after signing in, so
  a permanent target may give a persona other memberships.

## 0.3.2 (candidate, MCP 0.45.117)

- GitHub publishing works from the Workers runtime: requests to GitHub carry a
  `User-Agent`, which GitHub requires and Workers' fetch does not add.
- R2 media transfers work in the Workers build: it now applies the AWS SDK's
  browser file mappings, so the S3 client no longer mixes Node-only helpers
  into the browser build.
- A local Worker accepts a loopback `http://` portal origin by its address
  instead of by `NODE_ENV`.
- The remote target contract compares the expected digest with the served
  `bundle_digest`.

## 0.3.1 (candidate, MCP 0.45.117)

- Outbound calls from the portal and Forms Workers no longer fail before they
  are sent. Workers implements only `redirect: 'follow'` and `'manual'`, so
  Cloudflare and GitHub publishing, the OAuth token exchanges, SES
  notifications, Turnstile, Web Analytics and media transfers now ask for
  `manual` and refuse a redirect themselves, as before.
- `npm run e2e:target:check` compares the expected digest with the
  `bundle_digest` the target serves at `/api/version`.

## 0.3.0 (candidate, MCP 0.45.117)

- **Breaking for self-hosters: the Google Cloud profile and the Docker Compose
  fallback are removed.** Self-hosting now runs in your own Cloudflare account:
  `npm run self-host:cloudflare:plan` and `self-host:cloudflare:apply` install
  the released portal and Forms Worker bundle after verifying its digest and
  GitHub build provenance, create the R2 buckets in the EU jurisdiction and
  set secrets by name; `self-host:cloudflare:doctor` checks `/api/version` and
  `/api/readyz`; `self-host:cloudflare:backup` and `restore` export and
  restore the document store through the EU backups bucket. The
  `self-host:check`, `bootstrap`, `migrate`, `backup`, `restore` and
  `self-host:gcp:*` commands, `compose.yaml` and the Firestore runtime store
  are gone. See the [self-hosting guide](https://typeroll.com/docs/guides/self-hosting/).
- The document store has a TTL: a document with a top-level `delete_at` is
  removed by the alarm of the store object that holds it once that time has
  passed. Form submission retention, rate-limit counters, expired sessions and
  verification tokens, and MCP authorization codes and refresh-use markers use
  it; no scheduled job looks for expired records.
- `/api/readyz` reports `datastore_runtime` instead of `firebase_admin`: a
  deployed installation must run on the Durable Object store in the EU
  jurisdiction. A new installation records its data schema in its empty store
  (`TYPEROLL_STORE_BOOTSTRAP=empty`); a store with data but no schema record is
  never adopted and the portal answers 503 until it is restored or migrated.

## 0.2.157 (candidate, MCP 0.45.116)

- Publication cache recovery stays on the site's own addresses. A stale file
  gets at most three refreshes of its one path per publication, then the job
  reports which layer is stale (`cache_recovery.layer`: `upstream_cache`,
  `origin` or `unknown`) with the Cloudflare ray. The zone-wide cache refresh is
  retired: it could not clear Cloudflare Pages' own URL-keyed cache and it
  cleared every other site in the zone.
- A removed file whose name carries its content hash passes verification when
  Cloudflare still serves exactly those bytes and a fresh cache key shows the
  deployment no longer has it. It is reported in `retained_immutable` and
  `warnings`. Previously such a file failed test-address publications for good,
  because Pages only invalidates a custom hostname's cache on production
  deployments.

## 0.2.156 (candidate, MCP 0.45.115)

- A link style's `visited` colour now reaches published sites. The publication
  projection copied `hover` but dropped `visited`, so the `:visited` rule from
  0.2.153 appeared in previews but never in published CSS. A test now fails when
  a stored style field is missing from the publication.
- A publication that stops with `publication_internal_error` now logs the
  error's name, message and a short stack (signed URL queries and bearer tokens
  removed), so the cause can be found from the job ID.
- The organization build engine can keep itself current. With **Keep the build
  engine updated automatically** on the Builds card (MCP
  `set_organization_build_auto_update`), a publication that finds an outdated
  Cloudflare or GitHub engine installs the new one and runs its verification
  build before building the site. If verification fails, the previous engine is
  restored and the publication continues on it. A build that fails in a way the
  newer engine is known to fix, such as a sandbox mount the provider stopped
  allowing, is updated and built once more from the same frozen source. Each
  publication reports what it did in `engine_update`. On for organizations whose
  first engine is set up from this release; existing organizations opt in.
- A failed engine update, manual or automatic, now restores the previous ready
  engine instead of leaving the organization unable to publish.
- Build engines probe each sandbox mount a host may refuse (`/proc`, `/dev`,
  `/tmp`) and fall back to an isolated alternative for that mount only, so a
  provider change of that kind no longer stops builds.
- An unexpected error behind a publishing or build-runner HTTP 502 is now
  logged as a `publishing_connection_failed` event with its error name, code,
  provider status and a short stack, with signed URL queries and bearer tokens
  removed. Build-runner entries name the organization and action. Previously a
  failed runner claim returned a generic 502 and left no trace of its cause.

## 0.2.155 (candidate)

- Connecting an AI client takes one step. **Account → AI connections** has
  **Add to Claude**, **Add to Cursor** and **Add to VS Code**, which open the
  client with Typeroll's MCP address filled in (the person confirms there and
  signs in), and one copyable command each for Claude Code and Codex. Claude's
  link is Anthropic's documented prefill for the Add custom connector dialog,
  with an organization variant for Team and Enterprise owners. Every link uses
  the portal's own address, so self-hosted portals get theirs. The docs start
  with the same table.

## 0.2.154 (candidate)

- Cloudflare build engines work again. Around 20:00 UTC on November 4, 2026,
  Cloudflare's build hosts started refusing the private `/proc` that the
  engine's sandbox mounts (`bwrap: Can't mount proc on /newroot/proc`), so
  every Cloudflare build failed while installing dependencies. Updated engines
  keep the private `/proc` where the host allows it and otherwise build
  without one; they never bind the host's `/proc`, which would expose the
  supervisor's environment to build code. The build check accepts a sandbox
  without `/proc` once it sees no other processes. Engines from before this
  release cannot be fixed centrally: their failures now say to update the build
  engine instead of reporting a dependency error.
- Large publications reach GitHub again. GitHub's App rejected a tree carrying
  an 11 MB inline `publication.json` with 422 `GitRPC::BadObjectState` while
  accepting the same tree from a user (fundraiserchart.com test version).
  Derived app data and the impact snapshot now live in their own files under
  `content/` (size-bounded parts, with source and key order kept, so the
  derived data URL is unchanged), and files of 256 kB or more are stored as Git
  blobs before the tree is created. For FundraiserChart `publication.json`
  shrinks from 11.1 MB to 2.3 MB and the tree request from 12.4 MB to 0.9 MB;
  unchanged derived parts reuse their blobs.

## 0.2.153 (candidate)

- A media host is reported live only after it serves the publication's files.
  On fundraiserchart.com a domain preparation reported `media.fundraiserchart.com`
  as live although neither its DNS record nor its R2 custom domain existed: an
  earlier Core marked a publication's media as prepared before preparing it, and
  a resumed job trusted that flag. Publications now record a receipt naming the
  exact hosts, namespace and files that were proven, and only that receipt
  counts. Cloudflare must report the R2 custom domain and its certificate as
  active, and every image, earlier image address and share copy must answer
  over HTTPS with its exact bytes. Until then the job stays in
  `distributing media` and `media_delivery` names what remains: missing DNS, a
  pending certificate, a rewrite rule for another namespace, a missing file or
  different bytes. The domain guide shows the same check. Retrying after a
  partial failure adds only what is missing and leaves a working custom domain
  and rule as they are. Verification retries never provision; they only check.
- Share copies (og:image) of images served from a separate media host are
  stored on that host through the ordinary media stage, next to the image in
  the site's R2 namespace, instead of in the Pages deployment. Their names come
  from the source image and the copy recipe, with a receipt, so an unchanged
  copy is reused and never rendered again. The publication checks that the
  media host serves them before it replaces the live site; a copy that cannot
  be stored fails the build and keeps the previous publication live. Pages that
  shared a copy at `/_assets/share/` keep that address working through a 301 to
  the new copy (within Cloudflare's 2000-redirect limit; beyond it the page
  keeps its website copy). Sites without a separate media host keep their
  copies at `/_assets/share/` as before. Older build engines need no update.
- The first image on a page asks for the full viewport width (`sizes="100vw"`)
  when no layout estimate applies. It loads eagerly and cannot use `auto`, so
  the generic "800px" made a full-width first image soft on wide retina
  screens. It now gets a variant matching the screen width and density, at the
  cost of a few extra kB for that one image.
- Lazy images that carry a layout estimate (grid cards, columns) now also get
  `auto` on their sources. Before, only images without an estimate did, so
  cards never used their rendered width (found on moveria.se).
- A version's test address points at the branch alias Cloudflare Pages actually
  serves. Cloudflare shortens branch names to 28 characters, so a long version
  such as `seo-sharing-render-refresh-2026-11-04` was served on
  `version-seo-sharing-render-r.<project>.pages.dev` while Typeroll pointed the
  test address at the full name and it answered 404. The alias comes from the
  deployment Cloudflare returned, with Cloudflare's own rule as the fallback.
  A test-address record Typeroll created against the wrong alias is corrected
  on the next publication; records Typeroll did not create, and live websites,
  are never rewritten.
- A version whose branch would exceed Cloudflare's 28-character alias keeps its
  first characters and ends in a short hash of its full name, for example
  `version-seo-sharing-r-3bcd58`. Two versions can never share a test address,
  and short version names keep their branch.
- When Cloudflare has activated a version's test address but it still does not
  serve a build that answers on its branch alias 10 minutes after the build was
  verified, the publication stops with `test_address_unreachable`, naming the
  alias to point it at, instead of waiting 45 minutes.
- Fixes from the Moveria market sites:
  - `create_redirect`, `upsert_redirects` and redirect edits refuse a rule
    whose target is the same page in another slash form or letter case, also
    as an absolute URL on the site's own host, with code `redirect_self`
    (AT-07). Every refusal now has a stable `code` (`redirect_self`,
    `redirect_loop`, `redirect_hides_page`, `invalid_redirect`), and warnings
    name only chains the new rule takes part in.
  - Redirects that end on a website media path (`/wp-content/…` →
    `/media/…`) are published straight to the file on the media host, so an
    old file address answers with one 301 instead of two (AT-08).
  - A site-wide share image (`default_og_image`, logo) gets `og:image:alt` from
    its media library alt text, never from the first image in the page body
    (AT-10).
  - Two media records with the same bytes and public path are published once,
    with both references pointing at it, instead of stopping publication with
    `media_path_collision` (AT-14).
  - A GitHub 422 when creating the publication tree is retried twice, the last
    time without reusing blobs (AT-18).
  - The link style role accepts `visited` (a colour), emitted as `:visited`
    for links in text and prose (SE-04).
  - `create_zone` refused by Cloudflare answers `zone_create_permission_required`
    with the permission and the dashboard fallback (SE-06).
  - `check_site_indexing` reports a pending or deactivated Pages custom domain
    on the live host as an issue with `matches_expected: false` (CH-07).
  - A media migration whose only leftovers are unfetchable sources ends
    `complete` with them in `failed_media`; a retry restarts those sites too
    (FI-10).
  - A publication says when the site's background image preparation stopped,
    in `job.warnings` and `job.media_preparation`; build activity splits
    `attempt` into `media_continuations` and `retries` (SE-07).
  - `analytics_site_limit` says who must act (the account's administrator or
    the installation's operator) and is documented (ES-02).
  - `POST /v1/sites` also returns the new site's `id` at the top level (BE-02).
- The site logo keeps its full-resolution variant: the display-height `sizes`
  from #160 is withdrawn, since it saved about 0.2 kB per logo and sharpness on
  high-density screens matters more.

## 0.2.152 (candidate)

- Fixes for the image changes in 0.2.151, found on moveria.se:
  - Share copies (SE-10) were never made on customer build engines: the build's
    media stage reads a publication without its pages, so it could not tell
    which images pages share. The portal now marks those entries
    (`share_source`) in the media manifest. This also lets SVG share images on
    a separate media host get their PNG copy.
  - Art-directed images (SE-11) were not expanded once the page body had
    passed the HTML parser, which writes `<source></source>` and escapes `<`.
    Both forms are now recognised.
  - Cards in a `core/grid` get a `sizes` from its columns too (SE-09).
  - Only the first visual image on a page loads eagerly with high priority.
  - Image sizing no longer depends on knowing each block type. Lazy images get
    `sizes="auto, …"` on their sources, so browsers that support it use the width the image is
    actually rendered at, in any core or custom block type. The layout
    estimate after `auto` is the fallback; any container block type with a
    `cols` or `columns` field gives its children one. Header and footer
    partials now get variants, dimensions and sizes too, without taking the
    page's leading image slot. `auto` is set only on the generated
    `<source>` elements of a lazy image with known width and height, never on
    the `<img>`, which browsers would otherwise give a 300×150 placeholder size.
- Once a publication is done, Typeroll reads the home page once and requests
  the images it references (og:image, each `<img>`, the first `srcset`
  candidate) on every host they use. When one does not answer 200, the job
  shows `images not served` with the first failing address (`media_check`).
  Nothing is scheduled; server errors and timeouts report nothing.
- A new media host is attached and serving its files before a publication
  replaces the live site. Engine publications marked media as prepared as soon
  as Cloudflare returned a deployment, so a domain preparation that added a site
  media host published pages pointing at a host that was not attached yet, and
  their images failed until it was set up.

## 0.2.151 (candidate)

- MCP connections no longer expire. A connection made by signing in lasts until
  it is revoked in Account → AI connections, or until the person loses access;
  the 30-day limit is gone. Refresh tokens are single-use and have no practical
  expiry; one chain head per connection and client detects a replayed token and
  revokes the connection. When a grant does end, the token error says whether it
  was revoked or replayed and how to reconnect.
- A site can serve its images from its own media host, such as
  `media.<site domain>`, so image addresses do not show the organization's
  domain. The host serves the organization's public R2 bucket through a path
  rule, like the shared host, and the Pages deployment carries only pages.
  Images that earlier publications served from the website under `/media`, or
  from the shared host, keep working: `/media/*` redirects to the site media
  host. The portal suggests `media.<site domain>`.
- Site admins can turn on Cloudflare Turnstile for a site's forms in the portal,
  under Forms → Spam protection: paste the widget's site and secret keys, see
  which forms require the check, or turn it off. A new guide, Stop form spam
  with Turnstile, covers the portal, the API and AI agents.
- REST API parity with MCP is documented and enforced. A generated REST API
  reference lists the REST call behind every MCP tool, with its parameters and
  required permission; CI fails when a tool and the page disagree, and every
  tool must call the REST API. A new guide, Use the REST API, covers
  credentials, several organizations and errors.
- Personal API tokens: create one in Account → AI connections for scripts. It
  has your access in every organization (name one per request with the
  `Typeroll-Organization` header) and is shown once. A token can be limited to
  some organizations, made read only or set to expire; at most 20 are active.
  The list shows when each was last used.
- Writes through personal connections and tokens are audited with the person's
  user id, and organization routes are audited on the organization. Discovery
  (`GET /api/v1/organizations`, `/api/v1/sites`) ignores the organization header.
- Images in multi-column layouts load a fitting variant. Repeater items in a
  grid, masonry, carousel or justified layout, and blocks in either side of
  `core/columns`, get a `sizes` that matches their column width until the layout
  stacks, and a `core/image` with a maximum width never asks for more. An image
  that already sets `sizes` keeps it. Before, every image used the generic
  "(max-width: 768px) 100vw, 800px", so a 300 px card loaded a 1024 px variant.
- A `core/image` with a mobile image gets AVIF and WebP variants for both
  images: the mobile sources under its media query, then the desktop sources,
  each with its own `sizes`, with the originals kept as fallbacks. Before, this
  art-directed `<picture>` served only the original files.
- Only the first visual image on a page, and a second one close to it, load
  eagerly with high priority. An image far below the first, such as a banner
  after a short article, stays lazy.
- Large share images are no longer shared as the uploaded original. When a
  page's og:image is a JPEG, PNG or WebP over 300 kB or wider than 1200 px, the
  build makes a JPEG copy at most 1200 px wide (aspect ratio kept, never
  upscaled, under about 300 kB) from the image's own prepared WebP variant, and
  points og:image, og:image:width/height and twitter:image at it. Smaller share
  images stay as they are, and the page's srcset still offers every large
  variant. The copy travels with the publication; no build engine update is
  needed.

## 0.2.150 (candidate)

- Background image preparation no longer stops for good when its build waits
  behind a long publication. The build kept the 15-minute queue limit meant for
  someone waiting on a publication, failed with `build_queue_timeout`, and the
  job reported only "Image preparation stopped". Preparation builds now wait
  until their six-hour deadline. Passing stops (an engine update, a runner
  Cloudflare did not start, a lost lease, a step time limit, an interrupted
  transfer) start a new round after 5 minutes, doubling up to an hour, and never
  end the job. `get_media_preparation` reports `retry` and `error_code`. A job
  that does fail names its cause, code and `failed_build_task`.
- `build_progress` separates planned media windows from retries. Large media
  sets are prepared in windows of about 12 minutes, so `attempt` rises in a
  healthy build. `media_continuations`, `retries`, `attempt_limit` and
  `deadline` now say which is which, and the portal shows "part N" instead of
  "attempt N".
- Static output on customer Cloudflare engines has no total size cap. The
  512 MiB limit was Typeroll's own; Cloudflare Pages limits only 20,000 files
  and 25 MiB per file. The engine uploads large outputs in runs of at most
  256 MiB and 4,000 files, each with a fresh upload grant and time limit, and
  deploys once. A build that exceeds a limit logs `TYPEROLL_OUTPUT_LIMIT` with
  the limit, totals, largest files and largest folders. Organization build
  engines must be updated to use chunked uploads.
- Cloudflare Turnstile for site forms, against spam from bots that fill in
  forms in a real browser. `set_form_spam_protection` stores a Turnstile
  widget's site key and encrypted secret (checked with Cloudflare); published
  forms render the widget and send its answer with the first step. Each form
  requires Turnstile once its republished pages send a verified answer, so
  earlier pages keep working until then. The forms runtime is version 3.
- Images are served from the organization's shared media host by default. When
  the organization has one and the site has no media host of its own, the build
  engine writes images directly to the customer's public R2 bucket and the Pages
  deployment carries only pages, so large media libraries no longer hit Pages
  file limits or slow every publication. Images that earlier publications served
  from the website under `/media` move there on the next publication, and one
  `/media/*` 301 redirect keeps their old addresses working. Publication
  verification treats redirected media paths as moved. Site icons on a separate
  media host are read locally for the favicon files only.

## 0.2.149 (candidate)

- A published form on the customer's domain can load its live choices again.
  The CSRF origin check rejected `/api/forms/options` from any origin outside
  the portal allowlist. It is now exempt like `/api/forms/submit`, which it
  matches in protection: the same signed form token, a per-IP rate limit and
  read-only public choices.

## 0.2.148 (candidate)

- Customer-engine publications now keep which form fields load live choices.
  Core 0.2.146 added them to the public runtime, but the static publication
  projection, which allowlists form fields, still dropped `option_sources`, so
  published forms kept their placeholder option. Only field names are kept,
  validated and limited to 20.

## 0.2.147 (candidate)

- Publication verification no longer requires a retired self-hosted theme font
  (`/_typeroll/fonts/<content hash>.woff2`) to disappear from the public host.
  When Google Fonts serves new bytes for a family, the next publication gets a
  new font file. The old file, named by its own hash and no longer referenced,
  could stay in Cloudflare's edge cache, so the publication failed with
  `publication_cache_refresh_required` and asked for a zone-wide cache refresh.
  The exact candidate still checks the file's absence, as for retired script
  and style bundles.

## 0.2.146 (candidate)

- Published forms now load live choices from an installed App's option source,
  such as Recurring Events' open occurrences. The publication's form snapshot
  dropped `option_sources`, so the rendered form was not marked for live
  choices and kept its placeholder option (for example "Loading dates…").
  Only the field names are published; the source configuration stays in Core,
  which reads it when the browser asks `/api/forms/options`. The renderer
  already supported this, so no build engine update is needed.

## 0.2.145 / MCP 0.45.109 (candidate)

- A media retry on the build engine now waits its own 15-minute queue window.
  It used to keep the first attempt's queue time, so a retry after a slow
  provider queue expired within minutes and the job reported
  `build_queue_timeout` instead of the real failure. When a retry does time out
  in the queue, the message now names the earlier attempt's cause.
- Background image preparation skips a library image whose stored file does not
  decode, such as a truncated PNG, instead of failing every image in the Site.
  The file is recorded as unreadable for those exact bytes and listed in
  `get_media_preparation` as `unreadable_media`; uploading a working copy
  prepares it again. Storage and timeout failures still stop the job.

## 0.2.144 / MCP 0.45.108 (candidate)

- `{{site.current_year}}` in text and prose blocks, custom block templates and
  HTML content (Pages, Page templates, header and footer partials) renders the
  current UTC year as plain text, e.g. `© 2020–{{site.current_year}} Example`.
  A publication captures the year once at build start, so every page shows the
  same year; preview uses the current year. The source keeps the variable. A
  published site changes year on its next publication, not at midnight; the
  render cache includes the year, so that publication re-renders every page.
  The renderer travels with the frozen publication, so no build engine update
  is needed. Only this reserved variable expands in authored HTML; other
  `{{...}}` text is left as it is.

## 0.2.143 / MCP 0.45.107 (candidate)

- `core/prose` (Text) and `core/text` (Text line) take an optional `color`
  (**Text color**), the same field as `core/heading`'s: a palette token such
  as `on_secondary`, a palette CSS variable or an explicit CSS colour. It is
  written on the block element (`color:var(--color-on-secondary)`), so a label
  in a header or menu partial, such as "Get a quote:" on a secondary panel, can
  be a paragraph with its own size, weight and colour instead of a heading
  that comes before every Page's H1. Without the field the markup and CSS are
  unchanged, so no render version is needed. Invalid values warn at write and
  render nothing; `lint_design_tokens` reports explicit colours as it does for
  headings.

## 0.2.142 / MCP 0.45.106 (candidate)

- Long workflow runs finish instead of stopping mid-way. A run no longer
  executes as background work of the request that started it, which Cloud Run
  starves of CPU and recycles (`url_parity` on an 810-URL inventory stopped at
  724/810 and 809/810). It runs in short chunks of at most about 45 seconds of
  new work, each delivered through the scheduled-work queue (Cloud Tasks to
  the existing worker route; the self-host worker or process timers without
  Cloud Tasks). `url_parity`, `link_check`, `performance_audit` and the
  migration import save their progress and the results gathered so far after
  every chunk and continue from there, so a restart only delays a run and no
  URL is checked twice. Every chunk commits with a compare-and-update on its
  id, so a duplicate delivery does nothing, and a cancelled run stops at the
  next chunk. A read that finds a running run without a heartbeat for 3
  minutes resumes it from its saved progress, up to 3 times; only then is it
  closed as `failed`/`workflow_interrupted`. The API, MCP and status contract
  are unchanged.
- Preview links: the browser's Back button returns to the previous preview
  page. A click inside the preview added a second, frame-only history entry,
  so Back first went back inside the frame and left the address on the newer
  page. The preview frame now moves in place and each page is one entry.
- Publishing to a site's temporary address ends at cutover. Once a site serves
  its live custom domain, the same publication serves the live domain and the
  old temporary address, so every deploy is a production release. A deploy
  of such a site that is not a dry run now needs an explicit acknowledgement:
  **MCP clients and API callers publishing a cut-over site must pass
  `confirm_live_domains: true`** to `trigger_deploy` / `POST /deploy` (and in
  the config of a production `rebuild_deploy` workflow), only after the site
  owner approved the release. Without it the request returns
  `409 live_domain_confirmation_required`, naming the live URL, with
  `live_domains`, `targets` and `production: true`. Sites that are not cut over,
  dry runs, `get_preview_link` (including `include_working_copy`),
  `get_publication_impact` and verification retries are unchanged.
- `get_publication_impact`, every deploy result and the deploy job report
  where a publication lands: `production`, `live_domains` and `targets` (live
  domains first, then the temporary address).
- In the portal, the Publish confirmation names the live domains of a cut-over
  site, and the publishing menu notes that a deploy publishes to them.
- The migration recipes (`tr-migrate-wp`, `tr-migrate-multisite`), `tr-edit-site`,
  the `trigger_deploy` description and the docs say to review a live site with
  `get_preview_link` (`include_working_copy`) and to treat every deploy after
  cutover as a production release that needs the owner's approval.

## 0.2.141 / MCP 0.45.105 (candidate)

- A domain switch goes live only when Cloudflare reports the website host's
  Pages custom domain as `active`. While it is pending or deactivated, Typeroll
  asks Cloudflare to retry validation once the record points at the Pages
  project; a domain that is blocked or not active by the deadline fails the
  switch with `pages_domain_not_active` and restores automatic DNS. Previously a
  host still answered by a previous provider could be marked live while Pages
  had no active binding.
- Serving checks read the Pages custom domain too, continue daily after the
  first 30 minutes, and retry validation for a pending or deactivated domain
  (at most once per check and every five minutes). A domain that is not active
  shows `pages_domain_not_active` with the remedy, `next_action`
  `retry_validation` and the job phase `Pages custom domain not active`. Sites
  that went live earlier get these checks on their next domain read.
- `guide_publishing_domain_change` takes `action: "retry_validation"` (and
  Publishing shows **Retry validation**): an idempotent re-check of the live
  host that asks Cloudflare to retry Pages validation, never a DNS change.
- Before a switch, a website host still answered by a Cloudflare for SaaS host
  such as Kinsta shows the warning `previous_host_saas_hostname`: remove the
  domain there right before or right after approving, inside the validation
  window.
- Preview links: a link to another site, or to a portal page outside the
  preview, opens in a new tab instead of a browser error page inside the
  preview frame. The preview stays on its page; in-site, `#hash`, `mailto:`
  and `tel:` links, links with a `target` or `download`, and modifier-clicks
  behave as before. Published sites are unchanged.
- Workflow runs stopped by a portal restart no longer report `running` for
  ever. Runs record `heartbeat_at` on every step write and about every 30
  seconds during a long step; a read (`get_workflow`, `list_workflows`, the
  API or the portal) closes a run that has been `running` without a heartbeat
  for over 10 minutes as `failed` with `failure_code: "workflow_interrupted"`,
  conditionally, so a live or completing run wins. New `cancelled` status:
  `cancel_workflow` (MCP), `POST /api/v1/sites/{site}/workflows/{id}/cancel`
  and a Cancel button on the run page stop a pending, running or paused run,
  with the permission starting its type needs.
- `core/container` takes an optional `lang` (**Language of this part**), a BCP
  47 tag checked like language sections (`fr-BE`, `zh-Hant-TW`). It renders as
  `lang` on the container's element in published HTML and preview, so every
  heading, text, button and image alt inside is read in that language, such as
  a French column on a Dutch page. A right-to-left part also gets `dir="rtl"`,
  and a left-to-right part on a right-to-left page `dir="ltr"`; an authored
  `dir` attribute is kept. An invalid tag is rejected at write. Without the
  field the output is unchanged, so no render version is needed.
- `POST /api/v1/sites` (`create_site`) saves `language` at creation, in the
  site and in its settings, so `<html lang>` is right from the first build; it
  is checked like `update_site`'s and defaults to `en`. It also takes an
  optional `id`, used exactly (409 `site_id_taken` when taken) instead of the
  id derived from `name`. Unknown fields answer 400 `unknown_field` naming
  them instead of being dropped. `create-and-migrate` and `create-and-plan`
  (`create_site_and_migrate`, `create_site_and_plan`) accept the same `id`
  and `language` and refuse unknown fields the same way; MCP already refused
  unknown arguments. Responses include the site's `language`, and the docs
  list every accepted field.
- Previous website addresses no longer cost one Single Redirect rule each in
  their shared hosting zone: one `typeroll_previous_t_…` rule per new website
  host lists every previous address of that site. Older per-host rules keep
  working, are extended in place and, after go-live, merged only once the
  merged rule is confirmed. Before approval, `host_checks` warns with
  `redirect_rule_quota` (full zone, from the zone's plan) or
  `redirect_permission_missing`, each with a remedy. A redirect write refused
  during the switch no longer goes live silently: `previous_hosts` and the
  guide record the issue code, the site still goes live with the old address
  on noindex, and the new guide action `repair_previous_host_redirects` (MCP,
  API and the portal's Repair button) re-creates missing redirects of a live
  site idempotently, without a build or DNS change.

## 0.2.140 / MCP 0.45.104 (candidate)

- Render version 13: a container that is a column at every breakpoint keeps
  its children on one flex line, and Text and Heading blocks break a word that
  does not fit. A long word, URL or inline code span no longer makes every
  child, and the page, wider than a 375 px screen. Rows and fixed-width
  children are unchanged; older render versions render as before.
- `core/navigation_links` takes an optional `group_label` (render version 13):
  a visible title above the links that names the list for screen readers,
  styled by the site's Eyebrow style or `group_label_style_id`. Lists without
  a label render as before. Its link part selectors now match items at any
  depth (`li > a`), with identical output for unlabelled lists.
- Portal: the version picker's "Promote to main…" and "Reset from main…"
  buttons are styled before their dialog has been opened.
- New site setting `header_behavior`: `static` (default), `sticky`, or
  `reveal_on_scroll_up`, which hides the header on scroll down and brings it
  back compact on scroll up, with its menu behind the menu button. Its CSS and
  script are emitted only on sites that use it.
- Domains are checked about 2, 10 and 30 minutes after going live. When another
  host (for example a previous host's Cloudflare for SaaS hostname) or another
  publication answers, the domain shows `served by another host` with the
  remedy. `check_site_indexing` reports who serves each target and no longer
  judges another host's pages as the site's.
- Web Analytics setup answers `analytics_site_limit` when the Cloudflare
  account has reached its Web Analytics site limit, with the remedy, instead
  of asking to try again. Docs describe the private media `content` read.

## 0.2.139 / MCP 0.45.103 (candidate)

- Fix domain preparation failing verification when a redirect rule captures a
  per-page Markdown file (for example `/blog/:slug` and `/blog/index.md`).
  Cloudflare Pages applies redirects before files, so such Markdown files are
  now left out of the publication and no longer announced by their page.
- The build engine's static verification names the routes that did not match
  (takes effect after a build engine update).

## 0.2.138 / MCP 0.45.102 (candidate)

- Built-in interface text (tabs, pagination, tables, breadcrumbs, media
  controls, 404 page, cookie banner) in 50 languages, and right-to-left pages
  get `dir="rtl"` with a mirrored built-in layout.
- Launch readiness: `read_site_readiness` and a portal readiness check, an
  `ai_crawler_policy` site setting expressed as Content Signals, per-page
  Markdown, `llms-full.txt`, sitemap hreflang and sitemap index, FAQ JSON-LD
  from question accordions, share-image derivatives, CSS and JSON-LD linting.
- Domain launches refuse a site still set to noindex unless overridden, and
  can turn noindex off in the same step.
- URL parity retries a redirect whose later hop timed out, and follows
  query-string redirects published as inline scripts, including from 404.html.
- Media: migration failures are set aside instead of blocking, publication
  copies an original and its variants concurrently, body image URLs with a
  query string are encoded once, and imports make fewer database calls and log
  per-transfer timings.
- Builds report jobs awaiting approval separately from active jobs. Indexing
  diagnostics confirm a new site host through public DNS.
- Docs: 11 new guides, generated skill pages, a split block reference, a
  smaller `llms-small.txt` and an MCP Registry `server.json`.

## 0.2.116 / MCP 0.45.87 (candidate)

- Publish for a new domain replaces main at the current address before DNS
  changes. DNS approval reuses that same commit and artifact without another
  push, build or upload. Later content publications retain the new origins.
- Separate saved future hosts, embedded publication origins and verified traffic.
  Guard DNS approval against concurrent publications and stale artifact receipts;
  preserve published origins when later provider checks fail.
- Refresh domain setup without rebuilding. Retain certificate, redirect,
  validation-window and rollback checks; DNS rollback does not revert content.
- Update portal guidance, public/API docs, MCP tools and starter migration
  workflow. Legacy preview-branch preparations require one explicit main
  publication. Render version remains 11; no sites are republished automatically.

## 0.2.115 (unreleased)

- Render version 11 restores contextual heading spacing through columns and
  grids, with or without saved heading roles. Opening headings remain flush;
  explicit article spacing applies once and named styles keep precedence.
- Navigation groups retain 44px touch targets without additional vertical
  gaps by default. Explicit gaps and compact desktop settings are preserved.
- Versions 1–10 retain their recorded output; preview the upgrade before
  rebuilding an existing site.

## 0.2.114 (candidate)

- Domain promotion verifies the retained artifact with the new main commit, so
  its completion resumes the approved cutover. Normalize removed CNAME-only
  DNS settings when a redirect changes record type, retaining conflict guards.

- Add fluid type/spacing defaults with mobile and desktop ratios, rhythm and
  prose line length. Named scales accept responsive maps and safe clamp values.
- Add a sandboxed three-width typography preview in Site settings → Design.
- Render version 10 scopes heading margins to editorial flow and removes top
  role margins from opening boxed headings. Component padding/gaps own titles.
  Existing render versions stay unchanged; preview cards/boxes before upgrading
  and rebuilding. Standard styles now use named steps; saved roles are preserved.
- Report unclaimed build steps separately, revoke expired queued steps without
  replacement execution, and distinguish waiting for another publication from
  a worker outage. Classify GitHub 422 failures without exposing provider data.
- MCP 0.45.85 exposes responsive scales and typography; updated design/migration
  recipes and starter QA check heading spacing at three widths.

## 0.2.113 / MCP 0.45.84 — Security follow-ups

Sessions

- Signing out ends that browser's sign-in on the server: copies of the session
  cookie, including copies refreshed by the rolling refresh, stop working. Other
  devices and MCP connections stay signed in. Enable a Firestore TTL policy on
  `expires_at` for `revoked_sessions` and `session_lineage`.
- The session cookie is verified, and the sign-out list read, once per request
  instead of once per session read.

Media

- SVGs are parsed and rebuilt from an allowlist on upload, import, storage
  migration and publish; an upload or import that cannot be sanitized is
  refused (`media_svg_invalid`). Platform-storage SVG uploads stay private
  until finalize.
- A stored SVG that cannot be sanitized no longer stops a publication: the file
  is left out, its page references become empty, and the deploy job lists it
  in `job.warnings`. A dry run checks legacy SVGs without writing anything.
  Preparing a domain change of a publication that still contains an
  unsanitized SVG returns `409 media_svg_unsanitized`: publish the site once
  first.
- Legacy SVGs in the platform bucket are rewritten in place once by the deploy
  backfill; later deploys skip them. One that cannot be sanitized is served as
  a download only when it contains script-capable content, otherwise it is left
  unchanged; both are reported in `job.warnings`. Purge the media CDN cache
  after the first deploy: cached copies of the old bytes can otherwise persist
  for their cache lifetime.
- Uploads and imports whose filename has no extension, or one of another type,
  get the type's extension appended (`logo` → `logo.png`, `x.html` →
  `x.html.png`); the response returns the stored `filename`. Renaming a
  `filename` or `public_path` to a mismatched extension returns
  `400 media_extension_mismatch`; unsupported types return
  `415 media_type_unsupported`. Legacy records with a mismatched name get the
  type's extension appended at publish and page references are rewritten; old
  direct links to those files change.
- The Media library, picker and chat uploads remove a new file only when
  finalize refuses the file itself (400 `media_svg_invalid` or
  `media_extension_mismatch`, 415, 422); a revision conflict or rate limit is
  retried and other errors keep the file.
- Static `_headers` sandbox `*.svg` and `*.xhtml` responses.
- Self-hosting: set the optional `R2_PRIVATE_BUCKET` (a bucket without public
  access) for SVG and draft uploads; `self-host:check` warns when it is
  missing, and the GCP plan binds it when `secrets.R2_PRIVATE_BUCKET` is set.

Forms

- Webhooks get one attempt of at most 3 s during the visitor's request (at most
  three webhooks); the rest retry in the background after about 1, 5, 30 and
  120 minutes with the same event id. On the Extension actions endpoint a
  queued retry counts as `ran`.
- Submissions no longer store the visitor's IP address or user agent; legacy
  values are hidden (IP from everyone, user agent from non-admins).
  `scripts/scrub-submission-network-data.mjs` removes the legacy fields from
  stored submissions (dry run by default).
- New opt-in `form_submission_retention_days` site setting (30–3650, off by
  default) deletes completed submissions after the period. Enable a Firestore
  TTL policy on `delete_at` for the `submissions` collection group.
- Rollback: Core 0.2.112 and earlier do not process `form_webhook_retry`
  scheduled work. A rollback parks every pending webhook retry: it is not
  delivered, also not after upgrading again, and its delivery record keeps the
  queued payload. Stop new submissions or let pending retries finish (at most
  about 2 hours 40 minutes after the last submission) before rolling back.

Extensions

- Extension ids are reserved per developer Organization; registering an id held
  by another returns `409`. `scripts/audit-extension-ids.mjs` reports and
  backfills reservations (dry run by default).
- Every installation token carries `developer_org_id`; providers should verify
  it in addition to `aud`. A later release will move `aud` to a developer-scoped
  value after an announced deprecation window.

## 0.2.112 — Non-root legacy Pages uploads

- Run the legacy Cloudflare Pages upload (wrangler) beside the build output in
  the OS temp directory. Since 0.2.111 the image runs as `node`, and wrangler's
  `.wrangler/tmp` under the read-only application tree failed with a permission
  error.

## 0.2.111 / MCP 0.45.83 / WordPress helper 0.4.0 — Security hardening

Rendering and portal isolation

- Escape `<style>` text inside SVG and MathML when sanitizing, so sanitized
  HTML can never carry markup there; ordinary page CSS is byte-identical.
  Password inputs are removed from authored HTML.
- Sandbox every HTML response from `/api/forms/submit`, the global block
  preview and the editor canvases; portal pages can no longer be framed by
  other sites. Page HTML is stored sanitized on every save path.

Access control

- Extension credentials: scopes are matched against the route below the site
  id, credentials act with their scope's own permission instead of admin,
  removing a scope takes effect on existing credentials, and credentials can
  no longer take over or delete other forms or change scripts, robots or
  `staging_url`. Private allow-lists use `org/site` entries; credentials see
  only their own app guide. The developer API refuses malformed
  `allowed_site_ids` entries, and `extension install --site org/site` writes
  the `org/site` form.
- Only admins of the owning Organization can mint site API keys, rotate
  Extension credentials or manage shares. Site lifecycle changes refuse keys
  minted through a share, and revoking a share revokes such keys. Listing key
  metadata requires admin.
- Organization API keys and invites require an owner or admin. Invites are
  stored, single-use by default and revocable; earlier invite links stop
  working. `/api/v1/organization/invites` accepts `max_uses` and `email`, lists
  invites and revokes them (MCP `list_organization_invites`,
  `revoke_organization_invite`).
- Changing a Site's slug or domain requires admin. Fallback hostnames are
  claimed globally, and a DNS record or custom domain held by another project
  is never overwritten (`409 slug_unavailable`).
- Preview links need write access and chat settings changes need admin. Workflow pages no longer expose helper keys.

Outbound requests

- One guarded client for WordPress migration, preflight, URL verification,
  link checks, sitemaps, webhooks and diagnostics: public addresses only
  (including IPv4-mapped, NAT64 and 6to4 forms), connections pinned to the
  validated address, every redirect re-validated, time and size bounded.
  Migration only fetches item links on the source site. Self-hosted installs
  can allow private migration sources with
  `TYPEROLL_ALLOW_PRIVATE_NETWORK_FETCH=1`.
- SMTP connectors accept public hosts on ports 25, 26, 465, 587, 2465, 2525 and
  2587 and report generic errors.

Forms and Analytics

- Rate limits use the trusted proxy hop (`AUTH_TRUST_PROXY_HOPS`); proof of
  work is single-use; bodies are bounded while read; answers must be
  primitives within length limits; autoresponders to submitted addresses are
  throttled; app-targeted forms refuse direct submissions. New Analytics
  tokens use a separate signing key (`analytics-v2`; v1 still accepted).

Packages, images and release

- WordPress helper 0.4.0 exports only public post types, returns protected
  posts without content, refuses underscore meta outside an allowlist, reduces
  ACF user and post objects and accepts its key only in the header.
- MCP 0.45.83 sends a workspace key only to the hosted portal or one matching
  `TYPEROLL_API_URL`, and requires HTTPS except on loopback.
- The Core image runs as `node`. Compose trusts one proxy hop and keeps
  publishing and signing secrets out of the public forms service.
- Release OSS reuses only the image digest recorded by Tests, grants each job
  only its own permissions and pins actions by SHA.

## 0.2.107 / MCP 0.45.81 — Focused settings and guided domain migration

- Split Site settings into seven linked sections with independent saves and retained unsaved inputs.
- Add a shared UI/API/MCP domain checklist, explicit DNS inventory review, bounded validation and journaled traffic rollback.
- Preserve verified candidates when only redirect hosts change; reuse compatible origin-only output and promote the same artifact without a second build.
- Retry transient media preparation failures in the same frozen job. Share Pages redirect limits between preflight and upload.
- Retain explicit late domain preparation: normal publication keeps using the active or temporary address, and newer content invalidates an older candidate.
- Keep design tokens editable in the Design section without resetting unrelated settings.

## 0.2.106 / MCP 0.45.80 — Site design tokens and migration safeguards (unreleased)

- Make the expanded mobile site selector scroll with the drawer (F33, from PR #82).
- Resolve palette names in block colour fields in static output and preview;
  preserve stored names and report unknown colours as `field_type_mismatch`.
- Add configurable typography, spacing and line-height scales, responsive step
  values, palette-first editor controls and a site-owned mono font role.
- Add read-only `lint_design_tokens`, non-blocking launch findings and a starter
  dry-run migration for exact, unambiguous scalar hex matches in a test Version.
- Keep normal publication on the active/temporary host after future domains are
  saved. Prepare the last published snapshot for a domain switch only on explicit
  request; release waiting candidates from the publication lock, reject outdated
  cutovers and disclose frozen indexing settings in UI/API/MCP (F35).
- Add local ICC-aware original-to-sRGB image preparation and source-media
  archival guidance; never delete originals or automatically retire hosting.
- Update public docs, design/migration recipes and generated starter guidance.
- Capability contract 0.54.0 invalidates old output dependencies. Render reference
  updates add previously unused scale/hover/mono variables and opt-in mono rules;
  existing numeric values and existing font choices retain their output.

## Core 0.2.103 / MCP 0.45.79 (prepared)

- Complete reusable migration feedback: native responsive slot/section/hero
  controls, heading-role spacing, text wordmarks, intrinsic image sizing and
  accessible click-to-load videos; refresh renderer references for the fixes.
- Check known parent backgrounds for global part styles and same-origin current
  navigation. Expose post-card image alt without losing decorative semantics.
- Discover bounded public WordPress URLs; distinguish draft targets, report
  redirect chains and exact Search Console access requirements.
- Require explicit acknowledgement of unsaved content before queueing a deploy;
  expose exact-task file/attempt progress and a signed rendering-only frame URL.

- Add version-bound migration QA helpers to the generated site workspace: unsaved-content checks, deployed URL/media checks, screenshots, card hit tests and preserved-text comparisons. Preserve edited scripts on update.
- Correct header/footer, grid and WordPress recipes; explain when public REST is sufficient and when a helper/export is needed. Record all Ulvon migration findings with priorities and follow-up scope.
- Preserve page append_seo_suffix through the working-copy/save path, including false. Existing saved preferences and customer copy are not changed.
- Fix post-card whole-link hit areas and faded body/meta contrast for all supported render versions. The render references change only for that corrective CSS; no new render version or automatic customer publication is introduced. Conflicting secondary actions now produce a write warning.

## Core 0.2.100 / MCP 0.45.77

- Expand the website workspace with owner rules, SEO strategy, canonical starter prompts and a resumable guided interview. Choose text and design/image preservation independently, with explicit asset/metadata exceptions. Keep edited project files and interview answers on update.
- Clarify that the managed WordPress import stages HTML and the external agent reconstructs editable blocks. Remove obsolete editor-conversion instructions from public docs and workflow messages; no import/conversion behavior changes.

## Core 0.2.89 / MCP 0.45.69

- Define preserve and renew migration approaches, with a shared editable-block hierarchy and continuity for every old public URL. Include art-directed hero HTML exceptions and explicit content/design acceptance references.
- Allow reasoned, exact custom-type and HTML-block reviews in composition preflight without bypassing missing dependencies or infrastructure checks. Return those decisions as `reviewed_exceptions`; hosted verification remains required.
- Align MCP recipes, generated workspace briefs, portal chat guidance and public migration docs. Remove stale HTML-first, media-host and breadcrumb guidance from the chat playbook.

## Core 0.2.88 / MCP 0.45.68

- Update Astro to the corrected 7.3 patch line and ip-address to 10.7.4 for the release security gate.

- Indexing diagnostics recognize the intentional robots block on customer temporary hosts when no future website host is saved, and report the expectation reason.
- WordPress imports prefer UTC date fields; Helper 0.3.3 labels GMT values explicitly. Generated Article and Content type dates retain known offsets; legacy timestamps with unknown timezone use date-only precision rather than invented UTC. Existing content is not rewritten.
- Hosted MCP regression coverage verifies domain redirect/cutover fields in full and compact catalogs and calls; document refreshing stale client catalogs. Both fields were already served by production MCP 0.45.67 at verification time.

## Core 0.2.87 / MCP 0.45.67

- **Cloudflare permissions for Analytics and redirects are part of onboarding.** When the deployment lists them in `TYPEROLL_PUBLISH_CLOUDFLARE_OPTIONAL_SCOPES` (and the OAuth client allows them), Connect Cloudflare requests Account Settings Write and Account Analytics Read (Analytics) and Dynamic URL Redirects read/write (redirect hosts) together with the publishing permissions. Unset, Connect Cloudflare requests exactly what it did before.
  - Existing connections show **Approve update** on their Cloudflare card. One approval renews every connection in the Organization that uses the same Cloudflare account (each keeps its own grant; Cloudflare may show its consent page once per connection); existing permissions, keys and Sites are kept. The approval enables Analytics on no Site.
  - New Publishing → **Analytics** overview lists the Organization's Sites with Analytics on/off and setup status and enables or disables several at once; the same through `GET/POST /api/v1/organization/analytics` and MCP `list_organization_analytics` / `set_organization_analytics`, with a result per Site. Analytics stays opt-in per Site.
  - With the redirect permissions, the `www` redirect rule is created automatically; without them `redirect_rule_required` names the update.
  - `read_organization_publishing_connections` (`cloudflare_permissions`) and `diagnose_organization_cloudflare_connection` (`permissions`) report analytics provisioning, analytics reports and redirect rules with the exact missing scopes and the one next step.

## Core 0.2.86 / MCP 0.45.66

- **Everything the built-in chat knew is available to your own agent.** With the portal assistant now optional per Organization and Site, its help moved to MCP:
  - New MCP tools `add_faq_schema`, `add_recipe_schema` and `add_event_schema` build validated schema.org JSON-LD (ISO 8601 dates and durations, currency with prices, absolute URLs) and merge it into the page's draft `json_ld`: a node of the same `@type` is replaced and other nodes are kept, and invalid existing JSON-LD is refused instead of overwritten. The portal chat uses the same builder, so it no longer replaces a page's whole `json_ld` when adding an FAQ.
  - The chat's playbook (preview links, images, page edits, site-wide changes and reusable sections, header and footer, settings, analytics with the cookie banner, URL and SEO conventions) is now in the `tr-edit-site` and `tr-seo` recipes and the agent guide. The starter design notes are the new `tr-starter-design` recipe, which the chat also reads.
  - AI workflows (content generation and improvement, schema markup, site planning) say what to do on `ai_not_enabled`: don't retry; do the same work with `tr-content-write`, `tr-seo` or `tr-new-site`. Failed workflow runs record a stable `failure_code`.
  - Fixed: `schema_markup` without AI access skipped every page and reported success; it now fails with `ai_not_enabled`.
  - The agent workspace starter points agents at the everyday-request recipes.
- **"Check your email" continues by itself.** Only the server knows whether an address is confirmed, so the page now asks it when it opens (including after the confirmation link brings you back), when the tab is shown again, and every 10 seconds for 15 minutes while it is visible, then continues automatically. The "I've confirmed my email" button is gone; **Send confirmation email** is the main action.

## Core 0.2.85 / MCP 0.45.65

- **Breaking: no platform AI key. Each Organization adds its own and chooses its Sites.** The built-in AI assistant used one server-wide `ANTHROPIC_API_KEY`, so every editor in every Organization used the platform's account. Owners and admins now add the Organization's own Anthropic key in Organization settings → AI assistant (or `PUT /api/v1/organization/ai/key`, MCP `set_organization_ai_key`). The key is verified with Anthropic, encrypted with `INTEGRATIONS_SECRET_KEY`, never returned (only its last four characters) and used only on the Sites the admin selects (all Sites, or a list; none by default). On a Site without access the chat, its entry points and the AI workflows are hidden or refused with `ai_not_enabled`; "Plan a new site with AI" refuses before creating anything. A shared Site uses its owner Organization's key. MCP, the public API, OAuth connections and API keys are never affected: people's own agents work on every Site. `ANTHROPIC_API_KEY` is no longer read; self-hosters see a warning if it is still set. After upgrading, nobody has the built-in assistant until an owner or admin adds a key.
- **Migrations use your own agent.** The unused WordPress AI page reconstruction is removed, the built-in chat has no migration tools, and the migration recipes and guides say migrations run in Claude Code, Codex or another MCP client.
- **Confirmed email for every account, and optional GitHub sign-in.** Sign-up sends a confirmation link. Until the address is confirmed a session only reaches "Check your email" (resend, "I've confirmed", sign out): it cannot create or join an Organization, accept invites, approve MCP access, manage API keys or open a Site, and personal MCP credentials of unconfirmed accounts are refused. Sessions are re-checked on every request, so existing accounts without a confirmed email are asked to confirm at their next page view; their memberships are kept. "Continue with GitHub" (Firebase GitHub provider, `user:email` only, never repository access) appears when `PUBLIC_FIREBASE_GITHUB_SIGNIN=true`; GitHub addresses are confirmed by email like any other, and an address that already has a password account is linked after the password is entered. `login?mode=signup` opens account creation directly.
- **Analytics for customer publishing uses the Organization's Cloudflare account.** Enabling Analytics on a customer_git Site provisioned the Web Analytics site in the platform's account (or silently failed), and Insights read the platform's account. It now provisions in and reads from the Site's Hosting Group account, records which account owns the beacon, and returns structured causes and next steps from `update_app`, `read_app` and `get_site_insights` (`analytics_cloudflare_access_required`, `connection_required`, `access_required`, `account_mismatch`, `provider_error`). Creating the Web Analytics site needs Account Settings Edit and reading reports needs Account Analytics Read; "Approve Analytics access" on the Analytics card requests them. The beacon stays cookieless and outside the consent gate.
- **customer_git: redirect hosts and apex checks.** `set_publishing_domains` accepts `redirect_hosts` (for example `www`), served as a 301 to the website host by a Single Redirect rule in the zone that Typeroll creates through the Organization's connection (or shows for you to add); cutover verifies the redirect. Domain settings report `host_checks` up front: an apex needs an active Cloudflare zone in the hosting account (`apex_zone_required`, `zone_not_active` with the assigned nameservers, `apex_zone_in_other_account`). An apex that already serves traffic can be switched by approving with `accept_validation_window`, with Cloudflare's documented certificate window and the records to restore; `domain_prevalidation_unavailable` explains this instead of "contact support".
- Dependencies: vitest 4.1.12 (`@vitest/mocker` advisories GHSA-qxg6-89mg-rqv8 and GHSA-xp26-3454-mjgp; development only).
- **Migrations carry no source scripts; analytics move by ID behind consent.** A migration had copied JavaScript from the source site's WordPress plugins, and nothing in the routine or the launch gate stopped it.
  - `get_migration_launch_report` has a `scripts` section and is not `launch_ready` when a script loads or uses the source platform's runtime (`source_runtime_script`: wp-content plugins/themes, wp-includes, admin-ajax/REST, jQuery, emoji, page builders, form plugins, WooCommerce, cookie plugins), when tracking code (GA/GTM, Meta, LinkedIn, TikTok, Hotjar, Clarity and others) runs outside the consent gate (`tracking_outside_consent`), or when an analytics or advertising integration is enabled with the cookie banner off (`tracking_without_consent_banner`). It inspects settings and cookie-consent scripts, live pages, partials, page templates and site block types; only `<script>` elements and block type scripts count, so copied markup that mentions a plugin class is not a finding.
  - The migration recipes (`tr-migration-evidence`, `tr-migrate-wp`, `tr-import-url`, `tr-migrate-astro`, `tr-migrate-multisite`) decide every source script: platform, theme, plugin and cookie-plugin JavaScript is never copied; analytics and advertising tags are set by ID in the Integrations app with the cookie banner on; a tag the catalog lacks goes only in `cookie_consent.scripts_optional`. `tr-import-url` no longer suggests pasting GA into `scripts_head`, and neither do the `scripts_head`/`scripts_body_end` tool descriptions or the portal assistant.
  - The WordPress migration guide explains what happens to scripts, analytics and cookie consent.

## Core 0.2.84

- Fixed: a publication whose build failed validation could be reported as failed without its validation report (`seo_report`). A status read that found the failed build marked the job failed before the publication runner attached the report, so the portal, the API and MCP could show "validation failed" without the errors that explain it until a later read. The failure now carries the report from the first read.

## Core 0.2.83 / MCP 0.45.64

- `core/image`: the mobile image (`mobile_src`) can switch at the block's or Site's breakpoint instead of the fixed 640px. `mobile_src_below` (`640` | `tablet` | `laptop` | `desktop` | `wide`) resolves against the block's `responsive_breakpoints`, else the Site's, and switches below that width (`(width < 768px)` for a laptop width of 768px). `mobile_src_below_px` (320–2560) sets an exact width and takes precedence. Unset, the markup is unchanged (`(max-width: 640px)`), so no render version is needed. On moveria.se the mid-article banner switched at 640px while legacy switched below 768px, so 641–767px showed the wrong image.

## Core 0.2.82

- Security: sanitize-html 2.18.1 (from 2.17.7), the sanitizer Core uses for rich text. It fixes content rendering after an implied close in non-text tags such as `<noscript>` ([GHSA-x3q4-9hxx-gx8m](https://github.com/advisories/GHSA-x3q4-9hxx-gx8m)), a SMIL animation namespace-prefix bypass that allowed `javascript:` URLs ([GHSA-374f-7chj-9948](https://github.com/advisories/GHSA-374f-7chj-9948)) and `javascript:`/`data:` URLs in `meta http-equiv="refresh"` content ([GHSA-cv27-6wvh-8x7j](https://github.com/advisories/GHSA-cv27-6wvh-8x7j)).
- Security: vite 8.2.4 (from 8.2.2) fixes the high-severity launch-editor advisories, which affect only the development server.

## Core 0.2.81 / MCP 0.45.63

- **Render version 9: container shadows above the next block.** A `core/container` with `shadow: "subtle"` or `"header"` was `position: static` without a z-index, so the next block, such as a hero with a background or image (`position: relative`), painted over its shadow; on moveria.se the header banner's shadow did not show on `/` or `/tips-om-flytt/`, and the only workaround was `inline_style`. From render version 9 such a container is `position: relative; z-index: 10`, so its shadow shows over the following blocks. A sticky container keeps z-index 100, and 10 stays above block-internal layers that form no stacking context (the hero's content is z-index 2), so a menu opening from a shadowed header lands above the next block. The `header` shadow becomes `0 2px 6px rgb(0 0 0 / 20%)` instead of `0 2px 5px`, as legacy headers draw it. A shadowed container is now the containing block of its absolutely positioned content. Versions 1–8 render as before; a browser test checks the shadow, a dropdown over a hero, sticky and unshadowed containers, and the old behaviour on version 8.

## Core 0.2.80 / MCP 0.45.62

- **Block parts: style any part of a core block with a named style, without site CSS.** An audit found 421 presentational values (size, weight, radius, spacing, opacity, underline, shadow, colours) in the CSS of 49 core blocks that no field, style or variable reached; moveria.se's underlined category heading links were one. Every core block now declares its parts (`BlockType.parts`: name, selector, style kind), 229 in all, listed by `read_block_type` and in the docs.
  - Choose a style for a part on one block (`data.part_styles: { <part>: <style id> }`, or the block's existing style field such as `eyebrow_style_id`), or for every block of a type (a style's `parts: ["core/rich_heading.link"]`). The block's choice wins. Blocks whose surface is the block itself got a `style_id` (card, CTA, accordion, table of contents, search, divider, icon, columns, tabs, form fields, template blocks); the repeater got `group_title_style_id` and `pager_link_style_id`.
  - Part rules are scoped to the block, beat its own CSS and the shared text-link rules without `!important`, follow declaration order where parts overlap, and are emitted identically on published pages, previews and the editor. With no part style chosen, markup and CSS are unchanged: the render-version references did not change, so no render version is needed.
  - Every write checks part styles: unknown parts are `unknown_field` with suggestions, wrong style kinds and unreadable contrast (APCA, on the part's surface) are refused by `add_block`/`update_block` and reported by tree writes; the styles API checks part targets. Styles gain link and image kinds and `opacity`, `shadow` and `gap`.
  - A form field's invalid border wins over any chosen input style; focus indicators cannot be removed by a style.
  - Guards: a test fails on any new presentational value no part, style or variable reaches (12 documented exceptions remain, such as the hero video pause control), on any declared part that does not render, and when the documented parts table differs from the definitions. See `docs/plans/block-parts.md`.
- `core/rich_heading`: `link_decoration` and `link_hover_decoration` (`inherit` | `none` | `underline`) set the underline of the heading's links, so a category heading can link to its page without an underline while body links keep the site's Link style. Unset, the links follow the Link style (`--link-decoration`) as before; the focus outline stays visible. The attributes appear only when set, so existing markup is unchanged and the block's CSS reference is updated for every render version instead of gating it.
- MCP: `read_block_type` lists parts; `update_block` takes `part_styles`; style tools take part targets and the new properties.

## Core 0.2.79 / MCP 0.45.61

- **Render version 6: browser-default font smoothing.** The template reset no longer sets `-webkit-font-smoothing: antialiased` and `text-rendering: optimizeLegibility` on every site. On macOS that drew dark text on a light background thinner and lighter than other sites at the same weight, so migrated sites looked lighter than their originals. New sites and sites upgraded to render version 6 use the browser default (`auto`). Versions 1–5 render as before: the rule moved from `reset.css` to the theme CSS for those versions, so their computed styles are unchanged and the platform CSS reference changed in text only.
- **Render version 7: video, ratings and carousel controls.** Options these blocks declared were stored and never rendered:
  - `core/video` was a bare iframe of the authored address, so a YouTube watch address did not embed, and `poster`, `autoplay`, `loop`, `muted`, `controls` and `lazy_load` did nothing (a comment promised a URL conversion that did not exist). It now embeds YouTube (no-cookie host) and Vimeo page addresses with those options, plays video files in a native player, and has an accessible `title` (default "Video").
  - `core/hero.video_url` plays a video file as a muted, looping background with the image as poster and a pause button; nothing plays when the visitor prefers reduced motion.
  - `core/testimonial.rating` shows whole stars with "Rating: 4 out of 5" ("Betyg: 4 av 5") for screen readers.
  - Repeater carousels (`core/testimonials` and `layout: "carousel"`) get previous/next buttons, a dot per item and optional autoplay with a pause button, per `show_arrows`, `show_dots` and `autoplay`. Autoplay stops on hover, focus and pause, and never runs under reduced motion. Items scroll in a track inside the block; without JavaScript it still scrolls.
  - Versions 1–6 render byte for byte as before. Block types can now version their `script` as well as template and styles (`render_versions[].script`), so the new hero and carousel runtimes and their `data-block-type` hooks reach only version 7 sites. Site block types cannot write `render_versions`, and the publication carries no script from them.
- **Render version 8: text on theme colours by APCA.** The automatic black/white text on primary, secondary and accent used the WCAG 2 ratio, which overrates dark text on mid-dark saturated colours: on #00a19c it picked #111827 (APCA Lc 44.0) over white (Lc 63.9). From version 8 the choice uses APCA (APCA-W3 0.0.98G-4g, `packages/shared/src/contrast.ts`). Versions 1–7 render as before; a new reference records site style and theme colour CSS per version.
- New: `colors.on_primary`, `colors.on_secondary`, `colors.on_accent` choose the text colour on each theme colour (Settings → Colors: Automatic or a colour, with both measures; v1 API validates hex, `null` clears; MCP and the static publication carry them). A chosen colour applies on every render version; one below APCA Lc 60 is kept with a warning that gives both measures and the automatic alternative.
- Style contrast checks use APCA levels by size and weight (body Lc 75; non-body text from 16px/600, 21px/500 or 24px/400 Lc 60; from 24px/700 or 36px Lc 45; secondary text 15 less) and report Lc and the WCAG 2 ratio. Text that fails both APCA and WCAG 2 AA is refused; text that misses its APCA level but meets WCAG 2 AA is saved with a warning. Style writes return `{ style, warnings }`. Adding standard styles still adapts an unreadable palette colour, but each change is now reported in `warnings` instead of happening silently. White at 16px/600 on #00a19c passes for buttons; note that it does not meet WCAG 2.1 AA below 24px (18.66px bold).
- `add_block` and `update_block` reject `data` keys the block type does not declare: 400 `unknown_field`, naming each key with where it belongs (`item_overrides.<key>` for an item-block field on a repeater or its aliases, `style_overrides.<key>` for an override name, else the closest field names). Nothing from a rejected request is written. Aliases accept their own and their target's fields; keys the renderer reads without a declaration (`responsive_breakpoints`, names a site type's template or composition reads, a conditional's condition) are allowed. Page, partial, batch and working-copy writes save and return `unknown_field` warnings. `set_block_responsive` rejects undeclared fields. In the v1 API, `null` in `update_block` removes a key.
- Block write answers can be compact: `response: "summary"` (body or query) on add, update, move, remove, duplicate and responsive returns the block, `parent_id`, `slot_index`, `position`, `has_unsaved_changes` and warnings instead of the whole tree. The HTTP default stays `"tree"`; MCP asks for the summary by default (as a query parameter, which an older Core ignores) and takes `response: "tree"`.
- `create_page` no longer renames an explicit slug: a slug or path already in use, including by a draft or an unsaved draft, answers 409 `slug_in_use` / `path_in_use` with `details: { page_id, path }`. Only a title-derived slug is numbered, with a `slug_adjusted` warning. When only the internal id is taken, the id is numbered and the slug kept. The portal's New page form shows a notice when it numbered a taken slug.
- Fixed: `core/form.submit_label` was ignored because `formSource` received only the form id. It now receives the block's options (`formSource(formId, { submit_label })`) and the label replaces the form's `submit_text`, in published pages and previews.
- Fixed: a required radio or checkbox group was enforced only by the server. A required radio group is now required in the browser, and a required checkbox group needs one checked box before the step is sent (the browser's own message and focus). Groups that are not required render as before.
- New setting **Typography → Font smoothing** (`fonts.smoothing`: `auto` or `antialiased`, `null` clears it) for light text on dark backgrounds. An explicit choice applies on every render version. The v1 settings API validates it, and the static publication carries it.
- Fixed: an address field with `suggest_address` looks like the block's other fields. Google's `PlaceAutocompleteElement` replaced the block input with its own fonts, 1px black border, 3px radius, 50px height and `color-scheme: light dark`, and none of the block's input settings reached it. The Places loader now maps the block's field contract (`--tr-field-*`, set by `core/navigation_form` from its input settings) onto the element's supported styling: host properties, `::part(input)`, the prediction parts and the `input-icon` slot. Border, radius, height, padding, background, text colour, font, size and placeholder colour match a plain field at every breakpoint; the colour scheme follows the site; the magnifier takes the field's text colour; the suggestion list uses the block's font; and the Maps API's Roboto and Google Sans stylesheets are not loaded. Focus ring, keyboard selection and the handoff are unchanged. This is an ungated fix: it applies on every render version, and only to fields with suggestions.
- `core/navigation_form`: `button_icon` (core icon name or text, rendered after the label with `aria-hidden`), `button_icon_size_px`, `button_icon_gap_px` and `button_font_weight` (responsive; default 600). Unset, the markup and the computed button are unchanged, so the block's CSS reference is updated for every render version instead of gating it.
- Block field types: a number field written as numeric text, such as `active_font_weight: "600"` on `core/tabs`, renders as that number, including values already stored. Values that still cannot render (non-numeric text in a number field, text in a boolean field, a select value outside its options) are reported as `field_type_mismatch` write warnings with the path, the field and the expected type. `add_block` and `update_block` now return warnings for the fields they write, checked against core and the site's own block types; page, partial and batch writes report core block types.
- The Places loader uses Google's `quarterly` release channel (Maps JS 3.65 at the time of writing) instead of `weekly`, so Google's element changes reach sites once a quarter and can be checked first. Everything the loader uses exists in 3.65.
- Page, partial and batch writes check block trees against the site's own block types as well as core (`field_type_mismatch`).
- Migration recipe: `tr-migration-evidence` has a section on reporting platform gaps instead of patching them with site CSS, with the five causes to check and the fields a report needs.
- Guards against settings that are stored and never reach the page. See [docs/plans/field-presentation-contract.md](docs/plans/field-presentation-contract.md).
  - A browser test compares the suggestion field with a plain field at 390 and 1280 px in light and dark browsers. It runs against a stand-in with Google's default styles and against the real element from the quarterly channel; the second variant is skipped, with the reason, only when Google is unreachable. It runs in Chromium, Firefox and WebKit in CI.
  - Every schema field of every core block must change the rendered markup or CSS when set. Fields that need runtime data are listed with where they are tested. The test found eleven fields that were accepted and never rendered, all fixed in this release (above); a field added to the known-defect list later fails the test once it starts rendering, so the list stays true.
  - A browser test drives the carousel controls, autoplay and reduced motion, the hero video's pause button, a YouTube embed through the published sanitizer and a required checkbox group, in Chromium, Firefox and WebKit in CI.
  - Every `SiteSettings` field, read from the type, must be carried by the static publication or listed as deliberately unpublished.
  - Declarations on bare element selectors in `reset.css` and `global.css` must be neutral resets, read a variable a setting or style sets, or be listed with how a site changes them.
  - A unit test fails when a block writes a presentation variable that no platform CSS reads.
- MCP: `update_site_settings` describes `fonts.smoothing` and `colors.on_*`; `update_block` describes `field_type_mismatch` and `unknown_field`; the block write tools answer compactly; `create_page` and `clone_page` describe slug conflicts.

## Core 0.2.74 / MCP 0.45.56

- Fixed: the first publication after upgrading to Core 0.2.72 or 0.2.73 failed while preparing media (`media_build_process_exit_1`) for every site with already-published images. Media receipts recorded the exact image encoder, and reuse required it to match, so the sharp 0.35.5 security update rejected every receipt written by 0.35.4 (`Invalid media completion receipt`). A receipt is now reused when its variant verifies against its own SHA-256; the encoder is still recorded, and a changed transformation still requires a new recipe version in the object key. Nothing is encoded again.
- Every failed build now says which step failed, why and what the step printed. The build engine keeps the output of each step (both streams) instead of only matching a few system codes, removes the attempt's exact credentials and anything credential-shaped, writes the tail to its own build log (`TYPEROLL_BUILD_LOG`, `TYPEROLL_BUILD_CAUSE`) and reports the cause and the last 40 lines with the failure. The coordinator redacts it again. The deploy job's error reads, for example, "The build failed while preparing images and files: the step exited with code 1. Cause: Error: Invalid media completion receipt." with the code last; `failure.diagnostic` keeps `{ cause, lines }`, and the portal shows them under **Build output** on the deploy status and in the deploy history. This works for the Cloudflare and the GitHub engine, and for failures of the build supervisor itself.
- Every reported failure code has a readable step and reason: dependencies, media, Extension assets, rendering, upload and verification; time limits, exit codes, missing modules, native modules that cannot load, disk and memory exhaustion, storage transfers, output limits and an engine too old for this Core.
- **Publishing → Builds** says **Build engine update available** when a ready engine runs older generated code than the installed Core. Publishing keeps working. Update the engine to get readable build failures.
- MCP: `get_deploy_status` describes `failure.diagnostic`.
- Release gate: `scripts/publication-upgrade-check.mjs` publishes media prepared by each of the three previous Core releases, using that release's own media code and locked sharp and S3 client, with the release candidate. A candidate that cannot publish what an earlier release prepared, changes the bytes of a published file or prepares media again under the same recipe version does not ship. It reproduces the 0.2.72 failure against the earlier media code.

## Core 0.2.73 / MCP 0.45.55

- Preview writes the page identity attributes on `<body>` (`data-route`, `data-page`, `data-content-type`, `data-template`, `data-depth`), the same as the published build, so page-scoped CSS such as `body[data-route="home"] .header-banner` looks the same in both. The docs show how to vary a block in a shared partial by page with its own `custom_class`.
- `core/image` gets `spacing_before_px` and `spacing_after_px` (0–480 px, per breakpoint). In page flow the larger of the value and the next block's own space applies; in a Container or Grid the gap is added. Unset changes nothing, so existing pages render as before: the markup is identical and the two new rules only match the attributes a set value adds, so the image CSS reference is updated for every render version instead of gating it.
- A failed build on the Cloudflare build engine names its cause. Typeroll reads the build's log with the organization's build connection, once, and appends the most specific failure line to the deploy job's error (`Build log: …`) instead of only "Check the build log". `failure.provider_log` keeps the step (build or verification), the Cloudflare build ID and the last 60 lines, with credential-shaped values removed and digests and commit IDs kept. The portal, API and MCP `get_deploy_status` show it; an unreadable log leaves the job unchanged.

## Core 0.2.72 / MCP 0.45.54

- Security: @modelcontextprotocol/sdk 1.32.1 (GHSA-6qxp-vccf-f47h; minimum raised to ^1.31.0) and sharp 0.35.5 (GHSA-wq5f-xc86-pv6w, librsvg CVE-2026-96889).
- Release: live documentation verification retries a page that still answers 404 at the edge for up to 30 seconds after `release.json` reports the new source, instead of failing the release on the first request. The deliberate 404 check is unchanged.
- Tests: the GitHub setup-return test checks that the foreign installation id was not recorded, instead of searching the stored diagnosis for `999`, which also matched timestamps ending in `.999`.

## Core 0.2.71 / MCP 0.45.53

- A top-sticky or fixed site header now reserves its own space. The page runtime measures the header's bottom edge and sets `html { scroll-padding-top }` to it plus 16px, updating when the header resizes or crosses a breakpoint. Fragment links and `:target`, `scrollIntoView()` from blocks and Extensions, and `focus()` on form fields land below the header, on the published site and in preview. Pages without a sticky header, and sites that set their own `scroll-padding-top`, are unchanged. The outline adds only clearance the page has not already reserved, so its links land on the same line. Remove tenant `scroll-margin-top` offsets that duplicate it.
- Publishing: Media storage is the last card in the Cloudflare tab, and the Cloudflare tab turns green only when both the account and media storage are ready. Links to `#media` and `#media-title` open the Cloudflare tab.
- MCP: `tr-page-template` describes the native header clearance.

## Core 0.2.70 / MCP 0.45.52

- Publishing is split into tabs: GitHub, Cloudflare, Media storage, Builds, Hosting Groups and Domains. Each tab shows the status symbol of its cards (ready, in progress, needs attention), so a problem stays visible from any tab. Existing links such as `/app/settings/publishing#publishing-builds` and `#media-title` open the matching tab, and returning from Cloudflare authorization opens the Cloudflare tab.

## Core 0.2.69 / MCP 0.45.52

Several Typeroll Organizations may use one Cloudflare account, for example one owner with several companies kept apart so that a site can be transferred later.

- Fixed: an Organization could not connect a Cloudflare account that another Organization had ever connected (`claimed_by_other_organization`). The reason told people to disconnect it there or ask for a transfer, but disconnecting kept the claim and no transfer existed.
- Shared Cloudflare accounts:
  - The account claim lists the Organizations and Hosting Groups that use the account. Joining an account another Organization uses requires a person who is an owner or admin of at least one Organization that already uses it. The role is read from the member documents when the account is connected, for OAuth (automatic connection and account choice), API tokens and Hosting Groups.
  - The person confirms first: the card says **This Cloudflare account is also used by: …**, naming only the Organizations they administer, and that sites stay separate. A single authorized account that other Organizations use is offered as a choice for this confirmation instead of being connected directly. The portal routes return `409 shared_account_confirmation_required` with `details.shared_with`; the request is repeated with `confirm_shared_account: true`.
  - Anyone else gets `claimed_by_other_organization`, now with `who: organization_admin`, a message that names no other Organization and says who can connect the account (an owner or admin of an Organization that uses it, or Typeroll support), and a link to [Sharing one Cloudflare account](https://typeroll.com/docs/guides/cloudflare-troubleshooting/#sharing-one-cloudflare-account). An organization API key (API and MCP) cannot join an account another Organization uses. An Organization whose own saved connection names the account may always reconnect it.
  - Disconnecting removes only that Hosting Group's, and then that Organization's, use of the account. The claim is deleted when no Organization uses the account.
  - Claims written before sharing (`{ org_id }`) keep working: they are read as that Organization's current use and upgraded on the next write. Its buckets are recorded as its own before another Organization joins.
- Isolation inside a shared account:
  - Generated names are unchanged and were already derived from the Organization (and Site): R2 buckets, the build Worker, the media transfer Worker, and each Site's Pages project and repository. Nothing is renamed or moved.
  - Typeroll records which Organization owns each R2 bucket, Pages project and Worker before creating or changing it, and refuses an operation on another Organization's resource (`cloudflare_resource_owned_by_other_organization`), including a bucket typed in the API-token form that another Organization uses. Media buckets are never shared between Organizations.
  - A hostname whose DNS points to another Organization's Pages project is never prepared for replacement (`hostname_used_by_other_organization`).
  - The shared build engine no longer selects the account's only build token by assumption when other Organizations use the account; the token selected on the Organization's own build project is used.
  - The organization-level diagnosis (other admins, API keys, MCP) never contains the Organizations a person administers.
- GitHub claims are unchanged: one GitHub account still belongs to one Organization.

## Core 0.2.68 / MCP 0.45.51

- Security: proxy-addr 2.0.8 (GHSA-jqcg-44mw-7w3h), source-map-js 1.2.2 (GHSA-68fv-2mgg-jv7q), smol-toml 1.9.0 (GHSA-r4xh-jqrq-34v2) and postcss-selector-parser 7.1.6 where its range allows (GHSA-rj75-hqrm-r3gf). Lockfile only.

## Core 0.2.67 / MCP 0.45.51

- Extension page handoff (Extension runtime 0.43.0, template capabilities 0.52.0, `supports_extension_page_handoff`). An Extension component can receive what a visitor typed into a native `core/navigation_form` banner on the previous page: `await context.handoff.read()` resolves `{ key, source: "navigation_form", values, parts }` or `null`. `values` are the typed field values with address parts as `<field>_<part>`; `parts` groups `street`, `street_number`, `postal_code`, `locality`, `country` and `formatted` per field. Embedded apps use `typeroll.extension.handoff.read` / `typeroll.extension.handoff.result`.
  - Access needs the component's manifest declaration `page_handoff: true`, the new `page_handoff:read` permission granted by the site administrator, and the page author's binding of the block instance to the banner's defaults key (`page_handoff_key`, shown in the editor as **Prefill from navigation inputs**). Otherwise `read()` resolves `null`; so does a handoff that is absent, expired or addressed to another page. Nothing throws.
  - The handoff is taken out of tab storage once per page load, as by a native receiving form; every bound component on that page receives the same values. The storage key and packet format stay private to Core and are not part of the Extension contract.
  - Runtime 0.43.0 is additive: releases declaring `^0.42.0` or `>=0.38.0 <1.0.0` stay compatible. A release that uses `page_handoff` should declare `>=0.43.0 <1.0.0`.
- Preview links carry the navigation form handoff. An opaque preview has no Web Storage, so a banner's values were lost and Continue navigated the isolated frame out of the preview shell. The preview shell now keeps the handoff for the tab and the banner moves the shell to the destination, for both a native receiving form and an Extension component.
- Fixed: a receiving `core/navigation_form` with more than four fields received no defaults, because the field-and-address-part allowlist was capped at 32 names.

## Core 0.2.66 / MCP 0.45.50

Connect Cloudflare now explains every way it can stop, who must act and how, inside the Cloudflare card, each Hosting Group card, the API and MCP.

- Fixed: a Cloudflare sign-in that failed after consent showed the card unchanged ("Not connected · Connect Cloudflare") with only a page-level alert, and nothing was recorded. Every failure was reported as `?cloudflare=failed`.
- Cloudflare connection diagnosis:
  - Every exit of the Cloudflare flow (start, callback, account choice, Check again) stores a diagnosis for 24 hours per Organization and Hosting Group. It lists the accounts the person authorized, whether each can be used, and each blocker with `who` (`you`, `cloudflare_account_admin`, `publisher`, `typeroll_admin`) and one action. No tokens, OAuth codes, state values or Cloudflare responses are stored or returned.
  - A callback is recorded only for the sign-in the same person started in the same browser, so a link to the callback from another site changes nothing. A sign-in that never returns from Cloudflare is explained after 10 minutes.
  - An unfinished attempt is shown only to the person who made it. Other admins, organization API keys and MCP see the organization's state without the Typeroll user or the Cloudflare accounts that person authorized.
  - New blocker codes, documented in the new [Cloudflare connection troubleshooting](https://typeroll.com/docs/guides/cloudflare-troubleshooting/) guide: `oauth_cancelled`, `state_expired`, `wrong_browser`, `session_expired`, `permissions_missing` (with `missing_permissions`), `no_eligible_account`, `too_many_accounts`, `account_choice_expired`, `pages_access_denied`, `revision_conflict`, `locked_to_account`, `claimed_by_other_organization`, `authorization_revoked`, `provider_unavailable`, `rate_limited`, `publisher_oauth_misconfigured`.
- The Cloudflare card shows the result inside the card with one next action and the steps **Publisher ready → Sign in to Cloudflare → Choose account → Access verified → Connected**. Page-level Cloudflare banners are gone; a reload shows the same explanation. The callback returns with `?cloudflare=<outcome>` (`connected`, `choose`, `action_required`, `sign_in_required`, `retryable_error`, `unavailable`, `state_expired` or `session_expired`) to the Default card or `&hosting_group=<id>` to that Hosting Group's card. A callback after the Typeroll session ended goes to sign-in and back to the card.
- Several authorized accounts are chosen in the card: each account shows whether Cloudflare Pages access was verified or why it cannot be used, the card says why it asks and until when the choice is open, and the one usable account is preselected. Typeroll never chooses among several accounts, because the connected account is claimed for the Organization and reconnects must keep it. One authorized account is connected directly, as before. An account-specific failure on selection keeps the other accounts selectable.
- **Check again** for Cloudflare: on a saved connection it re-verifies authorization renewal, account access, Cloudflare Pages access and granted permissions (`needs_attention` when one fails). Without a connection it reuses the person's consent from the last hour to list and check the accounts again and offer a new 10-minute choice, after an expired choice, a role fix or a passing Cloudflare error. It never connects by itself.
- Fixes in the Cloudflare flow:
  - The Pages access check no longer sends `per_page=1`; it lists Pages projects without list options, like Wrangler's own client. Applies to OAuth, API-token and Hosting Group connections.
  - A token response without `scope` is accepted as the requested scopes (RFC 6749 §5.1) instead of failing.
  - When Cloudflare rejects HTTP Basic client authentication (`invalid_client`), the token request is sent once with `client_secret_post`.
  - Token errors are told apart: an expired or used code, publisher client settings (with the reason, such as a missing refresh-token grant), rate limits and outages.
- New `GET /api/v1/publishing/cloudflare-diagnosis` (`?hosting_group=`, `?recheck=true`) and MCP tool `diagnose_organization_cloudflare_connection` (`hosting_group_id`, `recheck`). Organization API key required. `GET /api/orgs/publishing` returns `cloudflare_diagnosis`; `GET /api/orgs/publishing/hosting-groups` returns `cloudflare_diagnosis` per group and `cloudflare_setup`. Portal route `/api/orgs/publishing/cloudflare/diagnosis` (GET, POST `recheck`).

## Core 0.2.65 / MCP 0.45.49

- Fixed: published sites lost a step's `submit_label` and the form's `allow_back` and `show_progress`; previews showed them, deploys did not.
- Release checks block only on advisories in shipped dependencies (portal, shared, MCP, site template). Documentation-build dependencies are still audited and reported.
- http-cache-semantics 4.3.0 (GHSA-ch52-4w7c-c8xp).
- Opt-in follow-up on abandoned multi-step forms: an email action with `trigger: "partial_abandoned"` and `after_hours` (1–720) is sent once per partial submission that has not advanced for that long, for example to hear about a lead who left after step 1. A newer step resets the wait; completed submissions never send it; previews never store submissions. Each action is claimed on the submission (`abandoned_actions_fired`) before it runs, so it runs at most once even with repeated or concurrent deliveries. The check uses the existing scheduled-work index (`form_partial_abandoned`), delivered by Cloud Tasks, the in-process timer or the `/api/internal/publish-sweep` scheduler, so self-hosted Core needs that scheduler, as for scheduled publishing. Default unchanged: actions run on completion. Available in the API, MCP (`trigger`, `after_hours` on actions), `get_form_capabilities` (`triggers`) and the portal Forms editor (**Send**).
- Multi-step form navigation (render version 5):
  - Per-step button labels: a step's `submit_label` sets its button text on every render version. From render version 5 every step but the last defaults to "Continue" ("Fortsätt" on Swedish sites) and the last keeps `submit_text`. **This changes existing multi-step forms when a site moves to render version 5**; earlier render versions keep `submit_text` on every step.
  - Back navigation: from render version 5 multi-step forms show a "Back" ("Tillbaka") button from the second step (`allow_back`, default on from render version 5; `true` shows it on earlier versions, `false` hides it). It shows the previous step in the browser with the answers kept and sends nothing. Sending an earlier step again names it (`_step`) and updates the same partial submission; a stale or skipped step is refused.
  - Step titles: from render version 5 a step that starts with a `form/heading` block does not also render its `title`. `create_form`/`update_form` (and the REST API) return `warnings` for a step with both, and the portal shows them.
  - Step changes are announced through a polite live region (step heading, with "Step X of Y" when progress is shown); focus still moves to the step's heading or first label. This applies on every render version.
  - Optional progress indicator: `show_progress: true | "text"` shows "Step X of Y" ("Steg X av Y"), `"bar"` a slim bar with the same text for screen readers. Off by default.
  - API, MCP (`create_form`, `update_form`, `read_form`) and the portal Forms editor (Overview → Steps) expose `submit_label`, `allow_back` and `show_progress`. Server-rendered dynamic steps return `step`, `submit_label` and `final` so the runtime can label them.
  - Render version 5 is new; new sites start on it, existing sites keep their version until upgraded. The platform CSS gains rules for the Back button and progress indicator (reference updated for every version; no existing markup uses them).
- Fixed: hidden steps of a multi-step form showed when site CSS set a display on steps (for example `[data-form-step] { display: contents }`), so every step appeared at once. The form shell CSS keeps hidden steps and the hidden dynamic-step container hidden (`display: none !important`). The platform CSS reference changed for every render version; pages without such site CSS render as before.
- Forms work in every preview without setup: the editor's preview, Preview site, preview links, page and revision previews and `get_page_preview`. The forms runtime runs in preview mode: each step is validated with the server's rules and messages, steps advance (dynamic steps included) and the last step shows the success message; a redirect is named ("Preview – would redirect to /tack/") instead of leaving the preview. A "Preview – nothing is sent" notice ("Förhandsvisning – inget skickas" on Swedish sites) marks the form. Nothing is stored and no email, webhook or app action runs. Previews used to post real submissions.
  - Preview forms carry no submit token and post to the core endpoint, which refuses their `_preview` marker (403, also for no-JS posts), so a preview can never create a submission. Only the portal's preview renderer emits preview mode; published pages never contain it.
  - Extension components in previews: `forms.submit()` resolves `{ v: 1, ok: true, done: true, preview: true }` without a request instead of throwing "Extension form submissions are not configured".
  - New template capability `forms_preview_mode` (template capabilities 0.51.0). The `get_page_preview` and `get_preview_link` descriptions and the tr-forms skill describe preview forms.
- Fixed: a multi-step form with a required field after step 1 could not be completed. The browser's own validation also checked the hidden later steps, so sending step 1 failed silently ("An invalid form control is not focusable"). The forms runtime now disables the fields of hidden steps, so native validation and the posted data cover the visible step only, and enables them when their step shows. The server still validates each step's fields. A form with a dynamic step no longer posts every later step twice.
- Visitor-facing form messages follow the site's language (Swedish for `sv`, English otherwise) on the server and in the forms runtime. Previously only validation messages and button defaults did, so a Swedish site showed, for example, "Slow down and try again." (`too_fast`), "Session expired — reload the page." (`bad_state`) and "Too many submissions. Try again later.".
  - Submit endpoint: every error and confirmation message (rate limits, invalid or missing token, form not found, too fast, expired or already sent step, a failed pre-submit check, the honeypot's "Thanks!") and the no-JS confirmation and error pages, which now carry `lang` and a localized title. Refusals sent before the token names the site (payload size, the per-IP limit, a missing or invalid token, previews) follow the request's `Accept-Language`. Machine `code`s, status codes and English message texts are unchanged.
  - Forms runtime: remote-backed forms (prefill or session) carry their messages in the site language as `data-msg-*` attributes ("Wait for the form to load…", the expired link, the retry wait, the work-email hint), so published static pages need no request; the retry wait reads "Try again in 2 hours." instead of "2 hour(s)". Other forms' markup is unchanged. Extension components without an `unavailable_message` fall back to a message in the page's language.
- Hidden form fields named `utm_*` (`utm_source`, `utm_medium`, `utm_campaign`, …) are filled from the same-named parameter in the page address, so `?utm_source=linkedin` is stored with the submission and listed in notification emails. Previously nothing filled them and they were always stored empty. The field's own value is the fallback for visits without the parameter; other hidden fields keep their value. Only the current address is read and nothing is stored in the browser, so no consent is needed; carrying a campaign across pages remains an app's job. Needs JavaScript. New template capability `forms_utm_hidden_fields`.

## Core 0.2.64 / MCP 0.45.48

Connect GitHub can no longer stop without saying what to do next after the App installation.

- Publisher setup: the GitHub App's **Setup URL** must be `{PORTAL_PUBLIC_URL}/api/orgs/publishing/github/callback` with **Redirect on update** selected, and **Request user authorization (OAuth) during installation** stays off. Without the Setup URL, GitHub leaves people on its installation settings page instead of returning them to Typeroll. The setup documentation no longer says the App does not need one.
- A return to the callback with `setup_action` but no matching `state` (installed or updated from GitHub directly, or an installation link older than 10 minutes) records and consumes nothing and never trusts `installation_id`. The card opens with `?github=installation_returned` and checks again, or explains an owner-approval request (`install_requested`).
- The GitHub card checks again by itself when Publishing opens and when its tab regains focus, while the person's GitHub sign-in is less than an hour old and GitHub is not connected yet: at most once per 10 seconds, with the result announced in the card. A reload no longer shows a stale "not installed". While an installation started from Typeroll is pending, the card says "Back from GitHub? We check automatically — or select Check again." `GET /api/orgs/publishing` returns `github_attempt` (`recheck_available`, `installation_started_at`) for this.
- A personal account that is ready on GitHub is connected with **Connect @login** ("GitHub asks you to confirm once; you come straight back here."), and the summary names the step ("Connect @login to finish."). "Sign in to GitHub to connect @login" is shown only when the sign-in is older than an hour. Other summaries name the next step or who must act instead of "One step below is needed."
- Each reason shows **Who acts: …** as its own label above the sentence. "GitHub organization owner @login is not an owner of Moveria-AB" read as one garbled sentence. Reasons no longer lowercase account names ("an owner of Moveria-AB must …").
- New blocker code `setup_url_missing` (`who: publisher`): an installation started from Typeroll found on an account the person owns, but no return to the callback within two minutes. It is a note for publishing admins that links to the App settings and changes neither the outcome nor the next step.

## Core 0.2.63 / MCP 0.45.48

- Form email notifications with "Append all submitted values" (`include_all`) list the values under the field labels shown on the form, in form order, instead of the field names. Choice fields show the chosen option's label, empty hidden fields (such as `utm_*` parameters) are left out and multi-line answers keep their line breaks. Plain-text emails use `Label: value` lines with the same rules. Stored submissions, webhooks and the form and action APIs are unchanged.
- Fixed: a checkbox group with several ticked boxes stored only the last ticked value. A checkbox group's answer is now always the list of ticked values, with or without JavaScript and in the JSON submit API: one ticked box (also when sent as a single string) is stored as a one-item list and no ticked box as an empty list. Other fields keep a single value.
- Fixed: action links in the portal AI chat pointed every changed item to the page editor, so block types and global blocks (header, footer, free blocks) opened a missing page. Each chat action now carries its editor link: "Edit page", "Edit global block", "Edit template" or "Edit block type", and a deleted block type has no link. Saving or discarding a global block's draft is reported as a global block change (`update_partial`) instead of a page change.

## Core 0.2.62 / MCP 0.45.47

Connect GitHub now explains every way it can stop, who must act and how, in the GitHub card, the API and MCP.

- GitHub connection diagnosis:
  - Every exit of the GitHub flow (sign-in callback, installation return, account choice, Check again) stores a diagnosis for 24 hours, bound to the person and the connection revision. It lists every account with the publisher App, whether it can be used, and each blocker with `who` (`you`, `github_owner`, `publisher`, `typeroll_admin`) and one action. No tokens or GitHub responses are stored or returned.
  - An unfinished attempt is shown only to the person who made it. Other admins see the state of a saved connection, and the API and MCP see the organization's state without anyone's GitHub login, other accounts or single sign-on links. One person's failed or cancelled sign-in never marks a working connection as needing attention.
  - A callback is recorded only for the sign-in that the same person started in the same browser, so a link to the callback from another site changes nothing.
  - New blocker codes, documented in the new [GitHub connection troubleshooting](https://typeroll.com/docs/guides/github-troubleshooting/) guide: `not_org_owner`, `membership_unverifiable`, `sso_authorization_required`, `repository_selection_limited`, `permissions_update_pending`, `permissions_missing`, `installation_suspended`, `other_users_personal_account`, `locked_to_account`, `claimed_by_other_organization`, `no_installation`, `install_request_pending`, `oauth_cancelled`, `state_expired`, `session_expired`, `wrong_browser`, `github_unavailable`, `github_rate_limited`, `revision_conflict`, `expiring_tokens_disabled`, `publisher_app_misconfigured`, `encryption_unavailable`.
- Fixes in the GitHub flow:
  - Each installation is checked on its own. Single sign-on, a rate limit or an outage on one organization no longer aborts the others, Members write access is accepted, and a rejected installation no longer changes the reported reason (a missing permission elsewhere used to hide "not an owner").
  - Cancelling on GitHub, an expired or reused sign-in, a return in another browser, an owner-approval request (`setup_action=request`) and GitHub errors each get their own explanation instead of `?github=failed`.
  - A sign-in that returns after the Typeroll session ended goes to sign-in and back to the GitHub card instead of showing raw JSON. Sign-in accepts a same-origin `/app/` return path.
  - Saving the GitHub installation that is already connected is no longer a conflict.
  - Publisher setup reports a missing App and missing encrypted storage separately (`github_setup.app_configured`, `github_setup.encryption_available`, `github_setup.app_slug`).
- After an explicit disconnect, an Organization can connect a different GitHub account once it confirms which account it replaces. Existing repositories are not moved. A GitHub account connected to another Typeroll Organization still cannot be connected.
- Portal: the GitHub card is a five-step guide (publisher ready, signed in as @login, account with the App, access and permissions, connected) with one primary next action, a fix beside each reason and **Check again**. Returning from GitHub focuses and announces the result inside the card; GitHub no longer uses page-level alerts. Cloudflare is unchanged.
- **Check again** (`POST /api/orgs/publishing/github/diagnosis`) re-checks with the publisher App's access and the GitHub identity the same person proved by sign-in within the last hour; after that it asks for a sign-in. It consumes nothing and connects nothing by itself: a usable organization becomes a choice the person confirms within 10 minutes and within the hour of the sign-in, and ownership is verified again before saving. An organization the person names but does not own gets the same answer whether or not the App is installed there.
- Every state of the GitHub card offers a next step that works, including an expired account choice and a request waiting for an organization owner. Opening the App installation no longer interrupts another admin's sign-in in progress, and a renewed personal-account authorization is saved even if the connection changed meanwhile.
- API and MCP:
  - New `GET /api/v1/publishing/github-diagnosis` (`?recheck=true` re-checks a connected installation) and MCP tool `diagnose_organization_github_connection`. Organization API key required.
  - `POST /api/v1/publishing/connections/github` answers 409 with `connect_url` and `diagnosis`.

## Core 0.2.61 / MCP 0.45.46

- Accordions with "Default open" open again: both sanitizers keep the `open` attribute on `<details>` (render version 4).
- The SEO audit workflow audits block pages from their rendered blocks. It read only `html_content`, so every block page was reported as thin content without an H1.

## Core 0.2.60 / MCP 0.45.46

Sites can define their own block types, built from existing blocks or written as markup, and edit them in a visual builder.

- Site block types:
  - Composed types (`composition`) are built from existing blocks. The schema declares the type's fields, and inner blocks bind them as `{{props.title}}`. A repeater without `item_block` renders its children once for each item of a list field (`{{item.title}}`). Composed types can contain other composed types.
  - Template types (`template`) write their own markup. They can loop with `{{#each}}` and `{{@number}}`, test for empty values with `{{^field}}`, and link with `{{#link field class="…"}}`.
  - New `link` field type (`{ page_id?, url?, new_tab? }`). It resolves to a safe `href`, `target` and `rel`, and a link to a page follows when the page's slug changes.
  - A block type's stylesheet is scoped to the block (`:scope`, `css_scope: block`). Page-wide selectors such as `body {}` are refused.
  - Starters: icon list, feature cards and numbered steps.
- One write path for block types in the portal, the API, MCP and the chat:
  - Every write goes through the same validator. Errors refuse the write and list every problem with its JSON path or template line; warnings are returned with the result.
  - New endpoints `validate`, `preview` and `starters` (MCP `validate_block_type`, `preview_block_type`, `list_block_type_starters`). The preview renders an unsaved definition with the site's theme, styles and render version.
  - **Contract change:** creating and updating a block type now responds with `{ block_type, warnings, impact? }` instead of the bare block type.
  - Updates take `renames`, which move the data on every page, draft, template, header, footer, global block and repeater item. An update that removes or retypes fields holding data answers 409 with the affected uses, unless it sends `confirm_data_loss: true`.
  - Usage follows compositions, repeaters, drafts and block templates. A block type cannot be deleted while it is used.
  - `.tcblocks` export and import is lossless and takes `on_conflict`: `skip`, `rename` or `replace`.
  - Only admins can create, change, delete or import block types. The chat writes `script` only when the site allows AI block scripts.
  - On a site below render version 4, the write warns when an icon sits inside a linked container, because the links would nest.
- Portal:
  - A block type builder on the Blocks page, with the tabs Fields, Blocks (with "Bind to field"), Markup, CSS, Preview, Usage and JSON.
  - "Turn into block type…" makes a type from a selected section and replaces the section with an instance of the type. "Detach into blocks" reverses it.
  - In the inspector, list items can be collapsed, reordered by dragging or with Move up and Move down, duplicated and removed with undo. The inspector also gains icon, link and image pickers.
- New `core/text` block: plain text in a chosen element. `core/container` can open its link in a new tab.
- Render version 4:
  - Accordion items render as expandable sections, and "Default open" opens the first item or every item.
  - Pricing plan features and team member social links render, and excluded features are marked.
  - An icon without a link no longer sits in an empty link.
  - A container set to be a link renders as a plain container when it has no address, and so does a team member card without a link.

## Core 0.2.59 / MCP 0.45.45

Everything the portal can do is now available through the authenticated API and MCP, with the same permission checks. The portal chat assistant keeps its narrower tool set.

- Settings and sites:
  - `update_site_settings` takes every field the Settings form takes (`default_og_image`, `twitter_handle`, `organization`, `staging_url`) and, like the form, needs admin.
  - `update_site` sets `ai_scripts_enabled` (admin). API block and block type writes no longer carry a script notice.
  - Archive and restore a site (`archive_site`, `restore_site`), purge an archived site's media (`purge_site_media`), and read upload status (`get_media_upload_status`).
  - The API page preview renders block scripts, the Extension runtime and the cookie banner, like the portal preview.
- Email and forms:
  - Outgoing email provider: `get_email_settings`, `set_email_settings`, `delete_email_settings`, `send_test_email` (admin; secrets are write-only). The portal gains Disconnect.
  - Incoming email through MCP (`get_incoming_email_settings`, `set_incoming_email_forwarding`, `read_incoming_email_receipt`); portal and API share one implementation.
  - `get_form_capabilities` lists core and app-provided action types; `read_form_submission` reads one entry. Admins see webhook delivery status, and deleting submissions removes their delivery records.
- Branches, history and Extensions:
  - `diff_version` and `reset_version`. Creating, merging, deleting and resetting branches needs admin, as in the portal.
  - Partial (header, footer, global block) revisions: list, read, restore. `preview_page_revision` renders an earlier saved state.
  - Install, enable or disable, uninstall, pair, diagnose and launch Extensions; Extension developer tools for organization keys.
- Organization administration and workflows:
  - List and revoke site and organization API keys, share a site and create invites (`list_api_keys`, `revoke_api_key`, `share_site`, `create_organization_invite`, …). A share never reaches further than the caller.
  - New secrets stay in the portal: creating API keys, rotating Extension server credentials and registering an Extension or rotating its client secret are not available through the API or MCP, so a secret never lands in an agent conversation or log.
  - Workflows: start, read and approve (`start_workflow`, `get_workflow`, `approve_workflow`), and `create_site_and_migrate` / `create_site_and_plan`. Rebuild & deploy needs admin; workflow reads no longer expose the WordPress helper key.
  - Organization publishing connections: status, Cloudflare token connect, media storage, disconnect.
- Global blocks:
  - Usage covers page templates, header and footer and other global blocks, saved or in a draft.
  - Detach copies the draft the editor shows when there is one.
  - Block-mode header and footer use the block-tree editor with Save draft / Discard draft.
- End-to-end tests wait for visible UI state instead of network idle.

## Core 0.2.58 / MCP 0.45.44

- Remove HTML-to-blocks conversion. A heuristic conversion cannot reproduce designed pages faithfully.
  - Gone: the page-level conversion preview, the text-block **Convert into blocks** action, their API routes, and the MCP and chat tools `convert_page_to_blocks` and `convert_prose_block`.
  - HTML pages stay HTML. Switching a page to blocks starts an empty block tree and keeps the HTML as a revision; the content is then built with blocks.
- WordPress import keeps its lazy-media clean-up, now in its own module.
- API and MCP can do what the portal can with forms:
  - Read and write a form's email notifications and webhooks (`actions`, admin keys; webhook secrets are masked and kept when unchanged).
  - Docs and agent instructions no longer say notifications are hidden from agents. The portal chat assistant still has no notification or submission tools.
- API keys and MCP write Page fields with the same authority as an editor in the portal. They may write every field open to the portal or agents, and portal, API and MCP edits replace each other; the latest edit wins. Machine passes inside Typeroll (the portal chat assistant, AI workflows) still never replace an editor's value. Replacing a value the listed business set needs `override_reason`, in the portal and the API alike.
- App installation credentials never read or write form actions.
- Render version 3: the theme tokens blocks reference (`--color-bg`, `--color-bg-subtle`, `--color-border`, `--color-secondary-fg`) come from the site palette instead of fixed greys. Versions 1 and 2 render unchanged.
- Update devalue to 5.9.4 for new security advisories.

## Core 0.2.57 / MCP 0.45.43

- Add render versions. Each site keeps its rendering until someone previews and upgrades it in Settings → Rendering or through the API and MCP. New sites start on the latest version, and reference snapshots guard every released version.
- Render version 2:
  - A heading's eyebrow and new subtitle are grouped in `<hgroup>`, take named styles and are never faded.
  - A block's custom class lands on the heading or button link itself.
  - Text on primary-coloured buttons is black or white, whichever reads better.
- Add named styles. Sites get a style library with element roles (body, H1–H6, links) and class styles chosen per block.
  - Values are set per breakpoint, there is a standard set for new sites, and text below WCAG AA contrast is refused.
  - The library is available in the UI, the API and MCP (`list_styles`, `create_style`, `update_style`, `delete_style`, `apply_standard_styles`).
- Improve the text editor:
  - Paragraph styles: Heading 2–4 and the site's text styles.
  - Preview-first conversion of unsupported markup into blocks (`convert_prose_block`).
  - HTML import folds a classed eyebrow or subtitle into its heading.
  - Block writes warn when a heading label is written as a text block.
- Manage site and page CSS with line numbers and live checks. Syntax errors and script-capable CSS are refused; selectors on platform markup produce a warning. Stored CSS can no longer close its `<style>` element.
- Show CSS class and anchor under a block's Advanced settings.
- Add reusable blocks:
  - Global blocks are referenced from block pages (`core/global_block`) and render in place. A section can be made global or detached.
  - Block templates are saved section starters that are copied into a page.
  - Both are available in the UI, the API and MCP.
- Fix low-contrast text in the editor and admin, and keep a block global block's mode when it is saved.

## Core 0.2.56 / MCP 0.45.42

- Make preview match the published page: same head CSS order (template base CSS after site and page CSS), shared theme and webfont fallback rules, and media URLs rewritten for every media id format.
- Search page content in block data, HTML bodies and text fields.
- Let a container render as a link (`tag: a` with a safe `href`) and let headings inherit their container's alignment.
- Add an optional form `success_redirect_url` (path or http(s) URL) and render the success message as sanitized HTML for visitors without JavaScript.
- List, read and restore page revisions through the API and MCP; restore uses the draft path and keeps publication state.
- Point branch documentation at each version's reported `deploy_url`.

## Core 0.2.54 / MCP 0.45.41

- Stop automatic HTML-to-blocks conversion from rewriting a page. Mode switches, agent tools, WordPress import, and the unified Pages migration keep HTML bodies intact.
- Offer the heuristic only as a preview that lists text, classes, and markup it could not convert. A person accepts that preview in the page editor.

## Core 0.2.40 / MCP 0.45.33

- Add provider-independent navigation inputs with same-origin, bounded tab defaults and explicit receiver fields; preserve safe navigation without storage or JavaScript.
- Render accessible mixed service tabs/direct links with responsive disclosure, native presentation controls and working static slots.
- Support decorative missing-thumbnail panels and deliberately compact mobile footer navigation without changing comfortable defaults.
- Document migration discovery, responsive composition and privacy boundaries in public guides and MCP recipes.

## Core 0.2.39 / MCP 0.45.32

- Add a guarded, idempotent Retry verification action in the portal and authenticated API/MCP for timed-out, already-served customer publications.
- Reuse the exact job and artifact; run real public checks and normal CMS finalization without source generation, build dispatch, upload or DNS changes.
- Reject superseded jobs, changed publishing modes, incomplete receipts and unrelated failure types; preserve the original failure and durable retry identity.

## Core 0.2.38 / MCP 0.45.31 unchanged

- Allow retired native image variants on public hosts only when the frozen artifact retains the exact original image bytes. Keep candidate removal checks and checks for deleted or replaced originals.
- Recover already-running publications from older saved probe lists using the full frozen manifest and a new verification-policy checkpoint. No rebuild or manual job reset is required.

## Core 0.2.37 / MCP 0.45.31

- Include full original-width AVIF/WebP candidates in static publishing and explicit media generation, without upscaling or duplicate widths.
- Coordinate v2 immutable variant keys, scoped grants, completion receipts, aliases and preparation state; preserve originals and old public URLs.
- Verify actual encoded dimensions, frozen publication HTML, browser selection and warm-cache reuse.

## Core 0.2.36 / MCP 0.45.30

- Extend recognizable, keyboard-visible text links to native lists, tables, image captions and other rendered rich-text surfaces, preserving interactive card, image, button and navigation styling.
- Verify real frozen output, renderer cache invalidation and mobile/desktop computed styles; document adoption through republication.

## Core 0.2.35 / MCP 0.45.29

- Keep prose text links visibly underlined across theme resets without changing native buttons, cards or navigation.
- Wrap breadcrumb titles continuously while preserving ordered-list semantics.
- Add responsive image framing, fit/aspect and focal controls; keep intrinsic, uncropped defaults.
- Add shared body heading scales and spacing to Page content slots and containers; fix responsive heading alignment.
- Parse original migration HTML with browser tree-construction rules and convert image-only headings in place. Existing content is not rewritten automatically.

## Core 0.2.31 / MCP 0.45.25 unchanged

- Acknowledge SES internal setup notifications after topic, signature and storage
  route verification, without customer alerts, receipts or quota consumption.
  Ordinary mail and lookalike identifiers keep their existing checks.

## Core 0.2.30 / MCP 0.45.25 unchanged

- Allow incoming SES callbacks through portal middleware without a browser Origin.
  Keep exact SNS topic and cryptographic signature verification in the handler;
  neighboring routes and browser settings retain CSRF protection.
- Verify signed notifications and subscription confirmations through the complete
  middleware and route chain before activating incoming email forwarding.

## Unreleased — Core 0.2.28 / MCP 0.45.24

- Add versioned site breakpoint widths with editor/API/MCP parity and exact block
  visibility ranges. Preserve explicit menu and theme thresholds.
- Add native prose typography, container minimum height, short Page breadcrumb
  labels and Post Card action/icon presentation. Fix responsive card media width.
- Advertise template capabilities 0.47.0; existing sites require republication.

## Unreleased — Core 0.2.27 / MCP 0.45.23

- Generate agent-neutral site workspaces with briefs, decisions, QA, non-secret
  Site/Organization/Version bindings and hash-based updates that preserve edits.
- Add read-only workspace diagnostics and optional local client adapters.
- Offer compact MCP discovery with five stable tools, on-demand schemas and
  separate read/write/admin execution. Full mode remains available.
- Add paginated site discovery and section-based guide reads. Document client
  context costs, safe project files and the current CLI/API boundary.

## Unreleased — Core 0.2.26 / MCP 0.45.22

- Require explicit per-installation activation across declared app release boundaries.
- Add scoped idempotent mail receipts, SES delivery events, quotas and suppression;
  keep unknown acceptance out of automatic retries. Receiving mail is not included.
- Retain immutable item identities and keyed provenance in owner descriptors and
  batch API writes. Branch edits cannot mark main for auto-publication.
- Add block-authored menus with optional independent mobile composition, typed
  article-card presentation, and numeric icon sizing. Preserve full content-slot
  width when typography is applied. Strengthen migration coverage requirements.
- Extension runtime 0.42.0 identifies the activation/mail contract; candidate apps
  require it before installation. No customer site is automatically republished.

## Unreleased — Core 0.2.24 / MCP 0.45.20 unchanged

- Accept bounded, valid SEO reports above 8 KiB on authenticated build completion
  and failure callbacks. Keep publishing-account and other runner requests at
  8 KiB; count streamed UTF-8 bytes and preserve artifact/lease validation.
- Report an explicitly rejected oversized diagnostic with a small failure
  callback, so an engine does not appear to lose contact while its error is known.
- Run release source, browser and dependency checks independently. Reuse the
  exact qualified documentation artifact and cached Core image build layers.

## Unreleased — Core 0.2.18 / MCP 0.45.18

- Preserve ordinary URL anchors and their encoding during Extension context
  cleanup unless a fragment parameter was actually consumed. Keep the exported
  helper and generated browser runtime aligned; existing sites need republication.

- Reuse verified media assets already present in the target Pages project before
  downloading originals and variants from R2 in shared Cloudflare/GitHub builds.
- Scope completed upload receipts to each Organization, Site, version and hosting
  target. Recheck availability before upload and fall back to complete local
  output when assets or receipts are unavailable. Preserve atomic deployments.
- Report media reuse and stage timings in build logs; document the first-build
  baseline, independent-build behavior and remaining publication work.

## Unreleased — Core 0.2.8 / MCP 0.45.8

- Reuse immutable per-image completion receipts during publication instead of
  downloading originals, variants and aliases again during preparation.
- Fetch and verify only artifacts required for static output; reuse local files
  across overlapping retained media manifests. Preserve source, path, storage
  and encoder boundaries, bounded grants and interrupted-build recovery.

## Unreleased — Core 0.2.7 / MCP 0.45.7

- Add opt-in article body spacing to Page content slots and editorial starters.
- Keep sticky contents and linked headings below responsive site headers;
  scroll long desktop outlines within the available viewport.
- Add boxed Post Cards for related-article groups using native containers.
- Document template settings and add browser regressions for spacing, header
  clearance and card presentation. Existing sites need republication.

## Unreleased — Core 0.2.4 / MCP 0.45.4

- Split customer publication into durable source, Git and build-dispatch steps.
  Reuse the frozen source during recovery, renew active ownership and enqueue
  scheduled recovery without running builds in the global sweep.
- Capture version content consistently, store snapshot parts with bounded
  concurrency and reuse unchanged per-record Git blobs. Rendering remains full.
- Resolve website/media references in the frozen customer renderer; preserve
  branch identity, media aliases, old renderer snapshots and independent builds.
- Observe waiting builds without reloading source or probing unrelated providers.
  Retry temporary service failures and report safe checkpoint timing metadata.
- Update publishing documentation and API/MCP guidance, including the narrower
  source-only meaning of a customer-publishing dry run.

## Core 0.2.3 / MCP 0.45.3

- Keep article contents in normal flow on mobile while preserving the sticky
  desktop sidebar. Wide tables scroll within columns without widening the page.
- Add browser regression checks for scrolling and layout at mobile and desktop
  widths. Existing static sites need republication to receive the fixed styles.

## Unreleased — Core 0.2.0 / MCP 0.45.0

- Content types define allowed Page templates and default sorting. Pages can
  override the template or inherit it, and edit their manual order through the
  normal Save/Discard flow. Listings and neighbouring-page links share defaults.

- Unify all content as Pages with Content types, custom fields, block bodies,
  shared Page templates, one editor, history, preview and publication flow.
- Remove the old Collections API, tools and runtime storage model. Existing
  installations require the schema 2 migration before starting this Core version.
- Update public guides, API/MCP help, generated agent instructions, site-kit
  checklists and example data for the new model.
- Retain source-site paths, references, branch inheritance, working copies and
  revisions through the one-time migration. No runtime compatibility aliases.

Entries below describe historical releases, including APIs removed in 0.2.0.
They are not instructions for the current model.

## MCP 0.44.49 / Core 0.1.76

- Start media migrations immediately and continue bounded tasks without waiting
  for the scheduled publish sweep. Resume large libraries from durable cursors,
  preserve late uploads and edits, and retry interrupted transfers automatically.
- Show verified copy progress and automatic continuation in Publishing.
- Explain the next shared-build setup action and distinguish choosing an
  existing Cloudflare build token from creating one.

## MCP 0.44.48 / Core 0.1.75

- Keep publisher App authentication failures separate from personal user grant
  renewal. A publisher-side failure does not revoke the stored user grant or
  incorrectly ask the account holder to reconnect.

## MCP 0.44.47 / Core 0.1.74

- Connect personal GitHub accounts alongside organizations through the same
  publisher App, with verified ownership and explicit account selection.
- Create personal site and shared-build repositories using encrypted, renewable
  user authorization. Existing publication, version branches and build dispatch
  continue using installation tokens.
- Serialize token renewal across instances, preserve disconnects, and provide
  an explicit reconnect action when repository authorization expires or is revoked.
- Prepare the generated main branch independently of the account's initial
  default branch, and retain organization publishing compatibility.
- Update Publishing instructions, account labels and public setup documentation.

## MCP 0.43.9 / Core 0.1.17

- Keep sign-out outside the scrolling navigation so it remains visible on
  short mobile screens after adding organization switching.
- Enable organization forms and the selector only after hydration, preventing
  native form submission or lost changes while their JavaScript loads.

## MCP 0.43.8 / Core 0.1.16

- Added browser-session organization switching and multiple memberships per user.
  Creating or joining another organization preserves previous memberships.
- Revalidate selected memberships on every session read, preserve roles when
  joining again, and enforce roles for newly created organizations.
- Keep organization selection separate from Firebase identity claims and clear
  site-version selection when switching or signing out.
- MCP carries the updated Core version contract; no MCP tools have changed.

## MCP 0.43.7 / Core 0.1.15

- Added organization publishing account settings with GitHub App OAuth and
  PKCE, verified GitHub organization ownership, and reusable account claims.
- Added Cloudflare account/Pages checks, R2 upload/readback/cleanup verification,
  encrypted credentials, and revision-protected rotation and disconnect.
- Publishing accounts require an explicit organization owner or admin role,
  including organizations using legacy permissive role settings.
- Site provisioning, editor publication through Git, public media delivery,
  and full portable exports remain under development. MCP carries the updated
  Core contract version; no new MCP tools are introduced in this release.

## MCP 0.43.6 / Core 0.1.14

- Included transitive alias and repeater item CSS/JS in static builds and
  previews, including dependencies in partials and referenced form steps.
  Preview script restrictions still apply to the complete bundle.
- Added content-branch selection to `repair_migration_plain_text`, preserving
  dry-run defaults and forwarding the version to the REST query.
- Added an initial customer-owned Git publishing pilot and an independently
  buildable, frozen HTML-site export. CMS publishing integration, full block
  and module exports, and customer media migration remain under development.

## MCP 0.43.4 / Core 0.1.12

- Made fallback-host provisioning idempotently repairable by resubmitting the
  current site slug when its Pages project or DNS coordinates are missing.
- Made the permanent E2E site domain-neutral, preserved its provisioned hosting
  across reseeds, and required the Cloud qualification journey to repair and
  verify its exact fallback origin before publishing.

## MCP 0.43.3 / Core 0.1.11

- Hosted static site builds now add a host-scoped `X-Robots-Tag` rule for the
  platform fallback namespace through Cloudflare Pages `_headers`. Customer
  domains remain indexable, DNS-only fallback CNAMEs remain supported, and no
  zone-wide Transform Rule or Pages Function is required.

## MCP 0.43.2 / Core 0.1.10

- Self-host runtime convergence now routes all traffic to each newly deployed
  Cloud Run revision, including installations whose previous serving revision
  retained a release tag.

## MCP 0.43.1 / Core 0.1.9

- Added site-wide noindex configuration and indexing diagnostics across the
  settings UI, v1 API, MCP, previews, builds, and migration checks.
- Added a fail-closed migration launch report with URL, SEO, extension, form,
  provider, deployment, and indexing evidence.
- Rejected inert top-level responsive block data recursively and restored the
  native cookie-consent banner in hosted previews.
- Serialized Core, MCP, public documentation, and immutable manifest
  publication into one ordered OSS release train.

## MCP 0.43.0 / Core 0.1.8

- Added exact typed context bindings for native text, URL, image, file, and
  email block fields, plus field-aware collection body, image, and date blocks.
- Added server-rendered page/item breadcrumbs and heading outlines with stable
  IDs, explicit item-navigation field overrides, and stronger responsive,
  focus, overflow, and empty-state defaults.
- Bundled nested `style_overrides.custom_css` consistently in previews and
  static builds.
- Added native article/checklist collection presets to the portal, v1 API, and
  MCP, with blocks-first documentation.
- Page PATCH and batch-write now reject `content_mode` with a pointer to the
  revision-aware mode endpoint instead of silently ignoring it.
- Migration readiness can review proposed compositions and report native block,
  field, capability, business-specific, and workaround dependencies before any
  content is written.
- Added reusable native header, footer, and archive compositions with semantic
  navigation, responsive disclosure, configurable post-card field mappings,
  independent download actions, and omission of empty media markup.
- Added revision-safe partial mode switching and API/MCP access to native
  cookie-consent settings.
- Versioned previews now inherit block types, page templates, collections, and
  items from the base chain, show unresolved block dependencies visibly, and
  static builds fail instead of silently dropping an unknown block.
- Form shells now include transitive field-block styles, and responsive field
  objects are verified end-to-end while unsupported top-level responsive data
  is rejected explicitly.

## MCP 0.42.2 / Core 0.1.7

- Preserve every discovered trailing-slash spelling during migration URL
  verification, and emit slash-equivalent redirect variants in static builds
  without changing stored redirect rules.
- Normalize WordPress titles, excerpts, SEO text, and site metadata as plain
  text during new imports by decoding exactly one entity layer and removing
  markup.
- Add an authenticated, dry-run-first repair operation for legacy WordPress
  plain-text fields, with exact diffs, field and schema allowlists, working-copy
  conflict protection, and matching MCP guidance.

## MCP 0.42.1 / Core 0.1.6

- Replaced OAuth authorization JWTs with opaque, single-use codes and encrypted
  server-side grants. Codes issued before this update must be requested again;
  existing access and refresh tokens remain compatible.
- Restricted MCP media imports to public HTTP(S) destinations, with pinned DNS
  resolution, redirect validation, and bounded downloads.
- Reject sessions when Firebase revocation checks fail, including disabled or
  deleted accounts.
- Reserve unique site IDs atomically before provisioning to preserve existing
  sites when names collide.
- Reject replayed or concurrent form steps without changing completed submissions
  or repeating their actions.
- Repair organization claims when retrying an interrupted invitation acceptance.

## 0.42.0

- Added `typeroll extension configure` for API-key-authenticated installation
  config changes from an Extension repository.
- Extension config updates through the CLI and MCP now queue a production
  deploy by default, with explicit opt-outs for batching changes.
- Expanded the Extension documentation for installation config, labelled enum
  fields, preview route allowlists, secret preservation, and redeploy behavior.

## 0.41.1

- Fixed preview bridge origin binding behind TLS-terminating proxies and made
  bridge timeouts visible to Extension code instead of silently attempting a
  blocked iframe navigation.
- Documented that origin- or referrer-restricted third-party browser keys need
  a separate preview-safe configuration for the portal preview origin.

## 0.41.0

- Added `context.site.url()` and `context.site.navigate()` so Extension flows
  can move between site pages without escaping a signed preview.
- Added installation-scoped `context.storage.session` and
  `context.storage.local`. Published sites use Web Storage; opaque preview
  frames use a source-bound parent bridge with tab-session lifetime, keeping
  private handoff data out of URLs, referrers, generated HTML, and requests.
- Added explicit site-navigation and storage capability flags.

## 0.40.1

- Fixed `<x-extension>` expansion inside HTML header and footer partials,
  including the 404 build path and cache key that previously allowed raw
  directives to reach deployed output.
- Added a dedicated capability flag for Extension directives in HTML partials.

## 0.40.0

- Added authenticated REST and MCP operations for reading and updating
  Extension installation config, with an explicit redeploy-required result.
- Added migration inventory imports, URL verification, internal-link checks,
  safer batch operations, and the corresponding MCP tools and skills.

## 0.39.0

- Added safe navigable Extension previews with short-lived preview proofs and
  route-level `preview_methods` allowlists enforced by both runtime and
  provider contracts.
- Added localized `enum_labels`, richer nested prop editing, URL pickers, and
  more precise site capability discovery.

## MCP 0.38.1 — 2026-08-26

- Extension publishing and iframe runtime hardening, with CLI regression tests
  and reference architecture documentation (tag `mcp-v0.38.1`, source `1143579c`).
- This historical entry records the standalone MCP release; current Core and
  MCP version numbers are tracked independently in the release entries above.

## 0.38.0

- Standardized the product and protocol name on **Extensions**. Manifest
  schema v3, runtime 0.38 and host protocol 3 replace the short-lived
  Connector terminology with `ExtensionInstallation`, `public_extension` and
  `X-Typeroll-Extension-Token` throughout the public contract.

## 0.37.0

- Replaced the Extension gateway with the manifest v2 direct provider API
  contract. Browser components call developer-owned backends directly and can
  attach a short-lived, origin-bound installation JWT without proxying payloads
  through Typeroll or customer hosting.
- Kept customer site deployments static: Extension, Forms and Directory calls
  no longer generate Cloudflare Pages Functions. Forms use the owning hosted or
  self-hosted Forms endpoint directly.
- Defined Typeroll Apps as the separately sold premium collection operated
  only in Typeroll-controlled accounts, including for self-hosted CMS users;
  third-party and bespoke backends remain in their developers' accounts.
- Moved hosted fallback-domain indexing protection out of customer deploys and
  into a single `*.sites.typeroll.com` zone-level edge rule.

## 0.36.0

- Added least-privilege Extension form bindings and the
  `context.forms.submit()` runtime capability for native lead tools.
- Extension assets remain hash-pinned and are vendored under the customer
  domain; bound form submissions use a narrow same-origin proxy that does not
  forward customer cookies or authorization.

## 0.35.0

- Added the Typeroll Extension platform for private, unlisted and reviewed
  public extensions: immutable manifests, scoped installations, developer and
  site-admin surfaces, delegated admin SSO, lifecycle events and diagnostics.
- Added hash-pinned bundled components and sandboxed embedded apps, including
  opaque-origin editor preview, public build snapshots and a Cloudflare Pages
  gateway adapter with signed installation assertions.
- Added declared URL context and per-mount memory navigation for recipient
  links, plus server-expanded `<x-extension>` references for HTML-mode pages.
- Added self-hosted issuer discovery/JWKS and explicit provider trust pairing.
- Added the `typeroll extension` developer CLI for validation, draft push,
  test installation and promotion through the same APIs as the portal.

## 0.34.0

- Added server-expanded `<x-form id="…" />` references for HTML-mode pages;
  they use the same signed form shell and initial state as `core/form` blocks.
- Added a portal field builder for ordinary single-step forms and a native URL
  field block.
- Added admin-only, allowlisted form webhooks with encrypted signing secrets,
  HMAC/idempotency headers, transient retries, and delivery status in the
  submissions inbox.
- Wired pre-submit action vetoes into the standard stored-submission pipeline
  and removed admin action configuration from agent APIs and build snapshots.

## 0.33.0

- Added the opt-in Funnel attribution app: validated allowlisted query
  forwarding to exact HTTPS link targets, non-blocking analytics events, and
  optional consent-gated first-/last-touch cookies.
- Added admin UI, bearer API, and MCP configuration surfaces for funnel rules.
- Added private DevGlow + Tailscale Serve development instructions.

Notable changes to the Typeroll platform and the `@typeroll/mcp-server` npm
package, which are versioned together — the platform's
`template_capabilities_version` always matches the published npm version, so an
agent can call `get_site_capabilities` and know exactly what a deployment
supports.

Entries focus on what changes for **users, agents, and self-hosters**: breaking
changes first, then what's new, then fixes worth knowing about. Internal
refactors are omitted unless they alter observable behaviour.

Versions before 0.29.0 predate this file; see the git history and the
`mcp-v*` tags.

---

## 0.32.0

Migration tooling for moving a whole family of sites — a WordPress multisite,
or a set of country/language domains — without losing URLs, plus the hreflang
field that a multi-domain family needs.

### Added

**The URL inventory is reachable over the API and MCP.** The legacy-URL
inventory and its coverage analyser existed since the WordPress migration
shipped, but only behind the cookie-authed portal dashboard, and only the
migration workflow could populate it. Both limits are gone:

- `GET /api/v1/sites/{id}/migration-urls` — the inventory with a **live**
  coverage status per entry (`migrated` / `redirected` / `excluded` /
  `unhandled`), recomputed from current pages + redirects on every read.
  Filterable by status; the summary always describes the whole inventory, not
  the page you asked for.
- `POST /api/v1/sites/{id}/migration-urls` — bulk add (up to 2000 per call)
  from a sitemap walk, a Search Console export (pass `gsc_clicks` and the work
  list prioritises itself), or a crawl. Idempotent. `source_origin` rejects
  foreign-origin URLs, which is what stops one market's `/kontakt` registering
  as another market's coverage in a multi-domain migration — rejects are
  reported, never silent.
- `PATCH` / `DELETE /api/v1/sites/{id}/migration-urls/{urlId}` — `excluded` is
  the record that a URL is _meant_ to 404, which is what separates "not looked
  at" from "decided".
- MCP: `list_migration_urls`, `add_migration_urls`, `update_migration_url`,
  `delete_migration_url`.

**Pre-cutover URL parity check.** Coverage analysis is a claim about the data;
this is a measurement of the server. `POST /api/v1/sites/{id}/migration-urls/verify`
(MCP: `verify_migration_urls`, or the new **URL parity check** workflow in the
portal) requests every inventory URL against the deployed site and classifies
what came back: `ok`, `ok_redirect`, `missing`, `broken_redirect`, `error`. It
catches what coverage cannot — a redirect pointing at an unpublished page, a
typo'd `path`, a redirect loop — all of which read as handled in the report and
as a 404 to Googlebot.

It runs against the site's **fallback subdomain** by default, i.e. while the
real domain still points at the old host. That's the point: find and close the
gaps with the old site still serving, then move DNS.

Redirect rules exercised by a run get `verified` + `last_checked` stamped on
them. Those two fields have been in the data model since redirects shipped and
nothing wrote them.

**`Page.alternates` — hreflang for cross-domain language clusters.** A Typeroll
site owns one domain, so `example.se` / `example.de` / `example.co.uk` is three
sites and nothing can derive which page matches which. Declare it per page and
the renderer emits `<link rel="alternate" hreflang>` in `<head>`, injecting the
page's own self-reference (Google drops clusters whose members don't list
themselves). Writable from v1 REST (`create_page`, `PATCH`/`PUT`, `batch-write`)
and MCP (`create_page`, `update_page`). Invalid tags or non-absolute hrefs are
**rejected at write time with the reason** rather than dropped silently at
render. Capability flag: `supports_hreflang_alternates`.

**`tr-migrate-multisite` skill** — the recipe for the whole job: one site per
domain, per-site inventory before any building, one reference site approved
then replicated via `.tcblocks`, path preservation, redirects, hreflang written
on all sides, and the parity check as the gate on cutover.

**Migration preflight.** `GET /api/v1/sites/{id}/migration-preflight` (MCP:
`get_migration_readiness`) answers "is this site ready to receive an import?"
before any content moves, and the in-portal migration workflow now runs the
same check as its **first step** and refuses to start when a blocker stands
(`skip_preflight: true` overrides, and logs that it did).

Every check exists because its failure is invisible after the fact — the
import succeeds, previews render, the customer signs off:

- **Media storage (blocker).** Without R2 configured, imported pages keep
  their original image URLs: the new site looks perfect and is still served
  images by the old host. Nothing appears broken until that hosting is
  cancelled, months later, when every image breaks at once.
- **Hosting adapter (blocker).** Without Cloudflare credentials, deploys run
  against the stub adapter — a job id, no publish, and a green result.
- **Source site (blocker, when you name one).** Pass `source_url` and the site
  being migrated FROM is probed too: unreachable, or 403/429 from bot
  protection, blocks — an import from a host that refuses our requests
  produces empty pages, or pages containing the block page, which reads as
  real content. Whether `/wp-json` answers is a warning, since the importer
  can fall back to scraping (losing ACF/custom fields).
- Warnings for the pre-cutover verification URL, AI reconstruction, form
  notification email (only once the site actually has a form), and whether the
  target carries a design for the content to be rebuilt into.

The migration dashboard shows the report above the coverage table, because a
blocker invalidates the numbers below it: a site can reach 100% URL coverage
while still serving every image from the host it is migrating away from.

**Redirect wildcards.** `from_path` accepts a trailing `*` (with `:splat` in
the target) and `:name` placeholders matching one segment, so a WordPress
migration retires whole URL families in one rule each —
`/category/*` → `/blogg/:splat` — instead of one rule per URL the inventory
happened to find. Available from the portal's redirect form, v1 REST, MCP
(`create_redirect`) and the chat AI.

Three refusals, all at write time rather than in production:

- a `*` anywhere but the end (Cloudflare drops such a line silently, so the
  rule would read as saved and do nothing);
- `:splat`/`:name` in a target that `from_path` doesn't declare;
- **any rule that would hide a live page**, naming the pages it would hide.
  Redirects are applied before static files, so `/blogg/*` makes every real
  article under `/blogg/` unreachable. The deploy keeps its belt-and-braces
  drop for pages published after the rule was written.

`_redirects` is now emitted most-specific-first, so `/blogg/recept/*` and
`/blogg/*` coexist with the narrower rule winning, and the coverage report
counts pattern-covered URLs as `redirected` — the same order production uses.
Query strings still can't be matched: `_redirects` keys on the path, so an old
`/?p=123` URL has to be handled at the source. Capability flag:
`supports_redirect_wildcards`.

### Fixed

- `og:locale` now follows a page's `language` override instead of always using
  the site default — it already diverged from `<html lang>`, which honoured the
  page.

---

## 0.31.0

Ships the directory app and the platform primitives under it, plus the
`Site.status` removal and build-cost accounting that were staged as 0.30.0.
**0.30.0 was never published** — it was folded in here rather than released
separately, so npm goes 0.29.0 → 0.31.0.

### Breaking

**`Site.status` is removed.** The field was a site lifecycle label
(`'planning' | 'migrating' | 'staging' | 'live' | 'paused'`) that was written
once when a site was created and never advanced afterwards. `'live'`,
`'staging'` and `'paused'` were unreachable in practice, so every site
reported `'planning'` forever — including sites serving production traffic on
a verified custom domain.

- **REST API:** `POST /api/v1/sites` no longer returns `status` in the created
  site object. `GET /api/v1/sites` and `GET /api/v1/sites/{id}` never included
  it, so they are unaffected.
- **MCP:** no tool ever exposed the field. Agents need no changes.
- **Stored data:** existing Firestore documents keep the field. Nothing reads
  it; no migration is required.

**What to use instead.** For "is this site actually serving?", read
`domain_status` (maintained by the domain lifecycle) or the `urls.production`
value from `get_site` — non-null means the domain is verified and serving. For
"has anything been published?", read the deploy history via `list_deploys`.

The portal now shows a domain-derived badge everywhere the old status appeared
(dashboard site cards, site overview, site switcher):

| Badge         | Meaning                                                                      |
| ------------- | ---------------------------------------------------------------------------- |
| `live`        | `domain_status` is `verified` or `live` — the site answers on its own domain |
| `DNS pending` | a domain is set, but DNS isn't confirmed yet                                 |
| `DNS failed`  | the DNS check failed — previously hidden                                     |
| `no domain`   | no custom domain set; the site serves on its Typeroll subdomain              |

### Added

**Build-cost accounting.** Every deploy now records what the build cost the
platform to run, on the deploy job itself. `get_deploy_status` returns a `cost`
object with the total, a CPU/memory/request breakdown, wall-clock duration,
per-phase timings, and the size of the generated site. Failed builds are costed
too — they consume the same compute as successful ones.

Costs are **estimates** computed from a configurable rate card, not billing
records, and they are gross: free-tier allowances and committed-use discounts
are not deducted. Self-hosters can retune or zero out the rates with the
`DEPLOY_COST_*` environment variables — see
[Self-Hosting](https://typeroll.com/docs/guides/self-hosting/).

### Added — the directory app

A directory site is a collection with per-item routes, listing pages and
taxonomy pages, where the businesses listed can maintain their own entries.
Most of what landed is general platform machinery the directory is simply the
first consumer of.

- **One-time edit links.** A listing owner requests a link, receives it at the
  address already on their listing, and edits their own entry — no account, no
  password. The link works once and expires.
- **Per-field write authority + provenance.** `writable_by` decides who may
  write a field; provenance decides who wins when several may
  (`portal > owner > app > agent > import`). A refused write is a **409 naming
  the losing fields**, never a silent no-op — a silent drop makes an agent
  retry forever.
- **Item references and computed backlinks** — forward stored, reverse derived.
- **Taxonomy pages** with a `min_items` guard, and combination pages
  enumerated explicitly rather than as a cartesian product. The limit that
  bites on a directory build is route count, not record count.
- **Completeness report** (`collection_completeness`) — the entry point for an
  agent-directed enrichment pass.
- **`core/embed`** — per-page JavaScript with a declared home, so the
  sanitizer never has to be the way in.
- **Integrations app** — 20 third-party tags configured from validated IDs
  rather than pasted script blobs.
- **Apps can ship forms and blocks**; form actions and prefill compose across
  sources.
- **Org member roles are enforced** (`MemberRole`), opt-in per org via
  `Organization.roles_enforced`.
- **Coalesced auto-deploy**, opt-in per site via `Site.auto_deploy.enabled`,
  debounced (15 min default) and folded into the existing publish sweep rather
  than a second scheduler.

Both new flags default to **off**, so nothing changes for existing sites on
upgrade.

### Security

- **Preview responses that render customer HTML on the portal origin are now
  sandboxed** into an opaque origin (`Content-Security-Policy: sandbox`
  without `allow-same-origin`). The sanitizer already strips `<script>`; this
  is defence in depth, because a sanitizer bypass on that origin would be a
  session compromise rather than a defaced preview. The editor's own iframe
  routes are a documented exception — they need same-origin DOM access — and
  the editor canvas does not execute block JavaScript.
- **Executable block-instance fields are gated** behind
  `BlockType.script_fields`.

---

## 0.29.0 — 2026-07-25

### Breaking

**Forms are steps-only.** Form definitions are now stored as `steps[]`. The
Forms 1.0 flat `fields[]` array is gone as a storage shape, but remains
accepted on write as sugar — passing `fields` still creates a single-step form,
so existing agent prompts keep working. Reads always return `steps`.

### Added

- **Typeroll apps** — an opt-in per-site extension framework, with privacy-
  friendly **Analytics** as the first app (Cloudflare Web Analytics, including
  a breakdown of visits arriving from AI assistants). Off by default; enabled
  per site by an admin in the portal under Settings → Apps.
- **Site search** — the `core/search` block indexes the built site with
  Pagefind at deploy time. Add the block and search works; no configuration.
- **Scheduled publishing** — `publish_at` / `unpublish_at` on pages and
  collection items, swept automatically, with a deploy triggered on change.
- **Archive pagination** — collections paginate to `/page/N/` routes.
- **`llms.txt`** — generated at build time so AI assistants can discover a
  site's structure and content.
- **Content export** — download a site's full content as JSON, from the portal
  or via API.
- **Editor** — inline on-canvas text editing, undo/redo (`⌘Z` / `⇧⌘Z`), block
  duplication (`⌘D`), and a visual review of unsaved changes before saving.
- **`core/feature_row`** — a gutter-hugging image + text section block.
- **Media integrity validation** at finalize (SHA-256 verification and a guard
  against truncated SVG uploads).

### Fixed

- **Scripted blocks were dead on deployed sites.** The block runtime's
  initialisation selector was never stamped onto the rendered markup, so custom
  block JavaScript ran in the editor preview but never on the published site.

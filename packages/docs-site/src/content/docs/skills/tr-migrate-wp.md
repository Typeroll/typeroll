---
title: "Migrate from WordPress to Typeroll"
description: "Use when the user asks to migrate a WordPress site to Typeroll, mentions wp-json, or names a WP source URL. The rules of the platform for addresses, media, redirects and launch; the steps are in the starter skill typeroll-migrate. Everything is imported as drafts. Typeroll does not convert HTML into blocks."
editUrl: "https://github.com/typeroll/typeroll/edit/main/packages/mcp-server/skills/tr-migrate-wp.md"
sidebar:
  label: "Migrate from WordPress"
  order: 19
---

<!-- Generated from packages/mcp-server/skills/tr-migrate-wp.md by scripts/generate-skill-pages.mjs. Edit the skill, not this page. -->

This is the `tr-migrate-wp` recipe exactly as the Typeroll MCP server gives it to agents through `list_skills` and `read_skill`. See [Skills and recipes](../overview/) for how agents load recipes.

**Who runs this:** this recipe is for the user's own AI agent (Claude Code, Codex or
another MCP client) working through MCP and the public API. The portal's built-in
AI assistant has no migration tools: it does not import, convert or verify sites.

**Before import or reconstruction:** read `tr-migration-evidence` with
`read_skill`. Choose preserve or renew independently for text and design/images,
record text_intent and design_intent in the brief and verify one prototype per active template before bulk writes.
Use standard blocks first, reviewed custom types next, rare documented HTML last.
All four combinations must preserve or meaningfully redirect every old public URL. That
shared contract defines acceptance; this recipe only adds source-specific steps.

**How to do it:** the starter workspace has the recipe. Its skill
`typeroll-migrate` runs six steps with saved results and two owner approvals,
working from what visitors see, whatever the site is built with, and
`typeroll-migrate-sources` covers public lists and exports. Create or update the
workspace with `npx @typeroll/mcp-server init . --update`. Without a workspace,
follow the same order by hand: inventory, a content type and template decided for every page, content model the owner approves,
prototype the owner approves, import as drafts, compare, hand over. This
recipe holds what the platform requires either way.

> **The buffer model (draft writes).** Every content write in this recipe
> (pages, blocks and partials) lands in an unsaved per-doc
> DRAFT — deploys and plain previews only see SAVED content. For recipe-style
> build work, pass `save: true` on write calls (the work is pre-approved by
> the task itself), or run `commit_working_copy` per doc before any
> `trigger_deploy`. Preview your drafts with `include_working_copy: true`.

**Managed import:** `start_workflow type="migration" config={ wp_url }` on an
existing site, or `create_site_and_migrate` (organization key) for a new one; poll
`get_workflow` and approve its review gate only with the user's consent. It stages
the imported pages as HTML pages with cleaned HTML — an intermediate step of the
import only; pages you create yourself are always blocks. Typeroll does not convert
HTML into blocks, and `set_page_mode to=blocks` (one way) never rewrites HTML: you
rebuild the pages with block tools or `body_html`. Keep the complete source before
switching modes and never publish the empty page in between.

## Before you import

- `get_migration_readiness source_url="https://oldsite.com"` with the proposed block
  compositions and content type fields. If `ready` is false, stop and report. A
  403/429 from the old host is a blocker; a closed `/wp-json` is a warning.
- `get_import_readiness` for storage (last section).
- If the target has content, `list_pages` first and pass every slug explicitly:
  `create_page` then refuses an address in use (409 `slug_in_use`) instead of numbering it.
- Set colours, fonts and scales in site settings first, then use palette names and
  steps in blocks. Run `lint_design_tokens` before launch. `tr-brand` has the rules.

## Launch basics (ask early)

Ask the user for these once, early in the project. Read `read_site_settings` first and ask only for
what is missing. Each item is optional. Record a skipped item as a notebook `decision`, so the launch check in the last step holds no surprises.

- **Default share image.** Ask the user to choose or create the image that
  social networks and chat apps show when a page has no image of its own:
  upload one (`create_upload_url` or `upload_media_from_url`), pick an existing
  one (`list_media`), or create one with `tr-imagegen`. Use a 1200×630 px PNG or
  JPEG and set it as `default_og_image` with `update_site_settings`. Never
  generate a title card from the page title instead. The user may skip this.
- **Organization.** The business name, logo and official profile URLs
  (LinkedIn, Instagram, GitHub and similar). Set `organization` with `same_as`;
  it becomes the home page's Organization schema.

## What the platform expects of imported content

- Everything is a `draft`, written with `write_mode: "import"`. Set the original
  date with `batch_update_pages` (`date_published`).
- **Preserve the source URL.** `/2024/01/foo-bar/` is `slug: "foo-bar"` and
  `path: "/2024/01/foo-bar/"`. Slug is one segment; `path` is the whole address.
- Taxonomies are content types with one Page per term. Articles refer to terms
  with `page_ref_list` fields, never with copied names. Archives list them with
  `core/repeater` `source_type: backlinks`. `parent` controls breadcrumbs, not the address.
- Recurring treatments become named styles (`create_style`), not classed HTML.
- Parse HTML and discard comments; never strip tags with a regular expression.
  Resolve relative links against the source.
- Remove every `<script>`. Analytics and advertising move to the Integrations app
  behind the cookie banner (tr-migration-evidence, "Scripts, tracking and consent").
- Copy media with `upload_media_from_url` and use the returned address only when it
  is verified. Read the returned paths; never construct one. Old file addresses
  need one prefix redirect or exact rules: https://typeroll.com/docs/tools/redirects/.
- Read block fields with `read_block_type`. Input banners and tabs have native
  blocks (`core/navigation_form`, `core/tabs`).

## Redirects

Every address that is not preserved gets a relevant redirect:
`create_redirect from_path="/old-services" to_path="/services"`. Use a pattern only
when every affected address is checked. Never blanket-redirect archives to the home
page, and review source 404s instead of excluding them.

- **Trailing `*` only.** A mid-path splat (`/blog/*/comments`) is dropped
  silently by Cloudflare — the platform refuses it at write time.
- **`:splat`** carries the captured remainder; **`:name`** matches exactly one
  segment and can be replayed by name.
- **A pattern that would hide a live page is refused**, naming the pages. That
  is the platform protecting you: redirects are applied before static files, so
  `/blogg/*` would make every real article under `/blogg/` unreachable. Narrow
  the prefix instead.
- **No slash or case twins.** `/blog` → `/blog/` (or `/Blog` → `/blog`, or an
  absolute URL to the site's own host) is refused with `redirect_self`: the build
  already serves both slash forms. Refusals carry a `code`: `redirect_self`,
  `redirect_loop`, `redirect_hides_page` or `invalid_redirect`.
- **Query-string URLs get exact rules.** Create one rule per old address, for
  example `from_path="/?p=123"` or `"/?page_id=5"`, with a fixed `to_path`. The
  path before `?` must be literal. The publication embeds these rules in the
  page that answers the path (or `404.html`) as a script redirect, not a 301;
  coverage reports them as redirected.
- Rules are emitted most-specific-first, so a narrow rule always beats a broad
  one — you can safely have `/blogg/recept/*` alongside `/blogg/*`.
- **Change rules in place, many at once.** To retarget existing rules, use
  `upsert_redirects` (up to 1000 per call, `dry_run=true` first) or
  `update_redirect`; never delete and recreate, which leaves the address
  without a redirect. Old file addresses (`/wp-content/uploads/...`) should
  point to the media record's `published_url` after the first publication,
  not to an address you construct.

## Checks before cutover

```
import_sitemap url="https://old.example.com/sitemap.xml"
import_gsc_performance property="https://old.example.com/" months=6   # optional
check_internal_links
verify_migration_urls            # after trigger_deploy
record_migration_seo_acceptance  # after reviewing this exact deployment
get_migration_launch_report      # final launch gate
```

Fix every `check_internal_links` issue with `severity: "error"` (and the
`validation_issues` that page writes return) before publishing: a malformed
link such as `http:// www.example.com` in an old post, or a linked image
without alt text (`image_link_unnamed`), refuses the publication. Correct the
content; Typeroll never rewrites it for you.

The inventory merges slash-equivalent addresses and keeps every spelling in
`observed_paths`; a failing spelling is a real gap. Record
`fidelity: { desktop, mobile, shared_data, integrations, evidence }` with
`record_migration_seo_acceptance`, from real checks of the exact deployment. HTTP 200
and text presence do not prove visual fidelity.

For a site imported before Typeroll normalized WordPress plain-text fields,
audit and repair the legacy records before visual review:

```
repair_migration_plain_text  # dry_run=true by default; returns exact field diffs
```

This operation is deliberately limited to `title`, `seo_title`,
`seo_description`, and schema-defined plain-text `excerpt` fields. It cannot
touch bodies, HTML, slugs, paths, or URLs. Show all returned diffs and
conflicts to the user. Only after explicit approval, repeat the same scope and
selectors with `dry_run=false save=true`. If `truncated=true`, narrow the
selection or raise `diff_limit` and review the omitted diffs first. Never work
around a `working_copy` conflict: that resource contains another edit which
must be resolved separately.

## Launch and ship (required)

A site is not finished until this step has run. Call `read_site_readiness`
before the production publication and again after it. For every item with the
status `warning` or `suggestion`, either fix it with the tool its `fix` names,
or record why it stays open as a notebook `decision` (QA evidence may stay in the starter's `qa/` folder).
Tell the user which items remain. A missing default share image is only a
suggestion; leave it if the user chose to skip it.

The report warns and never blocks a publication. A clean report is not approval
to publish: publish only when the user has approved it.

When the user signs off, dry-run first: `trigger_deploy dry_run=true` and
`get_publication_impact`. The publication ships everything saved on the site,
including other people's and other sessions' changes; stop and ask about any
you did not make. Then:

```
read_site_readiness

# Bulk-publish drafts that look right
batch_update_pages updates=[{page_id, patch:{status:"published"}}, ...]

# Deploy
trigger_deploy
get_deploy_status job_id=<id>    # poll
```

The readiness report does not replace `get_migration_launch_report`: URL
parity and SEO acceptance remain the migration's own launch gate. Do not call
the migration finished while `read_organization_media_migration` lists
`failed_media` for the site or a page import failed, unless each failure is
reviewed and accepted. After publication, read `publication_receipt` in
`get_deploy_status`: it already lists every media file checked at its public
address and every published file's checksum (`list_published_files`). Do not
request every image or `srcset` address yourself; look at the images on a
sample of pages within `request_policy`, starting with `changed_pages`
(details in `tr-edit-site`).

Run `read_site_readiness` again after the publication. It reads saved content
and settings, so confirm the rest on the live site: the AI crawler zone check
needs the site's website host, and a Search Console property verified by DNS
is not visible to Typeroll. The
[launch checklist](https://typeroll.com/docs/guides/launch-checklist/)
explains every item.

## After cutover: every deploy is production

Publishing to the temporary address ends at cutover. Once the real domain
serves the site, one publication serves both the live domain and the old
`site-*.sites` address, so a deploy you think of as "temporary" changes the
live website.

- Review changes with `get_preview_link` (`include_working_copy: true`) or
  `trigger_deploy dry_run=true`. Neither publishes or needs confirmation.
- Treat every real `trigger_deploy` as a production release: get the owner's
  approval for it, then pass `confirm_live_domains: true`.
- `get_publication_impact` and the deploy result report `production` and
  `targets` (live domains first, then the temporary address). Without the
  acknowledgement a deploy is refused with `live_domain_confirmation_required`,
  naming the live URLs. Show them to the owner; never add the flag on your own.

## Before retiring the source

Follow the starter's workflows/source-media.md. Archive unused and print originals
privately with a verified SHA-256 manifest and a restore test; do not import the
whole archive into CMS or assume ETag means MD5. ICC-convert CMYK/TIFF derivatives,
keep originals, and review colour/framing before uploading. Archive completion
and URL continuity are separate acceptance checks. Do not remove old hosting
until the owner has approved retirement.

Saving future hosts must not block normal publication on the current/temporary
address. Publish and review intended changes there first. Shortly before changing
DNS, explicitly publish the last published snapshot for the future hosts with
`prepare_publishing_domain_change` (Core 0.2.116 / MCP 0.45.87). This replaces
main at the current address before DNS changes; new-host links may wait for DNS.
Review frozen indexing settings and approve DNS separately, without another
build or upload. Later normal publications retain the new origins and refresh
the receipt; read the latest candidate_id before approval. No separate old site
is kept at the temporary hostname. Older Core versions use the older branch flow. Respect preserve/renew choices for owner-supplied facts;
"timeless" wording must not invent recurring events or erase preserved copy.

## Storage prerequisite

Before reading or importing source content, call `get_import_readiness` (Core
0.1.95 / MCP 0.44.68 or later). If `ready` is false, stop the import and show the
returned message and Publishing settings link. The organization must connect
and verify its own storage first. Do not fall back to draft storage, hotlink
source images, or use ordinary page-write tools to bypass the import gate.
Use `upload_media_from_url` for referenced source images; the customer’s
Cloudflare transfer Worker copies and verifies them directly in R2, independently
of the GitHub/Cloudflare build-provider choice.

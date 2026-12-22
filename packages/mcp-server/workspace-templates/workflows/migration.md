# Migration kickoff

If guidance is needed, start or resume workflows/interview.md. Otherwise fill in
this prompt from the confirmed brief. The two preservation choices are independent.

```text
Migrate [source URL] to Typeroll, Organization [ID/name], Site [ID/name], Version [ID].
Text: [preserve existing wording / renew against an agreed editorial brief].
Design and images: [preserve / renew against an agreed design brief].
Read AGENTS.md and use workflows/interview.md for missing decisions.
Use the skill typeroll-migrate: inventory, model, prototype, import, compare, hand over.
Read tr-migration-evidence. Decide the content type and template of every page first. Show me the content
model before anything is imported, and the prototype before everything is.
Confirm the target and import readiness before writes. Inventory URLs, content,
media, templates and integrations; record both choices as notebook decisions (scope migration) and exceptions in migration/brief.md.
Build and verify one prototype per distinct layout before bulk reconstruction.
Use standard blocks first, editable custom types next, isolated HTML only for
justified exceptions. Rebuild imported HTML with block tools; a mode switch does not convert it.
Keep preserved text unchanged even when the design is new. Record which images
may change. Preserve every old public URL or redirect to a relevant destination.
Log every content change compared with the old site (content_changes.py), from the first page.
Protect existing CMS edits. Review text and design/images against their own
acceptance references, plus mobile/desktop behavior, downloads, forms and URL coverage.
Report unverified items separately. Do not publish, switch DNS or send messages
without explicit approval.
```

The six steps, their commands and what makes each pass are in the skill
typeroll-migrate. Results are saved in qa/migration/; `migration.py status` says
what comes next. The scripts refuse to go on without the owner's approvals.

## The content change log

Every migration keeps one, whether the text is preserved or renewed, from the first page
you build: `content_changes.py add PATH KIND "WHAT" --old "..." --new "..." --why "..."`.
Write one row for everything a reader of the old site would miss, find changed or find new:
a corrected error, words you wrote, a person, picture, file or page left out, two pages that
became one, a picture of text that became text, a new menu or overview page. Write the row
when you make the change, not from memory at the end. Log design changes only when they
change what is said. Changes made before the migration, such as in a first draft of the home
page, belong in the log too.

Text that you kept but that looks wrong, contradicts another page or is out of date is a
`check` row: the owner decides, you do not. These suggestions go in the same log, never in a
second file. A stand-in until somebody decides is a `temporary` row, such as your own copy of
another site's banner: say in `--why` whether its use is allowed or not yet confirmed.

The log is one document for the owner and their client, so write every row in the owner's
language and in words the client can read. Run `content_changes.py labels` once and translate
the headings in `qa/migration/content-changes-labels.json`. `content_changes.py write` makes
`qa/migration/content-changes.md`. Give it to the owner before they review the content on the
test address (step 5), and again at the handover. `migration.py handover` refuses while the log
is empty, an accepted difference is missing from it, or a picture whose text was written out
has no `reformatted` row.

## Pictures with text

A price list, a timetable, a poster, sales text or a press cutting can be a picture on the old
site. Turning it into text or a table, or writing its text out beside it, changes the content,
so the owner decides, not you:

1. While you look at the pages (step 2), list every picture with text:
   `text_pictures.py add PATH SRC KIND "what it says"`. `text_pictures.py list` shows them.
2. Ask the owner once, before the prototype: **keep the picture**, **make it text or a table**,
   or **both**, for the whole site and, where needed, per picture:
   `text_pictures.py choose keep|text|both "OWNER" [--picture SRC]`. If they do not answer,
   record that you asked (`text_pictures.py asked "OWNER"`): keep applies, with the same file,
   not cropped, and its text not written out on the page. `write_pages.py` waits until the
   owner has been asked.
3. Write the answer in migration/brief.md, and log every picture whose text you wrote out as
   a `reformatted` row.
4. Whatever the choice, the alt text holds all of the picture's text, and a picture that stays
   links to its full size: small letters are hard to read on a phone.

`verify_migration.py` lists the pictures of each old page that are missing on the new one, and
compares the pictures with text with the answer: a kept one that is missing, has no alt text or
no link to its full size, or one the owner wanted as text that is still a picture, is a problem.

## Import and reconstruction

The managed importer stages cleaned HTML, media and shared references in Review.
The external agent can then reconstruct those Pages; no manual editor conversion
is required. An agent can also build block Pages directly from source material.
Neither path includes an HTML-to-blocks converter: the agent builds every page,
and the starter's scripts only fetch, write and check. Read and preserve the
full source before switching modes, then save/read back and preview the rebuilt
Page on the selected Version. Never publish an empty intermediate block Page.

Track import, block reconstruction, separate text/design review, candidate
publication and domain cutover as separate milestones. Import completion is not
launch approval. All four text/design combinations use the same block hierarchy
and URL continuity contract. Planning choices are not migration API fields.

## Repeatable reconstruction and acceptance

Read workflows/design.md and scripts/README.md. The pages as visitors see them are
the source. Use the table in typeroll-migrate-sources before asking for an export
or a helper plugin. Inventory both Pages and posts plus
internal links and known old slugs. A sitemap alone is not complete.

Crawl and copy slowly on your own computer: an ISP, router or DNS resolver can
throttle or block many rapid requests to the old site. Fetch a few pages at a
time with pauses, back off on 429/503, and prefer a cloud session (Claude Code on
the web, Codespaces) for large crawls and media copies. See scripts/README.md.
Read with an honest identity and save each page once; before you conclude that
the old site is closed, follow "Read the old site politely" in
typeroll-migrate-sources.

Discard HTML comments before extracting text, resolve relative links against
the source, and keep an explicit old URL map. Do not redirect deleted content
to the home page merely to get a 200. Preserve/renew text and design separately.
Use capture_text.cjs + compare_text.py for preserved text with explicit selectors.

Before every authorized test deployment run check_unsaved.py (Pages and partials),
then `trigger_deploy` with `dry_run: true` and read `get_publication_impact`. A
publication ships everything saved on the Site, including other people's and
other sessions' changes; stop and ask about any change you did not make.
Deploy saved content to the agreed protected test host, then run check_url_parity.py,
check_assets.py, shoot_hosted.cjs and check_delivery.cjs. check_delivery.cjs
checks compression, page weight, LCP on a slow phone connection, the logo and
hero files and every embed, in Chromium and WebKit; until it passes, the site is
not ready to deliver (scripts/README.md). Check whole-card targets with
card-stacking-check.cjs and inspect actual desktop/mobile screenshots. Record a
QA round and platform findings. Review on the owner's phone when possible.
When you save the future hosts with `set_publishing_domains`, before
`prepare_publishing_domain_change`, set `media_host` to
`media.<registrable domain>` in the same call, on the conditions in "The site's own
media host" (workflows/new-site.md). Look for an existing `media` DNS record in
the old site's zone first. Added later, it takes a second production publication
and changes every image address again.
Domain preparation/cutover and production indexing follow their own explicit
approval scope and the platform's current guided flow; do not bypass readiness.
Do not request a second approval for a step the owner has already authorized.

The migration is finished only when its status has no failed media or Pages:
`read_organization_media_migration` lists no `failed_media` for the Site, and
no import or inventory row has failed. Otherwise review each failure and record
its acceptance as a notebook decision. After the first publication, check the
live Pages' images once (check_assets.py, shoot_hosted.cjs).


## Native controls and publication checks

On Core 0.2.103 / MCP 0.45.79 or later, discover the actual block schemas first.
Use column `content_gap_px`, responsive section `padding_y`, heading-role
`space_before`/`space_after`, hero focal/fit/text-position fields and image
`never_upscale` instead of one-off CSS. Responsive block keys start at `mobile`,
not `base`. For vertical-only spacing, do not reset horizontal padding with CSS
shorthand. Optional `click_to_load` videos need an explicit poster if desired;
choose a first-party poster to avoid early provider requests.

## Video

Record every source video in migration/brief.md as a table: source page, role
(background loop, player with controls, YouTube/Vimeo embed or unused), size and
decision. Mark a video unused only after checking it against every page, not by
assumption. The source-media inventory keeps each video's role and pages, so
"where is this video used?" needs no new crawl.

Send every background video, and every video over 25 MiB, through a video
Extension where the organization can install one (on Typeroll Cloud: Advanced
Design, recipes `background_video` and `optimize_video`). It takes files up to
4 GB, stores results under the media library limit and returns the block fields.
Do not upload such a video unchanged, compress it by hand or leave it out.
Follow the Extension's guide for the upload and job calls. Where no such
Extension is available, record the video as an open decision for the owner.
YouTube and Vimeo embeds keep the source title (the iframe `title` or oEmbed),
not a generic "Video".

`import_sitemap` can include public WordPress REST (`include_wordpress: true`)
and a bounded crawl (`crawl_pages: 10`). Record truncation and access warnings.
A `matched_draft` URL is accounted for in the CMS but not ready for launch.
Resolve `unpublished_targets`, redirect loops/chains and actual deployed parity.

A deploy with working copies returns `unsaved_content`; review the targets.
Save explicitly or obtain approval to publish saved content only using
`allow_unsaved: true`. Never silently save somebody else's work.

All Sites in an Organization share one build engine. Run trigger_deploy for one
Site at a time: start the next only when the previous job is succeeded/failed
and read_organization_build_engine shows no active_jobs. `build_result_missing`
means a runner never ran the task (not a content fault): publish again once the
engine is idle. retry_deploy_verification only retries public verification of an
already-served publication (`publication_observation_timeout`,
`publication_cache_refresh_*`); build and engine-side static verification
failures need a new publish.

Keep the bound Organization/Site/Version explicit. A site API key cannot switch
to another Organization: use an authorized OAuth connection or a separate key.
Read the schema for target envelopes and pagination; do not guess aliases.
Page/partial block writes update working copies; check `saved` and use
`commit_working_copy` with `target: {kind: "page"|"partial", id: "..."}`.
Page templates save immediately and do not have working copies. REST read envelopes and
MCP tool text are different layers; `call.py` returns the decoded tool result.

## Design token check

Follow workflows/design.md for palette/font roles and named scales. Run
`lint_design_tokens` before launch and after major design changes. Review exact
colour replacements with scripts/typeroll/color_tokens.py; record deliberate
exceptions as notebook decisions. Preserve text independently from design changes.

## Source retirement, analytics and domain preparation

Before old hosting is retired, follow workflows/source-media.md: preserve unused
and print originals in a private archive with independently verified checksums.
Only approved web assets enter the CMS. Use ICC-aware conversion for CMYK/TIFF.

Enable Analytics through the authorized Typeroll API/MCP (`update_app` or the
Organization analytics tools), then read back settings and verify the beacon and
cookies on the actual artifact. Resolve missing provider scopes through the
normal approval flow. A separately authorized provider-side setup with a supplied
beacon token is an alternative, not a way to bypass Organization permissions.
Never expose a provider API token as a public beacon token.

From Core 0.2.116 / MCP 0.45.87, saving future hosts remains inert.
Publish and review intended changes at the current/temporary address first.
Shortly before DNS changes, explicitly call `prepare_publishing_domain_change`
with the current revision: it republishes the last successful public snapshot
on main with the new origins, replacing the site at its current address.
Later unpublished CMS changes are excluded. New-host absolute links and media
may not work until DNS/certificates are ready. Do not promise a parallel old copy.
Review frozen indexing and DNS requirements, then approve DNS separately; that
step does not push, build or upload again. Normal publications before DNS retain
the newly embedded origins and refresh the current receipt. Read the latest
candidate_id before approval; no new preparation is needed for a content edit.
To correct indexing, save the intended setting and publish normally.
`published.hosts` describes main output; `active` describes verified traffic.
DNS rollback restores DNS, not an older artifact. For older servers that still
prepare a preview branch, update Core before using this workflow.
Keep MX/SPF and unrelated DNS unchanged; review any validation window and obtain
the already-defined traffic-switch authorization.

## Owner-supplied facts and photos

Record owner statements, source and confirmation date. Preserve approved copy
under `text: preserve`; do not silently delete dates/prices or rewrite it into
"timeless" language. Under `text: renew`, propose removing stale details or using
recurring-event wording only when a source supports recurrence. Flag uncertain
facts for review or keep new Pages in draft; missing evidence does not prove that
an event stopped. Link to the actual organiser when relevant. Upload approved
photos with SHA-256 verification and review focal points at mobile/desktop widths.

## Page notes

Page notes live in the Site notebook (kind `page_note`, one per Page, with its
purpose, sources, open questions and dated log lines). Create them during
migration with `add_notebook_entry`, read them before edits and add a log line
afterward. Check external links at each editorial review. The notebook is never
published, so internal notes stay out of public output.

## Fluid typography and component rhythm

Core 0.2.114 / MCP 0.45.85 / capabilities 0.55.0 adds responsive scales.
Check the connected versions before using this contract. New sites use render
version 10. For an existing site, test a Version first; upgrading rendering
and replacing existing roles are separate, deliberate choices.

Use `fonts.size_base` (default 16), `typography.ratio_mobile` (1.2),
`typography.ratio_desktop` (1.25), `typography.rhythm` (1), and
`typography.line_length` (65 ch). Set the controls once, then use named type,
spacing and line-height steps. `apply_standard_styles` uses those steps;
`overwrite: true` resets existing roles, so review their current values first.
Explicit sizes and breakpoint overrides still win and are not silently migrated.
A template that owns its text columns sets `typography.line_length` to `"none"`:
prose then fills its column, with no `--measure-prose` custom CSS.

Heading role margins belong to editorial flow. Component titles use their own
padding/gap, and opening headings in containers/sections add no top margin.
Use role-linked `core/heading` size `auto` or `theme`; explicit hero sizes remain
deliberate exceptions. Do not compensate with per-card negative margins.
Compare 375, 768 and 1280px in Site settings → Design and in a full site preview.
After a rendering upgrade/rebuild, recheck cards, boxed headings, leading text
and webfonts. Boxes should get their outer air from padding. Keep exceptions
as notebook decisions, and run lint_design_tokens before launch.

### Sharing metadata

Compare saved full source and deployed target HTML with
`python3 scripts/typeroll/compare_seo.py qa/source.html qa/target.html`.
The report includes document metadata, `og:image`, `og:title`,
`og:description` and Twitter tags, including missing and duplicate tags.
Record intentional differences; an image URL changed by migration needs review
against the media mapping, not automatic approval. This script does not fetch
pages or change content. Keep source snapshots free of private data.

From Core 0.2.120 / MCP 0.45.90, preserve distinct sharing text in Page
`og_title` and `og_description`. Empty fields use SEO metadata. The public
content-type field mapped to Schema.org `image` supplies the image after
`og_image`, before site defaults. Its `<field>_alt` supplies the image description
when public; `seo_image_alt` is the explicit override. Never copy a site logo
into every Page merely to reproduce an old fallback.

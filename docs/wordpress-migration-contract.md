# WordPress migration contract

Maintained contract; historical version references below identify feature introductions.

The importer preserves content and shared identity. It does not automatically
redesign a site or send every page to an LLM. Presentation is a separate,
reviewable Page-template decision. The public guide and MCP recipe describe
the same contract for Cloud and self-hosting.

## Planning and acceptance references

Record `text_intent` and `design_intent` independently as preserve or renew in the
workspace migration brief; design includes images. These are planning labels,
not API fields. All four combinations keep URL continuity, source facts and
required business behavior. Review preserved text against original wording even
when the design is renewed. Review renewed dimensions against their own approved
brief. Record metadata rules, required assets, permitted image replacements,
rights and per-page exceptions; SEO/design work does not authorize text rewriting.
Source-fidelity instructions below apply to preserved dimensions; use approved
prototypes for renewed design while still accounting for source content and URLs.

Canonical kickoff prompts and the resumable interview live in
`packages/mcp-server/workspace-templates/`. `typeroll init` generates those exact
files; public docs describe the flow and reference them rather than duplicate
prompts. The interview saves confirmed answers, rules and decisions in the Site
notebook and keeps unknowns as open notebook questions; migration-only choices
(text and design intent, source URLs, exceptions) stay in the workspace's
`migration/brief.md`.
MCP recipes load on demand and use this same independent-choice contract.

## Extraction and mapping

1. Require the organization's verified import storage before starting.
2. Inventory source URLs and discover post types. Fail on inaccessible type or
   taxonomy endpoints rather than quietly dropping data. Helper 0.3.2 adds
   authenticated, paginated shared-term extraction; standard REST is supported.
   Helper 0.4.0 accepts its key only in the `X-Typeroll-Key` header and exports
   only published items of public post types. Password-protected items carry
   `protected: true` with empty content, excerpt, meta, ACF and builder data;
   they must not be imported as ordinary public Pages. ACF user, post and term
   objects arrive as IDs, names and public links.
3. Infer custom fields across imported records, preserve the actual REST base,
   and reject conflicting field shapes for explicit mapping.
4. Import each public taxonomy as a Content type. Import its terms as Pages,
   preserving archive paths, parents, available metadata and stable source IDs.
   Referencing content types get `page_ref_list` fields. Category names, emoji
   and ordering belong to the category Page, not editable article copies.
5. Validate membership, parent chains, primary category and identity/path
   conflicts before body writes. Do not guess a primary among multiple terms.
6. Restore lazy media, transfer required files to verified storage, rewrite
   references, and preserve cleaned bodies in HTML mode. The external agent
   reconstructs reviewed editable blocks separately; no automatic converter or
   editor conversion preview is available (removed in Core 0.2.58).
   Preserve manual order, page hierarchy and source paths. A failed required
   transfer stops the item; successful transfers remain reusable on retry.
7. Create imported Pages in Review using stable IDs. Repeating an import skips
   existing source-owned Pages and preserves later edits. This is recovery, not
   source synchronization. Schema or source-identity conflicts require review.

The agent records justified HTML exceptions during reconstruction. Interactive WordPress markup needs a
configured Form/Extension and functional verification. Theme CSS, source scripts
and arbitrary ACF relationship semantics are not automatically ported. Complex
unknown values remain reviewable data; do not claim they are normalized refs.

## Presentation and acceptance

Categories and tags are ordinary Pages with editable block bodies, not virtual
archive-only records. Scaffold a title, the source term description and a reverse
reference listing; authors can add unique content around that listing. A Page
has one structural parent for breadcrumbs, but can reference several categories
and tags. Tag membership never changes that parent. Preserve explicit source
page parents; otherwise use an unambiguous or declared primary category.

Hierarchy and routing are separate. `parent` supplies the breadcrumb ancestry;
the Content type route template or explicit `path` supplies the URL. In a
migration, retain source paths even when they do not follow the new parent tree.
Do not silently append category or tag slugs to established article URLs.

Native headings offer an editorial scale and optional font weight. The generated
TOC has plain/numbered lists and a mobile visibility setting; it derives links
from current headings. Block defaults also apply to imported instances and
repeater cards, including image aspect ratios and visibility flags.

Compare representative articles, an archive and home page with source screenshots
at desktop and mobile widths. Review fonts, heading sizes, content width, card
layout, breadcrumbs, media, TOC and integrations. Scroll through the article;
check heading gaps after media, TOC clearance below sticky headers, anchor
landing positions and related-card grouping inside the intended column.
Core 0.2.7 adds opt-in `rhythm: "article"` on the body slot and
`appearance: "card"` on Post Cards. Use native template composition for these
choices rather than adding corrective CSS to individual imported pages. Retain
intentional improvements
(such as responsive video) and document deviations.

The launch report requires deploy-bound URL and SEO evidence plus fidelity
review (`desktop`, `mobile`, `shared_data`, `integrations`, `evidence`). These are
review attestations, not an automatic screenshot score. Missing fidelity evidence
keeps `launch_ready=false`; an HTTP 200 does not prove fidelity.

## Existing flattened imports

Do not rerun the new importer over existing edited content. Prepare a dry-run
mapping from legacy category fields to existing category Pages, preserving IDs
and URLs. Detect conflicting names/icons and missing memberships. Migrate
references, shared templates and schemas together, then remove the duplicated
fields. Keep body conversion scope separate from metadata normalization.

A shared-metadata repair can affect articles outside a selected body-conversion
sample. Keep that scope explicit: normalize only references and schemas, leave
other bodies intact, and obtain the deployment/data-change approval required by
the installation. Images do not need to move merely because category fields
become references. Preserve a rollback copy before applying a reviewed repair.

## Menus

`import_menus` runs after `extract_content`. Each WordPress menu becomes a
menu `wp-<slug>`: items whose object is an imported page, post or term
(`wp-<type>-<id>`, `wp-term-<taxonomy>-<id>`), or whose address is a page's
old WordPress URL or path, become page items by id; `#` parents become
headings; other items keep their address (same-site addresses as paths).
Nesting beyond three levels moves up into the third level, in order. Theme
locations map by name to `primary`, `footer` and `mobile`; other valid names
are kept. A location an untouched starter menu fills passes to the imported
menu; one an edited menu fills stays there and is logged. A menu id that
already exists is preserved, so a rerun changes nothing. Unreadable menus are
logged and never fail the migration.

## Redirects

Redirects imported from the helper plugin and generated from the slug map pass
`validateRedirectPattern` and the `_redirects` line check
(`isPagesRedirectLineSafe`) before they are stored. An invalid rule is skipped,
logged as a warning with its JSON-escaped paths and counted in
`redirects_skipped_invalid`; it never fails the migration. `pagesRedirectsFile`
independently leaves out any stored rule whose path contains whitespace or a
control character, so no writer can add a line to `_redirects`.

## Evidence

Run focused workflow, taxonomy, media preservation and launch-report tests; the
shared renderer tests; `php wp-helper-plugin/tests/taxonomies.php`,
`php wp-helper-plugin/tests/menus.php`,
`php wp-helper-plugin/tests/security.php` and
`php wp-helper-plugin/tests/seo-redirects.php`; browser
`article-layout.spec.ts`; then `node scripts/oss-release-check.mjs`.
The regression tests must reject the previous workflow/renderer. Production
cutover also requires source-specific screenshots and live integration checks.

## Source-first prototype gate (Core 0.2.25 guidance)

Before bulk body or template writes, complete the shared
`tr-migration-evidence` MCP skill. It defines one source baseline and evidence
record used by WordPress, Astro, URL and multisite migrations. Measure source
fonts, panels, geometry and interaction states; a partially migrated target is
not a design reference. Prove a saved prototype for every active template and
its overrides, reading back exact supported fields and comparing real output.
A native block name or preserved unknown property does not prove support.
Missing capability is `waiting_for_native_support`, not tenant-specific CSS.

Record source/target URLs, actual viewports, top/scrolled screenshots, expected
and actual measurements, read-back values, reviewer and exact publication.
Keep visual judgment separate from HTTP/overflow checks. Invalidate affected
acceptance after template/theme changes. Existing fidelity booleans remain
attestations; this release does not add an automated visual score or independently
verify screenshot contents.

Historical PDF/image addresses and their bytes are separate requirements.
Assess redirect intent and expanded provider artifact limits; do not exclude
source 404s or redirect whole archive families without a reviewed decision.
Inventory each market's actual business flow, with authorized synthetic tests
and safe recipients. Loading, interaction and delivery have separate results.
No domain/DNS cutover is implied by creating or inventorying a site.

### CTA and field-type evidence

The source inventory must distinguish class-styled CTA anchors from ordinary
prose, and preserve destinations, affiliate query parameters, fragments,
new-tab and meaningful rel/download behavior. Native Button `new_tab` must be
verified from rendered target/rel and actual navigation without JavaScript,
not an accepted field or data attribute. Unsupported source semantics require
an explicit capability gap rather than silent removal. Typed numeric settings
must remain numbers through save/read-back and computed presentation checks;
strings such as "16" are not evidence that a numeric font-size field is applied.
See the distributed `tr-migration-evidence` recipe for the prototype gate.

## Input banners, missing thumbnails and compact navigation

Inventory an initial input/navigation banner separately from the destination
submission form and provider. Preserve fields, service choices, destinations,
required validation, placement and collapsed/open states even when the provider
integration is deferred. Use `core/navigation_form` and mixed `core/tabs` for
same-origin local defaults; this is not a lead submission. Never put addresses
in query strings, claim cross-origin session-storage prefill, or reinstall a
provider-owned block merely to restore a navigation surface. Receiving forms
must explicitly adopt and validate accepted defaults. Test storage denial,
expiry, service switching, keyboard operation and both preview/static routes.

Inspect a mixed listing row containing real and missing featured images.
Theme-specific missing-image decoration belongs in shared `post_card` settings
(`missing_image: placeholder`), not new Page media. Preserve `show_image: false`,
card geometry and accessible link names. Include null and empty image variants.

Measure footer link box height plus inter-item gap, not text line-height alone.
Use compact density/minimum height controls deliberately; preserve wrapping,
focus, link order, list junction gaps and the agreed mobile column count.

## Date precision (Core 0.2.88 / Helper 0.3.3)

Native REST imports prefer `date_gmt` and `modified_gmt`. These fields establish
UTC even when their serialized strings omit the suffix. Local `date`/`modified`
never establish UTC by themselves. Helper exports use `post_date_gmt` and
`post_modified_gmt`; 0.3.3 labels them with `Z`, and the importer recognizes that
provenance in older Helper responses too.

WordPress's [mysql_to_rfc3339](https://developer.wordpress.org/reference/functions/mysql_to_rfc3339/)
explicitly omits timezone information despite its name. Do not use its output as
an instant without identifying the input field's timezone.

Keep explicit offsets. For unknown legacy local timestamps, generated schema
uses the known calendar date; invalid dates are omitted. Restore exact time only
from source evidence (GMT fields or a timestamp with an offset), using the normal
Page API and publication flow. This release does not rewrite existing records,
rerun imports over editorial work or automatically publish customer sites.

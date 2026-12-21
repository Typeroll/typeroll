# Unified Page content model

This contract was introduced in Core 0.2.0 / MCP 0.45.0 and is current. It requires
data schema 2. Installations from before Core 0.2.0 must complete the data
migration; the version bump alone does not migrate them.

## Entities

| Entity        | Owns                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page          | Stable site-wide ID, title, slug, explicit path, body blocks (or HTML on imported Pages), SEO, publication status, dates, custom `fields`, `content_type`, history and working copies |
| Content type  | Custom field schema, URL pattern, optional default Page template, sorting and facets                                                                                                  |
| Page template | Reusable block layout containing `template_content_slot` for the Page body                                                                                                            |
| Partial       | Shared header, footer or reusable content fragment                                                                                                                                    |

Articles, checklists, products and directory entries are Pages. There is one
storage namespace, editor, API, MCP tool family and rendering path for all of them.
The standard type is `page`. A type's empty route pattern permits data records
without detail URLs. Content type, taxonomy, parent hierarchy and version are
independent choices.

## Storage and ownership

Within `organizations/{org}/sites/{site}/versions/{version}`:

- `pages/{pageId}` stores the Page, with custom values under `fields`.
- `content_types/{name}` stores the type definition.
- `page_templates/{templateId}` stores the shared layout.

Branches inherit from their base and materialize only changed resources. Working
copies and history belong to the same Page identity and selected version. Do not
create duplicate stores for different content types. Media identities and bytes
are shared across site versions and do not move during the content-model migration.

## Contracts

Use `create_page`, `read_page`, `list_pages`, `update_page`, `replace_page` and
`delete_page`. Filter lists with `content_type`; pass a Page ID to block, preview,
reference and working-copy operations. Use the Content type and Page template
APIs for definitions. REST endpoints are listed in [the API reference](v1-api.md).

Common title, slug, body, SEO and status are built-in Page fields. A Content type
must not redefine them as custom fields. `page_ref` and `page_ref_list` store Page
IDs and can declare `ref_content_type`. Fields with `rendered: false`, undeclared
fields and private provenance are excluded from public rendering.

Page template bindings use `page.*`; repeaters expose their current Page or static
row as `item.*`. `item` in this rendering context is not a second persisted entity.
Listings use `core/page_list` or `core/repeater` with `source_type: "pages"`.
Dates default to the Page's `date_published`.

A deliberate `change_page_content_type` keeps Page identity, body, status and its
existing address; the full target `fields` object is validated, including required
fields. Save/discard an existing working copy first. Removed values survive in
revision history. Page content edits require a save; definition changes save
immediately. Use the same `version` for every operation in a redesign.

Removing a field from a content type keeps each Page's stored value for it,
unpublished and outside link checks, so restoring the field restores the values.
A write may not set such a value; saving `null` for it removes it from the Page.

## Migration and documentation

There is no runtime compatibility layer for the removed Collections API or item
storage. Old shapes are read only by the offline migration. It preserves routes,
references, versions, tombstones, working copies and revisions; operators must
freeze writers and retain a verified backup before applying it.

See [upgrade instructions](../packages/docs-site/src/content/docs/guides/unified-pages-upgrade.mdx),
[Page compositions](page-compositions.md) and the
[public model guide](../packages/docs-site/src/content/docs/tools/content-types.mdx).
Historical changelog entries describe the releases they belonged to and must not
be used as current API instructions.

Keep UI, API, MCP descriptions, bundled agent guides, `typeroll init`, native seed
fixtures, public docs and Extension-starter integration examples aligned with this
contract. Public HTML and agent text exports are generated from the same sources.

Content types also own `sort_field`/`sort_dir` and optional `allowed_templates`.
Types define content; templates define presentation. Multiple compatible Page
templates can be allowed, with `template` selecting the default. Null/absent
`allowed_templates` is unrestricted, `[]` allows none, and a configured default
must be in an explicit allowed list. Page overrides must be allowed; null/empty
`Page.template` restores inheritance. Page template changes use Save/Discard.

Listings inherit type sorting unless explicitly overridden. `Page.sort_order`
is the manual numeric order; null clears it. Missing sort values come last and
IDs break ties. Explicit ID lists keep their order. Typed `list_pages` queries
inherit type sorting and accept `sort_by`/`sort_order`; unfiltered API lists
default to stable IDs. See the public Content types guide for editor steps.

## Typed field presentation

`core/field_list` reads the current Page.fields against its Content type schema.
It renders only supported, public, nonempty values and omits its heading when no
rows remain. Number zero and explicit false remain visible. References use the
published Page source and canonical route policy. Select labels come from the
schema. Optional per-row HTML has only label/value slots; no recursive context
substitution. CSS declarations style the row, with css_class available for
shared CSS. Visibility checks precede all custom presentation. The same shared
renderer drives preview and static output; no storage/model migration is needed.
See the public Blocks guide for the payload and type semantics.

## Site taxonomies (render version 37)

A taxonomy (categories or tags) is a site record in the version's settings,
`settings.taxonomies: [{ id, label, archive_path, terms }]`, versioned,
branched, promoted and published with the settings. Terms have a stable `id`
(what Pages store), `label`, `slug` and optional `heading`, `intro`,
`seo_title`, `seo_description`, `blocks_before` and `blocks_after`. A
top-level `select` (one term per Page) or `multiselect` (tags) field of any
content type links to it with `taxonomy: "<id>"`; its `options` and
`option_labels` mirror the terms. Several content types can link the same
taxonomy, one field each. It is not a second content store and not a new field
type: Pages keep term ids, and renames change no Page. From render version 37
the first list whose `category_field` names a linked field generates an
archive page per term, listing the Pages of every listed content type with the
term; field lists link terms and a `terms` menu item lists them. Taxonomies,
links and terms change only through the taxonomy endpoints. Design:
[plans/taxonomies.md](plans/taxonomies.md).

## Page bodies: blocks only for new Pages

Every new Page is built with blocks inside its content type's template; editors
never name a format. Writes take the body as `blocks` or as `body_html` (HTML
without the title, stored as one `core/prose` block in the template's content
area). Whole-page HTML is closed for new Pages: `content_mode: "html"`, a new
`html_content` on a blocks Page, switching a Page to HTML, cloning an HTML Page
and restoring an HTML-mode revision onto a blocks Page are refused
(`html_mode_removed`). Existing imported HTML Pages keep rendering, stay
editable through `html_content` and can switch to blocks once (no conversion).
The template renders title, date, featured image and breadcrumbs from the
Page's own fields; `featured_image_not_rendered` warns when it cannot show the
Page's image.

A new raw HTML block (`core/html`) on a Page needs the editor's approval on the
block (`approval: { approved_by, reason }`), is refused when the site sets
`allow_html_block: false`, and in a templated Page only fits where the
template's `template_content_slot` has `allow_html_block: true`. Existing
`core/html` blocks are not re-checked. Header, footer and global blocks are not
affected.

## Main heading ownership (Core 0.2.13)

Page templates may provide one H1. Creation and Page write/Save validation reject
body H1 headings in a `blocks` tree when the effective template already supplies
one; in `body_html` an H1 repeating the title is removed and other H1s become H2
(warning `duplicate_h1`). Template overrides and inherited content-type defaults
use the same validation. Existing HTML-mode Pages bypass Page templates and may
contain one H1. Legacy duplicates are demoted to H2 at render time in both
preview and static output, preserving stored data.
The shared composition step gives a known template H1 precedence; a final HTML
pass handles duplicates introduced by custom blocks. Site chrome does not add an
automatic page.title heading. Custom brand markup should not use H1.

## Typed owner answers and pending review (Core 0.2.25)

Core 0.2.24 and earlier do not include this contract. Boolean answers distinguish true,
false and unknown; omit untouched answers and send null only for an intentional
clear. Structured arrays use an explicit stable text `item_key`. Sources and
authority apply per schema leaf; unchanged imported values are not confirmed.
`answer_sources` on Page updates/replacements accepts source_url/import_run_id,
never actor identity. Owner/reviewer values cannot be overwritten by imports or
agents. Report conflicts rather than retrying an overwrite.

Owner Extensions submit isolated proposals using the current answer revision.
Pending proposals are outside Pages, working copies and publication. Review is
an explicit, idempotent decision; acceptance and publication are separate.
Site-admin MCP tools list/read/configure/decide/revoke owner proposals and manage
bounded notification retry/recovery. Never include private review links or
identities in public content. See the shared owner-review guide for the full
API and migration contract. Private app authentication remains app-owned.

# Taxonomies: the categories and tags of a site (render version 37)

## Outcome

A news, blog or product site keeps its categories (or tags) in one place: a
**site taxonomy** whose terms have a stable id, a name, an address, and
optional heading, intro, SEO texts and own content blocks. Choice fields of
any number of content types link to it, so videos, posts and press releases
carry the same term "Sport". From render version 37 each term gets one
archive page with pagination at a chosen address (`/topics/{term}/`) that
lists every linked content type's Pages with the term, records link their
term to it, a menu item lists every term, and a new or removed address
redirects. Before, a site kept the same list in a select field's options,
`item_links` of a field list, a submenu and hand-made category Pages, per
content type, and a new category took four edits.

Taxonomies extend the category pages of a list
([category-pages.md](category-pages.md)); they are not a parallel system. The
archive pages are that list's category pages, so route planning, pagination,
sitemap, render cache and the migration URL inventory are the same code.

## Storage and model

A taxonomy is a site record in the version's settings document
(`SiteSettings.taxonomies`, `taxonomy-terms.ts`):

```json
{ "taxonomies": [
  { "id": "topics", "label": "Topics", "archive_path": "/topics/{term}/", "terms": [
    { "id": "sport", "label": "Sport", "slug": "sport", "heading": "All about sport",
      "intro": "Matches and results.", "seo_title": "Sport news", "seo_description": "…" },
    { "id": "culture", "label": "Culture", "slug": "culture" } ] } ] }
```

A content type's top-level `select` (one term per Page, categories) or
`multiselect` (several, tags) field links to it by id:

```json
{ "name": "category", "type": "select", "label": "Category", "taxonomy": "topics",
  "options": ["sport", "culture"], "option_labels": ["Sport", "Culture"] }
```

- **Taxonomy id**: `^[a-z][a-z0-9_-]{0,62}$`, chosen at creation (default from
  the label), never changed. Fields, lists and menus name it.
- **`archive_path`** starts with `/`, ends with the segment `{term}`, at most
  200 characters, and is unique across the site's taxonomies (compared
  without slashes).
- **Terms**: `id` (stable, what Pages store), `label`, `slug`, `heading`,
  `intro`, `seo_title`, `seo_description`, `blocks_before`, `blocks_after`.
  Ordered; the order is the order of field lists, category links and menus.
- **Pages store term ids** in the field, as they stored choices. Renaming a
  term, changing its slug or the archive path changes no Page; output follows.
- **Mirror.** A linked field's `options` and `option_labels` mirror the terms;
  every taxonomy change rewrites the mirror of every linked field. Validation,
  editors, visitor filters and older readers keep treating it as a choice
  field.
- **Sharing.** Several content types may link the same taxonomy; a content
  type links a given taxonomy from one field at most
  (`taxonomy_linked_in_type`). A field whose taxonomy does not exist links
  nothing and stays a plain choice field.
- **Limits** (`TAXONOMY_LIMITS`): 50 taxonomies per site, 500 terms each;
  label 120, slug 80, heading 200, intro 4000, SEO title 200, SEO description
  500 characters, term id 200. A slug is a `categorySlug`, unique in the
  taxonomy, not `page`. Term blocks: 100 kB of JSON per term (both lists),
  500 kB for all terms of all taxonomies; all taxonomies together 800 kB,
  since they share the settings document.
- **Versioning.** As settings, taxonomies are versioned, copied into
  branches, promoted, exported, imported, transferred and published with the
  site. No new collection.

Content type writes keep a field's link and rewrite its mirror: a write may
omit `taxonomy` or send it unchanged; a different or new link is refused (409
`taxonomy_managed`). A linked field cannot change type
(`taxonomy_field_type`) or be removed (`taxonomy_field_removed`) until it is
unlinked. Linking and unlinking happen only through the taxonomy endpoints,
which check and rewrite values.

## Creating and linking

- **Empty taxonomy.** `create_taxonomy { label, id?, archive_path? }`; the
  default address is `/<label slug>/{term}/`. Terms are added afterwards.
- **Convert a choice field.** `create_taxonomy { content_type, field, label?,
  archive_path?, dry_run? }`: every choice becomes a term whose id is the
  stored value (label from `option_labels`, slug from the label, made
  unique), so no Page changes, and the field is linked. Default address
  `/<type's route base>/<field>/{term}/`. Values Pages hold (saved or in a
  working copy) that are no choice are reported as `unmatched_values`; they
  get no term. Nothing converts automatically.
- **Link another field.** `link_taxonomy_field` maps each value the field has
  (its choices and what its Pages store) to a term: by id, else by label,
  else by slug (label and slug compared case-insensitively). Pages, saved and
  working copies, storing a value matched by label or slug are rewritten to
  the term id. Unmatched values are reported, or added as terms (the value as
  id) with `add_missing_terms: true`. `dry_run` returns `matches`,
  `unmatched_values` and `rewritten_pages` without changing anything.
- **Unlink.** The field becomes a plain choice field with the terms as its
  choices; Pages keep their values. Refused (409 `taxonomy_archive_host`)
  while the list Page that makes the taxonomy's archive pages does so through
  this field.
- **Delete a taxonomy.** Refused while fields link it (409 `taxonomy_linked`)
  or a menu has a `terms` item for it (409 `taxonomy_in_menu`).

## A field that references terms

No new field type: a choice field with `taxonomy`. New terms get an id from
their label (`sport`, `sport-2`); converted choices keep their stored value as
id (`Sport`), so a conversion rewrites no Page.

`core/field_list` (render version 37) shows a term's label and links it to its
archive page, whichever content type the Page has; an explicit `item_links`
row still wins. Multiselect values show in term order. A taxonomy without
archive pages is shown unlinked. Before render version 37 the field renders as
before (label from `option_labels`, no link).

A binding of a linked field shown as text, `{{item.category}}` or
`{{page.category}}` in a heading, text or button (render version 37), shows
the term's label; tags show their labels in term order, separated by commas.
Conditions (`show_if`) and structured bindings still compare and pass the
stored ids. Before render version 37 a binding shows the stored id.

A route template using a linked field (`/news/{category}/{slug}`) still uses
the stored id.

## Archive route planning

The archive pages of taxonomy T are the category pages of the **first list
whose `category_field` names a field of its `content_type` that links T**
(route planning order: published or unlisted Pages, then their template and
global blocks; `taxonomyArchiveHosts` in the portal plans the same). The list
may show several content types (`content_types`, below): each listed type
that links T contributes its own linked field, so a shared taxonomy's archive
shows the items of every listed type that have the term. For that list:

- every term is a category, in term order, also terms no Page has yet: a new
  category has a page at once. Its list shows the list's own empty-state
  message (`empty_state`), else "Nothing here yet." in the page's language
  (`<p class="tr-list-empty-term">`);
- addresses are `archive_path` with the slug (`/topics/sport/`,
  `/topics/sport/page/2/`), not `<list>/<segment>/<slug>/`; `category_path`
  is not used;
- counts, numbered pages, `{{category.*}}`, the term's blocks and intro, and
  breadcrumbs follow the merged items;
- a later list over T links to these pages and plans none;
- a Page, archive page or facet with the same address wins; the term gets no
  page and the list Page records `category_page_address_taken`
  (non-blocking), as for any category page.

Every route of a render version 37 site with a taxonomy carries
`taxonomy_archives` (the ids of the taxonomies that got archive pages). Field
lists and menus link only to those, so a taxonomy without a hosting list never
produces a broken link. The value is part of the route props, so the render
cache re-renders when it changes.

The migration URL inventory plans the same routes (`findCategoryListing` with
the site's taxonomies), so old category addresses that the archive pages
cover count as generated.

## Lists over several content types

`core/page_list` and `core/repeater` (`source_type: "pages"`) get
`content_types` (render version 37, `MULTI_TYPE_LIST_RENDER_VERSION`): further
content type ids, merged with `content_type`, each once. Their Pages are
merged, sorted and paginated as one list, on term archives and anywhere else,
including the pagination of composed lists.

- **Sort.** `sort_by`/`sort_order` when set; otherwise the types' shared
  default sort when all listed types sort by the same field and direction,
  else `date_published` descending.
- **Items** show the fields they share (title, address, dates, excerpt,
  image). Each item also has `{{item.content_type_label}}`: its content type's
  singular label (the id when there is none). A `core/post_card` item shows
  it at the start of its meta row (`<span class="block-postcard-type">`),
  unless the list sets `show_content_type: false` (**Show each item's content
  type**). Lists of one content type are unchanged.
- **Live lists** are off for a list over several types; it renders what the
  publication planned.
- `category_field` names a field of the first type (`content_type`); with a
  taxonomy, every listed type's own linked field counts.

## Term metadata on the archive page

On a term's archive page the list Page renders with:

- `page.title` = the term's heading, else its label (a `template/page_title`
  or `{{page.title}}` heading shows it);
- `<title>` = the term's SEO title, else `{{category.*}}` tokens of the list
  Page's SEO title, else `<list title>: <label>`;
- meta description = the term's SEO description, else the intro's first
  paragraph, else as for category pages;
- on the first page only, the term's intro, escaped, as the paragraphs of a
  Text block (`core/prose`) in `<div class="tr-list-category-intro">`, and
  the term's own blocks (below). The page then reads: the heading (from the
  list Page), the intro, `blocks_before`, the category links, the list,
  `blocks_after`. The intro and blocks sit where the list sits, as siblings
  in its container, so the container's block spacing separates them;
- bindings `{{category.heading}}`, `{{category.intro}}` and
  `{{category.description}}` besides `label`, `slug`, `value`, `count`, `page`.

## A term's own blocks

Heading, intro and SEO texts vary per term; the archive layout is the list
Page's and stays shared. A term may also carry its own content blocks:

```json
{ "id": "sport", "label": "Sport", "slug": "sport",
  "blocks_before": [{ "id": "blk_1", "type": "core/prose", "data": { "html": "<p>…</p>" } }],
  "blocks_after": [] }
```

- **Names.** `blocks_before` and `blocks_after`: placement relative to the
  list, in the codebase's snake_case, next to the term's other archive fields.
  A single `blocks` with a slot marker was rejected: a term has no layout of
  its own, so two plain lists say all there is.
- **Shape and checks.** The same as a Page's `blocks`: `blockTreeError`,
  select values among their options (`invalidSelectValues`, a value the stored
  blocks hold stays), ids assigned with `ensureBlockIds`. Limits as above.
  Empty lists are not stored.
- **Placement.** On a term's archive page the renderer puts the intro and
  `blocks_before` just before and `blocks_after` just after the block that makes the archive
  (`RenderContext.category.block_id`), in the same container, wherever the
  list sits (page, template, global block). They render with the page's
  context, so `{{category.*}}` binds, and with a context whose term has no
  blocks, so nothing inserts them twice.
- **First page only.** They show on `/topics/sport/`, not on
  `/topics/sport/page/2/`: they are the category's landing content, and
  repeating them on every numbered page would duplicate it. The intro
  follows the same rule. `categoryCurrent` carries both only on page 1, so a
  change re-renders only that page.
- **Publication.** The projection carries them as a Page's blocks, so unknown
  block types stop the publication and media they use is selected by the same
  reference scan. The content export check validates them as trees and checks
  their global block references; the internal link check reads them from the
  term's archive address (`term:<taxonomy>.<term id>`, live from render
  version 37); embeds are collected. The build collects their block assets
  with the body's (`categoryTermBlocks`). Changes are settings changes: the
  site is marked dirty and the route fingerprint changes because the blocks
  are in the route's props. Pagefind indexes the rendered page.
- **Preview.** The site preview serves term archive pages (and their
  numbered pages) as the build plans them: the hosting list Page, rendered as
  the term's page.
- **Surfaces.** REST and MCP create/update accept them (a list replaces the
  whole list; `null` or `[]` clears it); `read_taxonomy` returns them,
  `list_taxonomies` leaves them out. In the portal, a term's page content
  opens the block editor's library, structure and inspector for **Content
  above the list** and **Content below the list**.

## Menu block

A site menu item `{ "type": "terms", "taxonomy": "topics" }` lists every term
linked to its archive page, in term order. Without a label the terms sit in
place (for example as the submenu of a News page item); with one they form a
submenu under a heading. Below render version 37, for an unknown taxonomy or
one without archive pages, the item is left out with a menu warning. It
renders through `core/navigation_links` with `source: "menu"`; no new block
type.

## Search engines

From render version 37 (`ARCHIVE_PAGE_SEO_RENDER_VERSION`, `archive-seo.ts`);
render version 36 and earlier are unchanged.

- **Canonical.** A term archive is always its own canonical address; it does
  not inherit the list Page's `canonical_url`.
- **Empty terms.** A term no published Page has renders its archive page
  with `noindex`, and it is left out of the sitemap, until it has Pages.
- **Numbered pages.** Every numbered archive page (`/page/N/` from 2: term
  archives, other category pages and ordinary paginated lists) gets the title
  `<title> – Page N`, with "Page" in the page's language (the site's SEO
  suffix follows), and no meta description. Page 1 alone carries the
  description, so search engines see no duplicates.
- **First-page content.** The intro and own blocks show on page 1 only.
- **Redirects** on rename, re-address and delete (below).
- **Breadcrumbs**: the list Page's trail, then the term as current item.

## Redirects

When a term's slug or the `archive_path` changes, the server writes, like a
Page's automatic redirect, one set of rules for the term's archive address,
whichever content types use it:

- `301 <old archive>` → `<new archive>` and
  `<old archive>/page/*` → `<new archive>/page/:splat`, `auto_generated`;
- automatic rules that pointed at the old address are updated (no chains);
- an automatic rule from an address a term now takes is removed;
- a rule someone wrote for the old address is kept; a rule that would hide a
  live Page is skipped and reported.

Deleting a term writes `301 <archive>` and `<archive>/page/*` to the hosting
list Page's address, or, without one, to the archive root (`archive_path`
without `{term}`) when a published Page has that address; otherwise nothing,
reported as skipped. The result lists every rule in `redirects`.

Records follow automatically because they store the term id.

## Render-version gating

All new output requires render version 37 (`TAXONOMY_RENDER_VERSION`) and a
taxonomy that a list, a field list or a menu uses. Sites without a taxonomy,
and sites below 37, render byte for byte as before; the publication test
`scripts/taxonomy-publication.test.mjs` checks both, and an unused taxonomy
changes no byte either.

## Permissions

Reading needs `read`, every change `write` (editor), as for content types and
settings, in the REST API, MCP and portal.

## Surfaces

REST paths are under `/api/v1/sites/{site}/` (API key) and the same under the
portal's `/api/sites/{site}/`.

| Capability | REST | MCP | Portal |
| --- | --- | --- | --- |
| List | `GET taxonomies?content_type=` | `list_taxonomies` | Categories and tags |
| Create or convert | `POST taxonomies` | `create_taxonomy` | Categories and tags; content type editor (convert) |
| Read | `GET taxonomies/{id}` | `read_taxonomy` | Categories and tags |
| Rename, archive path | `PATCH taxonomies/{id}` | `configure_taxonomy` | Archive address |
| Delete | `DELETE taxonomies/{id}` | `remove_taxonomy` | Delete |
| Link a field | `PUT taxonomies/{id}/fields/{type}/{field}` | `link_taxonomy_field` | Content type editor |
| Unlink a field | `DELETE taxonomies/{id}/fields/{type}/{field}` | `unlink_taxonomy_field` | Linked fields › Unlink |
| Add a term | `POST taxonomies/{id}/terms` | `create_taxonomy_term` | Add |
| Rename, slug, texts, blocks | `PATCH taxonomies/{id}/terms/{term}` | `update_taxonomy_term` | Edit, Page content |
| Delete unused term | `DELETE taxonomies/{id}/terms/{term}` | `delete_taxonomy_term` | Delete |
| Order | `PUT taxonomies/{id}/order` | `reorder_taxonomy_terms` | ↑ ↓ |
| Menu item | menus API, item type `terms` | `update_menu`, `add_menu_item` | Menu editor › Categories |

Deleting a term that saved Pages or working copies of any linked content type
use is refused (409 `term_in_use`, listing them). The message follows the
linked fields: for tags (multiselect) "Remove the tag from them first", for
categories (select) "Give them another category first", and both when the
taxonomy is linked from both kinds.

## Out of scope

- Hierarchical terms (parent terms).
- Term archive pages without a hosting list (a default layout).
- Taxonomy-aware visitor filters on other lists (they still show the stored
  id as the choice label unless the id is readable).

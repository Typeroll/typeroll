# Taxonomies: categories and tags of a content type (render version 37)

## Outcome

A news, blog or product site keeps its categories (or tags) in one place per
content type: each term has a stable id, a name, an address, and optional
heading, intro and SEO texts. From render version 37 each term gets an
archive page with pagination at a chosen address (`/news/{term}/`), articles
link their term to it, a menu item lists every term, and a new address
redirects the old one. Before, a site kept the same list in a select field's
options, `item_links` of a field list, a submenu and hand-made category
Pages, and a new category took four edits.

Taxonomies extend the category pages of a list
([category-pages.md](category-pages.md)); they are not a parallel system. The
archive pages are that list's category pages, so route planning, pagination,
sitemap, canonical policy, render cache and the migration URL inventory are
the same code.

## Storage and model

A taxonomy lives on a top-level `select` (categories, one per Page) or
`multiselect` (tags) field of a content type:

```json
{ "name": "category", "type": "select", "label": "Category",
  "options": ["sport", "culture"], "option_labels": ["Sport", "Culture"],
  "taxonomy": { "archive_path": "/news/{term}/", "terms": [
    { "id": "sport", "label": "Sport", "slug": "sport", "heading": "All about sport",
      "intro": "Matches and results.", "seo_title": "Sport news", "seo_description": "…" },
    { "id": "culture", "label": "Culture", "slug": "culture" } ] } }
```

- Pages store term **ids** in the field, as they stored choices. Renaming a
  term, changing its slug or the archive path changes no Page; output follows.
- `options` and `option_labels` mirror the terms; the server rewrites them on
  every save. Validation, editors, filters and older readers keep treating
  the field as a choice field.
- Terms are ordered; the order is the order of field lists, category links
  and menus.
- Limits: 500 terms; label 120, slug 80, heading 200, intro 4000, SEO title
  200, SEO description 500 characters. A slug is a `categorySlug`, unique in
  the taxonomy, not `page`. `archive_path` starts with `/` and ends with the
  segment `{term}`.
- Storage is the content type document: it is versioned with the site
  version, copied into branches, exported, imported and transferred with the
  site like every definition. No new collection.

Content type writes keep a field's stored taxonomy: a write may omit it or
send it unchanged; a different taxonomy is refused (409 `taxonomy_managed`),
so renames always go through the term endpoints that write redirects. A
taxonomy field cannot change type or be removed until its taxonomy is
removed. A write may add a taxonomy to a field without one only if every
existing choice is a term.

## A field that references terms

No new field type: a choice field with `taxonomy`. Term ids are what Pages
store. New terms get an id from their label (`sport`, `sport-2`); converted
choices keep their stored value as id (`Sport`), so a conversion rewrites no
Page.

`core/field_list` (render version 37) shows a term's label and links it to its
archive page; an explicit `item_links` row still wins. Multiselect values show
in term order. Before render version 37 the field renders as before (label
from `option_labels`, no link).

A route template using a taxonomy field (`/news/{category}/{slug}`) still uses
the stored id, as before.

## Archive route planning

The archive pages of a taxonomy are the category pages of the **first list of
the content type's Pages whose `category_field` names the field** (route
planning order: Pages, then their template and global blocks). For such a
list:

- every term is a category, in term order, also terms no Page has yet (their
  page shows an empty list): a new category has a page at once;
- addresses are `archive_path` with the slug (`/news/sport/`,
  `/news/sport/page/2/`), not `<list>/<segment>/<slug>/`;
- a later list over the same taxonomy links to these pages and plans none;
- a Page, archive page or facet with the same address wins; the term gets no
  page and the list Page records `category_page_address_taken` (non-blocking),
  as for any category page.

Every route of a render version 37 site with a taxonomy carries
`taxonomy_archives` (the `type.field` keys that got archive pages). Field
lists and menus link only to those, so a taxonomy without a hosting list
never produces a broken link. The value is part of the route props, so the
render cache re-renders when it changes; term changes are content type
changes, on which every route already depends.

The migration URL inventory plans the same routes (`findCategoryListing` with
the content types' taxonomies), so old category addresses that the archive
pages cover count as generated.

## Term metadata on the archive page

On a term's archive page the list Page renders with:

- `page.title` = the term's heading, else its label (a `template/page_title`
  or `{{page.title}}` heading shows it);
- `<title>` = the term's SEO title, else `{{category.*}}` tokens of the list
  Page's SEO title, else `<list title>: <label>`;
- meta description = the term's SEO description, else the intro's first
  paragraph, else as for category pages;
- the term's intro, escaped, as paragraphs in `<div class="tr-list-category-intro">`
  after the category links;
- on the first page only, the term's own blocks (below);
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
  blocks hold stays), ids assigned with `ensureBlockIds`. Limits: 100 kB of
  JSON per term (both lists), 500 kB per taxonomy, since the content type is
  one document. Empty lists are not stored.
- **Placement.** On a term's archive page the renderer puts `blocks_before`
  just before and `blocks_after` just after the block that makes the archive
  (`RenderContext.category.block_id`), in the same container, wherever the
  list sits (page, template, global block). They render with the page's
  context, so `{{category.*}}` binds, and with a context whose term has no
  blocks, so nothing inserts them twice.
- **First page only.** They show on `/news/sport/`, not on
  `/news/sport/page/2/`: they are the category's landing content, and
  repeating them on every numbered page would duplicate it. `categoryCurrent`
  carries them only on page 1, so a change re-renders only that page. The
  intro stays on every numbered page as before: it is short and also the
  meta description's fallback.
- **Publication.** The projection (`projectPublicationSchema` with the block
  definitions) carries them as a Page's blocks, so unknown block types stop the
  publication and media they use is selected by the same reference scan. The
  content export check validates them as trees and checks their global block
  references; the internal link check reads them from the term's archive
  address (`term:<type>.<field>.<id>`, live from render version 37); embeds
  are collected. The build collects their block assets with the body's
  (`categoryTermBlocks`). Changes are content type changes: the site is marked
  dirty and the route fingerprint changes because the blocks are in the
  route's props. Pagefind indexes the rendered page, so their text is found.
- **Preview.** The site preview serves term archive pages (and their
  numbered pages) as the build plans them: the first published list Page over
  the field, rendered as the term's page.
- **Surfaces.** REST and MCP create/update accept them (a list replaces the
  whole list; `null` or `[]` clears it); `read_taxonomy` returns them,
  `list_taxonomies` leaves them out. In the portal, **Page content** on a term
  opens the block editor's library, structure and inspector
  (`BlockTypeCompositionEditor` without bindings) for **Content above the
  list** and **Content below the list**.

## Menu block

A site menu item `{ "type": "terms", "content_type": "news", "field": "category" }`
lists every term linked to its archive page, in term order. Without a label
the terms sit in place (for example as the submenu of a News page item); with
one they form a submenu under a heading. Below render version 37, for an
unknown taxonomy or one without archive pages, the item is left out with a
menu warning. It renders through `core/navigation_links` with
`source: "menu"`; no new block type.

## Redirects on rename and re-address

Renaming a term keeps its slug unless the slug is changed explicitly (the
portal offers it while the slug still matches the name). When a slug or the
archive path changes, the server writes, like a Page's automatic redirect:

- `301 <old archive>` → `<new archive>` and
  `<old archive>/page/*` → `<new archive>/page/:splat`, `auto_generated`;
- automatic rules that pointed at the old address are updated (no chains);
- an automatic rule from an address a term now takes is removed;
- a rule someone wrote for the old address is kept; a rule that would hide a
  live Page is skipped and reported.

Articles follow automatically because they store the term id.

## Migration from a select field

Nothing converts automatically. `configure_taxonomy` (portal: "Manage these
choices as categories…") converts one choice field explicitly: each option
becomes a term whose id is the stored value, label from `option_labels`,
slug from the label, made unique. `dry_run` returns the terms with usage
counts and `unmatched_values` (values Pages have that are no choice; they get
no term). Removing a taxonomy turns the field back into its choices; no Page
value changes either way.

## Render-version gating

All new output requires render version 37 (`TAXONOMY_RENDER_VERSION`) and a
field with a taxonomy that a list, a field list or a menu uses. Sites without
a taxonomy, and sites below 37, render byte for byte as before; the
publication test `scripts/taxonomy-publication.test.mjs` checks both, and an
unused taxonomy changes no byte either.

## Permissions

Terms are content type definitions: reading needs `read`, every change
`write` (editor), as for content types, in the REST API, MCP and portal.

## Surfaces

| Capability | REST (`/api/v1/sites/{site}/…`) | MCP | Portal |
| --- | --- | --- | --- |
| List | `GET taxonomies?content_type=` | `list_taxonomies` | Content type editor |
| Read | `GET content-types/{type}/taxonomies/{field}` | `read_taxonomy` | Content type editor |
| Convert / archive path | `PUT …/taxonomies/{field}` | `configure_taxonomy` | "Manage these choices as categories…", Archive address |
| Back to choices | `DELETE …/taxonomies/{field}` | `remove_taxonomy` | "Stop managing as categories" |
| Add | `POST …/taxonomies/{field}/terms` | `create_taxonomy_term` | Add |
| Rename, slug, texts | `PATCH …/terms/{term}` | `update_taxonomy_term` | Edit |
| Own blocks | `PATCH …/terms/{term}` (`blocks_before`, `blocks_after`) | `update_taxonomy_term` | Page content |
| Delete unused | `DELETE …/terms/{term}` | `delete_taxonomy_term` | Delete |
| Order | `PUT …/taxonomies/{field}/order` | `reorder_taxonomy_terms` | ↑ ↓ |
| Menu item | menus API, item type `terms` | `update_menu`, `add_menu_item` | Menu editor › Categories |

Deleting a term that saved Pages or working copies use is refused (409
`term_in_use`, listing them): give them another term first.

## Out of scope

- Hierarchical terms (parent terms), and terms shared between content types.
- Term archive pages without a hosting list (a default layout).
- Redirecting a deleted term's archive address.
- Taxonomy-aware visitor filters on other lists (they still show the stored
  id as the choice label unless the id is readable).

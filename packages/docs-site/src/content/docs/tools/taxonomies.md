---
title: Taxonomy Tools
description: Manage the site's categories and tags, shared by the choice fields of any content types, with archive pages, automatic links, a menu item and redirects.
---

These tools wrap `/api/v1/sites/{siteId}/taxonomies`. The same API key works
over REST; see
[calling the same operations over REST](../overview/#calling-the-same-operations-over-rest).
For a step-by-step setup, read [Categories and tags](../../guides/categories-and-tags/).

A taxonomy keeps the categories or tags of a site once. Choice fields of any
number of content types link to it, so news, videos and press releases share
the same terms and the same archive pages. Taxonomies are stored with the
site's settings: changes are saved at once, without a working copy, and reach
the live site with the next publication. They belong to a version, so every
call accepts `version` (`?version=` over REST), and they are copied into
branches, promoted and published with the settings. Reading needs read access;
every change needs write access (editor).

## The model

A taxonomy is a site record:

```json
{
  "id": "topics",
  "label": "Topics",
  "archive_path": "/topics/{term}/",
  "terms": [
    {
      "id": "sport",
      "label": "Sport",
      "slug": "sport",
      "heading": "All about sport",
      "intro": "Matches and results.",
      "seo_title": "Sport news",
      "seo_description": "Matches, results and interviews.",
      "blocks_before": [
        {
          "id": "blk_sport_hero",
          "type": "core/prose",
          "data": { "html": "<p>This week's fixtures …</p>" }
        }
      ]
    },
    { "id": "culture", "label": "Culture", "slug": "culture" }
  ]
}
```

- `id`: lowercase letters, digits, `-` and `_`, starting with a letter, at
  most 63 characters. Chosen at creation (default from the label) and never
  changed; fields, lists and menus name it.
- `label`: the name in the portal and menus, at most 120 characters.
- `archive_path`: the address of a term's archive page, starting with `/` and
  ending with the segment `{term}`, at most 200 characters, unique among the
  site's taxonomies.

A content type's top-level `select` field (categories, one per Page) or
`multiselect` field (tags) links to it by id:

```json
{
  "name": "category",
  "type": "select",
  "label": "Category",
  "taxonomy": "topics",
  "options": ["sport", "culture"],
  "option_labels": ["Sport", "Culture"]
}
```

| Term property     | Limit            | Meaning                                                                           |
| ----------------- | ---------------- | --------------------------------------------------------------------------------- |
| `id`              | 200 characters   | Stable; Pages store it in linked fields. It never changes.                        |
| `label`           | 120 characters   | The name in links, menus and field lists.                                         |
| `slug`            | 80 characters    | The address segment: lowercase letters, digits and hyphens, unique, not `page`.   |
| `heading`         | 200 characters   | The archive page's main heading. Empty: the label.                                |
| `intro`           | 4,000 characters | Text above the list on the archive's first page; a blank line starts a paragraph. |
| `seo_title`       | 200 characters   | The archive page's title. Empty: `<list title>: <label>`.                         |
| `seo_description` | 500 characters   | The archive page's meta description. Empty: the intro's first paragraph.          |
| `blocks_before`   | see below        | Blocks shown on the archive's first page just above the list.                     |
| `blocks_after`    | see below        | Blocks shown on the archive's first page just below the list.                     |

- Pages store term **ids**, as they store choices. A new label, slug or
  `archive_path` changes no Page.
- A linked field's `options` and `option_labels` mirror the terms; the server
  rewrites them on every taxonomy change, so validation, editors and filters
  keep treating the field as a choice field.
- Several content types can link the same taxonomy. A content type links a
  given taxonomy from one field (409 `taxonomy_linked_in_type`).
- Terms are ordered. Field lists, category links and menus follow the order.
- At most 50 taxonomies per site and 500 terms per taxonomy.
- A new term's id comes from its label (`sport`, `sport-2`). A converted
  choice keeps its stored value as id (`Sport`).
- `blocks_before` and `blocks_after` are block trees with the shape and the
  checks of a Page's `blocks`: block types must exist, select values must be
  among their options (400 `invalid_field_value`), and a block without an id
  gets one. A term's two lists hold at most 100 kB of JSON together, the
  blocks of all terms of the site at most 500 kB, and all taxonomies together
  at most 800 kB. An empty list is not stored.

Content type writes (`update_content_type`, `PATCH /content-types/{name}`) keep
a field's link: send the field without `taxonomy`, or unchanged. Adding or
changing a link there is refused with 409 `taxonomy_managed`. A linked field
cannot change type (409 `taxonomy_field_type`) or be removed (409
`taxonomy_field_removed`) until it is unlinked.

## Rendering (render version 37)

All output needs render version 37 and a list, field list or menu that uses the
taxonomy. Below 37, and for a taxonomy nothing uses, the site renders byte for
byte as before.

**Archive pages.** The first list (`core/page_list`, or `core/repeater` with
`source_type: "pages"`) whose `category_field` names a field of its
`content_type` that links the taxonomy makes the archive pages. Lists are
found in the order published Pages, their Page template, then the global
blocks they show. If the list also shows other content types
(`content_types`), each of them that links the taxonomy adds its Pages with
the term through its own linked field, merged and sorted with the rest. For
that list:

- every term is a category, in term order, also terms no Page has yet (their
  page shows an empty list);
- a term's page is at `archive_path` with its slug (`/topics/sport/`), and
  with `paginate` also `/topics/sport/page/2/` and on; `category_path` is not
  used;
- counts, numbered pages and breadcrumbs follow the merged Pages;
- a later list over the same taxonomy links to these pages and makes none;
- a Page, another archive page or a facet page with the same address wins: the
  term gets no page and the publication warns `category_page_address_taken`
  with the address, the list Page and the Page that has it. The warning does
  not stop publishing.

On a term's archive page the list Page renders with:

- `page.title` = the term's heading, else its label, so a `template/page_title`
  or a `{{page.title}}` heading shows it;
- `<title>` = the term's `seo_title`, else the list Page's SEO title with its
  `{{category.*}}` bindings, else `<list title>: <label>`; on numbered pages
  followed by ` – Page N`;
- meta description = the term's `seo_description`, else the intro's first
  paragraph, else as for other category pages; numbered pages have none;
- canonical = the archive page's own address, never the list Page's
  `canonical_url`;
- `noindex`, and no sitemap entry, while no published Page has the term;
- the bindings `{{category.heading}}`, `{{category.intro}}` and
  `{{category.description}}` (the meta description), besides `label`, `slug`,
  `value` (the term id), `count` and `page`;
- on the archive's **first page only**, the intro, escaped, as the paragraphs
  of a Text block in `<div class="tr-list-category-intro">`, then the term's
  `blocks_before`, just above the list block that makes the archive (and its
  category links), and its `blocks_after` just below it, in the same
  container as the list. The
  blocks render as a Page's blocks do, with styles, parts, media, links and
  the `{{category.*}}` bindings. Numbered pages, the list page itself and
  other terms' pages do not show them. The rest of the page is the list Page's
  layout, the same for every term.

A term's blocks are part of what a publication checks and ships: their media
is published, their internal links are checked from the term's archive address
(reported from `term:<taxonomy id>.<term id>`), their embeds are checked, and a
block type that does not exist stops the publication as in a Page. Changing
them re-renders the term's first archive page only.

**Field lists.** `core/field_list` shows a term's label and links it to its
archive page, on a Page of any linked content type. A row's `item_links` entry
for the value still wins. Tags show in term order. A taxonomy without archive
pages is shown unlinked.

**Menus.** A menu item `{ "type": "terms", "taxonomy": "topics" }` lists every
term, linked to its archive page, in term order. Without `label` the terms sit
in place (for example as the submenu of a News page item); with one they form a
submenu under it. The item cannot hold items of its own. Below render version
37, for an unknown taxonomy or one without archive pages, the item is left out
with a menu warning. See [Menus](../menus/).

Route templates that use a linked field (`/news/{category}/{slug}`) still use
the stored term id.

## Redirects

When a term's slug or the `archive_path` changes, the server writes, as for a
Page's new address, one set of rules per term, whichever content types use it:

- `301 <old archive>` → `<new archive>` and
  `<old archive>/page/*` → `<new archive>/page/:splat`, marked `auto_generated`;
- automatic rules that pointed at the old address are pointed at the new one,
  so renames never chain;
- an automatic rule from an address a term now takes is removed, so it does
  not hide the archive page;
- a rule someone wrote for the old address is kept (`action: "kept"`), and a
  rule that would hide a live Page is skipped (`action: "skipped"`, with a
  `reason`).

Deleting a term writes `301 <archive>` and `<archive>/page/*` to the address
of the list Page that makes the archive pages, or, when there is none, to the
archive root (`archive_path` without `{term}`, such as `/topics`) if a
published Page has that address. Otherwise nothing is written and the result
says why (`action: "skipped"`).

The response lists them in `redirects: [{ from_path, to_path, action, reason? }]`
with `action` `created`, `updated`, `kept` or `skipped`. Renaming a label alone
writes none. See [Redirects](../redirects/).

## `list_taxonomies`

Lists every taxonomy of the site, or those a `content_type` links, with `id`,
`label`, `archive_path`, `fields` (the linked fields:
`[{ content_type, field, multiple }]`, `multiple` true for tags) and `terms` in
order. Each term has `usage`: the number of Pages of every linked content type
that have it, saved or in an unsaved working copy. The terms' `blocks_before`
and `blocks_after` are left out to keep the list small; `read_taxonomy` returns
them.

## `read_taxonomy`

Reads one taxonomy by `taxonomy` (its id), in the same shape, with each term's
`blocks_before` and `blocks_after`. An unknown id answers 404
`taxonomy_not_found`.

## `create_taxonomy`

Creates a taxonomy, empty or converted from a choice field.

- **Empty**: `label`, and optionally `id` and `archive_path` (default
  `/<label as slug>/{term}/`). Add terms with `create_taxonomy_term`.
- **Converted**: `content_type` and `field`, and optionally `label` (default
  the field's label), `id`, `archive_path` (default
  `/<type's route base>/<field>/{term}/`, such as `/news/category/{term}/`) and
  `dry_run`. Converting is explicit and lossless: every choice becomes a term
  whose id is the stored value, its label from `option_labels` and its slug
  from the label, made unique, so no Page changes. The field is then linked.
  `unmatched_values: [{ value, pages }]` lists values Pages have (saved or in a
  working copy) that are no choice: they get no term. Give those Pages a term
  afterwards. With `dry_run: true` nothing is saved. Always dry-run a
  conversion first.

Returns `{ taxonomy, dry_run, converted_from?, unmatched_values }`, 201 when it
was created. A taken id answers 409 `taxonomy_exists`, an archive path another
taxonomy has 409 `archive_path_taken`, a 51st taxonomy 409 `taxonomy_limit`, a
field that already links a taxonomy 409 `field_linked`, a field that is not
`select` or `multiselect` 400 `not_a_choice_field`.

```
create_taxonomy label="Topics" archive_path="/topics/{term}/"
create_taxonomy content_type="news" field="category" label="Topics" dry_run=true
```

## `configure_taxonomy`

Renames a taxonomy (`label`) or changes its `archive_path`. Parameters:
`taxonomy`, `label`, `archive_path`, `dry_run`. A new `archive_path` writes the
[redirects](#redirects) for every term. The id never changes. Returns
`{ taxonomy, dry_run, redirects }`.

## `remove_taxonomy`

Deletes a taxonomy. Refused while fields link it (409 `taxonomy_linked`, with
`details.fields`: unlink them first; their choices and every Page's value
stay) or a menu has a `terms` item for it (409 `taxonomy_in_menu`, with
`details.menus`).

## `link_taxonomy_field`

Links a content type's choice field to an existing taxonomy. Parameters:
`taxonomy`, `content_type`, `field`, `dry_run`, `add_missing_terms`.

- Each value the field has, its choices and what its Pages store, maps to a
  term: by id, else by label, else by slug (label and slug ignore case).
- Pages storing a value matched by label or slug, saved Pages and working
  copies, are rewritten to the term id.
- Values that match no term are listed in `unmatched_values`; Pages keep them,
  but they get no archive page. With `add_missing_terms: true` each becomes a
  term with the value as id.
- The field's choices then mirror the terms.
- With `dry_run: true` nothing changes; the result shows what would.

Returns `{ taxonomy, field, dry_run, matches: [{ value, term_id, by, pages }],
unmatched_values, added_terms, rewritten_pages }`, where `by` is `id`,
`label`, `slug` or `added`. A field linked already answers 409 `field_linked`;
a content type that links the taxonomy from another field 409
`taxonomy_linked_in_type`.

```
link_taxonomy_field taxonomy="topics" content_type="videos" field="topic" dry_run=true
```

## `unlink_taxonomy_field`

Unlinks a field: it becomes a plain choice field with the terms as its choices,
and every Page keeps its value. Its Pages leave the archive pages, term links
and counts at the next publication. Refused with 409 `taxonomy_archive_host`
(with `details.page_id` and `details.path`) while the list Page that makes the
taxonomy's archive pages does so through this field: change that list first,
for example to another content type's linked field. A field not linked to the
taxonomy answers 409 `field_not_linked`.

## `create_taxonomy_term`

Adds a term. Parameters: `taxonomy`, `label`, and optionally `slug`, `id`,
`position` (0-based; default last), `heading`, `intro`, `seo_title`,
`seo_description`, `blocks_before` and `blocks_after`. The id and slug follow
the label unless given. Answers 201 with `{ term, taxonomy }`. A label another
term has answers 409 `term_exists`; a slug another term has 409
`term_slug_taken`; a taken id 409 `term_id_taken`.

```
create_taxonomy_term taxonomy="topics" label="Local news"
  heading="News from the region" intro="Our towns, every day."
```

## `update_taxonomy_term`

Changes a term by `term_id`: `label`, `slug`, `heading`, `intro`, `seo_title`,
`seo_description`, `blocks_before`, `blocks_after`. `null` or `""` clears an
optional text; `null` or `[]` clears a block list. A block list replaces the
whole list, so read the term first to keep blocks you do not change. The id
never changes. A new `slug` writes the [redirects](#redirects); a new label
alone keeps the address. Returns `{ term, taxonomy, redirects }`. Conflicts
answer 409 `term_exists` or `term_slug_taken`, an invalid value 400
`invalid_taxonomy`, a block list that is no block tree 400 `invalid_blocks`, a
select value outside its options 400 `invalid_field_value` (with
`details.invalid_fields`).

```
update_taxonomy_term taxonomy="topics" term_id="sport"
  blocks_after=[{type:"core/prose", data:{html:"<p>Send us your match report.</p>"}}]
```

## `delete_taxonomy_term`

Deletes a term no Page uses. A term that saved Pages or working copies of any
linked content type have is refused with 409 `term_in_use` and
`details: { pages: [{ page_id, title, content_type, status, working_copy? }], total }`:
remove the tag from those Pages, or give them another category, first. Returns `{ deleted, taxonomy, redirects }`
with the [redirects](#redirects) from its archive address.

## `reorder_taxonomy_terms`

Puts the terms in the order of `term_ids`, which lists every term id once
(otherwise 400 `invalid_order`). Field lists, menus and category links follow.

## Over REST

All routes start with `/api/v1/sites/{siteId}`. The portal's own API serves the
same paths under `/api/sites/{siteId}` for signed-in members.

| Call                                                           | Tool                     |
| -------------------------------------------------------------- | ------------------------ |
| `GET /taxonomies?content_type=`                                | `list_taxonomies`        |
| `POST /taxonomies`                                             | `create_taxonomy`        |
| `GET /taxonomies/{taxonomyId}`                                 | `read_taxonomy`          |
| `PATCH /taxonomies/{taxonomyId}`                               | `configure_taxonomy`     |
| `DELETE /taxonomies/{taxonomyId}`                              | `remove_taxonomy`        |
| `PUT /taxonomies/{taxonomyId}/fields/{contentType}/{field}`    | `link_taxonomy_field`    |
| `DELETE /taxonomies/{taxonomyId}/fields/{contentType}/{field}` | `unlink_taxonomy_field`  |
| `POST /taxonomies/{taxonomyId}/terms`                          | `create_taxonomy_term`   |
| `PATCH /taxonomies/{taxonomyId}/terms/{termId}`                | `update_taxonomy_term`   |
| `DELETE /taxonomies/{taxonomyId}/terms/{termId}`               | `delete_taxonomy_term`   |
| `PUT /taxonomies/{taxonomyId}/order`                           | `reorder_taxonomy_terms` |

Errors carry `error`, `code` and, where noted, `details`. Codes:
`taxonomy_not_found`, `content_type_not_found`, `field_not_found` and
`term_not_found` (404); `not_a_choice_field`, `invalid_taxonomy_id`,
`invalid_archive_path`, `invalid_taxonomy`, `invalid_blocks`,
`invalid_field_value` and `invalid_order` (400); `taxonomy_exists`,
`taxonomy_limit`, `archive_path_taken`, `field_linked`, `field_not_linked`,
`taxonomy_linked_in_type`, `taxonomy_linked`, `taxonomy_in_menu`,
`taxonomy_archive_host`, `term_exists`, `term_slug_taken`, `term_id_taken` and
`term_in_use` (409). A read-only key gets 403 on a change.

```bash
curl -X POST "https://app.typeroll.com/api/v1/sites/$SITE/taxonomies/topics/terms" \
  -H "Authorization: Bearer $TYPEROLL_API_KEY" -H "content-type: application/json" \
  -d '{"label":"Local news"}'
```

## In the portal

**Categories and tags** in the site navigation lists the site's taxonomies.
There you create a taxonomy, add, edit, reorder and delete its terms, edit a
term's page content (**Content above the list** and **Content below the
list**, with the block library, structure and block settings), change the
archive address, see the linked fields and unlink one, and delete the
taxonomy. In **Content types**, a `select` or `multiselect` field can be linked
to an existing taxonomy, with a preview of which values match a term and which
do not, or converted into a new taxonomy. In **Menus**, **Add items ›
Categories** adds a `terms` item.

## Not included

Nested terms, archive pages without a list that names a linked field, and
taxonomy-aware visitor filters on other lists.

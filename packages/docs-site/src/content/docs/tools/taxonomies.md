---
title: Taxonomy Tools
description: Manage the categories and tags of a content type, with archive pages, automatic links, a menu item and redirects on rename.
---

These tools wrap `/api/v1/sites/{siteId}/taxonomies` and
`/api/v1/sites/{siteId}/content-types/{name}/taxonomies/{field}`. The same API
key works over REST; see
[calling the same operations over REST](../overview/#calling-the-same-operations-over-rest).
For a step-by-step setup, read [Categories and tags](../../guides/categories-and-tags/).

A taxonomy keeps the categories or tags of a content type once, on one of its
choice fields. Changes are saved at once, without a working copy, like every
content type change, and reach the live site with the next publication.
Taxonomies belong to a version, so every call accepts `version` (`?version=`
over REST). Reading needs read access; every change needs write access
(editor), as for content types.

## The model

A taxonomy lives on a top-level `select` field (categories, one per Page) or
`multiselect` field (tags) of a content type:

```json
{
  "name": "category",
  "type": "select",
  "label": "Category",
  "options": ["sport", "culture"],
  "option_labels": ["Sport", "Culture"],
  "taxonomy": {
    "archive_path": "/news/{term}/",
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
          { "id": "blk_sport_hero", "type": "core/prose", "data": { "html": "<p>This week's fixtures …</p>" } }
        ]
      },
      { "id": "culture", "label": "Culture", "slug": "culture" }
    ]
  }
}
```

| Term property     | Limit            | Meaning                                                                         |
| ----------------- | ---------------- | ------------------------------------------------------------------------------- |
| `id`              | 200 characters   | Stable; Pages store it in the field. It never changes.                          |
| `label`           | 120 characters   | The name in links, menus and field lists.                                       |
| `slug`            | 80 characters    | The address segment: lowercase letters, digits and hyphens, unique, not `page`. |
| `heading`         | 200 characters   | The archive page's main heading. Empty: the label.                              |
| `intro`           | 4,000 characters | Text above the list on the archive page; a blank line starts a paragraph.       |
| `seo_title`       | 200 characters   | The archive page's title. Empty: `<list title>: <label>`.                       |
| `seo_description` | 500 characters   | The archive page's meta description. Empty: the intro's first paragraph.        |
| `blocks_before`   | see below        | Blocks shown on the archive's first page just above the list.                   |
| `blocks_after`    | see below        | Blocks shown on the archive's first page just below the list.                   |

- Pages store term **ids**, as they stored choices. A new label, slug or
  `archive_path` changes no Page.
- `options` and `option_labels` mirror the terms; the server rewrites them on
  every save, so validation, editors and filters keep treating the field as a
  choice field.
- Terms are ordered. Field lists, category links and menus follow the order.
- At most 500 terms. `archive_path` starts with `/` and ends with the segment
  `{term}`, at most 200 characters.
- A new term's id comes from its label (`sport`, `sport-2`). A converted
  choice keeps its stored value as id (`Sport`).
- `blocks_before` and `blocks_after` are block trees with the shape and the
  checks of a Page's `blocks`: block types must exist, select values must be
  among their options (400 `invalid_field_value`), and a block without an id
  gets one. A term's two lists hold at most 100 kB of JSON together, and the
  blocks of all terms of a taxonomy at most 500 kB, since the content type is
  one document. An empty list is not stored.

Content type writes (`update_content_type`, `PATCH /content-types/{name}`) keep
a field's taxonomy: send the field without `taxonomy`, or unchanged. A
different taxonomy is refused with 409 `taxonomy_managed`. A taxonomy field
cannot change type (409 `taxonomy_field_type`) or be removed (409
`taxonomy_field_removed`) until its taxonomy is removed. A content type write may
add a taxonomy to a field that has none only if every existing choice is a term
(otherwise 409 `taxonomy_choices_lost`); `configure_taxonomy` is the usual way.

## Rendering (render version 37)

All output needs render version 37 and a list, field list or menu that uses the
taxonomy. Below 37, and for a taxonomy nothing uses, the site renders byte for
byte as before.

**Archive pages.** The first list of the content type's Pages
(`core/page_list`, or `core/repeater` with `source_type: "pages"`) whose
`category_field` names the field makes the archive pages, in the order Pages,
their Page template, then the global blocks they show. For that list:

- every term is a category, in term order, also terms no Page has yet (their
  page shows an empty list);
- a term's page is at `archive_path` with its slug (`/news/sport/`), and with
  `paginate` also `/news/sport/page/2/` and on; `category_path` is not used;
- a later list over the same taxonomy links to these pages and makes none;
- a Page, another archive page or a facet page with the same address wins: the
  term gets no page and the publication warns `category_page_address_taken`
  with the address, the list Page and the Page that has it. The warning does
  not stop publishing.

On a term's archive page the list Page renders with:

- `page.title` = the term's heading, else its label, so a `template/page_title`
  or a `{{page.title}}` heading shows it;
- `<title>` = the term's `seo_title`, else the list Page's SEO title with its
  `{{category.*}}` bindings, else `<list title>: <label>`;
- meta description = the term's `seo_description`, else the intro's first
  paragraph, else as for other category pages;
- the intro, escaped, as paragraphs in `<div class="tr-list-category-intro">`
  after the category links;
- the bindings `{{category.heading}}`, `{{category.intro}}` and
  `{{category.description}}` (the meta description), besides `label`, `slug`,
  `value` (the term id), `count` and `page`;
- on the archive's **first page only**, the term's `blocks_before` just above
  the list block that makes the archive and its `blocks_after` just below it,
  in the same container as the list. They render as a Page's blocks do, with
  styles, parts, media, links and the `{{category.*}}` bindings. Numbered
  pages (`/news/sport/page/2/`), the list page itself (`/news/`) and other
  terms' pages do not show them. The rest of the page is the list Page's
  layout, the same for every term.

A term's blocks are part of what a publication checks and ships: their media
is published, their internal links are checked from the term's archive address
(reported from `term:<content type>.<field>.<term id>`), their embeds are
checked, and a block type that does not exist stops the publication as in a
Page. Changing them re-renders the term's first archive page only.

**Field lists.** `core/field_list` shows a term's label and links it to its
archive page. A row's `item_links` entry for the value still wins. Tags show in
term order. A taxonomy without archive pages is shown unlinked.

**Menus.** A menu item `{ "type": "terms", "content_type": "news", "field": "category" }`
lists every term, linked to its archive page, in term order. Without `label`
the terms sit in place (for example as the submenu of a News page item); with
one they form a submenu under it. The item cannot hold items of its own. Below
render version 37, for an unknown field or for a taxonomy without archive pages,
the item is left out with a menu warning. See [Menus](../menus/).

Route templates that use the field (`/news/{category}/{slug}`) still use the
stored term id.

## Redirects

When a term's slug or the `archive_path` changes, the server writes, as for a
Page's new address:

- `301 <old archive>` → `<new archive>` and
  `<old archive>/page/*` → `<new archive>/page/:splat`, marked `auto_generated`;
- automatic rules that pointed at the old address are pointed at the new one,
  so renames never chain;
- an automatic rule from an address a term now takes is removed, so it does
  not hide the archive page;
- a rule someone wrote for the old address is kept (`action: "kept"`), and a
  rule that would hide a live Page is skipped (`action: "skipped"`, with a
  `reason`).

The response lists them in `redirects: [{ from_path, to_path, action, reason? }]`
with `action` `created`, `updated`, `kept` or `skipped`. Renaming a label alone
writes none. A deleted term's address is not redirected. See
[Redirects](../redirects/).

## `list_taxonomies`

Lists every taxonomy of the site, or of one `content_type`, with its
`content_type`, `field`, `label`, `multiple` (true for tags), `archive_path` and
`terms` in order. Each term has `usage`: the number of Pages that have it,
saved or in an unsaved working copy. The terms' `blocks_before` and
`blocks_after` are left out to keep the list small; `read_taxonomy` returns
them.

## `read_taxonomy`

Reads one taxonomy by `content_type` and `field`, in the same shape, with each
term's `blocks_before` and `blocks_after`. A field without a taxonomy answers
409 `not_a_taxonomy`.

## `configure_taxonomy`

Turns a choice field into a taxonomy, or changes its `archive_path`.
Parameters: `content_type`, `field`, `archive_path` (optional), `dry_run`
(optional).

- **Converting** is explicit and lossless. Every choice becomes a term whose id
  is the stored value, its label from `option_labels` and its slug from the
  label, made unique, so no Page changes. Without `archive_path` the default is
  `/<type's route base>/<field>/{term}/`, such as `/news/category/{term}/`.
- `unmatched_values: [{ value, pages }]` lists values Pages have that are no
  choice: they get no term. Give those Pages a term afterwards.
- With `dry_run: true` nothing is saved; the result shows the terms with their
  usage. Always dry-run a conversion first.
- On a taxonomy, a new `archive_path` writes the [redirects](#redirects) for
  every term.

Returns `{ taxonomy, converted, dry_run, unmatched_values, redirects }`. A field
that is not `select` or `multiselect` answers 400 `not_a_choice_field`; a bad
path 400 `invalid_archive_path`. Nothing converts automatically.

```
configure_taxonomy content_type="news" field="category" archive_path="/news/{term}/" dry_run=true
```

## `remove_taxonomy`

Turns the taxonomy back into a plain choice field. Its choices (term ids and
labels) and every Page's value stay; archive pages, term links and `terms` menu
items stop at the next publication.

## `create_taxonomy_term`

Adds a term. Parameters: `content_type`, `field`, `label`, and optionally
`slug`, `id`, `position` (0-based; default last), `heading`, `intro`,
`seo_title`, `seo_description`, `blocks_before` and `blocks_after`. The id and slug follow the label unless
given. Answers 201 with `{ term, taxonomy }`. A label another term has answers
409 `term_exists`; a slug another term has 409 `term_slug_taken`; a taken id
409 `term_id_taken`.

```
create_taxonomy_term content_type="news" field="category" label="Local news"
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
`invalid_term`, a block list that is no block tree 400 `invalid_blocks`, a
select value outside its options 400 `invalid_field_value` (with
`details.invalid_fields`).

```
update_taxonomy_term content_type="news" field="category" term_id="sport"
  blocks_after=[{type:"core/prose", data:{html:"<p>Send us your match report.</p>"}}]
```

## `delete_taxonomy_term`

Deletes a term no Page uses. A term that saved Pages or working copies have is
refused with 409 `term_in_use` and `details: { pages: [{ page_id, title, status,
working_copy? }], total }`: give those Pages another term first. Returns
`{ deleted, taxonomy }`.

## `reorder_taxonomy_terms`

Puts the terms in the order of `term_ids`, which lists every term id once
(otherwise 400 `invalid_order`). Field lists, menus and category links follow.

## Over REST

All routes start with `/api/v1/sites/{siteId}`.

| Call                                                             | Tool                     |
| ---------------------------------------------------------------- | ------------------------ |
| `GET /taxonomies?content_type=`                                  | `list_taxonomies`        |
| `GET /content-types/{name}/taxonomies/{field}`                   | `read_taxonomy`          |
| `PUT /content-types/{name}/taxonomies/{field}`                   | `configure_taxonomy`     |
| `DELETE /content-types/{name}/taxonomies/{field}`                | `remove_taxonomy`        |
| `POST /content-types/{name}/taxonomies/{field}/terms`            | `create_taxonomy_term`   |
| `PATCH /content-types/{name}/taxonomies/{field}/terms/{termId}`  | `update_taxonomy_term`   |
| `DELETE /content-types/{name}/taxonomies/{field}/terms/{termId}` | `delete_taxonomy_term`   |
| `PUT /content-types/{name}/taxonomies/{field}/order`             | `reorder_taxonomy_terms` |

Errors carry `error`, `code` and, for `term_in_use`, `details`. Codes:
`content_type_not_found` and `field_not_found` (404), `term_not_found` (404),
`not_a_taxonomy` (409), `not_a_choice_field` (400), `invalid_archive_path`
(400), `invalid_term` (400), `invalid_blocks` (400), `invalid_field_value`
(400), `invalid_order` (400), `term_exists`,
`term_slug_taken`, `term_id_taken` and `term_in_use` (409). A read-only key
gets 403 on a change.

```bash
curl -X POST "https://app.typeroll.com/api/v1/sites/$SITE/content-types/news/taxonomies/category/terms" \
  -H "Authorization: Bearer $TYPEROLL_API_KEY" -H "content-type: application/json" \
  -d '{"label":"Local news"}'
```

## In the portal

**Content types** › the type › a saved choice field › **Manage these choices
as categories…** converts the field (**Preview the categories**, then **Convert
to categories**). A converted field shows **Categories** (or **Tags**) with
**Edit**, **Page content**, **↑**, **↓** and **Delete** per term, **Add**,
**Archive address** and **Stop managing as categories**. **Page content** opens
the block library, structure and block settings for **Content above the list**
and **Content below the list**; **Save page content** saves both, and
**Preview the saved page** opens the term's archive page in the site preview. In **Menus**, **Add items › Categories** adds a
`terms` item.

## Not included

Nested terms, terms shared between content types, archive pages without a list
that names the field, redirects for a deleted term's address, and
taxonomy-aware visitor filters on other lists.

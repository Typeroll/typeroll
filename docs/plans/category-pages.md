# Category pages for lists of Pages (render version 37)

## Outcome

A list of Pages can give each value of one of its fields a static page of its
own: `/<list page>/<field segment>/<value slug>/`, showing only the records
with that value, paginated like the list (`…/<value slug>/page/2/`), in the
list page's own layout. The list links to these pages with plain `<a href>`
links, so filtering works without JavaScript and every category is a crawlable
address.

The feature is opt-in per list and renders only from render version 37
(`CATEGORY_PAGES_RENDER_VERSION`). A list without the setting, or any site on
render version 36 or earlier, renders and routes exactly as before.

## Data shape

New fields on `core/repeater` and `core/page_list` (`min_render_version: 37`):

| Field            | Type | Meaning                                                                                                                          |
| ---------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------- |
| `category_field` | text | The field of the listed content type whose values get pages. Empty: off.                                                         |
| `category_path`  | text | URL segment between the list page and the value. Default: the field name as a slug (`topic`, `service-area`).                    |
| `category_label` | text | Visible name of the category links (also their accessible name). Default: a visitor filter's label on the same field, else none. |

The list must be a list of Pages (`source_type: "pages"`) of a content type
other than `page`; `category_field` names a field of its `content_type`. A
list over several content types (`content_types`, render version 37) reads
each record's value from the field of the same name; when the field links a
site taxonomy, each listed type contributes its own field linked to that
taxonomy instead ([taxonomies.md](taxonomies.md)). One list per Page generates category pages; the first one
found (Page blocks composed with the Page template, with each global block
reference replaced by the global block's blocks, in tree order) wins.

A list in a global block (`inlineGlobalBlocks`, same depth limit and loop
check as the renderer) generates category pages under the address of every
Page that shows it. Archive pagination still reads only the Page and its
template, except that a Page whose paginated list with category pages comes
from a global block also gets its `/page/N/` routes, which that list's pager
links to. Before render version 37 route planning never reads global blocks.

## Which fields are taxonomy fields

A category is a value a record has in the field, read the way visitor filters
already read it (`listChoices` in `list-view.ts`):

- **Reference** (`page_ref`, `page_ref_list`): the value is the referenced
  term Page. Its slug is the term Page's slug, its label the term Page's title.
  Only public (published) term Pages count; an id that resolves to nothing is
  not a category.
- **Choice and text** (`select`, `multiselect`, `text`, list fields, numbers
  and booleans as text): the value is the stored text; label = the value.
- **Linked to a site taxonomy** (a `select` or `multiselect` with
  `taxonomy`): every term is a category, in term order, also terms no record
  has; the slug is the term's slug, the label its label, and the address is
  the taxonomy's `archive_path`, not `<list>/<segment>/<slug>/`. Only the first
  list over a taxonomy plans its archive pages ([taxonomies.md](taxonomies.md)).

Multi-valued fields put a record on each of its values' pages. Empty values
(`""`, `null`, missing, objects) make no category.

## Slugs

- A reference keeps the term Page's slug, otherwise the value is slugified:
  lower case, Unicode NFKD with combining marks removed (`Café` → `cafe`,
  `Åre` → `are`), `æ`/`ø`/`ß`/`œ` spelled out, every run of characters that is
  not a Unicode letter or digit becomes `-`, trimmed, at most 80 characters.
  Letters of other scripts stay (`Москва` → `москва`) and are percent-encoded
  in links, like segments of a content type's route template.
- A value whose slug is empty (only punctuation) gets no page and no link.
- Two values with the same slug: values are taken in code-point order; the
  first keeps the slug, later ones get `-2`, `-3`… This is lossless and stable
  as long as the set of colliding values is unchanged.

## Routes and collisions

Route planning (`site-template/src/lib/routes.ts`) reads the same query the
list renders (content type, sort, filter, selected Pages, exclude current; no
limit), groups the records by value and generates, per value,
`<list>/<segment>/<slug>/` and `…/page/N/` for N up to
`ceil(count / paginate)`. A list without `paginate` gets one page per value.

Category routes are planned after real Pages, archive pages (`/page/N/`) and
facet pages. A path that one of those already has is skipped, the existing
convention ("real pages and earlier routes win"), so a category page can never
replace a Page or change an existing generated route. The link to that value
then leads to the Page that owns the address; rename one of them or set
`category_path`. When the first page of a category is taken, its further
pages are skipped too. The list Page's route carries the conflicts
(`category_conflicts: [{ path, page_id, title }]`) into `routes.json`, and
publication validation reports each as the non-blocking warning
`category_page_address_taken` on the list Page, naming the category address,
the list Page and the Page that has the address.

The routes are generated routes of the list Page, not stored Pages: their
props carry the list Page (with a category title and no hreflang alternates)
and a `category` scope `{ block_id, field, value, label, slug, url,
listing_url, page }`.

## Rendering

`renderRepeater` (render version ≥ 37, list of Pages with `category_field`):

1. Queries without `limit` (the categories come from every record), computes
   each record's choices for the category field and the categories in use.
2. On a category route whose scope names this block, keeps the records with
   the scope's value; the list's `limit` then applies, or `paginate` slices
   with the pager pointing at `<category url>page/N/`.
3. Wraps the output in `<div class="tr-list-categories-view">` with a
   `<nav class="tr-list-categories">` of links first: "All" (the list page)
   and one link per category in the visitor filter's order (alphabetical by
   label; a visitor filter on the field with "List order" keeps that order).
   The current one has `aria-current`. Links take the list's filter button
   style (`filter_button_style_id`).
4. A visitor filter on the category field is replaced by the links; other
   visitor filters still work in the browser.

The links need the list page's address: the SSG passes it in the pagination
context (and the category scope); the portal preview passes the Page path. A
render without either (a bare `renderBlocks` call) shows no links.

## SEO: canonical, sitemap and robots

Category pages follow the policy of archive pages (`/page/2/`):

- **Canonical**: self-referencing (the category page's own URL), unless the
  list Page has an explicit `canonical_url`, which archive pages also inherit.
  A term archive of a site taxonomy is always its own canonical address.
- **Sitemap**: listed, page 1 and further pages, while the list Page is
  published and not `noindex`; no hreflang alternates (archive pages have none
  either). A term archive whose term no published Page has is `noindex`
  and left out until it has Pages.
- **Robots**: the list Page's `noindex`/`nofollow`, site-wide noindex and
  version blocking apply as on archive pages.
- **Title and description**: `<list Page SEO title>: <category label>`, so
  no two category pages share a title or a description, unless the list
  Page's SEO title or description uses `{{category.*}}`, which is then filled
  in (and empty on the list page). Numbered pages (`…/page/N/` from 2) get
  `<title> – Page N`, with "Page" in the page's language, and no meta
  description, as every numbered archive page from render version 37
  (`archive-seo.ts`). The rest of the head is the list Page's.
- **Bindings**: `{{category.label|slug|value|count|page}}` in the list Page's
  blocks, exact or inline, from render version 37 and only with category
  pages; partials using them render per route.
- **Breadcrumbs**: the list Page's trail, then the category as current item.
- No Markdown rendition (only a Page's own address has one).

## Render cache and frozen publication

Everything ships in the frozen publication's existing inputs (`shared/src`,
`site-template/src`); no new fixture or executor capability is needed, so an
older engine builds it from the frozen sources.

Route planning runs on every build, so new and removed values add and remove
routes; removed routes disappear from the output like stale archive pages.
Rendered routes are reused only while their recorded dependencies match: the
category scope is part of the route props (and so of the fingerprint), and the
renderer reads every record of the list's query through the tracked page
source to compute the categories, so a changed value, a new record or a
renamed term Page re-renders the list page and all its category pages. The
links of the list page depend only on its query, never on which other routes
exist, so a cached page cannot point at a route that the planner changed.

## Out of scope / follow-ups

- Category pages for lists in custom block types (a list in a global block
  has them since the follow-up to Core 0.3.131).

## Migration URL inventory

`analyzeCoverage` (`portal/src/lib/wp/url-inventory.ts`) plans the same
category routes from the working version (Page, template, global blocks,
published records) and counts an inventory address they cover as `migrated`
with `generated: "category_page"` and `category_list_page_id`. An old
WordPress category section kept at its addresses (for example a list on the
home page with `category_path: "category"`, giving `/category/<slug>/`) is
then accounted for without a redirect per category. A Page or a redirect at
the same address wins, as in the build.

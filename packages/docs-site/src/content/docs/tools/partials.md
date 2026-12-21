---
title: Partials Tools
description: Tools for managing header, footer and other shared HTML fragments.
---

These tools wrap `/api/v1/sites/{siteId}/partials`, with `/{partialId}`, `/{partialId}/mode` and `/{partialId}/usage` beneath it.
The same API key works over REST; see
[calling the same operations over REST](../overview/#calling-the-same-operations-over-rest).

The two built-in partials, `header` and `footer`, are shared content included on every page. Additional partials are global blocks and appear only where referenced (for example a contact strip or CTA section). The portal calls these **Global blocks**; the API retains the technical name `partials`.

Like pages, partials have a `content_mode` of either `"html"` or `"blocks"`. The `replace_partial` tool below is for HTML-mode partials. For block-mode partials, the [block instance tools](../blocks/) take a `target: { kind: "partial", id: "<partial_id>" }` and edit individual blocks just like they do on pages:

```
"Add a navigation menu to the header."
  → add_block target={kind:"partial", id:"header"} block={type:"core/navigation_menu", ...}
```

A new site's header and footer start in blocks mode. A `PATCH` or `PUT` that sends
`blocks` to an HTML-mode partial, or `html_content` to a block-mode one, stores
the content but does not render it. The response then carries a warning
`{ code: "content_mode_mismatch", content_mode, ignored_field }` naming the
`/mode` endpoint. Switch with `POST /partials/{partialId}/mode` (`set_partial_mode`)
first; the switch keeps both versions. Pages answer the same way.

## `read_partial`

Reads a partial with its `content_mode` and its active HTML or block tree.

```
Read the header global block
```

The AI agent always reads a partial before modifying it, so it can make targeted changes rather than replacing the whole thing.

## `replace_partial`

Replaces a partial's HTML content. Pass `html_content` directly — no wrapper object needed.
The content lands in the partial's unsaved draft; pass `save: true` to save it in
the same call. For a change to one field, `update_partial` merges a `patch`
instead.

```
Add a "Blog" link to the navigation in the header.
```

The AI agent reads the current header, makes the targeted change, then calls `replace_partial` with the updated HTML.

## `list_partials`

Returns all partials with their IDs and metadata, and the size of their content
(`html_content_bytes`, or `block_count` for a block-mode partial). Pass
`include_content: true` to get the full HTML or block tree too.

## `delete_partial`

Deletes a free global block by `partial_id`, optionally on a `version`. The
header and footer are layout blocks and cannot be deleted.

## Navigation comes from menus

The site's navigation is shown by the `header` and `footer` partials, not by individual pages. Its links are kept in [menus](../menus/): a `core/navigation_links` block with `source: "menu"` and `menu: "location:primary"` shows the menu in the `primary` location (render version 15). A new site's `primary` menu has `auto_add_pages` on, so once the header shows that menu, a new top-level published Page appears in it by itself (from render version 31 ordinary Pages only, not records of a content type such as news posts). To place a Page elsewhere, in a submenu or in the footer, use `add_menu_item` or `update_menu` instead of editing the header. Turn `auto_add_pages` off to choose every link yourself.

An HTML header, or a `core/navigation_links` block with its own `links`, keeps its links as written; it does not follow menus. The HTML example below is such a header.

## Typical header structure

```html
<header class="site-header">
  <div class="header-inner">
    <a href="/" class="site-logo">
      <img src="https://media.example.com/logo.svg" alt="Acme Studio" />
    </a>
    <nav class="site-nav">
      <a href="/">Start</a>
      <a href="/om-oss">Om oss</a>
      <a href="/tjanster">Tjänster</a>
      <a href="/kontakt">Kontakt</a>
    </nav>
  </div>
</header>

<style>
  .site-header { ... }
</style>
```

## Custom partials (global blocks)

Custom partials are global blocks: one shared source shown wherever a page
places it. Pages reference one with a `core/global_block` block; existing
(imported) HTML-mode pages embed it with `<x-include name="cookie-banner" />`. Editing it
changes every page that uses it.

```
Create a "cookie-banner" global block with a GDPR notice.
```

See [Global blocks and block templates](../reusable-blocks/) for making a page
section global, detaching a copy, and block templates that are copied into a
page instead.

## History

Every save of a partial keeps the previous saved state. `list_partial_revisions`,
`read_partial_revision` and `restore_partial_revision` list, read and restore
them (`/api/v1/sites/{siteId}/partials/{partialId}/revisions`). A restore puts
the earlier name and content back as a draft, or saves it with `save: true`.
See [History and restore](../drafts-and-saving/#history-and-restore).

## Current year in shared content

Available from Core 0.2.144. Use `{{site.current_year}}` in a text or prose
block, a custom block template, or HTML content. For example, a footer text block can contain:

```text
© 2020–{{site.current_year}} Example Company
```

The source keeps the variable. Publication captures the current **UTC year**
once at build start and writes ordinary static text to every page. Preview
uses the current UTC year too. This works for Pages, Page templates and global
blocks; no editable Site setting or browser script is needed.

The next publication in a new year refreshes cached pages automatically.
An already published site does not change at midnight: publish it again to
update the year. Keep historical dates as literal text. This reserved variable
does not enable arbitrary template expressions in authored HTML or rich text.

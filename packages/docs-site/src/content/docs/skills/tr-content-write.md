---
title: "Write a page that fits the site"
description: "Use when the user asks to write, draft, or rewrite a page on a Typeroll site. Loads the site's design conventions before writing so the new content matches the existing voice and style."
editUrl: "https://github.com/typeroll/typeroll/edit/main/packages/mcp-server/skills/tr-content-write.md"
sidebar:
  label: "Write content"
  order: 10
---

<!-- Generated from packages/mcp-server/skills/tr-content-write.md by scripts/generate-skill-pages.mjs. Edit the skill, not this page. -->

This is the `tr-content-write` recipe exactly as the Typeroll MCP server gives it to agents through `list_skills` and `read_skill`. See [Skills and recipes](../overview/) for how agents load recipes.

Confirm the organization, site and version first. Personal OAuth calls require
the `site_context` returned by `select_site`. Read `read_site_instructions`
and the selected site's enabled App guidance before changing content.

Research and migration seeding are not editor confirmations. On Core 0.2.95 /
MCP 0.45.74+, create structured research Pages with `write_mode: "import"` and
explicit schema `writable_by: ["import", ...]`. For existing answers, discover
`read_page_authority` and `import_page_fields`: read the revision, then change
only named leaves using stable keyed-item paths. This import saves immediately;
the ordinary draft-writing recipe below still applies to editorial writes.
Never interpret absent provenance in `read_page` as an unprotected value, reset
an owner's source, or retry a 409 using editor authority. Existing API-attributed
data requires separate review; it is not automatically downgraded. To move accepted answers to another field (a question that moved, e.g. from the company to each program), use `relocate_page_answers` with a reviewed list of moves and `dry_run: true` first: it keeps each answer's original source and protection, which an import cannot.


> **The buffer model (draft writes).** Every content write in this recipe
> (pages, blocks and partials) lands in an unsaved per-doc
> DRAFT — deploys and plain previews only see SAVED content. For recipe-style
> build work, pass `save: true` on write calls (the work is pre-approved by
> the task itself), or run `commit_working_copy` per doc before any
> `trigger_deploy`. Preview your drafts with `include_working_copy: true`.
> When an editor asks for a change, save it in the same turn and tell them
> what visitors see: `visibility.message` in the answer. A visible record in a
> list that updates at once is public as soon as it is saved; everything else
> waits until the site is published. A write that leaves an unsaved draft answers with
> the warning `working_copy_unsaved`; a title-only new page answers
> `page_looks_empty` (finish it, or remove it with `delete_page`).


The default failure mode for an AI writing a page is "good generic
HTML in the wrong voice." This skill makes the discovery step
non-optional.

## Recipe

### 1. Always discover first

```
get_site                          # site name (use it in copy)
read_site_settings                # tagline, contact info, brand colors
read_partial partial_id="header"  # what other pages exist in the nav
list_pages limit=5
batch_read_pages page_ids=[<2-3 representative pages>]
```

Read the actual HTML of an existing page. Note:
- Heading structure (single `<h1>` per page? subtitle pattern?)
- Whether the site uses CSS variables (`var(--color-primary)`) or
  hardcoded values
- Tone (sober, playful, technical, marketing-y)
- Length conventions (do existing pages run 200 words or 2000?)
- Whether internal links use absolute or relative URLs

`list_styles` too: use the site's named styles (`style_id` on heading, text,
list, button and section blocks) for eyebrows, leads and buttons. If a
treatment you need could recur and no style fits, create one rather than
setting one-off values; ask first when it changes the site's look.

A small label above a heading is the heading block's `eyebrow`, and a line
below it is its `subtitle` (render version 2), each with its own style field.
Never write them as separate text blocks with classed HTML. In text blocks,
style whole paragraphs with site text styles (`<p class="s-lead">`). Write a
quote in running text as `<blockquote><p>…</p></blockquote>`, without a style
class. It is the only format for quotes, in the editor too: a write that uses
the Quote style on a paragraph or a text block is stored as that element. A
style with the block part `core/prose.quote` changes their look everywhere. Content
that needs headings with parts, images or buttons belongs in their own blocks,
not in a text block's HTML.

`list_block_templates` and `list_partials` too. Start a common section from a
block template (`insert_block_template`, then edit the copy). Use a global
block (`core/global_block`) for content that must stay identical on every
page, such as a shared call to action; don't paste copies of it.

### 2. Ask for the brief

If the user hasn't told you, ask:

- **Topic + purpose**: what's the page for, who's it for?
- **Key points**: must-include facts, calls to action
- **Target length**: short landing vs. long-form
- **Audience**: anything specific (existing customers, agencies,
  developers)
- **Reference page**: is there an existing page to match in tone or
  structure?

### 3. Draft

Write in semantic HTML, matching the site's conventions you observed
in step 1:

- Use `<section>`, `<article>`, `<h1>`/`<h2>`, `<p>`, `<ul>` — avoid
  div soup.
- Match the existing site's class naming or CSS variable usage. Don't
  introduce a new design system mid-page.
- Insert images via `<img src="https://cdn..." alt="...">` — use
  `list_media` to find existing images first; only generate new ones
  if necessary (see `tr-images` skill).
- Default status: `draft`. Don't auto-publish unless the user said so.

### 4. Create or update

A page of a content type, such as a news item, has fields of its own. Read them
with `read_content_type` and set the `required` and `recommended` ones, for
example the category that decides which list shows it. A page cannot be
published without a required value (400 `required_fields_empty`); an empty
recommended one only answers with the warning `recommended_fields_empty`. Both
list the choices. Choose from the content; ask the person when it is not clear.

```
# New page (body without the title; it becomes one Text block in the template):
create_page title="..." slug="..." body_html="<p>…</p>"
            status="draft" kind="page" og_image="<cdn_url>"
            seo_title="..." seo_description="..."

# Or update an existing blocks page (replaces its block tree):
update_page page_id=<id> patch={ body_html: "..." }
```

Never choose a format for the editor and never send `html_content` or
`content_mode` for a new page (400 `html_mode_removed`). The template shows
the title, date and featured image from the page's own fields: put the title
in `title` and the image in the field the template reads (`og_image` or the
type's image field), not in the body. An H1 repeating the title is removed and
other H1s become H2, with a warning; `featured_image_not_rendered` means the
image is in a field the template does not read. Only an existing (imported) HTML page is
edited with `html_content`.

For an existing page, `read_page` first and preserve the existing
structure — replace one section at a time rather than rewriting the
whole body, unless the user explicitly asked for a full redo.

### 5. Preview + iterate

```
get_preview_link page_id=<id>
```

Show the URL to the user. Iterate on feedback. Common rounds:
shortening, adding a CTA, tweaking SEO description.

### 6. Status change is the user's call

Don't `update_page status:"published"` without an explicit "looks
good, publish it" from the user. Same for `trigger_deploy`.

## Instead of the content workflows

`start_workflow` types `content_generation` and `content_improvement` run the
model with the Organization's own AI key. On a Site without that access they
fail with `failure_code: "ai_not_enabled"`; don't retry them. Do the work with
this recipe and tell the user you did it yourself:

- **Generate a page** (`content_generation { topic, tone?, audience? }`):
  steps 1–5 for that topic, created as a draft.
- **Improve content** (`content_improvement { limit? }`): `list_pages
  status="published"` and `batch_read_pages`, rank the pages by thin text,
  missing `seo_title`/`seo_description` and age (not updated for a year), and
  rewrite the weakest few (five by default) in the site's voice. Keep facts,
  URLs and structure; leave the rewrites as unsaved drafts and show previews
  before anything is saved or published.

## SEO conventions worth knowing

- **`kind: "article"`** for blog posts and news. Switches to
  `og:type=article` + emits Article JSON-LD. Set `author` too — empty
  author = no Person schema = no author rich-result eligibility.
- **SEO title** target 50-60 chars. Past 60 Google truncates.
- **Meta description** target 150-160 chars. Don't write fluff to
  fill it; Google rewrites descriptions when they go off-topic.
- **OG image** per page matters for shareable content. For articles
  especially.

## Pitfalls

- Reading 0 pages and just inventing a design is the most common
  failure. Always sample at least one existing page first.
- Skipping the brief and producing 1000 words of plausible filler when
  the user wanted a 200-word landing. Ask up front.
- Auto-publishing. Don't.

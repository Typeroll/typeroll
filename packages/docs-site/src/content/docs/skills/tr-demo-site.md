---
title: "Build a demo site for a prospect"
description: "Use when the user wants a demo site for a prospective customer — one homepage built quickly from the business's public information and current website, published to a test address and shown in a sales conversation. Triggers on \"demo site\", \"demosida\", \"pitch site\", \"mockup for a prospect\", \"show [business] what their website could look like\", or \"build a demo for [business]\". Works through MCP alone, without a local workspace. For a real site use tr-new-site; to move a whole site use tr-import-url."
editUrl: "https://github.com/typeroll/typeroll/edit/main/packages/mcp-server/skills/tr-demo-site.md"
sidebar:
  label: "Demo site"
  order: 23
---

<!-- Generated from packages/mcp-server/skills/tr-demo-site.md by scripts/generate-skill-pages.mjs. Edit the skill, not this page. -->

This is the `tr-demo-site` recipe exactly as the Typeroll MCP server gives it to agents through `list_skills` and `read_skill`. See [Skills and recipes](../overview/) for how agents load recipes.

A demo is one homepage that shows a business what its website could be. It
lives on a demo site (`create_site` with `kind: "demo"`) and is published only
to that site's temporary test address. Build it quickly, but keep every fact
true: the customer reads the page as a statement about their own business.

The recipe runs through MCP alone: no local workspace, no files on disk, so it
works the same for one demo or hundreds. Keep the plan, the source list and the
image sources in the conversation; they end up in the final summary.

> **The buffer model (draft writes).** Every content write in this recipe
> (pages, blocks and partials) lands in an unsaved per-doc
> DRAFT — deploys and plain previews only see SAVED content. For recipe-style
> build work, pass `save: true` on write calls (the work is pre-approved by
> the task itself), or run `commit_working_copy` per doc before any
> `trigger_deploy`. Preview your drafts with `include_working_copy: true`.

## Before you start

Ask once, up front, for what is missing:

- The business's name, its current website address (or "none") and the
  language its customers read. The demo is written in that language.
- The **creative level**: `preserve`, `refresh` or `reimagine` (Step 4). If the
  user names none, ask; if they leave it to you, use `refresh`.
- The Organization the demo belongs to (an Organization connection or key is
  needed for `create_site`).

Rules for the whole recipe:

- **Public sources only.** Never contact the business, submit its forms, book,
  sign up, subscribe or log in anywhere on its behalf.
- **No unsourced facts.** Every claim (years in business, customer numbers,
  certifications, awards, prices, opening hours, reviews) needs a source on
  your list. What you cannot back up, leave out or mark as a placeholder for
  the customer to confirm.
- **Test address only.** Never add a domain to a demo or pass
  `confirm_live_domains`.

## Recipe

### 1. Research the business

Read the business's own website, its public profiles (Google Business Profile,
LinkedIn, Instagram, Facebook), directory listings and press. Find out what it
does, for whom, where, and what sets it apart from its competitors.

Keep a short source list as you go: one line per fact or group of facts, with
its URL. Where sources disagree, prefer the business's own site and note the
conflict for the customer to settle.

### 2. Study the current website

No website? See "No current website" below.

Look at the homepage and one or two key pages with a browser tool at 390 and
1440 px. Read text and markup with your web fetch tool as in `tr-import-url`
(steps 1 and 3: polite, one page at a time, no custom scrapers). Note:

- **Logo:** the image's own URL, preferably SVG or the largest PNG.
- **Colours** (hex), **typefaces** (family names from the page's CSS),
  **image style** (photography or illustration, light, subjects, people) and
  **tone of voice**.
- **What works** (keep it) and **what does not** (unclear message, no call to
  action, poor phone layout, slow or dated look). This becomes "what is new".

A page that blocks fetching or needs JavaScript: work from the screenshots and
visible text. Do not try to get around the block.

### 3. Message and plan

Write these down before building:

- **Main message:** one sentence the visitor should take away.
- **Audience:** who the page speaks to.
- **Three supporting arguments.**
- **Proof:** sourced facts, named customers the business itself shows, public
  reviews quoted word for word with their source.
- **One call to action** that leads somewhere real: the business's published
  phone number, email address or booking link.

Then a short plan: the homepage sections in order (typically hero with message
and call to action, three arguments, offer or services, proof, about and
area, contact) and the design direction (creative level, palette, typefaces,
image approach). Show it to the user if they are in the conversation.

### 4. Design language

| Level | Keeps | Changes |
|---|---|---|
| `preserve` | Colours, typefaces and expression | Only a cleaner, modern structure and layout |
| `refresh` (default) | Brand core: logo, main colour, character | Modernized palette, typography and layout |
| `reimagine` | Logo and the business itself | A new design language built from those two |

Apply it with `tr-brand` (palette roles, typefaces, site icon), the defaults in
`tr-starter-design` and named styles (`list_styles`, `update_style`,
`create_style`). The logo is never redrawn, recoloured or generated at any level.

**Typefaces are served from the site.** Check a family with `search_fonts` and
set it with `set_site_fonts`; catalog families are self-hosted by default.
Never link Google Fonts (`fonts.delivery: "google"`, `scripts_head`,
`custom_css`). A commercial or custom font is uploaded with `upload_font` only
after the user confirms its licence allows it; otherwise choose the closest
catalog family and say so in the summary.

### 5. Build

1. **Create the demo** and read it back:

   ```
   create_site name="<Business> demo" kind="demo" language="<bcp47>"
   get_site
   get_site_capabilities
   read_site_settings
   list_pages              # the new site already has a Home page
   list_partials
   list_block_types        # the palette — never assume a block exists
   ```

2. **Settings:** `update_site_settings` with `site_name`, `tagline`, the
   `colors` palette and only the contact details the business publishes.
   Upload the logo with `upload_media_from_url`, then set `logo` and `favicon`.
3. **Header and footer** with `tr-header-footer`: `get_composition_starter`,
   `update_partial` with `save: true`, then `set_partial_mode`. A one-page
   demo needs the logo and the call-to-action button, at most a few anchor
   links to sections. An anchor target is the section's
   `style_overrides.html_id` (e.g. `"kontakt"` for `#kontakt`), never
   `anchor_id` or `id` in `data`. The footer holds name, address, contact and
   `{{site.current_year}}`.
4. **Images.** Use the business's own images from its website or public
   channels (`upload_media_batch_from_urls`), or generated images following
   the style and no-text rules in `tr-imagegen`. Without a local lab, generate
   with the image tool you have and upload from its public URL with
   `upload_media_from_url`, or `upload_media_inline` for a small file. Never
   generate pictures that pass as the business's own staff, premises,
   products or work. Record each image's source: media id → source URL, or
   "generated" with the model and a one-line prompt.
5. **Homepage.** Write the copy with `tr-content-write`, in the business's
   language. Replace the Home page's blocks with `replace_page` (block mode,
   `save: true`). Use ordinary editable blocks: sections, hero, feature rows
   and grids, icon boxes, testimonials, call to action, all styled through
   site tokens and named styles (see `tr-new-site` step 4 for the palette).
   A new demo is on the latest render version, so block buttons already take
   the Primary and Secondary button styles: style those two styles instead
   of each block's buttons. A light text style for dark bands gets
   `surface` set to that band's colour, so its contrast is checked there.
   No custom CSS or `core/html` workarounds. If the design needs something
   the blocks cannot do, build the nearest editable version and note it as a
   platform finding: what you wanted, what you checked, what you used instead.
6. **No contact form.** Visitors to a demo could send real requests nobody
   reads. The call to action links to the business's own phone, email or
   booking page.
7. **Links to pages that come later are fine.** A demo may show the full menu
   and category links (`/nyheter/`, `/matcher/`) before those pages exist.
   On a demo site they publish as planned links: the link looks normal, and a
   click opens a "not built yet" notice in the site's language instead of a
   missing page. Previews behave the same. Do not create empty pages just to
   make a link resolve, and do not remove a menu item only because its page
   is not built yet.

### 6. Check and deliver

1. Iterate with `get_preview_link` (`include_working_copy: true` while drafts
   are unsaved).
2. Tell the user you are publishing the demo to its test address: that is
   allowed for demos, and nothing goes to a domain. Then save, read
   `get_publication_impact`, run `trigger_deploy` and poll `get_deploy_status`
   for the `deploy_url`. The job's `warnings` and the `seo_report` warnings
   with code `internal_target_planned` list the planned pages; a dry run
   (`dry_run: true`) lists them too. They are not errors on a demo. Any other
   publication check still fails the deploy; fix it as for any site.
3. Review the published test address with `tr-design-review` at 390, 768,
   1024 and 1440 px: layout, contrast, images, text and the call to action.
   Fix, publish again, check again.
4. Give the user a short summary for the sales conversation:

   ```
   Demo: <test address> (built <date>)
   What is new compared with today: <3–5 points from Step 2>
   The customer must confirm: <facts, images, prices, contact details>
   Sources: <the list from Step 1>
   Images: <media → own website / public channel / generated>
   Platform findings: <if any>
   ```

## No current website

Research from public profiles and listings only. Build the design from the
logo (usually `reimagine`); without a logo, set the business name as a text
wordmark in the heading typeface and never invent a logo. Prefer the
business's own photos from its public profiles; otherwise generated images.
"What is new" is then the website itself: what a visitor can now find, read
and do.

## Turn the demo into a real site

When the customer says yes, promote the demo to an ordinary site with the
demo's promote action: **Make it a website** on its overview in the portal, or
`promote_demo_site`. It moves to the main site list and keeps its content,
address and history. Then follow `tr-new-site` and the normal workflow: replace
unconfirmed facts and generated images with what the customer provides, add the
remaining pages, ask for the launch basics and run its launch step before connecting a domain.
An ordinary site has no planned links: its next publication fails on any link
to a page that does not exist (`internal_target_missing`). Build those pages,
or remove or repoint the links, before publishing the promoted site.

## Delete a demo

Demos that led nowhere are deleted, not left running. Deleting also takes the
demo's test address offline. The simplest way is for the organization owner to
use **Delete this site** in the portal (Site settings › Advanced): one
confirmation does everything. Through MCP, confirm with the user, then
`archive_site`, `purge_site_media` (repeat until `remaining` is 0),
`get_site_deletion_inventory`, and `delete_site` with the inventory's
`confirm` body once the owner has confirmed that inventory for this exact
site. Deletion needs an owner's own connection; a key is refused.

## Pitfalls

- **Invented facts.** A plausible number or quote is still made up. Leave it
  out or mark it for confirmation.
- **Testimonials.** Quote only real public reviews, word for word, with the
  reviewer's name as published and the source. Otherwise leave the section out.
- **Image rights.** The business's own images may appear in a demo shown to
  that business; list them so the customer confirms the rights before launch.
  Never use competitors' or other businesses' images.
- **Scope creep.** One homepage. No inner pages, SEO work or launch basics:
  those belong to the real site. Menu links to those future pages can stay as
  planned links.
- **Stale demos.** A demo shown months after its date may contradict the
  business's current offer; check the facts again first.

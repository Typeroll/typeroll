---
title: Settings Tools
description: Site-wide configuration — colours, fonts, contact info, social links, SEO defaults.
---

These tools wrap `/api/v1/sites/{siteId}/settings`, read and patch the same document.
The same API key works over REST; see
[calling the same operations over REST](../overview/#calling-the-same-operations-over-rest).

## Find settings in the portal

The section navigation below is available from Core 0.2.101.

Open your Site → **Settings**, then choose a section. On mobile, use the
**Settings section** selector.

| Section      | What you can change                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------ |
| General      | Site name, site language, time zone, tagline, logo and icons                                     |
| Design       | Colors, typography, responsive widths, footer spacing, image sizes and render version            |
| SEO          | Search visibility, title suffix, sharing metadata, structured data, paths and publication checks |
| Publishing   | Hosting Group, website/media domains and preview address                                         |
| Integrations | Core modules, email, owner review and cookie consent                                             |
| Access & AI  | Sharing, API keys, site instructions and AI script permission                                    |
| Advanced     | Custom scripts, iframe hosts, raw HTML blocks on pages, archiving and content export             |

Switching sections keeps your unsaved form edits while you stay on this page.
**Save** saves only the selected section and confirms the result inline. Save
each edited section before leaving or reloading. Settings are tied to the
selected Site version unless a field is explicitly site-wide, such as the
preview address. Publish to apply changes to the public site.

The site language decides the texts Typeroll writes on the site itself: the
cookie banner, the 404 page, form messages, dates and screen-reader labels.
**General → Site language** lists the languages with built-in texts; **Another
language tag or regional variant** takes any BCP 47 tag, such as `en-GB`. The
editor preview shows a new language at once, but the live site is built in
advance and keeps its previous language until the site is deployed again. A
new site starts in the language chosen in the **New site** form, which
suggests the language the organization's other sites use.

Domains, rendering upgrades and access controls have their own actions. Saving
general settings does not change the live domain or publish the website.
Organization connections are separate: **Publishing → Open Publishing** takes
an Organization owner/admin to shared GitHub, Cloudflare and media settings.
REST/MCP callers still use the same settings tools and submit only changed fields.

## `read_site_settings`

Returns all current site settings.

## `update_site_settings`

Pass settings at the top level, for example
`{"site_id":"your-site","tagline":"Your new tagline"}`. Unlike `update_page`,
this tool has no `patch` envelope. MCP rejects unknown top-level arguments
(including `patch` or `settings`) and requests with no settings to change.
An empty string is an intentional value, for example to clear the tagline.
This validation applies to full and compact MCP connections.

Updates site settings. Pass only the fields you want to change. It accepts every
field the portal's **Settings** form does and, like that form, requires admin
permission on the site: a site API key, an organization key for a site your
organization owns, or a share with admin permission. A key with write or read
permission receives HTTP 403. A [builder](../../guides/teams-and-roles/#roles)
(through a personal connection) changes the design settings only: `colors`,
`fonts`, `typography`, `design_scales`, `responsive_breakpoints`,
`content_widths`, `header_behavior`, `motion`, `date_format`,
`footer_spacing`, `footer_min_spacing`, `image_sizes_default`, the identity (`site_name`, `tagline`, `logo`,
`favicon`, `apple_touch_icon`, `icon_192`), `custom_css`,
`render_version` and the [`handover`](#handover-object); any other field is
refused with 403. Over REST this is
`PATCH /api/v1/sites/{siteId}/settings`.

### Top-level fields

| Field                      | Type     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site_name`                | string   | Display name of the site                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tagline`                  | string   | Short description, used in SEO and the footer                                                                                                                                                                                                                                                                                                                                                                                                   |
| `language`                 | string   | BCP 47 language tag: `"sv"`, `"en"`, `"de"`, etc.                                                                                                                                                                                                                                                                                                                                                                                               |
| `logo`                     | string   | CDN URL for the site logo                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `favicon`                  | string   | CDN URL for the favicon                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `apple_touch_icon`         | string   | 180px Apple touch icon                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `icon_192`                 | string   | 192px application icon                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `default_seo_suffix`       | string   | Appended to page titles in `<title>`: `" — Acme Studio"`                                                                                                                                                                                                                                                                                                                                                                                        |
| `default_meta_description` | string   | Site-wide description fallback                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `default_og_image`         | string   | Fallback `og:image` URL for pages without their own                                                                                                                                                                                                                                                                                                                                                                                             |
| `twitter_handle`           | string   | X/Twitter handle for `twitter:site`; a leading `@` is removed                                                                                                                                                                                                                                                                                                                                                                                   |
| `organization`             | object   | Organization JSON-LD; see [`organization`](#organization-object)                                                                                                                                                                                                                                                                                                                                                                                |
| `staging_url`              | string   | Staging environment URL, stored for reference                                                                                                                                                                                                                                                                                                                                                                                                   |
| `trailing_slash`           | string   | `always`, `never`, or `ignore`                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `iframe_allowed_hosts`     | string[] | Exact hosts allowed in embedded content                                                                                                                                                                                                                                                                                                                                                                                                         |
| `allow_html_block`         | boolean  | `false` refuses new raw HTML blocks (`core/html`) on Pages with `html_block_disabled`; existing ones keep showing and stay editable. Unset or `true` allows HTML blocks that carry the editor's approval. Portal: **Advanced → Allow raw HTML blocks on pages**                                                                                                                                                                                 |
| `image_sizes_default`      | string   | Default responsive-image `sizes` hint                                                                                                                                                                                                                                                                                                                                                                                                           |
| `robots_txt`               | string   | Full content of robots.txt                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ai_crawler_policy`        | string   | `allow_all` (default), `no_training` or `block_all`; see [AI crawlers](#ai-crawlers)                                                                                                                                                                                                                                                                                                                                                            |
| `header_behavior`          | string   | `static` (default), `sticky` or `reveal_on_scroll_up`; see [Header while scrolling](#header-while-scrolling)                                                                                                                                                                                                                                                                                                                                    |
| `stylesheet_delivery`      | string   | `files` (default) or `inline`; see [Stylesheets](#stylesheets)                                                                                                                                                                                                                                                                                                                                                                                  |
| `date_format`              | string   | How page and card dates read, in the page language (render version 14): `medium` (default, "12 okt. 2026"), `long`, `numeric`, `iso` or a pattern of `YYYY`, `MMMM`, `MMM`, `MM`, `M`, `DD` and `D`. From render version 36 a Swedish post card without a `date_format` uses `long` ("3 april 2027")                                                                                                                                            |
| `time_zone`                | string   | Where the business is (an IANA zone such as `Europe/Oslo`): decides which day and hour it is there, for "today", "open now" and dated snippets. Opening hours are shown exactly as typed. Always set: new sites get the usual zone for their language (Swedish Europe/Stockholm, Norwegian Europe/Oslo, Danish Europe/Copenhagen, Finnish Europe/Helsinki, British English Europe/London; otherwise Europe/Stockholm); `null` resets it to that |
| `content_widths`           | object   | The shared `narrow`, `normal` and `wide` content widths in px (render version 14); defaults 672, 1040 and 1280                                                                                                                                                                                                                                                                                                                                  |
| `motion`                   | string   | `full` (default) or `reduced`: reduced turns off entrance animations, carousel autoplay, background and hero videos, moving rows, counting figures and scroll films for every visitor (render version 14)                                                                                                                                                                                                                                       |
| `sitewide_noindex`         | boolean  | Emit `noindex` on every HTML page; `sitewide_nofollow` (boolean) adds `nofollow`                                                                                                                                                                                                                                                                                                                                                                |
| `scripts_head`             | string   | Trusted markup/scripts inserted in `<head>`                                                                                                                                                                                                                                                                                                                                                                                                     |
| `scripts_body_end`         | string   | Trusted markup/scripts inserted before `</body>`                                                                                                                                                                                                                                                                                                                                                                                                |
| `custom_css`               | string   | Site-wide CSS                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `render_version`           | integer  | Platform render version; see [Render versions](#render-versions)                                                                                                                                                                                                                                                                                                                                                                                |
| `handover`                 | object   | Handing the site over: checklist, start page and structure lock; see [`handover`](#handover-object)                                                                                                                                                                                                                                                                                                                                             |

An empty string clears `default_og_image`, `twitter_handle` and `staging_url`;
`null` does too. `staging_url` is stored on the site rather than in versioned
settings, so a branch cannot reroute it: it is written the same way whichever
`version` you pass, and trailing slashes are dropped.

### Header while scrolling

`header_behavior` decides what the site header does while a visitor scrolls.
It applies to the header partial on every page, also in previews.

| Value                 | Behaviour                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `static` (default)    | The header scrolls away with the page. Nothing is added to the published pages.                                                                  |
| `sticky`              | The header stays at the top of the window.                                                                                                       |
| `reveal_on_scroll_up` | The header hides while the visitor scrolls down and returns on the first scroll up. Keyboard focus in the header and an open menu keep it shown. |

Once the page has scrolled past the header, a returning `reveal_on_scroll_up`
header is compact: it carries `data-header-compact`, and its Navigation menu
opens from the menu button at every width, not only below the menu's collapse
width. Style the compact state in custom CSS or a Style, for example to hide a
secondary link row: `header[data-header-compact] .my-header-links { display: none; }`.
Visitors who prefer reduced motion get no slide animation.

### Stylesheets

`stylesheet_delivery` decides where a published page gets the CSS every page
shares: the platform's styles, the block styles and the Site's styles
(see [Shared stylesheets](../../guides/customer-publishing/#shared-stylesheets)).
It needs admin permission, like the other **Advanced** settings.

| Value             | Behaviour                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files` (default) | Each page links three stylesheet files. A visitor downloads them once and every later page loads only its HTML.                                                                             |
| `inline`          | The same CSS is in a `<style>` in each page. A first visit needs no stylesheet request before the page is drawn; every page is larger, and the CSS is downloaded again with each page read. |

Choose `inline` for a Site where most visitors read one page, such as a landing
page; keep `files` where visitors read several. The pages look the same either
way and previews do not change. The setting applies from the next publication,
on every organization build engine, and to Sites on render version 37 or later:
before that the CSS is in each page already. `null` or `files` restores the
default. Portal: **Settings → Advanced → Stylesheets**.

### AI crawlers

`ai_crawler_policy` states the site's preference for AI crawlers. It uses the
[Content Signals](https://contentsignals.org) vocabulary that Cloudflare uses
for its managed robots.txt, so the site and a Cloudflare zone describe the same
choices in the same terms.

| Value         | robots.txt and `Content-Signal` header  | Disallowed user agents                                                                                                                                                                                 |
| ------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `allow_all`   | Nothing is added (the default)          | None                                                                                                                                                                                                   |
| `no_training` | `search=yes, ai-input=yes, ai-train=no` | Training-only crawlers: GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot, Bytespider, meta-externalagent, cohere-training-data-crawler, AI2Bot                                             |
| `block_all`   | `search=yes, ai-input=no, ai-train=no`  | The training crawlers, plus AI search and user agents: OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User, DuckAssistBot, MistralAI-User, meta-externalfetcher |

- Googlebot, Bingbot and Applebot are never listed. They also index the site
  for ordinary search, and blocking them removes it from search results.
- The signal goes into the `User-agent: *` group of `/robots.txt`, after your
  own `robots_txt` text is applied. A group you wrote for an agent yourself
  wins: the policy does not add a second group for it.
- Published Cloudflare Pages sites also send a `Content-Signal` response header
  with the same value. Hosts that ignore the `_headers` file, such as a
  self-hosted export served elsewhere, get the robots.txt lines only.
- `null` resets the setting to `allow_all`. An Extension credential cannot
  change it.

robots.txt is a request that well-behaved crawlers follow, not access control.
A Cloudflare zone can also have its own AI bot policy, which Cloudflare enforces
at the edge regardless of robots.txt. If the zone blocks training crawlers,
Cloudflare also blocks crawlers that do both search and training, such as
Googlebot, which can remove the site from search. Keep the zone policy and this
setting consistent, and turn off Cloudflare's managed robots.txt if you want
the site's file to be the only one. The change applies when the site is
published again.

### Form submission retention

`form_submission_retention_days` (integer 30–3650, or `null`) sets how long
completed form submissions are kept. It is off by default: `null` keeps them
until someone deletes them. With a value, each completed submission is deleted
that many days after it was completed, on every form of the site, including
submissions received before you set it; those already older are deleted at once
and cannot be restored. The response reports
`form_submission_retention: { updated, deleted }`. Setting `null` again stops
further deletion. Like `staging_url`, the value is stored on the site, not per
version, and `read_site_settings` returns it with the other settings.

Only a site administrator can change it. Extension credentials receive HTTP 403
even with `content:write`. In the portal, set it under **Forms → Submission
retention**. See [Forms privacy and retention](../../apps/forms/#privacy-and-retention).

### `handover` object

`handover` prepares the site for the people who edit it: a checklist, the page
they start on and an optional structure lock. The portal sets it under
**Settings → Access & AI → Manage handover**; see
[Hand a site over](../../guides/handover/).

```json
{
  "handover": {
    "lock_structure": true,
    "start_page": "home",
    "checklist": [
      {
        "id": "photos",
        "label": "Replace the sample photos",
        "href": "/app/sites/bistro/media"
      },
      { "id": "domain", "label": "Connect the domain", "done": true }
    ],
    "handed_over_at": "2026-11-07T12:00:00Z"
  }
}
```

| Field            | Type    | Description                                                                                                                                                 |
| ---------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lock_structure` | boolean | People without design rights change text and images but not the blocks, their order or types, page templates or pages                                       |
| `start_page`     | string  | Id of a page of the site that the start view opens first                                                                                                    |
| `checklist`      | array   | Up to 40 items: `id` (lowercase letters, digits, `-` and `_`), `label` (up to 200 characters), optional `done` and `href` (a portal path starting with `/`) |
| `handed_over_at` | string  | ISO date when the site was handed over; absent while it is being built                                                                                      |

The object is **replaced as a whole**, not merged like `fonts`: send the
complete checklist each time. `null` removes the handover, which also unlocks
the structure. An unknown key, a bad item or a `start_page` that is not a page
of the site answers 400 with the problems in `details.errors`.

Writing it needs design rights: an administrator, or a builder of the site's
Organization. Editors and clients with a shared site are refused with 403.
An app installation writes it only with the `site:handover` scope, which reads
the settings (`GET`) and writes the `handover` key and nothing else; any other
key in the same request is refused with 403. `content:write` alone cannot set
it.

While `lock_structure` is on, every write that adds, removes, moves,
duplicates or retypes blocks, applies a page template, or creates or deletes
pages answers `403` with `{ "error": "The site's structure is locked; you can
edit text and images.", "code": "structure_locked" }` for anyone without
design rights. Content edits save as usual.

## `get_site_handover`

Reads the site's [handover](../../guides/handover/): `checklist`,
`start_page`, `lock_structure`, `handed_over` and `handed_over_at`, with
`progress` (`{ "done": 1, "total": 2 }`). `exists` is `false` when no handover
is set. Read permission is enough; pass `version` to read a branch.

## `set_site_handover`

Changes the handover with the same rules as the portal's Handover editor:
it needs design rights (an administrator or builder), and Core validates the
object as described for the [`handover` object](#handover-object). Unlike
`update_site_settings`, only the fields you pass change:

| Argument         | Description                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| `checklist`      | The complete list, replacing the stored one (at most 40 items, each with `id`, `label`, `done`, `href`) |
| `start_page`     | A page id of the version; `null` clears it                                                              |
| `lock_structure` | Turns the structure lock on or off                                                                      |
| `action`         | `save` (default), `hand_over`, `reopen` or `remove`                                                     |
| `version`        | The branch to write; omit for main                                                                      |

`hand_over` saves the handover and sets `handed_over_at` to now; `reopen`
removes `handed_over_at` and keeps the rest; `remove` deletes the handover and
unlocks the structure, and takes no other fields. The structure lock applies
as soon as `lock_structure` is saved, whether or not the site is marked as
handed over. Agents confirm with the user before they lock the structure, hand
the site over or remove the handover.

```json
{
  "action": "hand_over",
  "lock_structure": true,
  "start_page": "home",
  "checklist": [
    { "id": "photos", "label": "Replace the sample photos", "done": true },
    { "id": "domain", "label": "Connect the domain" }
  ]
}
```

### `organization` object

Site-wide Organization structured data, emitted as JSON-LD on every page. The
object replaces the stored value as a whole; send `null` (or empty values) to
remove it.

| Field     | Type     | Description                                         |
| --------- | -------- | --------------------------------------------------- |
| `name`    | string   | Organization name                                   |
| `logo`    | string   | Absolute logo URL                                   |
| `same_as` | string[] | Profile URLs (LinkedIn, X, Facebook, …) as `sameAs` |

```json
{
  "organization": {
    "name": "Acme Studio",
    "logo": "https://media.example.com/logo.png",
    "same_as": ["https://www.linkedin.com/company/acme"]
  }
}
```

### `colors` object

| Field          | Default   | Description                                              |
| -------------- | --------- | -------------------------------------------------------- |
| `primary`      | `#2563eb` | Main brand colour                                        |
| `secondary`    | `#1e293b` | Supporting colour                                        |
| `accent`       | `#f59e0b` | Pop colour for CTAs                                      |
| `background`   | `#ffffff` | Page background                                          |
| `surface`      | `#f8fafc` | Card/panel background                                    |
| `text`         | `#0f172a` | Main body text                                           |
| `text_light`   | `#64748b` | Muted text                                               |
| `on_primary`   | unset     | Text colour on primary; unset is automatic. See below.   |
| `on_secondary` | unset     | Text colour on secondary; unset is automatic. See below. |
| `on_accent`    | unset     | Text colour on accent; unset is automatic. See below.    |

`primary` through `text_light` take a CSS colour: hex (`#rgb`, `#rrggbb`, with
or without alpha), `rgb()`/`rgba()`, `hsl()`/`hsla()` with plain numbers or
percentages, a basic colour name such as `white` or `navy`,
`var(--color-…)` or `color-mix()` of those. Any other value is refused with
`400`, in the portal, the API and the chat. A value stored before this check
that is not a colour renders as if it were missing.

#### Own palette colours

From render version 23, `colors` can hold colours of the site's own, such as
`{ "blush": "#f5d0d0", "dark_rose": "rgb(120, 20, 60)" }`. Each is written as
`--color-<key>` (underscores become dashes: `--color-dark-rose`), and colour
fields of blocks and site styles accept the bare name: a section background
`"blush"` shows that colour. A key must be lowercase letters, digits and
underscores, and may not be a CSS colour name such as `teal` or `border`, or a
theme colour; the value must be a CSS colour. `null` removes one. Before
render version 23 such colours are not written and their names show nothing.

### Text on theme colours

Buttons, badges, tabs, call-to-action sections and styles using the
`on_primary`, `on_secondary` or `on_accent` colour tokens put text on a theme
colour. By default that text is near-black (`#111827`) or white, whichever
reads better: chosen by [APCA](../styles/#readable-text) from render version 8,
by the WCAG 2 contrast ratio before. In the portal, **Settings → Colors → Text
on primary/secondary/accent** shows the colour in use with both measures.

To use a brand's own choice, choose a colour there or send a hex colour
(`#rgb` or `#rrggbb`) through `update_site_settings`; `null` returns to the
automatic choice:

```json
{ "colors": { "secondary": "#00a19c", "on_secondary": "#ffffff" } }
```

A chosen colour applies on every render version and is published with the
site. Use it instead of custom CSS. When the palette or render version
changes, the response lists `on_colors` with each text colour, its APCA Lc and
WCAG 2 ratio. A chosen colour below APCA Lc 60, the minimum for button text
(16px at weight 600), is kept and returned as a warning with both measures,
together with the automatic alternative.

### `fonts` object

| Field          | Default   | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `heading`      | `"Inter"` | Heading font family: a catalog (Google Fonts) family, a family in the site's [Fonts library](../fonts/#the-fonts-library) or a font service, or `system`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `body`         | `"Inter"` | Body font family                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `mono`         | unset     | Code and preformatted text; unset uses the system monospace stack. An empty value or `null` clears it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `display`      | unset     | Large headings and heroes (render version 15); unset uses the heading family. `null` clears it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `accent`       | unset     | Eyebrows and quotes (render version 15); unset uses the body family. `null` clears it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `load`         | unset     | Weights and italics to load per role beyond those the site uses (render version 15; from 17 the site's CSS counts as use too), such as `{ "body": { "weights": [300], "italic": [400] } }`. See [weights in use](../fonts/#weights-in-use). `null` clears it                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `services`     | unset     | Up to four font services loaded from their CDN: Adobe Fonts kits and Bunny Fonts or Fontshare stylesheets, each with the `families` it defines. See [Adobe Fonts, Bunny Fonts and Fontshare](../fonts/#adobe-fonts-bunny-fonts-and-fontshare). `null` clears it                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `size_base`    | `16`      | Base font size in px: a number from 12 to 24                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `smoothing`    | unset     | `auto` (browser default) or `antialiased`. Unset is `auto` from render version 6 and `antialiased` before it. `antialiased` draws thinner text on macOS and can suit light text on a dark background; `null` clears it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `heading_wrap` | unset     | How H1 to H4 break into lines: `balance` (unset; lines of similar length from render version 14, so no line ends with one word alone) or `wrap` (each line filled before the next, as on most websites). Choose `wrap` to keep a migrated site's headings breaking at the same words as the source. A heading style's own `text-wrap` still wins; `null` clears it                                                                                                                                                                                                                                                                                                                                          |
| `delivery`     | unset     | `self_hosted` (unset) or `google`. Self-hosted: Typeroll copies the theme's font files from Google Fonts while preparing each publication and publishes them on the site's own origin, so a visitor's browser never contacts Google, including before any consent choice, and no build engine needs network access for them. A failed copy is retried; if Google stays unreachable, the previous publication's identical fonts are reused, and otherwise the publication stops with `theme_fonts_unavailable` before anything changes. `google` loads the fonts from the Google Fonts CDN, which sends each visitor's IP address to Google. Editor previews still load fonts from Google. `null` clears it. |

Styles and blocks choose a role, never a family. Find families with
[`search_fonts`](../fonts/#search_fonts) and set the roles with
[`set_site_fonts`](../fonts/#set_site_fonts) or this `fonts` object; the
response warns about a family that is not in the catalog, the Fonts library
or a font service. `font_plan` cannot be set: a publication derives it.

Use exact Google Fonts family names, such as `Plus Jakarta Sans`. A self-hosted
publication serves `/_typeroll/fonts/fonts.css` and the font files under
`/_typeroll/fonts/`. A family Google does not serve is skipped without an error,
and the browser falls back to the next font in the stack; `system` and local-only
families such as Arial copy nothing. To verify, open `fonts.css` on the published
site: it should contain `@font-face` rules for each chosen family, and every
font file it names should return 200.

### `typography` and `design_scales`

Available in Core 0.2.114 / MCP 0.45.85. Render version 10 provides fluid defaults.
In **Site settings → Design**, preview your saved role styles and unsaved scale
controls at 375, 768 and 1280px before saving.

| Setting                    | Default | Range / purpose                                 |
| -------------------------- | ------- | ----------------------------------------------- |
| `typography.ratio_mobile`  | `1.2`   | 1.1–1.5; narrow-screen heading scale            |
| `typography.ratio_desktop` | `1.25`  | 1.1–1.5; wide-screen heading scale              |
| `typography.rhythm`        | `1`     | 0.5–2; spacing and proportional heading margins |
| `typography.line_length`   | `65`    | 40–90 characters, or `"none"`; prose measure    |

`typography.line_length: "none"` removes the reading measure: prose fills its
column (`--measure-prose` is `100%`), for templates that set their own text
columns.

Set these fields at the top level of `update_site_settings` alongside `fonts`.
`design_scales.type_size`, `.space` and `.leading` customize named steps.
A length step accepts a length, a bounded `clamp`, or a responsive map.

Both objects are merged into the saved value, so a write changes only the
controls it names: `{"typography": {"line_length": "none"}}` keeps the saved
ratios and rhythm. `typography` merges per control and `design_scales` per
scale step; a responsive map is one step's value and replaces that step's
previous value. Set a control or a step to `null` to return it to the platform
default, a whole scale (`"space": null`) to reset that scale, and
`"typography": null` or `"design_scales": null` to reset every override.

```json
{
  "typography": {
    "ratio_mobile": 1.2,
    "ratio_desktop": 1.25,
    "rhythm": 1,
    "line_length": 65
  },
  "design_scales": {
    "space": {
      "lg": {
        "mobile": "1.5rem",
        "desktop": "clamp(1.5rem, 1rem + 1vw, 2.5rem)"
      }
    }
  }
}
```

Role styles must refer to steps such as `2xl` and `lg` to follow the scale.
Existing fixed sizes and explicit part styles keep their precedence. Upgrading
a render version does not overwrite saved styles. See [Design tokens](../../guides/design-tokens/)
for the step names, accepted syntax and migration procedure.

### `contact` object

| Field     | Description                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `email`   | Contact email address                                                                                                                                             |
| `phone`   | Phone number                                                                                                                                                      |
| `address` | Postal address: a plain string, or an object with `street_address`, `postal_code`, `address_locality`, `address_region` and `address_country` for structured data |

### `social` object

| Field       | Description         |
| ----------- | ------------------- |
| `instagram` | Instagram URL       |
| `facebook`  | Facebook URL        |
| `linkedin`  | LinkedIn URL        |
| `x`         | X (Twitter) URL     |
| `youtube`   | YouTube channel URL |

Full `https://` URLs are added to the home page's Organization structured data
as `sameAs`; other values are ignored there.

### `cookie_consent` object

The native consent banner is configured through the same bearer-authenticated
settings route and MCP tool:

```json
{
  "cookie_consent": {
    "enabled": true,
    "text": "We use optional cookies.",
    "privacy_policy_url": "/privacy/",
    "scripts_necessary": "",
    "scripts_optional": "<script>startAnalytics()</script>",
    "reload_after_consent": false,
    "manage_button": "footer",
    "labels": {
      "title": "Cookies auf dieser Website",
      "accept_all": "Alle akzeptieren"
    }
  }
}
```

The banner's heading, buttons, privacy link and settings label follow the
page language (`Page.language`, otherwise the site `language`) in the 50
languages listed under [built-in interface text](../blocks/library/#built-in-interface-text),
for example French, Japanese, Arabic and Chinese, otherwise English. The default `text`
follows the same rule. A publication for another language reports the wording
that falls back to English in its job `warnings`. Set `labels` only to replace that wording, for example for another
language. Its keys are `title`, `reject`, `necessary`, `accept_all`,
`privacy_link`, `manage` (the accessible name of the floating button that
reopens the banner), `manage_button` (its visible text, "Cookies" by
default) and `footer_link` (the text of the footer link that reopens it,
"Cookie settings" by default, "Cookie-inställningar" on Swedish pages).
Values are plain text of at most 120 characters,
and blank values use the built-in wording. `labels` is replaced as a whole.

#### Reopening the banner

Visitors must be able to change or withdraw their choice as easily as they
gave it, so the banner always needs a way back. `manage_button` decides what
Typeroll renders for that:

- `"footer"` (the default from render version 19): a small "Cookie settings"
  link at the end of the site footer, inside its `<footer>` element. It takes
  the footer's text colour and font, so it reads on light and dark footers,
  and site CSS restyles it through `.tr-consent-footer-link` without
  `!important`. A footer that already links to `#cookie-settings` or has an
  element with `data-tr-open-consent` gets no second link, so a site's own
  link keeps its look. A preview without a footer partial has no footer and
  shows the floating button instead.
- `"floating"` (the default before render version 19): the "Cookies" button
  fixed bottom-left.
- `"none"`: neither, for example where the site places its own control. The
  site then links to the banner itself.

Any link to `#cookie-settings` opens the banner: a footer menu item
(`type: "url"`, `href: "#cookie-settings"`, label "Cookie settings"), a link
in a Navigation links block or in footer HTML. No extra attribute is needed.
A page opened at `#cookie-settings`, such as `/privacy/#cookie-settings`,
shows the banner as well. Any element with `data-tr-open-consent` also opens
it. Without the banner the link does nothing.

```json
{ "cookie_consent": { "manage_button": "floating" } }
```

keeps the floating button on render version 19 and later.

A write that leaves the banner on with `manage_button: "none"` while no
header, footer or other partial and no menu has a `#cookie-settings` link or
`data-tr-open-consent` element returns the warning
`cookie_reopen_link_missing`; the publication's job `warnings` repeat it.
`null` restores the render version's default: `"footer"` from render version
19, `"floating"` before. An explicit `"footer"` or `"floating"` applies on
every render version.

The object is shallow-merged, so omitted fields keep their saved values. In a
signed hosted preview the banner and optional-script gate work, but the frame
has an intentionally opaque origin: the choice is held in memory for the
current preview document and resets on reload/navigation. A published build
uses the normal `tr_consent` cookie.

#### Styling the cookie banner

The banner's parts carry classes for site CSS: `.tr-consent` (the overlay),
`.tr-consent__panel`, `.tr-consent__title`, `.tr-consent__body`,
`.tr-consent__link`, `.tr-consent__actions`, `.tr-consent__btn` with
`--ghost` and `--primary`, `.tr-consent__manage` (the floating button that
reopens it; to remove it, set `manage_button` to `"footer"` or `"none"` rather
than hiding it in CSS) and `.tr-consent-footer-link` (the paragraph holding the
footer link). It takes `--color-primary`, `--font-body` and `--font-heading`
from the theme. From render version 16 its styles sit in a cascade layer, so a
class rule such as `.tr-consent__title { font-weight: 700 }` changes it
without `!important`. In version 16 a bare element rule in site CSS (`h2`, `p`,
`button`) also reaches the banner; from version 17 such rules no longer do,
and only rules that name the banner's classes restyle it.

#### Embeds behind the banner

A `core/embed` block with `consent: "optional"` waits for the same answer as
`scripts_optional`: its HTML and JavaScript load only after "Accept all", and
a note with a button that reopens the banner shows until then. The button uses
the `manage` label. See
[embeds that wait for cookie consent](../blocks/parts/#embeds-that-wait-for-cookie-consent).

### `language_sections` array

One site can serve several languages from language folders. Each section names
a language and its home page (its path prefix), and can override the tagline,
the fallback description and the cookie banner's `text`, `labels` and
`privacy_policy_url` for pages in that language:

```json
{
  "language_sections": [
    {
      "language": "sv-SE",
      "home_path": "/sv/",
      "cookie_consent": { "privacy_policy_url": "/sv/cookies/" }
    }
  ]
}
```

`language` is a BCP 47 tag other than the site `language`; `home_path` starts
and ends with `/` and is not `/`. Pages belong to a section through
`Page.language`. The section also gives them a home crumb linking to
`home_path` and a 404 page at `<home_path>404.html`. The list is replaced as a
whole, and `null` clears it. See
[Several languages on one site](../../guides/multilingual-sites/).

## Trusted scriptable fields

`scripts_head`, `scripts_body_end`, `custom_css`, and the consent script fields
are readable and writable through v1/MCP for a caller with admin permission on
the site — the same people who can change them in the portal. They are
deliberately trusted, audit-logged surfaces. The chat assistant inside the
portal does not expose them, so a normal editor conversation cannot inject
JavaScript. Review these values like deployed code and redeploy after a change.

### Where `custom_css` loads

Published pages and previews load head CSS in the same order: theme tokens,
content-well rules, block CSS, `custom_css`, the page's own custom CSS, and
then the site template's base stylesheet (reset and global rules). The base
stylesheet defines `:root` tokens such as `--container-narrow`, spacing and
radius values, and the default `body` font and line-height. Because it loads
last, a bare `:root { … }` or `body { … }` rule in `custom_css` does not override
those values; use a more specific selector such as `html:root { … }` or a class
on your own markup.

## `get_site` / `list_sites`

`get_site` returns site metadata (ID, name, slug, domain, language,
`ai_scripts_enabled`, `lifecycle`, `kind`) plus a `urls` object.
`lifecycle.status` is `active` or `archived`; see
[Archive and restore](#archive_site--restore_site). `kind` is `site` for an
ordinary site or `demo` for a [demo site](../../guides/demo-sites/).
`list_sites` returns all sites in your account, each with its `kind`. Pass
`kind: "demo"` or `kind: "site"` to list only one of them. Over REST:
`GET /api/v1/sites`, optionally with `?kind=demo` or `?kind=site`; another
value answers `400` with code `invalid_kind`. Without `kind`, every site is
listed, as before.

The AI agent uses these to confirm which site it's working on before making changes.

### What the list says about each Site

Each entry of `GET /api/v1/sites` (`list_sites`) also carries:

| Field             | Meaning                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `can`             | `{ write, publish, media, assistant }`, each `true` or `false`: what you may do on the Site now. `write` is changing content and settings, `publish` is `trigger_deploy`, `media` is uploading files, `assistant` is talking to the built-in assistant (a personal connection only).                                    |
| `content_types`   | Only for a person limited to some content types: the types whose pages they change. `can.write` is then `false`, and `can.publish` is `true` when they were given `publish`: the deploy still refuses while a saved change is outside their types.                                                                      |
| `access_group`    | With an external access provider: `{ id, name, default }`, the Site's [access group](../organization/#access-groups) (a workspace, where the provider calls it that). `name` is `null` for an API key, which carries no person to ask. `null` without a provider, and for a Site shared in from another Organization.   |
| `pending_changes` | `{ state, count, last_publication }`. `state` is `never_published`, or `unknown` for a Site that has a publication. `count` is always `null` here: counting compares everything saved with the publication, which `get_publication_impact` does for one Site. `last_publication` is `{ id, content_cutoff }` or `null`. |

`can` is answered by the same checks the routes make, so a `false` here is a
`403` there. An archived Site, and one being transferred, answer `false`
throughout; a read-only token answers `false` throughout.

Beside `sites` the answer has `organizations`: the Organizations you work in
(for an API key, its own), each as
`{ id, name?, role?, can_create_sites, access_group_label? }`.
`can_create_sites` is what `create_site` would answer there now.
`access_group_label` is the provider's word for an access group. An
Organization where you are only a site member is not listed.

### Is my site live?

Read `urls.production` from `get_site`. Non-null means a custom domain is
verified and serving; null means the site is still on its Typeroll subdomain.

There is no site-level "status" field. Until 0.31.0 one was set
when the site was created and never updated afterwards, so it reported live sites
as "planning" forever. It was removed rather than left to mislead. For "has
anything shipped", use `list_deploys`.

## `create_site`

Bootstraps a whole new site that publishes through the Organization's
[publishing setup](../../guides/customer-publishing/). Over REST this is `POST /api/v1/sites`. It accepts these fields and
answers `400` naming any other field:

| Field          | Required | Meaning                                                                                                                                                                                                                                                                                                                 |
| -------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`         | yes      | Display name.                                                                                                                                                                                                                                                                                                           |
| `id`           | no       | Site id: 3–48 lowercase letters, digits and `-`, such as `lakeside-cafe`. Used exactly; `409` with code `site_id_taken` when the Organization already has it. Without it, the id is the kebab-case name, with a random suffix when that is taken.                                                                       |
| `domain`       | no       | Real hostname, such as `lakesidecafe.se`. Saved as the future website host in Publishing domains; it is not live until a verified publication switches traffic.                                                                                                                                                         |
| `language`     | no       | Content language as a BCP 47 tag, such as `sv` or `nl-BE`, checked like `update_site`'s. Sets `<html lang>` from the first build. Default: the template's language, else `en`.                                                                                                                                          |
| `kind`         | no       | `demo` creates a [demo site](../../guides/demo-sites/), listed apart from the ordinary sites until [promoted](#promote_demo_site). Default `site`. Another value answers `400` with code `invalid_kind`.                                                                                                                |
| `from`         | no       | Start from a template instead of the blank starter: `{ "site_id": "…", "version": "…" }`, `{ "collection_entry": "…" }` or `{ "package": { "data_base64": "…" } }` / `{ "package": { "source_url": "https://…" } }`. See [Start a site from a template or another site](#start-a-site-from-a-template-or-another-site). |
| `options`      | no       | With `from`: `{ "design": "full" \| "styles" \| "content", "fonts": false, "font_licence_confirmed": true, "allow_scripts": true }`. `design` defaults to `full`.                                                                                                                                                       |
| `access_group` | no       | With an external access provider: the [access group](../organization/#access-groups) the Site joins, one where you may create Sites (`list_access_groups`), or `null` for the default group. Default: your default group, else the first you may create Sites in.                                                       |

```
Create a new site called "Lakeside Cafe" in Swedish for lakesidecafe.se.
```

The answer is `201` with the new site's `id`, `name`, `domain`, `language`,
`kind`, `access_group` (`null`: the default group) and `urls`.

Requires an **org-scoped** API key. A site-scoped key can only reach the one site
it was issued for, which is the point of the distinction — see
[Install the MCP Server](../../getting-started/mcp-server/).

To start from a WordPress migration or an AI site plan instead of a blank Site,
use `create_site_and_migrate` or `create_site_and_plan` — two more options
on the portal's **New site** page. See
[Organization, access and workflow tools](../organization/#create-a-site-with-its-first-workflow).

### Start a site from a template or another site

A new Site can start from a whole-site [package](../packages/) instead of the
blank starter: a `.typeroll` file, a `package` entry of the
[organization collection](../collection/), or another Site of the same
Organization. In the portal, use **Start from a template or another site** on
the **New site** page. With MCP, pass one of `from_site_id` (with an optional
`from_site_version`), `from_collection_entry`, `from_package_base64` or
`from_package_url` to `create_site`:

```
Create a new site "Harbor Bakery" as a copy of the site corner-bakery.
```

A package belongs to no Organization, so a template you bought works like
your own. Another Site is copied as a whole-site package built for the copy:
its media files are read and stored again in the new Site's own Media
library, so the two Sites never share files.

**Copied:**

- Pages: block pages, HTML pages and the records of every Content type, with
  their ids, addresses, status, fields and SEO settings, and the Content types.
- The header, the footer and the other global blocks; menus with their items.
- Styles (created with their ids, never mapped to "nearest" ones), block
  types, block templates and Page templates.
- Site fields with their values.
- Media, into the new Site's library. Images a template marks as demo content
  stay marked; the Site's [readiness report](../../guides/launch-checklist/)
  lists them for replacement before publication.
- With `design` `full` (the default for a new Site): the element styles,
  colours, typography, scales, content widths and font roles. Uploaded font
  files only with `font_licence_confirmed: true`, the creator's confirmation
  that the font licence allows use on the new Site; `fonts: false` leaves them
  out. `styles` takes the template's styles in the default look; `content`
  only the content and the styles it uses.
- From another Site, also: its settings that are content (tagline, logo,
  icons, contact and social details, SEO defaults, language sections, Site CSS
  and display settings), forms without their actions, and live snippets (the
  first publication writes their live files). The time zone and render
  version follow the source.

**Never copied:** domains and domain declarations, publishing, hosting and
build settings, API keys, shares, app installations and their settings, form
actions (email notifications, webhooks, app endpoints) and other credentials,
integrations, custom and tracking scripts (also those of the cookie banner),
font service kits, the custom `robots.txt`, sitewide noindex and nofollow,
external routes, redirects, deploy history and revisions. Each app the source
Site uses is named in `started_from.warnings`, to install on the new Site.

The new Site's language is the request's `language`, else the template's.
A home page, header, footer and the primary and footer menus are created
only where the template has none; `started_from.defaults` lists them.

Rules:

- `from.site_id` must be a Site of your own Organization that you may read; a
  Site shared in from another Organization is refused with `404`
  `site_source_not_found`, like a Site that does not exist.
- `from.collection_entry` follows the collection rule: an owner,
  administrator or builder of the Organization. Only `package` entries (whole
  Sites) qualify; others answer `400` `package_not_a_site`, as does a package
  of templates rather than a whole Site.
- A package whose signature does not match its contents is refused with
  `422` `package_signature_invalid`. Font files without the licence
  confirmation answer `400` `font_licence_required` before anything is created.
- A source that adds JavaScript (block type scripts, embed code) answers
  `400` `package_scripts_confirmation_required` with the scripts in
  `details.scripts`. Show them to the person and repeat with
  `allow_scripts: true` only if they trust the source.
- If the import fails after the Site was reserved, the half-created Site is
  removed again and the error says so (`site_create_failed`, or the import's
  own code, with `details.site_removed`).

The answer adds `started_from`: `kind` (`site`, `collection_entry` or
`package`), `source`, the import `report` (what was created and reused),
`defaults` and `warnings`. Show the warnings to the person who asked.

## `update_site`

Changes a site's name, slug, language or `ai_scripts_enabled`. Over REST this
is `PATCH /api/v1/sites/{siteId}`. Changing `slug` requires admin permission on
the site (`403` otherwise). Name and language need write permission. The PATCH
writes only the fields it names; other fields of the site are left as they are.

`domain` is read-only here. A `domain` in the PATCH body is refused with `400`
and code `domain_not_writable`; attach or remove a domain with `add_domain` and
`remove_domain` (`/api/v1/sites/{siteId}/domain`), which run the domain
lifecycle checks. Removing the domain changes what is live, so `remove_domain`
needs the `publish` capability on top of admin permission. `get_site` still returns the current `domain`. `kind` is
read-only too (`400`, code `kind_not_writable`): a demo site becomes an
ordinary site only with [`promote_demo_site`](#promote_demo_site).

The slug is a URL-stable identifier, uniqueness-checked within the
Organization. Changing it changes no hosting or DNS: website and media hosts
are managed in [Website and media domains](../../publishing/domains/).

### Allow AI to write block scripts

`ai_scripts_enabled` is the portal's **Settings → Access & AI → AI block scripts → Allow AI to write
block scripts** toggle. It decides whether the in-portal chat assistant may write
block JavaScript (`script` on a custom block type, `js` on `core/embed`). Setting
it requires admin permission, exactly as in the portal:

```json
{ "ai_scripts_enabled": true }
```

The toggle does not limit API keys or MCP. Those always write block JavaScript
under the key's own authority, as a site editor can in the portal's block-type
editor, and every write is recorded in the API audit log. Extension installation
credentials are the exception: they cannot add or change block JavaScript (see
[permissions](../../extensions/manifest/#available-scopes)). See
[Blocks](../blocks/).

## `promote_demo_site`

Makes a [demo site](../../guides/demo-sites/) an ordinary site, the same
action as **Make it a website** on the site's overview in the portal. Only the
kind changes: pages, publications, domains, access and API keys stay as they
are, and the site moves from **Demo sites** to **Sites** on the dashboard. It
cannot be undone.

- It needs the same permission as `archive_site`: an admin of the organization
  that owns the site. A key that reaches the site through a share is refused.
- An archived demo site is refused with HTTP 409 until it is restored.
- It is idempotent: an ordinary site answers `promoted: false`.
- A demo publishes links to pages it does not have yet as
  [planned links](../../guides/publication-validation/#demo-sites-planned-links).
  An ordinary site does not: its next publication fails on such a link
  (`internal_target_missing`), so build or remove those pages first.

Over REST: `POST /api/v1/sites/{siteId}/promote`, with no body. The answer is
`{ "site": "…", "kind": "site", "promoted": true }`.

## `archive_site` / `restore_site`

Archive a site you are finished with, or bring an archived site back — the same
actions as **Settings → Archive this site** and **Restore this site** in the
portal. See [Archive a site](../../guides/archive-a-site/) for what archiving
does.

- `archive_site` takes an optional `reason`. It is refused with HTTP 409 while a
  custom domain is live or verified on the site. When that domain already moved
  elsewhere, `release_publishing_domain` releases it (see below).
- `restore_site` makes the site accept changes and publishing again.
- Both are idempotent and require an admin of the organization that owns the
  site: a site API key, or an organization key of the owning organization. A key
  that reaches the site through a share is refused, however much access the
  share grants.

Over REST: `POST /api/v1/sites/{siteId}/lifecycle` with
`{ "action": "archive", "reason": "…" }` or `{ "action": "restore" }`, and
`GET /api/v1/sites/{siteId}/lifecycle` for the current state. The archiving
key is recorded as `api-key:{prefix}`.

## `release_publishing_domain`

Release a custom domain that this site, which publishes through your
organization's accounts, provably no longer serves — the domain moved to another
site or host and the site can no longer publish to let go of it. Fresh checks
must prove that no host the site holds still reaches it, that none is a custom
domain of a Cloudflare Pages project the site published to, and that no
publication is under way; otherwise it is refused with HTTP 409, a code and the
evidence. A 503 `domain_release_incomplete` means a step failed after the
settings were released: call it again to finish. See
[Release a domain the site no longer serves](../../publishing/domains/#release-a-domain-the-site-no-longer-serves).

- `dry_run: true` runs the checks and returns `evidence` and `would_release`
  without changing anything.
- `confirm_website_host` (the website host, for example `example.com`) is
  required to release. `reason` is optional and kept in the release record.
- It clears the site's domain and domain settings, its host claims and runtime
  origins for those hosts, and records the previous values (`release_id`). It
  never changes anything at Cloudflare.
- Same permission as `archive_site`; allowed on an archived site. Sites hosted
  by Typeroll use `remove_domain` instead.

Over REST: `POST /api/v1/sites/{siteId}/publishing/domains/release`.

## `get_site_transfer_inventory` / `create_site_transfer`

Propose moving this site to another Organization. Nothing moves until an owner
or administrator of the receiving Organization accepts it with
`accept_site_transfer` ([Organization tools](../organization/#transfer-a-site-to-another-organization)).
See [Transfer a site](../../guides/transfer-a-site/) for what moves, stays and
is revoked.

- Both take `move_domain`: `true` takes the live domain along
  ([Move a site with its domain](../../guides/move-a-site-with-its-domain/)).
  `create_site_transfer` with `accept: true` also accepts the transfer, when the
  same person runs both Organizations; `hosting_group_id`, `domain_mode` and
  `new_site_id` are then the receiver's choices.
- `get_site_transfer_inventory` takes `target_organization_id` and
  `submissions` (`follow` or `export_then_delete`) and writes nothing. It
  returns `moves`, `stays`, `revoked`, `needs_reconnect`, `backup` (what the
  backup taken before the move holds, that it is kept 30 days after the
  transfer ends, and who may download the submissions in it),
  `removed_from_source` (what is removed from this Organization and when), the site `members`
  who keep access, `documents` per collection, `blockers` (
  `same_organization`, `transfer_pending`, `transfer_in_progress`,
  `site_archived`, `deletion_in_progress`, `domain_release_unfinished`,
  `source_media_storage_unavailable`, `domain_cutover_pending` (a publication
  waits for the approval of a domain change: approve or cancel it first),
  `hosting_migration_in_progress` (the site is moving to another hosting
  account: complete, roll back or cancel that first), `unknown_collection`, `store_cannot_enumerate`), a `digest` and `confirm`, the exact proposal to
  send.
  The receiving Organization is shown only to people who work in it. For
  anyone else the answer carries `target_organization_verified: false` and the
  id in place of the name, and is the same whether or not the id names an
  Organization, so reading an inventory never tells whether an Organization
  exists or what it is called.
- `create_site_transfer` takes `target_organization_id`, `submissions`,
  `confirm_digest` and an optional `reason`. It answers 201 `pending`, and
  refuses a changed site (409 `site_transfer_digest_stale`) and a blocked one
  (409 `site_transfer_blocked` with `details.blockers`; `target_not_found`
  there means the id names no Organization). The receiving
  Organization's owners and administrators are emailed; the proposal expires
  after 14 days.
- Both require an owner of the organization that owns the site, through the
  owner's own MCP connection or personal API token (403
  `owner_authority_required` otherwise).

An agent must show the inventory to the owner and get explicit confirmation of
the site, the receiving Organization and the submissions choice before calling
`create_site_transfer`.

Over REST: `GET /api/v1/sites/{siteId}/transfer?target_organization_id=…&submissions=…`
and `POST /api/v1/sites/{siteId}/transfer` with
`{ "target_organization_id": "…", "submissions": "follow", "confirm_digest": "sha256:…" }`.

## `get_site_deletion_inventory` / `delete_site`

Permanently delete an **archived** site and all its content, in two steps. See
[Delete a site](../../guides/delete-a-site/) for what is deleted, what stays in
your own accounts and every answer.

- `get_site_deletion_inventory` writes nothing. It returns document counts per
  collection and per version, `blockers` (`not_archived`, `domain_serving`,
  `shared_with_other_orgs`, `media_present`, `hosting_service_unavailable`), the
  API keys that are revoked, `untouched` resources in your accounts,
  `also_removed` resources outside Typeroll that deletion also removes (such as
  the Cloudflare Pages project Typeroll created for the site), a `digest` and
  `confirm`, the exact confirmation to send.
- `delete_site` takes `confirm_site_id` (this site's id), `confirm_digest` (the
  inventory's digest) and an optional `reason`. It refuses a different site
  (400 `confirm_site_id_mismatch`), a changed site (409
  `site_deletion_digest_stale`) and a blocked one (409 `site_deletion_blocked`).
  It answers 200 `deleted` with an `audit_id` and, in `pages_project`, whether
  the site's own Pages project was removed or left and why, or 202
  `in_progress` for a large site: call again with the same arguments to
  continue. A 503 with `retryable: true` means a hosting service or Cloudflare
  did not answer and no content was removed: call again.
- Both require an owner of the organization that owns the site, through the
  owner's own MCP connection or personal API token. Administrators, editors,
  organization and site API keys and shares are refused with 403
  `owner_authority_required`.

An agent must show the inventory to the owner and get explicit confirmation for
this site before calling `delete_site`. In the portal, an owner deletes a site
in one step instead, under **Site settings › Advanced › Delete this site**.

Over REST: `GET /api/v1/sites/{siteId}/deletion` and
`POST /api/v1/sites/{siteId}/deletion` with
`{ "confirm_site_id": "…", "confirm_digest": "sha256:…", "reason": "…" }`.

## Exporting your content

**Settings → Advanced → Download content export** in the portal, or
`GET /api/v1/sites/{siteId}/export` with an admin key, downloads your entire
site as a zip of JSON files — pages, partials, block types, content types and
templates, settings, redirects, forms and media metadata. Add `?version=<id>`
to export a branch. The zip holds a manifest with every media URL; the media
files themselves are not included. There is no MCP tool for the full export.

It's a plain, documented shape rather than a proprietary blob: your content is
yours, and this is the door out. It's also the fastest way to hand a site to
another environment, or to snapshot before a large restructuring.

## Render versions

Platform updates never change how an existing site looks on their own. When
Typeroll changes block markup or shared CSS, the change ships as a new numbered
render version. Each site keeps its version until someone upgrades it. New
sites start on the latest version.

- **In the portal:** Settings → Design → Rendering shows the site's version, what newer
  versions change, **Preview with version N** and **Upgrade**. The preview
  opens the site rendered with the new version. Nothing changes until you
  upgrade, and you can return to the previous version.
- **Through MCP or the API:** `read_site_settings` returns
  `render: { version, latest, upgrades }`. `get_preview_link` accepts
  `render_version` for an upgrade preview, and `update_site_settings`
  with `render_version` applies or reverts it. The `tr-upgrade-rendering`
  recipe compares every page with screenshots in the agent before asking you
  to upgrade.

The preview reflects the change at once; the live site changes at the next
deploy. Sites created before render versions existed render with version 1.

| Version | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1       | Baseline: block markup and platform CSS as in Core 0.2.56.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2       | Heading eyebrow and subtitle are grouped with the heading (`<hgroup>`), take named styles and are never faded. A custom class on a heading or button block lands on the `<h2>` or link itself, so `.my-class .block-heading-text` becomes `.my-class`. Text on primary-coloured buttons is black or white, whichever reads better.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 3       | Theme tokens that blocks reference (`--color-bg`, `--color-bg-subtle`, `--color-border`, `--color-secondary-fg`) come from the site palette. Subtle panels such as table headers, code and tabs use the Surface colour instead of a fixed light grey, borders stay visible on dark backgrounds, and text on secondary-coloured buttons is black or white, whichever reads better.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 4       | Lists in core blocks render: accordion items (with **Default open**), pricing plan features and team member social links. An icon without a link no longer sits in an empty link, a team member card is a link only when it has one, and a container set to link without an address renders as a plain container, so icons and cards work inside linked items.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 5       | Multi-step forms: the button reads "Continue" ("Fortsätt" on Swedish sites) on every step but the last, which keeps the form's submit text; a "Back" button returns to the previous step with the answers kept; a step that starts with a form heading no longer also shows its step title. See [Multi-step forms](../forms/#multi-step-forms).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 6       | Text uses the browser's default font smoothing and text rendering. Earlier versions set `-webkit-font-smoothing: antialiased` and `text-rendering: optimizeLegibility` on every page, which on macOS draws dark text on a light background thinner and lighter than other sites at the same weight. Choose **Typography → Font smoothing → Antialiased** (`fonts.smoothing`) to keep the thinner rendering, for example for light text on a dark background; the choice applies on every version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 7       | Video, ratings and carousels: `core/video` embeds YouTube (no-cookie) and Vimeo addresses and plays video files with poster, autoplay, loop, muted, controls and lazy loading; a hero plays a video file as a muted background with a pause button; a testimonial rating shows as stars; carousels get previous/next buttons, dots and optional autoplay with pause. Nothing moves for visitors who prefer reduced motion. See [Blocks](../blocks/library/#video-hero-video-and-ratings-render-version-7).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 8       | Text on primary, secondary and accent (buttons, badges, tabs, call-to-action sections) is black or white by APCA instead of the WCAG 2 ratio. On mid-dark saturated colours such as teal, green or medium blue, near-black text becomes white, which reads better: white on `#00a19c` is APCA Lc 63.9 against Lc 44 for `#111827`. A text colour chosen in `colors.on_*` applies on every version and does not change. See [Text on theme colours](#text-on-theme-colours).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 9       | A container with a shadow (`shadow: "subtle"` or `"header"`) is raised above the blocks after it (`position: relative; z-index: 10`), so the next block's background or image no longer covers the shadow, and menus that open from a shadowed header land above the next block. A sticky container keeps z-index 100. The container becomes the containing block of its absolutely positioned content. The header shadow is `0 2px 6px` instead of `0 2px 5px`. See [Blocks](../blocks/).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 10      | Fluid typography and spacing scales, proportional editorial heading margins, no role margin on component titles or opening headings, and a configurable prose measure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 11      | Editorial headings keep their rhythm inside columns and grids; navigation link groups keep 44px touch targets without an extra vertical gap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 12      | A container with width narrow, normal or wide inside a container that is a column at every breakpoint fills it up to its maximum width and stays centered, instead of shrinking to its content (an archive with one card is as wide as one with many). Column containers carry `data-column-only="true"`; rows are unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 13      | A container that is a column at every breakpoint keeps its children on one line, so a long word, address or inline code no longer widens every child and makes phones scroll sideways. Text paragraphs, list items and headings and Heading blocks break such words; code blocks scroll. `core/navigation_links` takes an optional `group_label`. See [Blocks](../blocks/layouts/#long-words-on-small-screens-render-version-13).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 14      | Platform CSS in cascade layers, so site CSS overrides it without `!important`; responsive defaults for every block (smaller phone headings, shared narrow, normal and wide content widths so blocks of one width line up, components that adapt to narrow cells); built-in labels and dates in the page language; and new options: entrance animation (`motion`), background images and videos behind sections, containers and calls to action, text over images (darkening, plates including glass, a section text position per screen size), a gallery lightbox, a moving logo row and video in several sizes and formats. Site settings `date_format`, `content_widths` and `motion`. See [Blocks](../blocks/library/#motion-background-media-and-story-blocks-render-version-14).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 15      | Menus with submenus and fonts in use. `core/navigation_links` can show a site menu (`source: "menu"`, `menu: "location:primary"` or a menu id); page items follow renames, and items with children get a dropdown or accordion submenu (`submenus`). See [Menus](../menus/#showing-a-menu-in-the-header-or-footer). Fonts load only the weights and italics the site uses (plus `fonts.load`) instead of a fixed 400–700; a variable family loads as one file for the range in use, and the body font is preloaded. A self-hosted or uploaded family gets a metric-matched fallback face, so text keeps its place while the font loads. Two more font roles, `display` (large headings and heroes) and `accent` (eyebrows and quotes). See [Fonts](../fonts/#weights-in-use). Authored text can use `{{site.name}}` and `{{site.fields.<name>}}`, so a template names the site it is inserted into; see [Packages](../packages/#text-that-names-the-site).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 16      | Clearer groups and compact controls: plain site CSS changes every platform value without `!important` (block settings reach CSS as data attributes, and only custom properties are written inline), platform media queries follow the site's responsive widths, and many blocks gain alignment, size, colour and layout settings. A form's Back and Submit buttons sit together in a `.form-actions` row, so CSS that placed the button in the form grid targets `form > .form-actions`. The cookie banner's styles sit in a cascade layer. The full list is in `read_site_settings` → `render.upgrades`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 17      | Fonts from site CSS and a steady cookie banner. Weights and italics written in CSS count as in use (see [weights in use](../fonts/#weights-in-use)), so `fonts.load` is only needed for weights the planner cannot see. Bare element rules in site CSS (`h2`, `p`, `a`, `button`) no longer restyle the cookie banner, and its buttons use the body font at weight 600. See [Styling the banner](#styling-the-cookie-banner).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 18      | A page that opens with a heading: a Heading, Rich heading or Text block that is the first block on the page has no space above its heading, like the first heading in a section, column or container. Before, its 1.6em space moved the whole page down.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 19      | Cookie settings in the footer: with the cookie banner on, visitors reopen it from a small "Cookie settings" link at the end of the site footer instead of the floating "Cookies" button, which could cover forms on phones. The link takes the footer's colour and font; a footer that already links to `#cookie-settings` gets no second link. `cookie_consent.manage_button: "floating"` keeps the button. See [Reopening the banner](#reopening-the-banner).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 20      | Conversions from forms: with Meta Pixel, Google Analytics 4 or Google Tag Manager set up in the Integrations app, a successful form submission sends one conversion event (`fbq('track')`, `gtag('event')` and a `typeroll_conversion` dataLayer push) with an event id from the submission. With the cookie banner on it waits for consent to all cookies. Remove any script of your own that fires a conversion on `typeroll:form-success`, or each sign-up counts twice. A form action may name a thank-you page on the site, used when the form has no redirect of its own. See [Integrations](../../apps/integrations/).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 21      | Page featured image takes its alt text from the page field named after its image field with `_alt` added (`featured_image_alt`, `og_image_alt`) when it has a value, otherwise from the page title. A block that names `alt_field` uses that field on every version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 22      | A Post card with `whole_card_link` links the entire card also when it shows an action label such as "Read more", because the label goes to the same page as the title. The title and the label stay links for keyboard and screen reader users. A download link or an unlinked title still keeps separate links. See [Layouts](../blocks/layouts/).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 23      | Fields inside text: a text, link or email field may hold `{{page.…}}`, `{{item.…}}`, `{{props.…}}` and `{{content_type.…}}` among other text, such as `Area: {{page.title}}`. Every colour of the site's own palette is written as `--color-<key>`, and block colour fields accept its name. In a container with the article rhythm, `heading_before_px` and `heading_after_px` are the whole space around its headings, and a value set from a larger screen applies from there. Per-size `min_height` for sections, `empty_state_align` for lists, `variant: "brand"` and `shape` for share buttons, `icon_position: "before"` for buttons, and `data-block="<name>"` on the root of a site block type written as a template.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 24      | Navigation links align their links and group label to the start, centre or end (`link_align`), per screen size, so a footer column can be centred on phones and start-aligned on wider screens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 25      | A block's own text size (`font_size_px`) wins over the size of the style it uses. Containers, images and post cards can zoom their image on hover (`hover_zoom`). Background images of sections, containers and calls to action load in the smaller AVIF and WebP versions; site CSS that matches `[style*="--bg-image:url("]` no longer matches them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 26      | A card in a grid opens its link from anywhere on the card when all its links go to one address (`clickable: "off"` turns it off). Timelines can fill in as the visitor scrolls (`progress: "scroll"`) and show numbered markers. The before/after divider follows taps and drags on touch screens. Scroll film captions can be large headlines (`caption_look: "headline"`, `caption_tone: "dark"`). Key figures take the text colour of the section or container around them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 27      | A background video has no pause button unless its block turns one on (`background_video_pause`), and stays silent unless it turns sound on (`background_video_sound`), with a mute button and a volume slider; `background_video_start_muted: false` turns the sound on at the visitor's first interaction. On earlier versions `background_video_pause: false` removes the button.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 28      | A text size in a style's own CSS (`css`), such as a different section title size on phones, applies again where the block has no size of its own. From version 25 the style's base size overrode it. A block's own `font_size_px` still wins over both. The standard Heading 1 and Heading 2 styles get line height 1.2 instead of `tight` (1.1); a site's stored styles do not change when it upgrades. Headings (H1 to H6) hyphenate words of at least 10 letters in the page language; a style's own CSS can turn it off with `hyphens: manual`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 29      | Inactive scroll steps fade only as far as their text keeps WCAG 2 AA contrast (4.5:1, 3:1 for large text) against the colour behind it, measured on the page. Secondary text in blocks uses the full text colour instead of a fixed fade, text over pictures and videos sits on scrims or plates that keep AA over any picture (a full-image hero with text gets a 55% scrim, `--hero-scrim`), and carousel dots, form field outlines and unchecked toggles reach 3:1. Hero and looping decorative videos pause off-screen and show their poster for reduced motion; SVG animations show the finished drawing for reduced motion. A scroll film's video is still found a screen ahead but waits for the page's load event unless the film reaches the screen first. Key figures can sit beside their text on phones (`phone_layout: beside`). From render version 29 a page includes its self-hosted font rules and preloads up to three font files; /_typeroll/fonts/fonts.css is still published for pages built earlier.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 30      | A YouTube or Vimeo video that loads after a click (`click_to_load`) names its button in the page language ("Spela video: Title" on a Swedish site instead of "Load video: Title"); without a title, or with the English default "Video", the button reads and shows "Play video" in that language. The button's focus ring is white inside and near-black outside, so it shows on light and dark pages. A select field shows its `placeholder` (such as "Välj") as the first answer, which cannot be chosen and sends nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 31      | A Video block plays its address the way the address calls for: a video file (an `.mp4`, `.webm`, `.m4v`, `.mov` or `.ogv` address, or a media library file) plays in the browser's player even with Source left at YouTube, and a YouTube or Vimeo address embeds even with Source set to Video file. Other addresses keep their Source.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 32      | The Page title block of a Page template (`template/page_title`) takes a heading style (`style_id`), like a Heading block: the style's class goes on the title's heading element, so its size, spacing and colour apply. Before, a style chosen for a page title was saved but not applied. A Button block (`core/button`) in a column no longer adds its 1rem margins to the gap that already spaces the column's blocks, so a button last in a column no longer leaves 16px below it. The same holds in a container, grid cell or tab panel, and a button first or last among its siblings has no margin on that side.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 33      | A section that follows a section with vertical padding `none` ending in a full-bleed band keeps its top padding. Paragraphs and lists in component text (Feature row, Hero, CTA, Media card and others) are spaced like a Text block. A Hero heading follows the heading style of its level, capped only when the hero is nested. A Post card shows a landscape picture that fills its frame by default. Hero, Feature row and Media card buttons, and primary and secondary Button blocks, take the site's first Primary and Secondary button styles when no part style or block style applies. Headings in a font without a bold weight are not faked bold. A Block menu lays its links and buttons out in a row, and a button in a container or menu keeps the width of its label.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 34      | A plain Post card (`appearance: "plain"`, the default, also in a Page list or Repeater) whose title links has no tinted background or frame on hover, press or keyboard focus, because the frame hugged its text and image. Its title link is underlined instead and a focused link keeps its own focus ring; nothing moves. A card with `appearance: "card"`, or one that sets `hover_background` or `hover_border_color`, keeps the background and frame.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 35      | Forms protect themselves against bots. When a visitor starts filling in a form it fetches a short-lived, single-use ticket from the forms service and runs a Cloudflare Turnstile check (the site's own widget if it has one, else the installation's; invisible unless Cloudflare asks the visitor to confirm). A submission without a ticket, such as a bot posting directly or a browser without JavaScript, is kept as spam: hidden from the inbox, with no e-mail, webhook or conversion until an administrator releases it. The anti-spam field is a text field clipped out of view instead of a `hidden` input, and the background proof-of-work is gone. See [Form spam protection](../../guides/form-spam-protection/).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 36      | Calmer cards and fluid spacing. A linked Post card no longer flashes a dark outline on hover: hover and taps tint its background and/or colour a border the card always has, which its image never covers, and the outline is only the keyboard focus ring, outside the card. Post cards get `hover_effect` (`auto`, `none`, `underline`, `background`, `border`); `title_display: "without_image"` leaves the title out of a card that shows an image; `image_fit: "contain"` also applies inside the image frame; a card without a title writes no empty heading; the meta line wraps between date and author in the small text size; a Swedish card without `date_format` writes the month in full ("3 april 2027"). Card padding follows the card's own width through a shared `--card-padding` (post cards, testimonials, pricing plans, audio). Section padding `md`, `lg` and `xl` and container padding steps are fluid; grids keep a minimum cell width; a split hero stacks below about 768px of its own width; a button after text keeps at least 16px from it; blocks in a column are spaced like in a section; navigation dropdowns get side padding. Headings no longer hyphenate automatically and break inside a word only when it is wider than its line; button labels keep their words whole; running text uses `text-wrap: pretty`; the small type steps never shrink below 14px (`sm`) and 12px (`xs`). Focus rings show after keyboard input only (`<html data-tr-input>`). A site logo image asks for a file of its displayed width and loads first in the header, lazily in the footer. A grouped or filtered list applies its columns per width; choice settings such as a grid gap apply per width. Custom block types get the styles of the blocks inside them, can span the page and fill grid cells. An empty Heading or Image renders nothing; conditions read bindings. A hero's ratio per width shapes its image. Lists take `min_item_width_px`, Navigation links `row_gap_px`. A Post card in a list shows the Page's date. Lists of Pages filter on several values in a chosen order; backlink lists apply their filter; groups of a choice field follow its choices. A Logo cloud lists Pages, sets its links and can show equal white tiles. |
| 37      | Shared stylesheets. The platform CSS every page repeats (reset and base styles, theme, content well, the block styles of the page's blocks and the site's styles) is published as content-hashed files in `/_astro/` on the website's own address, cached for a year, and linked where the inline `<style>` was, so the cascade is unchanged; a block's own CSS, site CSS and page CSS stay inline (see [shared stylesheets](../../guides/customer-publishing/#shared-stylesheets)). A stacked hero keeps 1rem between its text and image. An embed keeps its reserved height (or its iframe's height) while loading and shows its fallback content when it does not load (see [embeds that load late](../blocks/parts/#embeds-that-load-late-or-not-at-all)). A site logo image also lists its logo variants, 80, 160 and 240px wide, which publication prepares for the site logo (see [`generate_image_variants`](../media/#generate_image_variants)). A button style uses its dark-surface colours (`on_dark`, or derived ones that reach 4.5:1) in a section or container with a dark background or `surface_tone: "dark"` (see [buttons on dark surfaces](../styles/#buttons-on-dark-surfaces)). A list of Pages can give each value of one field a page of its own (`category_field`) and links to them (see [category pages](../../guides/lists/#category-pages)); a field linked to a site taxonomy gives each term an archive page at the taxonomy's address (see [categories and tags](../../guides/categories-and-tags/)). A list of Pages can show several content types together (`content_types`, see [lists over several content types](../../guides/lists/#lists-over-several-content-types)). Numbered list pages (`/page/N/`) get the page number in their title and no meta description, and a term archive with no Pages is `noindex` and left out of the sitemap. A Site logo can show its image and a text in one home link (`mode: "image_and_text"`, see [Site logo](../blocks/library/#site-logo)), with the image's alt text empty so the name is read once.                                                                                                                                                                                           |
| 38      | Lists that follow publications by themselves. A list of records in a page template, header or footer that 50 pages or more share, such as "More news" below every article, no longer makes all those pages be built again when a record is published: the browser reads the current records from a small public file that each publication writes. The page keeps the list as it was when the page was last built, for search engines and visitors without JavaScript, and site search leaves that text out. Needs a media host. See [lists that many pages share](../../guides/lists/#lists-that-many-pages-share).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 39      | A line between cards stacked on a phone. In a grid or list of plain Post cards with images, such as a news list, a thin line between the cards on a phone shows which text an image belongs to. The cards stand at least 2rem apart there, or as far apart as a **Gap (px)** says, with the line in the middle. Cards with a panel, border, shadow or card style, lists without images and wider screens are unchanged. `mobile_dividers: "none"` on the list leaves the line out. See [card lists](../blocks/library/#lines-between-cards-on-a-phone).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 40      | Minified shared stylesheets and padding that follows a card. A call to action shown as a card or in a narrow box, such as a grid cell or a column, uses the shared `--card-padding` by its own width; from about 28rem the padding grows, and from about 50rem it is the roomy padding of a wide band as before. One placed directly in the page, or in a section without side padding, is a band at every width and is unchanged. A container's padding steps follow its own width also when its **Width**, its **Maximum width (px)** or the containers beside it on one line make it narrower than the box it sits in; padding in pixels and styles still win. The stylesheet files that version 37 publishes under `/_astro/` are minified, so they are smaller to download. They are still shared by all pages, so a visitor who reads several pages downloads them once. Minifying does not change how a page looks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 41      | Form buttons follow the site's button style. The submit button of a form takes the site's first style with the role **Button**, as the buttons of other blocks do since version 33: shape, colours, text and hover. The style also replaces `--form-accent-color` and `--form-field-radius` on the button. Choose another style on one Form block (`part_styles.submit_button`), or for every form with `core/form.submit_button` in a style's `parts`. Fields and the **Back** button are unchanged, and so is a site without a style with that role.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 42      | Image files that match the width in the HTML. An `<img>` in HTML with a `width` in pixels and no `sizes` of its own loads a file for that width, at most the width of the screen, instead of the general size (800 px on larger screens, the full width for the first image) or the page's `image_sizes_default`. A small picture downloads less, and a large one is sharp. Only a width the author wrote counts, not the file's own width that Typeroll adds. An `<img>` with `sizes`, a hand-written `<picture>` and the images of blocks are unchanged. See [image size from the width](../media/#image-size-from-the-width).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 43      | Space between the blocks in a flow container. Blocks in a container with the layout **Flow** and the default content spacing stand apart by `--block-gap-tight` (0.75rem), as in an article. Before, a button there touched the text above it and the next button. The container's **Gap** and **Gap (px)** apply with that layout too; choose **none** to keep blocks flush. Sections, heroes and full-width containers that follow each other still touch. Containers with the layout **Flex** or the content spacing **Article** are unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 44      | No image element without an image. A hero, testimonial, team member, media card, feature row or author line without its picture has no `<img>` for it and no empty box around it; before, the page carried a hidden `<img>` without an address, which is invalid HTML. A feature row without a picture keeps its text across the whole row. A logo without a picture, and a before and after comparison that lacks one of its two pictures, are not shown on the site; the editor keeps them so that the picture can be chosen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 45      | A form says when it could not be sent. When it cannot reach the service that receives it (no connection, a content blocker or network filter, or no answer within 10 seconds for the ticket and 30 seconds for the submission), the visitor reads that the message was not sent and what to check; a submission that got no answer in time reads that it may not have arrived, and a send that takes more than three seconds says that it is being sent. A form is never sent without the ticket of the forms service: when the service refuses one, the form says so and nothing is sent. When the spam check (Cloudflare Turnstile) asks the visitor to confirm and the visitor has pressed send, a note by the check says that it must be completed, and the form is sent by itself as soon as it is done, for at most five minutes; before, the form waited 30 seconds without a word and was then sent without the check's answer. When the check cannot load or does not answer within 30 seconds, a form with one step is still sent without its answer and kept as spam, so the answers are not lost, but the visitor reads that the check could not be completed and that the message is held for review instead of the confirmation or thank-you page, and can send it again; a form with several steps is not sent at all. A server error or unreadable reply reads as a problem with the service. The form and what the visitor typed stay in every case. A site whose language is Dutch gets the form's built-in texts in Dutch. The page reports each failure to the forms service, at once when it can and otherwise with its next visit to a form: which form, the step and kind of failure, an HTTP status or Turnstile error code, the render version and when it happened, never an answer. Until it is delivered, the report is kept in the browser's local storage (at most five entries, seven days). The form's page in the portal counts these reports; see [When a form cannot be sent](../../guides/form-spam-protection/#when-a-form-cannot-be-sent).                                                                                                                                                                                                  |
| 46      | Form texts in German, French and Spanish. A site whose language is German (`de`, also `de-AT` or `de-CH`), French (`fr`, `fr-CA`, `fr-BE`) or Spanish (`es`, `es-MX`, `es-AR`) gets the form's built-in texts in that language: buttons, the step counter, the Yes and No answers, validation messages, errors and the texts shown when a form could not be sent. Before, such a site's form read English. Texts written on the form itself, such as its own button text, success message and error messages, are unchanged, and so are forms on sites in English, Swedish, Dutch or any other language. The forms service answers in the site's language on every render version, so until the site is upgraded and published again, a message that comes from the service (for example after a step sent too quickly) is in the site's language while the form's own texts are still English.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Site-specific responsive widths (Core 0.2.28)

The five names stay the same, but their widths can be set in **Site settings → Design →
Typography → Responsive block widths**, or through `update_site_settings`:

```json
{
  "responsive_breakpoints": {
    "tablet": 576,
    "laptop": 769,
    "desktop": 1024,
    "wide": 1280
  }
}
```

Send all four increasing integer widths (320–2560px); `null` restores
640/1024/1280/1536px. Values are versioned with the site's settings. Responsive
block fields, repeater item overrides and `hidden_on` use these widths in the
editor preview and static output. Reload an open editor after changing them.
Republish to update live pages; changing widths invalidates rendered-page caches.

This does not change explicit menu `collapse_below`, grid `stack_at`, listing
mobile defaults or theme typography thresholds. Set the menu threshold separately
when it must match, and use explicit responsive `cols` for exact listing columns.
Check one pixel below and at each threshold, including fractional widths for
visibility. Do not hide layout overflow to make a test pass.

## Scripts in previews

Script-enabled signed previews include `scripts_head` and `scripts_body_end`
from the selected version, as the static renderer does. They run in an
opaque-origin sandbox and cannot access the portal session or storage. A widget
that requires a real first-party origin may still need a test publication.
Script-disabled preview surfaces omit these snippets. Custom scripts may make
external requests, including analytics calls; only add code you intend to run
in previews. Typeroll's built-in analytics remain excluded from previews.
For a widget on one page, use a page-local `core/embed` block instead of a
site-wide script with a pathname condition.

### Published site icons

**Prepared for Core 0.2.122.** Upload your icon to the site's media library and
set `favicon` to that media URL. Publication generates a real `/favicon.ico`
with 16, 32 and 48 pixel images, preserving the complete motif and transparency.
Every published HTML page links to a content-hashed copy. Changing the icon and
publishing again changes that link, including on pages whose HTML was reused.
No custom code or manual ICO conversion is needed.

`icon_192` supplies the 192 and 512 pixel images in `/site.webmanifest`. If it
is absent, Typeroll generates them from the favicon. The home screen icon for
iPhone and iPad (`/apple-touch-icon.png`, 180 pixels) is generated too: from
`apple_touch_icon` when set, otherwise from the favicon. iOS does not allow
transparency there, so a transparent motif is placed with a margin on the
site's background colour, and an opaque image fills the icon. A site without
any icon setting receives a small transparent fallback favicon, so
`/favicon.ico` does not return an HTML error page, and no home screen icon.

Use PNG, SVG, JPEG, WebP or ICO (PNG-backed or uncompressed Windows bitmap entries).
For customer builds, both icon settings must reference uploaded media included
in the frozen publication. Invalid or unavailable configured images fail with
`site_icon_build_failed`; Typeroll does not silently publish a different icon.

The fixed `/favicon.ico` and `/site.webmanifest` addresses use the publication's
revalidation policy. Hashed icon files can be cached immutably. A new deployment
cannot remotely clear an old WordPress favicon already cached by a browser for
years. The new HTML icon URL avoids that old cache on subsequent page visits;
saved bookmarks and pinned tabs may still need a browser refresh or re-saving.
Existing sites receive these files on their next publication after upgrading.

### Shared footer spacing

From Core 0.3.40 / MCP 0.45.145, `footer_spacing` accepts a space token, pixels
(0–320), or a mobile-first breakpoint map, for example
`{"footer_spacing":{"mobile":"lg","laptop":"xl"}}`. `null` clears the opt-in.
Explicit final-block spacing wins. See [Space before the footer](../../guides/design-tokens/#space-before-the-footer)
for inheritance, Page opt-out and save warnings.

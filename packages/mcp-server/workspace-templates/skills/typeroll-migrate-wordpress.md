---
name: typeroll-migrate-wordpress
description: What is special about WordPress when moving a website to Typeroll. Use together with typeroll-migrate.
---

# WordPress as the source

Follow `typeroll-migrate`. This file only adds what is special about WordPress.
`tr-migrate-wp` (`read_skill`) holds the platform's own rules for addresses,
redirects and launch.

## How to get at the content

| What you need | Where it is |
| --- | --- |
| Public pages, posts and media | `/wp-json`; `inventory.py` reads it |
| SEO titles and descriptions | `yoast_head_json` in the same answer, otherwise the page itself |
| Own fields (ACF) | only if the site shows them in `/wp-json`; otherwise an owner-approved export |
| Drafts, hidden types, exact menus | an owner-approved export or the helper plugin |
| Old addresses and plugin redirects | an owner export; a crawl finds only some of them |

Do not ask for a plugin when public sources are enough. If the old host refuses
(401, 403 or 429), ask the owner for access. Do not try to get around it.

## Page builders

The inventory shows `builder` for every page.

- Gutenberg and the classic editor: the text converter takes plain running text,
  images and videos. Everything else ends up in `by_hand`.
- Breakdance: read `typeroll-migrate-breakdance`.
- Elementor, Divi, Beaver, Bricks, Oxygen and WPBakery have no converter. Build the
  layout from the prototype with ordinary blocks and set `"body": "none"` in the model.

## Watch out for

- The address in Google is the whole path, such as `/2024/01/foo-bar/`, not the slug.
- `-300x200` in a file name is a resized copy. The import asks for the original first.
- A field with only a number is often a media id. Look it up before using it.
- Categories and tags are content types with one page per term. Link to them with
  `page_ref_list` fields; never copy their names into every article.
- Copy no JavaScript from plugins or the theme, and no cookie plugin. Add analytics
  by ID in the Integrations app with the cookie banner on.
- Leave out Yoast's structured data. Typeroll writes its own.
- Forms are rebuilt. Agree on the recipient with the owner and test without
  sending anything to outsiders.

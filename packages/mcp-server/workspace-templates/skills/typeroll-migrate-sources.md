---
name: typeroll-migrate-sources
description: Extra ways to get at the content of an old website when moving it to Typeroll, such as a public API, an export or a source repository. Use together with typeroll-migrate.
---

# Other ways to the content

Follow `typeroll-migrate`. It works from what visitors see, whatever the old site
is built with. Nothing here depends on a page builder, and no layout is read from
one. Use these only where the page does not show enough:

| What you need | Where it is |
| --- | --- |
| Exact field values | a public list such as WordPress `/wp-json`; `inventory.py` saves it in `sources/private/migration/records/` |
| Fields as structured data | JSON-LD in the page; read it yourself |
| Drafts, hidden records, exact menus | an export the owner approves |
| Old addresses and redirects | the owner's export; a crawl finds only some of them |
| Text in a source repository | the project's own parser (`tr-migrate-astro` for Astro); compare with the published page |

- Do not ask for a plugin when the pages are enough. If the old host refuses
  (401, 403 or 429), ask the owner for access. Do not try to get around it.
- Platform rules: `tr-migrate-wp`, `tr-migrate-astro`, `tr-import-url` (`read_skill`).
- Keep exports and records in the ignored `sources/private/`. They may hold personal data.

## Watch out for

- The address in Google is the whole path, such as `/2024/01/foo-bar/`, not the slug.
- `-300x200` in a file name is a resized copy. The original is copied first.
- A field with only a number is often a media id. Read the image from the page instead.
- Categories and tags are content types with one page per term. Link to them with
  `page_ref_list` fields; never copy their names into every article. A public list
  gives their old id numbers, so read the links or names on the page instead.
- Copy no JavaScript and no cookie plugin. Add analytics by ID in the Integrations
  app with the cookie banner on. Leave out the old structured data; Typeroll writes its own.
- Forms are rebuilt. Agree on the recipient with the owner and test without
  sending anything to outsiders.

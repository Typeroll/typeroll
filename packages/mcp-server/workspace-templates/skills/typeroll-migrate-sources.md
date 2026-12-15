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

- Do not ask for a plugin when the pages are enough. If the old host still refuses
  after the checks below, ask the owner for access. Do not try to get around it.
- Platform rules: `tr-migrate-wp`, `tr-migrate-astro`, `tr-import-url` (`read_skill`).
- Keep exports and records in the ignored `sources/private/`. They may hold personal data.

## Read the old site politely

- Say who is reading. The starter's tools send an honest identity
  (`compatible; Typeroll-Starter/1.0`); set `TYPEROLL_USER_AGENT` to name your
  team and a way to reach it. Never pose as a visitor's browser.
- Keep a low pace (scripts/README.md) and save each page once in `sources/`;
  read the saved copy instead of fetching it again.
- A refusal (403, 429 or an unusual code) is not yet an answer. Change one thing
  at a time: the identity, a longer pause, then another network such as a cloud
  session. Note what you tried. Some firewalls refuse a bare or odd identity.
- If it still refuses, the site is closed to tools: ask the owner. Respect
  robots.txt, logins and any limit the owner or host sets.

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

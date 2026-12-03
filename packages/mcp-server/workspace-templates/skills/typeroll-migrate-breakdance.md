---
name: typeroll-migrate-breakdance
description: Read pages built with the WordPress page builder Breakdance when moving a website to Typeroll. Use together with typeroll-migrate-wordpress.
---

# Breakdance pages

Breakdance pages have their layout in the rendered page, so a browser reads it.
Install Playwright first (scripts/README.md).

1. Read the element tree of the prototype pages, later of all pages whose
   `builder` is `breakdance` in the inventory:

   ```sh
   node scripts/typeroll/dump_breakdance.cjs sources/private/migration/trees https://old-site.example/about/
   ```

2. Set `"body": "breakdance"` for the type in `qa/migration/model.json`. Give the
   model a `palette` that turns old colours into palette names, such as
   `{"#00718d": "primary"}`. Use the same names as in the site settings.
3. Run the prototype step. The converter takes sections, columns, headings,
   texts, images, buttons and videos. It reports everything else per page.
4. Compare with the old page at 390 and 1280 pixels before the owner sees it.

The result is a first draft. Templates, lists and repeated sections are built in
the CMS: build a list of staff or news as a listing block, not as copied cards.
Parts hidden on the old page are reported and not moved. Ask the owner.

If a page has an element the converter does not know, build that page by hand.
Do not add guesses to the converter during a migration.

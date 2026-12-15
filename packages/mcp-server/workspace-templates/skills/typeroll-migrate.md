---
name: typeroll-migrate
description: Move an existing website to Typeroll in six steps with saved results and two owner approvals. Use when the user wants to migrate, move, rebuild or import a website.
---

# Move a website to Typeroll

You drive the migration. You look at every page, decide what it is and build it. The
scripts only fetch material, write what you decided and check the result. Do not
write scripts that sort pages, pull out fields or turn pages into blocks by rules:
it fails. A small script for a chore you have decided on
is fine, and you read its result page by page.

Every step saves a result in `qa/migration/`, and the scripts refuse a step until the
one before it has passed. Do not edit results to get past a stop. What comes next:

```sh
python3 scripts/typeroll/migration.py status
```

Before you start:

- Read AGENTS.md, migration/brief.md and `tr-migration-evidence` (`read_skill`).
  Record `text_intent` and `design_intent` (preserve or renew) as notebook
  decisions. Ask if unclear.
- `migration.py status` warns when these files are older than the Typeroll you are
  connected to. Then run `npx @typeroll/mcp-server init . --update`.
- Read block fields from the CMS (`read_block_type`), never from a file.
- Check `get_import_readiness` and `get_migration_readiness`. Stop on a blocker.
- Several sites at once: read `tr-migrate-multisite` first, then do one at a time.

| Step | You do | Passes when |
| --- | --- | --- |
| 1 Inventory | `inventory.py https://old-site.example` | every page was saved |
| 2 Model | look at every page, `pages.py note` | every page has an answer, and the **owner approved it** |
| 3 Prototype | build one page of every kind, `write_pages.py prototype` | it is right, and the **owner approved it** |
| 4 Import | build the rest, `write_pages.py all` | every page is a draft, nothing was refused |
| 5 Compare | look at every new page, then `verify_migration.py` | no differences, or the owner accepted them |
| 6 Hand over | `migration.py handover` | the launch report is ready |

All scripts are in `scripts/typeroll/`. Set `TYPEROLL_API_KEY` privately. Playwright:
see `scripts/README.md`.

## 1. Inventory

Saves every page as a visitor sees it, with pictures at two widths, in the ignored
`sources/private/`. Slow; run it again to continue. See `notes`. `outside`
lists parts from other sites and clickable maps: for each, a Core block, the site's own
block type, or ask the owner.

## 2. Model

Before any page is made: a hundred events found after they became a hundred separate
pages have to be made again.

1. `pages.py start`, then `pages.py next`. Open the pictures under `look_at`. Is the
   page one of several of the same kind (article, event, person, case, product)?
   Should it share a template? Are there lists of things that should be records?
   Add kinds with `pages.py type` (`--no-pages` for records only shown in lists).
2. Answer with `pages.py note PATH TYPE "what you saw"`: a content type, `page` (one
   of a kind), `skip` with the reason and `--to /new/path/` (or `--to gone`), or
   `ask` with your question for the owner. One page at a time. Change earlier
   answers when a later page shows a pattern. Cut a tall picture into
   pieces before you look (ffmpeg filter `crop=iw:2000:0:0`).
3. In `qa/migration/model.json`, set fields, `route_template` and `template` of each
   type. A field is what differs between the pages; the template holds the rest.
   Pages of one type in other folders keep their address with their own `path`.
   Link records with `page_ref` or `page_ref_list` and `ref_content_type`.

Ask the owner about pages that show nothing. Show the types, what each page becomes
and an example in plain words, then run `migration.py approve model "NAME"`. Only the
owner approves, and a later edit voids it.

## 3. Prototype

Build the design first: site settings, header, footer, and a template per type
(`create_page_template`). Then write one page file per page; the format is in
`write_pages.py --help`. Copy long text with `{"copy": "SELECTOR"}` from
`page_source.py PATH`, so it is exact, empty lines it marks included (HTML copy, or
`space_after`). Start with one page of every kind:
`write_pages.py prototype PATH PATH --apply`. Look at each preview
(`get_preview_link` with `drafts_in_lists: true`, so lists show drafts) beside the
old picture, show the owner, then `migration.py approve prototype "NAME"`.

## 4. Import

Write the remaining page files, reading each old page. `write_pages.py all --apply`
makes drafts, can be run again and leaves pages changed in the CMS alone. Fix what is
under `refused`, `missing`, `failed`, `taken` and `redirect_problems`. The import
makes every redirect itself, the old site's own included. Never send removed pages to the home page.
A file the library refuses is copied by hand, smaller and with a shorter name
(`media_fit.py`, needs ffmpeg); `media_why` gives the reason when that fails too.
`empty_fields` lists fields no page fills: read the old pages for them, or remove them.

## 5. Compare

Look at every new page beside the old picture, at both widths. Say what you compared:
`pages.py checked PATH "..."`. `pages.py left` lists what remains.

Publish to the test address only with the owner's permission, and read
`get_publication_impact` first. The comparison covers texts, addresses, headings,
links to the old site, videos, files and images on every page, and the layout of
sample pages at four widths (`--strict-layout` to preserve the design).
Look at the screenshots in `qa/reports/migration/` yourself: a script cannot see that
a page looks wrong. Put a difference the owner accepts in `qa/migration/accepted.json`,
for example `{"/about/": ["text missing"]}`. Run `css_report.py` and write a reason
for every deviation from the design system.

## 6. Hand over

`handover.md` lists what stops the launch and what is worth fixing. Then run
`read_site_readiness`. Publishing and DNS each need their own approval.

---
name: typeroll-migrate
description: Move an existing website to Typeroll in six steps with saved results and two owner approvals. Use when the user wants to migrate, move, rebuild or import a website.
---

# Move a website to Typeroll

You look at every page, decide what it is and build it. The scripts only fetch
material, write what you decided and check it. Never write scripts that sort pages,
pull out fields or turn pages into blocks by rules: it fails. A small script for a
chore you decided on is fine; read its result page by page.

Every step saves a result in `qa/migration/`; a step waits until the one before it
has passed. Do not edit results to get past a stop. What comes next:

```sh
python3 scripts/typeroll/migration.py status
```

Before you start:

- Read AGENTS.md, migration/brief.md and `tr-migration-evidence`. Record
  `text_intent` and `design_intent` (preserve or renew) as notebook decisions.
  Ask if unclear.
- When `migration.py status` warns that these files are old, run
  `npx @typeroll/mcp-server init . --update`.
- Read block fields from the CMS (`read_block_type`), never from a file.
- Stop on a blocker in `get_import_readiness` or `get_migration_readiness`.
- Several sites: read `tr-migrate-multisite`, then do one at a time.

| Step | You do | Passes when |
| --- | --- | --- |
| 1 Inventory | `inventory.py https://old-site.example` | every page was saved |
| 2 Model | look at every page, `pages.py note` | every page has an answer, and the **owner approved it** |
| 3 Prototype | build one page of every kind, `write_pages.py prototype` | it is right, and the **owner approved it** |
| 4 Import | build the rest, `write_pages.py all` | every page is a draft, nothing was refused |
| 5 Compare | look at every new page, then `verify_migration.py` | no differences, or the owner accepted them |
| 6 Hand over | `migration.py handover` | the content log and launch report are ready |

Scripts: `scripts/typeroll/`, setup in `scripts/README.md`. Set `TYPEROLL_API_KEY` privately.

From the first page, log every content change, preserved text too, in the owner's
language: `content_changes.py add PATH KIND "WHAT"`. Rules: workflows/migration.md.

## 1. Inventory

Saves every page as visitors see it, pictured at two widths, in the ignored
`sources/private/`. Run it again to continue. See `notes`. For each part in `outside`
(other sites, clickable maps): a Core block, the site's own block type, or ask.

## 2. Model

1. `pages.py start`, then `pages.py next`. Open the pictures under `look_at`. Is the
   page one of several of a kind (article, event, person, product) that share a
   template? Are there lists of things that should be records?
   Add kinds with `pages.py type` (`--no-pages` for records only shown in lists).
2. Answer with `pages.py note PATH TYPE "what you saw"`: a content type, `page` (one
   of a kind), `skip` with the reason and `--to /new/path/` (or `--to gone`), or
   `ask` with your question for the owner. One page at a time. Change earlier
   answers when a later page shows a pattern. Cut tall pictures first
   (ffmpeg `crop=iw:2000:0:0`).
3. In `qa/migration/model.json`, set fields, `route_template` and `template` of each
   type. A field is what differs between the pages; the template holds the rest.
   Pages of one type in other folders keep their address with their own `path`.
   Link records with `page_ref` or `page_ref_list` and `ref_content_type`.
4. A picture with text (price list, poster): `text_pictures.py add`. Ask the owner
   once, before step 3: keep it, make it text, or both (workflows/migration.md).

Ask about pages that show nothing. Show the owner the types, what each page becomes
and an example, in plain words, then run `migration.py approve model "NAME"`. Only the
owner approves, and a later edit voids it.

## 3. Prototype

Design first: site settings, header, footer, and a template per type
(`create_page_template`). Then write one page file per page; the format is in
`write_pages.py --help`. Copy long text with `{"copy": "SELECTOR"}` from
`page_source.py PATH`, so it is exact, empty lines it marks included (HTML copy, or
`space_after`). Start with one page of every kind:
`write_pages.py prototype PATH PATH --apply`. Look at each preview
(`get_preview_link`, `drafts_in_lists: true`) beside the old picture, show the
owner, then `migration.py approve prototype "NAME"`.

## 4. Import

Read each old page and write its file. `write_pages.py all --apply` makes drafts,
can run again and leaves pages changed in the CMS alone. Fix what is
under `refused`, `missing`, `failed`, `taken` and `redirect_problems`. The import makes
every redirect, the old site's own too. Never send removed pages to the home page.
A file the library refuses is copied smaller with a shorter name (`media_fit.py`,
needs ffmpeg); `media_why` says why when that fails too.
`empty_fields`: fields no page fills; find them on the old pages, or remove them.

## 5. Compare

Look at every new page beside the old picture at both widths; say what you compared:
`pages.py checked PATH "..."`. `pages.py left` lists what remains.

Publish to the test address only with the owner's permission, after
`get_publication_impact`. `verify_migration.py` compares texts, addresses, headings,
links, videos, files and pictures, and the layout of samples at four widths
(`--strict-layout` to preserve the design). Then run `check_delivery.cjs`: the site
is not done until it passes.
Look at the pictures in `qa/reports/migration/` yourself. Give the owner the log
(`content_changes.py write`) before they review. Put a difference they accept in
`qa/migration/accepted.json`, such as `{"/about/": ["text missing"]}`, and log it.
Run `css_report.py` and write a reason for every deviation.

## 6. Hand over

Complete the content log against `compare.md` for the owner.
`handover.md` lists what stops the launch and what is worth fixing. Then run
`read_site_readiness`. Publishing and DNS each need their own approval.

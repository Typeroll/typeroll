---
name: typeroll-migrate
description: Move an existing website to Typeroll in six steps with saved results and two owner approvals. Use when the user wants to migrate, move, rebuild or import a website.
---

# Move a website to Typeroll

Work in this order. Every step saves a result in `qa/migration/`, and the scripts
refuse a step until the one before it has passed. Do not edit results to get past a
stop. See where you are and what comes next at any time:

```sh
python3 scripts/typeroll/migration.py status
```

Before you start:

- Read AGENTS.md, brief/migration.md and `tr-migration-evidence` (`read_skill`).
  Record `text_intent` and `design_intent`, each preserve or renew. Ask if unclear.
- Compare versions: `migration.py status` warns when these files are older than
  the Typeroll you are connected to. Then run `npx @typeroll/mcp-server init . --update`.
- Read block fields from the CMS (`read_block_type`). Never rely on a list of
  fields in a file, including this one.
- Check `get_import_readiness` and `get_migration_readiness`. Stop on a blocker.
- Start from what visitors see. Exports and public lists only fill gaps: see
  `typeroll-migrate-sources`.
- Several sites at once: read `tr-migrate-multisite` first, then do one site at a time.

| Step | Do | Passes when |
| --- | --- | --- |
| 1 Inventory | `inventory.py https://old-site.example` | every page was read in a browser |
| 2 Model | `propose_model.py`, `decide.py`, `read_records.py` | every page has an answer, no text is lost, and the **owner approved it** |
| 3 Prototype | `import_content.py prototype --apply` | one page per layout is right, and the **owner approved it** |
| 4 Import | `import_content.py all --apply` | everything is a draft in the CMS, nothing failed |
| 5 Compare | `verify_migration.py https://test-address.example` | no differences, or the owner accepted them |
| 6 Hand over | `migration.py handover` | the launch report is ready |

All scripts are in `scripts/typeroll/`. Set `TYPEROLL_API_KEY` privately.

## 1. Inventory

Opens every page in a browser and saves what it shows: texts, order, what stands
side by side, things that repeat, and what the page says it is. It is slow on
purpose. Run it again to continue. It does not pass while a page is unread; see
`notes`. Page text stays in the ignored `sources/private/`.

## 2. Model

This comes before any page is made: a hundred events found after they became a
hundred separate pages have to be made again.

1. `propose_model.py` groups pages that look like a series. These are suggestions.
2. `decide.py next` shows one page at a time. Look at it and ask: is it one of
   several of the same kind (article, event, person, service, case, product)?
   Should it share a template? Answer with a content type, `page` (one of a kind)
   or `skip` with a reason. Use `--also` only for pages you have looked at. Add a
   missing type with `decide.py type`.
3. Then it asks about lists on pages. Staff on one page are records too: they get
   a content type but no pages of their own. `design` is for parts of one page.
4. In `qa/migration/model.json`, set each type's fields, `route_template`,
   `template`, and how to read them: `read.rules` (kinds: `read_records.py --help`),
   `read.body` and `read.ignore`. A field is what differs between the pages; the
   template holds the rest. Empty `undecided`.
5. `read_records.py` tries the rules on every saved page. It reports values it
   did not find and text that no rule took.

Show the owner the types, what each page becomes and an example record in plain
words. Then run `migration.py approve model "NAME"`. Only the owner approves, and a
later edit voids it. Create the templates with `create_page_template`.

## 3. Prototype

Run without `--apply` first to see what would happen. Finish the design on the
prototype pages: site settings, header, footer and templates before single pages.
Plain text, images, videos and buttons are converted; everything else is not guessed.
`build_by_hand` lists pages that were not made: build them with blocks at the same
address, from the saved page and its screenshot. `by_hand` lists records with one
part left. A page you change in the CMS is never overwritten. Show the owner the previews, then run `migration.py approve prototype "NAME"`.

## 4. Import

Drafts only. It can be run again: finished records are skipped, and pages changed
in the CMS are reported and left alone. Fix what is listed under `failed`,
`failed_media`, `taken`, `by_hand` and `build_by_hand`. Create redirects for every old address
that changes. Never send removed pages to the home page.

## 5. Compare

Publish to the test address only with the owner's permission, and read
`get_publication_impact` first. The comparison covers texts, addresses, headings,
links to the old site, videos, files and images on every page. Look at the
screenshots in `qa/reports/migration/` yourself: a script cannot see that a
page looks wrong. Put a difference the owner accepts in `qa/migration/accepted.json`,
for example `{"/about/": ["text missing"]}`. Run `css_report.py` and write a reason
for every deviation from the design system.

## 6. Hand over

`handover.md` lists what stops the launch and what is worth fixing. Then run
`read_site_readiness`. Publishing and DNS each need their own approval.

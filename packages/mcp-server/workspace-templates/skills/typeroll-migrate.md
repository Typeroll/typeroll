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
- Read the skill for the source: `typeroll-migrate-wordpress`,
  `typeroll-migrate-breakdance` or `typeroll-migrate-other`.
- Several sites at once: read `tr-migrate-multisite` first, then do one site at a time.

| Step | Do | Passes when |
| --- | --- | --- |
| 1 Inventory | `inventory.py https://old-site.example` | every address, record and file was read |
| 2 Model | `propose_model.py`, then edit `qa/migration/model.json` | no open questions, and the **owner approved it** |
| 3 Prototype | `import_content.py prototype --apply` | one page per layout is right, and the **owner approved it** |
| 4 Import | `import_content.py all --apply` | everything is a draft in the CMS, nothing failed |
| 5 Compare | `verify_migration.py https://test-address.example` | no differences, or the owner accepted them |
| 6 Hand over | `migration.py handover` | the launch report is ready |

All scripts are in `scripts/typeroll/`. Set `TYPEROLL_API_KEY` privately.

## 1. Inventory

Fetches slowly on purpose. Run it again to continue after an interruption. It
does not pass while something is unread; see `notes` in the result. Page text
stays in the ignored `sources/private/`.

## 2. Model

A content type is something the site has many of: articles, staff, events. The
fields are what differs between them; the template holds the rest. Decide with
the owner, for every type:

- keep it, or `"skip": true` with a `reason`
- which fields it needs, and which the pages do not show
- a template, when five or more pages share a layout
- an empty `undecided` list

Then show the owner the model in plain words and run
`migration.py approve model "NAME"`. Only the owner approves. A later edit voids
the approval. Create the templates the model names with `create_page_template`.

## 3. Prototype

Run without `--apply` first to see what would happen. Finish the design on the
prototype pages: site settings, header, footer and templates before single pages.
Pages under `by_hand` hold something no converter understands: build those in
the CMS. A page you change there is never overwritten by a later run. Show the
owner the previews, then run `migration.py approve prototype "NAME"`.

## 4. Import

Drafts only. It can be run again: finished records are skipped, and pages changed
in the CMS are reported and left alone. Fix what is listed under `failed`,
`failed_media`, `taken` and `by_hand`. Create redirects for every old address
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

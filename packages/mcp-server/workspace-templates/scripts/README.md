# Repeatable site QA

These optional tools supplement MCP and the platform's publication validator.
They do not publish, change DNS, approve a launch or replace visual review.
Python tools use the standard library except contact_sheet.py (Pillow). Browser
tools require Node.js 22+ and Playwright. From scripts/typeroll:

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium   # not needed when Google Chrome or Edge is installed
```

The tools use Playwright's Chromium when it is there, and otherwise an installed
Google Chrome or Microsoft Edge. `node scripts/typeroll/browser.cjs --check` says
which browser starts. `write_pages.py` opens the browser before it writes anything.

Run the commands below from the **workspace root**. Inject TYPEROLL_API_KEY through
your private credential manager. Never put it in a file or command argument.
trlib.py reads portal, organization_id, site_id and version from typeroll.json,
sends the key only to https://app.typeroll.com or to a portal you confirm by
setting TYPEROLL_API_URL to the same origin privately, checks the connected Site/Organization, discovers the live tool schema, and
passes the Version where supported. It refuses unversioned operations on a
non-main binding; use the explicit interactive API workflow for organization or
shared media operations instead. It is a small hosted MCP helper for API keys,
not a replacement OAuth client or a new general CRUD CLI. REST is also supported
by Typeroll if your integration already uses it.

## Request pace: your computer or a cloud session

Home connections throttle. An ISP, router or DNS resolver can slow down or block
many rapid requests from one machine, both to the old website during a migration
and to the new site during checks. The network tools therefore pace themselves
(`pacing.py` for the Python checks, `browser.cjs` between browser page loads):

| Profile | When | Concurrency | Between requests per host |
| --- | --- | --- | --- |
| `local` | default | 2 | 300 ms |
| `cloud` | `CLAUDE_CODE_REMOTE=true`, `CODESPACES`, `GITHUB_ACTIONS` or `CI` is set | 5 | 100 ms |

Each tool prints the profile it uses. Set `TYPEROLL_REQUEST_PROFILE=local|cloud`
to choose one and `TYPEROLL_REQUEST_CONCURRENCY=N` (1–16) to change concurrency.
429 and 5xx answers and network errors are retried up to three times with
backoff, honouring `Retry-After`; a host that asks for more than a minute is
reported, not hammered. On your own computer, keep the local profile and check
a few pages first. Run large crawls, media copies and full-site checks in a
cloud session (Claude Code on the web, Codespaces, CI). Do the same for your
own crawling or copying of the old site.

The tools also say what they are. The Python checks send
`Mozilla/5.0 (compatible; Typeroll-Starter/1.0; +https://typeroll.com/docs/)`,
and the browser adds `Typeroll-Starter/1.0` to its own identity. Set
`TYPEROLL_USER_AGENT` to replace it, for example with your team's name and a
contact address. Some firewalls refuse a bare or disguised identity; if a site
refuses, follow "Read the old site politely" in `typeroll-migrate-sources`.

## Migration

The migrating agent reads, decides and builds. These scripts fetch material, write
what the agent decided and check the result; none of them judges content. The skill
typeroll-migrate says how to use them. Each step saves `qa/migration/<step>.json`; page text stays in the ignored `sources/private/`.

| Script | What it does | Writes to the CMS |
| --- | --- | --- |
| `migration.py status` | what is done, what comes next, whether the files are old | no |
| `inventory.py` | saves every page of the old site as visitors see it (`read_pages.cjs`): pictures, texts, links, media, forms, videos and redirects | no |
| `pages.py` | the agent's worksheet: what each page is, and that each new page was looked at | no |
| `page_source.py` | shows one saved page with its empty lines (`empty_lines`), or hands out one exact part of it (`page_part.cjs`) | no |
| `migration.py approve` | records the owner's approval of the model or the prototype | no |
| `write_pages.py` | writes the page files the agent made; only with `--apply` | drafts |
| `text_pictures.py` | pictures with text on the old site and the owner's choice for them: keep, text or both; `write_pages.py` waits until the owner was asked | no |
| `content_changes.py` | the log of every change in the content compared with the old site, suggestions and temporary solutions included; `labels` lets you translate its headings, `write` makes `qa/migration/content-changes.md` for the owner, and `handover` refuses without it | no |
| `verify_migration.py` | compares the published test site with the old one; sample pages also element by element at 390, 768, 1024 and 1440 px (position, size, font size, line height, gap), with old \| new pictures in `qa/reports/migration/layout/` | no |
| `css_report.py` | site CSS and deviations from the design, each with a reason | no |
| `migration.py handover` | reads the launch report and writes handover.md | no |

## Before publication

```sh
python3 scripts/typeroll/check_unsaved.py
```

Exit 1 lists unsaved Pages **and partials**. Review those changes; save only the
work authorized for this publication, then run again. Templates save immediately.
A working-copy preview is not proof of saved output. Never auto-save other work.

Then run `trigger_deploy` with `dry_run: true` and read `get_publication_impact`.
A publication ships everything saved on the Site, including changes by other
people and other agent sessions. If the list has changes you did not make, stop
and find out whose they are before publishing.

## After an authorized publication

```sh
python3 scripts/typeroll/check_url_parity.py https://YOUR-TEST-HOST
python3 scripts/typeroll/check_assets.py https://YOUR-TEST-HOST
node scripts/typeroll/shoot_hosted.cjs https://YOUR-TEST-HOST qa/reports/hosted /,/about/ 390 480 640 768 900 1023 1024 1280
node scripts/typeroll/card-stacking-check.cjs https://YOUR-TEST-HOST/listing/ 390
```

Before the site counts as done, check speed, pictures and embeds on the
published address:

```sh
npx playwright install webkit   # once; WebKit is the engine of Safari
node scripts/typeroll/check_delivery.cjs https://YOUR-TEST-HOST [/path,/path] [--pages N]
```

Without paths it checks the start page and the N heaviest pages of the sitemap
(default 2). Each line states its limit and outcome, and the report is saved in
`qa/reports/delivery/`:

| Check | Limit |
| --- | --- |
| compression of the site's own HTML, CSS and JavaScript of 1 kB or more | `br`, `gzip` or `zstd` |
| transferred HTML of one page | 100 kB |
| everything a page transfers on first view at 390 px | 1600 kB |
| LCP in Chromium at 1.6 Mbit/s, 150 ms, 4x slower processor | warns above 2.5 s, fails above 4 s |
| file chosen for the logo and the hero picture, against the shown width | 3x at 390 px (3x screen), 2x at 1280 px; a lazy header logo warns |
| every embed: answer, `X-Frame-Options`, `frame-ancestors` | allowed on the checked address; a list of allowed domains warns, since a test address may not be on it |
| every embed shows something, in Chromium and in WebKit at iPhone size | not blank, a reserved height |

Exit 0 means passed (warnings allowed). Exit 1 means a check failed or could not
be run, for example without WebKit; the site is not ready to deliver, though the
publication to the test address stands. Exit 2 means it could not start. Some
faults only show on a real phone: open the pages with embeds there too.

URL parity reads every migration inventory page and observed spelling, skips
explicit exclusions unless --show-excluded, keeps origins/query parameters,
detects loops and flags chains beyond a single redirect (one initial slash
normalization is allowed). This does **not** prove the final destination is the
editorially correct page: compare with the approved URL map too. No inventory
is a failure, not a passing zero-row check. Asset QA uses resolved routes,
checks published/unlisted Pages, relative URLs, srcset and downloads, sends HEAD
requests at the request profile's concurrency and falls back to GET when HEAD is unsupported. CSS
backgrounds, authenticated assets and dynamically loaded resources need browser QA.
Neither tool spoofs a search crawler. A 403/DNS/network failure is unverified;
inspect access policy rather than treating it as a broken migration or a pass.

## Other helpers

- `call.py TOOL '{"argument":"value"}'`: raw MCP result; use `-` to read JSON
  from stdin. Mutating tools require the same owner authorization as interactive
  calls. Network failures are not automatically retried for mutations.
- `trlib.upload(path, content_type, alt)`: direct signed upload and mandatory
  finalize SHA-256 verification. No image bytes pass through the model or Git.
- `sweep_blocks.example.py`: dry-run grid normalization across Pages, templates
  and partials. Review before --apply; refuses to commit existing unsaved work.
  It is not transactional: a failure can leave a partial draft; inspect before retry.
- `shootframe.cjs OUT-PREFIX SIGNED-PREVIEW-URL [widths...]`: selects only the
  Typeroll preview iframe, reports fonts/hosts/overflow. Signed URLs are secrets;
  pass privately, never paste into committed reports or shell history. For your
  own changes, mint the link with `include_working_copy: true` and the changed
  Page (`page_id` or `slug`), and pass its `frame_url`. Direct-frame capture
  checks rendering only; test Extension storage/navigation/handoffs in the
  original wrapper because those features depend on its parent bridge.
- `layout_trace.cjs URL [width] [selector]`: computed spacing of ancestors and
  next section. Works with a direct page or Typeroll preview.
- `contact_sheet.py OUT-PREFIX COLS TILE-WIDTH PNG...`: Pillow contact sheets.
  It crops tall screenshots; inspect full screenshots too.
- `capture_text.cjs URL qa/reports/text.json 'main .article-content'` followed by
  `compare_text.py sources/private/page.html qa/reports/text.json --source-title 'Title'`:
  word/punctuation diff. A saved single WP REST record (.json) is another source
  adapter. Select exactly the preserved region, including its template-owned
  title once. Deliberate shared additions need separate acceptance. Comments,
  scripts and styles are excluded from source text. It never edits content.
  `source_empty_lines` lists the source's empty lines (`<br><br>` at the end of a
  text, empty paragraphs); words cannot show them, so check each on the screenshot.

Browser reports exit nonzero for missing images, overflow, unexpected H1 count,
failed requests or incomplete scrolling. They keep third-party failures visible.
Network checks retry only bounded reads, paced per host. All reports, screenshots
and source exports stay under ignored qa/reports/ or sources/private/. Do not
commit signed URLs, personal data or customer assets. Adapt scripts deliberately and run tests
before applying broad changes. The workspace updater preserves your edits.

## Palette migration (Core 0.2.106 / MCP 0.45.80+)

`color_tokens.py --plan /tmp/design-token-plan.json` runs the read-only
`lint_design_tokens` audit and lists unambiguous direct block hex replacements.
Review the plan and remove deliberate exceptions. `--apply /tmp/design-token-plan.json`
requires the same site/palette and a dedicated non-main Version without existing
working copies. Pause other editing in that Version during the run: ordinary
field writes do not provide a site-wide transaction. The script refuses stale
values, never retries uncertain writes, and never publishes. On an interruption,
inspect working copies before saving or resuming. Templates save immediately.

Ambiguous colours, nested/responsive colour maps and custom CSS are reported for
manual review rather than rewritten. API updates through the normal block tools
can resolve these after choosing the semantic role. Run lint again and compare
header, footer, navigation, cards and buttons at all breakpoints. Keep generated
plans outside Git; they are version-specific review artifacts.

## Local image preparation

`prepare_image.py SOURCE OUTPUT.jpg` requires Pillow with ImageCms. It converts
through the original ICC profile to sRGB and applies orientation, without
uploading or changing CMS content. Missing CMYK profiles, transparency, multiple
frames and existing output files stop with an error. `--assume-srgb` is only for
reviewed unprofiled RGB/gray; `--source-profile FILE.icc` supplies the actual profile.
See workflows/source-media.md for archive verification and original preservation.

## Internal Page notes

`page_notes.py --dry-run` previews local note creation/fact refresh and index updates.
Omit --dry-run to write local files; --migration-inventory adds recorded redirect
sources. It never writes to the CMS, marks a Page reviewed or deletes notes. Read
pages/README.md and workflows/page-notes.md before first use.

### Heading rhythm after a rebuild

`node scripts/typeroll/check_heading_spacing.cjs https://example.com [paths.json]`
checks opening component headings and card spacing at 375, 768 and 1280px.
`paths.json` is an array of same-origin page paths; otherwise it reads a flat
sitemap. Requires Playwright and a browser (see above). Findings need visual
review: deliberate asymmetric cards belong in decisions.md. It is a read-only
QA helper, not a publication gate or a CSS repair tool.

### Sharing metadata

Compare saved full source and deployed target HTML with
`python3 scripts/typeroll/compare_seo.py qa/source.html qa/target.html`.
The report includes document metadata, `og:image`, `og:title`,
`og:description` and Twitter tags, including missing and duplicate tags.
Record intentional differences; an image URL changed by migration needs review
against the media mapping, not automatic approval. This script does not fetch
pages or change content. Keep source snapshots free of private data.

From Core 0.2.120 / MCP 0.45.90, preserve distinct sharing text in Page
`og_title` and `og_description`. Empty fields use SEO metadata. The public
content-type field mapped to Schema.org `image` supplies the image after
`og_image`, before site defaults. Its `<field>_alt` supplies the image description
when public; `seo_image_alt` is the explicit override. Never copy a site logo
into every Page merely to reproduce an old fallback.

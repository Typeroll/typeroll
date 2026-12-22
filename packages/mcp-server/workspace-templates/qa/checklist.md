# Verification

- Confirm Organization, Site, Version and deployed/source identity.
- Run `python3 scripts/typeroll/check_unsaved.py` before trigger_deploy. Review
  and explicitly save authorized Pages and partials; templates save immediately.
- Then run `trigger_deploy` with `dry_run: true` and read `get_publication_impact`.
  A publication ships everything saved on the Site, including other people's and
  other sessions' changes. Stop and find out about any change you did not make.
- Review your own edits with `get_preview_link` `include_working_copy: true` for
  the changed Page (`page_id` or `slug`); use its `frame_url` for screenshots.
- After switching an app version, dry-run and publish soon: the live site keeps
  the version it was published with until the next publication.
- Publish one Site at a time per Organization (shared build engine): start the
  next only when the previous job finished and read_organization_build_engine
  shows no active_jobs.
- Compare preserved text with capture_text.cjs + compare_text.py and an explicit
  selector. Check intentional additions, source comments and images separately.
- Inspect desktop/mobile previews and actual hosted output around breakpoints
  and at about 480, 640 and 900 px, with hover states, open dialogs and empty
  lists. A word broken in the middle is a defect (workflows/design.md). Use
  shootframe.cjs / shoot_hosted.cjs and inspect full screenshots, not only tiles.
- Use the signed preview for content/layout review only: it is a sandboxed,
  opaque-origin frame. Verify third-party embeds, consent, analytics, cookies,
  fonts and measured design checks on the published test address.
- Exercise menus, keyboard focus, current links, forms and enabled app states.
  Use card-stacking-check.cjs for whole-card excerpt/media/whitespace targets.
- Check actual contrast on light/dark/photo backgrounds, image subjects and
  sharpness, footer balance, left-aligned last rows and heading hierarchy.
- Check the gap before the footer on text, article and form pages at mobile and
  desktop widths. Prefer shared `footer_spacing` (Core 0.3.40+) and review
  `footer_spacing_zero` save warnings; record intentional edge-to-edge endings.
- Check home title/suffix, metadata, canonical/indexing policy and JSON-LD.
- After every publication, also to a test address, run check_delivery.cjs on
  the published address: compression of the site's own HTML, CSS and JavaScript,
  page weight, LCP on a slow mobile connection, the file chosen for the logo and
  hero at 390 and 1280 px, every embed (answer, X-Frame-Options,
  frame-ancestors, blank or not), in Chromium and in WebKit with an iPhone's
  size. A failure or `not_checked` means the site is not ready to deliver; it
  does not stop publication to the test address. Then open the pages with embeds
  on a real phone.
- Run check_url_parity.py and check_assets.py on the deployed candidate; compare
  final targets with the approved URL map and flatten accidental redirect chains.
- On your own computer, keep the scripts' local request profile: home ISPs,
  routers and DNS can throttle rapid requests. Run full-site checks, URL parity
  and screenshot runs on large sites in a cloud session (scripts/README.md).
- A migration is finished only when no media or Page has failed, or each failure
  is reviewed and accepted as a notebook decision. After publication, read
  `publication_receipt` in `get_deploy_status`: it lists the media files and
  published files Typeroll already verified. Look at the images on a sample of
  pages, changed pages first; never request every image or srcset address, and
  stay within its `request_policy` (2 at a time, 1 per second, 100 in total).
- Treat 403/network/DNS failures as unverified. Do not claim search-bot access
  from a user-agent string or turn off customer protection without approval.
- Record tested pages, viewports, revision, results and unresolved issues per QA
  round. Record product defects in qa/typeroll-platform-feedback.md.
- Keep screenshots and private runtime reports in ignored qa/reports/.
- Check publishing readiness and migration launch report. Passing technical
  validation does not prove visual/editorial completeness or grant launch approval.

## Launch

Run this before the first production publication, again after it, and after
major changes. The report covers the whole site; it warns and never blocks.

- [ ] Run `read_site_readiness` on the confirmed Site and Version. Its `delivery`
  must not be `failed`, and `check_delivery.cjs` must have passed on the
  published address; the report cannot measure LCP, picture choice or WebKit.
- [ ] Fix each `warning` and `suggestion` with the tool its `fix` names, or
  record why it stays open as a notebook decision. A missing default share image is a
  suggestion; leave it when the owner chose to skip it.
- [ ] Save the result as qa/launch-readiness.md: date, Site, Version, deployed
  revision, each open item with its decision, and the next review date.
- [ ] After publication, run it again. It reads saved content and settings, so
  confirm in Search Console itself that the property is verified and the
  sitemap is submitted, and record the date in the notebook's seo document (Measurement).
- [ ] Keep `get_migration_launch_report` as the separate gate for migrations.

Commands/dependencies/limits: scripts/README.md. Design: workflows/design.md.
Follow existing owner authorization; test publication, traffic cutover and
indexing have distinct effects but do not require repeated approval if covered.


- [ ] Check heading role spacing, slot gap and responsive vertical padding in the browser.
- [ ] Review global/current navigation colors against the real parent background.
- [ ] Check intrinsic-width image and full-image hero framing at breakpoint boundaries.
- [ ] Test click-to-load video with keyboard; no provider request before activation.
- [ ] Review matched drafts, unpublished targets and redirect chains before launch.
- [ ] Explicitly save working copies, or obtain approval to publish saved content only.

## Design tokens (Core 0.2.106+)

- [ ] Run `lint_design_tokens` before launch and after major design changes.
- [ ] Review hardcoded colours, fonts and sizes; record justified exceptions as notebook decisions.
- [ ] Dry-run colour migration; do not infer semantic roles from equal hex values.
- [ ] Change primary and surface in a test Version: header, footer, cards, menus and buttons follow without block edits at mobile/tablet/desktop widths. Restore the test settings.
- [ ] Report actual versus simulated before/after counts separately; do not claim a migration was applied from a dry run.

- [ ] Before source retirement, review workflows/source-media.md: unused originals,
  print files, private archive manifest, verified copies and a restore test.
- [ ] Review ICC-converted derivatives visually; preserve originals separately.
- [ ] Verify Analytics configuration and actual beacon/cookie behavior after build.
- [ ] Fonts on the published address: `/_typeroll/fonts/fonts.css` has `@font-face`
  rules for each chosen family, every font file returns 200, no request goes to
  fonts.googleapis.com/fonts.gstatic.com, and `document.fonts` shows each family loaded.
- [ ] The site's own domain is saved together with its own media host,
  `media.<registrable domain>`, or the notebook says why it is not
  (workflows/new-site.md, "The site's own media host").
- [ ] Read domain publication intent before deployment; distinguish test-host
  updates, future-host candidates and explicit traffic approval.
- [ ] Inspect the frozen candidate's noindex/robots output, not only current CMS settings.
- [ ] Review owner facts and dates against the chosen preserve/renew text policy.

## Page notes

Page notes live in the Site notebook (kind `page_note`). Read a Page's note
before editing it and add a dated log line afterward. At each editorial review,
check the rendered Page and every external link, and record the result in the
note's log. The notebook is never published.

- Before a render-version upgrade, screenshot 390, 768 and 1440px and record
  computed boxes from a preview at the current version and one at the target
  `render_version`. Compare those two; comparing the live site after the upgrade
  hides regressions. Vertical shifts count as differences. Re-check site or Page
  CSS that targets platform markup (`.block-section-inner`, `[data-block]` internals).
- After a Core rendering upgrade, compare typography and spacing at 375, 768
  and 1280px. Opening headings in cards, boxes and sections must not add the
  editorial heading's top margin. Check actual fonts as well as the Site settings
  scale preview. Run `node scripts/typeroll/check_heading_spacing.cjs <origin>`
  and review deliberate exceptions in the notebook's decisions.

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


### Bulk content and image edits

- Send only changed fields. Use `batch_update_pages` for Page-specific edits,
  inspect each result and retry only failed entries. Review earlier drafts before save.
- For a library-wide `replace_media`, review the dry run and all-version scope;
  inspect preview image proportions, crops and editorial alt text before publishing.
  The replacement leaves saved Page bodies and the current live publication intact.

// Pages tools. Read + write + batch + blocks-view + preview.

import { z } from 'zod';
import { ok, withErrorBoundary, versionParam, writeAuthority, SAVE_PARAM_DESCRIPTION, SAVE_WHEN_ASKED, type ToolDef } from './helpers.js';

const answerSources = z.record(z.string(), z.object({ source_url: z.string().url().optional(), import_run_id: z.string().max(200).optional() }).strict()).optional().describe('Evidence per schema leaf path. Actor and timestamp are always assigned by the server; unchanged answers are not confirmed.');

function authorityBody(args: { override_reason?: string }): Record<string, string> {
  return args.override_reason ? { override_reason: args.override_reason } : {};
}

function v(version?: string): Record<string, string | undefined> | undefined {
  return version ? { version } : undefined;
}

export const pageTools: ToolDef[] = [
  {
    name: 'read_page_authority',
    description: 'Inspect saved custom-field authority before an import. Returns a revision and source for explicit schema leaf paths, without values or actor identities. Keyed items use programs/@stable-id/name; escape ~ as ~0 and / as ~1. Requires editor access. An absent source is explicitly unattributed, never inferred from ordinary read_page.',
    inputSchema: { page_id: z.string(), paths: z.array(z.string().min(1).max(1000)).min(1).max(100), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId,
      `pages/${encodeURIComponent(args.page_id)}/authority`, { paths: JSON.stringify(args.paths), ...v(args.version) }))),
  },
  {
    name: 'import_page_fields',
    description: 'Save low-priority research/import changes to individual custom-field leaves. Requires the current revision from read_page_authority and explicit import in each field’s writable_by. Preserves unspecified fields and keyed-list items; never downgrades protected answers. Atomic 409 on conflicts, including an existing unsaved draft. No arbitrary provenance, item insertion/removal, or URL changes. This saves immediately; it does not publish the website.',
    inputSchema: {
      page_id: z.string(), base_revision: z.string().regex(/^[a-f0-9]{64}$/),
      changes: z.array(z.object({ path: z.string().min(1).max(1000), value: z.json() }).strict()).min(1).max(100),
      source_url: z.string().url().max(2000).optional(), import_run_id: z.string().min(1).max(200).optional(), version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { page_id, version, ...body } = args;
      return ok(await client.post(siteId, `pages/${encodeURIComponent(page_id)}/import`, body, v(version)));
    }),
  },
  {
    name: 'relocate_page_answers',
    description: 'One-time, reviewed move of accepted custom-field answers to other paths of the same Page (for example from a company group to one of its programs: `sales_support_answers/training` → `program_answers/@<program id>/sales_support/training`), keeping each answer\'s original source, author, time, evidence and protection, including protection a parent group gives it and a whole emptied group. Paths use the read_page_authority notation (keyed items as @<stable id>, which must exist). Never replaces a target with its own attribution (also an explicit clear or an emptied group) or a different value, and leaves a target that already has the same answer, and its attribution, untouched. The source stays in place. Refused while an unsaved draft or a pending owner review changes the affected fields. Requires base_revision from read_page_authority and a reason; send dry_run: true first. Returns a receipt per move (relocated, already_present, protected_target, conflicting_target, missing_source) without values or identities. Owner-organization site administrators only.',
    inputSchema: {
      page_id: z.string(), base_revision: z.string().regex(/^[a-f0-9]{64}$/), reason: z.string().min(1).max(500),
      moves: z.array(z.object({ from: z.string().min(1).max(1000), to: z.string().min(1).max(1000) }).strict()).min(1).max(200),
      dry_run: z.boolean().optional(), version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { page_id, version, ...body } = args;
      return ok(await client.post(siteId, `pages/${encodeURIComponent(page_id)}/relocate-answers`, body, v(version)));
    }),
  },
  {
    name: 'list_pages',
    description:
      'List pages on the active site. Returns id, title, slug, status, parent (the id of the page above it in the site tree, or null at the top level), SEO summary and has_unsaved_changes (true while the page has an unsaved draft; the listed fields are the saved values) (no html_content by default — use read_page or batch_read_pages for body content). Supports filtering by status and forward-cursor pagination. Pass full=true to include html_content + blocks in the response.',
    inputSchema: {
      status: z.enum(['draft', 'review', 'unlisted', 'published', 'all']).optional(),
      sort_by: z.string().optional().describe('Sort field; defaults to the selected content type’s order. Unfiltered lists use stable Page IDs.'),
      sort_order: z.enum(['asc', 'desc']).optional(),
      content_type: z.string().optional().describe('Filter Pages by content type ID.'),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().optional(),
      full: z.boolean().optional().describe('Set true to include html_content + blocks. Default false (summary only) to avoid large payloads on sites with many pages.'),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.get(siteId, 'pages', {
        status: args.status,
        content_type: args.content_type,
        sort_by: args.sort_by,
        sort_order: args.sort_order,
        limit: args.limit,
        cursor: args.cursor,
        full: args.full ? 'true' : undefined,
        ...v(args.version),
      });
      return ok(res);
    }),
  },
  {
    name: 'read_page',
    description: 'Fetch one page in full — title, slug, status, html_content, SEO fields. Returns the DRAFT VIEW: the saved page with any unsaved draft (working copy) overlaid, plus has_unsaved_changes, and `visibility` beside the page: what visitors see of the saved version now and what waits for a publication (see read_page_visibility). Use it to edit a page; for the published text itself, use read_published_page.',
    inputSchema: {
      page_id: z.string(),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.get(siteId, `pages/${encodeURIComponent(args.page_id)}`, v(args.version));
      return ok(res);
    }),
  },
  {
    name: 'read_published_page',
    description: 'Read the page as it was last verifiably published in this version: public title, fields, address, source revision, publication ID and body, the readable text of that same publication. ' +
      'body.text is Markdown (the page\'s published index.md rendition: title, description, address, public fields and the words, links, images, lists and tables of its visible blocks or HTML; no layout, header, footer, forms or scripts). ' +
      'Long bodies come in parts: body.truncated is true and body.next_offset is the offset of the next part, null at the end. include_html: true adds body.html, escaped semantic HTML for the same part. ' +
      'Never includes a working copy, drafts, private fields, hidden blocks or pending proposals. Returns 404 when no verified publication exists. ' +
      'Use this, not read_page, for published content and for facts intended for external messages; revision covers the public facts, publication_id the whole source.',
    inputSchema: {
      page_id: z.string(),
      max_chars: z.number().int().min(100).max(100000).optional().describe('Characters of body.text to return, 100–100000 (default 32000). A part ends at a paragraph, line or word boundary when one is near.'),
      offset: z.number().int().min(0).optional().describe('Start of body.text in the whole rendition (default 0). Pass the previous body.next_offset to read the next part.'),
      include_html: z.boolean().optional().describe('Also return body.html for the same part. Default false.'),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `pages/${encodeURIComponent(args.page_id)}/published`, {
      ...v(args.version),
      ...(args.max_chars !== undefined ? { max_chars: args.max_chars } : {}),
      ...(args.offset !== undefined ? { offset: args.offset } : {}),
      ...(args.include_html ? { include_html: 'true' } : {}),
    }))),
  },
  {
    name: 'find_record_appearances',
    description: 'Where a record without a page of its own (own_page false, or a content type with no route_template, such as a match or a partner) is shown. ' +
      'places lists the pages, page templates, header and footer whose saved lists include it, with addresses; state says shown, outside_limit (the list shows only its first records), other_dates (upcoming or past only) or missing_image (a logo list). ' +
      'referenced_by lists the records whose fields refer to it. For a draft the answer says where it will be shown once it is visible. ' +
      'complete: false means that only pages_checked of pages_total pages were read, so places on the others are missing. ' +
      'Use it when an editor thinks such a record is gone, and before hiding or deleting one. A record with a page of its own answers record_has_own_page with its address.',
    inputSchema: { page_id: z.string(), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `pages/${encodeURIComponent(args.page_id)}/appearances`, v(args.version)))),
  },
  {
    name: 'read_page_visibility',
    description: 'What visitors see of a page or record now, and what waits for a publication. The same `visibility` object as in the answer of every write to a page. ' +
      'state: visible (visitors see the saved version), waiting (saved; shows when the site is published), updating (a live file is being written; settled: false, ask again in a few seconds), failed (it did not reach the live site; problem says why and what to do), not_listed (no list shows it), leaving (a draft or deleted, but still on the site), draft, scheduled, deleted or unknown. ' +
      'visible_since, shown_in (lists and pages that show it now), waits_for_publication (pages and lists that keep the earlier version until the site is published, and search), earlier_version_visible, unsaved_changes, scheduled. ' +
      'live_on_save: true means that saving or changing the status of this record is public at once, without a publication, so it needs the editor\'s decision like a publication does. ' +
      'Never call a record "saved, not published" when state is visible, and never say visitors see a change unless state is visible: pass on `message`.',
    inputSchema: { page_id: z.string(), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `pages/${encodeURIComponent(args.page_id)}/visibility`, v(args.version)))),
  },
  {
    name: 'retry_page_visibility',
    description: 'Write again what did not reach the live site for a record in a list that updates at once (state failed, or leaving with a problem), and answer with its visibility. Changes no content and publishes nothing. When it fails again, publishing the site also shows the saved version.',
    inputSchema: { page_id: z.string(), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, `pages/${encodeURIComponent(args.page_id)}/visibility`, {}, v(args.version)))),
  },
  {
    name: 'batch_read_pages',
    description:
      'Read up to 200 pages in a single call. Returns pages_by_id — a map keyed by page_id for easy lookup — plus a not_found list. Each page has `visibility` (see read_page_visibility). Use to bulk-load context before a redesign sweep.',
    inputSchema: {
      page_ids: z.array(z.string()).min(1).max(200),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.post<{ pages: { page_id: string; found: boolean; page?: Record<string, unknown>; visibility?: unknown }[] }>(
        siteId,
        'pages/batch-read',
        { page_ids: args.page_ids },
        v(args.version),
      );
      // Transform array → map keyed by page_id for ergonomic access.
      const pages_by_id: Record<string, unknown> = {};
      const not_found: string[] = [];
      for (const entry of res.pages ?? []) {
        if (entry.found && entry.page) pages_by_id[entry.page_id] = entry.visibility ? { ...entry.page, visibility: entry.visibility } : entry.page;
        else not_found.push(entry.page_id);
      }
      return ok({ pages_by_id, not_found });
    }),
  },
  {
    name: 'create_page',
    description:
      'Create a new page. Every new page is built with blocks inside its content type\'s template (same as the portal UI\'s "New page" button); never choose a format. ' +
      'Send the body as `blocks`, or as `body_html`: HTML without the title, which becomes one Text block (core/prose) inside the template\'s content area. ' +
      'Without either, the tree is seeded with an empty Text block (and the title as H1 when there is no template). ' +
      'A created page is saved; `visibility` in the answer says whether visitors see it now or when the site is published (a published record in a list that updates at once is public immediately). Warning page_looks_empty means the page has only its title (no body, no template, the plain page content type): finish it with update_page (blocks or body_html, save:true) or remove it with delete_page; for a news item or other record, create it with its content_type instead. ' +
      'The template shows the title, date, featured image and other parts from the page\'s own fields, so put the title in `title` and images in the field the template reads (e.g. og_image or the type\'s image field), not in the body. ' +
      'Whole-page HTML is not available for new pages: content_mode "html" or html_content is refused with 400 { code: "html_mode_removed" }. ' +
      'When the template already shows the title as H1, an H1 in body_html that repeats the title is removed and other H1s become H2 (warning duplicate_h1). ' +
      'A raw HTML block (core/html) is an exception for specially designed pages: a new one needs the editor\'s approval on the block, approval: { approved_by, reason } ' +
      '(else 400 html_block_requires_approval); the site setting allow_html_block: false refuses it (html_block_disabled), and in a page built on a template the template\'s Page content block must allow it (html_block_not_in_template). ' +
      'Warning featured_image_not_rendered means the template\'s featured image will not show this page\'s image (it is in another field, or the page is an HTML page). ' +
      'Slug is derived from the title when omitted. Default status is "draft". ' +
      'Address conflicts: an explicit slug or path that another page already uses (drafts and unsaved drafts included) ' +
      'fails with 409 { code: "slug_in_use" | "path_in_use", details: { page_id, path } } — edit that page or choose another slug; ' +
      'the address is never changed silently. Only a title-derived slug is numbered (e.g. "tack" → "tack-2"), and the response then ' +
      'carries warnings: [{ code: "slug_adjusted", requested, slug, path, conflicting_page_id }]. ' +
      'A field the content type marks required must have a value before a page is published, unlisted or scheduled, and cannot be emptied on such a page: ' +
      'the write fails with 400 { code: "required_fields_empty", details: { fields } } and changes nothing. On a draft it is only a warning. ' +
      'Warning recommended_fields_empty lists fields that should be set but stop nothing. Both name the choices: set them, ' +
      'or ask the person when the content does not make the value clear. Every page write reports them until they are set. ' +
      'Warnings repeated_page_without_type and repeated_layout_without_template mean the page looks like one of a series ' +
      '(articles, events, staff, products): decide on a content type and template before you create more. ' +
      'Homepage convention: pass slug="" (empty string) or omit slug and set title to "Home"; ' +
      'the server stores it under id "home" with slug "". ' +
      'Slug must be a single path segment (no slashes). For nested URLs like ' +
      '/erbjudanden/sommar or /tjanster/design, set the optional `path` field explicitly — ' +
      'e.g. path="/erbjudanden/sommar". For pages with the same schema use a content type with route_template ' +
      '(see tr-blog), but for a small group of bespoke pages sharing a URL prefix, ' +
      '`path` is the right primitive. ' +
      'Returns the created page (blocks for blocks-mode, html_content for html-mode) including ' +
      '`url` (the resolved live URL). Malformed links and linked images without alt text or other name are stored as written and listed in ' +
      '`validation_issues` ({ code, severity, message, href, page_id, page_title, path, block_id, block_type, field }); ' +
      'severity error (e.g. link_invalid for "http:// www.example.com", image_link_unnamed for a linked image without alt) refuses publication until fixed; ' +
      'validation_issues_total appears beyond 100. update_page, replace_page and batch_update_pages report the same.',
    inputSchema: {
      write_mode: z.enum(['editor', 'import']).optional().describe('Default editor. Use import for research/migration seeding so later owner answers outrank it. Fields must explicitly allow import; server assigns provenance. Does not reclassify existing pages.'),
      title: z.string().min(1),
      content_type: z.string().optional().describe('Content type ID; defaults to page.'),
      fields: z.record(z.string(), z.unknown()).optional().describe('Custom field values defined by the content type.'),
      slug: z.string().optional().describe('URL slug — single path segment, no slashes (e.g. "about", "kontakt"). Empty string "" = homepage. For nested URLs set the `path` field explicitly — `slug` stays a leaf id. Already in use → 409 slug_in_use naming the existing page; omit it to derive one from the title (numbered with a slug_adjusted warning on conflict).'),
      path: z.string().optional().describe('Optional explicit URL path for nested pages (e.g. "/erbjudanden/sommar-2026"). When set, takes precedence over slug for routing. Must start with "/", lowercase a-z/0-9/-/_/ only, no "..", no "//", no trailing slash. Slug is still required as the leaf id but two pages CAN share a slug under different paths.'),
      parent: z.string().nullable().optional().describe('The page above this one in the site tree: a page id from list_pages, or null for the top level. Gives breadcrumb ancestry and "children" menu items; it is not the address, which `path` decides. Set both for a page "under" another page. Left out, a page whose `path` is directly below an existing page\'s address is placed under that page (warning parent_inferred). A value that is not a page id is refused with invalid_parent (400). An id that is not a page yet is stored as written, with the warning parent_not_found, so pages can be created in any order.'),
      content_mode: z.enum(['blocks', 'html']).optional().describe('Leave it out: every new page is "blocks". "html" is refused with html_mode_removed (whole-page HTML is not available for new pages).'),
      html_content: z.string().optional().describe('Not accepted for new pages: a non-empty value is refused with html_mode_removed. Send body_html instead.'),
      body_html: z.string().optional().describe('The body as HTML, without the title. Becomes one Text block (core/prose) inside the template\'s content area. Send blocks or body_html, not both.'),
      blocks: z.array(z.any()).optional().describe('Block tree. Omit (or send body_html) to get the default seed. A new core/html block needs approval: { approved_by, reason } on the block.'),
      status: z.enum(['draft', 'review', 'unlisted', 'published']).optional(),
      breadcrumb_label: z.string().max(200).nullable().optional().describe('Optional short breadcrumb label. Leaves Page title, SEO title and route unchanged; null/empty uses the title.'),
      excerpt: z.string().max(1000).nullable().optional().describe('Plain-text summary (up to 1000 characters) shown by template/page_excerpt ({{page.excerpt}}) and Page cards in listings. Every content type has it; when the type defines its own excerpt field the value is stored there. Saved like other content (draft until saved); null clears it.'),
      seo_title: z.string().optional(),
      footer_spacing: z.enum(['auto', 'none']).optional().describe('auto uses site footer spacing unless the final block sets its own. none deliberately meets the footer edge to edge; keeps block padding and suppresses the zero-spacing warning.'),
      append_seo_suffix: z.boolean().optional().describe('Set false to omit the site default SEO suffix on this page.'),
      seo_description: z.string().optional(),
      og_title: z.string().optional(),
      og_description: z.string().optional(),
      og_image: z.string().optional(),
      seo_image_alt: z.string().optional(),
      alternates: z
        .array(z.object({ hreflang: z.string(), href: z.string() }))
        .optional()
        .describe('Cross-domain hreflang cluster: the equivalents of THIS page on sister language sites, as [{ hreflang, href }]. One Typeroll site owns one domain, so a multi-language family (example.se / example.de / example.co.uk) is several sites and the mapping can\'t be derived — declare it here. List only the OTHER variants; the renderer injects this page\'s self-reference automatically. hreflang is a BCP-47 tag ("sv", "en-GB") or "x-default"; href must be an absolute http(s) URL. Invalid entries are rejected at write time with the reason, so a half-written cluster never ships. Every page in a cluster must link every other one — write all sides.'),
      schema_type: z.string().optional().describe('Free-form Schema.org type ("Service", "Course", "Product", …) for auto JSON-LD.'),
      kind: z.enum(['page', 'article']).optional(),
      author: z.string().optional(),
      language: z.string().optional().describe('BCP-47 tag overriding the site default (e.g. "en" on an otherwise Swedish site).'),
      id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/).optional().describe('Page id to use instead of one derived from the address; keeps references such as parent or filter values stable. A taken id fails with 409; it is never replaced.'),
      own_page: z.boolean().optional().describe('Default true. Set false for a record that only appears in lists: it gets no address and no page of its own. Only for content types with a URL pattern, never for ordinary pages.'),
      date_published: z.string().optional().describe('Publication date as an ISO date or datetime, such as the original date of an imported article.'),
      sort_order: z.number().finite().optional().describe('Manual Page order; lower numbers come first in ascending lists. Content types and listings choose how to sort.'),
      template: z.string().nullable().optional().describe('Allowed Page template ID; null uses the content type default.'),
      image_sizes_default: z.string().optional().describe('Per-page default `sizes` for responsive images (e.g. "(max-width: 640px) 360px, 560px"). Overrides the site setting; a per-<img> `sizes` attr still wins. Set when this page\'s images render narrower than the generic default so the browser stops over-fetching.'),
      custom_css: z.string().optional().describe('Per-page CSS, injected into <head> as a <style> AFTER the site-level custom_css (so it overrides site styling). This is the RIGHT home for page-specific styling — page metadata, not content. Put a page\'s <style> here instead of stuffing it into a core/html block (which is opaque and un-editable in the visual editor). Syntax errors refuse the write; target s-<style> classes or block custom_class rather than [data-block]/.block-* platform markup.'),
      save: z.boolean().optional().describe('Accepted for symmetry with update_page and ignored: a created page is always saved.'),
      ...writeAuthority,
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { version, save: _alwaysSaved, ...body } = args;
      const res = await client.post(siteId, 'pages', body, v(version));
      return ok(res);
    }),
  },
  {
    name: 'update_page',
    description:
      'Shallow-merge update on a page, including its short breadcrumb label and excerpt (only the fields you pass change). BUFFER MODEL: content fields land in the page\'s unsaved DRAFT (working copy) — invisible to deploys and default previews until saved; `status`/`date_published` apply immediately, and for a record in a list that updates at once that changes what visitors see at once (read `visibility.live_on_save` first); the first publication of an undated page sets `date_published`. A slug or path another page already holds is refused (code slug_in_use or path_in_use, with the id and path of the page that holds it). Returns the draft view of the page.' + SAVE_WHEN_ASKED + ' For "replace this page entirely", use replace_page. This tool does not accept content_mode; an existing HTML page can switch to blocks with `set_page_mode`, never back. body_html replaces the body of a blocks page with one Text block (warning duplicate_h1 when the template already shows the title as H1). html_content edits an existing HTML page; on a blocks page a new html_content is refused (html_mode_removed). A new core/html block needs approval: { approved_by, reason } on the block. Warnings may include featured_image_not_rendered.',
    inputSchema: {
      page_id: z.string(),
      patch: z
        .object({
          title: z.string().optional(),
      fields: z.record(z.string(), z.unknown()).optional(),
          slug: z.string().optional(),
          html_content: z.string().optional().describe('Body HTML of an existing HTML page. Refused on a blocks page (html_mode_removed): send body_html or blocks.'),
          body_html: z.string().optional().describe('Blocks pages: the whole body as HTML without the title, stored as one Text block. Replaces the block tree. Refused on an HTML page (page_in_html_mode).'),
          blocks: z.array(z.any()).optional().describe('Block tree, only used when content_mode="blocks". A new core/html block needs approval: { approved_by, reason } on the block. A select value the write sets or changes outside the field\'s options (e.g. level 2 instead of "h2") is refused with 400 invalid_field_value; one a block already held is only warned about (field_type_mismatch). From Core 0.3.45, retitling core/heading or core/rich_heading preserves its existing anchor by default; supply anchor_id to change it, or null to request generated ids. Prose/HTML heading changes still warn heading_anchor_changed.'),
          status: z.enum(['draft', 'review', 'unlisted', 'published']).optional(),
          publish_at: z.string().nullable().optional().describe(
            'Scheduled publishing (0.29.0+): ISO datetime at which the platform flips status → published AND publishes the site; a record in a list that updates at once shows there right away. Applies immediately (publish state, never drafted); null clears the schedule. Requires the SAVED content to be ready — schedule after save_changes/commit.',
          ),
          date_published: z.string().optional().describe('Publication date as an ISO date or datetime, such as the original date of an imported article. Applies immediately, like status.'),
          unpublish_at: z.string().nullable().optional().describe(
            'Scheduled unpublish: ISO datetime at which status flips back to draft (+ deploy). Null clears.',
          ),
          kind: z.enum(['page', 'article']).optional(),
          author: z.string().optional(),
          language: z.string().optional(),
          breadcrumb_label: z.string().max(200).nullable().optional().describe('Optional short breadcrumb label. Leaves Page title, SEO title and route unchanged; null/empty uses the title.'),
          excerpt: z.string().max(1000).nullable().optional().describe('Plain-text summary (up to 1000 characters) shown by template/page_excerpt and Page cards. Lands in the draft like other content; null clears it.'),
          seo_title: z.string().optional(),
          footer_spacing: z.enum(['auto', 'none']).optional().describe('auto uses site footer spacing unless the final block sets its own. none deliberately meets the footer edge to edge; keeps block padding and suppresses the zero-spacing warning.'),
          append_seo_suffix: z.boolean().optional().describe('Set false to use seo_title/page title verbatim without the site suffix.'),
          seo_description: z.string().optional(),
          og_title: z.string().optional().describe("Sharing title for OpenGraph/Twitter. Empty uses the SEO title."),
          og_description: z.string().optional().describe("Sharing description for OpenGraph/Twitter. Empty uses the SEO description."),
          og_image: z.string().optional(),
          seo_image_alt: z.string().optional().describe('Alt text for og:image/twitter:image. Uses the public mapped image alt when that image is selected; explicit images retain the HTML alt fallback.'),
          canonical_url: z.string().optional(),
          path: z.string().optional().describe('Explicit URL path for nested pages (e.g. "/erbjudanden/sommar-2026"). Takes precedence over slug for routing; changing it auto-creates a 301 from the old URL on save.'),
          parent: z.string().nullable().optional().describe('Move the page in the site tree: the id of its new parent page, or null for the top level. The parent gives breadcrumb ancestry and "children" menu items; the address does not change, so no redirect is made. Drafted like other content. Refused with parent_not_found (400), parent_cycle (409: the page itself or a page below it) or structure_locked (403).'),
          noindex: z.boolean().optional(),
          nofollow: z.boolean().optional(),
          own_page: z.boolean().optional().describe('Set false for a record that only appears in lists: it has no address and no page of its own. Turning it on again needs a publication before the link works. Not for ordinary pages.'),
          alternates: z
            .array(z.object({ hreflang: z.string(), href: z.string() }))
            .nullable()
            .optional()
            .describe('Cross-domain hreflang cluster: the equivalents of THIS page on sister language sites, as [{ hreflang, href }]. One Typeroll site owns one domain, so a multi-language family (example.se / example.de / example.co.uk) is several sites and the mapping can\'t be derived — declare it here. List only the OTHER variants; the renderer injects this page\'s self-reference automatically. hreflang is a BCP-47 tag ("sv", "en-GB") or "x-default"; href must be an absolute http(s) URL. Invalid entries are rejected at write time with the reason, so a half-written cluster never ships. Every page in a cluster must link every other one — write all sides. Pass null to clear the cluster.'),
          lastmod_override: z.string().optional().describe('Override the sitemap <lastmod>. Empty string suppresses lastmod for this page entirely.'),
          image_sizes_default: z.string().optional().describe('Per-page default `sizes` for responsive images (e.g. "(max-width: 640px) 360px, 560px"). Overrides the site setting; a per-<img> `sizes` attr still wins. Set when this page\'s images render narrower than the generic default so the browser stops over-fetching the larger variant.'),
          custom_css: z.string().optional().describe('Per-page CSS, injected into <head> as a <style> AFTER the site-level custom_css (so it overrides site styling). The RIGHT home for page-specific styling — put a page\'s <style> here instead of stuffing it into a core/html block.'),
          json_ld: z.string().optional(),
          schema_type: z.string().optional().describe('Free-form Schema.org type ("Service", "Course", "Product", …) used for auto JSON-LD emission. Use service.* for Service-specific fields.'),
          service: z
            .object({
              price: z.union([z.number(), z.string()]).optional(),
              price_currency: z.string().optional().describe('ISO 4217 (SEK, EUR, USD).'),
              duration: z.string().optional(),
              description: z.string().optional(),
              url: z.string().optional(),
            })
            .optional(),
          sort_order: z.number().finite().nullable().optional(),
          template: z.string().nullable().optional().describe('Allowed template ID; null restores the content type default.'),
        })
        .passthrough(),
      answer_sources: answerSources,
      ...writeAuthority,
      save: z.boolean().optional().describe(
        SAVE_PARAM_DESCRIPTION,
      ),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.patch(
        siteId,
        `pages/${encodeURIComponent(args.page_id)}`,
        { ...args.patch, ...(args.answer_sources ? { answer_sources: args.answer_sources } : {}), ...authorityBody(args), ...(args.save ? { save: true } : {}) },
        v(args.version),
      );
      return ok(res);
    }),
  },
  {
    name: 'replace_page',
    description:
      'Full replace of a page\'s writable content fields (PUT) — omitted fields are cleared. BUFFER MODEL: the replacement is an unsaved DRAFT until committed; pass save:true to commit in the same call.' + SAVE_WHEN_ASKED + ' Use update_page for shallow merge. ' +
      'The page keeps its mode. Send the body as page.blocks or page.body_html (HTML without the title, stored as one Text block inside the template\'s content area; an H1 the template already shows is removed with warning duplicate_h1). ' +
      'content_mode "html" and a new html_content on a blocks page are refused (html_mode_removed); an existing HTML page keeps html_content. A new core/html block needs approval: { approved_by, reason } on the block. Warnings may include featured_image_not_rendered.',
    inputSchema: {
      page_id: z.string(),
      page: z.object({
        title: z.string().min(1),
        body_html: z.string().optional().describe('The body as HTML without the title; becomes one Text block. Send blocks or body_html, not both.'),
      }).passthrough(),
      answer_sources: answerSources,
      ...writeAuthority,
      save: z.boolean().optional().describe(
        SAVE_PARAM_DESCRIPTION,
      ),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.put(
        siteId,
        `pages/${encodeURIComponent(args.page_id)}`,
        { ...args.page, ...(args.answer_sources ? { answer_sources: args.answer_sources } : {}), ...authorityBody(args), ...(args.save ? { save: true } : {}) },
        v(args.version),
      );
      return ok(res);
    }),
  },
  {
    name: 'batch_update_pages',
    description:
      'Apply per-page patches in one call (up to 200 entries). Each entry is { page_id, patch, save?, answer_sources? }; failures are reported per-row, the rest still apply. BUFFER MODEL: content patches land in each page\'s unsaved draft; per-entry save:true (or the top-level save flag) commits — use it when the editor asked for the change, and tell them what visitors see, from each row\'s `visibility.message`; an unsaved row carries the warning working_copy_unsaved. Returns results with saved (whether this patch reached saved storage), staged (draft field names), applied_immediately (status/schedule field names) and, when the content of the entry has malformed links or linked images without a name, validation_issues (see create_page). A status-only patch is saved immediately and does not commit earlier drafts. content_mode is rejected per-row; switch an existing HTML page to blocks with set_page_mode. A patch may carry body_html (one Text block, as in update_page); html_content is only for existing HTML pages.',
    inputSchema: {
      updates: z
        .array(
          z.object({
            page_id: z.string(),
            patch: z.record(z.string(), z.unknown()),
            save: z.boolean().optional(),
            answer_sources: answerSources,
            ...writeAuthority,
          }),
        )
        .min(1)
        .max(200),
      save: z.boolean().optional().describe('Commit every entry\'s draft (shorthand for save:true on each).'),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const updates = args.save
        ? args.updates.map((u: { page_id: string; patch: Record<string, unknown>; save?: boolean }) => ({ ...u, save: true }))
        : args.updates;
      const res = await client.post(siteId, 'pages/batch-write', updates, v(args.version));
      return ok(res);
    }),
  },
  {
    name: 'clone_page',
    description:
      'Duplicate an existing page under a new title + slug. Use this when you want a near-copy of an existing page as the starting point (e.g. duplicate "Privatflytt" → "Privatflytt Härnösand"). The new page is created as a draft regardless of the source\'s status. Returns the created page. An HTML page (kept from an import) cannot be cloned, because a copy would be a new HTML page: create the new page with create_page and blocks or body_html (html_mode_removed). Same address rule as create_page: a slug you pass that is already in use fails with 409 slug_in_use (details: { page_id, path }); a slug derived from the title is numbered and reported in warnings (code slug_adjusted).',
    inputSchema: {
      source_page_id: z.string(),
      title: z.string().min(1).describe('Title for the new page.'),
      slug: z.string().optional().describe('Slug for the new page. Omit to derive it from the title. A slug already in use is refused (409 slug_in_use), never changed.'),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      // 1. Read the source — full body + SEO fields.
      const sourceRes = await client.get<{ page: Record<string, unknown> }>(
        siteId,
        `pages/${encodeURIComponent(args.source_page_id)}`,
        v(args.version),
      );
      const src = sourceRes.page;
      // 2. Build the new page body. Title + slug from args, everything else
      //    copied — except the new page always starts as a draft so cloning
      //    a published page doesn't accidentally publish a half-edited copy.
      // Critical: preserve the source's content_mode exactly. Without
      // this, create_page falls back to its blocks-default and seeds a
      // fresh heading+prose tree, leaving the clone with TWO content
      // sources (the copied html_content AND a default blocks[]). Bug
      // surfaced in MCP-FEEDBACK-2.md from the Sundsvallsflytt demo build.
      const srcMode = (src.content_mode as 'blocks' | 'html' | undefined) ?? 'html';
      // Whole-page HTML is closed for new pages: the server refuses an HTML
      // copy (html_mode_removed) and says to build the new page with blocks.
      const body: Record<string, unknown> = {
        title: args.title,
        content_type: src.content_type,
        fields: src.fields,
        content_mode: srcMode,
        ...(srcMode === 'html' ? { html_content: src.html_content } : {}),
        blocks: srcMode === 'blocks' ? (src.blocks ?? []) : undefined,
        seo_title: src.seo_title,
        footer_spacing: src.footer_spacing,
        append_seo_suffix: src.append_seo_suffix,
        seo_description: src.seo_description,
        og_title: src.og_title,
        og_description: src.og_description,
        og_image: src.og_image,
        canonical_url: undefined,  // intentionally NOT copied — point of canonical is to differ
        noindex: src.noindex,
        nofollow: src.nofollow,
        own_page: src.own_page,
        kind: src.kind,
        author: src.author,
        json_ld: undefined,  // structured data is usually page-specific; force re-author
        template: src.template,
        parent: src.parent,
        custom_css: src.custom_css,
        language: src.language,
        image_sizes_default: src.image_sizes_default,
        status: 'draft',
      };
      if (args.slug !== undefined) body.slug = args.slug;
      if (typeof src.path === 'string' && src.path) {
        // Keep an explicit route's directory, never its old final segment.
        // Match the API's title-derived slug. A conflicting explicit path is
        // rejected by the API rather than silently moving the clone elsewhere.
        const slug = (args.slug ?? args.title.toLowerCase().normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '').slice(0, 80)) || 'page';
        body.slug = slug;
        const segments = src.path.replace(/^\/+|\/+$/g, '').split('/');
        segments.pop();
        body.path = '/' + [...segments, slug.replace(/^\/+|\/+$/g, '')].join('/');
      }
      // 3. Create. An explicit slug or path that is taken fails with 409
      //    (slug_in_use / path_in_use); a title-derived slug is numbered and
      //    reported in `warnings`.
      const created = await client.post(siteId, 'pages', body, v(args.version));
      return ok(created);
    }),
  },
  {
    name: 'delete_page',
    description: 'Delete a page or record (tombstoned on branches, removed on main). `visibility` in the answer says whether visitors still see it: it leaves lists that update at once within about a minute, its page and other lists when the site is published. Tell the editor that.',
    inputSchema: {
      page_id: z.string(),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.del(siteId, `pages/${encodeURIComponent(args.page_id)}`, v(args.version));
      return ok(res);
    }),
  },
  // get_page_blocks lives in tools/page-blocks.ts alongside the rest of
  // the block-tree mutation tools (add/update/move/remove/convert).
  {
    name: 'get_page_preview',
    description:
      "Get the WHOLE page rendered as one self-contained HTML document — header partial + block-rendered body + footer partial, with the site's settings CSS variables, global styles, the tree-shaken block-CSS bundle, block JavaScript, the Extension runtime and the cookie-consent banner all included, exactly as the portal Preview shows it. This is the single artifact for UNDERSTANDING what a page looks like and how its CSS actually cascades (get_page_blocks gives the editable block tree; this gives the rendered result). Returns { rendered_html, internal_links[] }. Pass annotate:true to tag every element with data-block-id + data-block-type so you can map the rendered HTML back to the block to edit. Forms render in preview mode, marked \"Preview – nothing is sent\": they validate and step through in the browser, then explicitly report that nothing was sent. They store nothing and run no actions — keep the forms runtime as is when building a review copy. For a clickable preview URL use get_preview_link instead.",
    inputSchema: {
      page_id: z.string(),
      annotate: z
        .boolean()
        .optional()
        .describe(
          'Tag every block root with data-block-id (the authored block id) + data-block-type so you can map a rendered element back to the exact block to mutate. Off by default.',
        ),
      include_working_copy: z
        .boolean()
        .optional()
        .describe(
          'Overlay unsaved drafts (working copies) on the render — yours and the editor\'s. Off by default (saved content only). Pass true to inspect your own uncommitted edits.',
        ),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const query: Record<string, string | undefined> = { ...(v(args.version) ?? {}) };
      if (args.annotate) query.annotate = 'true';
      if (args.include_working_copy) query.working_copy = 'true';
      const res = await client.get(
        siteId,
        `pages/${encodeURIComponent(args.page_id)}/preview`,
        query,
      );
      return ok(res);
    }),
  },
];

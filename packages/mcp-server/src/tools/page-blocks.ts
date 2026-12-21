// Page-block mutation tools: get/add/update/move/remove and friends. All
// target the active version (override with `version`).
//
// The AI agent uses these to author block-mode pages directly. Typeroll does
// not convert HTML into blocks; block pages are built with blocks.

import { z } from 'zod';
import { ok, withErrorBoundary, versionParam, COMMIT_WHEN_ASKED, type ToolDef } from './helpers.js';

/**
 * Per-route settings (Block.route_overrides). Strict, so a misspelled route
 * kind is refused instead of being dropped on the way to the server.
 */
const routeOverrideSchema = z.object({
  data_overrides: z.record(z.string(), z.unknown()).optional().describe('Field values merged over block.data on this route (shallow), checked like data.'),
}).strict();
const routeOverridesSchema = z.object({
  home: routeOverrideSchema.optional(),
  item: routeOverrideSchema.optional(),
  page: routeOverrideSchema.optional(),
  facet: routeOverrideSchema.optional(),
}).strict().describe(
  'Per-route settings, keyed by the page\'s route kind (its <body data-route>): home (the home page), item (an item of a content type other than page), page (an ordinary page), facet (a generated taxonomy page). On a route of that kind, data_overrides are merged over block.data before the block renders, in preview and in the build. Example for a shared header banner that is primary on the home page only: { "home": { "data_overrides": { "background": "primary" } } }. Use it instead of site CSS against body[data-route].',
);

const ROUTE_OVERRIDES =
  ' `route_overrides` ({ home | item | page | facet: { data_overrides } }) varies any setting of the block by route kind without duplicating it or writing site CSS, e.g. a header section with background secondary and { "home": { "data_overrides": { "background": "primary" } } }. Override keys are checked like data keys (400 `unknown_field` and `invalid_field_value`, `field_type_mismatch` warnings); a route that is not a route kind is 400.';

const HTML_ID_DESCRIPTION = 'The block\'s anchor: the id on its root element, so a link to #<html_id> (e.g. "#kontakt" in a menu) scrolls to it. Letters, digits, "-" and "_". Not anchor_id, anchor or id in data.';
const CUSTOM_CSS_DESCRIPTION = 'CSS for this block, added to the page as written and not scoped to the block, so it needs selectors: give the block a custom_class and write e.g. ".note { color: red; }". Declarations on their own ("color: red") have no effect and return a custom_css_outside_rule warning.';

const blockSchema = z.object({
  id: z.string().optional().describe('Stable id. Omit to let the server generate one.'),
  type: z.string().describe('Block type id, e.g. "core/heading", "core/section", or a custom "user/banner".'),
  data: z.record(z.string(), z.unknown()).optional().describe('Field values matching the block-type schema.'),
  children: z.array(z.any()).optional().describe('Nested blocks for container types.'),
  slots: z.array(z.array(z.any())).optional().describe('Slot contents for slot-container types.'),
  style_overrides: z.object({
    spacing_before: z.string().optional(),
    spacing_after: z.string().optional(),
    custom_css: z.string().optional().describe(CUSTOM_CSS_DESCRIPTION),
    custom_class: z.string().optional(),
    html_id: z.string().optional().describe(HTML_ID_DESCRIPTION),
  }).optional(),
  route_overrides: routeOverridesSchema.optional(),
  approval: z.object({
    approved_by: z.string().max(200).describe('Who approved the raw HTML block (name or email).'),
    reason: z.string().max(1000).describe('Why this page needs raw HTML instead of a native block.'),
  }).optional().describe('Required on a new core/html block on a Page: the editor\'s approval. A raw HTML block is an exception for specially designed pages; without it the write is refused (html_block_requires_approval). The server records when and by whom it was added.'),
}).passthrough();

/**
 * Generic container target. kind=page is the back-compat default — when
 * `page_id` is provided without `target`, the dispatcher synthesises
 * `{ kind: 'page', id: page_id }`.
 */
const targetSchema = z.object({
  kind: z.enum(['page', 'partial', 'template']).describe('Container kind. All content uses kind=page; the same block editor applies to every content type.'),
  id: z.string().describe('The page, partial (e.g. "header", "footer") or PageTemplate id.'),
}).describe('Address a page, partial or PageTemplate by its ID. All content uses kind=page; the same block editor applies to every content type.');

function v(version?: string): Record<string, string | undefined> | undefined {
  return version ? { version } : undefined;
}

/**
 * Write tools answer compactly by default: the changed block, its parent id,
 * slot index and position, has_unsaved_changes and any warnings, instead of
 * the container's whole tree (tens of kB for an article). `response: "tree"`
 * asks for the tree. Sent as a query parameter, which an older Core ignores
 * and answers with the tree, where an unknown body key would be refused.
 */
const responseParam = z.enum(['summary', 'tree']).optional().describe(
  'Answer shape. "summary" (the MCP default): the changed block, parent_id, slot_index, position, has_unsaved_changes and warnings. "tree" (the REST default when omitted): the same fields plus the whole block tree of the container as `blocks`.',
);

function writeQuery(version: string | undefined, response: 'summary' | 'tree' | undefined): Record<string, string | undefined> {
  return { ...v(version), response: response ?? 'summary' };
}

/** Block parts: per-instance part styles in block data. */
const PART_STYLES =
  ' `data.part_styles` ({ "<part>": "<style id>" }) gives named parts of the block a style on this block only, replacing a site-wide part style; read_block_type lists the type\'s `parts` and their targets (parts with a style_field, such as core/heading eyebrow → eyebrow_style_id, use that field instead). The map is replaced whole on update; null removes it. A part the block cannot style is 400 `unknown_field` at data.part_styles.<part> with suggestions; a value that is not a style id is `field_type_mismatch`; a style the site lacks (`unknown_style`) or of the wrong kind (`style_target_mismatch`) is refused with the styles that fit, as is text that fails both APCA and WCAG 2 AA on the part\'s background (`part_style_contrast`; an APCA-only miss is a warning). Below render version 37 part styles of template/page_breadcrumbs, page_author, site_logo and page_featured_image match nothing; such a choice is saved with a `part_style_needs_render_version` warning.';

const COMPACT_ANSWER = ' Answers with the changed block, `parent_id`, `slot_index`, `position` and `has_unsaved_changes` (the working copy differs from the saved content); pass `response: "tree"` for the whole tree, or call get_page_blocks.' + COMMIT_WHEN_ASKED;


/**
 * Resolve a (target | page_id) pair to a REST path prefix. Pages keep
 * routing through /pages/{id}/blocks for back-compat with older callers;
 * partials and templates route through /containers/{kind}/{id}/blocks
 * (the unified handler).
 */
function pathFor(target: { kind: string; id: string } | undefined, pageId: string | undefined): string {
  const kind = target?.kind ?? 'page';
  const id = target?.id ?? pageId;
  if (!id) throw new Error('Either target or page_id is required');
  if (kind === 'page') {
    return `pages/${encodeURIComponent(id)}/blocks`;
  }
  return `containers/${kind}/${encodeURIComponent(id)}/blocks`;
}

export const pageBlockTools: ToolDef[] = [
  {
    name: 'get_page_blocks',
    description:
      'Read the block tree of a container (page, partial, or page template). Use `target: { kind, id }` for partials/templates. For pages, `page_id` is the back-compat shorthand. Returns the DRAFT VIEW — the tree with any unsaved edits (yours or the editor\'s) included, i.e. exactly what the next mutation operates on. Empty array for HTML-mode pages. Always call this before any block mutation so you know what you\'re modifying.',
    inputSchema: {
      target: targetSchema.optional(),
      page_id: z.string().optional().describe('Shorthand for target={kind:"page", id:page_id}.'),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const path = pathFor(args.target, args.page_id);
      const res = await client.get(siteId, path, v(args.version));
      return ok(res);
    }),
  },
  {
    name: 'add_block',
    description:
      'Insert a block into a container (page, partial, or page template). BUFFER MODEL: block mutations on pages/partials edit the unsaved DRAFT — commit_working_copy is the explicit save. With no parent_id, inserts at the top level of the container. Otherwise inserts as a child (or into a slot for slot-containers). Position defaults to "end". Slot containers (core/columns, core/tabs — container: "slots"): slot_index picks the slot (0-based; defaults to 0) and works even if the parent instance has no slots array yet; a freshly added slot container gets its slots initialised to the type\'s arity. You can also pass the whole subtree inline via block.slots: [[...],[...]]. Pass `target: { kind: "partial", id: "header" }` to drop a block into the header on every page, etc. `page_id` is the legacy shorthand. A `data` key that no field of the block\'s type declares (read_block_type) is rejected with 400 `unknown_field`, for the block and every child; nothing is written, and `unknown_fields[].suggestions` says where it belongs (e.g. `item_overrides.<key>` for an item-block field on a repeater or its aliases, or the closest field names). A select value outside the field\'s options is rejected with 400 `invalid_field_value` (`details.invalid_fields[]`: block_id, path, field, value, allowed). For a block with a picture, choose its shape and crop now and store them, per screen size where the field is responsive (aspect_ratio or image_aspect; fit or image_fit: cover crops, contain shows all of it), and mark the picture\'s subject once with update_media focal_point. A new core/html (raw HTML) block on a Page needs block.approval { approved_by, reason }: 400 html_block_requires_approval without it, html_block_disabled when the site turned the block off (allow_html_block: false), and html_block_not_in_template when the page\'s template does not allow it (its Page content block\'s allow_html_block). Prefer native blocks.' + PART_STYLES + ROUTE_OVERRIDES + COMPACT_ANSWER + ' `added_id` is the new block\'s id.',
    inputSchema: {
      target: targetSchema.optional(),
      page_id: z.string().optional(),
      block: blockSchema,
      parent_id: z.string().optional().nullable(),
      slot_index: z.number().int().min(0).optional(),
      position: z.number().int().min(0).optional(),
      response: responseParam,
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const path = pathFor(args.target, args.page_id);
      const res = await client.post(siteId, path, {
        block: args.block,
        parent_id: args.parent_id,
        slot_index: args.slot_index,
        position: args.position,
      }, writeQuery(args.version, args.response));
      return ok(res);
    }),
  },
  {
    name: 'update_block',
    description:
      'Update a block\'s data fields (shallow merge), style overrides, per-route settings (route_overrides), or responsive settings. Works on pages, partials, and page templates — use `target` to address non-page containers. Does not modify children or slots; use move/add/remove for structural changes. From Core 0.3.45, existing Page heading anchors are preserved when wording changes. Supply data.anchor_id to choose a new id, or null to opt back into generated ids; prose/HTML headings retain change warnings. For appearance, prefer a named style (`data.style_id`, see list_styles) over custom_class or custom_css. From render version 2, custom_class lands on the heading or button link element itself instead of the block wrapper. Send values in the field\'s type (numbers as numbers); a value the block will not render comes back in `warnings` (`field_type_mismatch`) with its path. A select value outside the field\'s options (e.g. `level: 2` instead of "h2") is refused with 400 `invalid_field_value` naming the block, field and allowed values; one the block already held is left alone and only warned about. Changing the text of a heading without `anchor_id` on a published page changes its generated id; the answer then carries a `heading_anchor_changed` warning with `old_id` and `new_id` (set `anchor_id` to `old_id` to keep inbound links). A `null` value removes that key from data (the field renders its default); use it to clean up a key stored by mistake. A written key that no field of the block\'s type declares is rejected with 400 `unknown_field` and nothing is written; `unknown_fields[].suggestions` says where it belongs: on core/repeater and its aliases (core/testimonials, core/page_list, ...) a field of the item block goes in `item_overrides.<key>`, otherwise the closest field names.' + PART_STYLES + ROUTE_OVERRIDES + ' On update, `route_overrides` replaces the block\'s route overrides whole; null removes them.' + COMPACT_ANSWER,
    inputSchema: {
      target: targetSchema.optional(),
      page_id: z.string().optional(),
      block_id: z.string(),
      data: z.record(z.string(), z.unknown()).optional().describe('Field values to merge into block.data. null removes the key.'),
      style_overrides: z.object({
        spacing_before: z.string().optional(),
        spacing_after: z.string().optional(),
        custom_css: z.string().optional().describe(CUSTOM_CSS_DESCRIPTION),
        custom_class: z.string().optional(),
        html_id: z.string().optional().describe(HTML_ID_DESCRIPTION),
      }).optional(),
      route_overrides: routeOverridesSchema.nullable().optional().describe('Per-route settings: { home | item | page | facet: { data_overrides } }. Replaces the block\'s route overrides whole; null removes them.'),
      response: responseParam,
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const path = pathFor(args.target, args.page_id);
      const res = await client.patch(siteId, path, {
        block_id: args.block_id,
        data: args.data,
        style_overrides: args.style_overrides,
        ...(args.route_overrides !== undefined ? { route_overrides: args.route_overrides } : {}),
      }, writeQuery(args.version, args.response));
      return ok(res);
    }),
  },
  {
    name: 'move_block',
    description:
      'Reparent or reorder a block inside its container. target_parent_id=null moves to top level. For slot containers, target_slot_index picks the slot. Cycles (moving a block into its own descendant) are rejected. Works for pages, partials, and templates.' + COMPACT_ANSWER + ' The location is where the block now sits.',
    inputSchema: {
      target: targetSchema.optional(),
      page_id: z.string().optional(),
      block_id: z.string(),
      target_parent_id: z.string().optional().nullable(),
      target_slot_index: z.number().int().min(0).optional(),
      target_position: z.number().int().min(0).optional(),
      response: responseParam,
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const path = pathFor(args.target, args.page_id);
      const res = await client.put(siteId, path, {
        block_id: args.block_id,
        target_parent_id: args.target_parent_id,
        target_slot_index: args.target_slot_index,
        target_position: args.target_position,
      }, writeQuery(args.version, args.response));
      return ok(res);
    }),
  },
  {
    name: 'remove_block',
    description:
      'Remove a block and everything inside it from its container. Works for pages, partials, and templates. Answers with `removed_id`, the `parent_id`, `slot_index` and `position` it was removed from and `has_unsaved_changes`; pass `response: "tree"` for the whole remaining tree.' + COMMIT_WHEN_ASKED,
    inputSchema: {
      target: targetSchema.optional(),
      page_id: z.string().optional(),
      block_id: z.string(),
      response: responseParam,
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const path = pathFor(args.target, args.page_id);
      const res = await client.del(siteId, path, { block_id: args.block_id, ...writeQuery(args.version, args.response) });
      return ok(res);
    }),
  },
  {
    name: 'duplicate_block',
    description:
      'Clone a block (subtree included) and insert the copy directly after the original within the same container. Returns the duplicate\'s new id. Useful for "add another card to this feature grid" — duplicate the existing one and then `update_block` on the new id to change its data. Works for pages, partials, and templates.' + COMPACT_ANSWER + ' `duplicate_id` is the copy\'s id; `block` is the copy.',
    inputSchema: {
      target: targetSchema.optional(),
      page_id: z.string().optional(),
      block_id: z.string(),
      response: responseParam,
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const path = pathFor(args.target, args.page_id);
      const res = await client.post(siteId, `${path}/duplicate`, {
        block_id: args.block_id,
      }, writeQuery(args.version, args.response));
      return ok(res);
    }),
  },
  {
    name: 'set_block_responsive',
    description:
      'Set a per-breakpoint value on one responsive field of a block (in any container — page, partial, or template). The renderer reads { mobile, tablet, laptop, desktop, wide } objects on any field marked responsive in the BlockType schema (use read_block_type to see which). Mobile-first inheritance: missing breakpoints inherit upward. Pass a scalar value to clear responsive back to a single value. Example: setting `cols` on a feature_grid to { mobile: 1, tablet: 2, desktop: 3 } renders 1-col on phones, 2-col on tablets, 3-col on desktop+. A field the block type does not declare is rejected with 400 `unknown_field`, and a value outside a select field\'s options with 400 `invalid_field_value`.' + COMPACT_ANSWER,
    inputSchema: {
      target: targetSchema.optional(),
      page_id: z.string().optional(),
      block_id: z.string(),
      field: z.string().describe('Field name (must be marked responsive in the BlockType schema).'),
      value: z.any().describe('Scalar (applies to all BPs) or { mobile?, tablet?, laptop?, desktop?, wide? }.'),
      response: responseParam,
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const path = pathFor(args.target, args.page_id);
      const res = await client.post(siteId, `${path}/responsive`, {
        block_id: args.block_id, field: args.field, value: args.value,
      }, writeQuery(args.version, args.response));
      return ok(res);
    }),
  },
  {
    name: 'set_page_mode',
    description:
      'Switch an existing (imported) HTML page to blocks. Always snapshots a revision before the flip so the previous state is restorable. It does not convert or rewrite the body: the HTML stays with the page, unused. Typeroll does not convert HTML into blocks: after switching, build the content with blocks or send body_html with update_page. No page can be switched to HTML: to "html" is refused with 400 html_mode_removed.',
    inputSchema: {
      page_id: z.string(),
      to: z.enum(['blocks']).describe('Target mode: always "blocks".'),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.post(
        siteId,
        `pages/${encodeURIComponent(args.page_id)}/mode`,
        { to: args.to },
        v(args.version),
      );
      return ok(res);
    }),
  },
];

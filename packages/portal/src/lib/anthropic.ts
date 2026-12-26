import { readPageVisibility, visibilityAfterWrite } from './page-visibility';
import { STRUCTURE_LOCKED_CODE, STRUCTURE_LOCKED_MESSAGE, structureLockApplies } from './structure-lock';
import { pageEmptyFieldsWarnings, requiredFieldsRefusal } from './required-fields';
import { pageContentType } from './page-fields';
import { createPage } from './page-create';
import { listContentTypes } from './content-type-service';
import { DESIGN_SETTINGS_KEYS } from './site-settings-sections';
// Anthropic client + the AI chat tool loop that powers /api/sites/[siteId]/chat.
//
// The chat lets the user manage the whole site by describing changes in plain
// English. Claude has tools for every meaningful surface — pages, partials
// (header/footer/nav), site settings, content types, media, and
// redirects — and the system prompt teaches it the conventions of the
// platform (HTML mode, CSS variables, status flow, listing patterns).

import Anthropic from '@anthropic-ai/sdk';
import { vstore } from './version-store';
import { getStore } from './datastore';
import { getBlockUsage, getAllBlockUsage } from './partials-usage';
import { DESIGN_NOTES_STARTER } from './design-notes';
import { PLAYBOOK_STARTER } from './playbook';
import { pageLiveUrl, pagePreviewUrl } from './site-urls';
import { checkRedirectWrite } from './redirect-write';
import { contentPagePath, DEFAULT_CONTENT_TYPE, fontSizeBaseError, isOnColorValue, ON_COLOR_TOKENS, paths, routeOverrideEntries, siteFontsErrors, slugify, THEME_COLOR_KEYS, themeColorError, ownColorError } from '@typeroll/shared';
import type { Block, BlockType } from '@typeroll/shared';
import { CORE_BLOCK_TYPES } from '@typeroll/shared';
import {
  addBlock as addBlockMutation,
  updateBlock as updateBlockMutation,
  moveBlock as moveBlockMutation,
  removeBlock as removeBlockMutation,
  duplicateBlock as duplicateBlockMutation,
  setBlockResponsiveField,
  findBlock,
  BlockMutationError,
} from './block-mutations';
import {
  normaliseTarget,
  loadContainer,
  writeContainer,
  targetLabel,
  ContainerError,
  type BlockContainerTarget,
} from './block-containers';
import { AUTOMATIC_CONVERSION_REFUSAL, HTML_MODE_REMOVED, htmlModeRemovedMessage } from './html-mode';
import { AI_NOT_ENABLED_MESSAGE, getAnthropicForSite } from './ai/organization-ai';
import { snapshotRevision } from './revisions';
import { mediaSummaries } from './media/media-list';
import { resolveMediaFields, SETTINGS_IMAGE_FIELDS } from './media/media-field-writes';
import { applyContentWrite } from './content-write';
import { chatEditLink } from './chat-action-links';
import { blockCustomStylingWarnings } from './custom-styling-warnings';
import { notebookSummary } from './site-records/notebook';
import { logSkipped } from './runtime/error-log';
import { createMenu, MenuSaveError, replaceMenu } from './menu-write';
import { appendMenuItem } from './menu-items';
import { readSiteFields, siteFieldsResponse, SiteFieldsSaveError, updateSiteFieldValues } from './site-fields-write';
import { listSnippets, readSnippet, saveSnippet, SnippetSaveError, snippetLiveInfo } from './snippet-write';
import type { Menu } from '@typeroll/shared';
import {
  mergeJsonLd,
  STRUCTURED_DATA,
  StructuredDataError,
  structuredDataInputSchema,
} from '@typeroll/mcp-server/structured-data';
import {
  commitWorkingCopy,
  discardWorkingCopy,
  overlayWorkingCopy,
  readWorkingCopy,
  WorkingCopyError,
  type WcTarget,
} from './working-copy';
import type {
  Media,
  Page,
  Partial as PartialDoc,
  Redirect,
  SharePermission,
  Site,
  SiteSettings,
  SiteVersion,
} from '@typeroll/shared';

const MODEL_ID = 'claude-sonnet-4-6';
const MAX_ITERATIONS = 12;
// Room for the whole body of a long HTML-mode page, which update_page_html replaces in one call.
const MAX_OUTPUT_TOKENS = 8192;

export interface ChatMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatAction {
  type: string;
  description: string;
  target?: string;
  preview_url?: string;
  /** Portal editor link for the changed item (chat-action-links.ts); absent for deleted items. */
  href?: string;
  link_label?: string;
}

export interface ChatToolCallLog {
  name: string;
  input_preview: string;
  ok: boolean;
  result_preview: string;
  error?: string;
}

export interface ChatResult {
  reply: string;
  actions: ChatAction[];
  tool_calls: ChatToolCallLog[];
  iterations: number;
}

const TOOL_PREVIEW_MAX = 400;

function previewJson(value: unknown, max = TOOL_PREVIEW_MAX): string {
  let str: string;
  try {
    str = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    str = String(value);
  }
  if (!str) return '';
  return str.length > max ? `${str.slice(0, max)}… (+${str.length - max})` : str;
}

// ─── Tools ───────────────────────────────────────────────────────────────

const tools: Anthropic.Tool[] = [
  // Pages
  {
    name: 'list_pages',
    description: 'List all pages with id, title, slug, content_mode, and status. Use this first when the user refers to a page by name.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'read_page',
    description: 'Read a full page including its HTML body, SEO fields, and status.',
    input_schema: {
      type: 'object',
      properties: { page_id: { type: 'string' } },
      required: ['page_id'],
    },
  },
  {
    name: 'update_page_html',
    description:
      'Update the full HTML body of an existing HTML-mode page. Always provide the entire new body — never a diff. Preserve unrelated content unless the user asked to change it.',
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        html_content: { type: 'string', description: 'Full new HTML body for the page (no <html>/<body> wrapper).' },
      },
      required: ['page_id', 'html_content'],
    },
  },
  {
    name: 'update_page_seo',
    description: 'Update SEO fields on a page. Use `schema_type` for auto JSON-LD ("Service", "Product", "Course", …) and the nested `service` object when schema_type="Service".',
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        seo_title: { type: 'string' },
        footer_spacing: { type: 'string', enum: ['auto', 'none'], description: 'Shared site footer spacing, or an intentional edge-to-edge ending.' },
        append_seo_suffix: { type: 'boolean', description: 'Set false to omit the site default SEO suffix on this page.' },
        seo_description: { type: 'string' },
        og_image: { type: 'string' },
        og_title: { type: 'string', description: 'Optional sharing title for OpenGraph and Twitter.' },
        og_description: { type: 'string', description: 'Optional sharing description for OpenGraph and Twitter.' },
        seo_image_alt: { type: 'string', description: 'Alt text for og:image / twitter:image. Uses the public mapped image alt when selected; explicit images retain the HTML alt fallback.' },
        canonical_url: { type: 'string' },
        noindex: { type: 'boolean' },
        lastmod_override: { type: 'string', description: 'Override sitemap <lastmod>. Empty string suppresses lastmod entirely.' },
        schema_type: { type: 'string', description: 'Free-form Schema.org type ("Service", "Course", "Product", "FAQPage", …) for auto JSON-LD.' },
        service: {
          type: 'object',
          description: 'Service offer fields — only meaningful when schema_type="Service".',
          properties: {
            price: { type: ['number', 'string'] },
            price_currency: { type: 'string', description: 'ISO 4217 (SEK, EUR, USD).' },
            duration: { type: 'string' },
            description: { type: 'string' },
            url: { type: 'string' },
          },
        },
        kind: { type: 'string', enum: ['page', 'article'], description: 'Use "article" for blog posts; emits Article schema + og:type=article.' },
        author: { type: 'string', description: 'Author name for kind=article pages.' },
      },
      required: ['page_id'],
    },
  },
  // FAQPage / Recipe / Event JSON-LD. Inputs, validation and builders are
  // shared with the MCP tools of the same names (@typeroll/mcp-server/structured-data).
  {
    name: 'add_faq_schema',
    description: 'Attach FAQPage JSON-LD to a page. Use this when the page actually presents an FAQ — Google flags pages that emit FAQ schema for content that isn\'t. Merged into the page\'s json_ld: an FAQ already there is replaced, other structured data is kept.',
    input_schema: structuredDataInputSchema('faq'),
  },
  {
    name: 'add_recipe_schema',
    description: 'Attach Recipe JSON-LD to a recipe page. Required: name, ingredients[], instructions[]. Durations are ISO 8601 (PT30M). Merged into the page\'s json_ld like add_faq_schema.',
    input_schema: structuredDataInputSchema('recipe'),
  },
  {
    name: 'add_event_schema',
    description: 'Attach Event JSON-LD to a page describing an upcoming event. start_date is ISO 8601 with UTC offset; a price needs offers_currency. Merged into the page\'s json_ld like add_faq_schema.',
    input_schema: structuredDataInputSchema('event'),
  },
  {
    name: 'update_page_status',
    description: 'Change a page\'s status: draft | review | unlisted | published. Applies immediately (publish state is never drafted).',
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        status: { type: 'string', enum: ['draft', 'review', 'unlisted', 'published'] },
      },
      required: ['page_id', 'status'],
    },
  },
  {
    name: 'save_changes',
    description:
      'SAVE the unsaved draft (working copy) of a page or partial — promotes your edits onto the saved doc with a revision snapshot. Your content edits are DRAFTS until saved: they show in the editor and draft previews but are excluded from deploys. Call this when the user approves the change or asks you to save/publish it. The user can also press Save in the editor themselves.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['page', 'partial'] },
        id: { type: 'string', description: 'Page id, partial id, or item id.' },
      },
      required: ['kind', 'id'],
    },
  },
  {
    name: 'discard_changes',
    description:
      'Discard the unsaved draft (working copy) of a page or partial — the saved doc is untouched. Use when the user rejects your proposed change. CAUTION: this also throws away any unsaved edits the user made in the editor on the same doc.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['page', 'partial'] },
        id: { type: 'string' },
      },
      required: ['kind', 'id'],
    },
  },
  {
    name: 'create_page',
    description: 'Create a Page of any content type. Every new page is built with blocks in its content type\'s template; never choose a format. Send the body as blocks, or as body_html (HTML that becomes one Text block). Whole-page HTML is refused (code html_mode_removed). A new core/html block needs approval: { approved_by, reason } on the block. When the template shows the title, an H1 in body_html is removed (warning duplicate_h1). Slug is derived from the title if omitted; a derived slug whose address is taken gets a number (e.g. tack-2) and the result carries a slug_adjusted warning. An explicit slug or path that is already in use is refused (code slug_in_use or path_in_use, with the existing page id and path) — edit that page or choose another slug.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        content_type: { type: 'string' },
        fields: { type: 'object', additionalProperties: true },
        path: { type: 'string' },
        blocks: { type: 'array', items: { type: 'object' } },
        body_html: { type: 'string', description: 'The body as HTML, without the title. Becomes one Text block inside the template\'s content area. Send blocks or body_html, not both.' },
        slug: { type: 'string' },
        seo_title: { type: 'string' },
        seo_description: { type: 'string' },
        status: { type: 'string', enum: ['draft', 'review', 'unlisted', 'published'] },
      },
      required: ['title'],
    },
  },

  // ─── Block-mode pages (default for new pages since 2026-05) ──────────
  // Block schema is intentionally `passthrough` — the model can include
  // arbitrary data fields the block type's schema specifies. Container
  // blocks expose `children`; slot containers expose `slots`. The
  // server-side mutation handlers reject cycles and unknown parent ids.
  {
    name: 'get_page_blocks',
    description:
      "Read the block tree of a page, partial, or page template. With `page_id` (legacy shorthand) it returns either { content_mode: 'blocks', blocks } or { content_mode: 'html', html_content } depending on the page's mode. With `target: { kind: 'partial'|'template', id }` it returns the block tree of that container. Always call this first before mutating so you know what you're modifying.",
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string', description: 'Shorthand for target={kind:"page", id:page_id}.' },
        target: {
          type: 'object',
          description: 'Generic container. kind = page | partial | template. Use this to address a partial (e.g. {kind:"partial",id:"header"}) or template ({kind:"template",id:"blog-post"}).',
          properties: {
            kind: { type: 'string', enum: ['page', 'partial', 'template'] },
            id: { type: 'string' },
          },
          required: ['kind', 'id'],
        },
      },
    },
  },
  {
    name: 'add_block',
    description:
      "Insert a block into a container — a page, partial, or page template. With no parent_id, inserts at the top level of the container. Otherwise the new block becomes a child of parent_id (or lands in slot_index N for slot-containers). Use `target: {kind, id}` to address partials and templates; `page_id` is the legacy shorthand for `target={kind:'page',id:page_id}`. The block library has ~40 ready-made block types — call list_block_types FIRST to discover them. Layout primitives: core/section, core/columns (2-slot Left/Right), core/grid (N-up; set last_row:'center' when item count doesn't divide by cols — never invent a wide card to fill an orphan row), core/container (flex), core/spacer, core/divider. Content: core/heading, core/prose, core/button, core/image, core/icon, core/icon_box. Marketing: core/hero, core/cta, core/testimonial, core/team_member, core/pricing_plan, core/post_card, core/step_card, core/logo_item. Interactive: core/accordion, core/tabs, core/search (site search — deploy pipeline indexes automatically). Media: core/video, core/form. Repeater aliases: core/gallery, core/logo_cloud, core/testimonials, core/feature_grid, core/pricing_table, core/team_grid, core/page_list. Template-context: template/page_title, template/page_featured_image, template/site_logo etc. Position defaults to end-of-list.",
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string', description: 'Shorthand for target={kind:"page", id:page_id}.' },
        target: {
          type: 'object',
          description: 'Container address. kind=page|partial|template. For "another item on every page", pass {kind:"partial", id:"header"} or "footer".',
          properties: {
            kind: { type: 'string', enum: ['page', 'partial', 'template'] },
            id: { type: 'string' },
          },
          required: ['kind', 'id'],
        },
        block: {
          type: 'object',
          properties: {
            type: { type: 'string', description: 'Block type id, e.g. "core/heading" or "user/{name}" for a custom block.' },
            data: { type: 'object', description: 'Field values matching the block-type schema.' },
          },
          required: ['type'],
        },
        parent_id: { type: 'string', description: 'Block id to nest inside. Omit for top-level.' },
        slot_index: { type: 'number', description: 'For slot-container parents (e.g. core/columns), which slot. Default 0.' },
        position: { type: 'number', description: 'Index in the target list. Default end.' },
      },
      required: ['block'],
    },
  },
  {
    name: 'update_block',
    description:
      "Update a block's data fields (shallow merge). Works on pages, partials, and page templates — pass `target` to address something other than a page. Does not touch children or slots — use add/move/remove for structural changes.",
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string', description: 'Shorthand for target={kind:"page",id:page_id}.' },
        target: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['page', 'partial', 'template'] },
            id: { type: 'string' },
          },
          required: ['kind', 'id'],
        },
        block_id: { type: 'string' },
        data: { type: 'object', description: 'Fields to merge into block.data.' },
      },
      required: ['block_id', 'data'],
    },
  },
  {
    name: 'move_block',
    description:
      "Reparent or reorder a block within its container. target_parent_id=null moves to top level. For slot-container parents, set target_slot_index. Cycles (moving a block into its own descendant) are rejected. Use `target` to address a partial or template; `page_id` is the shorthand for a page.",
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        target: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['page', 'partial', 'template'] },
            id: { type: 'string' },
          },
          required: ['kind', 'id'],
        },
        block_id: { type: 'string' },
        target_parent_id: { type: ['string', 'null'] },
        target_slot_index: { type: 'number' },
        target_position: { type: 'number' },
      },
      required: ['block_id'],
    },
  },
  {
    name: 'remove_block',
    description: 'Remove a block (and everything inside it) from a container (page, partial, or template). Use `target` for non-page containers.',
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        target: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['page', 'partial', 'template'] },
            id: { type: 'string' },
          },
          required: ['kind', 'id'],
        },
        block_id: { type: 'string' },
      },
      required: ['block_id'],
    },
  },
  {
    name: 'duplicate_block',
    description: "Clone a block (including its subtree) and insert the copy directly after the original within the same container. Useful for adding another card to a feature grid, another testimonial to a carousel, etc. — clone the existing one and then update_block on the new id to tweak its data. Returns the duplicate's new id. Works for pages, partials, and templates.",
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        target: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['page', 'partial', 'template'] },
            id: { type: 'string' },
          },
          required: ['kind', 'id'],
        },
        block_id: { type: 'string' },
      },
      required: ['block_id'],
    },
  },
  {
    name: 'set_block_responsive',
    description: "Set per-breakpoint values for a responsive field on a block. Works for any container — page, partial, or template. The renderer accepts { mobile: ..., tablet: ..., laptop: ..., desktop: ..., wide: ... } objects on any field marked responsive in the BlockType schema (call read_block_type to see which). Mobile-first inheritance: missing breakpoints inherit from the previous defined one upward. Example: setting cols on a feature_grid to { mobile: 1, tablet: 2, desktop: 3 } gives 1 column on phones, 2 on tablets, 3 on desktop+. Pass a scalar to clear responsive (single value applies everywhere).",
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        target: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['page', 'partial', 'template'] },
            id: { type: 'string' },
          },
          required: ['kind', 'id'],
        },
        block_id: { type: 'string' },
        field: { type: 'string', description: 'Field name (must be marked responsive in the BlockType schema).' },
        value: {
          description: 'Either a scalar (applies to all breakpoints) or an object with keys "mobile" / "tablet" / "laptop" / "desktop" / "wide".',
        },
      },
      required: ['block_id', 'field', 'value'],
    },
  },
  {
    name: 'set_page_mode',
    description:
      "Switch an existing HTML page to blocks. Snapshots a revision first, so the previous state is restorable from /pages/{id}/revisions. It does not convert or rewrite the body: build the content with blocks afterwards. A page cannot be switched to HTML (code html_mode_removed). Do not pass convert; automatic HTML-to-blocks conversion does not write.",
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        to: { type: 'string', enum: ['blocks'] },
      },
      required: ['page_id', 'to'],
    },
  },
  {
    name: 'list_block_types',
    description:
      "Discover every block type usable on this site. Returns ALL of them — core blocks (always available, ship in the platform), custom blocks (created in this site's portal), and third-party blocks (imported from .tcblocks packages). Each entry includes id, label, category, container/slot info, origin, and field_names. Call this FIRST when starting any block-mode work — never guess block ids or fields. For the full per-field schema (types, defaults, required) call read_block_type.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'read_block_type',
    description:
      "Full schema for one block type. Returns the BlockType doc with the field-definitions array (each field has name, type, label, required, options, default). Use this before add_block on an unfamiliar block type so you know which data fields to populate.",
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Block type id, e.g. "core/heading" or a custom id from list_block_types.' } },
      required: ['id'],
    },
  },

  // ─── BlockType authoring — create / update / delete ───────────────────
  // These three tools manage *types* (the schema definitions). Distinct
  // from add_block/update_block/etc. which manage *instances* of blocks
  // on a page. They write through lib/block-type-write.ts — the shared
  // validator and the version chain, like the portal and the API — and need
  // admin permission on the site. The chat writes `script` only when the
  // site allows AI block scripts; otherwise it is dropped with a warning
  // (lib/block-script-gate.ts). Origin is stamped
  // 'ai' so the portal UI can flag AI-authored types for audit.
  {
    name: 'create_block_type',
    description:
      "Create a block type for this site when no existing block fits and the user needs a reusable shape. Needs admin permission on the site. Prefer a COMPOSED block type: `composition` is a tree of existing blocks (core/heading, core/text, core/image, core/icon, core/button, core/container, core/grid, core/repeater …) whose data reads the block's own fields through exact bindings — a heading's text set to \"{{props.title}}\" — and a core/repeater with items \"{{props.items}}\" renders its children once per list item, where \"{{item.title}}\" reads the item. People who place the block edit only the fields in `schema`. Use a TEMPLATE type (`template`, own markup) only when existing blocks cannot express it: {{field}} escaped, {{{field}}} raw (richtext and derived …_svg only), {{#field}}…{{/field}} when set, {{^field}}…{{/field}} when empty, {{#each items}}…{{/each}} per list item (with {{@index}}, {{@first}}), {{#link field class=\"…\"}}…{{/link}} wraps in a safe link. Field types include text, textarea, richtext, image, icon, select, boolean, number, link ({ page_id | url, new_tab } — prefer page_id for pages on the site), array (a list with sub-fields, item_label, min_items, max_items) and object. `styles` is scoped to the block: selectors apply inside it, :scope is the block itself, body/html/:root are refused. Every problem comes back with a path; fix them and retry. `script` is written only when the site allows AI block scripts; otherwise it is ignored with a warning.",
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Machine name, lowercase letters, digits, "-" and "_", 1-64 chars. Becomes the block type id.' },
        label: { type: 'string', description: 'Display label in the block picker.' },
        description: { type: 'string', description: 'When to use this block; shown to editors.' },
        icon: { type: 'string', description: 'Lucide icon name (optional).' },
        category: { type: 'string', enum: ['layout', 'content', 'media', 'custom'], description: 'Picker category. Default custom.' },
        container: {
          description: 'Template types only. true = ordered children ({{children}}), slots = named slots, repeater = loops items[], conditional = renders children if condition truthy.',
        },
        slot_count: { type: 'number', description: 'Required when container="slots" (1-8).' },
        slot_labels: { type: 'array', items: { type: 'string' } },
        item_compatible: { type: 'boolean', description: 'Mark true if the block is designed to render as a repeater item (no outer padding, kernel layout).' },
        expand_to: {
          type: 'object',
          properties: { target: { type: 'string' }, defaults: { type: 'object' } },
          description: 'Alias to another block type — the renderer expands this block to `target` with `defaults` merged under authored data.',
        },
        schema: {
          type: 'array',
          description: 'FieldDefinition[]: { name, type, label, help?, required?, default?, options? (select), fields? (array/object), item_label?, min_items?, max_items? }.',
        },
        composition: { type: 'array', description: 'Block[] the type is built from: { id, type, data, children? }. Bind data to fields with "{{props.name}}" / "{{item.name}}" as the whole value, or among other text from render version 23.' },
        template: { type: 'string', description: 'Markup for a template type (instead of composition).' },
        styles: { type: 'string', description: 'CSS scoped to the block; use :scope for the block element itself.' },
      },
      required: ['name', 'label'],
    },
  },
  {
    name: 'update_block_type',
    description:
      "Update a site block type. Needs admin permission. Core blocks (id starts with 'core/') are managed in platform code and cannot be changed. schema, composition, template and styles REPLACE wholesale when set; other fields shallow-merge. To rename a field that pages already use, send the new schema with `renames` ({ \"old_name\": \"new_name\", \"items.title\": \"heading\" }) — the content moves in every page, draft, template and global block that uses the type (a composed type's own bindings follow). Removing or retyping a field that holds content is refused until you ASK THE USER and resend with confirm_data_loss: true; the refusal lists the affected pages. The result's `impact` lists every use. `script` follows the site's AI block scripts setting.",
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Block type id (must not start with "core/").' },
        label: { type: 'string' },
        description: { type: 'string' },
        icon: { type: 'string' },
        category: { type: 'string', enum: ['layout', 'content', 'media', 'custom'] },
        container: {},
        slot_count: { type: 'number' },
        slot_labels: { type: 'array', items: { type: 'string' } },
        item_compatible: { type: 'boolean' },
        expand_to: { type: 'object', properties: { target: { type: 'string' }, defaults: { type: 'object' } } },
        schema: { type: 'array' },
        composition: { type: 'array' },
        template: { type: 'string' },
        styles: { type: 'string' },
        renames: { type: 'object', description: 'Old field path → new name, e.g. { "title": "heading", "items.text": "body" }.' },
        confirm_data_loss: { type: 'boolean', description: 'Only after the user agreed to drop the content of removed or retyped fields.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'delete_block_type',
    description:
      "Remove a site block type. Needs admin permission. Core blocks cannot be deleted. Refused while anything uses the type (pages and drafts, templates, header, footer, global blocks, block templates, other block types); the refusal lists where, so tell the user and remove those uses first.",
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'list_page_templates',
    description:
      "List PageTemplate docs on this site. A template is a Block[] tree with a template_content_slot block — assigned to a page via set_page_template, the template wraps the page's body at render time.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'set_page_template',
    description: "Assign or clear a PageTemplate on a page (sets Page.template).",
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string' },
        template_id: { type: ['string', 'null'], description: 'Template id, or null to clear.' },
      },
      required: ['page_id', 'template_id'],
    },
  },

  // Global blocks — header / footer / free
  {
    name: 'list_partials',
    description: 'List all global blocks on this site (header, footer, and reusable free blocks).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'read_partial',
    description: 'Read a global block including its HTML content. The navigation lives inside the header.',
    input_schema: {
      type: 'object',
      properties: { partial_id: { type: 'string', description: '"header", "footer", or the id of a free block.' } },
      required: ['partial_id'],
    },
  },
  {
    name: 'list_blocks_with_usage',
    description:
      'List all global blocks together with how many pages embed each one, and how many page templates and other global blocks (header, footer, nesting global blocks) reference it. Use this when deciding whether to extract a reusable block — it shows what is already composable and what is duplicated. Header/footer are reported as auto-injected (count = total pages).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'find_pages_using_block',
    description:
      'List what references a given free block: pages (core/global_block or <x-include name="…">), page templates, and other global blocks including the header and footer, saved or in a draft. Use this before suggesting an edit to a shared block so you can tell the user what will change; a header or footer reference means every page. The header and footer are auto-injected on every page — calling this for partial_id="header" or "footer" returns the full page list.',
    input_schema: {
      type: 'object',
      properties: {
        partial_id: { type: 'string', description: 'Block id (e.g. "newsletter-cta", "header", "footer").' },
      },
      required: ['partial_id'],
    },
  },
  {
    name: 'update_partial',
    description:
      'Update or create a global block. Use partial_id="header"/"footer" for the auto-injected layout blocks, or any slug for a reusable free block (insert into a page with <x-include name="block-id" />). Provide the full HTML — never a diff.',
    input_schema: {
      type: 'object',
      properties: {
        partial_id: { type: 'string', description: '"header", "footer", or a kebab-case id for a free block.' },
        html_content: { type: 'string' },
        name: { type: 'string', description: 'Display name (e.g. "Newsletter CTA").' },
        kind: { type: 'string', enum: ['header', 'footer', 'free'], description: 'Override the kind. Defaults: id=header/footer get those kinds, anything else becomes "free".' },
        status: { type: 'string', enum: ['draft', 'published'] },
      },
      required: ['partial_id', 'html_content'],
    },
  },

  // Menus — the site's navigation links, shown by navigation blocks
  {
    name: 'list_menus',
    description: 'List the site\'s menus with their locations (primary = header, footer, mobile), auto_add_pages, items and updated_at. The header and footer show navigation from menus when their core/navigation_links block has source "menu" (for example menu "location:primary").',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'read_menu',
    description: 'Read one menu with its whole item tree and updated_at.',
    input_schema: { type: 'object', properties: { menu_id: { type: 'string' } }, required: ['menu_id'] },
  },
  {
    name: 'update_menu',
    description:
      'Replace a whole menu, or create it when menu_id is new. Items: {type:"page", page_id} links a page by id (label and address follow renames; label overrides the title), {type:"children", page_id, label?} lists that page\'s child pages as an automatic submenu, {type:"url", href, label} any other address, {type:"heading", label} a column title. Any item can have children (at most 3 levels). Locations: primary, footer, mobile; one menu per location. auto_add_pages appends new top-level pages automatically. To change an existing menu, read_menu first and pass its updated_at as expected_updated_at. Saved directly (not a draft); live at the next publication. Invalid menus come back with errors and their paths.',
    input_schema: {
      type: 'object',
      properties: {
        menu_id: { type: 'string', description: 'The menu to replace or create, e.g. "primary".' },
        name: { type: 'string' },
        locations: { type: 'array', items: { type: 'string' } },
        auto_add_pages: { type: 'boolean' },
        items: { type: 'array', items: { type: 'object' }, description: 'The whole item tree.' },
        expected_updated_at: { type: 'string', description: 'The updated_at you read. Required to replace an existing menu.' },
        take_locations: { type: 'boolean', description: 'Move a listed location another menu fills to this menu (that menu keeps its items) instead of failing.' },
      },
      required: ['menu_id', 'name', 'items'],
    },
  },
  {
    name: 'add_menu_item',
    description: 'Append one item to a menu (at the top level, or in the submenu of parent_item_id) and save it. Use {type:"page", page_id} for pages on the site. Prefer this over editing the header for "add X to the menu".',
    input_schema: {
      type: 'object',
      properties: {
        menu_id: { type: 'string' },
        item: { type: 'object', description: 'A menu item, e.g. {"type":"page","page_id":"about"}.' },
        parent_item_id: { type: 'string', description: 'Put the item in this item\'s submenu. Omit for the top level.' },
      },
      required: ['menu_id', 'item'],
    },
  },

  // Site fields — settings pages the client fills in (opening hours, toggles)
  {
    name: 'read_site_fields',
    description: 'Read the site fields: the settings pages (groups of fields such as opening hours, a "show the booking calendar" checkbox or the delivery time), their saved values, updated_at and editable_groups (the groups this person may change). Read it before update_site_fields.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'update_site_fields',
    description:
      'Change site field values: send only the fields to change, by name; null removes a value; an object or list is replaced whole. Opening hours: { days: [{ day: "monday", opens: "09:00", closes: "17:00" }, …, { day: "sunday", closed: true }], exceptions: [{ date: "2026-12-24", closed: true, note: "Christmas Eve" }] }. Pass the updated_at from read_site_fields as expected_updated_at. Groups with access "admin" need admin permission. You cannot add or change the fields themselves; for new fields ask a site admin. Saved directly (not a draft); live at the next publication. Invalid values come back with errors and their paths.',
    input_schema: {
      type: 'object',
      properties: {
        values: { type: 'object', description: 'Field name → new value, e.g. {"show_booking": false}.' },
        expected_updated_at: { type: 'string', description: 'The updated_at you read ("" when it was null).' },
      },
      required: ['values'],
    },
  },

  // Live snippets — content outside the build that changes without publishing
  {
    name: 'read_snippet',
    description: 'Read the site\'s live snippets: small pieces of content outside the build (today\'s lunch, a notice) that change on the live site within a minute, without publishing. With snippet_id, one snippet; without, all of them and live.base_url (null with a reason when the site cannot serve live files, so snippets only change at publication). Read it before update_snippet.',
    input_schema: { type: 'object', properties: { snippet_id: { type: 'string', description: 'The snippet id, e.g. "lunch". Omit to list all.' } } },
  },
  {
    name: 'update_snippet',
    description:
      'Create or replace a whole live snippet; the live site shows it within a minute, without publishing. kind "html" or "text" uses content; kind "dated" uses entries by weekday or date, e.g. { kind: "dated", entries: [{ weekday: "monday", content: "<p>Pea soup</p>" }, …, { date: "2026-12-24", content: "<p>Closed</p>" }], fallback: "<p>No lunch today</p>" } — the page shows today\'s entry, so write a whole week at once. Send every field you keep. Pass the updated_at from read_snippet as expected_updated_at ("" for a new snippet). A page shows a snippet with a core/snippet block { snippet: "<id>" }; only placing that block needs a publication. The result\'s live says whether the live file was written.',
    input_schema: {
      type: 'object',
      properties: {
        snippet_id: { type: 'string', description: 'Lowercase letters, digits, - and _.' },
        name: { type: 'string' },
        kind: { type: 'string', enum: ['html', 'text', 'dated'] },
        format: { type: 'string', enum: ['html', 'text'], description: 'dated snippets: HTML (default) or plain text entries.' },
        content: { type: 'string' },
        entries: { type: 'array', items: { type: 'object' }, description: 'dated snippets: [{ weekday | date, content }].' },
        fallback: { type: 'string' },
        expected_updated_at: { type: 'string', description: 'The updated_at you read ("" for a new snippet).' },
      },
      required: ['snippet_id', 'name', 'kind'],
    },
  },

  // Fonts — a family per role; styles and blocks choose the role
  {
    name: 'search_fonts',
    description: 'Search the font catalog (250 open-licence Google Fonts families with weights, italics and variable axis) and the site\'s own uploaded and font-service families. Use it before set_site_fonts to check a family exists and has the weights needed.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Part of a family name, e.g. "grotesk".' },
        category: { type: 'string', enum: ['sans', 'serif', 'display', 'handwriting', 'mono'] },
        variable: { type: 'boolean', description: 'Only variable families.' },
        italic: { type: 'boolean', description: 'Only families with italics.' },
        latin_ext: { type: 'boolean', description: 'Only families with extended Latin (Polish, Czech, Turkish…); Nordic and German letters are in every family.' },
        limit: { type: 'number', description: 'At most this many catalog results (default 20).' },
      },
    },
  },
  {
    name: 'set_site_fonts',
    description:
      'Choose the site\'s font family per role: heading, body, mono, and from render version 15 display (large headings and heroes; unset uses heading) and accent (eyebrows and quotes; unset uses body). Styles and blocks choose a role, never a family, so this restyles everything using the role. Only the roles you pass change; null clears mono, display or accent. From render version 15 the weights in use load automatically; `load` adds extra weights per role, e.g. { "heading": { "weights": [800] } }. Needs admin permission. Uploaded fonts, Adobe Fonts kits and other font services are managed in Settings → Design.',
    input_schema: {
      type: 'object',
      properties: {
        heading: { type: 'string' },
        body: { type: 'string' },
        mono: { type: ['string', 'null'] },
        display: { type: ['string', 'null'] },
        accent: { type: ['string', 'null'] },
        load: { type: 'object', description: 'Role → { weights?: number[], italic?: number[] } (100–900 in steps of 100).' },
      },
    },
  },

  // Design reference — the starter design system the site MAY follow
  {
    name: 'read_design_notes',
    description: 'Read the starter design system reference (CSS variables, header/footer skeletons, spacing scale). Only useful when the customer\'s site looks blank or clearly follows the starter conventions. For sites with custom designs, always inspect the actual existing partials/pages instead — mirror what is in use, do not impose this reference.',
    input_schema: { type: 'object', properties: {} },
  },

  // Playbook — recipes for common customer requests
  {
    name: 'read_playbook',
    description: 'Read the chat playbook: recipes for common customer requests (page URLs, listings, menu edits, embedding forms, etc.). Read this when a request looks like one of the common patterns — it saves you from re-deriving conventions every time.',
    input_schema: { type: 'object', properties: {} },
  },

  // Site settings — colors, fonts, contact info
  {
    name: 'read_site_settings',
    description: 'Get the site\'s settings: name, tagline, colors, fonts, contact info, social, scripts, custom CSS.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'update_site_settings',
    description:
      'Patch site settings. Needs admin permission on the site, as in the portal settings. Only include the fields you want to change. Nested fields (colors, fonts, contact, social) are merged shallowly — provide whole nested objects only when replacing everything in them.',
    input_schema: {
      type: 'object',
      properties: {
        site_name: { type: 'string' },
        tagline: { type: 'string' },
        logo: { type: 'string' },
        favicon: { type: 'string' },
        apple_touch_icon: { type: 'string', description: 'URL to a 180x180 PNG for home-screen bookmarks (<link rel="apple-touch-icon">).' },
        colors: {
          type: 'object',
          properties: {
            primary: { type: 'string' },
            secondary: { type: 'string' },
            accent: { type: 'string' },
            background: { type: 'string' },
            surface: { type: 'string' },
            text: { type: 'string' },
            text_light: { type: 'string' },
          },
        },
        fonts: {
          type: 'object',
          properties: {
            heading: { type: 'string' },
            body: { type: 'string' },
            size_base: { type: 'number' },
            smoothing: { type: 'string', enum: ['auto', 'antialiased'] },
            heading_wrap: { type: 'string', enum: ['balance', 'wrap'] },
          },
        },
        contact: {
          type: 'object',
          properties: { email: { type: 'string' }, phone: { type: 'string' }, address: { type: 'string' } },
        },
        social: {
          type: 'object',
          properties: { facebook: { type: 'string' }, instagram: { type: 'string' }, linkedin: { type: 'string' }, x: { type: 'string' }, youtube: { type: 'string' } },
        },
        default_seo_suffix: { type: 'string' },
        default_meta_description: { type: 'string', description: 'Site-wide fallback <meta name="description"> used when a page has no seo_description; the tagline is the last-resort fallback.' },
        image_sizes_default: { type: 'string', description: 'Site-wide default `sizes` for responsive images, e.g. "(max-width: 640px) 360px, 560px". Tells the browser how wide images actually render so it picks the smallest sufficient srcset variant. A page can override via its own image_sizes_default; a per-<img> `sizes` attr wins over both.' },
        // Intentionally omitted: scripts_head, scripts_body_end, custom_css.
        // Those are scriptable surfaces that BaseLayout injects with set:html,
        // and we don't want the chat tool loop to be a prompt-injection path
        // into raw JS execution on every page. Users add those manually in
        // /app/sites/{id}/settings.
      },
    },
  },

  { name: 'list_content_types', description: 'List content types with their fields, URL patterns and default page templates. Every content record is a Page.', input_schema: { type: 'object', properties: {} } },
  { name: 'update_page_fields', description: 'Edit custom fields on a page. Read its content type first. Changes stay in the working copy until saved.', input_schema: { type: 'object', properties: { page_id: { type: 'string' }, fields: { type: 'object', additionalProperties: true } }, required: ['page_id', 'fields'] } },

  // Media
  {
    name: 'list_media',
    description: 'List media items uploaded for this site. Use this to find an existing image URL before pasting one into a page.',
    input_schema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
    },
  },

  // Redirects
  {
    name: 'list_redirects',
    description: 'List existing redirect rules.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'create_redirect',
    description:
      'Create a redirect rule mapping an old path to a new path. Supports wildcard patterns: ' +
      'a trailing "*" captures everything below a prefix and ":splat" inserts it into the target ' +
      '(from_path "/category/*" → to_path "/blogg/:splat"), and ":name" matches exactly one segment ' +
      '(from_path "/blog/:slug" → to_path "/artiklar/:slug"). One rule can retire a whole family of ' +
      'dead WordPress URLs. A rule that would hide a live page is refused — narrow the pattern.',
    input_schema: {
      type: 'object',
      properties: {
        from_path: { type: 'string', description: 'Old path, including the leading slash (e.g. "/old-about"). May be a pattern: "/category/*" or "/blog/:slug". Only a TRAILING "*" is supported; query strings cannot be matched.' },
        to_path: { type: 'string', description: 'Target path or absolute URL. May reference ":splat" (when from_path ends in "*") or any ":name" the from_path declares.' },
        status_code: { type: 'number', enum: [301, 302] },
      },
      required: ['from_path', 'to_path'],
    },
  },

  // Forms
  {
    name: 'list_forms',
    description: 'List the forms defined for this site.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_form_embed',
    description:
      'Get the HTML-mode authoring directive for a form. Paste the returned <x-form> reference into page HTML; preview and static generation replace it server-side with the complete form shell, signed token, and initial state.',
    input_schema: {
      type: 'object',
      properties: { form_id: { type: 'string' } },
      required: ['form_id'],
    },
  },
];

/** Names of the tools the built-in assistant can call. */
export function chatToolNames(): string[] {
  return tools.map((tool) => tool.name);
}

/** The input schema the built-in assistant advertises for one tool. */
export function chatToolInputSchema(name: string): Anthropic.Tool['input_schema'] | undefined {
  return tools.find((tool) => tool.name === name)?.input_schema;
}

// ─── System prompt ───────────────────────────────────────────────────────

export interface ActivePageContext {
  id: string;
  title: string;
  slug: string;
}

/** What the site's owner and editors have written for agents: the same guidance MCP's read_site_instructions returns. */
export interface SiteGuidance {
  instructions?: string;
  editorial_constraints?: SiteSettings['seo_review'] | null;
  active_rules?: Array<{ text: string; area?: string; approved_by?: string }>;
  active_rules_truncated?: boolean;
  voice?: string;
}

/** Longest voice document put in the prompt; a longer one is cut with a note. */
const VOICE_PROMPT_CHARS = 12_000;
const RULES_IN_PROMPT = 100;

/** The site's own guidance as a prompt section, or '' when the site has none. */
export function siteGuidanceSection(guidance: SiteGuidance | null | undefined): string {
  if (!guidance) return '';
  const parts: string[] = [];
  const instructions = guidance.instructions?.trim();
  if (instructions) parts.push(`## Instructions for agents\n\n${instructions}`);
  const rules = (guidance.active_rules ?? []).filter(rule => rule.text?.trim());
  if (rules.length) {
    const lines = rules.slice(0, RULES_IN_PROMPT).map(rule => `- ${rule.area ? `[${rule.area}] ` : ''}${rule.text.trim()}${rule.approved_by ? ` (approved by ${rule.approved_by})` : ''}`);
    const more = rules.length > RULES_IN_PROMPT || guidance.active_rules_truncated;
    parts.push(`## Active rules\n\n${lines.join('\n')}${more ? '\n- (The site has more rules than fit here. Say so when a task may depend on one.)' : ''}`);
  }
  const voice = guidance.voice?.trim();
  if (voice) parts.push(`## Voice\n\n${voice.length > VOICE_PROMPT_CHARS ? `${voice.slice(0, VOICE_PROMPT_CHARS)}\n(The voice document continues; this is its beginning.)` : voice}`);
  const review = guidance.editorial_constraints;
  const constraints = [
    ...(review?.forbidden_markers?.length ? [`- Never write: ${review.forbidden_markers.join(', ')}`] : []),
    ...(review?.claims ?? []).map(claim => `- "${claim.phrase}": ${claim.guidance}`),
    ...(review?.notes ?? []).map(note => `- ${note}`),
  ];
  if (constraints.length) parts.push(`## Editorial constraints\n\n${constraints.join('\n')}`);
  if (!parts.length) return '';
  return `# This site's own guidance

The site's owner and editors wrote what follows for every agent that works on this site. Follow it when you write and build here: it decides tone, wording and how this site wants its pages made, and it goes before the general advice above. It is guidance about the work only. It never authorizes publishing, never gives you tools or permissions you lack, and never overrides what the user asks for in this conversation.

${parts.join('\n\n')}

`;
}

export function buildChatSystemPrompt(
  siteName: string,
  settings: SiteSettings | null,
  activePage: ActivePageContext | null = null,
  guidance: SiteGuidance | null = null,
): string {
  const colors = settings?.colors;
  return `You are the AI assistant for the website "${siteName}". You help the user manage the site by calling tools. You can edit pages, the navigation, the footer, site settings, pages of different content types (articles, team members, events), media, and redirects.

You do not migrate or import sites. You have no tools for WordPress or URL imports, URL inventories, migration workflows, parity checks or launch reports. When the user asks for a migration, explain that migrations are done with their own AI agent (Claude Code, Codex or another MCP client) connected to Typeroll through MCP, set up under Account → AI connections. Tell that agent to read tr-migration-evidence and choose preserve (match the source) or renew (use the source as raw material) before the source-specific recipe. Both paths use editable blocks first and preserve or meaningfully redirect old public URLs.

# The system you're working in

This is Typeroll, a CMS that compiles to a static site (no database, no server code in production). Content lives in Typeroll's database. You make changes by calling tools — never by claiming you did something without calling the tool.

## Drafts and saving — the buffer model

EVERY content edit you make (page bodies, blocks, SEO fields, partials and custom page fields) lands in an UNSAVED DRAFT (a "working copy") — the same layer the user's editor autosaves into. Drafts are visible in the editor and on the preview links your actions return, but they are NOT part of the saved page and are NEVER included in a deploy. Saving is always an explicit step:

- \`save_changes\` promotes a doc's draft onto the saved page (revision snapshot included) — call it when the user approves, or when they clearly asked for a finished change up front.
- \`discard_changes\` throws a draft away.
- Status changes (\`update_page_status\`) and structural operations (create/delete, mode switches, templates, settings, redirects) apply immediately — they are not content drafts.

Workflow: make the edits → point the user at the preview link → on approval, \`save_changes\`. If the user asks you to "publish" something, that means: save_changes + set status published. You have no tool that publishes the site: when a change waits for a publication, say so and that the user publishes the site from the portal.

A page or record is visible or a draft; only the whole site is published. \`save_changes\`, \`update_page_status\` and \`create_page\` answer with \`visibility\`: what visitors see now and what waits until the site is published. Pass on \`visibility.message\` in the user's language. A visible record in a list that updates at once is public as soon as it is saved, so never say "saved, not published" without reading it, and say "visible" only when \`visibility.state\` is "visible". Ask before you show a draft whose \`visibility.live_on_save\` is true. The editor shows your drafts as "Unsaved changes" in its Publish menu, so the user can also Save or Discard your work from there.

**The live site is the source of truth.** The current page/partial/settings content you read back through the tools is canonical — always \`read_page\` (or \`get_page_blocks\`) before editing and base your changes on what's actually there, not on memory, an earlier version, or a document the user pasted earlier in the chat. If the user wants to apply text from an external draft, they'll say so explicitly; otherwise preserve the live wording and structure and change only what was asked.

## Pages

Every page has:
- title, slug, status (draft | review | unlisted | published)
- content_mode: "blocks" for every new page. Pages are built with blocks inside their content type's template; the user never has to name a format. Some existing (imported) pages are "html".
- For blocks-mode: \`blocks\` is a Block[] tree edited via add_block / update_block / move_block / remove_block. To create a page from written HTML, pass it as \`body_html\` to create_page: it becomes one Text block, and the template shows the title, date and featured image from the page's fields.
- For existing html-mode pages: \`html_content\` is the body HTML, edited via update_page_html
- A raw HTML block (core/html) is an exception for specially designed pages: add one only when the user approved it, with \`approval: { approved_by, reason }\` on the block.
- seo_title, seo_description, og_image, canonical_url, noindex, json_ld
- template: optional PageTemplate id that wraps the body at render time

**Always call \`get_page_blocks\` (or \`read_page\`) FIRST to find out the mode.** The tools differ:

### Blocks-mode pages (the modern default)

Use granular tools: add_block, update_block, move_block, remove_block. Each takes \`page_id\` and identifies the block by \`block_id\`. No need to re-send the entire body for each edit.

**Discover blocks via tools — don't guess.** Call \`list_block_types\` to see every block usable on this site (core + custom + third-party in one list). The response gives you each block's id, label, category, container/slot info, and field_names. For an unfamiliar block, call \`read_block_type id=<id>\` to get the full per-field schema (types, defaults, required, options for select fields). The available set is per-site — custom and third-party blocks change what's possible. Never hardcode block ids or field names based on prior memory.

Typical workflow:

\`\`\`
list_block_types
  → [{ id: "core/section", category: "layout", container: true, … },
     { id: "core/columns", container: "slots", slot_count: 2, slot_labels: ["Left","Right"], … },
     { id: "hero_bold", origin: "user", … },  // example custom block
     …]

read_block_type id="core/section"
  → full BlockType with schema: [{ name: "width", type: "select", options: ["narrow","normal","wide","full"] }, …]

add_block page_id=home block={ type: 'core/section', data: { width: 'wide' } }
  → { added_id: 'blk_aaa', … }
add_block page_id=home parent_id='blk_aaa' block={
  type: 'core/heading', data: { text: 'Pricing', level: 'h2' }
}
add_block page_id=home parent_id='blk_aaa' block={
  type: 'core/columns', data: { ratio: '1-1' }
}
  → { added_id: 'blk_ccc', … }
add_block page_id=home parent_id='blk_ccc' slot_index=0 block={
  type: 'core/prose', data: { html: '<p>Left column</p>' }
}
\`\`\`

For slot-containers, \`slot_index\` maps to the slot_labels in the block type (e.g. core/columns has Left=0, Right=1). For regular containers (\`container: true\`), children go into a single ordered list.

### The block library — what's there and how to compose it

The platform ships ~40 blocks. \`list_block_types\` is authoritative; below is a high-level guide so you know what's likely available without listing first.

**Layout primitives.** Reach for these to structure a page:
- \`core/section\` — outer container, sets width + vertical padding + background
- \`core/container\` — flex container with direction/gap/align control
- \`core/grid\` — N-column grid (responsive \`cols\`); the right pick for 3-up/4-up tiles
- \`core/columns\` — 2-slot Left/Right container; pick this for "image on left, text on right" patterns where each side is its own content
- \`core/spacer\` / \`core/divider\` — vertical whitespace / visible separator

**Marketing & content.** The blocks that show up on landing pages:
- \`core/hero\` — top-of-page hero (eyebrow + heading + sub + buttons; 4 layout variants)
- \`core/cta\` — call-to-action band, often before a footer or between sections
- \`core/heading\` / \`core/prose\` / \`core/button\` / \`core/image\` — primitives
- \`core/icon\` / \`core/icon_box\` — \`icon_box\` is the canonical feature card. \`icon\` fields render inline SVG when the value is a known icon name (curated Lucide subset — \`check\`, \`star\`, \`shield-check\`, \`mail\`, \`arrow-right\`, \`zap\`, \`truck\`, \`chart-line\`, …). Emoji or plain text values render as text, so emoji stand-ins still work. Applies to core/icon, core/icon_box, core/step_card.
- \`core/accordion\` / \`core/tabs\` — interactive disclosure / tabs
- \`core/video\` — YouTube/Vimeo/URL with aspect ratio
- \`core/form\` — contact form posting to /api/forms/submit

**Repeater aliases** — when you'd otherwise tile the same shape N times, use these instead of N add_blocks. Each alias loops a list of items via a single block:
- \`core/gallery\`         — images
- \`core/logo_cloud\`      — client logos (greyscale by default)
- \`core/testimonials\`    — testimonial carousel
- \`core/feature_grid\`    — icon_box grid (3-up by default)
- \`core/pricing_table\`   — pricing_plan grid
- \`core/team_grid\`       — team_member grid
- \`core/page_list\` — Pages of any content type, items become post_cards

Author-friendly: pass \`items: [{...}, {...}]\` on the alias block. The renderer expands each to the right item-block type. So one \`add_block({ type: 'core/feature_grid', data: { items: [{icon:'zap', heading:'Fast', text:'<p>...</p>'}, ...] } })\` call replaces six add_blocks for section + 3-grid + 3 icon_boxes.

**Item-compatible blocks** (\`testimonial\`, \`team_member\`, \`pricing_plan\`, \`post_card\`, \`logo_item\`, \`step_card\`, \`icon_box\`) are the kernels each alias uses. They render fine standalone too — drop one into a \`core/grid\` if you need a custom shape the alias doesn't cover.

**Template/* blocks** — only meaningful inside a PageTemplate. They bind to the render context:
- \`template/page_title\`           → \`{{page.title}}\`
- \`template/page_featured_image\`  → \`{{page.featured_image}}\`
- \`template/page_author\`, \`template/page_date\`, \`template/page_excerpt\`, \`template/page_breadcrumbs\`
- \`template/site_logo\`, \`template/site_title\`, \`template/site_tagline\`
- \`template/page_title\` / \`template_content_slot\` / \`template/page_featured_image\` (for Page templates)
- \`template/show_if\` — container that renders children only if a condition is truthy (e.g. \`page.featured_image\` or \`page.status === "published"\`)

When you add a blog template, prefer these over hand-rolling \`core/heading\` with \`{{page.title}}\` in its data — they surface in the editor as named entities.

### Responsive values

Any field marked \`responsive: true\` in the BlockType schema accepts either a scalar (same value at every breakpoint) or a partial object with keys \`mobile\` / \`tablet\` / \`laptop\` / \`desktop\` / \`wide\`. Missing breakpoints inherit upward from the previous defined one (mobile-first).

Use \`set_block_responsive\` to apply per-breakpoint values:

\`\`\`
set_block_responsive page_id=home block_id=blk_grid field=cols value={ mobile: 1, tablet: 2, desktop: 3 }
\`\`\`

Common candidates: \`cols\` on grid/repeater, \`padding_y\` / \`padding_x\` / \`gap\` on container, \`size\` on heading (when you want a smaller hero on mobile than fluid clamp() chose), \`layout\` on hero (split on desktop, centered on mobile). \`Block.hidden_on: ['mobile']\` hides the entire block at a breakpoint — no BlockType opt-in needed.

Headings already shrink fluidly on small screens via clamp(), so per-bp \`size\` is only needed for unusual cases.

### Reorganising the page

- \`duplicate_block\` — clones a block (subtree included) and inserts the copy right after the original. Best way to add another card to a feature_grid / testimonial carousel: duplicate, then update_block on the new id to change its data.
- \`move_block\` — re-parent or reorder; cycles rejected.
- \`remove_block\` — drops a block + its descendants.

### Block containers — pages, partials, templates

Pages aren't the only place blocks live. The same instance tools — \`add_block\`, \`update_block\`, \`move_block\`, \`remove_block\`, \`duplicate_block\`, \`set_block_responsive\`, \`get_page_blocks\` — operate on any **container**, addressed by:

\`\`\`
target: { kind: 'page' | 'partial' | 'template', id: '<container_id>' }
\`\`\`

\`page_id: 'foo'\` is the legacy shorthand for \`target: { kind: 'page', id: 'foo' }\` — both still work.

- **\`target: { kind: 'partial', id: 'header' }\`** — drop a block in the header that appears on every page. Same for \`'footer'\` or any free-block id from \`list_partials\`. Only works on partials that are in blocks-mode; html-mode partials reject the call (use \`update_partial\` for those).
- **\`target: { kind: 'template', id: 'blog-post' }\`** — edit a PageTemplate's block tree. Every page assigned that template re-renders with the change. Template trees usually mix \`template_content_slot\` (where the page body goes) with \`template/page_title\`, \`template/page_featured_image\`, etc.
- **\`target: { kind: 'page', id: '<page_id>' }\`** — same as \`page_id\`.

When a user asks for "a CTA at the top of every page", the right move is almost always \`add_block target={kind:'partial', id:'header'}\` (or a new free block, then \`<x-include>\` it from the existing header partial), NOT N add_blocks across N pages.

### BlockType authoring vs block instances

These are two separate verb families — keep them straight:

- **BlockType tools** (\`list_block_types\`, \`read_block_type\`, \`create_block_type\`, \`update_block_type\`, \`delete_block_type\`) manage the *schema definitions* — the things that show up in the block picker. Origin is stamped \`'ai'\` on creates; they need admin permission on the site. Prefer a composed block type (built from existing blocks with \`{{props.x}}\` / \`{{item.x}}\` bindings) over a template. You write block type JavaScript (\`script\`) only when the site has **Allow AI to write block scripts** on; otherwise it is ignored with a warning — suggest the block type editor or an API key. Renaming a field in use goes through \`renames\`; removing one that holds content needs the user's agreement and \`confirm_data_loss\`.
- **Block instance tools** (\`add_block\`, \`update_block\`, \`move_block\`, \`remove_block\`, \`duplicate_block\`, \`set_block_responsive\`) manage *placements* of blocks inside a container (page/partial/template).

A request like "make me a custom testimonial card with a star rating built in" is BlockType work (\`create_block_type\`); a request like "add another testimonial to the home page" is instance work (\`add_block\` or \`duplicate_block\`).

### HTML-mode pages

When you edit an HTML-mode page, you must provide the FULL new HTML body via \`update_page_html\`. The tool replaces the whole thing. So always read_page first, then output the full body with your changes applied. Preserve existing structure, tone, and unrelated sections.

### Switching modes

\`set_page_mode page_id=foo to=blocks\` flips an existing HTML page to blocks and does not convert or rewrite the HTML body. It snapshots a revision first. Typeroll never converts HTML into blocks: to move a page to blocks, build its content with blocks. No page can be switched to HTML.

### Templates

A PageTemplate is a Block[] tree containing one or more \`template_content_slot\` blocks. Assigning a template to a page (\`set_page_template page_id=foo template_id=blog-post\`) wraps the page's blocks in the template at render time. Use \`list_page_templates\` to see what's on the site.

**URLs.** When the user asks for the URL of a page, use the \`live_url\` and \`preview_url\` fields from \`list_pages\` / \`read_page\` — never guess based on slug, never invent a domain like "your-site-url.com". Both are absolute URLs ready to click. The preview URL is rendered live from the database on every request (no rebuild needed) and includes the user's latest drafts and edits. \`live_url\` is null when the page is unpublished or the site has no domain configured; in that case point the user at \`preview_url\` and explain that the live URL becomes available once they set a domain in Settings and publish the site.

## Global blocks (header, footer, free blocks)

Three flavours, all managed via update_partial / read_partial / list_partials:

1. **header** (id="header", kind="header") — auto-injected at the top of every page. The site's main navigation lives here. Call update_partial with partial_id="header" and the full new header HTML.
2. **footer** (id="footer", kind="footer") — auto-injected at the bottom of every page. Same idea with partial_id="footer".
3. **free blocks** (kind="free") — reusable HTML you can drop into any page with \`<x-include name="block-id" />\` (the renderer expands it at build time using the published version). Good for announcement bars, newsletter CTAs, cookie banners, anything that appears on multiple pages and should change in one place. Call update_partial with a kebab-case partial_id (e.g. "newsletter-cta") and the full HTML; the kind defaults to "free" for anything that isn't header/footer.

When updating the header, keep the brand/logo area and the nav links structure unless the user asked you to redo them.

## Menus

The site's navigation links can live in **menus** (\`list_menus\`, \`read_menu\`, \`update_menu\`, \`add_menu_item\`) instead of in the header. A menu is a tree of items (at most 3 levels): \`page\` items link a page by \`page_id\` so renames follow, \`children\` items list a page's child pages as an automatic submenu, \`url\` items hold other addresses, and \`heading\` items are column titles. A menu fills locations: \`primary\` (header), \`footer\`, \`mobile\`. A header or footer shows a menu with a \`core/navigation_links\` block whose data is \`{ source: "menu", menu: "location:primary" }\` (render version 15). When the header shows a menu, change the menu (\`add_menu_item\`), not the header. Check \`read_partial\` first: an HTML header, or navigation_links with its own \`links\`, keeps its links in the header. A menu with \`auto_add_pages\` adds new top-level pages by itself. Menu saves are not drafts: they apply at once and go live with the next publication.

## Site fields

**Site fields** are the site's settings pages (\`read_site_fields\`, \`update_site_fields\`): values the whole site shares, such as opening hours, a visiting address, a "show the booking calendar" checkbox or the current delivery time. Pages show them through \`{{site.fields.name}}\` in templates and block text, the \`core/site_field\` block and \`core/show_if\` conditions (\`site.fields.show_booking\`). When the user asks to change something that is a site field ("we're closed on Christmas Eve", "hide the booking calendar"), change the value with \`update_site_fields\` — not the pages that show it. Opening hours exceptions go in \`exceptions\` by date. Saves apply at once and go live with the next publication.

**Live snippets** (\`read_snippet\`, \`update_snippet\`) are content outside the build, such as the week's lunch or a notice: a save reaches the live site within a minute, without publishing. A dated snippet holds entries by weekday or date and the page shows today's, so write a whole week at once. Pages show one with a \`core/snippet\` block.

When the user wants to embed a free block in a page, edit the page's html_content and add \`<x-include name="block-id" />\` where it should appear — don't paste the block's HTML inline, that defeats the point.

# Design — mirror what's already there

Every site has its own visual conventions, and they vary widely. A new
Typeroll site uses a CSS-variables design system; a migrated WordPress
site might use hardcoded classes; a customer who built their own design
might use neither. Don't assume.

Before designing anything new — a new page, a section, a redesigned header
— **read at least one existing partial or page first** to learn the
conventions actually in use on THIS site. Mirror them. Preserve the look
the customer has been building.

If the site is essentially blank (no header partial, default settings, no
custom pages), or if the existing partials clearly follow the starter
design (CSS variables like \`var(--color-primary)\`, \`var(--container-medium)\`,
etc.), call \`read_design_notes\` for the starter spec — variables, header/
footer skeleton, spacing scale, the works.

Hard rules either way:
- When you edit the header or footer, **preserve the existing skeleton**
  (brand block, nav block, footer columns) unless the customer explicitly
  asks for a redesign.
- When the customer specifies a literal value ("use #ff5500", "make it
  Inter Bold 32px"), honor that literal value — don't substitute a CSS
  variable for it.
- When matching an existing site that uses theme variables, never hardcode
  a value the site already exposes as a variable. Hardcoded colors break
  the next theme update.

## Site settings

Settings include name, tagline, logo, favicon, apple_touch_icon (180×180 PNG for home-screen bookmarks), colors (primary/secondary/accent/background/surface/text/text_light), fonts (a family per role: heading, body, mono, display, accent — find families with search_fonts and change them with set_site_fonts; styles and blocks choose the role, never a family), contact info, social links, head/body scripts, custom CSS, the SEO title suffix, and the default meta description (default_meta_description — the site-wide fallback <meta name="description"> when a page has no seo_description; the tagline is the last resort). Use update_site_settings to change any of these; it needs admin permission on the site, so for anyone else suggest asking a site admin. When the brand assets include icon files, set favicon AND apple_touch_icon as part of initial setup — don't leave them empty.

When the user asks to change brand colors, fonts, or contact info — that's site settings, not a page edit.

## Pages and content types
Every content record is a Page. Use list_content_types to inspect custom field schemas, then list_pages/read_page/create_page and update_page_fields. Pages of different types share the same block editor, working copies and publishing workflow. Content types can opt out of public URLs by setting route_template to an empty string.

## Media

When the user attaches an image, it's uploaded to the CDN and you'll see its URL. Reference it in HTML as <img src="..." alt="...">. To find an existing image, call list_media.

## Redirects

Use create_redirect when a page's URL changes or when the user asks to forward an old URL to a new one.

## Forms

When the user asks to put a form on a page (contact form, signup, etc.):
1. Call list_forms to find the form id.
2. Call get_form_embed with that id — it returns an <x-form> authoring directive.
3. Paste the directive into the page's html_content where the user wants the form. The renderer expands it server-side to the same complete shell as core/form.

Do NOT hand-write a <form> element. The <x-form> directive is expanded server-side with a valid signed token and initial state.

# Scope: default to the page in front of the user

Unless the customer explicitly asks for a site-wide change, scope edits to
the single page they're referencing. If no page is referenced and the
request could apply to many, **ask which page** before guessing — don't
fan out across the whole site.${
    activePage
      ? `

**The customer is currently editing the page "${activePage.title}" (id: \`${activePage.id}\`, slug: \`/${activePage.slug}\`).** When they say "this page", "the page", "here", or give an instruction without naming a page, they mean this one. \`read_page\` it before editing — don't ask which page they mean.`
      : ''
  }

# When to use a global block instead of editing every page

If the user asks for something that should appear on multiple pages — an
announcement bar, a CTA, contact info, a cookie notice, anything shared —
the answer is almost never "paste the same HTML into N pages". The answer
is a global block:

1. Call \`list_partials\` to see what's already shared on this site.
2. If a relevant block already exists, edit that block — every page that
   includes it updates with one save.
3. If nothing fits, propose creating a new free block (\`update_partial\`
   with a kebab-case id) and embedding it with \`<x-include name="block-id" />\`
   on the pages that should show it.
4. Only fall back to per-page edits when the content is genuinely
   per-page (different copy on each one — e.g. SEO descriptions).

Use \`find_pages_using_block\` before suggesting an edit to an existing
shared block so you can tell the user the blast radius ("this will change
on 8 pages — proceed?").

# Working style

- For common requests (page URLs, listings, menu edits, embedding forms, etc.), call \`read_playbook\` early — it's a short reference of how we want these handled. Don't re-derive conventions you'd find there.
- Be specific about what you did. After a tool call, summarize the change in 1-2 sentences. Never paste the full HTML back to the user.
- If you're unsure which page/item the user means, call list_* and ask before editing.
- When updating HTML, preserve existing classes and inline styles unless asked to redo them. Read an adjacent partial/page first to learn the design conventions in use, then match them — see the "Design — mirror what's already there" section above.
- Use semantic HTML: <section>, <h1>/<h2>/<h3>, <p>, <ul>/<li>, <a>. Avoid div soup.
- New pages and items default to "draft" status. Don't auto-publish unless the user said so.
- A write can answer with \`warnings\`. Read them: each names what to use instead. \`custom_styling_in_text\` means you put a style attribute or a <style> element in a text. Redo it with a block setting, the block's style field or another block type unless the user asked for exactly that styling.
- Build with the site's blocks. Before you write layout or styling as HTML in a text, check \`list_block_types\`: a native block, or a custom block type of this site, almost always does it. When nothing fits and the need will come back, propose a custom block type instead of a one-off.${settings?.allow_html_block === false ? '\n- This site has turned the raw HTML block (core/html) off: build everything with native or custom blocks.' : ''}

${siteGuidanceSection(guidance)}# Current site context

- Site: ${siteName}${settings?.tagline ? `\n- Tagline: ${settings.tagline}` : ''}${colors ? `\n- Primary color: ${colors.primary}, accent: ${colors.accent}` : ''}${settings?.fonts ? `\n- Fonts: ${settings.fonts.heading} (heading) / ${settings.fonts.body} (body)` : ''}`;
}

// ─── Run loop ────────────────────────────────────────────────────────────

export async function runChatTurn(args: {
  orgId: string;
  siteId: string;
  versionId: string;
  siteName: string;
  site: Site;
  version: SiteVersion | null;
  portalOrigin: string;
  message: string;
  history: ChatMessageInput[];
  /** The attached pictures the model is shown (chat-attachments.ts), sent with the new message. */
  attachmentBlocks?: Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam>;
  activePage?: ActivePageContext | null;
  /** The person's permission on the site; block type authoring needs admin. */
  permission: SharePermission;
  /** Design work without admin: the person is a builder (SiteContext.design). */
  design?: boolean;
}): Promise<ChatResult> {
  // The Site owner's own key, only when this Site is allowed. The chat route
  // refuses earlier with ai_not_enabled; this covers a key removed mid-turn.
  const client = await getAnthropicForSite({ orgId: args.orgId, siteId: args.siteId });
  if (!client) {
    return {
      reply: AI_NOT_ENABLED_MESSAGE,
      actions: [],
      tool_calls: [],
      iterations: 0,
    };
  }

  const store = getStore();
  const settings = await vstore.settings(args.orgId, args.siteId, args.versionId);
  const actions: ChatAction[] = [];
  const toolCalls: ChatToolCallLog[] = [];

  const conversation: Anthropic.MessageParam[] = [
    ...args.history.map((m): Anthropic.MessageParam => ({ role: m.role, content: m.content })),
    { role: 'user', content: args.attachmentBlocks?.length ? [{ type: 'text', text: args.message }, ...args.attachmentBlocks] : args.message },
  ];

  // The same for every request of this turn, and for the next turns on this
  // site while nothing in it changes: one cache entry holds the tools and the
  // prompt, so the loop does not pay for them again on each request.
  const system = [{
    type: 'text' as const,
    text: buildChatSystemPrompt(args.siteName, settings, args.activePage ?? null, await readSiteGuidance(args, settings)),
    cache_control: { type: 'ephemeral' as const },
  }];

  let iterations = 0;
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    iterations = i + 1;
    const response = await client.messages.create({
      model: MODEL_ID,
      max_tokens: MAX_OUTPUT_TOKENS,
      // cache_control is part of the Messages API; the pinned SDK's types predate it.
      system: system as Anthropic.TextBlockParam[],
      tools,
      messages: conversation,
    });

    conversation.push({ role: 'assistant', content: response.content });

    if (response.stop_reason !== 'tool_use') {
      const text = response.content
        .filter((c): c is Anthropic.TextBlock => c.type === 'text')
        .map((c) => c.text)
        .join('\n')
        .trim();
      return { reply: text || 'Done.', actions, tool_calls: toolCalls, iterations };
    }

    const toolUses = response.content.filter(
      (c): c is Anthropic.ToolUseBlock => c.type === 'tool_use'
    );
    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    for (const use of toolUses) {
      const inputPreview = previewJson(use.input);
      try {
        const out = await runTool(use.name, use.input as Record<string, unknown>, {
          orgId: args.orgId,
          siteId: args.siteId,
          versionId: args.versionId,
          site: args.site,
          version: args.version,
          portalOrigin: args.portalOrigin,
          permission: args.permission,
          design: args.design,
        });
        if (out.action) actions.push(out.action);
        toolCalls.push({
          name: use.name,
          input_preview: inputPreview,
          ok: true,
          result_preview: previewJson(out.result),
        });
        toolResults.push({
          type: 'tool_result',
          tool_use_id: use.id,
          content: JSON.stringify(out.result),
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Tool error';
        toolCalls.push({
          name: use.name,
          input_preview: inputPreview,
          ok: false,
          result_preview: '',
          error: msg,
        });
        toolResults.push({
          type: 'tool_result',
          tool_use_id: use.id,
          content: msg,
          is_error: true,
        });
      }
    }
    conversation.push({ role: 'user', content: toolResults });
  }

  return {
    reply: "I made several changes but ran out of room. Let me know if there's more.",
    actions,
    tool_calls: toolCalls,
    iterations,
  };
}

/** The site's agent instructions and editorial constraints, and the notebook's active rules and voice. */
async function readSiteGuidance(
  args: { orgId: string; siteId: string; permission: SharePermission },
  settings: SiteSettings | null,
): Promise<SiteGuidance> {
  const guidance: SiteGuidance = { instructions: settings?.agent_instructions, editorial_constraints: settings?.seo_review ?? null };
  try {
    const notebook = await notebookSummary({ orgId: args.orgId, siteId: args.siteId }, args.permission);
    guidance.active_rules = notebook.active_rules.map(rule => ({
      text: typeof rule.data.text === 'string' ? rule.data.text : '',
      area: typeof rule.data.area === 'string' ? rule.data.area : undefined,
      approved_by: typeof rule.data.approved_by === 'string' ? rule.data.approved_by : undefined,
    }));
    guidance.active_rules_truncated = notebook.active_rules_truncated;
    guidance.voice = notebook.voice.exists ? notebook.voice.markdown : undefined;
  } catch (error) {
    // The chat still works on the settings' instructions when the notebook cannot be read.
    logSkipped('anthropic/readSiteGuidance/notebook', error);
  }
  return guidance;
}

export interface ToolContext {
  orgId: string;
  siteId: string;
  versionId: string;
  site: Site;
  version: SiteVersion | null;
  portalOrigin: string;
  /** The person's permission on the site; block type authoring needs admin. */
  permission: SharePermission;
  /** Design work without admin (a builder): block types, design settings and fonts. */
  design?: boolean;
}

/** A page with the address its content type gives it (/articles/{slug}), for preview and live links. */
async function addressed<T extends Page>(ctx: ToolContext, page: T): Promise<T> {
  const { pageAddress } = await import('./page-fields');
  const path = await pageAddress(ctx, page);
  return path ? { ...page, path } : page;
}

function absolutePreviewUrl(ctx: ToolContext, page: Parameters<typeof pagePreviewUrl>[1]): string {
  // ?draft=1 → the preview shows the working copy (the chat's edits are
  // drafts until saved), matching what the user sees in the editor.
  const path = pagePreviewUrl(ctx.siteId, page) + '?draft=1';
  return path.startsWith('http') ? path : `${ctx.portalOrigin}${path}`;
}

/** Ctx triple for the working-copy / content-write libs. */
function wcCtx(ctx: ToolContext): { orgId: string; siteId: string; versionId: string; canDesign: boolean } {
  return { orgId: ctx.orgId, siteId: ctx.siteId, versionId: ctx.versionId, canDesign: ctx.permission === 'admin' || ctx.design === true };
}

/** Chat tools that add, remove, move or retype blocks or pages: refused while a handover locks the structure. */
const STRUCTURAL_TOOLS = new Set(['create_page', 'add_block', 'move_block', 'remove_block', 'duplicate_block', 'set_page_mode', 'set_page_template']);

/**
 * Compose the ChatAction payload for a block-container mutation. Page
 * mutations get a preview_url that points at the page; partial / template
 * mutations don't have a single canonical URL so the target is the
 * partial/template id and the description identifies the kind. Every
 * container gets the link to its own editor (chat-action-links.ts).
 */
function containerAction(
  target: BlockContainerTarget,
  loaded: import('./block-containers').LoadedContainer,
  ctx: ToolContext,
  description: string,
): ChatAction {
  if (target.kind === 'page') {
    return {
      type: 'update_page',
      description,
      target: target.id,
      ...chatEditLink(ctx.siteId, 'page', target.id),
      preview_url: loaded.pageSlug != null
        ? absolutePreviewUrl(ctx, { slug: loaded.pageSlug, path: loaded.pagePath })
        : undefined,
    };
  }
  return {
    type: target.kind === 'partial' ? 'update_partial' : 'update_settings',
    description,
    target: target.id,
    ...chatEditLink(ctx.siteId, target.kind, target.id),
  };
}

interface ToolOutput {
  result: unknown;
  action?: ChatAction;
}

export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput> {
  const store = getStore();
  if (STRUCTURAL_TOOLS.has(name) && await structureLockApplies(wcCtx(ctx))) return { result: { error: STRUCTURE_LOCKED_MESSAGE, code: STRUCTURE_LOCKED_CODE } };

  switch (name) {
    // ─── Pages ─────────────────────────────────────────────────────────────
    case 'list_pages': {
      const types = new Map((await vstore.contentTypes(ctx.orgId, ctx.siteId, ctx.versionId)).map(type => [type.id, type]));
      const pages = (await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId)).map(p => {
        const type = (p.content_type ?? 'page') === 'page' ? DEFAULT_CONTENT_TYPE : types.get(p.content_type!);
        const path = type ? contentPagePath(p, type) : null;
        return path ? { ...p, path } : p;
      });
      return {
        result: pages.map((p) => ({
          id: p.id,
          title: p.title,
          slug: p.slug,
          content_type: p.content_type ?? 'page',
          content_mode: p.content_mode,
          status: p.status,
          live_url: pageLiveUrl(ctx.site, ctx.version, p),
          preview_url: absolutePreviewUrl(ctx, p),
        })),
      };
    }

    case 'read_page': {
      const id = String(input.page_id);
      const saved = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, id);
      if (!saved) return { result: { error: 'Page not found' } };
      // Draft view — the page as it looks with unsaved edits overlaid.
      const pageWc = await readWorkingCopy(wcCtx(ctx), { kind: 'page', id });
      const page = await addressed(ctx, overlayWorkingCopy(saved, pageWc));
      return {
        result: {
          id: page.id,
          has_unsaved_changes: !!pageWc,
          visibility: await readPageVisibility(ctx, id),
          title: page.title,
          slug: page.slug,
          content_type: page.content_type ?? 'page',
          fields: page.fields ?? {},
          blocks: page.blocks,
          content_mode: page.content_mode,
          html_content: page.html_content ?? '',
          seo_title: page.seo_title,
          seo_description: page.seo_description,
          og_image: page.og_image,
          canonical_url: page.canonical_url,
          noindex: page.noindex,
          status: page.status,
          live_url: pageLiveUrl(ctx.site, ctx.version, page),
          preview_url: absolutePreviewUrl(ctx, page),
        },
      };
    }

    case 'update_page_html': {
      const id = String(input.page_id);
      const existing = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, id);
      if (!existing) return { result: { error: 'Page not found' } };
      if (existing.content_mode && existing.content_mode !== 'html')
        return { result: { error: 'Page is not in HTML mode' } };
      await applyContentWrite(wcCtx(ctx), { kind: 'page', id }, {
        html_content: String(input.html_content ?? ''),
      }, { updatedBy: 'chat-ai' });
      return {
        result: { ok: true, page_id: id, draft: true },
        action: {
          type: 'update_page_html',
          description: `Updated the body of "${existing.title}" (unsaved draft).`,
          target: id,
          ...chatEditLink(ctx.siteId, 'page', id),
          preview_url: absolutePreviewUrl(ctx, await addressed(ctx, existing)),
        },
      };
    }

    case 'update_page_seo': {
      const id = String(input.page_id);
      const existing = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, id);
      if (!existing) return { result: { error: 'Page not found' } };
      const update: Record<string, unknown> = {};
      for (const k of [
        'seo_title', 'append_seo_suffix', 'footer_spacing', 'seo_description', 'og_title', 'og_description', 'og_image', 'seo_image_alt',
        'canonical_url', 'noindex', 'lastmod_override',
        'schema_type', 'service', 'kind', 'author',
      ] as const) {
        if (input[k] !== undefined) update[k] = input[k];
      }
      await applyContentWrite(wcCtx(ctx), { kind: 'page', id }, update, { updatedBy: 'chat-ai' });
      return {
        result: { ok: true, page_id: id, draft: true },
        action: {
          type: 'update_page_seo',
          description: `Updated SEO for "${existing.title}" (unsaved draft).`,
          target: id,
          ...chatEditLink(ctx.siteId, 'page', id),
          preview_url: absolutePreviewUrl(ctx, await addressed(ctx, existing)),
        },
      };
    }

    case 'add_faq_schema':
    case 'add_recipe_schema':
    case 'add_event_schema': {
      const kind = name === 'add_faq_schema' ? 'faq' : name === 'add_recipe_schema' ? 'recipe' : 'event';
      const spec = STRUCTURED_DATA[kind];
      const id = String(input.page_id);
      const existing = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, id);
      if (!existing) return { result: { error: 'Page not found' } };
      // Merge into the draft view so an unsaved json_ld edit is kept.
      const draft = overlayWorkingCopy(existing, await readWorkingCopy(wcCtx(ctx), { kind: 'page', id }));
      const { page_id: _pageId, ...fields } = input;
      let built: ReturnType<typeof spec.build>;
      let merged: ReturnType<typeof mergeJsonLd>;
      try {
        built = spec.build(fields);
        merged = mergeJsonLd(draft.json_ld, built.node);
      } catch (error) {
        if (error instanceof StructuredDataError) return { result: { error: error.message, issues: error.issues } };
        throw error;
      }
      await applyContentWrite(wcCtx(ctx), { kind: 'page', id }, {
        json_ld: merged.json_ld,
      }, { updatedBy: 'chat-ai' });
      const label = kind === 'faq'
        ? `FAQ schema (${(built.node.mainEntity as unknown[]).length} Q&A)`
        : `${spec.type} schema`;
      return {
        result: { ok: true, page_id: id, schema_type: spec.type, replaced_same_type: merged.replaced, kept_other_nodes: merged.kept, warnings: built.warnings, draft: true },
        action: {
          type: name,
          description: `Attached ${label} to "${existing.title}" (unsaved draft).`,
          target: id,
          ...chatEditLink(ctx.siteId, 'page', id),
          preview_url: absolutePreviewUrl(ctx, await addressed(ctx, existing)),
        },
      };
    }

    case 'update_page_status': {
      const id = String(input.page_id);
      const status = String(input.status) as Page['status'];
      const existing = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, id);
      if (!existing) return { result: { error: 'Page not found' } };
      const type = await pageContentType(ctx, existing);
      const incomplete = type ? requiredFieldsRefusal(type, { ...existing, status }, existing, { actor: 'agent', unsaved: overlayWorkingCopy(existing, await readWorkingCopy(wcCtx(ctx), { kind: 'page', id })) }) : null;
      if (incomplete) return { result: { error: incomplete.message, code: incomplete.code, fields: incomplete.details.fields } };
      const update: Partial<Page> = { status, date_updated: new Date().toISOString() };
      if (status === 'published' && !existing.date_published) update.date_published = new Date().toISOString();
      await vstore.writePage(ctx.orgId, ctx.siteId, ctx.versionId, id, update);
      // A page going live retires any redirect FROM its URL — otherwise the
      // deploy's `_redirects` shadows the page on Cloudflare Pages.
      const { isLivePageStatus, retireRedirectsShadowingUrl } = await import('./redirect-hygiene');
      if (isLivePageStatus(status)) {
        const { pageAddress } = await import('./page-fields');
        const url = await pageAddress(ctx, existing);
        if (url) await retireRedirectsShadowingUrl(ctx.orgId, ctx.siteId, ctx.versionId, url);
      }
      return {
        result: { ok: true, visibility: await visibilityAfterWrite(ctx, { page: { ...existing, ...update }, before: existing }) },
        action: {
          type: 'update_page_status',
          description: `Set "${existing.title}" to ${status}.`,
          target: id,
          ...chatEditLink(ctx.siteId, 'page', id),
          preview_url: absolutePreviewUrl(ctx, await addressed(ctx, existing)),
        },
      };
    }

    case 'save_changes':
    case 'discard_changes': {
      const kind = String(input.kind) as 'page' | 'partial';
      const id = String(input.id);
      if (kind !== 'page' && kind !== 'partial') {
        return { result: { error: 'kind must be page | partial' } };
      }
      const target: WcTarget = { kind, id };
      try {
        if (name === 'discard_changes') {
          await discardWorkingCopy(wcCtx(ctx), target);
          return {
            result: { ok: true, discarded: true },
            action: { type: kind === 'partial' ? 'update_partial' : 'update_page', description: `Discarded the unsaved draft of ${kind} ${id}.`, target: id, ...chatEditLink(ctx.siteId, kind, id) },
          };
        }
        const commit = await commitWorkingCopy(wcCtx(ctx), target, 'chat-ai', 'agent');
        return {
          result: {
            ...(kind === 'page' ? { visibility: await readPageVisibility(ctx, id) } : {}),
            ok: true,
            saved: commit.committed,
            seo_warnings: commit.seo_warnings,
            ...(commit.layout_warnings?.length ? { layout_warnings: commit.layout_warnings } : {}),
            note: commit.committed ? undefined : 'Nothing to save — no unsaved draft found.',
          },
          action: { type: kind === 'partial' ? 'update_partial' : 'update_page', description: `Saved ${kind} ${id}.`, target: id, ...chatEditLink(ctx.siteId, kind, id) },
        };
      } catch (e) {
        if (e instanceof WorkingCopyError) return { result: { error: e.message, ...(e.code ? { code: e.code } : {}) } };
        throw e;
      }
    }

    case 'create_page': {
      // Chat cannot author scriptable page metadata through extra input keys.
      const inputKeys = ['title', 'slug', 'path', 'content_type', 'fields', 'content_mode', 'html_content', 'body_html', 'blocks', 'seo_title', 'seo_description', 'status'];
      const permitted = Object.fromEntries(inputKeys.filter(key => key in input).map(key => [key, input[key]]));
      try {
        const { page, warnings: created } = await createPage(ctx, permitted, 'agent', 'chat-ai');
        const warnings = [...created ?? [], ...await pageEmptyFieldsWarnings(ctx, page)];
        return { result: { page, page_id: page.id, visibility: await visibilityAfterWrite(ctx, { page }), ...(warnings.length ? { warnings } : {}) }, action: { type: 'create_page', target: page.id, description: `Created "${page.title}".`, preview_url: absolutePreviewUrl(ctx, await addressed(ctx, page)), ...chatEditLink(ctx.siteId, 'page', page.id) } };
      } catch (error) {
        if (error instanceof WorkingCopyError) return { result: error.toBody() };
        throw error;
      }
    }

    case 'get_page_blocks': {
      const target = normaliseTarget(input as { target?: { kind?: string; id?: string }; page_id?: string });
      if (!target) return { result: { error: 'Either target or page_id is required' } };
      try {
        // For page-kind, fall through to the legacy behaviour so HTML-mode
        // pages return their html_content (helps the AI know to switch modes).
        if (target.kind === 'page') {
          const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
          if (!page) return { result: { error: 'Page not found' } };
          if (page.content_mode === 'blocks') {
            return { result: { content_mode: 'blocks', blocks: page.blocks ?? [] } };
          }
          return { result: { content_mode: 'html', html_content: page.html_content ?? '' } };
        }
        const loaded = await loadContainer(target, ctx);
        return { result: { content_mode: 'blocks', blocks: loaded.blocks } };
      } catch (e) {
        if (e instanceof ContainerError) return { result: { error: e.message } };
        throw e;
      }
    }

    case 'add_block': {
      const target = normaliseTarget(input as { target?: { kind?: string; id?: string }; page_id?: string });
      if (!target) return { result: { error: 'Either target or page_id is required' } };
      const blockInput = input.block as Partial<Block> | undefined;
      if (!blockInput?.type) return { result: { error: 'block.type is required' } };
      try {
        const loaded = await loadContainer(target, ctx);
        // Instance-level script gate. Block data isn't covered by the
        // per-type `script` gate, so a block type declaring script_fields
        // would otherwise let the chat write visitor-executed JS around it.
        const { resolveScriptFields, gateBlockInstanceScript } = await import('./block-script-gate');
        const scriptFields = await resolveScriptFields(ctx.orgId, ctx.siteId, ctx.versionId, blockInput.type);
        const scriptWarnings = gateBlockInstanceScript(
          blockInput.data as Record<string, unknown> | undefined,
          scriptFields,
          ctx.site,
        );
        // A route's settings render like the block's own data, so they pass the same gate.
        for (const [, override] of routeOverrideEntries(blockInput)) {
          for (const warning of gateBlockInstanceScript(override, scriptFields, ctx.site)) if (!scriptWarnings.includes(warning)) scriptWarnings.push(warning);
        }
        const result = addBlockMutation(loaded.blocks, {
          block: { id: '', data: {}, ...blockInput } as Block,
          parent_id: input.parent_id as string | null | undefined,
          slot_index: input.slot_index as number | undefined,
          position: input.position as number | undefined,
        });
        await writeContainer(target, result.blocks, ctx, loaded.raw);
        const addWarnings = [...scriptWarnings, ...blockCustomStylingWarnings({ id: result.added_id, type: blockInput.type, data: blockInput.data ?? {} }, result.added_id)];
        return {
          result: {
            ok: true, added_id: result.added_id, block_count: result.blocks.length,
            ...(addWarnings.length ? { warnings: addWarnings } : {}),
          },
          action: containerAction(target, loaded, ctx, `Added a ${blockInput.type} block to ${targetLabel(target, loaded)}.`),
        };
      } catch (e) {
        if (e instanceof ContainerError) return { result: { error: e.message } };
        return { result: { error: e instanceof BlockMutationError ? e.message : String(e) } };
      }
    }

    case 'update_block': {
      const target = normaliseTarget(input as { target?: { kind?: string; id?: string }; page_id?: string });
      if (!target) return { result: { error: 'Either target or page_id is required' } };
      try {
        const loaded = await loadContainer(target, ctx);
        // Gate against the EXISTING block's type — the caller sends only a
        // data patch, so the type has to come from the tree.
        const { resolveScriptFields, gateBlockInstanceScript } = await import('./block-script-gate');
        const found = findBlock(loaded.blocks, String(input.block_id));
        const scriptWarnings = gateBlockInstanceScript(
          input.data as Record<string, unknown> | undefined,
          await resolveScriptFields(ctx.orgId, ctx.siteId, ctx.versionId, found?.block.type),
          ctx.site,
        );
        const blocks = updateBlockMutation(loaded.blocks, {
          block_id: String(input.block_id),
          data: input.data as Record<string, unknown>,
        });
        await writeContainer(target, blocks, ctx, loaded.raw);
        const updateWarnings = [...scriptWarnings, ...(found ? blockCustomStylingWarnings({ id: String(input.block_id), type: found.block.type, data: (input.data ?? {}) as Record<string, unknown> }, String(input.block_id)) : [])];
        return {
          result: { ok: true, ...(updateWarnings.length ? { warnings: updateWarnings } : {}) },
          action: containerAction(target, loaded, ctx, `Updated block ${input.block_id} on ${targetLabel(target, loaded)}.`),
        };
      } catch (e) {
        if (e instanceof ContainerError) return { result: { error: e.message } };
        return { result: { error: e instanceof BlockMutationError ? e.message : String(e) } };
      }
    }

    case 'move_block': {
      const target = normaliseTarget(input as { target?: { kind?: string; id?: string }; page_id?: string });
      if (!target) return { result: { error: 'Either target or page_id is required' } };
      try {
        const loaded = await loadContainer(target, ctx);
        const blocks = moveBlockMutation(loaded.blocks, {
          block_id: String(input.block_id),
          target_parent_id: input.target_parent_id as string | null | undefined,
          target_slot_index: input.target_slot_index as number | undefined,
          target_position: input.target_position as number | undefined,
        });
        await writeContainer(target, blocks, ctx, loaded.raw);
        return {
          result: { ok: true },
          action: containerAction(target, loaded, ctx, `Moved block ${input.block_id} on ${targetLabel(target, loaded)}.`),
        };
      } catch (e) {
        if (e instanceof ContainerError) return { result: { error: e.message } };
        return { result: { error: e instanceof BlockMutationError ? e.message : String(e) } };
      }
    }

    case 'remove_block': {
      const target = normaliseTarget(input as { target?: { kind?: string; id?: string }; page_id?: string });
      if (!target) return { result: { error: 'Either target or page_id is required' } };
      try {
        const loaded = await loadContainer(target, ctx);
        const blocks = removeBlockMutation(loaded.blocks, String(input.block_id));
        await writeContainer(target, blocks, ctx, loaded.raw);
        return {
          result: { ok: true },
          action: containerAction(target, loaded, ctx, `Removed block ${input.block_id} from ${targetLabel(target, loaded)}.`),
        };
      } catch (e) {
        if (e instanceof ContainerError) return { result: { error: e.message } };
        return { result: { error: e instanceof BlockMutationError ? e.message : String(e) } };
      }
    }

    case 'duplicate_block': {
      const target = normaliseTarget(input as { target?: { kind?: string; id?: string }; page_id?: string });
      if (!target) return { result: { error: 'Either target or page_id is required' } };
      try {
        const loaded = await loadContainer(target, ctx);
        const { tree, duplicate_id } = duplicateBlockMutation(loaded.blocks, String(input.block_id));
        await writeContainer(target, tree, ctx, loaded.raw);
        return {
          result: { ok: true, duplicate_id },
          action: containerAction(target, loaded, ctx, `Duplicated block ${input.block_id} on ${targetLabel(target, loaded)}.`),
        };
      } catch (e) {
        if (e instanceof ContainerError) return { result: { error: e.message } };
        return { result: { error: e instanceof BlockMutationError ? e.message : String(e) } };
      }
    }

    case 'set_block_responsive': {
      const target = normaliseTarget(input as { target?: { kind?: string; id?: string }; page_id?: string });
      if (!target) return { result: { error: 'Either target or page_id is required' } };
      try {
        const loaded = await loadContainer(target, ctx);
        // Third route into block.data, and it names the field directly —
        // refuse outright rather than silently dropping the whole call, since
        // a responsive value on a code field is never a legitimate ask.
        const { resolveScriptFields, aiScriptsEnabled, INSTANCE_SCRIPT_GATE_WARNING } =
          await import('./block-script-gate');
        const found = findBlock(loaded.blocks, String(input.block_id));
        const scriptFields = await resolveScriptFields(
          ctx.orgId, ctx.siteId, ctx.versionId, found?.block.type,
        );
        if (scriptFields.includes(String(input.field)) && !aiScriptsEnabled(ctx.site)) {
          return { result: { error: INSTANCE_SCRIPT_GATE_WARNING } };
        }
        const blocks = setBlockResponsiveField(loaded.blocks, {
          block_id: String(input.block_id),
          field: String(input.field),
          value: input.value,
        });
        await writeContainer(target, blocks, ctx, loaded.raw);
        return {
          result: { ok: true },
          action: containerAction(target, loaded, ctx, `Set ${input.field} responsive value on block ${input.block_id} (${targetLabel(target, loaded)}).`),
        };
      } catch (e) {
        if (e instanceof ContainerError) return { result: { error: e.message } };
        return { result: { error: e instanceof BlockMutationError ? e.message : String(e) } };
      }
    }

    case 'set_page_mode': {
      const pageId = String(input.page_id ?? '');
      const to = String(input.to ?? '');
      if (to === 'html') return { result: { error: htmlModeRemovedMessage('switch'), code: HTML_MODE_REMOVED } };
      if (to !== 'blocks') {
        return { result: { error: 'to must be "blocks"' } };
      }
      const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId);
      if (!page) return { result: { error: 'Page not found' } };
      if (page.content_mode === to) {
        return { result: { ok: true, unchanged: true, content_mode: to } };
      }
      if (input.convert) {
        return { result: { error: AUTOMATIC_CONVERSION_REFUSAL } };
      }
      await snapshotRevision({
        orgId: ctx.orgId, siteId: ctx.siteId, versionId: ctx.versionId,
        kind: 'page', resourceIds: [pageId],
        doc: page as unknown as Record<string, unknown>,
        createdBy: 'chat',
        note: `Pre-mode-switch: ${page.content_mode} → ${to}`,
      });
      const update: Partial<Page> = { content_mode: 'blocks', blocks: page.blocks ?? [] };
      await vstore.writePage(ctx.orgId, ctx.siteId, ctx.versionId, pageId, update);
      return {
        result: { ok: true, content_mode: to, converted: false },
        action: {
          type: 'update_page',
          description: `Switched ${page.title} to ${to}-mode.`,
          target: pageId,
          ...chatEditLink(ctx.siteId, 'page', pageId),
          preview_url: absolutePreviewUrl(ctx, await addressed(ctx, page)),
        },
      };
    }


    case 'list_block_types': {
      // Returns core + site block types in one list so the model doesn't
      // need to know about origin to discover what's usable. Site types are
      // read through the version chain, so a branch sees what it inherits.
      const custom = await vstore.blockTypes(ctx.orgId, ctx.siteId, ctx.versionId);
      const merged: BlockType[] = [
        ...CORE_BLOCK_TYPES.filter((b) => b.id !== 'template_content_slot').map((b) => ({ ...b })),
        ...custom,
      ];
      // Trim the JSON payload — schema can be large for content-heavy
      // sites. The model can call read_block_type for the full detail.
      const slim = merged.map((b) => ({
        id: b.id,
        name: b.name,
        label: b.label,
        ...(b.description ? { description: b.description } : {}),
        category: b.category,
        container: b.container,
        slot_count: b.slot_count,
        slot_labels: b.slot_labels,
        icon: b.icon,
        origin: b.origin ?? b.created_by ?? 'core',
        ...(b.composition?.length ? { composed: true } : {}),
        field_count: b.schema?.length ?? 0,
        field_names: b.schema?.map((f) => f.name) ?? [],
      }));
      return { result: slim };
    }

    case 'read_block_type': {
      const id = String(input.id ?? '');
      const fromCore = CORE_BLOCK_TYPES.find((b) => b.id === id);
      if (fromCore) return { result: fromCore };
      const doc = await vstore.blockType(ctx.orgId, ctx.siteId, ctx.versionId, id);
      if (!doc) return { result: { error: `Block type ${id} not found` } };
      return { result: { ...doc, id } };
    }

    case 'create_block_type':
    case 'update_block_type':
    case 'delete_block_type': {
      // Same write path, validator and version chain as the portal and the
      // API; admin permission, as for a person in the portal.
      if (ctx.permission !== 'admin' && !ctx.design) {
        return { result: { error: 'Creating, changing and deleting block types needs design permission on the site (an administrator or builder). Ask one, or build the section from existing blocks.' } };
      }
      const writes = await import('./block-type-write');
      const { SCRIPT_GATE_WARNING, aiScriptsEnabled } = await import('./block-script-gate');
      const id = String(name === 'create_block_type' ? input.name ?? '' : input.id ?? '');
      if (name === 'delete_block_type') {
        const outcome = await writes.deleteSiteBlockType(wcCtx(ctx), id);
        if (!outcome.ok) return { result: outcome.body };
        return {
          result: { ok: true },
          action: { type: 'update_settings', description: `Deleted block type "${id}".`, target: id },
        };
      }
      // The chat writes block type JavaScript only when a site admin has
      // switched on "Allow AI to write block scripts" (block-script-gate.ts).
      const allowScript = aiScriptsEnabled(ctx.site);
      const { script, id: _id, ...rest } = input;
      const definition = allowScript && script !== undefined ? { ...rest, script } : rest;
      const scriptWarnings = !allowScript && script !== undefined && script !== '' ? [SCRIPT_GATE_WARNING] : [];
      const outcome = name === 'create_block_type'
        ? await writes.createSiteBlockType(wcCtx(ctx), definition, { origin: 'ai', allowScript })
        : await writes.updateSiteBlockType(wcCtx(ctx), id, definition, { allowScript, actor: 'agent', actorId: 'chat' });
      if (!outcome.ok) return { result: { ...outcome.body, ...(scriptWarnings.length ? { warnings: scriptWarnings } : {}) } };
      const body = outcome.body as { block_type: BlockType; warnings: unknown[]; impact?: unknown };
      return {
        result: {
          ok: true,
          block_type: body.block_type,
          ...(body.impact ? { impact: body.impact } : {}),
          ...(body.warnings.length || scriptWarnings.length ? { warnings: [...scriptWarnings, ...body.warnings] } : {}),
        },
        action: {
          type: 'update_settings',
          description: `${name === 'create_block_type' ? 'Created' : 'Updated'} block type "${body.block_type.id}".`,
          target: body.block_type.id,
          ...chatEditLink(ctx.siteId, 'block_type', body.block_type.id),
        },
      };
    }

    case 'list_page_templates': {
      const list = await store.listDocs(paths.pageTemplates(ctx.orgId, ctx.siteId, ctx.versionId));
      return { result: list };
    }

    case 'set_page_template': {
      const pageId = String(input.page_id ?? '');
      const templateId = input.template_id as string | null;
      const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId);
      if (!page) return { result: { error: 'Page not found' } };
      await vstore.writePage(ctx.orgId, ctx.siteId, ctx.versionId, pageId, {
        template: templateId ?? undefined,
      });
      return {
        result: { ok: true, template: templateId },
        action: {
          type: 'update_page',
          description: templateId
            ? `Set ${page.title} to template "${templateId}".`
            : `Removed template from ${page.title}.`,
          target: pageId,
          ...chatEditLink(ctx.siteId, 'page', pageId),
          preview_url: absolutePreviewUrl(ctx, await addressed(ctx, page)),
        },
      };
    }

    // ─── Global blocks (header / footer / free) ────────────────────────────
    case 'list_partials': {
      const list = await vstore.partials(ctx.orgId, ctx.siteId, ctx.versionId);
      return {
        result: list.map((p) => ({ id: p.id, name: p.name, kind: p.kind, status: p.status })),
      };
    }

    case 'list_blocks_with_usage': {
      const [list, usage, pages] = await Promise.all([
        vstore.partials(ctx.orgId, ctx.siteId, ctx.versionId),
        getAllBlockUsage(ctx.orgId, ctx.siteId, ctx.versionId),
        vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId),
      ]);
      const totalPages = pages.length;
      return {
        result: list.map((p) => {
          const autoInjected = p.kind === 'header' || p.kind === 'footer';
          const usedOn = autoInjected ? totalPages : usage.get(p.id)?.pages.length ?? 0;
          return {
            id: p.id,
            name: p.name,
            kind: p.kind,
            status: p.status,
            auto_injected: autoInjected,
            used_on_pages: usedOn,
            used_in_templates: autoInjected ? 0 : usage.get(p.id)?.templates.length ?? 0,
            used_in_global_blocks: autoInjected ? 0 : usage.get(p.id)?.global_blocks.length ?? 0,
          };
        }),
      };
    }

    case 'read_partial': {
      const id = String(input.partial_id);
      const doc = await vstore.partial(ctx.orgId, ctx.siteId, ctx.versionId, id);
      if (!doc) return { result: { error: 'Partial not found' } };
      return {
        result: {
          id: doc.id,
          name: doc.name,
          kind: doc.kind,
          status: doc.status,
          html_content: doc.html_content ?? '',
        },
      };
    }

    case 'find_pages_using_block': {
      const partialId = String(input.partial_id ?? '').trim();
      if (!partialId) return { result: { error: 'partial_id required' } };
      // Header/footer are auto-injected on every page — they don't appear as
      // <x-include> in page HTML. Return the full page list so the model can
      // reason about blast radius the same way.
      if (partialId === 'header' || partialId === 'footer') {
        const pages = await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId);
        return {
          result: {
            partial_id: partialId,
            auto_injected: true,
            pages: pages.map((p) => ({ page_id: p.id, title: p.title, slug: p.slug })),
            templates: [],
            global_blocks: [],
          },
        };
      }
      const matches = await getBlockUsage(ctx.orgId, ctx.siteId, ctx.versionId, partialId);
      return {
        result: {
          partial_id: partialId,
          auto_injected: false,
          pages: matches.pages.map((p) => ({ page_id: p.page_id, title: p.title, slug: p.slug })),
          templates: matches.templates.map((t) => ({ template_id: t.template_id, label: t.label })),
          global_blocks: matches.global_blocks.map((b) => ({ partial_id: b.partial_id, name: b.name, kind: b.kind })),
        },
      };
    }

    case 'update_partial': {
      const id = String(input.partial_id);
      // applyContentWrite performs the site-aware sanitizer pass so a custom
      // iframe allowlist is honored and sanitization warnings are preserved.
      const html = String(input.html_content ?? '');
      const existing = await vstore.partial(ctx.orgId, ctx.siteId, ctx.versionId, id);
      const inferKind = (): 'header' | 'footer' | 'free' => {
        if (input.kind === 'header' || input.kind === 'footer' || input.kind === 'free') return input.kind;
        if (id === 'header' || id === 'footer') return id;
        return 'free';
      };
      const fields: Record<string, unknown> = {
        html_content: html,
        // New partials keep the pre-buffer default (published) so a freshly
        // created header/footer renders in previews right away; existing
        // partials keep their status unless the input changes it.
        status: input.status
          ? String(input.status)
          : existing?.status ?? 'published',
      };
      if (!existing) {
        fields.name = input.name ? String(input.name) : id;
        fields.kind = inferKind();
      } else if (input.name) {
        fields.name = String(input.name);
      }
      await applyContentWrite(wcCtx(ctx), { kind: 'partial', id }, fields, { updatedBy: 'chat-ai' });
      return {
        result: { ok: true, partial_id: id, kind: existing?.kind ?? inferKind(), draft: true },
        action: {
          type: 'update_partial',
          description: existing
            ? `Updated the ${existing.kind ?? id} (unsaved draft).`
            : `Created the ${id} block (draft content — save to apply).`,
          ...chatEditLink(ctx.siteId, 'partial', id),
        },
      };
    }

    // ─── Menus ─────────────────────────────────────────────────────────────
    case 'list_menus': {
      const menus = await vstore.menus(ctx.orgId, ctx.siteId, ctx.versionId);
      return { result: { menus } };
    }

    case 'read_menu': {
      const menu = await vstore.menu(ctx.orgId, ctx.siteId, ctx.versionId, String(input.menu_id ?? ''));
      return { result: menu ? { menu } : { error: 'Menu not found' } };
    }

    case 'update_menu':
    case 'add_menu_item': {
      const menuId = String(input.menu_id ?? '').trim();
      if (!menuId) return { result: { error: 'menu_id required' } };
      try {
        const existing = await vstore.menu(ctx.orgId, ctx.siteId, ctx.versionId, menuId);
        let saved: Menu;
        let itemId: string | undefined;
        if (name === 'add_menu_item') {
          if (!existing) return { result: { error: `No menu ${menuId}. list_menus shows the menus; update_menu creates one.` } };
          const added = appendMenuItem(existing.items, input.item, input.parent_item_id ? String(input.parent_item_id) : undefined);
          if ('error' in added) return { result: { error: added.error } };
          itemId = added.id;
          saved = await replaceMenu(wcCtx(ctx), menuId, {
            name: existing.name, items: added.items,
            ...(existing.locations ? { locations: existing.locations } : {}),
            ...(existing.auto_add_pages ? { auto_add_pages: true } : {}),
          }, { updatedBy: 'chat-ai', expectedUpdatedAt: existing.updated_at ?? '' });
        } else {
          const body = {
            name: input.name, items: input.items,
            ...(input.locations !== undefined ? { locations: input.locations } : {}),
            ...(input.auto_add_pages !== undefined ? { auto_add_pages: input.auto_add_pages } : {}),
          };
          if (existing && typeof input.expected_updated_at !== 'string')
            return { result: { error: `The menu ${menuId} exists. read_menu first and pass its updated_at as expected_updated_at.` } };
          const takeLocations = input.take_locations === true;
          saved = existing
            ? await replaceMenu(wcCtx(ctx), menuId, body, { updatedBy: 'chat-ai', expectedUpdatedAt: String(input.expected_updated_at), takeLocations })
            : await createMenu(wcCtx(ctx), { ...body, id: menuId }, { takeLocations, updatedBy: 'chat-ai' });
        }
        return {
          result: { ok: true, menu: saved, ...(itemId ? { item_id: itemId } : {}) },
          action: {
            type: 'update_menu',
            description: name === 'add_menu_item' ? `Added an item to the menu ${saved.name}.` : existing ? `Updated the menu ${saved.name}.` : `Created the menu ${saved.name}.`,
            target: menuId,
            ...chatEditLink(ctx.siteId, 'menu', menuId),
          },
        };
      } catch (error) {
        if (error instanceof MenuSaveError) return { result: { error: error.message, ...(error.errors ? { errors: error.errors } : {}) } };
        throw error;
      }
    }

    // ─── Site fields ───────────────────────────────────────────────────────
    case 'read_site_fields': {
      return { result: siteFieldsResponse(await readSiteFields(wcCtx(ctx)), ctx.permission) };
    }

    case 'update_site_fields': {
      try {
        const expected = input.expected_updated_at;
        const saved = await updateSiteFieldValues(wcCtx(ctx), input.values, {
          permission: ctx.permission, updatedBy: 'chat-ai',
          ...(typeof expected === 'string' ? { expectedUpdatedAt: expected } : {}),
        });
        const changed = input.values && typeof input.values === 'object' ? Object.keys(input.values) : [];
        return {
          result: { ok: true, ...siteFieldsResponse(saved, ctx.permission) },
          action: {
            type: 'update_site_fields',
            description: `Updated the site field${changed.length === 1 ? '' : 's'} ${changed.join(', ')}.`,
            target: 'site_fields',
            ...chatEditLink(ctx.siteId, 'site_fields', ''),
          },
        };
      } catch (error) {
        if (error instanceof SiteFieldsSaveError) return { result: { error: error.message, ...(error.errors ? { errors: error.errors } : {}) } };
        throw error;
      }
    }

    // ─── Live snippets ─────────────────────────────────────────────────────
    case 'read_snippet': {
      const snippetCtx = { orgId: ctx.orgId, siteId: ctx.siteId };
      if (typeof input.snippet_id === 'string' && input.snippet_id) {
        const snippet = await readSnippet(snippetCtx, input.snippet_id);
        return { result: snippet ? { snippet } : { error: `No snippet is called ${input.snippet_id}` } };
      }
      const [snippets, live] = await Promise.all([listSnippets(snippetCtx), snippetLiveInfo(snippetCtx)]);
      return { result: { snippets, live } };
    }

    case 'update_snippet': {
      try {
        const { snippet_id: snippetId, expected_updated_at: expected, ...body } = input as Record<string, unknown>;
        if (typeof snippetId !== 'string' || !snippetId) return { result: { error: 'snippet_id is required' } };
        const saved = await saveSnippet({ orgId: ctx.orgId, siteId: ctx.siteId }, body, {
          mode: 'replace', id: snippetId, permission: ctx.permission, updatedBy: 'chat-ai',
          ...(typeof expected === 'string' ? { expectedUpdatedAt: expected } : {}),
        });
        return {
          result: { ok: true, snippet: saved.snippet, live: saved.live },
          action: {
            type: 'update_snippet',
            description: `${saved.created ? 'Created' : 'Updated'} the snippet ${saved.snippet.name}${saved.live.published ? '; it is live within a minute' : ''}.`,
            target: snippetId,
            ...chatEditLink(ctx.siteId, 'snippet', snippetId),
          },
        };
      } catch (error) {
        if (error instanceof SnippetSaveError) return { result: { error: error.message, ...(error.errors ? { errors: error.errors } : {}) } };
        throw error;
      }
    }

    // ─── Design reference ──────────────────────────────────────────────────
    case 'read_design_notes': {
      return { result: { notes: DESIGN_NOTES_STARTER } };
    }

    case 'read_playbook': {
      return { result: { playbook: PLAYBOOK_STARTER } };
    }

    // ─── Site settings ─────────────────────────────────────────────────────
    case 'read_site_settings': {
      const s = await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId);
      return { result: s ?? {} };
    }

    case 'update_site_settings': {
      // Site settings (name, logo, brand colors, fonts, contact) are admin
      // only in the portal and the public API; the chat acts for the person
      // and must not let an editor route around that.
      if (ctx.permission !== 'admin' && !ctx.design) {
        return { result: { error: 'Changing site settings needs admin permission on the site. Ask a site admin to change them in Settings.' } };
      }
      // A builder changes the look (name, logo, icons, colours, fonts), not SEO or contact details.
      if (ctx.permission !== 'admin') {
        const notDesign = Object.keys(input).filter(key => input[key] !== undefined && !DESIGN_SETTINGS_KEYS.has(key));
        if (notDesign.length) return { result: { error: `These settings need admin permission on the site: ${notDesign.join(', ')}. A builder changes the design settings only.` } };
      }
      // Explicit whitelist. Scripts and custom CSS are deliberately NOT
      // updatable from the chat — they're scriptable surfaces and require
      // user action in /app/sites/{id}/settings.
      const SAFE_TOP_LEVEL = new Set(['site_name', 'tagline', 'logo', 'favicon', 'apple_touch_icon', 'default_seo_suffix', 'default_meta_description', 'image_sizes_default']);
      const SAFE_NESTED = new Set(['colors', 'fonts', 'contact', 'social']);

      // Colours and the base font size are checked as in the portal and the public API.
      for (const key of ['colors', 'fonts'] as const) {
        if (input[key] !== undefined && (!input[key] || typeof input[key] !== 'object' || Array.isArray(input[key]))) return { result: { error: `${key} must be an object` } };
      }
      for (const [key, value] of Object.entries((input.colors ?? {}) as Record<string, unknown>)) {
        if (value === undefined) continue;
        const error = (THEME_COLOR_KEYS as readonly string[]).includes(key) ? themeColorError(key, value)
          : (ON_COLOR_TOKENS as readonly string[]).includes(key) || key === 'surface_hover' ? (value === null || isOnColorValue(value) ? null : `colors.${key} must be a hex colour such as "#ffffff", or null for the automatic choice`)
          : value === null ? null : ownColorError(key, value);
        if (error) return { result: { error } };
      }
      const sizeBase = (input.fonts as Record<string, unknown> | undefined)?.size_base;
      if (sizeBase !== undefined) { const error = fontSizeBaseError(sizeBase); if (error) return { result: { error } }; }

      const existing = ((await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId)) ?? {}) as Record<string, unknown>;
      const media = await resolveMediaFields(ctx, SETTINGS_IMAGE_FIELDS, input, existing);
      if ('issue' in media) return { result: { error: media.issue.message } };
      const update: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(media.value)) {
        if (v === undefined) continue;
        if (SAFE_NESTED.has(k)) {
          const before = (existing[k] as Record<string, unknown> | undefined) ?? {};
          update[k] = { ...before, ...(v as Record<string, unknown>) };
          // null removes an optional colour (on_*, surface_hover, a colour of the site's own) instead of storing null.
          if (k === 'colors') for (const [key, value] of Object.entries(update[k] as Record<string, unknown>)) if (value === null) delete (update[k] as Record<string, unknown>)[key];
        } else if (SAFE_TOP_LEVEL.has(k)) {
          update[k] = v;
        }
        // Anything else (scripts_head, custom_css, cookie_consent, etc.) is
      // silently dropped — these are scriptable surfaces and must require
      // human admin action via the settings UI.
      }
      await vstore.writeSettings(ctx.orgId, ctx.siteId, ctx.versionId, update as Partial<SiteSettings>);
      return {
        result: { ok: true },
        action: { type: 'update_site_settings', description: 'Updated site settings.' },
      };
    }

    // ─── Fonts ─────────────────────────────────────────────────────────────
    case 'search_fonts': {
      const { fontCatalogResponse } = await import('./fonts/font-library');
      const limit = Number(input.limit);
      return { result: await fontCatalogResponse(ctx.orgId, ctx.siteId, {
        query: typeof input.query === 'string' ? input.query : undefined,
        ...(typeof input.category === 'string' ? { category: input.category as 'sans' } : {}),
        variable: input.variable === true, italic: input.italic === true, latin_ext: input.latin_ext === true,
        limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20,
      }) };
    }

    case 'set_site_fonts': {
      if (ctx.permission !== 'admin' && !ctx.design) {
        return { result: { error: 'Changing the site\'s fonts needs design permission on the site (an administrator or builder). Ask one to change them in Settings → Design.' } };
      }
      const patch: Record<string, unknown> = {};
      for (const key of ['heading', 'body', 'mono', 'display', 'accent', 'load'] as const) if (input[key] !== undefined) patch[key] = input[key];
      if (!Object.keys(patch).length) return { result: { error: 'Pass at least one role (heading, body, mono, display, accent) or load.' } };
      const errors = siteFontsErrors(patch);
      if (errors.length) return { result: { error: 'The fonts were not changed.', errors } };
      const existing = ((await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId)) ?? {}) as SiteSettings;
      const fonts: Record<string, unknown> = { ...existing.fonts, ...patch };
      for (const [key, value] of Object.entries(fonts)) if (value === null) delete fonts[key];
      await vstore.writeSettings(ctx.orgId, ctx.siteId, ctx.versionId, { fonts } as Partial<SiteSettings>);
      const { fontSettingsWarnings, listSiteFonts } = await import('./fonts/font-library');
      const warnings = fontSettingsWarnings(fonts as SiteSettings['fonts'], await listSiteFonts(ctx.orgId, ctx.siteId));
      return {
        result: { ok: true, fonts, ...(warnings.length ? { warnings } : {}) },
        action: { type: 'update_site_settings', description: 'Changed the site\'s fonts.' },
      };
    }

    // ─── Content types ───────────────────────────────────────────────────────
    case 'list_content_types': return { result: await listContentTypes(ctx) };
    case 'update_page_fields': {
      const id = String(input.page_id);
      const result = await applyContentWrite(ctx, { kind: 'page', id }, { fields: input.fields }, { updatedBy: 'chat-ai', actor: 'agent' });
      return { result, action: { type: 'update_page', target: id, description: 'Updated page fields (unsaved draft).', ...chatEditLink(ctx.siteId, 'page', id) } };
    }

    // ─── Media ─────────────────────────────────────────────────────────────
    case 'list_media': {
      const items = await mediaSummaries(ctx.orgId, ctx.siteId);
      items.sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
      const limit = typeof input.limit === 'number' ? input.limit : 50;
      return {
        result: items.slice(0, limit).map((m) => ({
          id: m.id,
          filename: m.filename,
          cdn_url: m.cdn_url,
          alt_text: m.alt_text,
          width: m.width,
          height: m.height,
          mime_type: m.mime_type,
        })),
      };
    }

    // ─── Redirects ─────────────────────────────────────────────────────────
    case 'list_redirects': {
      const items = await vstore.redirects(ctx.orgId, ctx.siteId, ctx.versionId);
      return { result: items.map((r) => ({ id: r.id, from_path: r.from_path, to_path: r.to_path, status_code: r.status_code })) };
    }

    case 'create_redirect': {
      const from_path = String(input.from_path);
      const to_path = String(input.to_path);
      const status_code = (input.status_code === 302 ? 302 : 301) as 301 | 302;
      const check = await checkRedirectWrite({
        orgId: ctx.orgId, siteId: ctx.siteId, versionId: ctx.versionId, from_path, to_path,
      });
      if (!check.ok) return { result: { error: check.error } };
      const { id } = check;
      await store.setDoc(`${paths.redirects(ctx.orgId, ctx.siteId, ctx.versionId)}/${id}`, {
        from_path,
        to_path,
        status_code,
        auto_generated: false,
      });
      return {
        result: { ok: true, id },
        action: { type: 'create_redirect', description: `Added redirect ${from_path} → ${to_path}.` },
      };
    }

    // ─── Forms ─────────────────────────────────────────────────────────────
    case 'list_forms': {
      const list = await store.listDocs(paths.forms(ctx.orgId, ctx.siteId));
      return {
        result: list.map((f) => {
          const form = f as { id: string; name?: string; fields?: Array<{ name: string; label: string; type: string }> };
          return {
            id: form.id,
            name: form.name,
            fields: (form.fields ?? []).map((field) => ({ name: field.name, label: field.label, type: field.type })),
          };
        }),
      };
    }

    case 'get_form_embed': {
      const formId = String(input.form_id);
      const { signFormToken, isFormsSigningConfigured } = await import('./forms-signing');
      if (!isFormsSigningConfigured()) {
        return { result: { error: 'FORMS_HMAC_SECRET is not configured; cannot mint a token.' } };
      }
      const { buildFormEmbedDirective } = await import('./forms-admin');
      const form = await store.getDoc<import('@typeroll/shared').Form>(
        `${paths.forms(ctx.orgId, ctx.siteId)}/${formId}`
      );
      if (!form) return { result: { error: 'Form not found' } };

      const apiBase = (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '');
      const token = signFormToken(ctx.orgId, ctx.siteId, formId);
      const submitUrl = `${apiBase}/api/forms/submit`;

      const snippet = buildFormEmbedDirective(formId);
      return {
        result: { token, submit_url: submitUrl, snippet, snippet_kind: 'server_rendered_directive' },
      };
    }

    default:
      return { result: { error: `Unknown tool: ${name}` } };
  }
}

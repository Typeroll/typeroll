// The tools of the portal's built-in assistant: the same definitions the MCP
// server registers, so a conversation in the portal or the mobile app and an
// external agent work a site through one tool surface and one REST API.
//
// The assistant works on the content, structure and design of the one site
// and version its conversation belongs to. Publishing, domains, DNS, access,
// site transfers, email configuration and other organization administration
// stay with a person in the portal or an explicit MCP connection: those
// modules are not part of this catalog at all, so no tool call can reach
// them. The version tools are not in it either. The portal gives the
// assistant three tools of its own for a branch (create_branch, merge_branch,
// use_version in portal/src/lib/chat/assistant-tools.ts), which move the one
// version a conversation works in; deleting and resetting a branch stay with
// a person.

import { z } from 'zod';
import { effectFor, toolAllowed, TOOL_CAPABILITY } from './server.js';
import { compactTools, type CallableTool, type ToolEffect } from './compact-tools.js';
import type { TyperollClient } from './client.js';
import { fail, type ToolDef } from './tools/helpers.js';
import { ownerReviewTools } from './tools/owner-review.js';
import { pageTools } from './tools/pages.js';
import { structuredDataTools } from './tools/structured-data.js';
import { partialTools } from './tools/partials.js';
import { menuTools } from './tools/menus.js';
import { siteFieldTools } from './tools/site-fields.js';
import { snippetTools } from './tools/snippets.js';
import { contentTypeTools } from './tools/content-types.js';
import { pageTemplateTools } from './tools/page-templates.js';
import { mediaTools } from './tools/media.js';
import { redirectTools } from './tools/redirects.js';
import { styleTools } from './tools/styles.js';
import { reusableBlockTools } from './tools/reusable-blocks.js';
import { formTools } from './tools/forms.js';
import { searchTools } from './tools/search.js';
import { bulkTools } from './tools/bulk.js';
import { readinessTools } from './tools/readiness.js';
import { deployTools } from './tools/deploy.js';
import { previewTools } from './tools/preview.js';
import { blockTypeTools } from './tools/block-types.js';
import { pageBlockTools } from './tools/page-blocks.js';
import { workingCopyTools } from './tools/working-copy.js';
import { settingsTools } from './tools/settings.js';
import { handoverTools } from './tools/handover.js';
import { notebookTools, siteRecordTools } from './tools/site-records.js';
import { fontTools } from './tools/fonts.js';
import { siteTools } from './tools/sites.js';
import { appTools } from './tools/apps.js';
import { extensionTools } from './tools/extensions.js';
import { skillTools } from './tools/skills.js';
import { collectionTools } from './tools/collection.js';
import { clipboardTools } from './tools/clipboard.js';
import { taxonomyTools } from './tools/taxonomies.js';
import { domainTools } from './tools/domain.js';

/** Whole modules the assistant works with. */
const MODULES: ToolDef[][] = [
  skillTools, pageTools, structuredDataTools, ownerReviewTools, partialTools, menuTools, siteFieldTools, snippetTools,
  blockTypeTools, pageBlockTools, workingCopyTools, contentTypeTools, taxonomyTools, pageTemplateTools, mediaTools,
  redirectTools, styleTools, reusableBlockTools, collectionTools, clipboardTools, formTools, settingsTools,
  handoverTools, notebookTools, siteRecordTools, fontTools, searchTools, bulkTools, readinessTools, previewTools,
];

/** Single tools of modules that are otherwise left out: reading the site and what a publication would contain, and an enabled app's own admin API (film). */
const ALSO: ReadonlyArray<[ToolDef[], readonly string[]]> = [
  [siteTools, ['get_site', 'get_site_capabilities']],
  [deployTools, ['get_publication_impact', 'get_publication_plan', 'get_deploy_status', 'list_deploys']],
  [appTools, ['list_apps', 'read_app', 'read_app_documentation']],
  [extensionTools, ['call_extension_admin']],
  // What a first publication still needs: the answers of other tools point here.
  [domainTools, ['read_publishing_readiness']],
];

/** Tools of the included modules that publish or remove published files. */
const NEVER: ReadonlySet<string> = new Set(['publish_media_file', 'remove_published_media_copies', 'purge_site_media']);

/** Site-less tools the assistant keeps: the bundled skills and guides. */
const SITE_LESS: ReadonlySet<string> = new Set(skillTools.map(tool => tool.name));

/** Every tool definition the assistant can reach, in a stable order (the prompt cache depends on it). */
export const CHAT_TOOLS: ToolDef[] = [
  ...MODULES.flat(),
  ...ALSO.flatMap(([tools, names]) => tools.filter(tool => names.includes(tool.name))),
].filter(tool => !NEVER.has(tool.name)
  && (!tool.noSite || SITE_LESS.has(tool.name))
  // Publishing and DNS are capabilities of their own; they are not the assistant's.
  && !['publish', 'dns'].includes(TOOL_CAPABILITY[tool.name] ?? ''));

/**
 * Tools offered to the model with their full schema. Everything else in the
 * catalog is found with search_tools and called with call_tool, so the prompt
 * carries the schemas of everyday editing and not of four hundred tools.
 */
export const CHAT_DIRECT_TOOLS: readonly string[] = [
  'read_site_instructions', 'get_site_capabilities',
  'list_pages', 'search_pages', 'read_page', 'create_page', 'update_page',
  'get_page_blocks', 'add_block', 'update_block', 'move_block', 'remove_block', 'duplicate_block', 'set_block_responsive',
  'read_working_copy', 'commit_working_copy', 'discard_working_copy',
  'list_block_types', 'read_block_type', 'list_content_types', 'list_page_templates',
  'list_partials', 'read_partial', 'list_menus', 'read_menu', 'update_menu', 'add_menu_item',
  'read_site_fields', 'update_site_fields', 'read_site_settings', 'list_media', 'read_media', 'update_media',
  'list_skills', 'read_skill',
];

export interface ChatCatalogAccess {
  client: TyperollClient;
  siteId: string;
  permission: ToolEffect;
  design?: boolean;
  capabilities?: readonly string[];
}

export interface ChatTool {
  name: string;
  description: string;
  effect: ToolEffect;
  /** JSON Schema (draft 7) of the arguments. */
  parameters: Record<string, unknown>;
  invoke: CallableTool['invoke'];
}

function jsonSchema(tool: CallableTool): Record<string, unknown> {
  return z.toJSONSchema(z.object(tool.schema).strict(), { target: 'draft-7', io: 'input' }) as Record<string, unknown>;
}

/**
 * The assistant's tools for one person on one site. A tool the person's
 * permission does not cover is left out, and the REST routes behind every
 * call check the same person's access again.
 */
export function chatTools(access: ChatCatalogAccess): ChatTool[] {
  const catalog: CallableTool[] = CHAT_TOOLS
    .map(tool => ({ tool, effect: effectFor(tool.name) }))
    .filter(({ tool, effect }) => toolAllowed(tool.name, effect, access.permission, access.design, access.capabilities))
    .map(({ tool, effect }) => ({
      name: tool.name, description: tool.description, effect, schema: tool.inputSchema ?? {},
      invoke: async (args: Record<string, unknown>) => {
        try { return await tool.handler(args as never, { client: access.client, siteId: tool.noSite ? '' : access.siteId }); }
        catch (error) { return fail(error); }
      },
    }));
  const byName = new Map(catalog.map(tool => [tool.name, tool]));
  const direct = CHAT_DIRECT_TOOLS.flatMap(name => byName.get(name) ?? []);
  const [search, describe, ...callers] = compactTools(catalog);
  // One call tool instead of one per effect: the catalog already holds only what this person may run.
  const call: CallableTool = {
    name: 'call_tool', effect: 'write',
    description: 'Call a tool found with search_tools by its exact name and arguments. Read its schema with describe_tool first. The tools listed with their own schema are called directly instead.',
    schema: { name: z.string().max(100), arguments: z.record(z.string(), z.unknown()).default({}) },
    invoke: async args => {
      const target = byName.get(String(args.name));
      if (!target) return fail(new Error('Unknown tool. Use search_tools.'));
      const caller = callers.find(tool => tool.effect === target.effect)!;
      return caller.invoke(args);
    },
  };
  return [...direct, search!, describe!, call].map(tool => ({
    name: tool.name, description: tool.description, effect: tool.effect, parameters: jsonSchema(tool),
    invoke: async args => {
      // Direct tools get the same strict argument check call_tool gives the rest.
      const parsed = z.object(tool.schema).strict().safeParse(args ?? {});
      if (parsed.success && tool.name === 'describe_tool' && !direct.some(item => item.name === parsed.data.name)) {
        // A model that has just read a schema tends to call the tool by its own name, which it does not have.
        const described = await tool.invoke(parsed.data);
        return described.isError ? described : { ...described, content: [...described.content,
          { type: 'text' as const, text: `Run it with call_tool: { "name": "${String(parsed.data.name)}", "arguments": { … } }. It cannot be called by its own name.` }] };
      }
      return parsed.success ? tool.invoke(parsed.data) : fail(new Error(`Invalid arguments: ${parsed.error.issues.map(issue => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join('; ')}`));
    },
  }));
}

/** The permission a call needs; search_tools and describe_tool only read the catalog. */
export function chatToolEffect(name: string, args?: Record<string, unknown>): ToolEffect {
  if (name === 'search_tools' || name === 'describe_tool') return 'read';
  return effectFor(name === 'call_tool' ? String(args?.name ?? '') : name);
}

/**
 * Whether a call changes the site. A tool's effect is the permission it needs,
 * which is not the same thing: list_apps and read_app need an administrator
 * and change nothing.
 */
export function chatToolWrites(name: string, args?: Record<string, unknown>): boolean {
  const called = name === 'call_tool' ? String(args?.name ?? '') : name;
  return chatToolEffect(name, args) !== 'read' && !/^(list|read|get|search|find|check|lint|preview)_/.test(called);
}

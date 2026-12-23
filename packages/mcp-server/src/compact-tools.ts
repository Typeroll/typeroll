import { z, type ZodRawShape } from 'zod';
import { fail, ok, type ToolResult } from './tools/helpers.js';

export type ToolEffect = 'read' | 'write' | 'admin';
export interface CallableTool {
  name: string;
  description: string;
  schema: ZodRawShape;
  effect: ToolEffect;
  invoke: (args: Record<string, unknown>) => Promise<ToolResult>;
}
export const COMPACT_INSTRUCTIONS = `Typeroll CMS. Use search_tools to find a task's tools, describe_tool to read one exact schema, then call_read_tool, call_write_tool or call_admin_tool. Discover before you write: call read_site_instructions after selecting the Site (agent instructions, editorial constraints, active rules, voice, notebook index), then identify Site/Version, capabilities and enabled app documentation. Record confirmed rules, decisions and sources in the Site notebook (add_notebook_entry), not only in local files. Read only the relevant skill or guide section; do not load the full manual by default. Pages are built with blocks in their content type's template; never ask the editor for a format: send a body as blocks or body_html. Larger changes: create_branch and keep the same version. Working copy, saved content and live output differ: when an editor asks for a change, save it (save: true, or commit_working_copy for block edits; a working_copy_unsaved warning means it is not saved) and tell them what visitors see, from visibility.message in the answer: a record in a list that updates at once is public as soon as it is saved, everything else waits for a publication. Never call something saved but not published without reading it. On a site that was never published, read_publishing_readiness says whether it can be and what is still required; a write does not check it. A page_looks_empty warning means finish the page or delete_page it. Publishing and other external effects require the user's authorization; tool access alone is not approval. After cutover a deploy reaches the live domain: it needs the owner's approval and confirm_live_domains: true.`;

/** Stable discovery surface: no dynamic registration or client list-change support needed. */
export function compactTools(catalog: CallableTool[]): CallableTool[] {
  const byName = new Map(catalog.map(tool => [tool.name, tool]));
  const local = (name: string, description: string, schema: ZodRawShape, invoke: CallableTool['invoke']): CallableTool => ({ name, description, schema, effect: 'read', invoke });
  return [
    local('search_tools', 'Find tools by name or task. Returns brief matches without schemas; use describe_tool next. Empty query lists names in pages.', {
      query: z.string().max(200).default(''), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(12).default(8),
    }, async args => {
      const words = String(args.query).toLowerCase().split(/\s+/).filter(Boolean);
      const matches = catalog.map(tool => ({ tool, score: words.reduce((sum, word) => sum + (tool.name === word ? 10 : tool.name.includes(word) ? 3 : tool.description.toLowerCase().includes(word) ? 1 : 0), 0) }))
        .filter(item => !words.length || item.score > 0).sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
      const offset = Number(args.offset), limit = Number(args.limit);
      return ok({ tools: matches.slice(offset, offset + limit).map(({ tool }) => ({ name: tool.name, effect: tool.effect, description: tool.description.slice(0, 180) })), total: matches.length, next_offset: offset + limit < matches.length ? offset + limit : null });
    }),
    local('describe_tool', 'Read one tool’s complete description, effect and JSON input schema before calling it.', { name: z.string().max(100) }, async args => {
      const tool = byName.get(String(args.name));
      return tool ? ok({ name: tool.name, effect: tool.effect, description: tool.description, inputSchema: z.toJSONSchema(z.object(tool.schema).strict(), { target: 'draft-7', io: 'input' }) }) : fail(new Error('Unknown tool. Use search_tools.'));
    }),
    ...(['read', 'write', 'admin'] as const).map(effect => ({
      name: `call_${effect}_tool`, effect,
      description: effect === 'read' ? 'Call a discovered read-only tool with its exact arguments. Does not accept write/admin tools.' : `Call a discovered ${effect} tool. May ${effect === 'admin' ? 'change app or email configuration, send a test email or activate releases' : 'save, delete, publish or otherwise change state'}. Inspect describe_tool first and follow the user’s authorization.`,
      schema: { name: z.string().max(100), arguments: z.record(z.string(), z.unknown()).default({}) },
      invoke: async (args: Record<string, unknown>) => {
        const tool = byName.get(String(args.name));
        if (!tool || tool.effect !== effect) return fail(new Error(`This endpoint accepts only ${effect} tools. Use describe_tool to check the required effect.`));
        try { return await tool.invoke(z.object(tool.schema).strict().parse(args.arguments)); }
        catch (error) { return fail(error); }
      },
    })),
  ];
}

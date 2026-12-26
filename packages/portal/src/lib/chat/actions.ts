// What the assistant changed, as a line with a link under its answer.
//
// The assistant's tools are the MCP server's, which answer for agents: JSON
// with the changed item somewhere in it. A person wants to know which page or
// menu was touched and to open it. This reads that from a write's arguments
// and answer; a change it cannot place gets a line without a link.

import { chatEditLink, type ChatEditKind } from '../chat-action-links';
import type { ChatActionSummary } from './types';

type Json = Record<string, unknown>;

const record = (value: unknown): Json | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Tools whose changed item is not a page, with the argument that names it. */
const OTHER_ITEMS: ReadonlyArray<[RegExp, ChatEditKind, readonly string[]]> = [
  [/partial/, 'partial', ['partial_id', 'id']],
  [/page_template/, 'template', ['template_id', 'id']],
  [/block_type/, 'block_type', ['id', 'block_type_id']],
  [/menu/, 'menu', ['menu_id', 'id']],
  [/site_field/, 'site_fields', []],
  [/snippet/, 'snippet', ['snippet_id', 'id']],
];

const TARGET_KINDS: Readonly<Record<string, ChatEditKind>> = { page: 'page', partial: 'partial', template: 'template' };

function sentence(tool: string): string {
  const words = tool.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function changedItem(tool: string, args: Json, answer: Json | null): { kind: ChatEditKind; id: string } | null {
  // Block tools address any container: { kind, id }.
  const target = record(args.target);
  const targetKind = TARGET_KINDS[text(target?.kind)];
  if (targetKind && text(target?.id)) return { kind: targetKind, id: text(target!.id) };
  for (const [pattern, kind, keys] of OTHER_ITEMS) {
    if (!pattern.test(tool)) continue;
    const id = keys.map(key => text(args[key])).find(Boolean) ?? '';
    return kind === 'site_fields' || id ? { kind, id } : null;
  }
  const page = text(args.page_id) || text(record(answer?.page)?.id) || (/(^|_)page($|_)/.test(tool) ? text(args.id) || text(answer?.id) : '');
  return page ? { kind: 'page', id: page } : null;
}

/** A removed item has no editor to open. */
const REMOVES_ITEM = /^(delete|remove)_(page|partial|page_template|block_type|menu|snippet|redirect|style|form)s?$/;

export function chatActionFor(siteId: string, tool: string, args: Json, answerText: string): ChatActionSummary | undefined {
  let answer: Json | null = null;
  try { answer = record(JSON.parse(answerText)); } catch { /* an answer that is not JSON still names the change */ }
  const item = changedItem(tool, args, answer);
  const preview = text(answer?.preview_url) || text(record(answer?.page)?.preview_url);
  return {
    type: tool,
    description: sentence(tool),
    ...(item?.id ? { target: item.id } : {}),
    ...(/^https?:\/\//.test(preview) ? { preview_url: preview } : {}),
    ...(item && !REMOVES_ITEM.test(tool) ? chatEditLink(siteId, item.kind, item.id) : {}),
  };
}

// What the assistant changed, as a line with a link under its answer.
//
// The assistant's tools are the MCP server's, which answer for agents: JSON
// with the changed item somewhere in it. A person wants to know which page or
// menu was touched and to open it, and a client that is not the portal (the
// mobile app) needs to know what kind of thing it is to open its own screen
// for it. This reads that from a write's arguments and answer: `item` says
// what was changed, `href` is the portal's editor for it, and `visibility`
// repeats what the write itself said visitors see. A change it cannot place
// gets a line without them.

import { chatEditLink, type ChatEditKind } from '../chat-action-links';
import type { ChatActionItem, ChatActionItemType, ChatActionSummary, ChatActionVisibility } from './types';
import type { VisibilityFacts } from '../visibility';
import { isVisibilityFacts } from '../visibility-language';

type Json = Record<string, unknown>;

const record = (value: unknown): Json | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
/** A value of the answer by its path, e.g. `content_type.id`. */
const at = (answer: Json | null, path: string): string => text(path.split('.').reduce<unknown>((value, key) => record(value)?.[key], answer));

/**
 * Tools whose changed item is not a page: the kind of item, the arguments
 * that name it and, for a tool that creates it, where the answer names it.
 * The first that matches the tool's name decides. A tool that changes a page
 * through another item (insert_block_template, make_block_global) is left to
 * the page rule below.
 */
const OTHER_ITEMS: ReadonlyArray<[RegExp, ChatActionItemType, readonly string[], readonly string[]]> = [
  [/(^|_)branch($|_)/, 'branch', ['version_id'], ['version.id', 'merged']],
  [/partial|free_block/, 'partial', ['partial_id', 'id'], ['partial.id']],
  [/page_template/, 'page_template', ['template_id', 'id'], ['template.id']],
  [/^(save|update|delete)_block_template$/, 'block_template', ['template_id', 'id'], ['block_template.id']],
  [/^(create|update|delete)_block_type$/, 'block_type', ['type_id', 'id', 'block_type_id'], ['block_type.id', 'block_type.name']],
  [/^(create|update|delete)_content_type$/, 'content_type', ['name'], ['content_type.id', 'content_type.name']],
  [/taxonomy/, 'taxonomy', ['taxonomy', 'id'], ['taxonomy.id']],
  [/menu/, 'menu', ['menu_id', 'id'], ['menu.id']],
  [/site_field/, 'site_fields', [], []],
  [/snippet/, 'snippet', ['snippet_id', 'id'], ['snippet.id']],
  [/^(update|delete|replace|finalize)_media$|^generate_image|^upload_media_(from_url|inline)$|^create_upload_url$/, 'media', ['media_id'], ['media_id', 'media.id']],
  [/^(create|update|delete)_redirect$/, 'redirect', ['redirect_id'], ['redirect.id']],
  [/^(create|update|delete)_style$/, 'style', ['style_id', 'id'], ['style.id']],
  [/^(create|update|delete)_form$/, 'form', ['form_id', 'id'], ['form.id']],
  [/^(update_site_settings|set_site_fonts|set_site_handover|upload_font)$/, 'settings', [], []],
];

/** Kinds of item that are one per site: named without an id. */
const SINGLE: ReadonlySet<ChatActionItemType> = new Set(['site_fields', 'settings']);

/** Block tools address any container: { kind, id }. */
const TARGET_KINDS: Readonly<Record<string, ChatActionItemType>> = { page: 'page', partial: 'partial', template: 'page_template' };

/** The portal editor of a kind of item, where it has one. */
const EDITORS: Partial<Record<ChatActionItemType, ChatEditKind>> = {
  page: 'page', partial: 'partial', page_template: 'template', block_type: 'block_type', menu: 'menu', site_fields: 'site_fields', snippet: 'snippet',
};

function sentence(tool: string): string {
  const words = tool.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function changedItem(tool: string, args: Json, answer: Json | null): ChatActionItem | null {
  const target = record(args.target);
  const targetKind = TARGET_KINDS[text(target?.kind)];
  if (targetKind && text(target?.id)) return { type: targetKind, id: text(target!.id) };
  for (const [pattern, type, keys, paths] of OTHER_ITEMS) {
    if (!pattern.test(tool)) continue;
    if (SINGLE.has(type)) return { type };
    const id = keys.map(key => text(args[key])).find(Boolean) ?? paths.map(path => at(answer, path)).find(Boolean) ?? '';
    return id ? { type, id } : null;
  }
  const page = text(args.page_id) || at(answer, 'page.id') || (/(^|_)page($|_)/.test(tool) ? text(args.id) || text(answer?.id) : '');
  return page ? { type: 'page', id: page } : null;
}

/** A removed item has no editor to open. */
const REMOVES_ITEM = /^(delete|remove)_(page|partial|page_template|block_type|menu|snippet|redirect|style|form)s?$/;

/** A conversation is stored whole: an answer that names very many places is kept by its state only. */
const MAX_FACTS_LENGTH = 8000;

/**
 * The write's answer without its sentences, so they can be written again in the reader's language
 * (lib/chat/localize.ts). Only what lib/visibility.ts reads, and only when all of it is there.
 */
function visibilityFacts(visibility: Json): VisibilityFacts | null {
  if (!isVisibilityFacts(visibility)) return null;
  const { state, visible_since, shown_in, waits_for_publication, earlier_version_visible, live_on_save, unsaved_changes, settled, problem, scheduled, record: item, site } = visibility;
  // As the write gave them: the sentences tell a missing answer from a no.
  const facts: VisibilityFacts = { state, visible_since, shown_in, waits_for_publication, earlier_version_visible, live_on_save, unsaved_changes, settled, problem, scheduled, record: item, site };
  return JSON.stringify(facts).length <= MAX_FACTS_LENGTH ? facts : null;
}

/**
 * What the write said visitors see: its own `visibility` (lib/page-visibility.ts), passed on. Nothing is worked
 * out here; a write that answered without it, or for several pages at once, gives none.
 */
function writeVisibility(answer: Json | null): ChatActionVisibility | null {
  const visibility = record(answer?.visibility);
  const state = text(visibility?.state), message = text(visibility?.message);
  if (!visibility || !state || !message) return null;
  const unsaved = visibility.unsaved_changes === true;
  const waits = Array.isArray(visibility.waits_for_publication) && visibility.waits_for_publication.length > 0;
  const facts = visibilityFacts(visibility);
  return { state, message: message.slice(0, 1000), in_next_publication: waits && !unsaved, unsaved_changes: unsaved, ...(facts ? { facts } : {}) };
}

export interface ChatActionContext {
  /** The branch the call worked in, when it is not the conversation's own version. */
  version?: string;
}

export function chatActionFor(siteId: string, tool: string, args: Json, answerText: string, context: ChatActionContext = {}): ChatActionSummary | undefined {
  let answer: Json | null = null;
  try { answer = record(JSON.parse(answerText)); } catch { /* an answer that is not JSON still names the change */ }
  const item = changedItem(tool, args, answer);
  const preview = text(answer?.preview_url) || at(answer, 'page.preview_url');
  const visibility = writeVisibility(answer);
  const editor = item && !REMOVES_ITEM.test(tool) ? EDITORS[item.type] : undefined;
  return {
    type: tool,
    description: sentence(tool),
    ...(item?.id ? { target: item.id } : {}),
    ...(item ? { item } : {}),
    ...(context.version ? { version: context.version } : {}),
    ...(visibility ? { visibility } : {}),
    ...(/^https?:\/\//.test(preview) ? { preview_url: preview } : {}),
    ...(editor ? chatEditLink(siteId, editor, item!.id ?? '') : {}),
  };
}

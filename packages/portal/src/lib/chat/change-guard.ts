// A second look at how much one message changes directly on the site's main
// version.
//
// A larger or vague change to a published page belongs in a branch
// (prompt.ts). Whether a request is "larger or vague" is a judgement about
// what the person meant, which only the model can make, so the server does
// not refuse anything here. It counts what a message has done to each page
// and, past a few plain thresholds, adds one remark to the tool's answer that
// reminds the model of the rule and of how to undo. The model goes on when
// the person asked for exactly that. Nothing is blocked, and a small change
// never sees a remark.

type Json = Record<string, unknown>;
const record = (value: unknown): Json | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Blocks one message removes from one page before the remark. */
export const REMOVED_BLOCKS_REMARK = 2;
/** Block changes one message makes to one page before the remark. */
export const BLOCK_CHANGES_REMARK = 6;
/** Pages one batch changes before the remark. */
export const BATCH_PAGES_REMARK = 3;

const BLOCK_TOOLS = new Set(['add_block', 'update_block', 'move_block', 'remove_block', 'duplicate_block', 'set_block_responsive', 'insert_block_template', 'insert_from_collection', 'paste_blocks']);

/** What the running message has changed directly, per page. */
export interface TurnChanges {
  /** Pages this message created: building them is not a change to a published page. */
  created: Set<string>;
  blockChanges: Map<string, number>;
  removedBlocks: Map<string, number>;
  /** Remarks already made, so each is made once. */
  remarked: Set<string>;
}

export const newTurnChanges = (): TurnChanges => ({ created: new Set(), blockChanges: new Map(), removedBlocks: new Map(), remarked: new Set() });

function pageOf(args: Json): string {
  const target = record(args.target);
  // A header, footer or template is on every page: a block tool that names one is counted under its own name.
  if (target && text(target.kind) && text(target.kind) !== 'page') return `${text(target.kind)}:${text(target.id)}`;
  return text(target?.id) || text(args.page_id) || (text(args.partial_id) ? `partial:${text(args.partial_id)}` : '');
}

/** Whether the write's own answer says that visitors cannot see this page: then no branch is needed. */
function notPublic(answer: Json | null): boolean {
  const visibility = record(answer?.visibility);
  if (!visibility) return false;
  const status = text(record(visibility.record)?.status);
  const publishedAt = record(visibility.site)?.published_at;
  return (status !== '' && status !== 'published' && status !== 'unlisted') || publishedAt === null;
}

const REMARK = (what: string) => `[Typeroll check, large_direct_change: this message has ${what} directly in the site's main version. If visitors can see this page and the user did not name these changes, stop here: a larger or vague change belongs in a branch (create_branch), and content the user did not ask to remove is not removed without their yes. What is not saved yet is dropped with discard_working_copy; a saved page is brought back with restore_page_revision. If the user asked for exactly this, go on.]`;

/**
 * The remark to add to a write's answer, or null. `changes` is the running
 * message's count and is updated by the call.
 */
export function largeChangeRemark(changes: TurnChanges, tool: string, args: Json, answerText: string): string | null {
  let answer: Json | null = null;
  try { answer = record(JSON.parse(answerText)); } catch { /* an answer that is not JSON says nothing about the page */ }
  if (tool === 'create_page' || tool === 'clone_page') {
    const id = text(record(answer?.page)?.id) || text(answer?.id);
    if (id) changes.created.add(id);
    return null;
  }
  const once = (key: string, what: string): string | null => {
    if (changes.remarked.has(key)) return null;
    changes.remarked.add(key);
    return REMARK(what);
  };
  if (tool === 'batch_update_pages' || tool === 'bulk_replace_text') {
    const pages = tool === 'batch_update_pages' && Array.isArray(args.updates) ? args.updates.length : Infinity;
    if (args.dry_run === true || pages < BATCH_PAGES_REMARK) return null;
    return once('many', tool === 'bulk_replace_text' ? 'replaced text across pages' : `changed ${pages} pages in one call`);
  }
  const page = pageOf(args);
  if (!page || changes.created.has(page) || notPublic(answer)) return null;
  const patch = record(args.patch) ?? record(args.page) ?? args;
  const wholeBody = tool === 'replace_page' || tool === 'replace_partial'
    || ((tool === 'update_page' || tool === 'update_partial') && ['blocks', 'body_html', 'html_content'].some(key => patch[key] !== undefined));
  if (wholeBody) return once(`body:${page}`, `replaced the whole body of "${page}"`);
  if (!BLOCK_TOOLS.has(tool)) return null;
  const total = (changes.blockChanges.get(page) ?? 0) + 1;
  changes.blockChanges.set(page, total);
  if (tool === 'remove_block') {
    const removed = (changes.removedBlocks.get(page) ?? 0) + 1;
    changes.removedBlocks.set(page, removed);
    if (removed >= REMOVED_BLOCKS_REMARK) return once(`removed:${page}`, `removed ${removed} blocks from "${page}"`);
  }
  return total >= BLOCK_CHANGES_REMARK ? once(`blocks:${page}`, `made ${total} block changes to "${page}"`) : null;
}

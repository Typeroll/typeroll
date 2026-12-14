// Site handover tools: the checklist, start page and structure lock that
// prepare a site for the people who edit it (SiteSettings.handover,
// packages/shared/src/site-handover.ts). Both tools use the v1 settings
// route, which validates the object with Core's siteHandoverErrors, checks
// that start_page names a page of the version and allows the write to people
// with design rights (administrators and builders) only.
//
// The route replaces the whole object. set_site_handover reads the current
// one first, so an agent changes only the parts it names; the checklist is a
// list whose order and removals matter and is always replaced whole, as in
// the portal's Handover editor.

import { z } from 'zod';
import type { TyperollClient } from '../client.js';
import { ok, withErrorBoundary, versionParam, type ToolDef } from './helpers.js';

// The same limits as Core's siteHandoverErrors (and its isHandoverPortalPath); the route checks them again.
export const MAX_HANDOVER_ITEMS = 40;
const ITEM_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PORTAL_PATH = /^\/(?![/\\])[^\s]{0,500}$/;

interface ChecklistItem { id: string; label: string; done?: boolean; href?: string }
interface Handover { lock_structure?: boolean; start_page?: string; checklist?: ChecklistItem[]; handed_over_at?: string }

function v(version?: string): Record<string, string | undefined> | undefined {
  return version ? { version } : undefined;
}

const checklistItem = z.object({
  id: z.string().regex(ITEM_ID).describe('Stable item id: lowercase letters, digits, "-" and "_", starting with a letter or digit, at most 64 characters, unique in the list. Keep an item\'s id when you change its label or done flag.'),
  label: z.string().max(200).refine(label => label.trim().length > 0, 'label must not be empty').describe('What the editor should check or do, up to 200 characters.'),
  done: z.boolean().optional().describe('Whether the item is done. Omitted means not done.'),
  href: z.string().regex(PORTAL_PATH, 'href must be a portal path starting with /').optional().describe('A portal path where it is done, starting with a single / (not // or /\\), e.g. /app/sites/<siteId>/media. Not a full URL.'),
}).strict();

const checklist = z.array(checklistItem).max(MAX_HANDOVER_ITEMS).superRefine((items, ctx) => {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: `id "${item.id}" is used twice` });
    seen.add(item.id);
  });
});

function summary(handover: Handover | null | undefined) {
  const items = handover?.checklist ?? [];
  return {
    exists: !!handover,
    handed_over: !!handover?.handed_over_at,
    handed_over_at: handover?.handed_over_at ?? null,
    lock_structure: !!handover?.lock_structure,
    start_page: handover?.start_page ?? null,
    checklist: items,
    progress: { done: items.filter(item => item.done).length, total: items.length },
  };
}

async function currentHandover(client: TyperollClient, siteId: string, version?: string): Promise<Handover | null> {
  const data = await client.get<{ settings?: { handover?: Handover | null } }>(siteId, 'settings', v(version));
  return data?.settings?.handover ?? null;
}

export const handoverTools: ToolDef[] = [
  {
    name: 'get_site_handover',
    description:
      'Read the site\'s handover: the checklist (items with id, label, done and an optional portal href), the start page id, whether the structure lock is on and whether and when the site was handed over (handed_over, handed_over_at), with the checklist progress. ' +
      'exists is false when no handover is set. The structure lock applies while lock_structure is true, whether or not the site is marked as handed over: people without design rights (editors, clients with a shared site) then change text and images but cannot add, remove, move or retype blocks or create or delete pages. ' +
      'Anyone with access to the site may read it; its editors see the same checklist on the site overview. Read it before set_site_handover.',
    inputSchema: { version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(summary(await currentHandover(client, siteId, args.version)))),
  },
  {
    name: 'set_site_handover',
    description:
      'Set the site\'s handover, as the portal\'s Settings → Access & AI → Manage handover does. Needs design rights: a site administrator or builder; editors and viewers are refused. ' +
      'Only the fields you pass change; the others keep their current value. checklist replaces the whole list (at most 40 items, in display order): send every item you want to keep, with its id and done flag. To tick an item off, read get_site_handover and send the list with that item\'s done set to true. ' +
      'start_page is the id of a page of this version (list_pages); null clears it. lock_structure true locks the structure at once for people without design rights (editors, clients with a shared site): they keep editing text and images, but adding, removing, moving or retyping blocks, applying a page template and creating or deleting pages answer 403 structure_locked. Administrators and builders are never locked. ' +
      'action: "save" (default) keeps the handed-over date as it is; "hand_over" also marks the site as handed over now (again, if it already was); "reopen" removes the handed-over mark and keeps the rest; "remove" deletes the whole handover, which also unlocks the structure (pass no other fields). ' +
      'Confirm with the user before you turn on lock_structure, hand the site over or remove the handover: these change what the client can do. Returns the stored handover in the same shape as get_site_handover.',
    inputSchema: {
      action: z.enum(['save', 'hand_over', 'reopen', 'remove']).default('save').describe('save (default), hand_over, reopen or remove. See the tool description.'),
      checklist: checklist.optional().describe('The complete checklist, replacing the stored one. [] clears it.'),
      start_page: z.string().min(1).max(128).nullable().optional().describe('Page id the start view opens first; must be a page of this version. null clears it.'),
      lock_structure: z.boolean().optional().describe('Lock the structure for people without design rights. Confirm with the user before turning it on.'),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const action = (args.action ?? 'save') as 'save' | 'hand_over' | 'reopen' | 'remove';
      const changes = (['checklist', 'start_page', 'lock_structure'] as const).filter(key => args[key] !== undefined);
      if (action === 'remove') {
        if (changes.length) throw new Error(`action "remove" deletes the whole handover; do not pass ${changes.join(', ')}.`);
        await client.patch(siteId, 'settings', { handover: null }, v(args.version));
        return ok(summary(null));
      }
      if (action === 'save' && !changes.length) throw new Error('Nothing to change. Pass checklist, start_page or lock_structure, or action "hand_over", "reopen" or "remove".');
      const current = await currentHandover(client, siteId, args.version) ?? {};
      const next: Handover = { ...current };
      if (args.checklist !== undefined) next.checklist = (args.checklist as ChecklistItem[]).map(item => ({ id: item.id, label: item.label.trim(), ...(item.done !== undefined ? { done: item.done } : {}), ...(item.href ? { href: item.href } : {}) }));
      if (args.start_page !== undefined) next.start_page = args.start_page ?? undefined;
      if (args.lock_structure !== undefined) next.lock_structure = args.lock_structure;
      if (action === 'hand_over') next.handed_over_at = new Date().toISOString();
      if (action === 'reopen') delete next.handed_over_at;
      const handover: Handover = {
        ...(next.lock_structure !== undefined ? { lock_structure: next.lock_structure } : {}),
        ...(next.start_page ? { start_page: next.start_page } : {}),
        ...(next.checklist?.length ? { checklist: next.checklist } : {}),
        ...(next.handed_over_at ? { handed_over_at: next.handed_over_at } : {}),
      };
      await client.patch(siteId, 'settings', { handover }, v(args.version));
      return ok(summary(handover));
    }),
  },
];

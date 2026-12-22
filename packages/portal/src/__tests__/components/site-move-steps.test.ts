// The page of a move with its domain says where it stands in one sentence and marks one current step,
// in every state both kinds of move pass through.
import { describe, expect, it } from 'vitest';
import { moveSteps, moveSummary, type MoveView } from '../../components/SiteMoveSteps';

const view = (state: string | null, next: string, extra: Record<string, any> = {}): MoveView => ({
  next_action: next, next_step: 'API text with accept_activation_gap: true.', decided_by: null, you_decide: true,
  migration: state ? { state, mode: extra.mode ?? 'zone_moves', step: extra.migration_step ?? null, media: extra.media ?? null, error: extra.error ?? null, warnings: [], leftovers: [], source: { website_host: 'example.com' }, copy: { unique: 9, cursor: 3 }, proof: null,
    zone: extra.mode === 'dns_switch' ? null : { name: 'example.com', target_name_servers: ['a', 'b'], plan: null, applied: extra.applied ?? null, registrar: extra.registrar ?? null } } : null,
  transfer: { id: 't', status: extra.status ?? 'executing', direction: extra.direction ?? 'outgoing', digest: '', inventory: {} as never, expires_at: '', cancellable: true, cancel_requested: null,
    source: { site_id: 's', site_name: 'S', organization_id: 'agency' }, target: { organization_name: 'Client', site_id: 's' }, execution: { step: extra.step ?? 'move_domain', notes: [], waiting: null }, cleanup: extra.cleanup ?? null },
}) as MoveView;
const now = (value: MoveView) => { const { steps, now: at } = moveSteps(value); return steps[at] ?? null; };

describe('the steps of a move', () => {
  it.each([
    ['copying', 'wait', {}, 'Copy the live site', 'Copying the live site (3 of 9 files).'],
    ['copying', 'wait', { migration_step: 'media', media: { checked: 150 } }, 'Copy the live site', 'Copying images and files (150 checked).'],
    ['validating', 'wait', { applied: {}, error: { code: 'edge_certificate_pending', message: 'x' } }, 'Prove who serves it', 'The site is served. Its other addresses wait for Cloudflare.'],
    ['ready', 'create_zone', {}, 'Prepare the domain', 'Add example.com to your Cloudflare account. It answers nobody until the domain moves.'],
    ['ready', 'approve', { applied: {} }, 'Approve the move', 'Everything is ready. Approve moving example.com.'],
    ['armed', 'expect_activation', { applied: {}, registrar: { registrar: 'cloudflare' } }, 'Move the domain', 'Move example.com in Cloudflare, then confirm here.'],
    ['armed', 'expect_activation', { applied: {} }, 'Move the domain', 'Change the nameservers of example.com, then confirm here.'],
    ['armed', 'check_activation', { applied: {} }, 'Move the domain', 'example.com is not active in the new account yet. The old hosting still serves the site.'],
    ['validating', 'wait', { applied: {} }, 'Prove who serves it', 'Checking who serves example.com.'],
    ['proven', 'hand_over', { applied: {} }, 'Hand over the site', 'example.com is served by the new account. Hand the site over when you are ready.'],
    ['handing_over', 'wait', { step: 'copy_documents' }, 'Hand over the site', 'The site is being handed over. Visitors notice nothing.'],
    ['ready', 'approve', { mode: 'dns_switch' }, 'Approve the switch', 'The copy is ready. Approve switching example.com to it.'],
    ['proven', 'confirm_inventory', {}, 'Hand over the site', 'The site changed since it was accepted. The receiver confirms what moves now.'],
    ['attention', 'check_activation', { error: { code: 'x', message: 'The new zone is active but not proven. Run check_activation.' } }, 'Prove who serves it', 'The new zone is active but not proven.'],
    [null, 'none', { status: 'completed', direction: 'incoming' }, 'Publish once and clean up', 'The site is yours. Publish it once, so nothing depends on the sender any more.'],
    [null, 'none', { status: 'completed', cleanup: { serving_released: { at: 'x' } } }, null, 'The site and its domain have moved.'],
    [null, 'none', { status: 'cancelled' }, null, 'The transfer ended. The site and its domain stayed where they were.'],
  ])('%s, next %s: %#', (state, next, extra, step, sentence) => {
    const value = view(state, next, extra);
    expect(now(value)).toBe(step);
    expect(moveSummary(value)).toBe(sentence);
    expect(moveSummary(value)).not.toMatch(/_/);
  });
  it('leaves the zone out when only one record is switched', () => {
    expect(moveSteps(view('ready', 'approve', { mode: 'dns_switch' })).steps).toEqual(['Copy the live site', 'Approve the switch', 'Prove who serves it', 'Hand over the site', 'Publish once and clean up']);
  });
});

// GET  /api/v1/organization/site-transfers/{transferId}/domain — where the domain move of a transfer with
//      `move_domain` stands: its state, the one next step, who decides it, the DNS plan, what waits for
//      activation and what was proven. `?hosting_group_id=` before acceptance (receiving side) checks what
//      moving the domain into that Hosting Group needs, without changing anything.
// POST /api/v1/organization/site-transfers/{transferId}/domain — { action, … } runs one step:
//      create_zone, review_dns, apply_dns, confirm_inventory — owners and administrators of the receiver;
//      approve, rollback, hand_over (confirm_live_domains) — an owner of the sender;
//      expect_activation, check_activation, retry — either side.
//
// The rules are in lib/site-transfer/domain-move.ts. A personal connection of an owner or administrator.

import type { APIRoute } from 'astro';
import { apiError, apiResponse } from '../../../../../../lib/api-auth';
import { runTransferDomainAction } from '../../../../../../lib/site-transfer/routes';
import { requireTransferManager } from '../../../../../../lib/site-transfer/api-guard';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireTransferManager(request);
  if (!guard.ok) return guard.response;
  const { ctx, person } = guard.value;
  const query = new URL(request.url).searchParams;
  const outcome = await runTransferDomainAction({ transferId: params.transferId ?? '', orgId: ctx.tokenOrgId, person, via: 'api',
    body: { action: 'check', hosting_group_id: query.get('hosting_group_id') ?? undefined, new_site_id: query.get('new_site_id') ?? undefined, domain_mode: query.get('domain_mode') ?? undefined } });
  const response = apiResponse(ctx, outcome.body, outcome.status);
  response.headers.set('Cache-Control', 'no-store');
  return response;
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireTransferManager(request);
  if (!guard.ok) return guard.response;
  const { ctx, person } = guard.value;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('Invalid JSON body', 400, ctx, { code: 'invalid_body' });
  const outcome = await runTransferDomainAction({ transferId: params.transferId ?? '', orgId: ctx.tokenOrgId, person, via: 'api', body });
  return apiResponse(ctx, outcome.body, outcome.status, body);
};

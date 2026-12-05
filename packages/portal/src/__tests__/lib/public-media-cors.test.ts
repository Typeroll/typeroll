import { expect, it } from 'vitest';
import { ensurePublicMediaCors, PUBLIC_MEDIA_CORS_RULE, PUBLIC_MEDIA_CORS_RULE_ID, type CorsRule } from '../../lib/publishing/public-media-cors';

/** An offline stand-in for the R2 bucket CORS API. */
function bucket(rules: CorsRule[] | null) {
  const state = { policy: rules ? { rules } : null as { rules: CorsRule[] } | null, puts: [] as Array<{ rules: CorsRule[] }> };
  const provider = async (route: string, options: { method?: string; body?: any; missing?: boolean } = {}) => {
    expect(route).toBe('/accounts/acct/r2/buckets/public/cors');
    if (options.method === 'PUT') { state.puts.push(options.body); state.policy = structuredClone(options.body); return {}; }
    if (!state.policy && !options.missing) throw new Error('no CORS policy');
    return state.policy ? structuredClone(state.policy) : null;
  };
  return { state, provider };
}

const live = (site: string): CorsRule => ({ id: `typeroll-live-${site}`, allowed: { origins: [`https://${site}.example`], methods: ['GET', 'HEAD'] }, maxAgeSeconds: 3600 });

it('adds a read-only rule for any origin with range requests to a bucket without a policy', async () => {
  const { state, provider } = bucket(null);
  expect(await ensurePublicMediaCors(provider, 'acct', 'public')).toBe(true);
  expect(state.policy).toEqual({ rules: [{ id: PUBLIC_MEDIA_CORS_RULE_ID, allowed: { origins: ['*'], methods: ['GET', 'HEAD'], headers: ['range'] },
    exposeHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges'], maxAgeSeconds: 86400 }] });
});

it('puts the rule first and keeps every live-file rule unchanged', async () => {
  const { state, provider } = bucket([live('one'), live('two')]);
  await ensurePublicMediaCors(provider, 'acct', 'public');
  expect(state.policy!.rules).toEqual([PUBLIC_MEDIA_CORS_RULE, live('one'), live('two')]);
});

it('writes nothing when the rule is already first, also as Cloudflare spells it back', async () => {
  const echoed: CorsRule = { id: PUBLIC_MEDIA_CORS_RULE_ID, maxAgeSeconds: 86400, exposeHeaders: ['accept-ranges', 'content-length', 'content-range'],
    allowed: { methods: ['HEAD', 'GET'], headers: ['Range'], origins: ['*'] } };
  const { state, provider } = bucket([echoed, live('one')]);
  expect(await ensurePublicMediaCors(provider, 'acct', 'public')).toBe(false);
  expect(state.puts).toEqual([]);
});

it('replaces an outdated or misplaced copy of the rule without duplicating it', async () => {
  const outdated: CorsRule = { id: PUBLIC_MEDIA_CORS_RULE_ID, allowed: { origins: ['*'], methods: ['GET'] } };
  for (const rules of [[outdated, live('one')], [live('one'), PUBLIC_MEDIA_CORS_RULE]]) {
    const { state, provider } = bucket(rules);
    expect(await ensurePublicMediaCors(provider, 'acct', 'public')).toBe(true);
    expect(state.policy!.rules).toEqual([PUBLIC_MEDIA_CORS_RULE, live('one')]);
    expect(await ensurePublicMediaCors(provider, 'acct', 'public')).toBe(false);
  }
});

// The body preview the API write-audit stores: field names and plain values,
// without credential values or email addresses.

import { describe, expect, it } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { previewBody, recordAudit } from '../../lib/api-audit';

describe('previewBody', () => {
  it('keeps field names and plain values', () => {
    expect(previewBody({ name: 'Contact', enabled: true, limit: 5, tags: ['a', 'b'], keyword: 'pricing' }))
      .toBe('{"name":"Contact","enabled":true,"limit":5,"tags":["a","b"],"keyword":"pricing"}');
  });

  it('replaces the values of credential fields at any depth and inside arrays', () => {
    const preview = previewBody({
      name: 'Contact',
      actions: [{ type: 'webhook', url: 'https://hooks.example/in', secret: 'whsec_live_value' }],
      smtp: { host: 'smtp.example', Password: 'hunter2-value', apiKey: 'sk-value-1', api_key: 'sk-value-2' },
      headers: { Authorization: 'Bearer value-3' },
      access_token: { nested: 'value-4' },
      keys: ['value-5'],
    })!;
    expect(preview).not.toMatch(/whsec_live_value|hunter2-value|sk-value|value-3|value-4|value-5/);
    expect(JSON.parse(preview)).toEqual({
      name: 'Contact',
      actions: [{ type: 'webhook', url: 'https://hooks.example/in', secret: '[redacted]' }],
      smtp: { host: 'smtp.example', Password: '[redacted]', apiKey: '[redacted]', api_key: '[redacted]' },
      headers: { Authorization: '[redacted]' },
      access_token: '[redacted]',
      keys: '[redacted]',
    });
  });

  it('replaces email addresses in values, lists and field names', () => {
    const preview = previewBody({ email: 'ada@example.com', to: ['Grace <grace@example.org>'], roles: { 'linus@example.net': 'editor' }, note: 'write to ada@example.com today' })!;
    expect(preview).not.toMatch(/@example/);
    expect(JSON.parse(preview)).toEqual({ email: '[email]', to: ['Grace <[email]>'], roles: { '[email]': 'editor' }, note: 'write to [email] today' });
  });

  it('reads a JSON text body and keeps only the length of other text', () => {
    expect(previewBody('{"secret":"value-1","name":"x"}')).toBe('{"secret":"[redacted]","name":"x"}');
    expect(previewBody('password=value-1&email=ada@example.com')).toBe('[text, 38 characters]');
    expect(previewBody(undefined)).toBeUndefined();
    expect(previewBody(null)).toBeUndefined();
  });

  it('redacts before the stored preview is cut to 200 characters', async () => {
    makeTmpFixtures();
    await resetDatastore();
    const body = { description: 'd'.repeat(150), invite: { email: 'ada@example.com', secret: 'value-at-the-cut' } };
    await recordAudit({ orgId: 'acme', siteId: 'site', keyPrefix: 'abc', method: 'POST', path: '/api/v1/sites/site/forms', status: 201, bodyPreview: previewBody(body) });
    const { getStore } = await import('../../lib/datastore');
    const [entry] = await getStore().listDocs<{ body_preview?: string }>(paths.apiAudit('acme', 'site'));
    expect(entry!.body_preview).toHaveLength(200);
    expect(entry!.body_preview).not.toMatch(/ada@example|value-at/);
    expect(entry!.body_preview).toContain('[email]');
  });
});


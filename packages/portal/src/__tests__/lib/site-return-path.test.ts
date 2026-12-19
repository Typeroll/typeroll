import { expect, it } from 'vitest';
import { siteReturnPath, withReturn } from '../../lib/site-return-path';

it('returns only to pages of the same site', () => {
  const back = (value: unknown) => siteReturnPath('cafe', value, '/app/sites/cafe');
  expect(back('/app/sites/cafe/pages?content_type=news&q=a')).toBe('/app/sites/cafe/pages?content_type=news&q=a');
  expect(back('/app/sites/cafe?tab=1')).toBe('/app/sites/cafe?tab=1');
  for (const other of [null, '', '/app/sites/cafe-two/pages', '/app/sites/cafe/../other/pages', '/app/settings/members', '//evil.example/app/sites/cafe', 'https://evil.example/app/sites/cafe', '/app/sites/cafe\\..\\x']) {
    expect(back(other), String(other)).toBe('/app/sites/cafe');
  }
});

it('carries the page to return to in the address', () => {
  expect(withReturn('/app/sites/cafe/branches/new', '/app/sites/cafe/pages?q=a&b=1')).toBe('/app/sites/cafe/branches/new?return=%2Fapp%2Fsites%2Fcafe%2Fpages%3Fq%3Da%26b%3D1');
});

// One address check for every place that creates an invitation (lib/email-address.ts).
import { describe, expect, it } from 'vitest';
import { isEmailAddress } from '../../lib/email-address';
import { parseInviteOptions, InviteRequestError } from '../../lib/invite';
import { parseSiteInviteInput, SiteMemberError } from '../../lib/site-members';

const VALID = [
  'ada@example.com', 'ada.lovelace@example.co.uk', 'ada+news@example.com', 'ada_l-1@sub.example.org', "o'brien@example.ie",
  'a@b.c', 'anna@exämple.se', 'anna@xn--exmple-cua.se', '用户@例子.测试', 'pelé@münchen.de', 'x@1.example', 'person@e2e.typeroll.local',
];
const INVALID = [
  '', 'a', 'a@', '@b.com', 'a@b', 'a b@example.com', 'a@exa mple.com', 'a@@example.com', 'a@b@example.com',
  'x@invalid_domain..com', 'x@invalid_domain.com', 'x@example..com', 'x@.example.com', 'x@example.com.', 'x@-example.com', 'x@example-.com',
  '.x@example.com', 'x.@example.com', 'x..y@example.com', 'x@127.0.0.1', '<x@example.com>', '"x y"@example.com', 'x@example.com, y@example.com',
  `${'a'.repeat(65)}@example.com`, `a@${'b'.repeat(64)}.com`, `a@${'b.'.repeat(160)}com`,
];

describe('an address an invitation can be sent to', () => {
  it('is accepted with plus-addressing, subdomains and internationalised names', () => {
    for (const address of VALID) expect(isEmailAddress(address), address).toBe(true);
  });

  it('is refused without a deliverable domain, with empty labels or with other characters in the domain', () => {
    for (const address of INVALID) expect(isEmailAddress(address), address).toBe(false);
    for (const value of [null, undefined, 5, {}]) expect(isEmailAddress(value)).toBe(false);
  });
});

describe('creating an invitation', () => {
  it('refuses the same addresses for a Site and for an Organization', () => {
    for (const address of ['a@b', 'x@invalid_domain..com', 'x@example..com']) {
      expect(() => parseSiteInviteInput({ email: address }), address).toThrow(SiteMemberError);
      expect(() => parseInviteOptions({ email: address }), address).toThrow(InviteRequestError);
    }
    expect(() => parseSiteInviteInput({ email: 'a@b' })).toThrow('email must be an email address');
  });

  it('accepts the same addresses for both, trimmed and in lower case', () => {
    for (const address of ['Ada+News@Example.com ', 'anna@exämple.se']) {
      const expected = address.trim().toLowerCase();
      expect(parseSiteInviteInput({ email: address }).email).toBe(expected);
      expect(parseInviteOptions({ email: address }).email).toBe(expected);
    }
    // An Organization's invite link needs no address.
    expect(parseInviteOptions({}).email).toBeNull();
  });
});

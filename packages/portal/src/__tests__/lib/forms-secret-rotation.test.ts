import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { signFormState, signFormToken, verifyFormState, verifyFormToken } from '../../lib/forms-signing';
import { signAnalyticsEventToken, verifyAnalyticsEventToken } from '../../lib/apps/analytics-events';
import { generateInviteToken, verifyInviteToken } from '../../lib/invite';
import { formsVerificationSecrets } from '../../lib/forms-secrets';

const OLD = 'old-forms-secret-0123456789-0123456789';
const NEW = 'new-forms-secret-0123456789-0123456789';
const original = { current: process.env.FORMS_HMAC_SECRET, previous: process.env.FORMS_HMAC_SECRET_PREVIOUS };

function use(current: string | undefined, previous?: string) {
  if (current === undefined) delete process.env.FORMS_HMAC_SECRET; else process.env.FORMS_HMAC_SECRET = current;
  if (previous === undefined) delete process.env.FORMS_HMAC_SECRET_PREVIOUS; else process.env.FORMS_HMAC_SECRET_PREVIOUS = previous;
}

afterEach(() => use(original.current, original.previous));

const kinds = [
  { name: 'form token', sign: () => signFormToken('org', 'site', 'form'), verify: (t: string) => verifyFormToken(t) },
  { name: 'form state', sign: () => signFormState({ orgId: 'org', siteId: 'site', formId: 'form', submissionId: 's1', step: 'one' }), verify: (t: string) => verifyFormState(t) },
  { name: 'analytics event token', sign: () => signAnalyticsEventToken('org', 'site'), verify: (t: string) => verifyAnalyticsEventToken(t) },
  { name: 'invite', sign: () => generateInviteToken('org', 'inv_0123456789abcdef'), verify: (t: string) => verifyInviteToken(t) },
];

describe('FORMS_HMAC_SECRET rotation', () => {
  for (const kind of kinds) {
    it(`keeps a published ${kind.name} valid while the previous secret is set`, () => {
      use(OLD);
      const published = kind.sign();
      expect(kind.verify(published)).not.toBeNull();

      use(NEW);
      expect(kind.verify(published)).toBeNull();

      use(NEW, OLD);
      expect(kind.verify(published)).not.toBeNull();
      const fresh = kind.sign();
      expect(fresh).not.toBe(published);
      use(NEW);
      expect(kind.verify(fresh)).not.toBeNull();
    });
  }

  it('accepts a legacy v1 analytics token signed with the previous secret', () => {
    use(OLD);
    const sig = crypto.createHmac('sha256', OLD).update('analytics-v1.org.site').digest('base64url');
    use(NEW, OLD);
    expect(verifyAnalyticsEventToken(`analytics-v1.org.site.${sig}`)).toEqual({ orgId: 'org', siteId: 'site' });
  });

  it('ignores a previous secret that is too short, equal to the current one or set without a current one', () => {
    use(NEW, 'short');
    expect(formsVerificationSecrets()).toEqual([NEW]);
    use(NEW, NEW);
    expect(formsVerificationSecrets()).toEqual([NEW]);
    use(undefined, OLD);
    expect(formsVerificationSecrets()).toEqual([]);
  });
});

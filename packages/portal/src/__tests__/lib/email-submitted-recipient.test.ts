import { describe, expect, it } from 'vitest';
import { appendsAllValues, hasSubmittedRecipient } from '../../lib/email/submitted-recipient';

describe('submitted email recipients', () => {
  it('detects a {{field}} token in to, cc or bcc', () => {
    expect(hasSubmittedRecipient({ to: '{{email}}' })).toBe(true);
    expect(hasSubmittedRecipient({ to: '{{{email}}}' })).toBe(true);
    expect(hasSubmittedRecipient({ to: 'owner@site.com, {{ contact.email }}' })).toBe(true);
    expect(hasSubmittedRecipient({ to: 'owner@site.com', cc: '{{email}}' })).toBe(true);
    expect(hasSubmittedRecipient({ to: 'owner@site.com', bcc: '{{email}}' })).toBe(true);
  });

  it('treats fixed addresses, reply-to and non-string values as fixed recipients', () => {
    expect(hasSubmittedRecipient({ to: 'owner@site.com', cc: 'sales@site.com' })).toBe(false);
    expect(hasSubmittedRecipient({ to: 'owner@site.com', reply_to: '{{email}}' } as never)).toBe(false);
    expect(hasSubmittedRecipient({ to: '{{ not a token }}' })).toBe(false);
    expect(hasSubmittedRecipient({ to: undefined, cc: 42 })).toBe(false);
  });

  it('appends all values only for include_all with fixed recipients', () => {
    expect(appendsAllValues({ to: 'owner@site.com', include_all: true })).toBe(true);
    expect(appendsAllValues({ to: 'owner@site.com', include_all: false })).toBe(false);
    expect(appendsAllValues({ to: 'owner@site.com' })).toBe(false);
    expect(appendsAllValues({ to: '{{email}}', include_all: true })).toBe(false);
    expect(appendsAllValues({ to: 'owner@site.com', bcc: '{{email}}', include_all: true })).toBe(false);
  });
});

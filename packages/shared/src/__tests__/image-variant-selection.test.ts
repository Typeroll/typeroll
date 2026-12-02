import { describe, expect, it } from 'vitest';
import { efficientImageVariants } from '../image-variant-selection.js';

describe('shared responsive variant selection', () => {
  it.each([NaN, Infinity, 0, -1, 1.5, undefined])('leaves invalid width %s unchanged instead of entering a non-advancing group', width => {
    const values = [{ width: 320, size_bytes: 20, sha256: 'a'.repeat(64) }, { width, size_bytes: 10, sha256: 'b'.repeat(64) }];
    const result = efficientImageVariants(values as never);
    expect(result).toEqual(values);
    expect(result).not.toBe(values);
  });
});

/** One stored id used as a document path segment: 1–128 characters, no
 *  separators, whitespace or control characters, and not a relative path
 *  name. */
export function isIdSegment(value: string): boolean {
  return value.length >= 1 && value.length <= 128 && value !== '.' && value !== '..' && !/[/\\\s\x00-\x1f\x7f]/.test(value);
}

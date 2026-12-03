// `_redirects` is space- and newline-delimited. A stored rule whose path holds
// whitespace or a control character must never become a second rule (for
// example a 200 rewrite of /admin) or an extra field: pagesRedirectsFile and
// the capacity count leave such a rule out. Offline.

import { describe, expect, it } from 'vitest';
import { isPagesRedirectLineSafe, pagesRedirectCapacity, pagesRedirectsFile } from '../pages-redirects';

const rule = (from_path: string, to_path: string, status_code = 301) => ({ from_path, to_path, status_code: status_code as 301 });

describe('pagesRedirectsFile line safety', () => {
  it('cannot be made to emit an extra rule through an embedded newline', () => {
    const text = pagesRedirectsFile([
      rule('/a\n/admin /evil 200', '/b/'),
      rule('/kept/', '/new/'),
    ], { trailing_slash: 'always' });
    const lines = text.split('\n').filter(Boolean);
    expect(lines.some(line => line.startsWith('/admin'))).toBe(false);
    expect(text).not.toContain('/evil');
    expect(lines).toContain('/kept/ /new/ 301');
    for (const line of lines) expect(line.split(' ')).toHaveLength(3);
  });

  it('leaves out rules with whitespace or control characters in either path', () => {
    const unsafe = [
      rule('/a\r\n/b', '/c/'), rule('/a', '/b/\n/x /y 200'), rule('/a b', '/c/'), rule('/a\tb', '/c/'),
      rule('/a\u0000', '/c/'), rule('/a\u007f', '/c/'), rule('/a b', '/c/'), rule('/a', '/c/ 200'),
      rule('/a', '/b/', '200\n/x /y' as unknown as number),
    ];
    for (const candidate of unsafe) expect(isPagesRedirectLineSafe(candidate)).toBe(false);
    expect(pagesRedirectsFile(unsafe)).toBe('');
    expect(pagesRedirectCapacity(unsafe)).toMatchObject({ static: 0, dynamic: 0 });
  });

  it('keeps ordinary rules, including non-ASCII paths and absolute targets', () => {
    const safe = [rule('/åäö/', 'https://example.test/target#part'), rule('/old/*', '/new/:splat', 302)];
    for (const candidate of safe) expect(isPagesRedirectLineSafe(candidate)).toBe(true);
    expect(pagesRedirectsFile(safe, { trailing_slash: 'always' })).toContain('/åäö/ https://example.test/target#part 301');
  });
});

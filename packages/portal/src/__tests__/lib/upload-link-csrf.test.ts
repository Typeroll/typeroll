// An upload link's secret is its authorization: agents PUT the file with curl
// (no Origin) and the link's page, served with `Referrer-Policy: no-referrer`,
// sends `Origin: null`. Only that PUT passes the CSRF layer.
import { describe, expect, it } from 'vitest';
import { enforceCsrf } from '../../lib/csrf';

const link = `https://portal.example.test/upload/${'A'.repeat(16)}.${'b'.repeat(32)}`;
const check = (address: string, method: string, origin?: string) => {
  const url = new URL(address);
  return enforceCsrf({ request: new Request(url, { method, headers: origin ? { origin } : {}, body: 'abc' }), url });
};

describe('upload link and CSRF', () => {
  it('lets the PUT of a file through without an Origin and with Origin: null', () => {
    expect(check(link, 'PUT')).toBeNull();
    expect(check(link, 'PUT', 'null')).toBeNull();
  });

  it('still refuses other methods and other addresses', () => {
    expect(check(link, 'POST')?.status).toBe(403);
    expect(check(link, 'DELETE')?.status).toBe(403);
    expect(check('https://portal.example.test/upload/short.secret', 'PUT')?.status).toBe(403);
    expect(check(`${link}/more`, 'PUT')?.status).toBe(403);
    expect(check('https://portal.example.test/api/v1/sites/s/media/upload-links', 'PUT')?.status).toBe(403);
  });
});

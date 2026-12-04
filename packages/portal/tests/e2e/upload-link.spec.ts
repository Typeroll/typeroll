import { test, expect } from '@playwright/test';

// An upload link takes its file by PUT from curl (no Origin) and from its own
// page (served with no-referrer, so Origin: null). Through the real middleware
// an unknown link must answer 404 from the route, not 403 from the CSRF check.
test('a PUT to an upload link reaches the route without the portal Origin', async ({ request }) => {
  const address = `/upload/${'A'.repeat(16)}.${'b'.repeat(32)}`;
  for (const headers of [{ 'content-type': 'image/png' }, { 'content-type': 'image/png', origin: 'null' }]) {
    const response = await request.put(address, { headers, data: Buffer.from('abc') });
    expect(response.status()).toBe(404);
    expect((await response.json()).code).toBe('upload_link_not_found');
  }
  expect((await request.get(address)).status()).toBe(404);
});

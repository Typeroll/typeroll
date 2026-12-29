import { describe, expect, it } from 'vitest';
import { conclusiveFailures, describeProbeFailures, hostProbePaths, probeRedirectHost, probeWebsiteHost } from '../../lib/publishing/host-probes';

const PUBLICATION = 'a'.repeat(64);
type Answer = (url: URL) => Response;
const network = (answer: Answer) => {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL) => { asked.push(String(input)); return answer(new URL(String(input))); }) as typeof fetch;
  return { asked, fetchImpl };
};
const redirect = (location: string, status = 301) => new Response(null, { status, headers: { location } });
/** A Typeroll publication: http moves to https, every https answer carries the publication header, a 404 included. */
const typeroll: Answer = url => url.protocol === 'http:' ? redirect(`https://${url.host}${url.pathname}`)
  : new Response(null, { status: url.pathname === '/' || url.pathname === '/robots.txt' || url.pathname === '/sitemap.xml' ? 200 : 404, headers: { 'x-typeroll-publication': PUBLICATION } });
/** A Typeroll redirect host: 301 to the same address on the website host over both schemes. */
const redirectHost = (target: string): Answer => url => redirect(`https://${target}${url.pathname}`);

describe('probed addresses', () => {
  it('asks for the home page, sitemap, robots.txt, the old sign-in page and a random address', () => {
    expect(hostProbePaths('abc')).toEqual(['/', '/sitemap.xml', '/robots.txt', '/wp-login.php', '/typeroll-host-check-abc']);
  });
});

describe('website host', () => {
  it('passes when every address over https and http is answered by the publication', async () => {
    const { asked, fetchImpl } = network(typeroll);
    expect(await probeWebsiteHost('example.com', 'abc', fetchImpl)).toEqual([]);
    expect(asked).toHaveLength(10);
    expect(asked).toContain('http://example.com/wp-login.php');
    expect(asked).toContain('https://example.com/typeroll-host-check-abc');
  });

  it('fails on an address another server still answers, although the home page is the publication', async () => {
    const { fetchImpl } = network(url => url.protocol === 'https:' && url.pathname === '/wp-login.php' ? new Response('<form>', { status: 200, headers: { server: 'nginx' } }) : typeroll(url));
    const failures = await probeWebsiteHost('example.com', 'abc', fetchImpl);
    expect(failures).toEqual([{ url: 'https://example.com/wp-login.php', status: 200, location: null, reason: 'not_platform', conclusive: true }]);
    expect(describeProbeFailures(failures)).toBe('https://example.com/wp-login.php answered HTTP 200');
  });

  it('fails when http is answered without moving to https on the same host', async () => {
    const { fetchImpl } = network(url => url.protocol === 'http:' ? new Response('old', { status: 200 }) : typeroll(url));
    const failures = await probeWebsiteHost('example.com', 'abc', fetchImpl);
    expect(failures).toHaveLength(5);
    expect(failures.every(item => item.reason === 'not_https' && item.conclusive)).toBe(true);
  });

  it("accepts the site's own redirects, which answer without the publication header", async () => {
    const { fetchImpl } = network(url => url.protocol === 'https:' && url.pathname === '/wp-login.php' ? redirect('https://example.com/', 301) : typeroll(url));
    expect(await probeWebsiteHost('example.com', 'abc', fetchImpl)).toEqual([]);
  });

  it('treats no response, a server error and a challenge as no evidence', async () => {
    const answers: Answer[] = [() => { throw new TypeError('fetch failed'); }, () => new Response(null, { status: 522 }), () => new Response(null, { status: 403, headers: { 'cf-mitigated': 'challenge' } })];
    for (const answer of answers) {
      const failures = await probeWebsiteHost('example.com', 'abc', network(answer).fetchImpl);
      expect(failures).toHaveLength(10);
      expect(conclusiveFailures(failures)).toEqual([]);
    }
  });
});

describe('redirect host', () => {
  it('passes when every address answers 301 to the same address on the website host', async () => {
    const { asked, fetchImpl } = network(redirectHost('example.com'));
    expect(await probeRedirectHost('www.example.com', 'example.com', 'abc', fetchImpl)).toEqual([]);
    expect(asked).toHaveLength(10);
  });

  it('accepts http moving to https on the redirect host first', async () => {
    const { fetchImpl } = network(url => url.protocol === 'http:' ? redirect(`https://${url.host}${url.pathname}`) : redirectHost('example.com')(url));
    expect(await probeRedirectHost('www.example.com', 'example.com', 'abc', fetchImpl)).toEqual([]);
  });

  it('fails when the earlier server answers some addresses itself', async () => {
    const { fetchImpl } = network(url => ['/robots.txt', '/sitemap.xml'].includes(url.pathname) ? new Response('User-agent: *', { status: 200 }) : redirectHost('example.com')(url));
    const failures = await probeRedirectHost('www.example.com', 'example.com', 'abc', fetchImpl);
    expect(failures.map(item => item.url).sort()).toEqual(['http://www.example.com/robots.txt', 'http://www.example.com/sitemap.xml', 'https://www.example.com/robots.txt', 'https://www.example.com/sitemap.xml']);
    expect(failures.every(item => item.reason === 'not_redirected' && item.conclusive)).toBe(true);
  });

  it('fails on a redirect that drops the path, is temporary or leads to another host', async () => {
    const wrong: Answer[] = [() => redirect('https://example.com/'), url => redirect(`https://example.com${url.pathname}`, 302), url => redirect(`https://other.example${url.pathname}`)];
    for (const answer of wrong) {
      const failures = conclusiveFailures(await probeRedirectHost('www.example.com', 'example.com', 'abc', network(answer).fetchImpl));
      expect(failures.length).toBeGreaterThanOrEqual(4);
      expect(failures[0].location).toBeTruthy();
    }
  });
});

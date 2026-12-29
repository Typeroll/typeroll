import { createSafeFetch } from '../net/safe-fetch';
import { publicationHeader } from './serving-host';

// After a domain switch, and on every later serving check, each host is asked for several addresses
// over https and http. A host that still points at an earlier server can redirect its home page and
// yet answer robots.txt, the sitemap or its sign-in page itself, so one address proves nothing.
//
// A website host answers from the platform when the response carries X-Typeroll-Publication (every
// Typeroll response does, a 404 included) or is the site's own redirect; a redirect host when it
// answers 301 to the same address on the website host. Over http, both first move to https.

/** Addresses an earlier server typically keeps answering itself. A random address is added to them. */
export const HOST_PROBE_PATHS = ['/', '/sitemap.xml', '/robots.txt', '/wp-login.php'] as const;

export interface HostProbeFailure {
  url: string;
  status: number | null;
  location: string | null;
  /**
   * not_redirected: the redirect host answered something else than the 301 to the website host.
   * not_platform: the website host answered without a Typeroll publication.
   * not_https: the address did not move from http to https.
   * no_answer: no response, a server error or a challenge. Not evidence of another server.
   */
  reason: 'not_redirected' | 'not_platform' | 'not_https' | 'no_answer';
  /** False for no_answer: the probe proves nothing and is tried again. */
  conclusive: boolean;
}

/** The public requests of the host checks. One holder, so the test setup can keep every such request off the network. */
export const hostNetwork: { fetch: typeof fetch } = { fetch: createSafeFetch({ label: 'Host check', maxRedirects: 0, timeoutMs: 10_000, maxBytes: 64 * 1024, allowHttp: true }) };

export function hostProbePaths(check: string): string[] {
  return [...HOST_PROBE_PATHS, `/typeroll-host-check-${encodeURIComponent(check)}`];
}

async function ask(url: string, fetchImpl: typeof fetch): Promise<Response | null> {
  try {
    const response = await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'Typeroll-Serving-Check/1.0' } });
    void response.body?.cancel().catch(() => {});
    return response;
  } catch { return null; }
}

const unanswered = (response: Response | null) => !response || response.status >= 500 || response.headers.has('cf-mitigated');
const redirected = (response: Response) => response.status >= 300 && response.status < 400;

function failure(url: string, response: Response | null, reason: HostProbeFailure['reason']): HostProbeFailure {
  return { url, status: response?.status ?? null, location: response?.headers.get('location') ?? null, reason, conclusive: reason !== 'no_answer' };
}

/** Every probed address of a redirect host must answer 301 to the same address on the website host. */
export async function probeRedirectHost(host: string, target: string, check: string, fetchImpl: typeof fetch = hostNetwork.fetch): Promise<HostProbeFailure[]> {
  const probe = async (scheme: 'https' | 'http', path: string): Promise<HostProbeFailure | null> => {
    const url = `${scheme}://${host}${path}`;
    const response = await ask(url, fetchImpl);
    if (unanswered(response)) return failure(url, response, 'no_answer');
    const location = response!.headers.get('location');
    if (response!.status === 301 && location === `https://${target}${path}`) return null;
    // Over http, Cloudflare may first move the address to https on the same host; the https probe covers the rest.
    if (scheme === 'http' && redirected(response!) && location === `https://${host}${path}`) return null;
    return failure(url, response, 'not_redirected');
  };
  const paths = hostProbePaths(check);
  return (await Promise.all((['https', 'http'] as const).flatMap(scheme => paths.map(path => probe(scheme, path))))).filter((item): item is HostProbeFailure => item !== null);
}

/** Every probed address of the website host must be answered by a Typeroll publication, and http must move to https. */
export async function probeWebsiteHost(host: string, check: string, fetchImpl: typeof fetch = hostNetwork.fetch): Promise<HostProbeFailure[]> {
  const probe = async (scheme: 'https' | 'http', path: string): Promise<HostProbeFailure | null> => {
    const url = `${scheme}://${host}${path}`;
    const response = await ask(url, fetchImpl);
    if (unanswered(response)) return failure(url, response, 'no_answer');
    if (scheme === 'http') {
      // A publication answering plain http is still the platform; anything else must move to https on this host.
      if (publicationHeader(response)) return null;
      return redirected(response!) && response!.headers.get('location') === `https://${host}${path}` ? null : failure(url, response, 'not_https');
    }
    // The site's own redirects (its redirect rules, Bulk Redirects) answer without the publication header.
    if (publicationHeader(response) || redirected(response!)) return null;
    return failure(url, response, 'not_platform');
  };
  const paths = hostProbePaths(check);
  return (await Promise.all((['https', 'http'] as const).flatMap(scheme => paths.map(path => probe(scheme, path))))).filter((item): item is HostProbeFailure => item !== null);
}

const answered = (item: HostProbeFailure) => item.status ? `HTTP ${item.status}${item.location ? ` (Location: ${item.location})` : ''}` : 'no response';

/** One sentence listing what the failing addresses answered. */
export function describeProbeFailures(failures: HostProbeFailure[]): string {
  return failures.map(item => `${item.url} answered ${answered(item)}`).join('; ');
}

export const conclusiveFailures = (failures: HostProbeFailure[]) => failures.filter(item => item.conclusive);

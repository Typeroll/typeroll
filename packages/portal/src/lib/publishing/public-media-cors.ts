// Read-only CORS for the organization's public media bucket.
//
// Published media is public, but a page may also read it with fetch() from
// another host: the scroll film downloads its whole video before scrubbing it
// on iOS, and live files are JSON read from the site's pages. Without a CORS
// rule R2 answers such requests without Access-Control-Allow-Origin and
// refuses the preflight of a Range request, so the browser blocks them.
//
// One rule, `typeroll-public-media-read`, lets any origin GET and HEAD the
// bucket without credentials, send `Range` and read the range headers. It
// stays first in the bucket's policy, so it also answers for site origins that
// have their own live-file rule (R2 uses the first rule that matches). Other
// rules are kept as they are. Applied when the media host is set up and before
// a publication's media is verified; it reads the policy first and writes only
// when the rule is missing or different.

export const PUBLIC_MEDIA_CORS_RULE_ID = 'typeroll-public-media-read';

export interface CorsRule { id?: string; allowed?: { origins?: string[]; methods?: string[]; headers?: string[] }; exposeHeaders?: string[]; maxAgeSeconds?: number }

export const PUBLIC_MEDIA_CORS_RULE: CorsRule = {
  id: PUBLIC_MEDIA_CORS_RULE_ID,
  allowed: { origins: ['*'], methods: ['GET', 'HEAD'], headers: ['range'] },
  exposeHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges'],
  maxAgeSeconds: 86400,
};

type Provider = (route: string, options?: { method?: string; body?: unknown; missing?: boolean }) => Promise<any>;

const list = (values: string[] | undefined, lower: boolean) => [...new Set((values ?? []).map((value) => lower ? value.toLowerCase() : value.toUpperCase()))].sort();
const normalized = (rule: CorsRule) => JSON.stringify({
  origins: [...new Set(rule.allowed?.origins ?? [])].sort(), methods: list(rule.allowed?.methods, false), headers: list(rule.allowed?.headers, true),
  expose: list(rule.exposeHeaders, true), max_age: rule.maxAgeSeconds ?? null,
});

/**
 * Makes sure the public bucket's CORS policy starts with the read-only media
 * rule, keeping every other rule. Returns true when it wrote the policy.
 */
export async function ensurePublicMediaCors(provider: Provider, accountId: string, bucket: string): Promise<boolean> {
  const route = `/accounts/${accountId}/r2/buckets/${bucket}/cors`;
  const current = await provider(route, { missing: true });
  const rules: CorsRule[] = Array.isArray(current?.rules) ? current.rules : [];
  if (rules[0]?.id === PUBLIC_MEDIA_CORS_RULE_ID && normalized(rules[0]) === normalized(PUBLIC_MEDIA_CORS_RULE)) return false;
  await provider(route, { method: 'PUT', body: { rules: [PUBLIC_MEDIA_CORS_RULE, ...rules.filter((rule) => rule.id !== PUBLIC_MEDIA_CORS_RULE_ID)] } });
  return true;
}

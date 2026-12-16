// External iframes on a publication, checked once right after it is live.
//
// An iframe can stay empty for reasons nobody sees in the editor: its host is
// not in the site's iframe allowlist (the renderer then drops it), or the page
// it loads refuses to be framed by this website (X-Frame-Options or the CSP
// frame-ancestors directive). A sender that allows only its customers' real
// domains also refuses a temporary address, so testing there says nothing.
// This reads each embedded address once, per publication, and records what it
// found on the job. It never fails, delays or repeats a publication.

import { DEFAULT_IFRAME_ALLOWED_HOSTS, normalizeIframeAllowedHosts, taxonomyFields, termArchiveRedirectPath, TERM_BLOCK_FIELDS } from '@typeroll/shared';
import { createSafeFetch } from '../net/safe-fetch';

export const MAX_EMBED_CHECKS = 20;
const MAX_PAGES_PER_EMBED = 10;

export type EmbedVerdict = 'ok' | 'host_not_allowed' | 'x_frame_options' | 'frame_ancestors' | 'http_status' | 'unreachable' | 'not_checked';

export interface EmbedCheck {
  url: string;
  /** Pages (paths) and shared parts (header, footer …) that contain it, at most 10. */
  pages: string[];
  verdict: EmbedVerdict;
  message: string;
  http_status?: number;
  x_frame_options?: string | null;
  frame_ancestors?: string | null;
}

export interface EmbedCheckReport {
  checked_at: string;
  host: string;
  embeds: EmbedCheck[];
  /** Embedded addresses beyond MAX_EMBED_CHECKS that were not read. */
  omitted: number;
}

interface FoundEmbed { url: string; pages: Set<string> }

const IFRAME = /<iframe\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

/** The iframe addresses of every core/embed block in published pages and shared parts, in order of first use. */
export function collectEmbeds(frozen: { pages?: any[]; partials?: any[]; contentTypes?: any[] }): FoundEmbed[] {
  const found = new Map<string, FoundEmbed>();
  const visit = (blocks: unknown, where: string) => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'core/embed' && typeof block.data?.html === 'string') {
        for (const match of block.data.html.matchAll(IFRAME)) {
          const raw = (match[1] ?? match[2] ?? match[3] ?? '').replace(/&amp;/g, '&').trim();
          let url: URL;
          try { url = new URL(raw.startsWith('//') ? `https:${raw}` : raw); } catch { continue; }
          if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
          const entry = found.get(url.href) ?? { url: url.href, pages: new Set<string>() };
          entry.pages.add(where); found.set(url.href, entry);
        }
      }
      visit(block.children, where);
      for (const value of Object.values(block.data ?? {})) if (Array.isArray(value)) visit(value, where);
    }
  };
  for (const partial of frozen.partials ?? []) if (partial?.status !== 'draft') visit(partial.blocks, partial.kind ?? partial.id ?? 'shared part');
  for (const page of frozen.pages ?? []) if (page?.status === 'published' || page?.status === 'unlisted') visit(page.blocks, typeof page.path === 'string' ? page.path : `/${page.slug ?? ''}`);
  // A taxonomy term's own blocks show on its archive page (render version 37).
  for (const type of frozen.contentTypes ?? []) for (const field of taxonomyFields(type)) for (const term of field.taxonomy.terms)
    for (const key of TERM_BLOCK_FIELDS) visit(term[key], termArchiveRedirectPath(field.taxonomy, term.slug));
  return [...found.values()];
}

/** The frame-ancestors source list of a Content-Security-Policy header, or null without one. */
export function frameAncestors(csp: string | null): string | null {
  if (!csp) return null;
  for (const policy of csp.split(',')) {
    for (const directive of policy.split(';')) {
      const [name, ...sources] = directive.trim().split(/\s+/);
      if (name?.toLowerCase() === 'frame-ancestors') return sources.join(' ');
    }
  }
  return null;
}

/** Whether a frame-ancestors source list lets `host` (served over https) frame the page at `target`. */
export function ancestorsAllow(sources: string, host: string, target: URL): boolean {
  for (const source of sources.split(/\s+/).filter(Boolean).map(value => value.toLowerCase())) {
    if (source === "'none'") return false;
    if (source === '*' || source === 'https:') return true;
    if (source === "'self'") { if (target.hostname === host && target.protocol === 'https:') return true; continue; }
    const match = /^(?:(https?):\/\/)?(\*\.)?([a-z0-9.-]+)(?::(\d+|\*))?(?:\/.*)?$/.exec(source);
    if (!match) continue;
    const [, scheme, wildcard, name] = match;
    if (scheme === 'http') continue;
    if (wildcard ? host.endsWith(`.${name}`) : host === name) return true;
  }
  return false;
}

const embedFetch = createSafeFetch({ label: 'Embedded address', maxRedirects: 3, timeoutMs: 8_000, maxBytes: 2 * 1024 * 1024 });

/** Read one embedded address and decide whether this website host may frame it. */
export async function checkEmbed(url: string, host: string, allowedHosts: string[], fetchImpl: typeof fetch = embedFetch): Promise<Omit<EmbedCheck, 'pages'>> {
  const target = new URL(url);
  const allowed = [...DEFAULT_IFRAME_ALLOWED_HOSTS, ...normalizeIframeAllowedHosts(allowedHosts).hosts];
  if (!allowed.includes(target.hostname)) {
    return { url, verdict: 'host_not_allowed', message: `${target.hostname} is not an allowed iframe host, so the published iframe is empty. Add it under Site settings › Advanced › Additional iframe hosts.` };
  }
  let response: Response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers: { 'User-Agent': 'Typeroll-Publication-Check/1.0', Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(8_000) });
  } catch {
    return { url, verdict: 'unreachable', message: `${target.hostname} did not answer, so the iframe may be empty for visitors too.` };
  }
  try {
    const xfo = response.headers.get('x-frame-options')?.trim() || null;
    const ancestors = frameAncestors(response.headers.get('content-security-policy'));
    const base = { url, http_status: response.status, x_frame_options: xfo, frame_ancestors: ancestors };
    if (response.status >= 400) return { ...base, verdict: 'http_status', message: `${target.hostname} answered ${response.status}, so the iframe shows an error.` };
    // Browsers obey frame-ancestors over X-Frame-Options when both are present.
    if (ancestors !== null) {
      return ancestorsAllow(ancestors, host, target) ? { ...base, verdict: 'ok', message: `${target.hostname} allows ${host} to show it.` }
        : { ...base, verdict: 'frame_ancestors', message: `${target.hostname} lets only these sites show it (frame-ancestors ${ancestors || 'none'}), not ${host}. The iframe stays empty here; if it lists your real domain, test there.` };
    }
    if (xfo && /^(?:deny|sameorigin)$/i.test(xfo) && !(xfo.toLowerCase() === 'sameorigin' && target.hostname === host)) {
      return { ...base, verdict: 'x_frame_options', message: `${target.hostname} refuses to be shown in another site (X-Frame-Options: ${xfo}). The iframe stays empty.` };
    }
    return { ...base, verdict: 'ok', message: `${target.hostname} allows ${host} to show it.` };
  } finally { await response.body?.cancel().catch(() => {}); }
}

/** Check every embedded address of a publication once. Never throws. */
export async function checkPublicationEmbeds(frozen: { pages?: any[]; partials?: any[]; contentTypes?: any[]; settings?: { iframe_allowed_hosts?: unknown } }, host: string,
  options: { fetchImpl?: typeof fetch; now?: () => Date } = {}): Promise<EmbedCheckReport | null> {
  const found = collectEmbeds(frozen);
  if (!found.length) return null;
  const allowedHosts = Array.isArray(frozen.settings?.iframe_allowed_hosts) ? frozen.settings!.iframe_allowed_hosts as string[] : [];
  const embeds: EmbedCheck[] = [];
  for (const entry of found.slice(0, MAX_EMBED_CHECKS)) {
    let result: Omit<EmbedCheck, 'pages'>;
    try { result = await checkEmbed(entry.url, host, allowedHosts, options.fetchImpl); }
    catch { result = { url: entry.url, verdict: 'not_checked', message: 'This address could not be checked.' }; }
    embeds.push({ ...result, pages: [...entry.pages].slice(0, MAX_PAGES_PER_EMBED) });
  }
  return { checked_at: (options.now?.() ?? new Date()).toISOString(), host, embeds, omitted: Math.max(0, found.length - MAX_EMBED_CHECKS) };
}

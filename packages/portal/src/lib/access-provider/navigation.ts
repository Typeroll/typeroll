// A shared top navigation drawn by the external access provider (optional,
// ./contract.ts: `describe().navigation` and `navigation`).
//
// Browsers share no cookies between products, so the person's navigation is
// asked server-side, through the binding, and rendered into the page: the
// provider's pinned script (Subresource Integrity, its origin added to the
// portal's `script-src`) and its custom element with the answer as a JSON
// child and plain fallback links inside, which work before the script has
// drawn and without JavaScript. There is no iframe, cookie or token in the
// browser.
//
// The navigation is decoration: a provider without it, a refusal, a failure,
// a slow answer or anything invalid renders the portal's own navigation and
// nothing else. It never fails or holds up the page.
//
// A successful answer is kept for every isolate, at most a minute from when it
// was asked for, and dropped with the person's access answer
// (./navigation-store.ts), so a new isolate's first page does not ask again.

import { fallBack, logSkipped } from '../runtime/error-log';
import { RequestOwned } from '../runtime/request-owned';
import { isInterfaceLanguage, type InterfaceLanguage, type Site } from '@typeroll/shared';
import { isLoopbackPortal, isLoopbackUrl } from '../local-e2e';
import type { AccessNavigation, AccessNavigationLink, AccessNavigationQuery, AccessNavigationScript, AccessProviderMethods, AccessResult } from './contract';
import { accessDecisions, accessProviderDescription, boundAccessProvider } from './index';
import { chooseCurrentGroup } from './current-group';
import { organizationAccessGroups } from './site-groups';
import {
  NAVIGATION_CACHE_MS, NAVIGATION_FAILURE_MS, _resetNavigationStoreForTests, keepSharedNavigation, localNavigation, localNavigationKey,
  navigationDropMark, navigationDroppedSince, readSharedNavigation, rememberLocalNavigation, type NavigationContext, type SharedNavigationRead,
} from './navigation-store';

export { NAVIGATION_CACHE_MS, NAVIGATION_FAILURE_MS };
/** How long a page waits for an answer before it shows the portal's own navigation. */
export const NAVIGATION_TIMEOUT_MS = 1_500;
const DATA_LIMIT = 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DIGEST_LENGTH: Record<string, number> = { sha256: 44, sha384: 64, sha512: 88 };
const INTEGRITY = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/;
// A valid custom element name (HTML: lower-case, starts with a letter, contains a hyphen), in ASCII.
const ELEMENT = /^[a-z][a-z0-9._]*-[a-z0-9._-]*$/;
const RESERVED_ELEMENTS = new Set(['annotation-xml', 'color-profile', 'font-face', 'font-face-src', 'font-face-uri', 'font-face-format', 'font-face-name', 'missing-glyph']);
const ATTRIBUTE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
// Global attributes that change behaviour, styling or identity rather than give the element data.
const RESERVED_ATTRIBUTES = new Set([
  'accesskey', 'autocapitalize', 'autofocus', 'class', 'contenteditable', 'dir', 'draggable', 'enterkeyhint', 'exportparts', 'hidden',
  'id', 'inert', 'inputmode', 'is', 'itemid', 'itemprop', 'itemref', 'itemscope', 'itemtype', 'nonce', 'part', 'popover', 'slot',
  'spellcheck', 'style', 'tabindex', 'title', 'translate', 'writingsuggestions',
]);
const CONTROL = /[\u0000-\u001f\u007f]/;
const SCRIPT_SCHEME = /^\s*(?:javascript|data|vbscript)\s*:/i;

/** A provider's navigation script, checked: an https URL (http only on loopback while the portal runs there), an SRI value and a custom element name. */
export function checkNavigationScript(value: unknown, options: { loopbackPortal?: boolean } = {}): AccessNavigationScript | null {
  if (!value || typeof value !== 'object') return null;
  const { script_url: scriptUrl, integrity, element } = value as Record<string, unknown>;
  if (typeof scriptUrl !== 'string' || typeof integrity !== 'string' || typeof element !== 'string') return null;
  let url: URL;
  try { url = new URL(scriptUrl); } catch { return null; }
  const loopback = options.loopbackPortal ?? isLoopbackPortal();
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && isLoopbackUrl(url))) return null;
  if (url.username || url.password || url.hash || scriptUrl.length > 2048) return null;
  const digest = INTEGRITY.exec(integrity);
  if (!digest || digest[2]!.length !== DIGEST_LENGTH[digest[1]!]) return null;
  if (element.length > 64 || !ELEMENT.test(element) || RESERVED_ELEMENTS.has(element)) return null;
  return { script_url: url.href, integrity, element };
}

/** The origin a checked script is served from, for `script-src`. */
export function navigationScriptOrigin(script: AccessNavigationScript): string {
  return new URL(script.script_url).origin;
}

function checkLink(value: unknown): AccessNavigationLink | null {
  if (!value || typeof value !== 'object') return null;
  const { label, url } = value as Record<string, unknown>;
  if (typeof label !== 'string' || typeof url !== 'string') return null;
  const text = label.trim();
  if (!text || text.length > 80 || CONTROL.test(text) || url.length > 2048 || CONTROL.test(url)) return null;
  // A path on Core's own origin, never protocol-relative.
  if (/^\/(?![/\\])/.test(url) && !url.includes('\\')) return { label: text, url };
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return { label: text, url: parsed.href };
  } catch {
    return null;
  }
}

/**
 * A navigation answer, checked; null when anything in it is invalid. `language` is the person's interface language
 * when the answer names one of those Core offers, else null: it is never a reason to refuse the answer.
 */
export function checkNavigationAnswer(value: unknown): (AccessNavigation & { json: string; attributes: Record<string, string>; language: InterfaceLanguage | null }) | null {
  if (!value || typeof value !== 'object') return null;
  const { data, attributes, fallback, language } = value as Record<string, unknown>;
  let json: string | undefined;
  try { json = JSON.stringify(data); } catch { return null; }
  if (typeof json !== 'string' || json.length > DATA_LIMIT) return null;
  const checkedAttributes: Record<string, string> = {};
  if (attributes !== undefined && attributes !== null) {
    if (typeof attributes !== 'object' || Array.isArray(attributes)) return null;
    const entries = Object.entries(attributes as Record<string, unknown>);
    if (entries.length > 20) return null;
    for (const [name, attributeValue] of entries) {
      if (name.length > 64 || !ATTRIBUTE.test(name) || name.startsWith('on') || RESERVED_ATTRIBUTES.has(name)) return null;
      if (typeof attributeValue !== 'string' || attributeValue.length > 2048 || CONTROL.test(attributeValue) || SCRIPT_SCHEME.test(attributeValue)) return null;
      checkedAttributes[name] = attributeValue;
    }
  }
  if (!Array.isArray(fallback) || fallback.length > 20) return null;
  const links: AccessNavigationLink[] = [];
  for (const entry of fallback) {
    const link = checkLink(entry);
    if (!link) return null;
    links.push(link);
  }
  return { data, json, attributes: checkedAttributes, fallback: links, language: isInterfaceLanguage(language) ? language : null };
}

/** JSON for a `<script type="application/json">` element: nothing in it can end the element or start markup. */
export function escapeJsonForHtml(json: string): string {
  return json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The navigation's markup: the pinned script, then the element with its attributes, the answer as JSON and the
 * fallback links. `label` names the fallback `<nav>` for assistive technology.
 */
export function renderNavigation(script: AccessNavigationScript, answer: { json: string; attributes: Record<string, string>; fallback: AccessNavigationLink[] }, label: string): string {
  const attributes = Object.entries(answer.attributes).map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join('');
  const links = answer.fallback.map(link => `<a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a>`).join(' · ');
  return `<script src="${escapeHtml(script.script_url)}" integrity="${escapeHtml(script.integrity)}" crossorigin="anonymous" defer></script>`
    + `<${script.element}${attributes}><script type="application/json">${escapeJsonForHtml(answer.json)}</script>`
    + `<nav aria-label="${escapeHtml(label)}">${links}</nav></${script.element}>`;
}

/**
 * The element's markup with `language` as its `lang` (the language the page is shown in, which the element marks
 * as the current one). Set when the page is rendered, never kept with the answer: a kept answer serves the person
 * in whichever language they read the next page. A `lang` the provider sent gives way.
 */
export function withNavigationLanguage(html: string, element: string, language: InterfaceLanguage): string {
  const start = html.indexOf(`<${element}`);
  const end = start < 0 ? -1 : html.indexOf('>', start);
  // Attribute values are escaped (renderNavigation), so the first `>` ends the opening tag.
  if (end < 0 || !/[\s>]/.test(html[start + element.length + 1] ?? '')) return html;
  const tag = html.slice(start, end).replace(/ lang="[^"]*"/g, '');
  return `${html.slice(0, start)}${tag} lang="${language}"${html.slice(end)}`;
}

/** A drawn navigation: its markup and the interface language the answer named for the person, or null. */
interface DrawnNavigation { html: string; language: InterfaceLanguage | null }
const drawn = (html: string, language: unknown): DrawnNavigation => ({ html, language: isInterfaceLanguage(language) ? language : null });

/**
 * Questions being asked, each joined only by the request that started it (../runtime/request-owned.ts), with the
 * drop mark it was started at: a drop since then leaves it unjoined.
 */
const pending = new RequestOwned<string, { inflight: Promise<DrawnNavigation | null>; mark: number }>();

/** Tests: forget every kept answer, in this isolate and shared. */
export function _resetNavigationForTests(): void {
  _resetNavigationStoreForTests();
  pending.clear();
}

/**
 * The bound provider's checked navigation script and name, or null (none bound, no navigation, or invalid).
 * `ownsLanguage`: the provider's account owns the person's interface language (`describe().language`);
 * `languageChoice`: its element also offers the choice.
 */
export async function navigationScript(): Promise<{ script: AccessNavigationScript; name: string; ownsLanguage: boolean; languageChoice: boolean } | null> {
  if (!boundAccessProvider()) return null;
  try {
    const description = await accessProviderDescription();
    const script = checkNavigationScript(description?.navigation);
    const language = description?.language && typeof description.language === 'object' ? description.language : null;
    return script ? {
      script, name: typeof description?.name === 'string' && description.name.trim() ? description.name.trim().slice(0, 80) : 'Navigation',
      ownsLanguage: !!language, languageChoice: language?.choice_in_navigation === true,
    } : null;
  } catch (error) {
    logSkipped('navigation/navigationScript/accessProviderDescription', error);
    return null;
  }
}

/** A page of the portal, as the navigation needs it. */
export interface NavigationPage {
  orgId?: string | null;
  site?: Pick<Site, 'access_group'> | null;
  /**
   * Without a Site: the group the person chose last (null: none chosen), so the answer names the group they
   * stand in. Left out, a page without a Site names no group.
   */
  preferredGroup?: string | null;
}

/**
 * The Organization and group of a page: the open Site's Organization and group (its `access_group`, else the
 * default group the person's access answer names), or the person's current Organization with the group they
 * stand in there.
 */
export async function navigationContext(userId: string, page: NavigationPage): Promise<Omit<AccessNavigationQuery, 'user_id'>> {
  const organizationId = page.orgId && ID.test(page.orgId) ? page.orgId : undefined;
  if (!organizationId) return {};
  if (!page.site) {
    if (page.preferredGroup === undefined) return { organization_id: organizationId };
    // Without a Site: the group the person stands in, read against their groups (./current-group.ts).
    const groups = (await organizationAccessGroups(userId, organizationId).catch(fallBack('navigation/navigationContext/groups', null)))?.groups ?? [];
    const current = chooseCurrentGroup(groups, { preferred: page.preferredGroup });
    return { organization_id: organizationId, ...(current?.id && ID.test(current.id) ? { group_id: current.id } : {}) };
  }
  const own = typeof page.site.access_group === 'string' && ID.test(page.site.access_group) ? page.site.access_group : null;
  const group = own ?? await accessDecisions().defaultGroup?.(userId, organizationId).catch(fallBack('navigation/navigationContext/defaultGroup', null)) ?? null;
  return { organization_id: organizationId, ...(group && ID.test(group) ? { group_id: group } : {}) };
}

/**
 * The shared navigation's markup for a person on a page, or null for the portal's own navigation. Never throws
 * and never waits longer than NAVIGATION_TIMEOUT_MS; answers are kept NAVIGATION_CACHE_MS from when they were
 * asked for, for every isolate, and failures NAVIGATION_FAILURE_MS in this isolate.
 */
export async function sharedNavigation(query: AccessNavigationQuery, options: { now?: () => number; timeoutMs?: number } = {}): Promise<string | null> {
  return (await sharedNavigationAnswer(query, options))?.html ?? null;
}

/** As sharedNavigation, with what the page needs besides the markup (PageNavigation). */
async function sharedNavigationAnswer(query: AccessNavigationQuery, options: { now?: () => number; timeoutMs?: number } = {}): Promise<PageNavigation | null> {
  const now = options.now ?? Date.now;
  try {
    const service = boundAccessProvider();
    if (!service || typeof service.navigation !== 'function' || !ID.test(query.user_id)) return null;
    const described = await navigationScript();
    if (!described) return null;
    const context: NavigationContext = { organization_id: query.organization_id ?? null, group_id: query.group_id ?? null, script_url: described.script.script_url };
    const key = localNavigationKey(query.user_id, context);
    const page = (answer: DrawnNavigation | null): PageNavigation | null => answer && {
      html: answer.html, element: described.script.element,
      // Only a provider that owns the language is followed (contract.ts).
      language: described.ownsLanguage ? answer.language : null, languageChoice: described.ownsLanguage && described.languageChoice,
    };
    const hit = localNavigation(key, now());
    if (hit) return page(hit.html === null ? null : drawn(hit.html, hit.language));
    // A question started before the person's navigation was dropped here (sign-out, forget) is not joined: its answer
    // may predate the drop, so this page asks again.
    const joined = pending.get(key);
    let inflight = joined && !navigationDroppedSince(query.user_id, joined.mark) ? joined.inflight : undefined;
    if (!inflight) {
      const mark = navigationDropMark();
      let remove = (): void => undefined;
      inflight = Promise.resolve().then(() => readOrAsk(service, query, described, context, key, now, mark)).finally(() => remove());
      remove = pending.set(key, { inflight, mark });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), options.timeoutMs ?? NAVIGATION_TIMEOUT_MS); });
    try {
      return page(await Promise.race([inflight, timeout]));
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    logSkipped('navigation/sharedNavigation/boundAccessProvider', error);
    return null;
  }
}

/**
 * The navigation kept for every isolate, or the provider's answer (then kept). Kept here and for every isolate only
 * where nothing dropped it since it was asked for; an answer that cannot be kept still answers this page.
 */
async function readOrAsk(service: AccessProviderMethods, query: AccessNavigationQuery, described: { script: AccessNavigationScript; name: string },
  context: NavigationContext, key: string, now: () => number, mark: number): Promise<DrawnNavigation | null> {
  const userId = query.user_id;
  let shared: SharedNavigationRead | null = null;
  try {
    shared = await readSharedNavigation(userId, context, now());
  } catch (error) {
    // Only a missed shortcut: ask the provider, and keep its answer in this isolate only.
    console.warn(JSON.stringify({ event: 'navigation_answer_unreadable', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
  if (shared?.answer) {
    // Checked again, like an answer from the provider: the store holds the answer, never markup.
    const checked = checkNavigationAnswer(shared.answer.value);
    if (checked) {
      const html = renderNavigation(described.script, checked, described.name);
      if (!navigationDroppedSince(userId, mark)) rememberLocalNavigation(key, html, shared.answer.expires, checked.language);
      return drawn(html, checked.language);
    }
  }
  const askedAt = now();
  const answer = await ask(service, query);
  if (navigationDroppedSince(userId, mark)) return answer ? drawn(renderNavigation(described.script, answer, described.name), answer.language) : null;
  if (!answer) {
    rememberLocalNavigation(key, null, now() + NAVIGATION_FAILURE_MS);
    return null;
  }
  const html = renderNavigation(described.script, answer, described.name);
  const result = drawn(html, answer.language);
  const expires = askedAt + NAVIGATION_CACHE_MS;
  if (expires <= now()) return result;
  if (!shared) {
    rememberLocalNavigation(key, html, expires, answer.language);
    return result;
  }
  let kept = false;
  try {
    kept = await keepSharedNavigation(userId, context, { data: answer.data, attributes: answer.attributes, fallback: answer.fallback, ...(answer.language ? { language: answer.language } : {}) }, expires, shared.doc, now());
  } catch (error) {
    console.warn(JSON.stringify({ event: 'navigation_answer_not_kept', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
  if (kept && !navigationDroppedSince(userId, mark)) rememberLocalNavigation(key, html, expires, answer.language);
  return result;
}

/** The provider's checked answer, or null for a refusal, a failure or anything invalid (logged). */
async function ask(service: AccessProviderMethods, query: AccessNavigationQuery): Promise<ReturnType<typeof checkNavigationAnswer>> {
  let result: AccessResult<AccessNavigation>;
  try {
    result = await service.navigation!({
      user_id: query.user_id,
      ...(query.organization_id ? { organization_id: query.organization_id } : {}),
      ...(query.group_id ? { group_id: query.group_id } : {}),
    });
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_provider_navigation_unreachable', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    return null;
  }
  if (result?.ok !== true) {
    console.error(JSON.stringify({ event: 'access_provider_navigation_refused', code: result?.ok === false ? String(result.error?.code).slice(0, 80) : 'invalid_response' }));
    return null;
  }
  const answer = checkNavigationAnswer(result.value);
  if (!answer) {
    console.error(JSON.stringify({ event: 'access_provider_navigation_invalid' }));
    return null;
  }
  return answer;
}

/** The shared navigation as a page of the portal draws it. */
export interface PageNavigation {
  /** The markup, without the page's language: navigationMarkup adds it. */
  html: string;
  /** The custom element the script defines; it dispatches `<element>-language` when the person chooses a language in it. */
  element: string;
  /**
   * The person's interface language at a provider that owns it, as of this answer; null when the provider does
   * not own the language or the answer names none (the page then changes nothing).
   */
  language: InterfaceLanguage | null;
  /** The element offers the language choice itself: the portal's own selector is then a duplicate on this page. */
  languageChoice: boolean;
}

/** A page's navigation markup, with the language the page is shown in as the element's `lang`. */
export function navigationMarkup(navigation: PageNavigation, language: InterfaceLanguage): string {
  return withNavigationLanguage(navigation.html, navigation.element, language);
}

/** The shared navigation for a page of the portal's app layout, or null; never throws. */
export async function pageNavigation(userId: string, page: NavigationPage): Promise<PageNavigation | null> {
  if (!boundAccessProvider()) return null;
  try {
    return await sharedNavigationAnswer({ user_id: userId, ...await navigationContext(userId, page) });
  } catch (error) {
    logSkipped('navigation/pageNavigation/sharedNavigation', error);
    return null;
  }
}

/** A Content-Security-Policy value with `origin` added to its `script-src` (and `script-src-elem`, when present). */
export function withScriptSource(policy: string, origin: string): string {
  return policy.split(',').map(single => single.split(';').map(part => {
    const directive = part.trim();
    const name = directive.split(/\s+/)[0]?.toLowerCase();
    if (name !== 'script-src' && name !== 'script-src-elem') return part;
    if (directive.split(/\s+/).includes(origin)) return part;
    return `${part.replace(/\s+$/, '')} ${origin}`;
  }).join(';')).join(',');
}

/**
 * Let a signed-in portal page load the provider's navigation script: its origin joins the page's `script-src`
 * while the provider describes a valid navigation. Other responses are returned unchanged.
 */
export async function allowNavigationScript(pathname: string, response: Response): Promise<Response> {
  if (!pathname.startsWith('/app') || !boundAccessProvider()) return response;
  const policy = response.headers.get('content-security-policy');
  if (!policy || !/^\s*text\/html\b/i.test(response.headers.get('content-type') ?? '')) return response;
  const described = await navigationScript();
  if (!described) return response;
  const next = withScriptSource(policy, navigationScriptOrigin(described.script));
  if (next === policy) return response;
  try {
    response.headers.set('Content-Security-Policy', next);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    copy.headers.set('Content-Security-Policy', next);
    return copy;
  }
}

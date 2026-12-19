import type { Media } from '@typeroll/shared';
import { MEDIA_KINDS, mediaKind, type MediaKind } from '../media/media-search';
import { openMediaPicker, type MediaPickerOptions } from '../media/media-picker-dialog';
import { confirmInPage, LEAVE_WITHOUT_SAVING } from '../confirm-dialog';
export interface AdminDescriptor {
  issuer: string; org_id: string; site_id: string; installation_id: string;
  version: string; permission: string;
  /** Present only when the session was asked for one bound app request. */
  token?: string; expires_at?: number;
  native: { sdk_version: 1; script_url: string; script_sha256: string; api_base_url: string };
}

/**
 * What the portal binds a `portal_admin` proof to: the uppercase method, the
 * app path relative to the approved API base (the portal resolves it to the
 * path plus query the app receives), and the hex SHA-256 of the exact body bytes.
 */
export interface AppRequestBinding { method: string; path: string; body_sha256: string }

export interface PortalAppSdk {
  version: 1;
  context: Readonly<Omit<AdminDescriptor, 'token' | 'expires_at' | 'native'> & { site_version: string }>;
  signal: AbortSignal;
  request(path: string, options?: { method?: string; body?: unknown }): Promise<unknown>;
  configuration: { read(): Promise<Record<string, unknown>>; save(config: Record<string, unknown>): Promise<void> };
  navigate(path: string): void;
  notify(message: string, kind?: 'success' | 'error'): void;
  setDirty(dirty: boolean): void;
  /** The site's media library, in the same picker the editors use. */
  media: { pick(options?: AppMediaPickOptions): Promise<AppMediaFile[] | null> };
}

/** What an app asks the media picker for. */
export interface AppMediaPickOptions {
  /** Kinds to offer: image, video, pdf, audio, other. Every kind when omitted. */
  kinds?: MediaKind[];
  multiple?: boolean;
  title?: string;
  confirmLabel?: string;
  /** Files already chosen, by id or library address. */
  selected?: string[];
  /** A short label on some files' tiles, by media id. */
  marks?: Record<string, string>;
  /** Offer uploading from this device, with a name and alt text. On unless false. */
  upload?: boolean;
  /** Offer editing, making variants of and deleting files. On unless false. */
  manage?: boolean;
}

/** A chosen file as an app receives it: what it may show or store, nothing internal. */
export interface AppMediaFile {
  id: string;
  /** The media library address that content and block fields use. */
  url: string;
  filename: string; title: string | null; alt_text: string | null; caption: string | null;
  mime_type: string | null; kind: MediaKind;
  width: number | null; height: number | null; size_bytes: number | null; created_at: string | null;
}

const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;

/** The picker options an app asked for, checked: an app's admin module is not portal code. */
export function appPickOptions(raw: unknown): Omit<MediaPickerOptions, 'siteId' | 'signal'> {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const kinds = Array.isArray(value.kinds) ? value.kinds.filter((kind): kind is MediaKind => MEDIA_KINDS.includes(kind as MediaKind)) : [];
  const selected = Array.isArray(value.selected) ? value.selected.filter((id): id is string => typeof id === 'string' && id.length <= 2048).slice(0, 200) : [];
  const marks: Record<string, string> = {};
  if (value.marks && typeof value.marks === 'object' && !Array.isArray(value.marks))
    for (const [id, label] of Object.entries(value.marks as Record<string, unknown>).slice(0, 500)) { const mark = text(label, 24); if (mark && id.length <= 200) marks[id] = mark; }
  return {
    ...(kinds.length ? { kinds } : {}), multiple: value.multiple === true, title: text(value.title, 120), confirmLabel: text(value.confirmLabel, 40), selected, marks,
    upload: value.upload !== false, manage: value.manage !== false,
  };
}

export function appMediaFile(item: Media): AppMediaFile {
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
  return {
    id: item.id, url: item.cdn_url, filename: item.filename, title: item.title ?? null, alt_text: item.alt_text ?? null, caption: item.caption ?? null,
    mime_type: item.mime_type ?? null, kind: mediaKind(item), width: number(item.width), height: number(item.height), size_bytes: number(item.size_bytes),
    created_at: item.created_at ?? null,
  };
}

export function appApiUrl(base: string, path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw Error('Invalid app API path');
  const root = new URL(base.endsWith('/') ? base : base + '/');
  const url = new URL(path.slice(1), root);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname) || url.username || url.password || url.hash) throw Error('Invalid app API path');
  // Without an empty `?` or `#`, so the request target is exactly pathname plus search.
  return `${url.origin}${url.pathname}${url.search}`;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Send one app request with its own proof. The body is serialized once; the
 * same bytes are hashed for the proof and sent, so the proof covers exactly
 * what the app receives. Every call mints a new proof: apps treat each
 * `portal_admin` proof as single-use.
 */
export async function sendAppRequest(args: {
  base: string; path: string; options?: { method?: string; body?: unknown }; signal?: AbortSignal;
  mint: (binding: AppRequestBinding) => Promise<Pick<AdminDescriptor, 'token'>>;
}): Promise<Response> {
  const method = (args.options?.method ?? 'GET').toUpperCase();
  const url = appApiUrl(args.base, args.path);
  const body = args.options?.body === undefined ? undefined : new TextEncoder().encode(JSON.stringify(args.options.body));
  const { token } = await args.mint({ method, path: args.path, body_sha256: await sha256Hex(body ?? new Uint8Array()) });
  if (!token) throw Error('The app request could not be authorized');
  return fetch(url, {
    method, credentials: 'omit', redirect: 'error', signal: args.signal,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body }),
  });
}

export async function verifiedModuleSource(response: Response, expected: string): Promise<string> {
  if (!response.ok || !response.body) throw Error('App module could not be loaded');
  const chunks: Uint8Array[] = []; let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.length;
      if (size > 1024 * 1024) throw Error('App module exceeds the size limit');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if (await sha256Hex(bytes) !== expected) throw Error('App module integrity check failed');
  return new TextDecoder().decode(bytes);
}

export async function mountNativeAdmin(root: HTMLElement): Promise<() => void> {
  const { siteId, installationId, pageId, siteVersion = 'main' } = root.dataset;
  if (!siteId || !installationId || !pageId) throw Error('Missing app context');
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/extensions/${encodeURIComponent(installationId)}`;
  const configEndpoint = `${endpoint}?version=${encodeURIComponent(siteVersion)}`;
  const abort = new AbortController(); let dirty = false; let cleanup: (() => void) | undefined;
  const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
  // Links that open elsewhere, download or only move within this page keep the unsaved changes.
  const leaves = (link: HTMLAnchorElement, event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.hasAttribute('download')) return false;
    if (link.target && link.target !== '_self') return false;
    const target = new URL(link.href, location.href);
    return /^https?:$/.test(target.protocol) && !(target.hash && target.href.split('#')[0] === location.href.split('#')[0]);
  };
  const leave = async (go: () => void, returnFocus?: HTMLElement | null) => {
    if (!await confirmInPage(LEAVE_WITHOUT_SAVING, returnFocus)) return;
    // Answered here: the browser's own question on unload does not ask again.
    dirty = false;
    go();
  };
  // The question is answered later, so the click is always stopped and the navigation starts after a yes.
  const links = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!dirty || !link || !leaves(link, event)) return;
    event.preventDefault(); event.stopPropagation();
    void leave(() => location.assign(link.href), link);
  };
  const readJson = async (response: Response) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(typeof body.error === 'string' ? body.error : 'The app request failed');
    return body;
  };
  // Without a request binding the session returns only the app context, no proof.
  const session = async (request?: AppRequestBinding): Promise<AdminDescriptor> => readJson(await fetch(`${endpoint}/admin-session`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request ? { page_id: pageId, request } : { page_id: pageId }), signal: abort.signal, redirect: 'error',
  }));
  try {
    const initial = await session();
    if (initial.native.sdk_version !== 1 || initial.site_id !== siteId || initial.installation_id !== installationId) throw Error('Unsupported app context');
    const checkedSession = async (request?: AppRequestBinding) => {
      const current = await session(request);
      if (current.org_id !== initial.org_id || current.version !== initial.version ||
        JSON.stringify(current.native) !== JSON.stringify(initial.native)) throw Error('App context changed. Reload this page.');
      return current;
    };
    const source = await verifiedModuleSource(await fetch(initial.native.script_url, { credentials: 'omit', redirect: 'error', signal: abort.signal }), initial.native.script_sha256);
    const blob = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
    let module;
    try { module = await import(/* @vite-ignore */ blob); } finally { URL.revokeObjectURL(blob); }
    if (module.sdkVersion !== 1 || typeof module.mount !== 'function') throw Error('Unsupported app SDK');
    const notices = document.createElement('div'); notices.setAttribute('role', 'status'); notices.setAttribute('aria-live', 'polite');
    const content = document.createElement('div'); root.replaceChildren(notices, content);
    const sdk: PortalAppSdk = {
      version: 1, context: Object.freeze({ issuer: initial.issuer, org_id: initial.org_id, site_id: siteId,
        installation_id: installationId, version: initial.version, site_version: siteVersion, permission: initial.permission }), signal: abort.signal,
      async request(path, options = {}) {
        // checkedSession refuses a changed API base, so the initial base is the one the proof is bound to.
        return readJson(await sendAppRequest({ base: initial.native.api_base_url, path, options, signal: abort.signal, mint: checkedSession }));
      },
      configuration: {
        async read() { await checkedSession(); return (await readJson(await fetch(configEndpoint, { signal: abort.signal, redirect: 'error' }))).config; },
        async save(config) {
          await checkedSession();
          await readJson(await fetch(configEndpoint, { method: 'PATCH', signal: abort.signal, redirect: 'error',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config }) }));
          dirty = false;
        },
      },
      navigate(path) {
        const target = new URL(path, location.origin);
        const prefix = `/app/sites/${encodeURIComponent(siteId)}`;
        if (target.origin !== location.origin || !(target.pathname === prefix || target.pathname.startsWith(prefix + '/'))) throw Error('Navigation is outside this site');
        const go = () => location.assign(target.href);
        if (dirty) void leave(go); else go();
      },
      notify(message, kind = 'success') { notices.textContent = message; notices.className = kind === 'error' ? 'alert alert--error' : 'alert alert--success'; },
      setDirty(value) { dirty = value; },
      media: {
        async pick(options) {
          const chosen = await openMediaPicker({ ...appPickOptions(options), siteId, signal: abort.signal });
          return chosen ? chosen.map(appMediaFile) : null;
        },
      },
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', links, true);
    const result = await module.mount(content, sdk);
    if (typeof result === 'function') cleanup = result;
    return () => { abort.abort(); cleanup?.(); window.removeEventListener('beforeunload', beforeUnload); document.removeEventListener('click', links, true); root.replaceChildren(); };
  } catch (error) {
    abort.abort(); window.removeEventListener('beforeunload', beforeUnload); document.removeEventListener('click', links, true);
    root.textContent = error instanceof Error ? error.message : 'App unavailable'; root.setAttribute('role', 'alert');
    return () => {};
  }
}

// The "Start from a template or another site" form on the new-site page:
// the requests it sends and what it shows about the chosen source. The
// component is NewSiteFromTemplate.tsx; the API is /api/sites/create and
// /api/sites/create/preview.

import { PACKAGE_LIMITS, SITE_PACKAGE_EXTENSION, type PackageDesignMode } from '@typeroll/shared';
import { formatBytes, packageApiError, packageFileProblem, scriptLines, signatureNotice, type PackageApiError, type PackageScriptEntry, type SignatureNotice } from './package-import-model';
import { ENGLISH, type CoreT } from './publishing-text';

// Every function that writes a text takes the reader's translator (`core.template.`) last; without one it reads
// in English exactly as the package model words it.

export type StartKind = 'site' | 'collection_entry' | 'package';

export interface SourceSite { id: string; name: string; /** A demo site (Site.kind): listed in its own group. */ demo?: boolean }
export interface SourcePackage { id: string; name: string; publisher?: string; verified?: boolean; languages?: string[]; pages?: number; description?: string }

/** What the form has chosen. */
export interface StartChoice { kind: StartKind; siteId?: string; entryId?: string; file?: File | null }

export interface StartPreview {
  source: { name: string; version?: string; package_id?: string; site_id?: string; collection_entry?: string };
  counts: { pages: number; global_blocks: number; menus: number; media: number; demo_media: number; fonts: number };
  package: null | {
    id: string; name: string; version: string; kind: string; description?: string;
    author?: { name: string; url?: string }; licence?: { name: string; url?: string }; languages?: string[];
  };
  signature: { status: 'verified' | 'unsigned' | 'unknown_key' | 'invalid'; publisher?: string };
  language: string | null;
  needs: { font_licence: boolean; fonts: string[]; scripts?: boolean };
  /** JavaScript the new site would get from the source. */
  scripts?: PackageScriptEntry[];
  warnings: string[];
  errors: string[];
}

export interface CreatedSite {
  id: string;
  url: string;
  started_from?: { warnings: string[]; defaults: string[]; report?: { created?: { media?: string[]; pages?: string[] } } };
}

export const START_KINDS: ReadonlyArray<{ value: StartKind; label: string; help: string }> = [
  { value: 'site', label: 'Another site of this organization', help: 'A copy of its pages, header and footer, menus, styles, site fields and media.' },
  { value: 'collection_entry', label: 'A site package from the collection', help: 'A whole site saved in your organization’s collection.' },
  { value: 'package', label: 'A .typeroll file', help: 'A whole-site package, for example a template you bought.' },
];

export const NEW_SITE_DESIGN_MODES: ReadonlyArray<{ value: PackageDesignMode; label: string; help: string }> = [
  { value: 'full', label: 'The whole look', help: 'Colours, typography, fonts and every style, as the template has them.' },
  { value: 'styles', label: 'Its styles only', help: 'The template’s styles with the default colours and typography.' },
  { value: 'content', label: 'Content only', help: 'The pages and the styles they use, in the default look.' },
];

/** Import options for a new site: fonts only with the licence confirmed, otherwise left out; scripts only when allowed. */
export function startOptions(state: { design: PackageDesignMode; needsFontLicence: boolean; fontLicenceConfirmed: boolean; allowScripts?: boolean }): Record<string, unknown> {
  const scripts = state.allowScripts ? { allow_scripts: true } : {};
  if (state.design !== 'full' || !state.needsFontLicence) return { design: state.design, ...scripts };
  return state.fontLicenceConfirmed ? { design: 'full', font_licence_confirmed: true, ...scripts } : { design: 'full', fonts: false, ...scripts };
}

/** The source's scripts, as lines for the form. */
export function startScriptLines(preview: StartPreview | null, t: CoreT = ENGLISH): string[] {
  if (!preview) return [];
  if (t === ENGLISH) return scriptLines({ scripts: preview.scripts ?? [] });
  return (preview.scripts ?? []).map(script => t('core.template.scripts.line', {
    where: script.section === 'placed_blocks' ? t('core.template.scripts.placed_blocks') : `${t(`core.template.scripts.section.${script.section}`)} ${script.id}`,
    what: script.kind === 'block_type_script'
      ? (script.path === '/script' ? t('core.template.scripts.own') : t('core.template.scripts.newer', { path: script.path }))
      : script.block_type ? t('core.template.scripts.of_block_type', { type: script.block_type }) : t('core.template.scripts.of_block'),
    size: formatBytes(script.bytes),
  }));
}

/** Why a chosen file cannot be a package, or null. */
export function startFileProblem(file: Pick<File, 'name' | 'size'> | null, t: CoreT = ENGLISH): string | null {
  if (t === ENGLISH) return packageFileProblem(file);
  if (!file) return t('core.template.blocker.file');
  if (!file.name.toLowerCase().endsWith(SITE_PACKAGE_EXTENSION)) return t('core.template.file.wrong_type', { extension: SITE_PACKAGE_EXTENSION });
  if (file.size === 0) return t('core.template.file.empty');
  if (file.size > PACKAGE_LIMITS.zip_bytes) return t('core.template.file.too_big', { size: formatBytes(file.size), limit: formatBytes(PACKAGE_LIMITS.zip_bytes) });
  return null;
}

/** The error of a refused request: the server's own message when it gave one, else what failed. */
export function startApiError(body: unknown, status: number, action: 'read' | 'create', t: CoreT = ENGLISH): PackageApiError {
  const error = packageApiError(body, status, action === 'read' ? 'Reading the source' : 'Creating the site');
  const given = body && typeof body === 'object' && typeof (body as Record<string, unknown>).error === 'string' && (body as Record<string, unknown>).error;
  if (t === ENGLISH || given) return error;
  return { ...error, message: status === 413 ? t('core.template.error.too_large') : t(action === 'read' ? 'core.template.error.reading_failed' : 'core.template.error.creating_failed', { status }) };
}

/** The JSON `from` of a site or collection source; null for a file or nothing chosen. */
export function jsonFrom(choice: StartChoice): Record<string, string> | null {
  if (choice.kind === 'site' && choice.siteId) return { site_id: choice.siteId };
  if (choice.kind === 'collection_entry' && choice.entryId) return { collection_entry: choice.entryId };
  return null;
}

/** Whether a choice names a source the form can preview. */
export function choiceReady(choice: StartChoice): boolean {
  return choice.kind === 'package' ? !!choice.file && !packageFileProblem(choice.file) : !!jsonFrom(choice);
}

/** The preview request for a choice. */
export function previewRequest(choice: StartChoice, options: Record<string, unknown>): { url: string; init: RequestInit } {
  const url = '/api/sites/create/preview';
  if (choice.kind === 'package') {
    const body = new FormData();
    body.append('package', choice.file!, choice.file!.name || 'site.typeroll');
    body.append('options', JSON.stringify(options));
    return { url, init: { method: 'POST', body } };
  }
  return { url, init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: jsonFrom(choice), options }) } };
}

/** The create request for a choice. */
export function createRequest(choice: StartChoice, name: string, options: Record<string, unknown>, site: { demo?: boolean; accessGroup?: string | null } = {}): { url: string; init: RequestInit } {
  const url = '/api/sites/create';
  // Only a demo names its kind, and only a chosen access group is sent: otherwise what it always sent.
  const kind = { ...(site.demo ? { kind: 'demo' } : {}), ...(site.accessGroup ? { access_group: site.accessGroup } : {}) };
  if (choice.kind === 'package') {
    const body = new FormData();
    body.append('name', name.trim());
    if (site.demo) body.append('kind', 'demo');
    if (site.accessGroup) body.append('access_group', site.accessGroup);
    body.append('package', choice.file!, choice.file!.name || 'site.typeroll');
    body.append('options', JSON.stringify(options));
    return { url, init: { method: 'POST', headers: { Accept: 'application/json' }, body } };
  }
  return { url, init: { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ name: name.trim(), ...kind, from: jsonFrom(choice), options }) } };
}

/** The signature line for a package; a site copy needs none. */
export function startSignature(preview: StartPreview, t: CoreT = ENGLISH): SignatureNotice | null {
  if (!preview.package) return null;
  const notice = signatureNotice(preview.signature, preview.package.author);
  if (t === ENGLISH) return notice;
  const author = preview.package.author?.name;
  const claimed = author ? t('core.template.signature.claimed', { author }) : t('core.template.signature.unclaimed');
  switch (preview.signature.status) {
    case 'verified': return { ...notice, label: t('core.template.signature.verified'), text: t('core.template.signature.verified_text', { publisher: preview.signature.publisher ?? t('core.template.signature.trusted_publisher') }) };
    case 'unknown_key': return { ...notice, label: t('core.template.signature.unknown_key'), text: t('core.template.signature.unknown_key_text', { claimed }) };
    case 'invalid': return { ...notice, label: t('core.template.signature.invalid'), text: t('core.template.signature.blocked') };
    default: return { ...notice, label: t('core.template.signature.unsigned'), text: t('core.template.signature.unsigned_text', { claimed }) };
  }
}

/** The publisher line: the verified publisher, else the author the package names. */
export function startPublisher(preview: StartPreview, t: CoreT = ENGLISH): string {
  if (preview.signature.status === 'verified' && preview.signature.publisher) return preview.signature.publisher;
  return preview.package?.author?.name ? t('core.template.publisher.not_verified', { author: preview.package.author.name }) : t('core.template.publisher.not_stated');
}

/** What the new site would contain, in a line. */
export function startContents(preview: StartPreview, t: CoreT = ENGLISH): string {
  const c = preview.counts;
  const parts = [t('core.template.pages', { count: c.pages }), t('core.template.count.global_blocks', { count: c.global_blocks }), t('core.template.count.menus', { count: c.menus }), t('core.template.count.media', { count: c.media })];
  if (c.fonts) parts.push(t('core.template.count.fonts', { count: c.fonts }));
  return parts.join(', ');
}

/** Why the form cannot create the site yet. */
export function createBlockers(state: { name: string; choice: StartChoice; preview: StartPreview | null; scriptsAllowed?: boolean }, t: CoreT = ENGLISH): string[] {
  const out: string[] = [];
  if (!state.name.trim()) out.push(t('core.template.blocker.name'));
  if (state.choice.kind === 'package' && state.choice.file) {
    const problem = startFileProblem(state.choice.file, t);
    if (problem) out.push(problem);
  }
  if (!choiceReady(state.choice)) out.push(t(state.choice.kind === 'site' ? 'core.template.blocker.site' : state.choice.kind === 'collection_entry' ? 'core.template.blocker.package' : 'core.template.blocker.file'));
  else if (!state.preview) out.push(t('core.template.checking'));
  if (state.preview) out.push(...state.preview.errors);
  if (state.preview?.needs.scripts && !state.scriptsAllowed) out.push(t('core.template.blocker.scripts'));
  return out;
}

/** Notes to show after creating: the import's warnings and the demo images to replace. */
export function createdNotes(created: CreatedSite, preview: StartPreview | null, t: CoreT = ENGLISH): string[] {
  const notes = [...(created.started_from?.warnings ?? [])];
  const demo = preview?.counts.demo_media ?? 0;
  if (demo) notes.push(t('core.template.note.demo_images', { count: demo }));
  return notes;
}

export { packageApiError, type PackageApiError };

/** The access group chosen on the New site page (its "Access group" field), or null when the page offers none. */
export function chosenAccessGroup(root: Pick<Document, 'querySelector'> | null = typeof document === 'undefined' ? null : document): string | null {
  const value = root?.querySelector<HTMLSelectElement>('[data-access-group-choice]')?.value;
  return value ? value : null;
}

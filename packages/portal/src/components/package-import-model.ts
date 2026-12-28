// Pure helpers behind the package import on the Packages page: the request
// bodies for inspect and import, how the signature and the plan read, what
// blocks an import, the entries a user can choose and the report's links.
// PackageImport.tsx stays thin around these.

import {
  PACKAGE_LIMITS, SITE_PACKAGE_EXTENSION,
  type PackageDesignMode, type PackageSignatureStatus, type PlannedAction, type SitePackageKind,
} from '@typeroll/shared';
import { formatBytes } from './font-library-model';
import { confirmInPage, type ConfirmationText } from '../lib/confirm-dialog';
import type { Labels } from '../i18n/client';
import { words, type Words } from '../i18n/model-words';
import { PACKAGES_ENGLISH } from '../i18n/shared/packages';

/** The words of this model. Every function that writes text takes one and reads English without it. */
export type PackagesT = Words<typeof PACKAGES_ENGLISH>;
const ENGLISH: PackagesT = words(PACKAGES_ENGLISH);
/** The words for a component's `labels` (SHARED_LABELS.packages in i18n/shared-labels); English without them. */
export const packageWords = (labels?: Labels | null): PackagesT => !labels || labels.language === 'en' ? ENGLISH : words(PACKAGES_ENGLISH, labels);

export { formatBytes };

export type PackageCountKey = 'block_templates' | 'page_templates' | 'global_blocks' | 'block_types' | 'styles' | 'menus' | 'pages' | 'media' | 'fonts';

export interface InspectedPackage {
  id: string;
  name: string;
  version: string;
  kind: SitePackageKind;
  description?: string;
  author?: { name: string; url?: string };
  licence?: { name: string; url?: string };
  languages?: string[];
  created_at: string;
  counts: Partial<Record<PackageCountKey, number>>;
}

interface PlanEntry { action: PlannedAction; from: string; to: string }
interface NamedPlanEntry extends PlanEntry { name: string }

/** The import plan as the inspect route returns it (JSON: no id maps). */
export interface InspectPlan {
  styles: NamedPlanEntry[];
  block_types: PlanEntry[];
  block_templates: NamedPlanEntry[];
  page_templates: NamedPlanEntry[];
  global_blocks: Array<NamedPlanEntry & { kind: 'header' | 'footer' | 'free' }>;
  menus: Array<NamedPlanEntry & { locations?: string[] }>;
  site_field_groups: Array<{ action: PlannedAction; id: string }>;
  pages: PlanEntry[];
  design: Record<string, unknown> | null;
  fonts: Array<{ family: string; weight: number | [number, number]; style: 'normal' | 'italic' }>;
  media: string[];
  /** JavaScript the import adds (block type scripts and code fields such as an Embed block's JavaScript). */
  scripts?: PackageScriptEntry[];
}

export interface PackageScriptEntry {
  section: 'block_types' | 'block_templates' | 'page_templates' | 'global_blocks' | 'pages' | 'placed_blocks';
  id: string;
  kind: 'block_type_script' | 'block_field';
  path: string;
  block_type?: string;
  bytes: number;
}

export interface InspectResult {
  package: InspectedPackage;
  signature: { status: PackageSignatureStatus; publisher?: string };
  plan: InspectPlan;
  warnings: string[];
  needs: { admin: boolean; font_licence: boolean; scripts?: boolean };
}

export interface ImportReport {
  created?: Record<string, unknown>;
  reused?: Record<string, unknown>;
  /** By kind, or a list of `{ section, from, to }` as the import route returns it. */
  renamed?: Record<string, unknown> | Array<{ section: string; from: string; to: string }>;
  warnings?: string[];
}

/**
 * The report with `renamed` keyed by kind, and renamed entries left out of
 * `created` (the route lists a renamed entry under both).
 */
export function normaliseReport(report: ImportReport): ImportReport & { renamed: Record<string, unknown> } {
  if (!Array.isArray(report.renamed)) return { ...report, renamed: report.renamed ?? {} };
  const renamed: Record<string, Array<{ from: string; to: string }>> = {};
  for (const entry of report.renamed) (renamed[entry.section] ??= []).push({ from: entry.from, to: entry.to });
  const created = Object.fromEntries(Object.entries(report.created ?? {}).map(([section, value]) => {
    const moved = new Set((renamed[section] ?? []).map(entry => entry.to));
    return [section, Array.isArray(value) ? value.filter(item => !(typeof item === 'string' && moved.has(item))) : value];
  }));
  return { ...report, created, renamed };
}

export interface PackageImportOptions {
  design: PackageDesignMode;
  fonts?: boolean;
  only?: string[];
  font_licence_confirmed?: boolean;
  allow_scripts?: boolean;
}

// ── The file ──────────────────────────────────────────────────────────────

export const ACCEPTED_PACKAGE_FILES = `${SITE_PACKAGE_EXTENSION},application/zip,application/vnd.typeroll.package+zip`;

/** Why a chosen file can't be a package, or null. */
export function packageFileProblem(file: Pick<File, 'name' | 'size'> | null, t: PackagesT = ENGLISH): string | null {
  if (!file) return t('core.template.blocker.file');
  if (!file.name.toLowerCase().endsWith(SITE_PACKAGE_EXTENSION)) return t('core.template.file.wrong_type', { extension: SITE_PACKAGE_EXTENSION });
  if (file.size === 0) return t('core.template.file.empty');
  if (file.size > PACKAGE_LIMITS.zip_bytes) return t('core.template.file.too_big', { size: formatBytes(file.size), limit: formatBytes(PACKAGE_LIMITS.zip_bytes) });
  return null;
}

/** Inspect and import both take the file and the options as a JSON string. */
export function packageFormData(file: Blob & { name?: string }, options: PackageImportOptions): FormData {
  const data = new FormData();
  data.set('file', file, file.name ?? 'package.typeroll');
  data.set('options', JSON.stringify(options));
  return data;
}

// ── Design modes ──────────────────────────────────────────────────────────

export const DESIGN_MODES: ReadonlyArray<{ value: PackageDesignMode; label: string; help: string; adminOnly?: boolean }> = [
  { value: 'content', label: 'Content only', help: 'The blocks, and the styles they use. Nothing else on the site changes.' },
  { value: 'styles', label: 'Content and styles', help: 'Also the package’s other styles, so they can be chosen on any block.' },
  { value: 'full', label: 'Whole look', help: 'Also the element styles (body text, headings, links), colours, typography and font roles. This changes how the whole site looks.', adminOnly: true },
];

export const WHOLE_LOOK_ADMIN_NOTE = 'Only an administrator or builder can import the whole look, because it changes the site’s colours, typography and fonts.';

/** The options sent to inspect and import. Fonts travel only with the whole look. */
export function importOptions(state: { design: PackageDesignMode; includeFonts: boolean; only?: string[]; fontLicenceConfirmed?: boolean; allowScripts?: boolean }): PackageImportOptions {
  const options: PackageImportOptions = { design: state.design };
  if (state.design === 'full') options.fonts = state.includeFonts;
  if (state.only) options.only = state.only;
  if (state.fontLicenceConfirmed) options.font_licence_confirmed = true;
  if (state.allowScripts) options.allow_scripts = true;
  return options;
}

const SCRIPT_SECTION_KEYS = {
  block_types: 'core.template.scripts.section.block_types', block_templates: 'core.template.scripts.section.block_templates', page_templates: 'core.template.scripts.section.page_templates',
  global_blocks: 'core.template.scripts.section.global_blocks', pages: 'core.template.scripts.section.pages', placed_blocks: 'core.shared.packages.scripts.section.placed_blocks',
} as const satisfies Record<PackageScriptEntry['section'], keyof typeof PACKAGES_ENGLISH>;

/** "Block type countdown: its script (1.2 KB)", "Block template hero: JavaScript of a core/embed block (40 B)". */
export function scriptsConfirmation(scripts: readonly PackageScriptEntry[], t: PackagesT = ENGLISH): ConfirmationText {
  const lines = scriptLines({ scripts: [...scripts] }, t);
  return {
    title: t('core.shared.packages.scripts.confirm_title'),
    body: [t('core.shared.packages.scripts.confirm_body')],
    items: [...lines.slice(0, 10), ...(lines.length > 10 ? [t('core.shared.packages.scripts.more', { count: lines.length - 10 })] : [])],
    confirmLabel: t('core.shared.packages.scripts.confirm_label'),
    live: true,
  };
}

/** The scripts of a package_scripts_confirmation_required refusal, or null for any other answer. */
export function scriptsRefusal(body: unknown): PackageScriptEntry[] | null {
  const record = body && typeof body === 'object' ? body as { code?: unknown; details?: { scripts?: unknown } } : null;
  if (record?.code !== 'package_scripts_confirmation_required') return null;
  return Array.isArray(record.details?.scripts) ? record.details!.scripts as PackageScriptEntry[] : [];
}

/**
 * POST a JSON body; when the answer is package_scripts_confirmation_required,
 * show the scripts and, if the person allows them, send it again with
 * allow_scripts: true. For the collection insert and paste, which have no
 * separate preview step in the editor.
 */
export async function postWithScriptConsent(url: string, body: Record<string, unknown>, options: {
  fetchImpl?: typeof fetch;
  confirm?: (question: ConfirmationText) => boolean | Promise<boolean>;
  /** The question's words (packageWords()); English without them. */
  words?: PackagesT;
} = {}): Promise<{ response: Response; body: unknown }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const send = async (payload: Record<string, unknown>) => {
    const response = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    return { response, body: await response.json().catch(() => null) as unknown };
  };
  const first = await send(body);
  const scripts = first.response.ok ? null : scriptsRefusal(first.body);
  if (!scripts) return first;
  if (!await (options.confirm ?? confirmInPage)(scriptsConfirmation(scripts, options.words))) return first;
  return send({ ...body, allow_scripts: true });
}

/** Lines for a list of scripts. */
export function scriptLines(plan: Pick<InspectPlan, 'scripts'>, t: PackagesT = ENGLISH): string[] {
  return (plan.scripts ?? []).map(script => t('core.template.scripts.line', {
    where: script.section === 'placed_blocks' ? t('core.template.scripts.placed_blocks') : `${SCRIPT_SECTION_KEYS[script.section] ? t(SCRIPT_SECTION_KEYS[script.section]) : script.section} ${script.id}`,
    what: script.kind === 'block_type_script'
      ? (script.path === '/script' ? t('core.template.scripts.own') : t('core.template.scripts.newer', { path: script.path }))
      : script.block_type ? t('core.template.scripts.of_block_type', { type: script.block_type }) : t('core.template.scripts.of_block'),
    size: formatBytes(script.bytes),
  }));
}

// ── Signature ─────────────────────────────────────────────────────────────

export interface SignatureNotice { tone: 'ok' | 'warn' | 'danger'; label: string; text: string; blocks: boolean }

/** How the signature reads, and whether it stops the import. */
export function signatureNotice(signature: InspectResult['signature'], author?: InspectedPackage['author'], t: PackagesT = ENGLISH): SignatureNotice {
  const claimed = author?.name ? t('core.template.signature.claimed', { author: author.name }) : t('core.template.signature.unclaimed');
  switch (signature.status) {
    case 'verified':
      return { tone: 'ok', label: t('core.template.signature.verified'), text: t('core.template.signature.verified_text', { publisher: signature.publisher ?? t('core.template.signature.trusted_publisher') }), blocks: false };
    case 'unknown_key':
      return { tone: 'warn', label: t('core.template.signature.unknown_key'), text: t('core.template.signature.unknown_key_text', { claimed }), blocks: false };
    case 'invalid':
      return { tone: 'danger', label: t('core.template.signature.invalid'), text: t('core.shared.packages.signature.invalid_text'), blocks: true };
    default:
      return { tone: 'warn', label: t('core.template.signature.unsigned'), text: t('core.template.signature.unsigned_text', { claimed }), blocks: false };
  }
}

/** The publisher line: the verified publisher, else the author the file names. */
export function publisherLine(result: Pick<InspectResult, 'signature' | 'package'>, t: PackagesT = ENGLISH): string {
  if (result.signature.status === 'verified' && result.signature.publisher) return result.signature.publisher;
  return result.package.author?.name ? t('core.template.publisher.not_verified', { author: result.package.author.name }) : t('core.template.publisher.not_stated');
}

// ── Summary ───────────────────────────────────────────────────────────────

export const KIND_LABELS: Record<SitePackageKind, string> = { collection: 'Templates and parts', site: 'Whole site', clipboard: 'Copied blocks' };

const COUNT_LABELS: Array<[PackageCountKey, string, string]> = [
  ['block_templates', 'block template', 'block templates'],
  ['page_templates', 'page template', 'page templates'],
  ['global_blocks', 'global block', 'global blocks'],
  ['block_types', 'block type', 'block types'],
  ['styles', 'style', 'styles'],
  ['menus', 'menu', 'menus'],
  ['pages', 'page', 'pages'],
  ['media', 'media file', 'media files'],
  ['fonts', 'font file', 'font files'],
];

/** "3 block templates", "1 style"… for the counts above zero. */
export function countLines(counts: InspectedPackage['counts'], t: PackagesT = ENGLISH): string[] {
  return COUNT_LABELS.flatMap(([key]) => {
    const n = counts[key] ?? 0;
    return n > 0 ? [t(COUNT_KEYS[key], { count: n })] : [];
  });
}

const COUNT_KEYS = {
  block_templates: 'core.shared.packages.count.block_templates', page_templates: 'core.shared.packages.count.page_templates', global_blocks: 'core.template.count.global_blocks',
  block_types: 'core.shared.packages.count.block_types', styles: 'core.shared.packages.count.styles', menus: 'core.template.count.menus', pages: 'core.template.pages',
  media: 'core.template.count.media', fonts: 'core.shared.packages.count.fonts',
} as const satisfies Record<PackageCountKey, Parameters<PackagesT>[0]>;

// ── The plan ──────────────────────────────────────────────────────────────

export type PlanSection = 'styles' | 'block_types' | 'block_templates' | 'page_templates' | 'global_blocks' | 'menus' | 'site_field_groups' | 'pages';

export const PLAN_SECTION_LABELS: Record<PlanSection, string> = {
  block_templates: 'Block templates',
  page_templates: 'Page templates',
  global_blocks: 'Global blocks',
  pages: 'Pages',
  menus: 'Menus',
  site_field_groups: 'Site fields',
  block_types: 'Block types',
  styles: 'Styles',
};

const PLAN_ORDER: PlanSection[] = ['block_templates', 'page_templates', 'global_blocks', 'pages', 'menus', 'site_field_groups', 'block_types', 'styles'];

export interface PlanRow { key: string; name: string; id: string; action: PlannedAction; actionLabel: string; detail?: string }
export interface PlanGroup { section: PlanSection; label: string; rows: PlanRow[] }

const GLOBAL_KIND: Record<string, string> = { header: 'Header', footer: 'Footer', free: 'Shared block' };

/** What happens to one entry: "Create", "Reuse existing", "Rename → hero-2", "Replace", "Skip". */
export function actionLabel(action: PlannedAction, to: string, t: PackagesT = ENGLISH): string {
  switch (action) {
    case 'create': return t('core.shared.packages.action.create');
    case 'reuse': return t('core.shared.packages.action.reuse');
    case 'rename': return t('core.shared.packages.action.rename', { id: to });
    case 'replace': return t('core.shared.packages.action.replace');
    default: return t('core.shared.packages.action.skip');
  }
}

function actionDetail(section: PlanSection, action: PlannedAction, t: PackagesT): string | undefined {
  const thing = section === 'styles' ? 'style' : section === 'block_types' ? 'block_type' : 'entry';
  if (action === 'reuse') return section === 'site_field_groups' ? t('core.shared.packages.detail.reuse_settings_page') : t(`core.shared.packages.detail.reuse_${thing}`);
  if (action === 'rename') return section === 'styles' ? t('core.shared.packages.detail.rename_style') : t(thing === 'block_type' ? 'core.shared.packages.detail.rename_block_type' : 'core.shared.packages.detail.rename_entry');
  if (action === 'replace') return t('core.shared.packages.detail.replace');
  if (action === 'skip') return t('core.shared.packages.detail.skip');
  return undefined;
}

/** A section's heading in the plan and the report. */
export function planSectionLabel(section: PlanSection, t: PackagesT = ENGLISH): string {
  return t(`core.shared.packages.section.${section}`);
}

/** The plan grouped by kind, in reading order, without empty groups. */
export function planGroups(plan: InspectPlan, t: PackagesT = ENGLISH): PlanGroup[] {
  return PLAN_ORDER.flatMap(section => {
    const rows: PlanRow[] = section === 'site_field_groups'
      ? (plan.site_field_groups ?? []).map(entry => ({ key: `${section}.${entry.id}`, name: entry.id, id: entry.id, action: entry.action, actionLabel: actionLabel(entry.action, entry.id, t), detail: actionDetail(section, entry.action, t) }))
      : ((plan[section] ?? []) as Array<PlanEntry & { name?: string; kind?: string }>).map(entry => ({
        key: `${section}.${entry.from}`,
        name: section === 'global_blocks' && entry.kind && entry.kind !== 'free' ? `${entry.name ?? entry.from} (${entry.kind === 'header' || entry.kind === 'footer' ? t(`core.shared.packages.global.${entry.kind}`) : GLOBAL_KIND[entry.kind]})` : entry.name ?? entry.from,
        id: entry.action === 'rename' ? entry.from : entry.to,
        action: entry.action,
        actionLabel: actionLabel(entry.action, entry.to, t),
        detail: actionDetail(section, entry.action, t),
      }));
    return rows.length ? [{ section, label: planSectionLabel(section, t), rows }] : [];
  });
}

/** "100 Regular", "100–900 italic" for the plan's font list. */
export function fontLine(font: InspectPlan['fonts'][number]): string {
  const weight = Array.isArray(font.weight) ? `${font.weight[0]}–${font.weight[1]}` : String(font.weight);
  return `${font.family} ${weight}${font.style === 'italic' ? ' italic' : ''}`;
}

/** The design settings a whole-look import replaces, as names. */
export function designLines(design: InspectPlan['design'], t: PackagesT = ENGLISH): string[] {
  if (!design) return [];
  const names = { colors: 'core.shared.packages.design.colors', typography: 'core.shared.packages.design.typography', design_scales: 'core.shared.packages.design.design_scales', content_widths: 'core.shared.packages.design.content_widths', fonts: 'core.shared.packages.design.fonts' } as const;
  return Object.keys(design).filter((key): key is keyof typeof names => design[key] !== undefined && design[key] !== null && key in names).map(key => t(names[key]));
}

// ── Choosing entries ──────────────────────────────────────────────────────

/** The `only` prefix of each choosable section (site fields are chosen as `site_fields.<id>`). */
const ONLY_PREFIX: Partial<Record<PlanSection, string>> = {
  block_templates: 'block_templates', page_templates: 'page_templates', global_blocks: 'global_blocks', pages: 'pages', menus: 'menus', site_field_groups: 'site_fields',
};

export interface ChoosableEntry { key: string; section: PlanSection; name: string }

/**
 * The entries a user can leave out, from a plan made without `only`. Styles
 * and block types follow the chosen content, so they are not chosen directly.
 */
export function choosableEntries(plan: InspectPlan): ChoosableEntry[] {
  return planGroups(plan).flatMap(group => {
    const prefix = ONLY_PREFIX[group.section];
    if (!prefix) return [];
    return group.rows.map(row => ({ key: `${prefix}.${row.key.slice(group.section.length + 1)}`, section: group.section, name: row.name }));
  });
}

/** `only` for the chosen keys: absent when everything is chosen. */
export function onlyFromSelection(entries: readonly ChoosableEntry[], chosen: ReadonlySet<string>): string[] | undefined {
  if (!entries.length || entries.every(entry => chosen.has(entry.key))) return undefined;
  return entries.filter(entry => chosen.has(entry.key)).map(entry => entry.key);
}

// ── What stops the import ─────────────────────────────────────────────────

/** Reasons the Import button is disabled; empty when it can run. */
export function importBlockers(input: { result: InspectResult; isAdmin: boolean; fontLicenceConfirmed: boolean; scriptsAllowed?: boolean; only?: string[] }, t: PackagesT = ENGLISH): string[] {
  const reasons: string[] = [];
  if (signatureNotice(input.result.signature).blocks) reasons.push(t('core.shared.packages.blocker.signature'));
  if (input.result.needs.admin && !input.isAdmin) reasons.push(t('core.shared.packages.blocker.admin'));
  if (input.result.needs.font_licence && !input.fontLicenceConfirmed) reasons.push(t('core.shared.packages.blocker.font_licence'));
  if (input.result.needs.scripts && !input.scriptsAllowed) reasons.push(t('core.shared.packages.blocker.scripts'));
  if (input.only && input.only.length === 0) reasons.push(t('core.shared.packages.blocker.entries'));
  return reasons;
}

// ── Errors ────────────────────────────────────────────────────────────────

export interface PackageApiError { message: string; details: string[] }

const detailText = (detail: unknown): string => {
  if (typeof detail === 'string') return detail;
  if (detail && typeof detail === 'object') {
    const record = detail as Record<string, unknown>;
    const message = typeof record.message === 'string' ? record.message : typeof record.error === 'string' ? record.error : JSON.stringify(detail);
    return typeof record.path === 'string' && record.path ? `${record.path}: ${message}` : message;
  }
  return String(detail);
};

const DOING_PREFIX = 'core.shared.packages.doing.';
const DOING_KEYS = new Map((Object.entries(PACKAGES_ENGLISH) as Array<[keyof typeof PACKAGES_ENGLISH, string]>).filter(([key]) => key.startsWith(DOING_PREFIX)).map(([key, text]) => [text, key]));

/**
 * The error message and its details (validation errors) from a 4xx/5xx body. `action` is what was being done,
 * in English ("The import", "Saving to the collection"): the phrases this model knows read in the person's language.
 */
export function packageApiError(body: unknown, status: number, action: string, t: PackagesT = ENGLISH): PackageApiError {
  const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const doing = DOING_KEYS.get(action);
  const message = typeof record.error === 'string' && record.error ? record.error : status === 413 ? t('core.template.error.too_large') : t('core.shared.packages.failed', { action: doing ? t(doing) : action, status });
  const raw = record.details;
  const details = Array.isArray(raw) ? raw.map(detailText) : raw && typeof raw === 'object' ? Object.entries(raw).map(([key, value]) => `${key}: ${detailText(value)}`) : typeof raw === 'string' ? [raw] : [];
  return { message, details };
}

// ── The report ────────────────────────────────────────────────────────────

const REPORT_LABELS: Record<string, string> = {
  ...PLAN_SECTION_LABELS, site_fields: 'Site fields', media: 'Media files', fonts: 'Font files', design: 'Design settings',
};
const reportLabel = (section: string, t: PackagesT): string | undefined => {
  const key = `core.shared.packages.section.${section}`;
  return key in PACKAGES_ENGLISH ? t(key as keyof typeof PACKAGES_ENGLISH) : REPORT_LABELS[section];
};

const REPORT_ORDER = ['block_templates', 'page_templates', 'global_blocks', 'pages', 'menus', 'site_field_groups', 'site_fields', 'block_types', 'styles', 'media', 'fonts', 'design'];

/** Where each kind of imported entry is managed. */
export function sectionHref(siteId: string, section: string): string | undefined {
  const base = `/app/sites/${encodeURIComponent(siteId)}`;
  switch (section) {
    case 'block_templates': return `${base}/partials#block-templates`;
    case 'global_blocks': return `${base}/partials`;
    case 'page_templates': return `${base}/templates`;
    case 'pages': return `${base}/pages`;
    case 'menus': return `${base}/menus`;
    case 'site_field_groups': case 'site_fields': return `${base}/site-fields`;
    case 'block_types': return `${base}/blocks`;
    case 'styles': case 'design': return `${base}/styles`;
    case 'media': return `${base}/media`;
    case 'fonts': return `${base}/fonts`;
    default: return undefined;
  }
}

/** The page of one imported entry, where it has its own. */
export function entryHref(siteId: string, section: string, id: string): string | undefined {
  const base = `/app/sites/${encodeURIComponent(siteId)}`;
  const safe = encodeURIComponent(id);
  switch (section) {
    case 'global_blocks': return `${base}/partials/${safe}`;
    case 'page_templates': return `${base}/templates/${safe}`;
    case 'pages': return `${base}/pages/${safe}`;
    case 'menus': return `${base}/menus/${safe}`;
    default: return sectionHref(siteId, section);
  }
}

export interface ReportItem { label: string; href?: string }
export interface ReportSection { section: string; label: string; href?: string; created: ReportItem[]; reused: number; renamed: ReportItem[]; count: number }

/** Entries of one report value: a count, a list of ids or `{ from, to, name }`, or an id map. */
function reportEntries(value: unknown): { count: number; ids: Array<{ id: string; label: string; from?: string }> } {
  if (typeof value === 'number') return { count: value, ids: [] };
  if (typeof value === 'boolean') return { count: value ? 1 : 0, ids: [] };
  if (Array.isArray(value)) {
    const ids = value.flatMap(item => {
      if (typeof item === 'string') return [{ id: item, label: item }];
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        const id = typeof record.to === 'string' ? record.to : typeof record.id === 'string' ? record.id : null;
        if (!id) return [];
        const name = typeof record.name === 'string' ? record.name : id;
        return [{ id, label: name, from: typeof record.from === 'string' ? record.from : undefined }];
      }
      return [];
    });
    return { count: value.length, ids };
  }
  if (value && typeof value === 'object') {
    const ids = Object.entries(value).map(([from, to]) => ({ id: typeof to === 'string' ? to : from, label: typeof to === 'string' ? to : from, from }));
    return { count: ids.length, ids };
  }
  return { count: 0, ids: [] };
}

/** The import report by kind, with links to where each entry is managed. */
export function reportSections(input: ImportReport, siteId: string, t: PackagesT = ENGLISH): ReportSection[] {
  const report = normaliseReport(input);
  const keys = new Set([...Object.keys(report.created ?? {}), ...Object.keys(report.reused ?? {}), ...Object.keys(report.renamed ?? {})]);
  const ordered = [...REPORT_ORDER.filter(key => keys.has(key)), ...[...keys].filter(key => !REPORT_ORDER.includes(key)).sort()];
  return ordered.flatMap(section => {
    const created = reportEntries(report.created?.[section]);
    const reused = reportEntries(report.reused?.[section]);
    const renamed = reportEntries(report.renamed?.[section]);
    const count = created.count + reused.count + renamed.count;
    if (!count) return [];
    const link = (entry: { id: string; label: string }) => ({ label: entry.label, href: entryHref(siteId, section, entry.id) });
    return [{
      section,
      label: reportLabel(section, t) ?? section.replace(/_/g, ' ').replace(/^./, char => char.toUpperCase()),
      href: sectionHref(siteId, section),
      created: created.ids.map(link),
      reused: reused.count,
      renamed: renamed.ids.map(entry => ({ ...link(entry), label: entry.from && entry.from !== entry.id ? t('core.shared.packages.report.was', { name: entry.label, id: entry.from }) : entry.label })),
      count,
    }];
  });
}

/** "2 created, 1 reused, 1 renamed". */
export function reportCounts(section: ReportSection, input: ImportReport, t: PackagesT = ENGLISH): string {
  const report = normaliseReport(input);
  const parts: string[] = [];
  const created = reportEntries(report.created?.[section.section]).count;
  const renamed = reportEntries(report.renamed?.[section.section]).count;
  if (created) parts.push(t('core.shared.packages.report.created', { count: created }));
  if (section.reused) parts.push(t('core.shared.packages.report.reused', { count: section.reused }));
  if (renamed) parts.push(t('core.shared.packages.report.renamed', { count: renamed }));
  return parts.join(', ');
}

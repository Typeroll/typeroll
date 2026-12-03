// The executable code a package import would add to a site.
//
// A package can carry JavaScript that runs in every visitor's browser: a
// block type's `script` (and the `script` of its render versions), and block
// fields a block type declares as code (`BlockType.script_fields`, such as
// the JavaScript of a `core/embed` block) inside block templates, page
// templates, global blocks, pages, block type compositions and blocks pasted
// or inserted into a page. Inspect and the previews list each of them, and
// every import that adds any of them (importSitePackageIntoVersion: package
// import, a new site, a collection insert, a paste) needs the caller's
// explicit `allow_scripts: true` on top of its permission.
//
// Block type HTML templates and CSS are not listed: block output passes
// through the customer-HTML sanitizer, which removes <script>, and CSS does
// not execute.

import { buildCoreBlockRegistry, type Block, type BlockType, type PackageImportPlan, type SitePackage } from '@typeroll/shared';
import { forEachCodeValue } from '../installation-script-guard';
import { PackageError } from './package-zip';

/** Where a script is: `placed_blocks` are blocks pasted or inserted into a page. */
export type PackageScriptSection = 'block_types' | 'block_templates' | 'page_templates' | 'global_blocks' | 'pages' | 'placed_blocks';

/** One piece of executable code the import would write. */
export interface PackageScript {
  section: PackageScriptSection;
  /** The entry's id in the package. */
  id: string;
  /** `block_type_script`: a block type's own script; `block_field`: a block field its type declares as code. */
  kind: 'block_type_script' | 'block_field';
  /** Where in the entry, e.g. `/script`, `/render_versions/0/script` or `/blocks/2/data/js`. */
  path: string;
  /** The block type whose code it is, for a block field. */
  block_type?: string;
  /** Size of the code in UTF-8 bytes. */
  bytes: number;
}

const WRITTEN = new Set(['create', 'rename', 'replace']);
const bytesOf = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).byteLength;
const isCode = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

type Entries = ReadonlyArray<{ section: PackageScriptSection; id: string; value: unknown }>;

/** The scripts of block types (by their id in the package) and the code fields in `entries`. */
function collectScripts(input: {
  blockTypes: Iterable<[string, Pick<BlockType, 'script' | 'render_versions' | 'composition'>]>;
  entries: Entries;
  /** Resolves a block type id as it appears in the package's block trees. */
  resolve: (typeId: string) => BlockType | undefined;
  /** How a block type id in the package is named on the site (renamed types). */
  rename?: (typeId: string) => string;
  codeFieldNames: ReadonlySet<string>;
}): PackageScript[] {
  const scripts: PackageScript[] = [];
  const rename = input.rename ?? ((id: string) => id);
  const fields = (section: PackageScriptSection, id: string, value: unknown, base: string) => {
    forEachCodeValue(value, input.resolve, input.codeFieldNames, (path, code) => {
      // The block that holds the field: the path up to `/data/…` or `/route_overrides/…`.
      const blockPath = path.replace(/\/(data|route_overrides)\/.*$/, '');
      const block = blockPath.split('/').filter(Boolean).reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], value) as Block | undefined;
      scripts.push({ section, id, kind: 'block_field', path: `${base}${path}`, ...(typeof block?.type === 'string' ? { block_type: rename(block.type) } : {}), bytes: bytesOf(code) });
    });
  };
  for (const [id, type] of input.blockTypes) {
    if (isCode(type.script)) scripts.push({ section: 'block_types', id, kind: 'block_type_script', path: '/script', bytes: bytesOf(type.script) });
    (type.render_versions ?? []).forEach((version, index) => {
      if (isCode(version?.script)) scripts.push({ section: 'block_types', id, kind: 'block_type_script', path: `/render_versions/${index}/script`, bytes: bytesOf(version.script) });
    });
    if (type.composition) fields('block_types', id, type.composition, '/composition');
  }
  for (const entry of input.entries) fields(entry.section, entry.id, entry.value, '');
  return scripts;
}

const codeFieldNamesOf = (types: Iterable<BlockType>) => {
  const names = new Set<string>();
  for (const type of types) for (const field of type.script_fields ?? []) names.add(field);
  return names;
};

/**
 * Every script the import writes: only entries the plan creates, renames or
 * replaces (a reused or skipped entry keeps what the site has), and the
 * blocks the caller places in a page (`placed`: pasted or inserted blocks).
 * `blockTypes` are the validated block types to write, by planned id;
 * `registry` resolves a planned block type id (core, the site's own and the imported ones).
 */
export function listPackageScripts(input: {
  pkg: SitePackage;
  plan: PackageImportPlan;
  pages: ReadonlyArray<{ action: string; from: string }>;
  blockTypes: ReadonlyMap<string, BlockType>;
  registry: ReadonlyMap<string, BlockType>;
  placed?: Block[];
}): PackageScript[] {
  const { pkg, plan, registry } = input;
  const typeMap = plan.maps.blockTypes;
  const fromOf = new Map(plan.block_types.map(entry => [entry.to, entry.from]));
  const entries: Array<{ section: PackageScriptSection; id: string; value: unknown }> = [];
  const add = <T extends { id: string }>(section: PackageScriptSection, planned: ReadonlyArray<{ action: string; from: string }>, items: readonly T[] | undefined) => {
    const byId = new Map((items ?? []).map(item => [item.id, item]));
    for (const entry of planned) {
      const item = WRITTEN.has(entry.action) ? byId.get(entry.from) : undefined;
      if (item) entries.push({ section, id: entry.from, value: item });
    }
  };
  add('block_templates', plan.block_templates, pkg.contents.block_templates);
  add('page_templates', plan.page_templates, pkg.contents.page_templates);
  add('global_blocks', plan.global_blocks, pkg.contents.global_blocks);
  add('pages', input.pages, pkg.contents.pages);
  if (input.placed?.length) entries.push({ section: 'placed_blocks', id: 'blocks', value: input.placed });
  return collectScripts({
    blockTypes: [...input.blockTypes].map(([to, type]) => [fromOf.get(to) ?? to, type] as [string, BlockType]),
    entries,
    resolve: id => registry.get(typeMap.get(id) ?? id) ?? registry.get(id),
    rename: id => typeMap.get(id) ?? id,
    codeFieldNames: codeFieldNamesOf(registry.values()),
  });
}

/**
 * Every script a package carries, without a plan against a site: its block
 * types and all its block trees, including copied blocks. For previews of
 * a source that would be written whole (a new site, a collection entry).
 * `siteTypes` are block types the trees may use besides core and the package's own.
 */
export function listAllPackageScripts(pkg: Pick<SitePackage, 'contents'>, siteTypes: readonly BlockType[] = []): PackageScript[] {
  const registry = new Map<string, BlockType>(buildCoreBlockRegistry());
  for (const type of siteTypes) if (type.id) registry.set(type.id, type);
  const own = (pkg.contents.block_types ?? []) as unknown as BlockType[];
  for (const type of own) if (type.id) registry.set(type.id, type);
  const entries: Array<{ section: PackageScriptSection; id: string; value: unknown }> = [];
  for (const [section, items] of [
    ['block_templates', pkg.contents.block_templates], ['page_templates', pkg.contents.page_templates],
    ['global_blocks', pkg.contents.global_blocks], ['pages', pkg.contents.pages],
  ] as Array<[PackageScriptSection, ReadonlyArray<{ id: string }> | undefined]>) {
    for (const item of items ?? []) entries.push({ section, id: item.id, value: item });
  }
  if (pkg.contents.blocks?.length) entries.push({ section: 'placed_blocks', id: 'blocks', value: pkg.contents.blocks });
  return collectScripts({
    blockTypes: own.filter(type => type.id).map(type => [type.id, type] as [string, BlockType]),
    entries, resolve: id => registry.get(id), codeFieldNames: codeFieldNamesOf(registry.values()),
  });
}

/** Short names of the scripts for a message: "block type countdown (/script), page about (/blocks/0/data/js)". */
export function describePackageScripts(scripts: readonly PackageScript[], limit = 5): string {
  const label: Record<PackageScriptSection, string> = { block_types: 'block type', block_templates: 'block template', page_templates: 'page template', global_blocks: 'global block', pages: 'page', placed_blocks: 'placed' };
  const shown = scripts.slice(0, limit).map(script => script.section === 'placed_blocks' ? `blocks (${script.path})` : `${label[script.section]} ${script.id} (${script.path})`);
  return shown.join(', ') + (scripts.length > limit ? ` and ${scripts.length - limit} more` : '');
}

/**
 * Refuses an import that would add executable code unless the caller
 * confirmed it with `options.allow_scripts: true`.
 */
export function assertPackageScriptsAllowed(scripts: readonly PackageScript[], allowScripts: boolean | undefined): void {
  if (!scripts.length || allowScripts === true) return;
  throw new PackageError(
    `The package carries JavaScript that runs in visitors' browsers: ${describePackageScripts(scripts)}. ` +
    'Review it, then repeat the request with allow_scripts: true only if you trust where it came from.',
    400, 'package_scripts_confirmation_required', { scripts: scripts.slice(0, 100) },
  );
}

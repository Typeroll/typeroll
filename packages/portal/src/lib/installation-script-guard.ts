// Executable code and Extension installation credentials.
//
// Code that runs in visitors' browsers stays with site administrators. The
// settings route refuses `scripts_head`, `scripts_body_end` and the cookie
// consent scripts for an installation credential (INSTALLATION_REFUSED in
// pages/api/v1/sites/[siteId]/settings.ts); this module applies the same rule
// to block code:
//
// - a block type's `script` (checked by the block type routes and the block
//   package import, see installationBlockTypeScriptRefused), and
// - block fields a block type declares as code (`BlockType.script_fields`,
//   such as the JavaScript of a `core/embed` block), wherever a block tree is
//   written: pages, partials, page templates, block templates, content type
//   templates and block type compositions.
//
// An installation credential may clear such a value and may write back a
// value the target already holds (a read-modify-write of a page that contains
// an administrator's Embed block). It may not add or change code. An
// Extension's own bundled component scripts (lib/extensions/assets.ts) are
// part of its reviewed package and are not affected.

import { fallBack } from './runtime/error-log';
import { buildCoreBlockRegistry, type BlockType } from '@typeroll/shared';
import { vstore } from './version-store';
import { readWorkingCopy } from './working-copy';

export const INSTALLATION_SCRIPT_REFUSAL =
  'Extension installation credentials cannot add or change executable code. A block type script and block fields ' +
  'that a block type declares as code (such as the JavaScript of an Embed block) stay with site administrators. ' +
  'Clearing an existing value, or writing back the value the target already holds, is allowed.';

type Resolve = (typeId: string) => BlockType | undefined;
type Ctx = { orgId: string; siteId: string; versionId: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** True when `value` holds code: non-blank text, or a responsive map with non-blank text. */
export function carriesCode(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.some(carriesCode);
  if (isRecord(value)) return Object.values(value).some(carriesCode);
  return false;
}

function codeKey(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Calls `visit` for every value in `input` that a block type declares as
 * code. A block with a known `type` is checked against that type's
 * declaration. Data without a resolvable type (a `{ block_id, data }` patch,
 * a `{ block_id, field, value }` responsive write) is checked against every
 * code field name any type on the site declares.
 */
export function forEachCodeValue(
  input: unknown,
  resolve: Resolve,
  codeFieldNames: ReadonlySet<string>,
  visit: (path: string, value: unknown) => void,
  path = '',
): void {
  if (Array.isArray(input)) {
    input.forEach((item, index) => forEachCodeValue(item, resolve, codeFieldNames, visit, `${path}/${index}`));
    return;
  }
  if (!isRecord(input)) return;
  const type = typeof input.type === 'string' ? resolve(input.type) : undefined;
  const fields: ReadonlySet<string> = type ? new Set(type.script_fields ?? []) : codeFieldNames;
  if (fields.size > 0) {
    if (isRecord(input.data)) {
      for (const field of fields) {
        if (carriesCode(input.data[field])) visit(`${path}/data/${field}`, input.data[field]);
      }
    }
    if (isRecord(input.route_overrides)) {
      for (const [route, override] of Object.entries(input.route_overrides)) {
        const data = isRecord(override) ? override.data_overrides : undefined;
        if (!isRecord(data)) continue;
        for (const field of fields) {
          if (carriesCode(data[field])) visit(`${path}/route_overrides/${route}/data_overrides/${field}`, data[field]);
        }
      }
    }
    if (!type && typeof input.field === 'string' && fields.has(input.field) && carriesCode(input.value)) {
      visit(`${path}/value`, input.value);
    }
  }
  for (const [key, value] of Object.entries(input)) {
    if (value && typeof value === 'object') forEachCodeValue(value, resolve, codeFieldNames, visit, `${path}/${key}`);
  }
}

let coreRegistry: Map<string, BlockType> | null = null;

async function siteResolver(ctx: Ctx): Promise<{ resolve: Resolve; codeFieldNames: Set<string> }> {
  coreRegistry ??= buildCoreBlockRegistry();
  const siteTypes = await vstore.blockTypes(ctx.orgId, ctx.siteId, ctx.versionId);
  const site = new Map(siteTypes.map((type) => [type.id, type]));
  const codeFieldNames = new Set<string>();
  for (const type of [...coreRegistry.values(), ...siteTypes]) for (const field of type.script_fields ?? []) codeFieldNames.add(field);
  return { resolve: (id) => coreRegistry!.get(id) ?? site.get(id), codeFieldNames };
}

const decode = (segment: string | undefined): string | null => {
  if (!segment) return null;
  try { return decodeURIComponent(segment); } catch { return null; }
};

/** The stored documents a write to `rest` (the path after the site segment) can change. */
async function currentTargets(ctx: Ctx, rest: string, body: unknown): Promise<unknown[]> {
  const parts = rest.split('/').filter(Boolean);
  const pageDocs = async (pageId: string) => [
    await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId),
    await readWorkingCopy(ctx, { kind: 'page', id: pageId }),
  ];
  const partialDocs = async (partialId: string) => [
    await vstore.partial(ctx.orgId, ctx.siteId, ctx.versionId, partialId),
    await readWorkingCopy(ctx, { kind: 'partial', id: partialId }),
  ];
  const [collection, first, second] = [parts[0], decode(parts[1]), decode(parts[2])];
  if (collection === 'pages' && first === 'batch-write' && Array.isArray(body)) {
    const ids = [...new Set(body.flatMap((item) => (isRecord(item) && typeof item.page_id === 'string' ? [item.page_id] : [])))];
    return (await Promise.all(ids.map(pageDocs))).flat();
  }
  if (collection === 'pages' && first) return pageDocs(first);
  if (collection === 'partials' && first) return partialDocs(first);
  if (collection === 'containers' && first && second) {
    if (first === 'page') return pageDocs(second);
    if (first === 'partial') return partialDocs(second);
    if (first === 'template') {
      const { loadContainer } = await import('./block-containers');
      return [await loadContainer({ kind: 'template', id: second }, ctx).then((loaded) => loaded.raw, () => null)];
    }
    return [];
  }
  if (collection === 'block-templates' && first) {
    const { readBlockTemplate } = await import('./block-templates-store');
    return [await readBlockTemplate(ctx, first).catch(fallBack('installation-script-guard/currentTargets/readBlockTemplate', null))];
  }
  if (collection === 'content-types' && first) return [await vstore.contentType(ctx.orgId, ctx.siteId, ctx.versionId, first)];
  if (collection === 'block-types' && first) return [await vstore.blockType(ctx.orgId, ctx.siteId, ctx.versionId, first)];
  return [];
}

/**
 * The JSON paths at which an installation credential's write would add or
 * change block code; empty when the write may proceed. `rest` is the path
 * after `/api/v1/sites/{siteId}`.
 */
export async function installationCodeWrites(ctx: Ctx, rest: string, body: unknown): Promise<string[]> {
  if (!body || typeof body !== 'object') return [];
  const { resolve, codeFieldNames } = await siteResolver(ctx);
  const submitted: Array<{ path: string; key: string }> = [];
  forEachCodeValue(body, resolve, codeFieldNames, (path, value) => submitted.push({ path, key: codeKey(value) }));
  if (submitted.length === 0) return [];
  const existing = new Set<string>();
  for (const doc of await currentTargets(ctx, rest, body)) {
    forEachCodeValue(doc, resolve, codeFieldNames, (_path, value) => existing.add(codeKey(value)));
  }
  return submitted.filter((entry) => !existing.has(entry.key)).map((entry) => entry.path || '/');
}

/**
 * The paths in a block package at which a type carries code: its `script`, or
 * a code field of a block in its composition. A package import creates or
 * replaces types, so any code in it counts as new.
 */
export async function installationPackageCodeWrites(
  ctx: Ctx,
  blocks: ReadonlyArray<{ block_type: BlockType }>,
): Promise<string[]> {
  const { resolve, codeFieldNames } = await siteResolver(ctx);
  const packaged = new Map(blocks.map(({ block_type }) => [block_type.name, block_type]));
  const resolveWithPackage: Resolve = (id) => resolve(id) ?? packaged.get(id);
  const refused: string[] = [];
  blocks.forEach(({ block_type }, index) => {
    if (carriesCode(block_type.script)) refused.push(`/blocks/${index}/block_type/script`);
    forEachCodeValue(block_type.composition, resolveWithPackage, codeFieldNames, (path) => refused.push(`/blocks/${index}/block_type/composition${path}`));
  });
  return refused;
}

/**
 * True when an installation credential's block type write would add or
 * change the type's `script`. Clearing it, or sending the stored script
 * unchanged, is allowed.
 */
export function installationBlockTypeScriptRefused(script: unknown, stored: { script?: string } | null | undefined): boolean {
  return carriesCode(script) && script !== (stored?.script ?? '');
}

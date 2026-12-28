// Pure helpers for showing block templates in the Global blocks page and in
// the editor's block library: kind, category grouping and where an imported
// template came from.

import type { BlockTemplate } from '@typeroll/shared';
import { words, type Words } from '../i18n/model-words';
import { BLOCK_TEMPLATES_ENGLISH } from '../i18n/shared/block-templates';

/** The words of the labels below; the content area's translator fits. English without one. */
export type BlockTemplateT = Words<typeof BLOCK_TEMPLATES_ENGLISH>;
const ENGLISH: BlockTemplateT = words(BLOCK_TEMPLATES_ENGLISH);

type TemplateLike = Pick<BlockTemplate, 'name' | 'kind' | 'category' | 'imported_from'>;

/** "Section" or "Block"; nothing for templates saved before kinds existed. */
export function templateKindLabel(template: Pick<BlockTemplate, 'kind'>, t: BlockTemplateT = ENGLISH): string | null {
  return template.kind === 'section' ? t('content.shared.block_templates.section') : template.kind === 'block' ? t('content.shared.block_templates.block') : null;
}

/** "From Acme Sections 1.2.0" for a template imported from a package. */
export function importedFromLabel(template: Pick<BlockTemplate, 'imported_from'>, t: BlockTemplateT = ENGLISH): string | null {
  const from = template.imported_from;
  if (!from?.package_name) return null;
  return t('content.shared.block_templates.from', { name: `${from.package_name}${from.version ? ` ${from.version}` : ''}` });
}

/** Templates grouped by category (alphabetical), uncategorized last; one unnamed group when none has a category. */
export function groupBlockTemplates<T extends TemplateLike>(templates: readonly T[]): Array<{ category: string | null; templates: T[] }> {
  const groups = new Map<string | null, T[]>();
  for (const template of templates) {
    const key = template.category?.trim() || null;
    groups.set(key, [...groups.get(key) ?? [], template]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([category, list]) => ({ category, templates: [...list].sort((a, b) => a.name.localeCompare(b.name)) }));
}

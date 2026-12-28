// Server side of ./block-labels: the person's block label table, read from
// the `blocks` catalogs. A page passes it to its editor component as a prop.
import { BLOCK_LABEL_PREFIX, blockLabelTable, type BlockLabelTable, type InterfaceLanguage } from '@typeroll/shared';
import { PORTAL_CATALOGS } from './index';

const tables = new Map<InterfaceLanguage, BlockLabelTable>();
const blocksOnly = (catalog: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(catalog).filter(([key]) => key.startsWith(BLOCK_LABEL_PREFIX)));

/** The block label table of a language for `blockLabels()`, or null for English: the definitions are English already. */
export function blockLabelTableFor(language: InterfaceLanguage): BlockLabelTable | null {
  if (language === 'en') return null;
  let table = tables.get(language);
  if (!table) {
    table = blockLabelTable(blocksOnly(PORTAL_CATALOGS.en), blocksOnly(PORTAL_CATALOGS[language]));
    tables.set(language, table);
  }
  return table;
}

// A category's own content on its archive page (render version 37): blocks
// above and below the list, edited with the block library, tree and
// inspector of the block editor (BlockTypeCompositionEditor without
// bindings). The list Page's layout stays shared by every category; these
// blocks show on the first page of this category's archive only. Saved
// through the taxonomy API (blocks_before, blocks_after), like the API and
// MCP tools.
import { useEffect, useMemo, useState } from 'react';
import { CORE_BLOCK_TYPES, type Block, type BlockType } from '@typeroll/shared';
import BlockTypeCompositionEditor from './BlockTypeCompositionEditor';
import { useContentT } from './content-i18n';
import { blockLabels, type BlockLabelTable } from '../i18n/block-labels';
import './BlockPageEditor.css';
import './BlockTypeBuilder.css';

type Place = 'blocks_before' | 'blocks_after';
export interface TermBlocks { blocks_before: Block[]; blocks_after: Block[] }

export default function TermBlocksEditor({ siteId, termLabel, initial, previewHref, busy, onSave, onCancel, blockLabels: labelTable }: {
  siteId: string;
  /** The built-in block types' words in the person's interface language (blockLabelTableFor()); English without it. */
  blockLabels?: BlockLabelTable | null;
  termLabel: string;
  initial: TermBlocks;
  /** The archive page in the site preview, as last saved. */
  previewHref: string;
  busy: boolean;
  onSave: (blocks: TermBlocks) => void;
  onCancel: () => void;
}) {
  const t = useContentT();
  const [types, setTypes] = useState<BlockType[] | null>(null);
  const [place, setPlace] = useState<Place>(initial.blocks_before.length || !initial.blocks_after.length ? 'blocks_before' : 'blocks_after');
  const [draft, setDraft] = useState<TermBlocks>(() => structuredClone(initial));
  useEffect(() => {
    fetch(`/api/sites/${siteId}/blocks/types`).then(response => response.ok ? response.json() : { block_types: [] })
      .then((body: { block_types?: BlockType[] }) => setTypes(body.block_types ?? [])).catch(() => setTypes([]));
  }, [siteId]);
  const registry = useMemo(() => {
    const map = new Map<string, BlockType>();
    for (const type of blockLabels(labelTable).types(CORE_BLOCK_TYPES)) map.set(type.id, type);
    for (const type of types ?? []) map.set(type.id, type);
    return map;
  }, [types, labelTable]);
  const changed = JSON.stringify(draft) !== JSON.stringify(initial);
  const tab = (key: Place, label: string) => (
    <button type="button" role="tab" aria-selected={place === key} onClick={() => setPlace(key)}>{label} ({draft[key].length})</button>
  );
  return <div className="taxonomy-editor__blocks" role="group" aria-label={t('content.fields.term_blocks.group_aria', { term: termLabel })}>
    <p className="muted text-sm">{t('content.fields.term_blocks.intro', { term: termLabel })}</p>
    {/* The block library, tree and inspector are styled for the dark builder surface. */}
    <div className="block-builder taxonomy-term-blocks__surface">
      <div className="bb-tabs" role="tablist" aria-label={t('content.fields.term_blocks.where_aria')}>
        {tab('blocks_before', t('content.fields.term_blocks.above'))}
        {tab('blocks_after', t('content.fields.term_blocks.below'))}
      </div>
      {types === null ? <p className="muted text-sm">{t('content.fields.term_blocks.loading')}</p> : <BlockTypeCompositionEditor key={place} siteId={siteId} composition={draft[place]} schema={[]} registry={registry}
        bindings={false} emptyHelp={t('content.fields.term_blocks.empty_help')}
        onChange={blocks => setDraft(current => ({ ...current, [place]: blocks }))} onSchemaChange={() => {}} />}
    </div>
    <div className="row" style={{ gap: 8 }}>
      <button type="button" className="btn btn--sm" disabled={busy || !changed} onClick={() => onSave(draft)}>{busy ? t('content.common.saving') : t('content.fields.term_blocks.save')}</button>
      <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>{changed ? t('content.fields.term_blocks.discard') : t('content.common.close')}</button>
      <a className="btn btn--ghost btn--sm" href={previewHref} target="_blank" rel="noopener noreferrer">{t('content.fields.term_blocks.preview_saved')}</a>
    </div>
  </div>;
}

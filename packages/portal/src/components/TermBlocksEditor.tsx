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
import './BlockPageEditor.css';
import './BlockTypeBuilder.css';

type Place = 'blocks_before' | 'blocks_after';
export interface TermBlocks { blocks_before: Block[]; blocks_after: Block[] }

export default function TermBlocksEditor({ siteId, termLabel, initial, previewHref, busy, onSave, onCancel }: {
  siteId: string;
  termLabel: string;
  initial: TermBlocks;
  /** The archive page in the site preview, as last saved. */
  previewHref: string;
  busy: boolean;
  onSave: (blocks: TermBlocks) => void;
  onCancel: () => void;
}) {
  const [types, setTypes] = useState<BlockType[] | null>(null);
  const [place, setPlace] = useState<Place>(initial.blocks_before.length || !initial.blocks_after.length ? 'blocks_before' : 'blocks_after');
  const [draft, setDraft] = useState<TermBlocks>(() => structuredClone(initial));
  useEffect(() => {
    fetch(`/api/sites/${siteId}/blocks/types`).then(response => response.ok ? response.json() : { block_types: [] })
      .then((body: { block_types?: BlockType[] }) => setTypes(body.block_types ?? [])).catch(() => setTypes([]));
  }, [siteId]);
  const registry = useMemo(() => {
    const map = new Map<string, BlockType>();
    for (const type of CORE_BLOCK_TYPES) map.set(type.id, type);
    for (const type of types ?? []) map.set(type.id, type);
    return map;
  }, [types]);
  const changed = JSON.stringify(draft) !== JSON.stringify(initial);
  const tab = (key: Place, label: string) => (
    <button type="button" role="tab" aria-selected={place === key} onClick={() => setPlace(key)}>{label} ({draft[key].length})</button>
  );
  return <div className="taxonomy-editor__blocks" role="group" aria-label={`Page content of ${termLabel}`}>
    <p className="muted text-sm">Shown on the first page of “{termLabel}”, above or below the list. The rest of the page is the list page’s layout, the same for every category.</p>
    {/* The block library, tree and inspector are styled for the dark builder surface. */}
    <div className="block-builder taxonomy-term-blocks__surface">
      <div className="bb-tabs" role="tablist" aria-label="Where the content shows">
        {tab('blocks_before', 'Content above the list')}
        {tab('blocks_after', 'Content below the list')}
      </div>
      {types === null ? <p className="muted text-sm">Loading blocks…</p> : <BlockTypeCompositionEditor key={place} siteId={siteId} composition={draft[place]} schema={[]} registry={registry}
        bindings={false} emptyHelp="Select a block under Structure to set its fields, or add one."
        onChange={blocks => setDraft(current => ({ ...current, [place]: blocks }))} onSchemaChange={() => {}} />}
    </div>
    <div className="row" style={{ gap: 8 }}>
      <button type="button" className="btn btn--sm" disabled={busy || !changed} onClick={() => onSave(draft)}>{busy ? 'Saving…' : 'Save page content'}</button>
      <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>{changed ? 'Discard changes' : 'Close'}</button>
      <a className="btn btn--ghost btn--sm" href={previewHref} target="_blank" rel="noopener noreferrer">Preview the saved page</a>
    </div>
  </div>;
}

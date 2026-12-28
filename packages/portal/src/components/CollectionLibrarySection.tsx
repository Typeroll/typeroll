// The organization collection inside the page editor's block library:
// sections, block templates and global blocks to insert into the page. The
// section appears only when the collection loads; the API answers 404 to
// people who may not use it, and the editor then shows nothing. It comes
// last in the library, after the blocks and the site's own templates; an
// entry the site also has by the same name says so on both cards instead of
// looking like a duplicate.

import { useEffect, useState } from 'react';
import {
  canInsertIntoPage, collectionApi, collectionKindLabel, collectionPageHref, filterEntries, groupEntries, insertedLine, publisherOf, shownEntry,
  type CollectionEntryView, type CollectionInsertResult, type SaveKind,
} from './collection-model';
import { packageApiError, postWithScriptConsent } from './package-import-model';
import { usePackageWords } from './package-words';
import { useContentT } from './content-i18n';

export interface EditorCollection {
  /** The entries, or null while loading or when the collection is not available. */
  entries: CollectionEntryView[] | null;
  /** Save an existing site item (a block template, global block…) to the collection. */
  save(kind: SaveKind, id: string, fields?: { name?: string; description?: string; category?: string }): Promise<CollectionEntryView>;
  /** Insert an entry into a page; resolves with the insert result. */
  /** `place` is the block to insert after, or a parent, slot and position as the editor's Insert place gives. */
  insertIntoPage(entryId: string, pageId: string, place?: string | null | { parent_id: string | null; slot_index?: number; position?: number }): Promise<CollectionInsertResult>;
}

/** Load the collection once for the editor; `entries` stays null on 404 or failure. */
export function useEditorCollection(siteId: string): EditorCollection {
  const pt = usePackageWords();
  const [entries, setEntries] = useState<CollectionEntryView[] | null>(null);
  const api = collectionApi(siteId);
  useEffect(() => {
    let live = true;
    fetch(api, { headers: { accept: 'application/json' } })
      .then(async response => {
        if (!response.ok) return;
        const body = await response.json().catch(() => null) as { entries?: unknown } | null;
        if (live && Array.isArray(body?.entries)) setEntries(body!.entries as CollectionEntryView[]);
      })
      .catch(() => { /* No collection: the editor shows none. */ });
    return () => { live = false; };
  }, [api]);

  return {
    entries,
    async save(kind, id, fields = {}) {
      const response = await fetch(`${api}/save`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, id, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => typeof value === 'string' && value.trim()).map(([key, value]) => [key, value!.trim()])) }),
      });
      const body = await response.json().catch(() => null) as { entry?: CollectionEntryView } | null;
      if (!response.ok || !body?.entry) throw new Error(packageApiError(body, response.status, 'Saving to the collection', pt).message);
      const entry = body.entry;
      setEntries(list => list ? [...list.filter(item => item.id !== entry.id), entry] : list);
      return entry;
    },
    async insertIntoPage(entryId, pageId, place) {
      // JavaScript in the entry is shown and allowed first (package_scripts_confirmation_required).
      const sent = await postWithScriptConsent(`${api}/${encodeURIComponent(entryId)}/insert`,
        { target: 'page', page_id: pageId, ...(typeof place === 'string' ? { after_block_id: place } : place ? placeFields(place) : {}) }, { words: pt });
      const response = sent.response;
      const body = sent.body as CollectionInsertResult | null;
      if (!response.ok || !body?.report) throw new Error(packageApiError(body, response.status, 'Inserting', pt).message);
      return body;
    },
  };
}

/** The site's own list an entry kind matches: block templates and sections are Templates. */
const siteListOf = (kind: CollectionEntryView['kind']): 'templates' | 'global_blocks' | null =>
  kind === 'section' || kind === 'block_template' ? 'templates' : kind === 'global_block' ? 'global_blocks' : null;
const nameKey = (name: string) => name.trim().toLocaleLowerCase();

export interface CollectionTwins {
  /** Names (lower case) of site templates that the collection also holds. */
  templates: ReadonlySet<string>;
  /** Names (lower case) of site global blocks that the collection also holds. */
  globalBlocks: ReadonlySet<string>;
  /** Per entry id, the note on the collection card. */
  entries: ReadonlyMap<string, string>;
}

/**
 * Site templates and global blocks that have a collection entry of the same
 * kind and name (typically saved from this site, or added to it from the
 * collection): both cards stay, each saying where the other one is.
 */
export function collectionTwins(entries: readonly CollectionEntryView[] | null, site: { templates: readonly string[]; globalBlocks: readonly string[] }): CollectionTwins {
  const siteNames = { templates: new Set(site.templates.map(nameKey)), global_blocks: new Set(site.globalBlocks.map(nameKey)) };
  const templates = new Set<string>();
  const globalBlocks = new Set<string>();
  const notes = new Map<string, string>();
  for (const entry of entries ?? []) {
    const list = siteListOf(entry.kind);
    const key = nameKey(entry.name);
    if (!list || !siteNames[list].has(key)) continue;
    (list === 'templates' ? templates : globalBlocks).add(key);
    notes.set(entry.id, list === 'templates' ? 'Also in this site’s Templates' : 'Also in this site’s Global blocks');
  }
  return { templates, globalBlocks, entries: notes };
}

/** Whether a site template or global block also has a card in the Collection. */
export const alsoInCollection = (names: ReadonlySet<string>, name: string) => names.has(nameKey(name));

function placeFields(place: { parent_id: string | null; slot_index?: number; position?: number }): Record<string, unknown> {
  return {
    ...(place.parent_id ? { parent_id: place.parent_id } : {}),
    ...(place.slot_index !== undefined ? { slot_index: place.slot_index } : {}),
    ...(place.position !== undefined ? { position: place.position } : {}),
  };
}

interface SectionProps {
  siteId: string;
  entries: CollectionEntryView[] | null;
  filter: string;
  /** Insert into the page being edited; resolves with the insert result. */
  onInsert: (entry: CollectionEntryView) => Promise<CollectionInsertResult>;
  headingStyle?: React.CSSProperties;
  /** Per entry id, a note that the site has the same item (collectionTwins). */
  twinNotes?: ReadonlyMap<string, string>;
}

/** The block library's Collection section. Renders nothing without entries to place. */
export function CollectionLibrarySection({ siteId, entries, filter, onInsert, headingStyle, twinNotes }: SectionProps) {
  const t = useContentT();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  if (!entries) return null;
  // Typeroll's built-ins are named in the person's language; what is inserted is the entry itself, by its id.
  const placeable = filterEntries(entries.filter(canInsertIntoPage).map(entry => shownEntry(entry, t)), { query: filter, source: 'all' }, t);
  if (!placeable.length && !message) return null;

  async function insert(entry: CollectionEntryView) {
    setBusy(entry.id);
    setMessage(null);
    try {
      const result = await onInsert(entry);
      setMessage({ text: insertedLine(entry.name, result.report, t) });
    } catch (caught) {
      setMessage({ text: caught instanceof Error ? caught.message : t('content.collection.error.insert'), error: true });
    } finally { setBusy(null); }
  }

  return (
    <div style={{ marginTop: '1rem' }} data-library-group="collection">
      <h4 style={headingStyle}>{t('content.collection.library.title')}</h4>
      <p className="block-library__hint">
        {t('content.collection.library.hint')}
        {' '}<a href={collectionPageHref(siteId)} style={{ color: 'inherit' }}>{t('content.collection.library.open')}</a>
      </p>
      {message && <p className="block-library__hint" role={message.error ? 'alert' : 'status'} style={message.error ? { color: '#fca5a5' } : undefined}>{message.text}</p>}
      {groupEntries(placeable, t).map(group => group.categories.map(category => (
        <div key={`${group.kind}:${category.category ?? ''}`} className="block-library__reusable">
          <span className="block-library__category">{group.label}{category.category ? ` · ${category.category}` : ''}</span>
          {category.entries.map(entry => {
            const publisher = publisherOf(entry.source);
            return (
              <button key={entry.id} type="button" className="block-library__item" disabled={Boolean(busy)} onClick={() => void insert(entry)} title={entry.description}>
                {entry.preview_url && <img src={entry.preview_url} alt="" loading="lazy" />}
                <strong>{entry.name}<em className="block-library__kind">{collectionKindLabel(entry.kind, 'one', t)}</em></strong>
                {entry.description && <span>{entry.description}</span>}
                {publisher && <span>{publisher.name}{publisher.verified ? ' ✓' : ''}</span>}
                {twinNotes?.get(entry.id) && <span className="block-library__twin">{siteListOf(entry.kind) === 'global_blocks' ? t('content.collection.library.twin_global_blocks') : siteListOf(entry.kind) === 'templates' ? t('content.collection.library.twin_templates') : twinNotes.get(entry.id)}</span>}
                {busy === entry.id && <span>{t('content.collection.inserting')}</span>}
              </button>
            );
          })}
        </div>
      )))}
    </div>
  );
}

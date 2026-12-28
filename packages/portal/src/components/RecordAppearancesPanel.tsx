import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { AppearancePlace, AppearanceReference, RecordAppearances } from '../lib/record-appearances';
import { englishContent, useContentLanguage, useContentT, type ContentT } from './content-i18n';

/** How a place shows the record, in the words of the editor. */
export function placeNote(place: AppearancePlace, kind: string, t: ContentT = englishContent, language: string = 'en'): string {
  const where = place.kind === 'page' ? ''
    : t(place.kind === 'template' ? 'content.editor.appearances.template_on' : 'content.editor.appearances.on', { count: place.pages_total, n: place.pages_total.toLocaleString(language) });
  const draft = place.kind === 'page' && place.pages[0]?.status !== 'published' ? t('content.editor.appearances.page_hidden') : '';
  const how = t(place.state === 'outside_limit' ? 'content.editor.appearances.outside_limit'
    : place.state === 'other_dates' ? 'content.editor.appearances.other_dates'
      : place.state === 'missing_image' ? 'content.editor.appearances.missing_image'
        : place.via === 'related' ? 'content.editor.appearances.via_related'
          : place.via === 'backlinks' ? 'content.editor.appearances.via_backlinks'
            : 'content.editor.appearances.in_list', { kind });
  return [where, draft, how].filter(Boolean).join(' ');
}

/** What stands above the list: whether the record is visible now, will be, or is nowhere. */
export function appearancesSummary(result: RecordAppearances, kind: string, t: ContentT = englishContent, language: string = 'en'): string {
  const shown = result.places.some(place => place.state === 'shown');
  const unread = result.complete ? '' : ` ${t('content.editor.appearances.unread', { count: result.pages_checked, n: result.pages_checked.toLocaleString(language), total: result.pages_total.toLocaleString(language) })}`;
  if (!result.places_total) return `${t('content.editor.appearances.none', { kind })}${unread}`;
  if (result.status !== 'published') return `${t('content.editor.appearances.not_visible', { kind })}${unread}`;
  return `${t(shown ? 'content.editor.appearances.shown' : 'content.editor.appearances.included_not_shown', { kind })}${unread}`;
}

function PageLinks({ place }: { place: AppearancePlace }) {
  const t = useContentT();
  if (place.kind === 'page') return null;
  return <span className="record-appearances__examples">{t('content.editor.appearances.for_example')}{' '}{place.pages.map((page, index) => <span key={page.page_id}>{index ? ', ' : ''}<a href={page.preview_path} target="_blank" rel="noopener">{page.title || page.address}</a></span>)}</span>;
}

function Place({ place, kind }: { place: AppearancePlace; kind: string }) {
  const t = useContentT();
  const language = useContentLanguage();
  const page = place.kind === 'page' ? place.pages[0] : undefined;
  return <li>
    {page ? <a className="record-appearances__link" href={page.preview_path} target="_blank" rel="noopener" title={t('content.editor.appearances.open_preview')}>{place.title || page.address}<ExternalLink size={13} aria-hidden="true" /></a>
      : <strong>{place.title}</strong>}
    {page && <span className="record-appearances__address">{page.address}</span>}
    <span className="record-appearances__note">{placeNote(place, kind, t, language)}</span>
    <PageLinks place={place} />
  </li>;
}

function Reference({ reference }: { reference: AppearanceReference }) {
  const t = useContentT();
  return <li>
    <a className="record-appearances__link" href={reference.editor_path}>{reference.title || reference.address || reference.page_id}</a>
    <span className="record-appearances__note">{t(reference.status === 'published' ? 'content.editor.appearances.reference' : 'content.editor.appearances.reference_hidden', { type: reference.content_type_label, field: reference.field_label })}</span>
  </li>;
}

/**
 * Where a record without a page of its own is shown. The same answer as
 * GET /pages/{pageId}/appearances and find_record_appearances. Read after the
 * form is shown, from the saved record.
 */
export default function RecordAppearancesPanel({ siteId, pageId, kind, savedAt }: { siteId: string; pageId: string; kind: string; savedAt?: string | null }) {
  const t = useContentT();
  const language = useContentLanguage();
  const [result, setResult] = useState<RecordAppearances | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setFailed(false);
    void (async () => {
      try {
        const response = await fetch(`/api/sites/${siteId}/pages/${encodeURIComponent(pageId)}/appearances`, { signal: abort.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setResult(await response.json());
      } catch { if (!abort.signal.aborted) setFailed(true); }
    })();
    return () => abort.abort();
  }, [siteId, pageId, savedAt, attempt]);

  return <section className="record-appearances" aria-labelledby="record-appearances-heading">
    <h3 id="record-appearances-heading">{t('content.editor.appearances.heading')}</h3>
    <div aria-live="polite">
      {failed ? <p role="alert">{t('content.editor.appearances.lookup_failed', { kind })}{' '}<button type="button" className="record-appearances__retry" onClick={() => setAttempt(value => value + 1)}>{t('content.common.try_again')}</button></p>
        : !result ? <p>{t('content.editor.appearances.looking', { kind })}</p>
          : <>
            <p>{appearancesSummary(result, kind, t, language)}</p>
            {result.places.length > 0 && <ul data-record-places>{result.places.map(place => <Place key={`${place.kind}:${place.id}`} place={place} kind={kind} />)}</ul>}
            {result.places_total > result.places.length && <p>{t('content.editor.appearances.more_places', { count: result.places_total - result.places.length, n: (result.places_total - result.places.length).toLocaleString(language) })}</p>}
            {result.referenced_by.length > 0 && <>
              <h4>{t('content.editor.appearances.refers', { kind })}</h4>
              <ul data-record-references>{result.referenced_by.map(reference => <Reference key={reference.page_id} reference={reference} />)}</ul>
              {result.referenced_by_total > result.referenced_by.length && <p>{t('content.editor.appearances.more', { n: (result.referenced_by_total - result.referenced_by.length).toLocaleString(language) })}</p>}
            </>}
          </>}
    </div>
  </section>;
}

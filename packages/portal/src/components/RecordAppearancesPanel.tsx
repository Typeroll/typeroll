import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { AppearancePlace, AppearanceReference, RecordAppearances } from '../lib/record-appearances';

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** How a place shows the record, in the words of the editor. */
export function placeNote(place: AppearancePlace, kind: string): string {
  const where = place.kind === 'page' ? ''
    : place.kind === 'template' ? `Template on ${count(place.pages_total, 'page', 'pages')}. `
      : `On ${count(place.pages_total, 'page', 'pages')}. `;
  const draft = place.kind === 'page' && place.pages[0]?.status !== 'published' ? 'Visitors do not see this page. ' : '';
  const how = place.state === 'outside_limit' ? `The list includes this ${kind}, but shows only the first ones in its order.`
    : place.state === 'other_dates' ? `The list shows only upcoming or only past dates, and this ${kind} is not among them now.`
      : place.state === 'missing_image' ? `The list shows logos, and this ${kind} has none.`
        : place.via === 'related' ? `Shown as related content, because the page refers to this ${kind}.`
          : place.via === 'backlinks' ? `Shown because this ${kind} refers to the page.`
            : 'Shown in a list.';
  return `${where}${draft}${how}`;
}

/** What stands above the list: whether the record is visible now, will be, or is nowhere. */
export function appearancesSummary(result: RecordAppearances, kind: string): string {
  const shown = result.places.some(place => place.state === 'shown');
  const unread = result.complete ? '' : ` Only ${count(result.pages_checked, 'page', 'pages')} of ${result.pages_total.toLocaleString('en')} were checked, so there may be more.`;
  if (!result.places_total) return `No list on a page shows this ${kind}. Add a list of its content type to a page to show it.${unread}`;
  if (result.status !== 'published') return `Visitors do not see this ${kind}. Once it is visible, it is shown here:${unread}`;
  return `${shown ? `Pages that show this ${kind}.` : `Lists include this ${kind}, but none of them shows it now.`}${unread}`;
}

function PageLinks({ place }: { place: AppearancePlace }) {
  if (place.kind === 'page') return null;
  return <span className="record-appearances__examples">For example {place.pages.map((page, index) => <span key={page.page_id}>{index ? ', ' : ''}<a href={page.preview_path} target="_blank" rel="noopener">{page.title || page.address}</a></span>)}</span>;
}

function Place({ place, kind }: { place: AppearancePlace; kind: string }) {
  const page = place.kind === 'page' ? place.pages[0] : undefined;
  return <li>
    {page ? <a className="record-appearances__link" href={page.preview_path} target="_blank" rel="noopener" title="Open the preview in a new tab">{place.title || page.address}<ExternalLink size={13} aria-hidden="true" /></a>
      : <strong>{place.title}</strong>}
    {page && <span className="record-appearances__address">{page.address}</span>}
    <span className="record-appearances__note">{placeNote(place, kind)}</span>
    <PageLinks place={place} />
  </li>;
}

function Reference({ reference }: { reference: AppearanceReference }) {
  return <li>
    <a className="record-appearances__link" href={reference.editor_path}>{reference.title || reference.address || reference.page_id}</a>
    <span className="record-appearances__note">{reference.content_type_label}, field {reference.field_label}{reference.status === 'published' ? '' : '. Visitors do not see it'}</span>
  </li>;
}

/**
 * Where a record without a page of its own is shown. The same answer as
 * GET /pages/{pageId}/appearances and find_record_appearances. Read after the
 * form is shown, from the saved record.
 */
export default function RecordAppearancesPanel({ siteId, pageId, kind, savedAt }: { siteId: string; pageId: string; kind: string; savedAt?: string | null }) {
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
    <h3 id="record-appearances-heading">Where it is shown</h3>
    <div aria-live="polite">
      {failed ? <p role="alert">Could not look up where this {kind} is shown. <button type="button" className="record-appearances__retry" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>
        : !result ? <p>Looking for lists that show this {kind}…</p>
          : <>
            <p>{appearancesSummary(result, kind)}</p>
            {result.places.length > 0 && <ul data-record-places>{result.places.map(place => <Place key={`${place.kind}:${place.id}`} place={place} kind={kind} />)}</ul>}
            {result.places_total > result.places.length && <p>And {count(result.places_total - result.places.length, 'more place', 'more places')}.</p>}
            {result.referenced_by.length > 0 && <>
              <h4>Refers to this {kind}</h4>
              <ul data-record-references>{result.referenced_by.map(reference => <Reference key={reference.page_id} reference={reference} />)}</ul>
              {result.referenced_by_total > result.referenced_by.length && <p>And {(result.referenced_by_total - result.referenced_by.length).toLocaleString('en')} more.</p>}
            </>}
          </>}
    </div>
  </section>;
}

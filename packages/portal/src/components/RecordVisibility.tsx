import { useEffect, useId, useState } from 'react';
import { recordStatusOptions } from './PublishMenu';
import { unsavedMessage, visibilityMessage, visibleTime, type Visibility } from '../lib/visibility';

/** What the next step does: showing a draft, or saving what visitors see. */
function help(status: string, live: boolean): string {
  if (status === 'published') return live ? 'Every save reaches visitors within about a minute, without publishing the site.' : 'Every save waits until the site is published.';
  if (status === 'unlisted') return 'No list shows an unlisted record.';
  return live ? 'Choose Visible to show it to visitors within about a minute, without publishing the site.' : 'Choose Visible to include it when the site is published.';
}

/**
 * The first question of a record without a page of its own: do visitors see
 * it? The choice applies at once, with any unsaved changes, as in the menu
 * for the site. Below it stands what visitors see now, never what is hoped.
 */
export default function RecordVisibility({ status, visibility, hasUnsaved, busy, canWrite, onChange, onRetry, retrying }: {
  status: string; visibility: Visibility | null; hasUnsaved: boolean; busy: boolean; canWrite: boolean;
  onChange: (status: string) => void; onRetry: () => void; retrying: boolean;
}) {
  const id = useId();
  const [local, setLocal] = useState(false);
  useEffect(() => { setLocal(true); }, []);
  const live = visibility?.live_on_save === true;
  return <section className="record-visibility" aria-labelledby={`${id}-label`} data-state={visibility?.state ?? 'unknown'}>
    <label id={`${id}-label`} htmlFor={id}>Visibility</label>
    <select id={id} value={status} disabled={busy || !canWrite} aria-describedby={`${id}-now ${id}-help`} onChange={event => onChange(event.target.value)}>
      {recordStatusOptions(live).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
    <div id={`${id}-now`} role="status" className="record-visibility__now">
      {visibility && <p>{hasUnsaved ? unsavedMessage(visibility) : visibilityMessage(visibility, { time: local ? visibleTime : undefined, brief: true })}</p>}
    </div>
    {visibility?.problem && canWrite && <button type="button" onClick={onRetry} disabled={retrying}>{retrying ? 'Trying again…' : 'Try again'}</button>}
    <p id={`${id}-help`} className="record-visibility__help">{help(status, live)}{hasUnsaved ? ' Choosing another visibility saves your changes too.' : ''}</p>
  </section>;
}

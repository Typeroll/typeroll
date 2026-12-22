// Records from a source outside the site: the editor fetches, looks through
// what is new and what the source says differently, and decides. Nothing here
// is visible to anyone before "Show on the site", and no proposal is used
// before the editor chooses it.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MAX_PER_REQUEST, type ContentSourceView, type SourceFieldView, type SourceProposalView, type SourceResult } from '../lib/app-content/view';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { visibilityShort, visibleTime } from '../lib/visibility';
import './AppPages.css';

type Action = 'fetch' | 'accept' | 'show';
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** The address the button on a list leads to: the page then fetches at once. */
const START = '#fetch';

export default function ContentSource({ siteId, initial }: { siteId: string; initial: ContentSourceView }) {
  const [view, setView] = useState(initial), [busy, setBusy] = useState<Action | null>(null), [error, setError] = useState('');
  const [results, setResults] = useState<SourceResult[] | null>(null), [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [local, setLocal] = useState(false), feedback = useRef<HTMLDivElement>(null), started = useRef(false);
  const when = (iso: string) => local ? visibleTime(iso) : iso.slice(0, 16).replace('T', ' ');

  async function request(action: Action, body?: object): Promise<ContentSourceView> {
    let response: Response;
    try { response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/content-sources/${encodeURIComponent(view.id)}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }); }
    catch { throw new Error('The connection was lost. Read the page again to see what was done.'); }
    const answer = await response.json().catch(() => ({})) as { content_source?: ContentSourceView; error?: string };
    if (!response.ok || !answer.content_source) throw new Error(answer.error ?? `It did not work (${response.status}).`);
    return answer.content_source;
  }
  /** Many records go in several requests, so what was done is known also when one of them fails. */
  async function run(action: Action, bodies: object[]) {
    setBusy(action); setError(''); setResults(null);
    const done: SourceResult[] = [];
    try {
      for (const body of bodies) { const next = await request(action, body); done.push(...next.results ?? []); setView(next); }
      setChosen(new Set());
    } catch (problem) { setError((problem as Error).message); }
    finally { setBusy(null); setResults(done.length || action === 'fetch' ? done : null); window.setTimeout(() => feedback.current?.focus(), 0); }
  }
  const parts = (ids: string[], key: string) => Array.from({ length: Math.ceil(ids.length / MAX_PER_REQUEST) }, (_, index) => ({ [key]: ids.slice(index * MAX_PER_REQUEST, (index + 1) * MAX_PER_REQUEST) }));
  const fetchNow = () => run('fetch', [{}]);
  async function removeDrafts(ids: string[]) {
    if (await confirmInPage(dangerConfirmation(`Remove ${count(ids.length, 'draft', 'drafts')}?`, `You are not asked again until ${view.source_name} says something else. You find them under “Turned down”.`, 'Remove'))) await run('accept', parts(ids, 'decline_records'));
  }

  useEffect(() => {
    setLocal(true);
    if (window.location.hash !== START || started.current) return;
    started.current = true;
    // A reload must not ask the source again.
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    if (view.can_edit) void fetchNow();
  }, []);

  const toggle = (key: string) => setChosen(current => { const next = new Set(current); if (!next.delete(key)) next.add(key); return next; });
  const selection = (kind: string, ids: string[]) => {
    const keys = ids.map(id => `${kind}:${id}`), picked = ids.filter(id => chosen.has(`${kind}:${id}`)), all = picked.length === ids.length;
    return { picked, all, toggleAll: () => setChosen(current => { const next = new Set(current); for (const key of keys) if (all) next.delete(key); else next.add(key); return next; }) };
  };
  const of = (kind: SourceProposalView['kind']) => view.proposals.filter(proposal => proposal.kind === kind);
  const ready = view.drafts.filter(draft => !draft.unsaved_changes);
  const drafts = selection('draft', ready.map(draft => draft.record_id)), changed = of('changed'), changes = selection('change', changed.map(proposal => proposal.id));
  const locked = !view.can_edit || busy !== null, source = view.source_name;
  const failed = results?.filter(result => result.result === 'failed') ?? [], toCheck = [...new Set(results?.flatMap(result => result.warnings?.map(warning => `“${result.title}”: ${warning}`) ?? []) ?? [])], ok = results?.filter(result => result.result !== 'failed') ?? [];

  return <div className="app-page source" data-source-state={view.state}>
    <section className="app-page__section">
      <p className="muted">{view.fetched_at ? `Last fetched ${when(view.fetched_at)}.` : 'Nothing is fetched yet.'} Fetching changes nothing that visitors see.</p>
      {view.why_not && <p className="app-page__problem">{view.why_not}</p>}
      <div className="source__buttons"><button type="button" className="btn" disabled={locked} onClick={() => void fetchNow()}>{busy === 'fetch' ? 'Fetching…' : view.action_label}</button></div>
    </section>

    <div ref={feedback} tabIndex={-1} aria-live="polite" className="app-page__section" data-source-feedback>
      {error && <p className="app-page__problem">{error}</p>}
      {!error && view.problem && <p className="app-page__problem"><strong>{view.problem.message}</strong> {view.problem.what_to_do}</p>}
      {ok.length > 0 && <div className="app-page__done"><strong>{summary(ok)}</strong>{shown(ok).length > 0 && <ul>{shown(ok).map(text => <li key={text}>{text}</li>)}</ul>}</div>}
      {failed.length > 0 && <div className="app-page__problem"><strong>Not done for {count(failed.length, 'record', 'records')}</strong><ul>{failed.map((result, index) => <li key={index}>“{result.title}”: {result.message}{result.needs?.length ? <> <button type="button" className="btn btn--secondary btn--sm" disabled={locked} aria-label={`Show ${[...result.needs.map(need => need.title), result.title].join(' and ')}`} onClick={() => void run('show', [{ record_ids: [...result.needs!.map(need => need.record_id), result.record_id] }])}>{result.needs.length === 1 ? 'Show both' : `Show all ${result.needs.length + 1}`}</button></> : null}</li>)}</ul></div>}
      {toCheck.length > 0 && <div className="app-page__warnings"><strong>Worth a look</strong><ul>{toCheck.map(text => <li key={text}>{text}</li>)}</ul></div>}
      {results && !results.length && !view.problem && !error && <p className="app-page__done">Fetched. {changed.length || of('question').length ? 'There are changes to look at.' : 'Nothing new.'}</p>}
      {view.expired && <p className="app-page__problem">The proposals are more than a day old. Fetch again before you use them.</p>}
    </div>

    {view.drafts.length > 0 && <section className="app-page__section" aria-labelledby="source-new" data-source-section="drafts">
      <div className="app-page__head"><h2 id="source-new">New ({view.drafts.length})</h2>{ready.length > 1 && <button type="button" className="btn btn--secondary btn--sm" disabled={locked} onClick={drafts.toggleAll}>{drafts.all ? 'Choose none' : 'Choose all'}</button>}</div>
      <p className="muted">Drafts. Visitors do not see them yet.</p>
      <ul className="app-page__cards">{view.drafts.map(draft => <li className="app-page__card" key={draft.record_id} data-record={draft.record_id}>
        <Choice label={draft.title} checked={chosen.has(`draft:${draft.record_id}`)} disabled={locked || draft.unsaved_changes} onChange={() => toggle(`draft:${draft.record_id}`)}>
          <span className="source__facts">{draft.fields.map(field => <span key={field.label}>{field.label}: {field.text}</span>)}</span>
          {draft.note && <span className="source__note">{draft.note}</span>}
          {draft.unsaved_changes && <span className="source__facts">Has unsaved changes. Open it and save them first.</span>}
        </Choice>
        {draft.editor_path && <a className="source__open" href={draft.editor_path} aria-label={`Open ${draft.title}`}>Open and change</a>}
      </li>)}</ul>
      <div className="source__bar"><button type="button" className="btn" disabled={locked || !drafts.picked.length} onClick={() => void run('show', parts(drafts.picked, 'record_ids'))}>{busy === 'show' ? 'Showing…' : `Show on the site (${drafts.picked.length})`}</button><button type="button" className="btn btn--secondary" disabled={locked || !drafts.picked.length} onClick={() => void removeDrafts(drafts.picked)}>Remove ({drafts.picked.length})</button></div>
    </section>}

    {changed.length > 0 && <section className="app-page__section" aria-labelledby="source-changed" data-source-section="changed">
      <div className="app-page__head"><h2 id="source-changed">Changed ({changed.length})</h2>{changed.length > 1 && <button type="button" className="btn btn--secondary btn--sm" disabled={locked} onClick={changes.toggleAll}>{changes.all ? 'Choose none' : 'Choose all'}</button>}</div>
      <p className="muted">Nothing changes on the site until you use the new values.</p>
      <ul className="app-page__cards">{changed.map(proposal => <li className="app-page__card" key={proposal.id} data-proposal={proposal.kind} data-problem={proposal.problem ? '' : undefined}>
        <Choice label={proposal.title} checked={chosen.has(`change:${proposal.id}`)} disabled={locked || view.expired} onChange={() => toggle(`change:${proposal.id}`)}>
          <span className="source__facts">{proposal.status === 'published' ? 'Visitors see this record' : 'Draft'}</span>
        </Choice>
        <Problem proposal={proposal} /><Fields fields={proposal.fields} source={source} /><Open proposal={proposal} />
      </li>)}</ul>
      <div className="source__bar"><button type="button" className="btn" disabled={locked || view.expired || !changes.picked.length} onClick={() => void run('accept', parts(changes.picked, 'use'))}>{busy === 'accept' ? 'Saving…' : `Use the new values (${changes.picked.length})`}</button><button type="button" className="btn btn--secondary" disabled={locked || view.expired || !changes.picked.length} onClick={() => void run('accept', parts(changes.picked, 'decline'))}>Don’t ask again ({changes.picked.length})</button></div>
    </section>}

    {of('question').length > 0 && <section className="app-page__section" aria-labelledby="source-questions" data-source-section="questions">
      <h2 id="source-questions">Is this the same? ({of('question').length})</h2>
      <p className="muted">You made these records yourself. They stay as they are unless you say otherwise.</p>
      <ul className="app-page__cards">{of('question').map(proposal => <li className="app-page__card" key={proposal.id} data-proposal="question" data-problem={proposal.problem ? '' : undefined}>
        <h3>{proposal.title}</h3>
        <Problem proposal={proposal} />
        {proposal.fields.length ? <Fields fields={proposal.fields} source={source} /> : <p>Both say the same.</p>}
        <div className="source__buttons">
          <button type="button" className="btn" disabled={locked || view.expired} aria-label={`Keep mine: ${proposal.title}`} onClick={() => void run('accept', [{ keep: [proposal.id] }])}>Keep mine</button>
          <button type="button" className="btn btn--secondary" disabled={locked || view.expired} aria-label={`Use the source's data for ${proposal.title}`} onClick={() => void run('accept', [{ use: [proposal.id] }])}>Use the source’s data for this one</button>
          <button type="button" className="btn btn--secondary" disabled={locked || view.expired} aria-label={`They are two different ones: ${proposal.title}`} onClick={() => void run('accept', [{ separate: [proposal.id] }])}>They are two different ones</button>
        </div>
        <Open proposal={proposal} />
      </li>)}</ul>
    </section>}

    {([['new', 'Not added yet', 'Add as drafts'], ['removed', 'You deleted these', 'Add again as drafts']] as const).map(([kind, title, label]) => of(kind).length > 0 && <Waiting key={kind} title={`${title} (${of(kind).length})`} label={label} proposals={of(kind)} open={kind === 'new'}
      disabled={locked || view.expired} pick={selection(kind, of(kind).map(proposal => proposal.id))} chosen={id => chosen.has(`${kind}:${id}`)} toggle={id => toggle(`${kind}:${id}`)} run={ids => void run('accept', parts(ids, 'use'))} decline={ids => void run('accept', parts(ids, 'decline'))} />)}

    {view.your_changes.length > 0 && <details data-source-section="your-changes"><summary>Your changes stay ({view.your_changes.length})</summary>
      <ul className="app-page__cards">{view.your_changes.map(record => <li className="app-page__card" key={record.record_id}><h3>{record.title}</h3><Fields fields={record.fields} source={source} />{record.editor_path && <a className="source__open" href={record.editor_path} aria-label={`Open ${record.title}`}>Open</a>}</li>)}</ul>
    </details>}
    {view.keep_mine.length > 0 && <details data-source-section="keep-mine"><summary>Kept as yours ({view.keep_mine.length})</summary>
      <ul className="app-page__cards">{view.keep_mine.map(record => <li className="app-page__card" key={record.source_id}><h3>{record.title}</h3><div className="source__buttons"><button type="button" className="btn btn--secondary" disabled={locked} aria-label={`Ask again about ${record.title}`} onClick={() => void run('accept', [{ ask_again: [record.source_id] }])}>Ask again</button></div></li>)}</ul>
    </details>}

    {view.declined.length > 0 && <details data-source-section="declined"><summary>Turned down ({view.declined.length})</summary>
      <p className="muted">They come back when {source} says something else.</p>
      <ul className="app-page__cards">{view.declined.map(record => <li className="app-page__card" key={record.source_id}><h3>{record.title}</h3>
        {record.kind === 'changed' ? <Fields fields={record.fields} source={source} /> : <span className="source__facts">{record.fields.filter(field => field.name !== 'title').slice(0, 6).map(field => <span key={field.name}>{field.label}: {field.theirs_text}</span>)}</span>}
        <div className="source__buttons"><button type="button" className="btn btn--secondary" disabled={locked} aria-label={`Ask again about ${record.title}`} onClick={() => void run('accept', [{ ask_again: [record.source_id] }])}>Ask again</button></div>
      </li>)}</ul>
    </details>}

    {view.warnings.length > 0 && <div className="app-page__warnings"><h2>To check</h2><ul>{view.warnings.map((warning, index) => <li key={index}>{warning.message}</li>)}</ul></div>}
    {(view.report || view.counts.unchanged > 0) && view.fetched_at && <section className="app-page__section">
      {view.counts.unchanged > 0 && <p className="muted">{count(view.counts.unchanged, 'record says', 'records say')} what {source} says.</p>}
      {view.counts.not_listed > 0 && <p className="muted">{view.counts.not_listed} more did not fit here. Fetch again when these are done.</p>}
      {view.report && <details><summary>What the app says</summary><p className="source__report">{view.report}</p></details>}
    </section>}
  </div>;
}

function summary(results: SourceResult[]): string {
  const words: Array<[SourceResult['result'], string]> = [['added', 'added as drafts'], ['updated', 'updated'], ['shown', 'made visible'], ['already_visible', 'visible already'], ['kept', 'kept as yours'], ['declined', 'turned down'], ['asked_again', 'asked about again at the next fetch']];
  return `${words.flatMap(([result, text]) => { const n = results.filter(entry => entry.result === result).length; return n ? [`${n} ${text}`] : []; }).join(', ')}.`;
}
/** What visitors see now, once per answer: a list may update at once, a page waits for a publication. */
function shown(results: SourceResult[]): string[] {
  const texts = new Map<string, number>();
  for (const { result, visibility } of results) if (visibility && (result === 'shown' || (result === 'updated' && visibility.record.status === 'published'))) { const text = visibilityShort(visibility, visibleTime); texts.set(text, (texts.get(text) ?? 0) + 1); }
  return [...texts].map(([text, n]) => texts.size > 1 ? `${n}: ${text}` : text);
}

function Choice({ label, checked, disabled, onChange, children }: { label: string; checked: boolean; disabled: boolean; onChange: () => void; children?: ReactNode }) {
  return <label className="source__choice"><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={onChange} /><span><span className="source__title">{label}</span>{children}</span></label>;
}
const Problem = ({ proposal }: { proposal: SourceProposalView }) => <>{proposal.problem && <p className="records-field__error">{proposal.problem}</p>}{proposal.note && <p className="muted text-sm">{proposal.note}</p>}</>;
const Open = ({ proposal }: { proposal: SourceProposalView }) => proposal.editor_path ? <a className="source__open" href={proposal.editor_path} aria-label={`Open ${proposal.title}`}>Open</a> : null;
const Fields = ({ fields, source }: { fields: SourceFieldView[]; source: string }) => <dl className="source__fields">{fields.map(field => <div className="source__field" key={field.name} data-field={field.name} data-stays={field.stays ? '' : undefined}>
  <dt>{field.label}</dt><dd><span>On the site</span>{field.yours_text || 'Empty'}</dd><dd><span>From {source}</span>{field.theirs_text || 'Empty'}</dd>
  {field.stays && <dd className="source__stays">You changed this, so yours stays.</dd>}
</div>)}</dl>;

function Waiting({ title, label, proposals, open, disabled, pick, chosen, toggle, run, decline }: { title: string; label: string; proposals: SourceProposalView[]; open: boolean; disabled: boolean; pick: { picked: string[]; all: boolean; toggleAll: () => void }; chosen: (id: string) => boolean; toggle: (id: string) => void; run: (ids: string[]) => void; decline: (ids: string[]) => void }) {
  return <details open={open} data-source-section={proposals[0]!.kind}><summary>{title}</summary>
    <div className="app-page__section">
      {proposals.length > 1 && <div><button type="button" className="btn btn--secondary btn--sm" disabled={disabled} onClick={pick.toggleAll}>{pick.all ? 'Choose none' : 'Choose all'}</button></div>}
      <ul className="app-page__cards">{proposals.map(proposal => <li className="app-page__card" key={proposal.id} data-problem={proposal.problem ? '' : undefined}>
        <Choice label={proposal.title} checked={chosen(proposal.id)} disabled={disabled} onChange={() => toggle(proposal.id)}><span className="source__facts">{proposal.fields.filter(field => field.name !== 'title').slice(0, 6).map(field => <span key={field.name}>{field.label}: {field.theirs_text}</span>)}</span></Choice>
        <Problem proposal={proposal} />
      </li>)}</ul>
      <div className="source__buttons"><button type="button" className="btn" disabled={disabled || !pick.picked.length} onClick={() => run(pick.picked)}>{label} ({pick.picked.length})</button><button type="button" className="btn btn--secondary" disabled={disabled || !pick.picked.length} onClick={() => decline(pick.picked)}>Don’t ask again ({pick.picked.length})</button></div>
    </div>
  </details>;
}

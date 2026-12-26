import { useEffect, useRef, useState } from 'react';
import type { AccessGroupMoveResult, SiteAccessGroupView } from '../lib/access-provider/site-groups';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { DEFAULT_GROUP_WORDS, titled, withArticle, type AccessGroupWords } from '../lib/access-provider/group-words';

interface Props {
  siteId: string;
  siteName: string;
  /**
   * The view read on the server; null when the access provider could not answer; undefined when it was not read
   * (the page opened on another section): the card reads it when it is first shown.
   */
  view?: SiteAccessGroupView | null;
  /** The provider's name, for the text ("Managed in …"); null when it does not say. */
  providerName: string | null;
  /** What the provider calls an access group; Core's own words without it. */
  words?: AccessGroupWords;
}

const read = (siteId: string): Promise<SiteAccessGroupView | null> =>
  fetch(`/api/sites/${encodeURIComponent(siteId)}/access-group`).then(res => res.ok ? res.json() as Promise<SiteAccessGroupView> : null).catch(() => null);
const date = (value: string) => new Date(value).toLocaleDateString('en-GB', { dateStyle: 'medium' });
const label = (id: string | null, names: Map<string, string>, words: AccessGroupWords) => id === null ? `the default ${words.singular}` : `“${names.get(id) ?? id}”`;

/**
 * Site settings › Access & AI › Access group: which access group of the access provider the Site is in, and
 * moving it to another one (POST /api/sites/{siteId}/access-group). The server checks the groups again with the
 * provider; this only offers the groups the person may move the Site to.
 */
export default function SiteAccessGroup({ siteId, siteName, view: initial, providerName, words: given }: Props) {
  const [view, setView] = useState<SiteAccessGroupView | null | undefined>(initial);
  const words = given ?? view?.label ?? DEFAULT_GROUP_WORDS;
  const [target, setTarget] = useState(initial?.targets[0]?.id ?? '');
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view !== undefined || !card.current) return;
    let done = false;
    const load = () => {
      if (done) return;
      done = true;
      read(siteId).then(fresh => { setView(fresh); setTarget(fresh?.targets[0]?.id ?? ''); });
    };
    if (typeof IntersectionObserver === 'undefined') { load(); return; }
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); load(); } });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [view, siteId]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const names = new Map<string, string>();
  for (const group of view?.targets ?? []) if (group.id) names.set(group.id, group.name);
  if (view?.access_group.id) names.set(view.access_group.id, view.access_group.name);

  async function move() {
    if (!view) return;
    const chosen = view.targets.find(group => (group.id ?? '') === target);
    if (!chosen) return;
    if (!await confirmInPage(dangerConfirmation(`Move ${siteName} to ${label(chosen.id, names, words)}?`, `The people there get access to it and the people who reach it only through “${view.access_group.name}” lose it.`, 'Move site'))) return;
    setBusy(true); setError(''); setNotice('');
    const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/access-group`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ access_group: chosen.id, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
    });
    const body = await response.json().catch(() => ({})) as Partial<AccessGroupMoveResult> & { error?: string };
    if (!response.ok) { setBusy(false); setError(body.error ?? 'The Site could not be moved.'); return; }
    // Read the Site again: what the person may do here can have changed with the group.
    const fresh = await read(siteId);
    setBusy(false);
    setReason('');
    setNotice(body.moved ? `Moved to ${body.access_group?.name ?? `the new ${words.singular}`}.` : 'The Site is already there.');
    if (fresh) { setView(fresh); setTarget(fresh.targets[0]?.id ?? ''); }
    else { setView(null); }
  }

  return (
    <div className="card stack" data-site-access-group ref={card}>
      <h2 style={{ fontSize: '1.125rem', margin: 0 }}>{titled(words.singular)}</h2>
      <p className="muted text-sm" style={{ margin: 0 }}>
        The people of a Site’s {words.singular} work on it{providerName ? `; ${words.plural} and their people are managed in ${providerName}` : ''}.
        Put a Site in {withArticle(words.singular)} of its own, such as a client’s, to give people access to this Site only.
      </p>
      {view === undefined ? (
        <p className="muted text-sm" role="status" style={{ margin: 0 }}>Reading the {words.singular}…</p>
      ) : !view ? (
        <p className="muted text-sm" role="status" style={{ margin: 0 }}>The {words.singular} cannot be read right now. Reload the page in a moment.</p>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            This Site is in <strong>{view.access_group.name}</strong>.
          </p>
          {view.can_move ? (
            <div className="stack" style={{ gap: '.5rem' }}>
              <div className="field">
                <label htmlFor="access-group-target">Move to</label>
                <select id="access-group-target" value={target} onChange={event => setTarget(event.currentTarget.value)} disabled={busy}>
                  {view.targets.map(group => <option key={group.id ?? ''} value={group.id ?? ''}>{group.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="access-group-reason">Reason (optional)</label>
                <input id="access-group-reason" maxLength={500} value={reason} onChange={event => setReason(event.currentTarget.value)} disabled={busy} />
              </div>
              <p className="muted text-sm" style={{ margin: 0 }}>
                Moving needs administrator rights in both {words.plural}. Published pages do not change.
              </p>
              <div><button type="button" className="btn btn--secondary" disabled={busy} onClick={move}>{busy ? 'Moving…' : 'Move Site'}</button></div>
            </div>
          ) : (
            <p className="muted text-sm" style={{ margin: 0 }}>
              {view.managed_by === 'core'
                ? 'Without an access provider every Site is in the default group.'
                : `You can move this Site only with administrator rights in its ${words.singular} and in another one.`}
            </p>
          )}
          {view.moves.length > 0 && (
            <div>
              <h3 style={{ fontSize: '1rem', margin: '0 0 .25rem' }}>Moves</h3>
              <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
                {view.moves.map(entry => (
                  <li key={entry.id} className="text-sm">
                    {date(entry.at)}: from {label(entry.from_group, names, words)} to {label(entry.to_group, names, words)}
                    <span className="muted"> by {entry.actor.kind === 'org_key' ? 'API key' : entry.actor.kind === 'system' ? 'Typeroll' : entry.actor.email ?? entry.actor.id}</span>
                    {entry.reason && <span className="muted"> · {entry.reason}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {error && <p role="alert" style={{ margin: 0, color: 'var(--color-danger)' }}>{error}</p>}
      {notice && <p role="status" style={{ margin: 0 }}>{notice}</p>}
    </div>
  );
}

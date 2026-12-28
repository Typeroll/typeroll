import { useEffect, useMemo, useRef, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import type { AccessGroupMoveResult, SiteAccessGroupView } from '../lib/access-provider/site-groups';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { DEFAULT_GROUP_WORDS, titled, withArticle, type AccessGroupWords } from '../lib/access-provider/group-words';
import { around } from '../i18n/around';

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
  /** The card's words in the person's interface language (labelsFor(language, 'site.settings.', 'site.common.')); English when left out. */
  labels?: Labels;
}

const read = (siteId: string): Promise<SiteAccessGroupView | null> =>
  fetch(`/api/sites/${encodeURIComponent(siteId)}/access-group`).then(res => res.ok ? res.json() as Promise<SiteAccessGroupView> : null).catch(() => null);
/** The provider's words Core has in every interface language; another word stays as the provider gives it. */
const KNOWN_WORDS: Record<string, 'workspace' | 'access_group'> = { workspace: 'workspace', 'access group': 'access_group' };

/**
 * Site settings › Access & AI › Access group: which access group of the access provider the Site is in, and
 * moving it to another one (POST /api/sites/{siteId}/access-group). The server checks the groups again with the
 * provider; this only offers the groups the person may move the Site to.
 */
export default function SiteAccessGroup({ siteId, siteName, view: initial, providerName, words: given, labels }: Props) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const inEnglish = !labels || labels.language === 'en';
  const date = (value: string) => new Date(value).toLocaleDateString(inEnglish ? 'en-GB' : labels!.language, { dateStyle: 'medium' });
  const [view, setView] = useState<SiteAccessGroupView | null | undefined>(initial);
  const provided = given ?? view?.label ?? DEFAULT_GROUP_WORDS;
  // In English the provider's own words, as before; in another language Core's word for a workspace or an access group.
  const known = inEnglish ? undefined : KNOWN_WORDS[provided.singular.toLowerCase()];
  const words: AccessGroupWords = known
    ? { singular: t(`site.settings.access_group.word.${known}.singular`), plural: t(`site.settings.access_group.word.${known}.plural`) }
    : provided;
  /** The word where a sentence puts a Site in a group of its own: "a workspace", "en egen arbetsyta". */
  const ownGroup = known ? t(`site.settings.access_group.word.${known}.own`) : inEnglish ? withArticle(words.singular) : `“${words.singular}”`;
  const label = (id: string | null, names: Map<string, string>) => id === null ? t('site.settings.access_group.default_label', { group: words.singular }) : `“${names.get(id) ?? id}”`;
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

  const inGroup = around(t('site.settings.access_group.in_group'), 'name');

  async function move() {
    if (!view) return;
    const chosen = view.targets.find(group => (group.id ?? '') === target);
    if (!chosen) return;
    if (!await confirmInPage(dangerConfirmation(t('site.settings.access_group.confirm_title', { site: siteName, target: label(chosen.id, names) }), t('site.settings.access_group.confirm_text', { name: view.access_group.name }), t('site.settings.access_group.confirm_button')))) return;
    setBusy(true); setError(''); setNotice('');
    const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/access-group`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ access_group: chosen.id, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
    });
    const body = await response.json().catch(() => ({})) as Partial<AccessGroupMoveResult> & { error?: string };
    if (!response.ok) { setBusy(false); setError(body.error ?? t('site.settings.access_group.move_failed')); return; }
    // Read the Site again: what the person may do here can have changed with the group.
    const fresh = await read(siteId);
    setBusy(false);
    setReason('');
    setNotice(!body.moved ? t('site.settings.access_group.already') : body.access_group?.name ? t('site.settings.access_group.moved', { name: body.access_group.name }) : t('site.settings.access_group.moved_new', { group: words.singular }));
    if (fresh) { setView(fresh); setTarget(fresh.targets[0]?.id ?? ''); }
    else { setView(null); }
  }

  return (
    <div className="card stack" data-site-access-group ref={card}>
      <h2 style={{ fontSize: '1.125rem', margin: 0 }}>{titled(words.singular)}</h2>
      <p className="muted text-sm" style={{ margin: 0 }}>
        {providerName
          ? t('site.settings.access_group.intro_managed', { group: words.singular, groups: words.plural, provider: providerName, a_group: ownGroup })
          : t('site.settings.access_group.intro', { group: words.singular, a_group: ownGroup })}
      </p>
      {view === undefined ? (
        <p className="muted text-sm" role="status" style={{ margin: 0 }}>{t('site.settings.access_group.reading', { group: words.singular })}</p>
      ) : !view ? (
        <p className="muted text-sm" role="status" style={{ margin: 0 }}>{t('site.settings.access_group.unreadable', { group: words.singular })}</p>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            {inGroup[0]}<strong>{view.access_group.name}</strong>{inGroup[1]}
          </p>
          {view.can_move ? (
            <div className="stack" style={{ gap: '.5rem' }}>
              <div className="field">
                <label htmlFor="access-group-target">{t('site.settings.access_group.move_to')}</label>
                <select id="access-group-target" value={target} onChange={event => setTarget(event.currentTarget.value)} disabled={busy}>
                  {view.targets.map(group => <option key={group.id ?? ''} value={group.id ?? ''}>{group.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="access-group-reason">{t('site.settings.access_group.reason')}</label>
                <input id="access-group-reason" maxLength={500} value={reason} onChange={event => setReason(event.currentTarget.value)} disabled={busy} />
              </div>
              <p className="muted text-sm" style={{ margin: 0 }}>
                {t('site.settings.access_group.move_help', { groups: words.plural })}
              </p>
              <div><button type="button" className="btn btn--secondary" disabled={busy} onClick={move}>{busy ? t('site.settings.access_group.moving') : t('site.settings.access_group.move_site')}</button></div>
            </div>
          ) : (
            <p className="muted text-sm" style={{ margin: 0 }}>
              {view.managed_by === 'core'
                ? t('site.settings.access_group.core_note')
                : t('site.settings.access_group.cannot_move', { group: words.singular })}
            </p>
          )}
          {view.moves.length > 0 && (
            <div>
              <h3 style={{ fontSize: '1rem', margin: '0 0 .25rem' }}>{t('site.settings.access_group.moves')}</h3>
              <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
                {view.moves.map(entry => (
                  <li key={entry.id} className="text-sm">
                    {t('site.settings.access_group.move_entry', { date: date(entry.at), from: label(entry.from_group, names), to: label(entry.to_group, names) })}
                    <span className="muted">{t('site.settings.access_group.by', { actor: entry.actor.kind === 'org_key' ? t('site.settings.access_group.api_key') : entry.actor.kind === 'system' ? 'Typeroll' : entry.actor.email ?? entry.actor.id })}</span>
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

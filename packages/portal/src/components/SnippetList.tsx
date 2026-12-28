// The site's live snippets: a list with who changed each last and whether it
// updates live, a form for a new snippet, and an explanation when there are
// none yet.

import { useEffect, useId, useState } from 'react';
import { Info, Plus, Radio } from 'lucide-react';
import { MAX_SNIPPETS, type Snippet, type SnippetError, type SnippetKind } from '@typeroll/shared';
import { describeUpdated, kindLabel, liveSupported, newSnippet, suggestSnippetId } from './snippet-model';
import { englishContent, useContentT, withContentLabels, type ContentKey, type ContentT } from './content-i18n';
import { richLabel } from './rich-label';
import { SNIPPETS_CSS } from './snippet-styles';

export interface LiveSupport { supported?: boolean; base_url?: string | null; reason?: string }

interface Props {
  siteId: string;
  canEdit: boolean;
  /** Server-loaded list; without it the page loads it itself. */
  initial?: { snippets: Snippet[]; live: LiveSupport } | null;
}

const KIND_HELP: Record<SnippetKind, ContentKey> = {
  text: 'content.snippets.kind_help.text',
  html: 'content.snippets.kind_help.html',
  dated: 'content.snippets.kind_help.dated',
};

/** The message when live updating is off for the site. */
export function liveNotice(live: LiveSupport | null | undefined, t: ContentT = englishContent): string | null {
  if (!live || liveSupported(live)) return null;
  const reason = live.reason ? `${live.reason.replace(/\.?\s*$/, '.')} ` : '';
  return `${t('content.snippets.list.live_off')} ${reason}${t('content.snippets.list.live_next')}`;
}

function SnippetList({ siteId, canEdit, initial }: Props) {
  const t = useContentT();
  const api = `/api/sites/${encodeURIComponent(siteId)}/snippets`;
  const base = `/app/sites/${encodeURIComponent(siteId)}/snippets`;
  const domId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [data, setData] = useState(initial ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<SnippetKind>('dated');
  const [creating, setCreating] = useState(false);
  const [createErrors, setCreateErrors] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    fetch(api)
      .then(async (response) => {
        const body = await response.json().catch(() => ({})) as { snippets?: Snippet[]; live?: LiveSupport; error?: string };
        if (cancelled) return;
        if (!response.ok || !Array.isArray(body.snippets)) setLoadError(body.error ?? t('content.snippets.loading_failed_status', { status: response.status }));
        else setData({ snippets: body.snippets, live: body.live ?? { supported: true } });
      })
      .catch((error) => { if (!cancelled) setLoadError(error instanceof Error ? error.message : t('content.snippets.editor.loading_failed')); });
    return () => { cancelled = true; };
  }, [api, initial]);

  const snippets = [...(data?.snippets ?? [])].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const atLimit = snippets.length >= MAX_SNIPPETS;
  const notice = liveNotice(data?.live, t);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!name.trim() || atLimit) return;
    setCreating(true);
    setCreateErrors([]);
    const id = suggestSnippetId(name, snippets.map((snippet) => snippet.id));
    try {
      const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newSnippet(id, name, kind)) });
      const body = await response.json().catch(() => ({})) as { snippet?: Snippet; error?: string; errors?: SnippetError[] };
      if (!response.ok) {
        setCreateErrors(body.errors?.length ? body.errors.map((error) => error.message) : [body.error ?? t('content.snippets.list.creating_failed_status', { status: response.status })]);
        setCreating(false);
        return;
      }
      window.location.href = `${base}/${encodeURIComponent(body.snippet?.id ?? id)}`;
    } catch (error) {
      setCreateErrors([error instanceof Error ? error.message : t('content.snippets.list.creating_failed')]);
      setCreating(false);
    }
  }

  return (
    <div className="snippets">
      <div className="sn-header">
        <div className="sn-header__text">
          <h1>{t('content.snippets.title')}</h1>
          <p className="sn-muted">{t('content.snippets.list.intro')}</p>
        </div>
      </div>

      {notice && <p className="sn-notice sn-notice--warn" role="status"><Info size={16} aria-hidden="true" /> {notice}</p>}

      {canEdit && (
        <form className="sn-card sn-create" onSubmit={create} noValidate aria-labelledby={`${domId}-new`}>
          <h2 id={`${domId}-new`}>{t('content.snippets.list.new')}</h2>
          <fieldset className="sn-kinds">
            <legend>{t('content.snippets.list.kind')}</legend>
            {(['text', 'html', 'dated'] as const).map((value) => (
              <label key={value} className="sn-kind">
                <input type="radio" name={`${domId}-kind`} value={value} checked={kind === value} onChange={() => setKind(value)} />
                <strong>{kindLabel(value, t)}</strong>
                <span>{t(KIND_HELP[value])}</span>
              </label>
            ))}
          </fieldset>
          <div className="sn-create__row">
            <div className="sn-field">
              <label htmlFor={`${domId}-name`}>{t('content.common.name')}</label>
              <input id={`${domId}-name`} value={name} maxLength={120} placeholder={t('content.snippets.list.name_placeholder')} aria-invalid={touched && !name.trim()}
                aria-describedby={touched && !name.trim() ? `${domId}-name-error` : undefined} onChange={(event) => setName(event.target.value)} />
            </div>
            <button type="submit" className="btn" disabled={creating || atLimit}><Plus size={16} aria-hidden="true" /> {creating ? t('content.common.creating') : t('content.snippets.list.new')}</button>
          </div>
          {touched && !name.trim() && <p id={`${domId}-name-error`} className="sn-error">{t('content.snippets.name_error')}</p>}
          {name.trim() && <p className="sn-muted sn-small">{richLabel(t('content.snippets.list.id_will_be'), { id: <code>{suggestSnippetId(name, snippets.map((snippet) => snippet.id))}</code> })}</p>}
          {atLimit && <p className="sn-error">{t('content.snippets.list.limit', { max: MAX_SNIPPETS })}</p>}
          {createErrors.length > 0 && <ul className="sn-errors" role="alert">{createErrors.map((message) => <li key={message}>{message}</li>)}</ul>}
        </form>
      )}

      {loadError ? <p className="sn-problem" role="alert">{t('content.snippets.list.load_error', { error: loadError })}</p>
        : !data ? <p className="sn-muted">{t('content.snippets.list.loading')}</p>
        : snippets.length === 0 ? (
          <div className="sn-card sn-card--empty">
            <h2>{t('content.snippets.list.empty_title')}</h2>
            <p>{richLabel(t('content.snippets.list.empty_body'), { block: <strong>{t('content.snippets.block')}</strong> })}</p>
            <div className="sn-example">
              <strong>{t('content.snippets.list.example_title')}</strong>
              <span className="sn-muted sn-small">{richLabel(t('content.snippets.list.example_body'), { kind: <strong>{t('content.snippets.kind.dated')}</strong> })}</span>
            </div>
            {!canEdit && <p className="sn-muted">{t('content.snippets.list.no_write')}</p>}
          </div>
        ) : (
          <div className="sn-card" style={{ padding: 0 }}>
            <table className="sn-table">
              <thead>
                <tr><th scope="col">{t('content.common.name')}</th><th scope="col">{t('content.snippets.list.kind')}</th><th scope="col">{t('content.snippets.list.last_updated')}</th><th scope="col">{t('content.snippets.list.on_site')}</th></tr>
              </thead>
              <tbody>
                {snippets.map((snippet) => (
                  <tr key={snippet.id}>
                    <td className="sn-table__name">
                      <a href={`${base}/${encodeURIComponent(snippet.id)}`}>{snippet.name || snippet.id}</a>
                      <div className="sn-muted sn-small"><code>{snippet.id}</code></div>
                    </td>
                    <td data-label={t('content.snippets.list.kind')}>{kindLabel(snippet.kind, t)}</td>
                    <td data-label={t('content.snippets.list.last_updated')} className="sn-muted sn-small">{describeUpdated(snippet, undefined, t)}</td>
                    <td data-label={t('content.snippets.list.on_site')}>
                      {liveSupported(data.live)
                        ? <span className="sn-badge sn-badge--live"><Radio size={12} aria-hidden="true" /> {t('content.snippets.list.live')}</span>
                        : <span className="sn-badge sn-badge--later">{t('content.snippets.list.later')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      <style dangerouslySetInnerHTML={{ __html: SNIPPETS_CSS }} />
    </div>
  );
}

export default withContentLabels(SnippetList);

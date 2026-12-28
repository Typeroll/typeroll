// Site settings → Handover: the checklist, the structure lock, the start
// page and "Mark as handed over" (SiteSettings.handover). Administrators and
// builders only. Saves the whole object through PATCH
// /api/sites/{siteId}/settings { handover }; Remove sends null.

import { useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import { handoverProgress, siteHandoverErrors, type HandoverChecklistItem, type SiteHandover } from '@typeroll/shared';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

export interface HandoverEditorProps {
  siteId: string;
  initial: SiteHandover | null;
  pages: Array<{ id: string; title: string; path?: string }>;
  /** The editor's words in the person's interface language (labelsFor(language, 'site.handover.', 'site.common.')); English when left out. */
  labels?: Labels;
}

/** A checklist item id from its label, unique among the others. */
export function checklistItemId(label: string, taken: readonly string[]): string {
  const base = label.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'item';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export default function HandoverEditor({ siteId, initial, pages, labels }: HandoverEditorProps) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const [handover, setHandover] = useState<SiteHandover>(initial ?? {});
  const [exists, setExists] = useState(initial !== null);
  const [label, setLabel] = useState('');
  const [href, setHref] = useState('');
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const items = handover.checklist ?? [];
  const progress = handoverProgress(handover);

  const update = (next: SiteHandover) => { setHandover(next); setStatus(null); };
  const setItems = (next: HandoverChecklistItem[]) => update({ ...handover, checklist: next });
  const move = (index: number, by: number) => {
    const next = [...items];
    const [item] = next.splice(index, 1);
    next.splice(Math.max(0, Math.min(next.length, index + by)), 0, item);
    setItems(next);
  };

  async function save(value: SiteHandover | null, done: string) {
    const errors = siteHandoverErrors(value);
    if (errors.length) { setStatus({ text: errors.join(' '), error: true }); return; }
    setBusy(true);
    try {
      const res = await fetch(`/api/sites/${encodeURIComponent(siteId)}/settings`, {
        method: 'PATCH', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ handover: value }),
      });
      const body = await res.json().catch(() => ({})) as { handover?: SiteHandover | null; error?: string };
      if (!res.ok) { setStatus({ text: body.error ?? t('site.handover.save_failed_status', { status: res.status }), error: true }); return; }
      setHandover(body.handover ?? {});
      setExists(body.handover != null);
      setStatus({ text: done });
    } catch (error) {
      setStatus({ text: (error as Error).message || t('site.handover.save_failed'), error: true });
    } finally { setBusy(false); }
  }

  const clean = (value: SiteHandover): SiteHandover => ({
    ...(value.lock_structure ? { lock_structure: true } : {}),
    ...(value.start_page ? { start_page: value.start_page } : {}),
    ...(value.checklist?.length ? { checklist: value.checklist } : {}),
    ...(value.handed_over_at ? { handed_over_at: value.handed_over_at } : {}),
  });

  return (
    <div className="stack handover-editor" data-handover-editor>
      <div className="card stack">
        <h2 style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.handover.structure_title')}</h2>
        <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
          <input type="checkbox" checked={!!handover.lock_structure} onChange={e => update({ ...handover, lock_structure: e.target.checked })} />
          <span>{t('site.handover.lock')}<br /><span className="muted text-sm">{t('site.handover.lock_help')}</span></span>
        </label>
        <label className="stack" style={{ gap: '0.25rem' }}>
          <span>{t('site.handover.start_page')}</span>
          <select value={handover.start_page ?? ''} onChange={e => update({ ...handover, start_page: e.target.value || undefined })}>
            <option value="">{t('site.handover.no_start_page')}</option>
            {pages.map(page => <option key={page.id} value={page.id}>{page.title || page.id}{page.path ? ` (${page.path})` : ''}</option>)}
          </select>
          <span className="muted text-sm">{t('site.handover.start_help')}</span>
        </label>
      </div>

      <div className="card stack">
        <h2 style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.handover.checklist')} <span className="muted text-sm">{t('site.handover.progress', { done: progress.done, total: progress.total })}</span></h2>
        {items.length === 0 && <p className="muted text-sm" style={{ margin: 0 }}>{t('site.handover.empty')}</p>}
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {items.map((item, index) => (
            <li key={item.id} data-checklist-item={item.id} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', padding: '0.35rem 0', borderTop: '1px solid var(--color-border)' }}>
              <input type="checkbox" aria-label={t('site.handover.item_done', { item: item.label })} checked={!!item.done} onChange={e => setItems(items.map(other => other.id === item.id ? { ...other, done: e.target.checked } : other))} />
              <span style={{ flex: 1 }}>{item.label}{item.href && <span className="muted text-sm"> · {item.href}</span>}</span>
              <button type="button" className="btn btn--secondary" aria-label={t('site.handover.move_up', { item: item.label })} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
              <button type="button" className="btn btn--secondary" aria-label={t('site.handover.move_down', { item: item.label })} disabled={index === items.length - 1} onClick={() => move(index, 1)}>↓</button>
              <button type="button" className="btn btn--secondary" aria-label={t('site.handover.remove_item', { item: item.label })} onClick={() => setItems(items.filter(other => other.id !== item.id))}>{t('site.common.remove')}</button>
            </li>
          ))}
        </ul>
        <form className="row" style={{ flexWrap: 'wrap', gap: '0.5rem' }} onSubmit={e => {
          e.preventDefault();
          if (!label.trim()) return;
          setItems([...items, { id: checklistItemId(label, items.map(item => item.id)), label: label.trim(), ...(href.trim() ? { href: href.trim() } : {}) }]);
          setLabel(''); setHref('');
        }}>
          <input aria-label={t('site.handover.new_item')} placeholder={t('site.handover.item_placeholder')} value={label} onChange={e => setLabel(e.target.value)} style={{ flex: '2 1 16rem' }} />
          <input aria-label={t('site.handover.link_optional')} placeholder={`/app/sites/${siteId}/media`} value={href} onChange={e => setHref(e.target.value)} style={{ flex: '1 1 12rem' }} />
          <button type="submit" className="btn btn--secondary" disabled={!label.trim()}>{t('site.handover.add_item')}</button>
        </form>
      </div>

      <div className="row" style={{ flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
        <button type="button" className="btn" disabled={busy} onClick={() => void save(clean(handover), t('site.handover.saved'))}>{t('site.handover.save')}</button>
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => void save(clean({ ...handover, handed_over_at: new Date().toISOString() }), t('site.handover.marked'))}>
          {t(handover.handed_over_at ? 'site.handover.mark_again' : 'site.handover.mark')}
        </button>
        {exists && <button type="button" className="btn btn--secondary" disabled={busy} onClick={async () => { if (await confirmInPage(dangerConfirmation(t('site.handover.remove_confirm_title'), t('site.handover.remove_confirm_body'), t('site.handover.remove')))) void save(null, t('site.handover.removed')); }}>{t('site.handover.remove')}</button>}
        {handover.handed_over_at && <span className="muted text-sm">{t('site.handover.handed_over_at', { date: new Date(handover.handed_over_at).toLocaleString(labels?.language) })}</span>}
        {status && <span role="status" className="text-sm" style={status.error ? { color: 'var(--color-danger, #b91c1c)' } : undefined}>{status.text}</span>}
      </div>
    </div>
  );
}

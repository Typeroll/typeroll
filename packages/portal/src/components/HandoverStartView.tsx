// The site overview after a handover (SiteSettings.handover).
//
// HandoverStartView: for people without design rights (editors, clients
// with a shared site): the checklist's progress (read-only), a prominent
// link to the start page's editor and the pages they edit.
// HandoverCard: for administrators and builders: a small card with the
// progress and a link to the handover settings.
//
// Rendered on the server (no client state); the copy is the portal's.

import { handoverProgress, isHandoverPortalPath, type SiteHandover } from '@typeroll/shared';
import { OpenQuestions, type OpenQuestion } from './OpenQuestions';
import { useContentLanguage, useContentT, withContentLabels } from './content-i18n';
import { dateLocale } from './publish-words';
import { useRecordWords } from './record-words';

export interface HandoverPageLink { id: string; title: string; path?: string }

export interface HandoverStartViewProps {
  siteId: string;
  siteName: string;
  handover: SiteHandover;
  /** The start page, when it still exists. */
  startPage?: HandoverPageLink | null;
  /** Pages the person edits, at most a screenful. */
  pages: HandoverPageLink[];
  /** The structure lock applies to this person. */
  locked: boolean;
  /** The notebook's first open questions, shown next to the checklist. */
  openQuestions?: { questions: OpenQuestion[]; more: boolean };
}

const editorHref = (siteId: string, pageId: string) => `/app/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(pageId)}`;

function HandoverStart({ siteId, siteName, handover, startPage, pages, locked, openQuestions }: HandoverStartViewProps) {
  const { t: recordsT } = useRecordWords();
  const t = useContentT();
  const progress = handoverProgress(handover);
  const items = handover.checklist ?? [];
  return (
    <section className="card handover-start" data-handover-start aria-labelledby="handover-start-title" style={{ marginBottom: '1.5rem' }}>
      <h2 id="handover-start-title" style={{ fontSize: '1.25rem', margin: '0 0 0.25rem' }}>{t('content.overview.handover.welcome', { site: siteName })}</h2>
      <p className="muted" style={{ margin: '0 0 1rem' }}>
        {locked ? t('content.overview.handover.locked') : t('content.overview.handover.edit_here')}
      </p>
      {startPage && (
        <p style={{ margin: '0 0 1.25rem' }}>
          <a className="btn" href={editorHref(siteId, startPage.id)} data-handover-start-page>{t('content.overview.handover.start_editing', { page: startPage.title })}</a>
        </p>
      )}
      {(progress.total > 0 || !!openQuestions?.questions.length) && (
        <div className={openQuestions?.questions.length ? 'handover-with-questions' : undefined} style={{ marginBottom: '1.25rem' }}>
          {progress.total > 0 ? (
            <div>
              <h3 style={{ fontSize: '1rem', margin: '0 0 0.5rem' }}>{t('content.overview.handover.checklist')} <span className="muted text-sm">· {t('content.overview.handover.progress', { done: progress.done, total: progress.total })}</span></h3>
              <progress value={progress.done} max={progress.total} aria-label={t('content.overview.handover.progress', { done: progress.done, total: progress.total })} style={{ width: '100%', maxWidth: 360 }} />
              <ul style={{ listStyle: 'none', padding: 0, margin: '0.5rem 0 0' }}>
                {items.map(item => (
                  <li key={item.id} data-checklist-item={item.id} style={{ padding: '0.2rem 0' }}>
                    <span role="img" aria-label={item.done ? t('content.overview.handover.done') : t('content.overview.handover.to_do')}>{item.done ? '✓' : '○'}</span>{' '}
                    {isHandoverPortalPath(item.href) ? <a href={item.href}>{item.label}</a> : item.label}
                  </li>
                ))}
              </ul>
            </div>
          ) : <div />}
          {!!openQuestions?.questions.length && <OpenQuestions siteId={siteId} questions={openQuestions.questions} more={openQuestions.more} headingLevel={3} t={recordsT} />}
        </div>
      )}
      {pages.length > 0 && (
        <div>
          <h3 style={{ fontSize: '1rem', margin: '0 0 0.5rem' }}>{t('content.overview.handover.your_pages')}</h3>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {pages.map(page => (
              <li key={page.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', padding: '0.4rem 0', borderTop: '1px solid var(--color-border)' }}>
                <a href={editorHref(siteId, page.id)}>{page.title || t('content.pages.untitled')}</a>
                {page.path && <span className="muted text-sm">{page.path}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function HandoverSummaryCard({ siteId, handover }: { siteId: string; handover: SiteHandover }) {
  const t = useContentT(), language = useContentLanguage();
  const progress = handoverProgress(handover);
  return (
    <div className="card" data-handover-card style={{ marginBottom: '1.5rem', display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', justifyContent: 'space-between' }}>
      <div>
        <strong>{t('content.overview.handover.title')}</strong>{' '}
        <span className="muted text-sm">
          {handover.handed_over_at ? t('content.overview.handover.handed_over', { date: new Date(handover.handed_over_at).toLocaleDateString(dateLocale(language)) }) : t('content.overview.handover.being_prepared')}
          {progress.total > 0 ? ` · ${t('content.overview.handover.progress', { done: progress.done, total: progress.total })}` : ''}
          {handover.lock_structure ? ` · ${t('content.overview.handover.structure_locked')}` : ''}
        </span>
      </div>
      <a className="btn btn--secondary" href={`/app/sites/${encodeURIComponent(siteId)}/settings/handover`}>{t('content.overview.handover.edit')}</a>
    </div>
  );
}

/** Rendered by the Site overview, which hands over its `labels`. */
export const HandoverStartView = withContentLabels(HandoverStart);
export const HandoverCard = withContentLabels(HandoverSummaryCard);

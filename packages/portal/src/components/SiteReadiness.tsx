/**
 * Compact launch readiness panel on the site overview. Loaded on demand so
 * the overview stays fast: the report reads all saved content and may ask
 * Cloudflare about the zone's AI crawler settings.
 */
import { useState } from 'react';
import { blocksPublication, readinessAction, withoutSettingKeys } from './readiness-actions';
import { englishContent, useContentT, withContentLabels, type ContentT } from './content-i18n';

interface Item {
  id: string;
  status: 'ok' | 'suggestion' | 'warning';
  message: string;
  fix: string;
  guide: string;
  details?: string[];
  /** Where to fix each detail (same order), e.g. a page's editor. */
  links?: Array<{ label: string; href: string }>;
  code?: string;
}
interface Report {
  checked_at: string;
  summary: { ok: number; suggestions: number; warnings: number };
  delivery?: { status: 'passed' | 'failed' | 'not_measured'; address: string | null };
  items: Item[];
}

const COLOR: Record<Item['status'], string> = {
  warning: 'var(--color-danger)',
  suggestion: '#c68a14',
  ok: 'var(--color-success)',
};
const LABEL = { warning: 'content.overview.readiness.warning', suggestion: 'content.overview.readiness.suggestion', ok: 'content.overview.readiness.ok' } as const satisfies Record<Item['status'], string>;

/** Whether the published site may be called ready, in an editor's words. The browser part is never claimed. */
export function deliveryText(delivery: NonNullable<Report['delivery']>, t: ContentT = englishContent): { heading: string; text: string } {
  const browser = t('content.overview.readiness.delivery.browser');
  if (delivery.status === 'failed') return { heading: t('content.overview.readiness.delivery.failed'), text: `${t('content.overview.readiness.delivery.failed_text')} ${browser}` };
  if (delivery.status === 'not_measured') return { heading: t('content.overview.readiness.delivery.not_measured'), text: `${t('content.overview.readiness.delivery.not_measured_text')} ${browser}` };
  return { heading: t('content.overview.readiness.delivery.passed'), text: `${t('content.overview.readiness.delivery.passed_text')} ${browser}` };
}

function SiteReadiness({ siteId }: { siteId: string }) {
  const t = useContentT();
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOk, setShowOk] = useState(false);

  async function check() {
    setLoading(true); setError(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/readiness`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('content.overview.readiness.failed'));
      setReport(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('content.overview.readiness.failed'));
    } finally {
      setLoading(false);
    }
  }

  const open = report?.items.filter(item => item.status !== 'ok') ?? [];
  const passed = report?.items.filter(item => item.status === 'ok') ?? [];
  const blocking = open.some(blocksPublication);
  return (
    <div className="card" style={{ marginTop: '1.5rem' }} data-site-readiness>
      <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'space-between', gap: '0.75rem' }}>
        <div>
          <h2 style={{ fontSize: '1.125rem', margin: 0 }}>{t('content.overview.readiness.title')}</h2>
          <p className="muted text-sm" style={{ margin: '0.25rem 0 0' }}>
            {report
              ? `${t('content.overview.readiness.summary', { warnings: report.summary.warnings, suggestions: report.summary.suggestions, ok: report.summary.ok })} ${blocking ? t('content.overview.readiness.home_blocks') : t('content.overview.readiness.nothing_blocks')}`
              : t('content.overview.readiness.intro')}
          </p>
        </div>
        <button type="button" className="btn btn--secondary site-readiness__button" onClick={check} disabled={loading}>
          {loading ? t('content.overview.readiness.checking') : report ? t('content.publish.check_again') : t('content.overview.readiness.check')}
        </button>
      </div>
      {error && <p className="text-sm" role="alert" style={{ color: 'var(--color-danger)', marginBottom: 0 }}>{error}</p>}
      {report?.delivery && (() => {
        const { heading, text } = deliveryText(report.delivery, t);
        return <p className="text-sm site-readiness__delivery" data-delivery={report.delivery.status}>
          <strong style={{ color: COLOR[report.delivery.status === 'passed' ? 'ok' : report.delivery.status === 'failed' ? 'warning' : 'suggestion'] }}>{heading}</strong>{' '}{text}
        </p>;
      })()}
      {report && (
        <ul style={{ listStyle: 'none', padding: 0, margin: '1rem 0 0' }}>
          {[...open, ...(showOk ? passed : [])].map(item => {
            const action = item.status !== 'ok' ? readinessAction(item, siteId, t) : null;
            return (
            <li key={item.id} className="site-readiness__item" data-readiness-item={item.id}>
              <div className="text-sm">
                <strong style={{ color: COLOR[item.status] }}>{blocksPublication(item) ? t('content.overview.readiness.blocks') : t(LABEL[item.status])}</strong>{' '}
                {withoutSettingKeys(item.message)}
              </div>
              {action && (
                <div className="site-readiness__action text-sm">
                  <span className="muted site-readiness__action-text">{action.text}</span>
                  <span className="site-readiness__links">
                    {action.href && <a className="btn btn--secondary btn--sm" href={action.href}>{action.hrefLabel ?? t('content.overview.readiness.fix')}</a>}
                    <a href={item.guide} target="_blank" rel="noopener">{t('content.overview.readiness.guide')}</a>
                  </span>
                </div>
              )}
              {item.status !== 'ok' && item.details?.length ? (
                <details className="text-sm" style={{ marginTop: '0.25rem' }} open={item.details.length <= 3}>
                  <summary>{t('content.overview.readiness.where', { count: item.details.length })}</summary>
                  <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.1rem' }}>
                    {item.details.map((detail, index) => <li key={detail}>{detail}{item.links?.[index] ? <> · <a href={item.links[index].href}>{t('content.common.edit')}</a></> : null}</li>)}
                  </ul>
                </details>
              ) : null}
            </li>
            );
          })}
        </ul>
      )}
      {report && passed.length > 0 && (
        <button type="button" className="btn btn--secondary site-readiness__button" style={{ marginTop: '0.75rem' }} onClick={() => setShowOk(value => !value)}>
          {showOk ? t('content.overview.readiness.hide_passed') : t('content.overview.readiness.show_passed', { n: passed.length })}
        </button>
      )}
      {/* No ">", "&", quotes or "<" in this CSS: the server escapes them in a style's text and hydration would then mismatch. */}
      <style>{`
        .site-readiness__delivery { margin: 1rem 0 0; overflow-wrap: anywhere; }
        .site-readiness__item { padding: 0.6rem 0; border-top: 1px solid var(--color-border); }
        .site-readiness__action { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem 0.75rem; margin-top: 0.25rem; }
        .site-readiness__action-text { flex: 1 1 18rem; min-width: 0; overflow-wrap: anywhere; }
        .site-readiness__links { display: inline-flex; align-items: center; gap: 0.75rem; }
        @media (max-width: 700px), (pointer: coarse) {
          .site-readiness__links .btn, .site-readiness__button { min-height: 44px; }
          .site-readiness__links a:not(.btn) { padding-block: 0.6rem; }
        }
      `}</style>
    </div>
  );
}

export default withContentLabels(SiteReadiness);

/**
 * Compact launch readiness panel on the site overview. Loaded on demand so
 * the overview stays fast: the report reads all saved content and may ask
 * Cloudflare about the zone's AI crawler settings.
 */
import { useState } from 'react';
import { blocksPublication, readinessAction, withoutSettingKeys } from './readiness-actions';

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
const LABEL: Record<Item['status'], string> = { warning: 'Warning', suggestion: 'Suggestion', ok: 'OK' };

/** Whether the published site may be called ready, in an editor's words. The browser part is never claimed. */
export function deliveryText(delivery: NonNullable<Report['delivery']>): { heading: string; text: string } {
  const browser = 'Loading time on a phone, picture sizes and Safari are not measured here. Whoever builds the site checks them with check_delivery in the site’s workspace, on the published address.';
  if (delivery.status === 'failed') return { heading: 'Not ready to deliver', text: `The published site has faults that visitors notice; they are listed below. You can still publish. ${browser}` };
  if (delivery.status === 'not_measured') return { heading: 'Not measured yet', text: `Publish the site to measure compression, page weight and embeds. ${browser}` };
  return { heading: 'Measured and passed', text: `Compression, page weight and embeds are fine on the published site. ${browser}` };
}

export default function SiteReadiness({ siteId }: { siteId: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOk, setShowOk] = useState(false);

  async function check() {
    setLoading(true); setError(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/readiness`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not check readiness');
      setReport(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check readiness');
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
          <h2 style={{ fontSize: '1.125rem', margin: 0 }}>Launch readiness</h2>
          <p className="muted text-sm" style={{ margin: '0.25rem 0 0' }}>
            {report
              ? `${report.summary.warnings} warnings, ${report.summary.suggestions} suggestions, ${report.summary.ok} OK. ${blocking ? 'The missing home page stops publishing; nothing else here does.' : 'Nothing here blocks publishing.'}`
              : 'Checks what the site needs to be found, shared and understood. Nothing here blocks publishing.'}
          </p>
        </div>
        <button type="button" className="btn btn--secondary site-readiness__button" onClick={check} disabled={loading}>
          {loading ? 'Checking…' : report ? 'Check again' : 'Check readiness'}
        </button>
      </div>
      {error && <p className="text-sm" role="alert" style={{ color: 'var(--color-danger)', marginBottom: 0 }}>{error}</p>}
      {report?.delivery && (() => {
        const { heading, text } = deliveryText(report.delivery);
        return <p className="text-sm site-readiness__delivery" data-delivery={report.delivery.status}>
          <strong style={{ color: COLOR[report.delivery.status === 'passed' ? 'ok' : report.delivery.status === 'failed' ? 'warning' : 'suggestion'] }}>{heading}</strong>{' '}{text}
        </p>;
      })()}
      {report && (
        <ul style={{ listStyle: 'none', padding: 0, margin: '1rem 0 0' }}>
          {[...open, ...(showOk ? passed : [])].map(item => {
            const action = item.status !== 'ok' ? readinessAction(item, siteId) : null;
            return (
            <li key={item.id} className="site-readiness__item" data-readiness-item={item.id}>
              <div className="text-sm">
                <strong style={{ color: COLOR[item.status] }}>{blocksPublication(item) ? 'Blocks publishing' : LABEL[item.status]}</strong>{' '}
                {withoutSettingKeys(item.message)}
              </div>
              {action && (
                <div className="site-readiness__action text-sm">
                  <span className="muted site-readiness__action-text">{action.text}</span>
                  <span className="site-readiness__links">
                    {action.href && <a className="btn btn--secondary btn--sm" href={action.href}>{action.hrefLabel ?? 'Fix'}</a>}
                    <a href={item.guide} target="_blank" rel="noopener">Guide</a>
                  </span>
                </div>
              )}
              {item.status !== 'ok' && item.details?.length ? (
                <details className="text-sm" style={{ marginTop: '0.25rem' }} open={item.details.length <= 3}>
                  <summary>{item.details.length === 1 ? 'Where: 1 place' : `Where: ${item.details.length} places`}</summary>
                  <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.1rem' }}>
                    {item.details.map((detail, index) => <li key={detail}>{detail}{item.links?.[index] ? <> · <a href={item.links[index].href}>Edit</a></> : null}</li>)}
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
          {showOk ? 'Hide passed checks' : `Show ${passed.length} passed checks`}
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

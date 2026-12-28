// The Insights dashboard (Analytics core module). Traffic + AI-assistant referral
// breakdown from Cloudflare Web Analytics. Every "no data yet" condition is
// a friendly explained state, not an error — the Analytics module can be
// enabled before it's fully wired to a CF site.

import { useEffect, useState } from 'react';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };

interface RefererRow { referer: string; visits: number; pageviews: number }
interface AiReferral {
  by_assistant: Array<{ key: string; label: string; visits: number; pageviews: number }>;
  total_ai_visits: number;
  total_ai_pageviews: number;
}
interface Insights {
  status: 'ok' | 'app_disabled' | 'not_configured' | 'no_site_tag' | 'connection_required' | 'access_required' | 'account_mismatch' | 'provider_error' | 'no_data';
  /** Why traffic is unavailable and what fixes it. */
  reason?: { code: string; message: string; next_step: string; settings_url?: string };
  days: number;
  total_visits: number;
  total_pageviews: number;
  top_referrers: RefererRow[];
  ai_referrals: AiReferral;
  conversions: {
    total_events: number;
    by_event: Array<{ name: string; destination: string; count: number }>;
    by_source: Array<{ source: string; count: number }>;
    by_campaign: Array<{ campaign: string; count: number }>;
    truncated: boolean;
  };
}

const RANGES = [7, 30, 90];
const EMPTY_CONVERSIONS: Insights['conversions'] = {
  total_events: 0,
  by_event: [],
  by_source: [],
  by_campaign: [],
  truncated: false,
};

/** The states with a note of their own (site.insights.status.*); another state shows the reason the server gave. */
const STATUS_NOTES: ReadonlyArray<Insights['status']> = ['app_disabled', 'not_configured', 'no_site_tag', 'connection_required', 'access_required', 'account_mismatch', 'provider_error', 'no_data'];

export default function Insights({ siteId, labels }: { siteId: string; labels?: Labels }) {
  const t = clientTranslator(english, labels);
  const statusNote = (status: Insights['status']) => status === 'ok' ? '' : STATUS_NOTES.includes(status) ? t(`site.insights.status.${status}`) : undefined;
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Insights | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    fetch(`/api/sites/${siteId}/insights?days=${days}`)
      .then((r) => r.json())
      .then((d: Insights) => setData({ ...d, conversions: d.conversions ?? EMPTY_CONVERSIONS }))
      .finally(() => setLoading(false));
  }, [siteId, days]);

  const maxAi = Math.max(1, ...(data?.ai_referrals.by_assistant.map((a) => a.visits) ?? [1]));

  return (
    <div className="stack" style={{ gap: '1.25rem' }}>
      <div style={{ display: 'flex', gap: '0.4rem' }}>
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            className={r === days ? 'btn btn--primary' : 'btn btn--ghost'}
            onClick={() => setDays(r)}
          >
            {t('site.insights.days', { count: r })}
          </button>
        ))}
      </div>

      {loading && <p className="muted">{t('site.common.loading')}</p>}

      {!loading && data && data.status !== 'ok' && (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>{statusNote(data.status) ?? data.reason?.message}</p>
          {data.reason && (
            <div data-insights-reason={data.reason.code}>
              <p className="text-sm" style={{ margin: '0.5rem 0 0' }}>{data.reason.message}</p>
              <p className="text-sm muted" style={{ margin: '0.25rem 0 0' }}>{data.reason.next_step}</p>
              {data.reason.settings_url && (
                <p className="text-sm" style={{ margin: '0.25rem 0 0' }}><a href={data.reason.settings_url}>{t('site.insights.open_publishing')}</a></p>
              )}
            </div>
          )}
          {data.status === 'app_disabled' && (
            <p style={{ margin: '0.5rem 0 0' }}>
              <a href={`/app/sites/${siteId}/settings/apps`} className="btn btn--primary">{t('site.insights.manage_modules')}</a>
            </p>
          )}
        </div>
      )}

      {!loading && data && data.status === 'ok' && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem' }}>
            <Stat label={t('site.insights.visits')} value={data.total_visits} language={labels?.language} />
            <Stat label={t('site.insights.page_views')} value={data.total_pageviews} language={labels?.language} />
            <Stat label={t('site.insights.ai_visits')} value={data.ai_referrals.total_ai_visits} language={labels?.language} accent />
          </div>

          <section className="card stack" style={{ gap: '0.75rem' }}>
            <h2 style={{ fontSize: '1.05rem', margin: 0 }}>{t('site.insights.ai_title')}</h2>
            {data.ai_referrals.by_assistant.length === 0 ? (
              <p className="muted text-sm" style={{ margin: 0 }}>
                {t('site.insights.ai_empty')}
              </p>
            ) : (
              <div className="stack" style={{ gap: '0.4rem' }}>
                {data.ai_referrals.by_assistant.map((a) => (
                  <div key={a.key} style={{ display: 'grid', gridTemplateColumns: '110px 1fr 3rem', alignItems: 'center', gap: '0.5rem' }}>
                    <span className="text-sm" style={{ fontWeight: 600 }}>{a.label}</span>
                    <span style={{ background: 'var(--accent-soft, #eef2ff)', borderRadius: 4, height: 18, overflow: 'hidden' }}>
                      <span style={{ display: 'block', height: '100%', width: `${(a.visits / maxAi) * 100}%`, background: 'var(--accent, #6366f1)' }} />
                    </span>
                    <span className="text-sm" style={{ textAlign: 'right' }}>{a.visits}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card stack" style={{ gap: '0.5rem' }}>
            <h2 style={{ fontSize: '1.05rem', margin: 0 }}>{t('site.insights.referrers_title')}</h2>
            {data.top_referrers.length === 0 ? (
              <p className="muted text-sm" style={{ margin: 0 }}>{t('site.insights.referrers_empty')}</p>
            ) : (
              <table className="text-sm" style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ textAlign: 'left', opacity: 0.6 }}>
                    <th style={{ padding: '0.25rem 0' }}>{t('site.insights.source')}</th>
                    <th style={{ textAlign: 'right' }}>{t('site.insights.visits')}</th>
                    <th style={{ textAlign: 'right' }}>{t('site.insights.page_views')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.top_referrers.map((r) => (
                    <tr key={r.referer} style={{ borderTop: '1px solid var(--border, #eee)' }}>
                      <td style={{ padding: '0.3rem 0' }}>{r.referer}</td>
                      <td style={{ textAlign: 'right' }}>{r.visits}</td>
                      <td style={{ textAlign: 'right' }}>{r.pageviews}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <p className="muted text-sm" style={{ margin: 0 }}>
            {t('site.insights.privacy')}
          </p>
        </>
      )}

      {!loading && data && data.status !== 'app_disabled' && (
        <section className="card stack" style={{ gap: '0.75rem' }}>
          <div>
            <h2 style={{ fontSize: '1.05rem', margin: 0 }}>{t('site.insights.conversions_title')}</h2>
            <p className="muted text-sm" style={{ margin: '0.25rem 0 0' }}>
              {t('site.insights.conversions_help')}
            </p>
          </div>
          <Stat label={t('site.insights.conversion_events')} value={data.conversions.total_events} language={labels?.language} accent />
          {data.conversions.by_event.length === 0 ? (
            <p className="muted text-sm" style={{ margin: 0 }}>{t('site.insights.conversions_empty')}</p>
          ) : (
            <table className="text-sm" style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ textAlign: 'left', opacity: 0.6 }}>
                  <th style={{ padding: '0.25rem 0' }}>{t('site.insights.event')}</th>
                  <th>{t('site.insights.destination')}</th>
                  <th style={{ textAlign: 'right' }}>{t('site.insights.count')}</th>
                </tr>
              </thead>
              <tbody>
                {data.conversions.by_event.map((event) => (
                  <tr key={`${event.name}:${event.destination}`} style={{ borderTop: '1px solid var(--border, #eee)' }}>
                    <td style={{ padding: '0.3rem 0' }}>{event.name}</td>
                    <td>{event.destination}</td>
                    <td style={{ textAlign: 'right' }}>{event.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.conversions.by_source.length > 0 && (
            <p className="muted text-sm" style={{ margin: 0 }}>
              {t('site.insights.top_sources', { list: data.conversions.by_source.map((source) => `${source.source} (${source.count})`).join(', ') })}
            </p>
          )}
          {data.conversions.by_campaign.length > 0 && (
            <p className="muted text-sm" style={{ margin: 0 }}>
              {t('site.insights.top_campaigns', { list: data.conversions.by_campaign.map((campaign) => `${campaign.campaign} (${campaign.count})`).join(', ') })}
            </p>
          )}
          {data.conversions.truncated && (
            <p className="muted text-sm" style={{ margin: 0 }}>
              {t('site.insights.truncated')}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function Stat({ label, value, accent, language }: { label: string; value: number; accent?: boolean; language?: string }) {
  return (
    <div className="card" style={{ padding: '0.9rem 1rem' }}>
      <div className="text-sm muted">{label}</div>
      <div style={{ fontSize: '1.6rem', fontWeight: 700, color: accent ? 'var(--accent, #6366f1)' : undefined }}>
        {value.toLocaleString(language)}
      </div>
    </div>
  );
}

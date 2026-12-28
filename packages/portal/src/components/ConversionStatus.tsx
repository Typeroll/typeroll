// Form conversions on the Integrations card: what is set up, a Conversions
// API test send, and the last outcomes (lib/forms/conversions.ts). No
// contact data is shown because none is stored.
import { useEffect, useState } from 'react';
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };

interface Entry {
  at: string;
  form_id: string;
  event_id: string;
  meta_event: string | null;
  ga4_event: string | null;
  consent: string;
  browser: { meta: string; ga4: string; gtm: string };
  capi: { status: string; reason?: string; http_status?: number };
  test?: boolean;
}
interface Status {
  mode: string;
  providers: { meta_pixel: boolean; google_analytics: boolean; google_tag_manager: boolean };
  conversions_api: { token_set: boolean; test_event_code_set: boolean; email_matching: boolean };
  recent: Entry[];
}

// The values the API reports that have words of their own; another value is shown as it came.
const BROWSER = ['fires', 'waits_for_consent', 'not_configured'];
const CONSENT = ['none', 'all', 'necessary', 'rejected', 'unset', 'unknown'];
const REASON = ['no_meta_event', 'no_user_data', 'already_sent'];

function capiText(t: ClientTranslator, c: Entry['capi']): string {
  if (c.status === 'sent') return t('site.conversions.capi.sent');
  if (c.status === 'off') return t('site.conversions.capi.off');
  if (c.status === 'skipped') return t('site.conversions.capi.skipped', { reason: REASON.includes(c.reason ?? '') ? t(`site.conversions.reason.${c.reason}`) : String(c.reason) });
  return c.http_status ? t('site.conversions.capi.failed_status', { status: c.http_status, reason: c.reason ?? '' }) : t('site.conversions.capi.failed', { reason: c.reason ?? '' });
}

export default function ConversionStatus({ siteId, labels }: { siteId: string; labels?: Labels }) {
  const t = clientTranslator(english, labels);
  const browserText = (value: string) => value === 'no_event' ? '—' : BROWSER.includes(value) ? t(`site.conversions.browser.${value}`) : value;
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function load() {
    try {
      const res = await fetch(`/api/sites/${siteId}/integrations/conversions`);
      if (!res.ok) throw new Error(t('site.conversions.load_failed_status', { status: res.status }));
      setStatus(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : t('site.conversions.load_failed'));
    }
  }
  useEffect(() => { void load(); }, [siteId]);

  async function test() {
    setTesting(true);
    setNote(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/integrations/conversions`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const data = await res.json();
      setNote(data.ok ? t('site.conversions.test_sent') : (data.error ?? t('site.conversions.test_failed')));
      await load();
    } finally {
      setTesting(false);
    }
  }

  if (error) return <p className="text-sm muted" style={{ margin: 0 }}>{error}</p>;
  if (!status) return <p className="text-sm muted" style={{ margin: 0 }}>{t('site.conversions.loading')}</p>;
  const providers = [
    status.providers.meta_pixel && 'Meta Pixel',
    status.providers.google_analytics && 'GA4',
    status.providers.google_tag_manager && 'Google Tag Manager',
  ].filter(Boolean).join(', ');
  return (
    <div className="stack" data-conversion-status style={{ gap: 6, borderTop: '1px solid var(--border, #e5e7eb)', paddingTop: '0.75rem' }}>
      <p className="text-sm" style={{ margin: 0, fontWeight: 600 }}>{t('site.conversions.title')}</p>
      <p className="text-sm muted" style={{ margin: 0 }}>
        {providers ? t('site.conversions.sent_through', { providers }) : t('site.conversions.no_providers')} · {t('site.conversions.mode', { mode: status.mode })}
        {' · '}{status.conversions_api.token_set ? t('site.conversions.capi_on') : t('site.conversions.capi_off')}
        {status.conversions_api.email_matching ? `, ${t('site.conversions.email_matching')}` : ''}
      </p>
      {status.conversions_api.token_set && status.conversions_api.test_event_code_set && (
        <div>
          <button type="button" className="btn btn--secondary" disabled={testing} onClick={() => void test()}>
            {testing ? t('site.conversions.sending') : t('site.conversions.send_test')}
          </button>
        </div>
      )}
      {note && <p className="text-sm" style={{ margin: 0 }}>{note}</p>}
      {status.recent.length === 0 ? (
        <p className="text-sm muted" style={{ margin: 0 }}>{t('site.conversions.empty')}</p>
      ) : (
        <table className="text-sm" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left' }}>
              <th>{t('site.conversions.col_when')}</th><th>{t('site.conversions.col_form')}</th><th>{t('site.conversions.col_event')}</th><th>{t('site.conversions.col_cookies')}</th><th>Meta</th><th>GA4</th><th>GTM</th><th>Conversions API</th>
            </tr>
          </thead>
          <tbody>
            {status.recent.map((e) => (
              <tr key={e.event_id + e.at}>
                <td>{new Date(e.at).toLocaleString(labels?.language)}</td>
                <td>{e.test ? t('site.conversions.test') : e.form_id}</td>
                <td>{e.meta_event ?? e.ga4_event ?? '—'}</td>
                <td>{CONSENT.includes(e.consent) ? t(`site.conversions.consent.${e.consent}`) : e.consent}</td>
                <td>{browserText(e.browser.meta)}</td>
                <td>{browserText(e.browser.ga4)}</td>
                <td>{browserText(e.browser.gtm)}</td>
                <td>{capiText(t, e.capi)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-sm muted" style={{ margin: 0 }}>
        {t('site.conversions.browser_note')}
      </p>
    </div>
  );
}

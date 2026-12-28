// What the Organization's own AI keys have cost in one period, by Site
// (/app/settings/ai-assistant/usage). Rendered on the server from the report
// of lib/ai/usage-ledger.ts: the period is chosen with a plain form, so the
// page has an address per period and needs no script.
import type { AiUsageAmounts, AiUsageKeyAmounts, AiUsagePurpose, AiUsageReport as Report } from '../lib/ai/usage-ledger';
import './AiUsageReport.css';
import { formatLocale, orgTranslator, type Labels, type OrgKey, type OrgTranslator } from './org-i18n';

interface Props {
  report: Report;
  /** Where the period form is sent: this page. */
  action: string;
  /** The person's interface language; English without it. */
  labels?: Labels;
}

const PURPOSES: Record<AiUsagePurpose, OrgKey> = {
  assistant: 'org.ai.title',
  check: 'org.ai.review_title',
  images: 'org.usage.purpose_images',
  workflow: 'org.usage.purpose_workflow',
  site_planning: 'org.usage.purpose_site_planning',
};

/** The locale numbers are written in: English keeps the US form of dollars, as before. */
const numberLocale = (language: string | undefined) => !language || language === 'en' ? 'en-US' : language;

/** US dollars to the cent; an amount under a cent is said to be under a cent, not shown as nothing. */
export function usageCost(value: number, language?: string): string {
  const dollars = new Intl.NumberFormat(numberLocale(language), { style: 'currency', currency: 'USD' });
  return value > 0 && value < 0.005 ? `< ${dollars.format(0.01)}` : dollars.format(value);
}

/**
 * A period under its name in the person's language. The report's own `label` is English and stays
 * as the API gives it; the month name here comes from Intl, by the period's id (YYYY-MM).
 */
export function usagePeriodLabel(period: { id: string; kind: string; label: string }, t: OrgTranslator, language?: Labels['language']): string {
  if (period.kind === 'last_30_days') return t('org.usage.last_30_days');
  if (period.kind !== 'month' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period.id)) return period.label;
  const locale = formatLocale(language);
  const name = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period.id}-01T00:00:00Z`));
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

const tokens = (amounts: AiUsageAmounts) => amounts.input_tokens + amounts.output_tokens + amounts.cache_read_tokens + amounts.cache_write_tokens;

export function usageKeyLabel(key: Pick<AiUsageKeyAmounts, 'provider_label' | 'last4'>): string {
  return key.last4 ? `${key.provider_label} ····${key.last4}` : key.provider_label;
}

const keyId = (key: Pick<AiUsageKeyAmounts, 'provider' | 'last4'>) => `${key.provider}|${key.last4 ?? ''}`;

export default function AiUsageReport({ report, action, labels }: Props) {
  const t = orgTranslator(labels);
  const language = labels?.language;
  const whole = new Intl.NumberFormat(numberLocale(language));
  const day = (value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString(formatLocale(language), { dateStyle: 'medium', timeZone: 'UTC' });
  const money = (value: number) => usageCost(value, language);
  /** A cost, or that there is none to give: every request went to a model without a list price. */
  const keyCost = (amounts: AiUsageAmounts) => amounts.requests > 0 && amounts.unpriced_requests === amounts.requests ? t('org.usage.no_list_price') : money(amounts.cost_usd);
  const periodLabel = (period: { id: string; kind: string; label: string }) => usagePeriodLabel(period, t, language);
  const { total, keys } = report;
  const perKey = keys.length > 1;
  return (
    <div className="ai-usage stack">
      <form className="ai-usage__period" method="get" action={action}>
        <div className="field">
          <label htmlFor="ai-usage-period">{t('org.usage.period')}</label>
          <select id="ai-usage-period" name="period" defaultValue={report.period.id}>
            {report.periods.map(period => <option key={period.id} value={period.id}>{periodLabel(period)}</option>)}
            {!report.periods.some(period => period.id === report.period.id) && <option value={report.period.id}>{periodLabel(report.period)}</option>}
          </select>
        </div>
        <button type="submit" className="btn btn--secondary">{t('org.usage.show')}</button>
      </form>

      <section className="card stack" aria-labelledby="ai-usage-total-title">
        <h2 id="ai-usage-total-title">{periodLabel(report.period)}</h2>
        <p className="ai-usage__total" data-ai-usage-total>{money(total.cost_usd)}</p>
        <p className="muted text-sm">{t('org.usage.estimate')}</p>
        <dl className="ai-usage__facts">
          <div><dt>{t('org.usage.days_utc')}</dt><dd>{day(report.period.from)} – {day(report.period.to)}</dd></div>
          <div><dt>{t('org.usage.requests')}</dt><dd>{whole.format(total.requests)}</dd></div>
          <div><dt>{t('org.usage.input_tokens')}</dt><dd>{whole.format(total.input_tokens)}</dd></div>
          <div><dt>{t('org.usage.output_tokens')}</dt><dd>{whole.format(total.output_tokens)}</dd></div>
          <div><dt>{t('org.usage.cache_read')}</dt><dd>{whole.format(total.cache_read_tokens)}</dd></div>
          <div><dt>{t('org.usage.cache_written')}</dt><dd>{whole.format(total.cache_write_tokens)}</dd></div>
          {total.unpriced_requests > 0 && <div><dt>{t('org.usage.unpriced_requests')}</dt><dd>{whole.format(total.unpriced_requests)}</dd></div>}
          {keys.length === 1 && <div><dt>{t('org.ai.api_key')}</dt><dd>{usageKeyLabel(keys[0]!)}</dd></div>}
          <div><dt>{t('org.usage.recorded_since')}</dt><dd>{report.recorded_since ? day(report.recorded_since) : t('org.usage.nothing_yet')}</dd></div>
        </dl>
      </section>

      {report.sites.length === 0 ? (
        <section className="card"><p className="muted" style={{ margin: 0 }}>{t('org.usage.none')}</p></section>
      ) : (
        <>
          <section className="card ai-usage__table-card" aria-labelledby="ai-usage-sites-title">
            <h2 id="ai-usage-sites-title">{t('org.usage.sites')}</h2>
            <table className="ai-usage__table" data-ai-usage-sites>
              <thead>
                <tr>
                  <th scope="col">{t('org.usage.site')}</th>
                  {perKey && keys.map(key => <th scope="col" className="ai-usage__number" key={keyId(key)}>{usageKeyLabel(key)}</th>)}
                  <th scope="col" className="ai-usage__number">{t('org.usage.requests')}</th>
                  <th scope="col" className="ai-usage__number">{t('org.usage.tokens')}</th>
                  <th scope="col" className="ai-usage__number">{t('org.usage.cost')}</th>
                </tr>
              </thead>
              <tbody>
                {report.sites.map(site => (
                  <tr key={site.site_id ?? ''}>
                    <td>
                      {site.site_id === null ? t('org.usage.organization') : site.deleted ? site.site_name : <a href={`/app/sites/${encodeURIComponent(site.site_id)}`}>{site.site_name}</a>}
                      {site.deleted && <span className="ai-usage__tag">{t('org.usage.deleted')}</span>}
                      {site.site_id !== null && site.site_name !== site.site_id && <div className="muted text-sm">{site.site_id}</div>}
                    </td>
                    {perKey && keys.map(key => {
                      const own = site.keys.find(item => keyId(item) === keyId(key));
                      return <td className="ai-usage__number" data-label={usageKeyLabel(key)} key={keyId(key)}>{own ? keyCost(own) : '—'}</td>;
                    })}
                    <td className="ai-usage__number" data-label={t('org.usage.requests')}>{whole.format(site.requests)}</td>
                    <td className="ai-usage__number" data-label={t('org.usage.tokens')}>{whole.format(tokens(site))}</td>
                    <td className="ai-usage__number" data-label={t('org.usage.cost')}>{money(site.cost_usd)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>{t('org.usage.total')}</td>
                  {perKey && keys.map(key => <td className="ai-usage__number" data-label={usageKeyLabel(key)} key={keyId(key)}>{keyCost(key)}</td>)}
                  <td className="ai-usage__number" data-label={t('org.usage.requests')}>{whole.format(total.requests)}</td>
                  <td className="ai-usage__number" data-label={t('org.usage.tokens')}>{whole.format(tokens(total))}</td>
                  <td className="ai-usage__number" data-label={t('org.usage.cost')}>{money(total.cost_usd)}</td>
                </tr>
              </tfoot>
            </table>
          </section>

          <section className="card ai-usage__table-card" aria-labelledby="ai-usage-purposes-title">
            <h2 id="ai-usage-purposes-title">{t('org.usage.used_for')}</h2>
            <table className="ai-usage__table" data-ai-usage-purposes>
              <thead>
                <tr>
                  <th scope="col">{t('org.usage.use')}</th>
                  <th scope="col" className="ai-usage__number">{t('org.usage.requests')}</th>
                  <th scope="col" className="ai-usage__number">{t('org.usage.tokens')}</th>
                  <th scope="col" className="ai-usage__number">{t('org.usage.cost')}</th>
                </tr>
              </thead>
              <tbody>
                {report.purposes.map(purpose => (
                  <tr key={purpose.purpose}>
                    <td>{PURPOSES[purpose.purpose] ? t(PURPOSES[purpose.purpose]) : purpose.purpose}</td>
                    <td className="ai-usage__number" data-label={t('org.usage.requests')}>{whole.format(purpose.requests)}</td>
                    <td className="ai-usage__number" data-label={t('org.usage.tokens')}>{whole.format(tokens(purpose))}</td>
                    <td className="ai-usage__number" data-label={t('org.usage.cost')}>{keyCost(purpose)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}

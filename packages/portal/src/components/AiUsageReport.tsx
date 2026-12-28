// What the Organization's own AI keys have cost in one period, by Site
// (/app/settings/ai-assistant/usage). Rendered on the server from the report
// of lib/ai/usage-ledger.ts: the period is chosen with a plain form, so the
// page has an address per period and needs no script.
import type { AiUsageAmounts, AiUsageKeyAmounts, AiUsagePurpose, AiUsageReport as Report } from '../lib/ai/usage-ledger';
import './AiUsageReport.css';

interface Props {
  report: Report;
  /** Where the period form is sent: this page. */
  action: string;
}

const PURPOSES: Record<AiUsagePurpose, string> = {
  assistant: 'AI assistant',
  check: 'Second check',
  images: 'Pictures',
  workflow: 'AI workflows',
  site_planning: 'Site planning',
};

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const whole = new Intl.NumberFormat('en-US');

/** US dollars to the cent; an amount under a cent is said to be under a cent, not shown as nothing. */
export function usageCost(value: number): string {
  return value > 0 && value < 0.005 ? '< $0.01' : dollars.format(value);
}

/** A cost, or that there is none to give: every request went to a model without a list price. */
const keyCost = (amounts: AiUsageAmounts) => amounts.requests > 0 && amounts.unpriced_requests === amounts.requests ? 'No list price' : usageCost(amounts.cost_usd);

const tokens = (amounts: AiUsageAmounts) => amounts.input_tokens + amounts.output_tokens + amounts.cache_read_tokens + amounts.cache_write_tokens;

export function usageKeyLabel(key: Pick<AiUsageKeyAmounts, 'provider_label' | 'last4'>): string {
  return key.last4 ? `${key.provider_label} ····${key.last4}` : key.provider_label;
}

const keyId = (key: Pick<AiUsageKeyAmounts, 'provider' | 'last4'>) => `${key.provider}|${key.last4 ?? ''}`;

function day(value: string): string {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
}

export default function AiUsageReport({ report, action }: Props) {
  const { total, keys } = report;
  const perKey = keys.length > 1;
  return (
    <div className="ai-usage stack">
      <form className="ai-usage__period" method="get" action={action}>
        <div className="field">
          <label htmlFor="ai-usage-period">Period</label>
          <select id="ai-usage-period" name="period" defaultValue={report.period.id}>
            {report.periods.map(period => <option key={period.id} value={period.id}>{period.label}</option>)}
            {!report.periods.some(period => period.id === report.period.id) && <option value={report.period.id}>{report.period.label}</option>}
          </select>
        </div>
        <button type="submit" className="btn btn--secondary">Show</button>
      </form>

      <section className="card stack" aria-labelledby="ai-usage-total-title">
        <h2 id="ai-usage-total-title">{report.period.label}</h2>
        <p className="ai-usage__total" data-ai-usage-total>{usageCost(total.cost_usd)}</p>
        <p className="muted text-sm">Estimate in US dollars from list prices.</p>
        <dl className="ai-usage__facts">
          <div><dt>Days (UTC)</dt><dd>{day(report.period.from)} – {day(report.period.to)}</dd></div>
          <div><dt>Requests</dt><dd>{whole.format(total.requests)}</dd></div>
          <div><dt>Input tokens</dt><dd>{whole.format(total.input_tokens)}</dd></div>
          <div><dt>Output tokens</dt><dd>{whole.format(total.output_tokens)}</dd></div>
          <div><dt>Cached tokens read</dt><dd>{whole.format(total.cache_read_tokens)}</dd></div>
          <div><dt>Cached tokens written</dt><dd>{whole.format(total.cache_write_tokens)}</dd></div>
          {total.unpriced_requests > 0 && <div><dt>Requests without a list price</dt><dd>{whole.format(total.unpriced_requests)}</dd></div>}
          {keys.length === 1 && <div><dt>API key</dt><dd>{usageKeyLabel(keys[0]!)}</dd></div>}
          <div><dt>Recorded since</dt><dd>{report.recorded_since ? day(report.recorded_since) : 'Nothing yet'}</dd></div>
        </dl>
      </section>

      {report.sites.length === 0 ? (
        <section className="card"><p className="muted" style={{ margin: 0 }}>No usage in this period.</p></section>
      ) : (
        <>
          <section className="card ai-usage__table-card" aria-labelledby="ai-usage-sites-title">
            <h2 id="ai-usage-sites-title">Sites</h2>
            <table className="ai-usage__table" data-ai-usage-sites>
              <thead>
                <tr>
                  <th scope="col">Site</th>
                  {perKey && keys.map(key => <th scope="col" className="ai-usage__number" key={keyId(key)}>{usageKeyLabel(key)}</th>)}
                  <th scope="col" className="ai-usage__number">Requests</th>
                  <th scope="col" className="ai-usage__number">Tokens</th>
                  <th scope="col" className="ai-usage__number">Cost</th>
                </tr>
              </thead>
              <tbody>
                {report.sites.map(site => (
                  <tr key={site.site_id ?? ''}>
                    <td>
                      {site.site_id === null ? 'Organization' : site.deleted ? site.site_name : <a href={`/app/sites/${encodeURIComponent(site.site_id)}`}>{site.site_name}</a>}
                      {site.deleted && <span className="ai-usage__tag">Deleted</span>}
                      {site.site_id !== null && site.site_name !== site.site_id && <div className="muted text-sm">{site.site_id}</div>}
                    </td>
                    {perKey && keys.map(key => {
                      const own = site.keys.find(item => keyId(item) === keyId(key));
                      return <td className="ai-usage__number" data-label={usageKeyLabel(key)} key={keyId(key)}>{own ? keyCost(own) : '—'}</td>;
                    })}
                    <td className="ai-usage__number" data-label="Requests">{whole.format(site.requests)}</td>
                    <td className="ai-usage__number" data-label="Tokens">{whole.format(tokens(site))}</td>
                    <td className="ai-usage__number" data-label="Cost">{usageCost(site.cost_usd)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  {perKey && keys.map(key => <td className="ai-usage__number" data-label={usageKeyLabel(key)} key={keyId(key)}>{keyCost(key)}</td>)}
                  <td className="ai-usage__number" data-label="Requests">{whole.format(total.requests)}</td>
                  <td className="ai-usage__number" data-label="Tokens">{whole.format(tokens(total))}</td>
                  <td className="ai-usage__number" data-label="Cost">{usageCost(total.cost_usd)}</td>
                </tr>
              </tfoot>
            </table>
          </section>

          <section className="card ai-usage__table-card" aria-labelledby="ai-usage-purposes-title">
            <h2 id="ai-usage-purposes-title">Used for</h2>
            <table className="ai-usage__table" data-ai-usage-purposes>
              <thead>
                <tr>
                  <th scope="col">Use</th>
                  <th scope="col" className="ai-usage__number">Requests</th>
                  <th scope="col" className="ai-usage__number">Tokens</th>
                  <th scope="col" className="ai-usage__number">Cost</th>
                </tr>
              </thead>
              <tbody>
                {report.purposes.map(purpose => (
                  <tr key={purpose.purpose}>
                    <td>{PURPOSES[purpose.purpose] ?? purpose.purpose}</td>
                    <td className="ai-usage__number" data-label="Requests">{whole.format(purpose.requests)}</td>
                    <td className="ai-usage__number" data-label="Tokens">{whole.format(tokens(purpose))}</td>
                    <td className="ai-usage__number" data-label="Cost">{keyCost(purpose)}</td>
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

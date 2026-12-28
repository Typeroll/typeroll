import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AiSettingsSummary } from '../lib/ai/organization-ai';
import './OrganizationAiSettings.css';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { formatLocale, orgTranslator, rich, type Labels } from './org-i18n';

interface Props {
  organizationName: string;
  initial: AiSettingsSummary;
  labels?: Labels;
}

type Feedback = { message: string; error: boolean } | null;

const API = '/api/orgs/ai';

async function request(failed: string, path: string, method: string, body?: unknown): Promise<AiSettingsSummary> {
  const response = await fetch(`${API}${path}`, {
    method, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : failed);
  return data as AiSettingsSummary;
}

function formatDate(value: string | null, timeZone: string | undefined, locale: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '' : date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone });
}

export default function OrganizationAiSettings({ organizationName, initial, labels }: Props) {
  const t = orgTranslator(labels);
  const locale = formatLocale(labels?.language);
  const call = (path: string, method: string, body?: unknown) => request(t('org.ai.change_failed'), path, method, body);
  /** Who set a key and when, as far as it is known. */
  const setBy = (who: string | null | undefined, at: string | null) => who
    ? at ? t('org.ai.set_by_on', { person: who, date: formatDate(at, timeZone, locale) }) : t('org.ai.set_by', { person: who })
    : at ? t('org.ai.set_on', { date: formatDate(at, timeZone, locale) }) : '';
  const [settings, setSettings] = useState<AiSettingsSummary>(initial);
  const [busy, setBusy] = useState<'key' | 'remove' | 'access' | 'review' | 'models' | 'provider' | null>(null);
  const [providerFeedback, setProviderFeedback] = useState<Record<string, Feedback>>({});
  // The server renders times in UTC; the person's own time zone takes over once the page is theirs.
  const [timeZone, setTimeZone] = useState<string | undefined>('UTC');
  useEffect(() => setTimeZone(undefined), []);
  const [keyFeedback, setKeyFeedback] = useState<Feedback>(null);
  const [accessFeedback, setAccessFeedback] = useState<Feedback>(null);
  const [reviewFeedback, setReviewFeedback] = useState<Feedback>(null);
  const [modelsFeedback, setModelsFeedback] = useState<Feedback>(null);
  const [mode, setMode] = useState<'all' | 'selected'>(initial.site_access.mode);
  const [selected, setSelected] = useState<string[]>(initial.site_access.site_ids);
  const keyInput = useRef<HTMLInputElement>(null);
  const keyFeedbackRef = useRef<HTMLParagraphElement>(null);
  const accessFeedbackRef = useRef<HTMLParagraphElement>(null);

  function adopt(next: AiSettingsSummary) {
    setSettings(next);
    setMode(next.site_access.mode);
    setSelected(next.site_access.site_ids);
  }

  function announce(target: 'key' | 'access', feedback: Feedback) {
    (target === 'key' ? setKeyFeedback : setAccessFeedback)(feedback);
    // Move focus to the result so keyboard and screen reader users hear it.
    requestAnimationFrame(() => (target === 'key' ? keyFeedbackRef : accessFeedbackRef).current?.focus());
  }

  // Saved as it is switched. Focus stays on the switch; the result is a live region.
  async function saveReview(reviewChanges: boolean) {
    setBusy('review');
    setReviewFeedback(null);
    try {
      adopt(await call('/review', 'PUT', { review_changes: reviewChanges }));
      setReviewFeedback({ error: false, message: reviewChanges ? t('org.ai.review_on') : t('org.ai.review_off') });
    } catch (error) {
      setReviewFeedback({ message: error instanceof Error ? error.message : String(error), error: true });
    } finally { setBusy(null); }
  }

  // Saved as it is chosen, like the switch.
  async function saveModel(use: 'assistant' | 'review', family: string) {
    setBusy('models');
    setModelsFeedback(null);
    try {
      const next = await call('/models', 'PUT', { [use]: family });
      adopt(next);
      setModelsFeedback({ error: false, message: t('org.ai.model_saved', { use: use === 'assistant' ? t('org.ai.use_assistant') : t('org.ai.review_title'), model: next.models[use].name }) });
    } catch (error) {
      setModelsFeedback({ message: error instanceof Error ? error.message : String(error), error: true });
    } finally { setBusy(null); }
  }

  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = keyInput.current;
    const apiKey = input?.value.trim() ?? '';
    if (!apiKey) {
      announce('key', { message: t('org.ai.enter_key', { provider: 'Anthropic' }), error: true });
      input?.focus();
      return;
    }
    setBusy('key');
    try {
      const wasConfigured = settings.configured;
      adopt(await call('/key', 'PUT', { api_key: apiKey }));
      if (input) input.value = '';
      announce('key', { error: false, message: wasConfigured
        ? t('org.ai.key_replaced')
        : t('org.ai.key_saved') });
    } catch (error) {
      announce('key', { message: error instanceof Error ? error.message : String(error), error: true });
    } finally { setBusy(null); }
  }

  // Another provider's key: verified with that provider, then its model families can be chosen.
  async function saveProviderKey(event: FormEvent<HTMLFormElement>, provider: { id: string; label: string }) {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem('api_key') as HTMLInputElement | null;
    const apiKey = input?.value.trim() ?? '';
    const tell = (feedback: Feedback) => setProviderFeedback((current) => ({ ...current, [provider.id]: feedback }));
    if (!apiKey) { tell({ message: t('org.ai.enter_key', { provider: provider.label }), error: true }); input?.focus(); return; }
    setBusy('provider');
    try {
      adopt(await call(`/providers/${provider.id}/key`, 'PUT', { api_key: apiKey }));
      if (input) input.value = '';
      tell({ error: false, message: t('org.ai.provider_key_saved', { provider: provider.label }) });
    } catch (error) {
      tell({ message: error instanceof Error ? error.message : String(error), error: true });
    } finally { setBusy(null); }
  }

  async function removeProviderKey(provider: { id: string; label: string }) {
    if (!await confirmInPage(dangerConfirmation(t('org.ai.remove_key_title', { provider: provider.label }), t('org.ai.remove_provider_key_text', { provider: provider.label }), t('org.ai.remove_key')))) return;
    setBusy('provider');
    try {
      adopt(await call(`/providers/${provider.id}/key`, 'DELETE'));
      setProviderFeedback((current) => ({ ...current, [provider.id]: { error: false, message: t('org.ai.provider_key_removed') } }));
    } catch (error) {
      setProviderFeedback((current) => ({ ...current, [provider.id]: { message: error instanceof Error ? error.message : String(error), error: true } }));
    } finally { setBusy(null); }
  }

  async function removeKey() {
    if (!await confirmInPage(dangerConfirmation(t('org.ai.remove_key_title', { provider: 'Anthropic' }), t('org.ai.remove_key_text'), t('org.ai.remove_key')))) return;
    setBusy('remove');
    try {
      adopt(await call('/key', 'DELETE'));
      announce('key', { error: false, message: t('org.ai.key_removed') });
    } catch (error) {
      announce('key', { message: error instanceof Error ? error.message : String(error), error: true });
    } finally { setBusy(null); }
  }

  async function saveAccess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy('access');
    try {
      const next = await call('/site-access', 'PUT', mode === 'all' ? { mode } : { mode, site_ids: selected });
      adopt(next);
      const count = next.sites.filter((site) => site.ai_enabled).length;
      announce('access', { error: false, message: next.site_access.mode === 'all'
        ? t('org.ai.access_saved_all')
        : count === 0 ? t('org.ai.access_saved_none') : t('org.ai.access_saved_count', { count }) });
    } catch (error) {
      announce('access', { message: error instanceof Error ? error.message : String(error), error: true });
    } finally { setBusy(null); }
  }

  const toggle = (siteId: string, checked: boolean) =>
    setSelected((current) => checked ? [...new Set([...current, siteId])] : current.filter((id) => id !== siteId));
  const key = settings.key;

  return (
    <div className="org-ai stack">
      <section className="card stack" aria-labelledby="org-ai-key-title">
        <h2 id="org-ai-key-title">{t('org.ai.provider_key_title', { provider: 'Anthropic' })}</h2>
        <p className="muted">
          {rich(t('org.ai.key_help', { organization: organizationName }), { link: <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">Anthropic Console<span className="org-ai__visually-hidden"> {t('org.common.opens_new_tab')}</span></a> })}
        </p>
        <div className="org-ai__status" role="group" aria-label={t('org.ai.key_status')}>
          {key ? (
            <>
              <p><strong>{t('org.ai.verified_key', { last4: key.last4 })}</strong></p>
              <p className="muted text-sm">
                {[t('org.ai.checked', { date: formatDate(key.verified_at, timeZone, locale) }), setBy(key.set_by_email || key.set_by, key.set_at)].filter(Boolean).join(' · ')}
              </p>
            </>
          ) : (
            <p><strong>{t('org.ai.no_key')}</strong> {t('org.ai.no_key_off')}</p>
          )}
        </div>
        {!settings.encryption_available ? (
          <p role="alert">{t('org.ai.no_encryption')}</p>
        ) : (
          <form className="stack" onSubmit={(event) => void saveKey(event)} autoComplete="off" noValidate>
            <div className="field">
              <label htmlFor="org-ai-key">{key ? t('org.ai.replace_key') : t('org.ai.api_key')}</label>
              <input
                ref={keyInput}
                id="org-ai-key"
                name="api_key"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                maxLength={512}
                aria-describedby="org-ai-key-help"
                aria-invalid={keyFeedback?.error ? true : undefined}
                defaultValue=""
              />
              <p id="org-ai-key-help" className="muted text-sm">
                {t('org.ai.key_field_help')}
              </p>
            </div>
            <div className="org-ai__actions">
              <button type="submit" className="btn" disabled={busy !== null}>{busy === 'key' ? t('org.ai.verifying_anthropic') : t('org.ai.verify_save')}</button>
              {key && <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={() => void removeKey()}>{busy === 'remove' ? t('org.common.removing') : t('org.ai.remove_key')}</button>}
            </div>
          </form>
        )}
        {keyFeedback && (
          <p ref={keyFeedbackRef} tabIndex={-1} role={keyFeedback.error ? 'alert' : 'status'} className={keyFeedback.error ? 'org-ai__error' : 'org-ai__success'}>
            {keyFeedback.message}
          </p>
        )}
      </section>

      {key && settings.encryption_available && settings.providers.map((provider) => {
        const feedback = providerFeedback[provider.id];
        return (
          <section className="card stack" key={provider.id} aria-labelledby={`org-ai-provider-${provider.id}-title`}>
            <h2 id={`org-ai-provider-${provider.id}-title`}>{t('org.ai.provider_key_title', { provider: provider.label })}</h2>
            <div className="org-ai__status" role="group" aria-label={t('org.ai.provider_key_status', { provider: provider.label })}>
              {provider.key ? (
                <>
                  <p><strong>{t('org.ai.verified_key', { last4: provider.key.last4 })}</strong></p>
                  <p className="muted text-sm">
                    {setBy(provider.key.set_by_email || provider.key.set_by, provider.key.set_at)}
                  </p>
                </>
              ) : (
                <p><strong>{t('org.ai.no_key')}</strong> {t('org.ai.provider_optional', { provider: provider.label })}</p>
              )}
            </div>
            <form className="stack" onSubmit={(event) => void saveProviderKey(event, provider)} autoComplete="off" noValidate>
              <div className="field">
                <label htmlFor={`org-ai-provider-${provider.id}-key`}>{provider.key ? t('org.ai.replace_key') : t('org.ai.api_key')}</label>
                <input
                  id={`org-ai-provider-${provider.id}-key`}
                  name="api_key"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  maxLength={512}
                  aria-invalid={feedback?.error ? true : undefined}
                  defaultValue=""
                />
              </div>
              <div className="org-ai__actions">
                <button type="submit" className="btn" disabled={busy !== null}>{busy === 'provider' ? t('org.ai.verifying') : t('org.ai.verify_save')}</button>
                {provider.key && <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={() => void removeProviderKey(provider)}>{t('org.ai.remove_key')}</button>}
              </div>
            </form>
            <p role={feedback?.error ? 'alert' : 'status'} className={feedback?.error ? 'org-ai__error' : 'org-ai__success'}>{feedback?.message}</p>
          </section>
        );
      })}

      <section className="card stack" aria-labelledby="org-ai-sites-title">
        <h2 id="org-ai-sites-title">{t('org.ai.sites_title')}</h2>
        <p className="muted">
          {rich(t('org.ai.sites_help'), { link: <a href="/app/settings/ai-connections">{t('org.connections.title')}</a> })}
        </p>
        {!key ? (
          <p>{t('org.ai.add_key_first')}</p>
        ) : (
          <form className="stack" onSubmit={(event) => void saveAccess(event)}>
            <fieldset className="org-ai__fieldset">
              <legend className="org-ai__visually-hidden">{t('org.ai.site_access')}</legend>
              <label className="org-ai__choice">
                <input type="radio" name="org-ai-mode" value="all" checked={mode === 'all'} onChange={() => setMode('all')} />
                <span>{t('org.ai.mode_all')}</span>
              </label>
              <label className="org-ai__choice">
                <input type="radio" name="org-ai-mode" value="selected" checked={mode === 'selected'} onChange={() => setMode('selected')} />
                <span>{t('org.ai.mode_selected')}</span>
              </label>
            </fieldset>
            {mode === 'selected' && (
              settings.sites.length === 0 ? <p className="muted">{t('org.ai.no_sites')}</p> : (
                <fieldset className="org-ai__fieldset">
                  <legend>{t('org.ai.selected_sites')}</legend>
                  <ul className="org-ai__sites">
                    {settings.sites.map((site) => (
                      <li key={site.id}>
                        <label className="org-ai__choice">
                          <input type="checkbox" value={site.id} checked={selected.includes(site.id)} onChange={(event) => toggle(site.id, event.currentTarget.checked)} />
                          <span>{site.name}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )
            )}
            <div className="org-ai__actions">
              <button type="submit" className="btn" disabled={busy !== null}>{busy === 'access' ? t('org.common.saving') : t('org.ai.save_access')}</button>
            </div>
          </form>
        )}
        {accessFeedback && (
          <p ref={accessFeedbackRef} tabIndex={-1} role={accessFeedback.error ? 'alert' : 'status'} className={accessFeedback.error ? 'org-ai__error' : 'org-ai__success'}>
            {accessFeedback.message}
          </p>
        )}
      </section>

      {key && (
        <section className="card stack" aria-labelledby="org-ai-review-title">
          <h2 id="org-ai-review-title">{t('org.ai.review_title')}</h2>
          <div className="field">
            <label className="org-ai__choice">
              <input
                type="checkbox"
                role="switch"
                checked={settings.review_changes}
                disabled={busy !== null}
                aria-describedby="org-ai-review-help"
                onChange={(event) => void saveReview(event.currentTarget.checked)}
              />
              <span>{t('org.ai.review_label')}</span>
            </label>
            <p id="org-ai-review-help" className="muted text-sm">
              {t('org.ai.review_help')}
            </p>
          </div>
          <p role={reviewFeedback?.error ? 'alert' : 'status'} className={reviewFeedback?.error ? 'org-ai__error' : 'org-ai__success'}>
            {reviewFeedback?.message}
          </p>
        </section>
      )}
      {key && (
        <section className="card stack" aria-labelledby="org-ai-models-title">
          <h2 id="org-ai-models-title">{t('org.ai.models_title')}</h2>
          {([['assistant', t('org.ai.use_assistant')], ['review', t('org.ai.review_title')]] as const).map(([use, label]) => {
            const chosen = settings.models.families.find((family) => family.id === settings.models[use].family);
            return (
              <div className="field" key={use}>
                <label htmlFor={`org-ai-model-${use}`}>{label}</label>
                <select
                  id={`org-ai-model-${use}`}
                  value={settings.models[use].family}
                  disabled={busy !== null}
                  aria-describedby={`org-ai-model-${use}-help`}
                  onChange={(event) => void saveModel(use, event.currentTarget.value)}
                >
                  {[...new Set(settings.models.families.map((family) => family.provider))].map((provider) => {
                    const families = settings.models.families.filter((family) => family.provider === provider);
                    return (
                      <optgroup key={provider} label={families[0]!.available ? families[0]!.provider_label : t('org.ai.provider_needs_key', { provider: families[0]!.provider_label })}>
                        {families.map((family) => <option key={family.id} value={family.id} disabled={!family.available}>{family.label}</option>)}
                      </optgroup>
                    );
                  })}
                </select>
                <p id={`org-ai-model-${use}-help`} className="muted text-sm">
                  {settings.models[use].name}{chosen ? ` · ${t('org.ai.model_price', { input: chosen.price.input, output: chosen.price.output })}` : ''}
                </p>
              </div>
            );
          })}
          <p role={modelsFeedback?.error ? 'alert' : 'status'} className={modelsFeedback?.error ? 'org-ai__error' : 'org-ai__success'}>
            {modelsFeedback?.message}
          </p>
        </section>
      )}
    </div>
  );
}
